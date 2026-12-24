import { GET_ORDER_SNAPSHOT_QUERY, GET_ORDER_AGREEMENT_PAGE_QUERY, GET_ORDER_LINES_QUERY } from './shopify.queries.js';

type FetchPageFn = (cursor: string | null) => Promise<any>;

type HandlePageFn = (page: any) => Promise<void>;

/**
 * SHOPIFY PAGINATION SERVICE
 * --------------------------
 * Isolates cursor-based pagination.
 *
 * Guarantees:
 * - single responsibility
 * - reusable across domains (orders, products, etc.)
 * - consistent failure handling
 */

export const paginateShopify = async ({
  fetchPage,
  handlePage,
  shopId,
}: {
  fetchPage: FetchPageFn;
  handlePage: HandlePageFn;
  shopId: number;
}) => {
  let cursor: string | null = null;
  let hasNextPage = true;
  let lastCursor: string | null = null;

  while (hasNextPage) {
    const page = await fetchPage(cursor);

    // Genuine stuck-cursor detection: only a REPEATED cursor from a prior page
    // is a stall. The very first page of an empty/terminal connection reports
    // endCursor=null, which must not collide with the initial lastCursor=null.
    if (lastCursor !== null && page.orders.pageInfo.endCursor === lastCursor) {
      console.error('[SHOPIFY_PAGINATION_STUCK]', {
        shopId,
        cursor: lastCursor,
        hasNextPage: page.orders.pageInfo.hasNextPage,
        edgesCount: page.orders.edges?.length ?? 0,
      });

      throw new Error('[SHOPIFY_PAGINATION_FATAL]');
    }

    hasNextPage = page.orders.pageInfo.hasNextPage;
    lastCursor = page.orders.pageInfo.endCursor;
    cursor = page.orders.pageInfo.endCursor;

    console.info('[SHOPIFY_PAGINATION_STATE]', {
      shopId,
      hasNextPage,
      endCursor: cursor,
      edgesCount: page.orders.edges?.length ?? 0,
    });

    await handlePage(page);
  }
};

/**
 * An order is stored with all of its lines or not at all. When `node` holds only the first line page, its lines
 * are replaced by the complete list; `pageInfo` never reaches the stored payload.
 */
export async function completeShopifyOrderLines(
  client: { request: (query: string, options?: any) => Promise<{ data?: any; errors?: any }> },
  node: any,
): Promise<void> {
  const fail = (): never => { throw new Error('SHOPIFY_ORDER_LINES_INCOMPLETE'); };
  const first = node?.lineItems;
  if (!first?.pageInfo?.hasNextPage) {
    delete first?.pageInfo;
    return;
  }

  const edges: any[] = [];
  let cursor: string | null = null;
  while (true) {
    const response: { data?: any; errors?: any } = await client.request(
      GET_ORDER_LINES_QUERY, { variables: { id: node.id, cursor } });
    const order = response.data?.order;
    const page = order?.lineItems;
    if (response.errors || !Array.isArray(page?.edges) || !page.pageInfo || order.updatedAt !== node.updatedAt) fail();
    edges.push(...page.edges);
    if (!page.pageInfo.hasNextPage) break;
    if (!page.pageInfo.endCursor || page.pageInfo.endCursor === cursor) fail();
    cursor = page.pageInfo.endCursor;
  }
  node.lineItems = { edges };
}

/**
 * Collect every line-item page before returning an order snapshot.
 * Missing, inconsistent or truncated responses fail closed.
 */
export async function collectShopifyOrderSnapshot({
  client,
  orderId,
  signal,
}: {
  client: {
    request: (
      query: string,
      options?: any
    ) => Promise<{ data?: any; errors?: any }>;
  };
  orderId: string;
  signal?: AbortSignal;
}) {
  const fail = (reason: string): never => {
    throw new Error(`SHOPIFY_ORDER_SNAPSHOT_INCOMPLETE:${reason}`);
  };

  const gid = /^\d+$/.test(orderId)
    ? `gid://shopify/Order/${orderId}`
    : orderId;

  if (!/^gid:\/\/shopify\/Order\/\d+$/.test(gid)) {
    fail('INVALID_ORDER_ID');
  }

  const edges: any[] = [];
  const seenLines = new Set<string>();
  const seenCursors = new Set<string>();
  let cursor: string | null = null;
  let header: any = null;

  while (true) {
    signal?.throwIfAborted();

    const response = await client.request(
      GET_ORDER_SNAPSHOT_QUERY,
      {
        variables: { id: gid, cursor },
        ...(signal ? { signal } : {}),
      }
    );

    signal?.throwIfAborted();

    if (
      response.errors &&
      (!Array.isArray(response.errors) || response.errors.length)
    ) {
      fail('PROVIDER_ERRORS');
    }

    const order = response.data?.order;

    if (!order || order.id !== gid) {
      fail('ORDER_IDENTITY_MISMATCH');
    }

    const { lineItems, ...currentHeader } = order;

    if (
      typeof currentHeader.updatedAt !== 'string' ||
      !Number.isFinite(Date.parse(currentHeader.updatedAt))
    ) {
      fail('INVALID_SOURCE_TIMESTAMP');
    }

    if (
      header !== null &&
      JSON.stringify(header) !== JSON.stringify(currentHeader)
    ) {
      fail('ORDER_CHANGED_DURING_COLLECTION');
    }

    header = currentHeader;

    if (!Array.isArray(lineItems?.edges)) {
      fail('MISSING_LINE_ITEMS');
    }

    const pageInfo = lineItems.pageInfo;

    if (
      !pageInfo ||
      typeof pageInfo.hasNextPage !== 'boolean'
    ) {
      fail('MISSING_PAGE_INFO');
    }

    for (const edge of lineItems.edges) {
      const line = edge?.node;

      if (
        typeof line?.id !== 'string' ||
        !/^gid:\/\/shopify\/LineItem\/\d+$/.test(line.id) ||
        seenLines.has(line.id)
      ) {
        fail('INVALID_OR_DUPLICATE_LINE_ID');
      }

      for (const quantity of [
        line.quantity,
        line.currentQuantity,
        line.unfulfilledQuantity,
      ]) {
        if (!Number.isSafeInteger(quantity) || quantity < 0) {
          fail('INVALID_LINE_QUANTITY');
        }
      }

      seenLines.add(line.id);
      edges.push(edge);
    }

    if (!pageInfo.hasNextPage) {
      return {
        ...header,
        lineItems: {
          edges,
          pageInfo: {
            hasNextPage: false,
            endCursor: pageInfo.endCursor ?? null,
          },
        },
      };
    }

    const nextCursor = pageInfo.endCursor;

    if (
      !lineItems.edges.length ||
      typeof nextCursor !== 'string' ||
      !nextCursor ||
      seenCursors.has(nextCursor)
    ) {
      fail('INVALID_OR_REPEATED_CURSOR');
    }

    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }
}

/**
 * Collect commercial agreements against the same source
 * revision as the complete order snapshot.
 * Preserve provider evidence without inferring stock effects.
 */
export async function collectShopifyOrderAgreements({
  client,
  orderId,
  expectedUpdatedAt,
  signal,
}: {
  client: {
    request: (
      query: string,
      options?: any
    ) => Promise<{ data?: any; errors?: any }>;
  };
  orderId: string;
  expectedUpdatedAt: string;
  signal?: AbortSignal;
}) {
  const fail = (reason: string): never => {
    throw new Error(`SHOPIFY_ORDER_AGREEMENTS_INCOMPLETE:${reason}`);
  };

  const gid = /^\d+$/.test(orderId)
    ? `gid://shopify/Order/${orderId}`
    : orderId;

  if (
    !/^gid:\/\/shopify\/Order\/\d+$/.test(gid) ||
    !Number.isFinite(Date.parse(expectedUpdatedAt))
  ) {
    fail('INVALID_SOURCE_IDENTITY');
  }

  const agreements: any[] = [];
  const agreementIds = new Set<string>();
  const saleIds = new Set<string>();
  const agreementCursors = new Set<string>();

  let agreementCursor: string | null = null;

  function readConnection(value: any) {
    if (
      !Array.isArray(value?.edges) ||
      typeof value?.pageInfo?.hasNextPage !== 'boolean'
    ) {
      fail('INVALID_CONNECTION');
    }
    return value;
  }

  function advance(
    connection: any,
    seen: Set<string>
  ): string {
    const cursor = connection.pageInfo.endCursor;

    if (
      !connection.edges.length ||
      typeof cursor !== 'string' ||
      !cursor ||
      seen.has(cursor)
    ) {
      fail('INVALID_OR_REPEATED_CURSOR');
    }

    seen.add(cursor);
    return cursor;
  }

  while (true) {
    let salesCursor: string | null = null;
    const salesCursors = new Set<string>();
    const sales: any[] = [];
    let agreement: any = null;
    let outer: any = null;

    while (true) {
      signal?.throwIfAborted();

      const response = await client.request(
        GET_ORDER_AGREEMENT_PAGE_QUERY,
        {
          variables: {
            id: gid,
            agreementCursor,
            salesCursor,
          },
          ...(signal ? { signal } : {}),
        }
      );

      signal?.throwIfAborted();

      if (
        response.errors &&
        (!Array.isArray(response.errors) || response.errors.length)
      ) {
        fail('PROVIDER_ERRORS');
      }

      const order = response.data?.order;

      if (
        order?.id !== gid ||
        order.updatedAt !== expectedUpdatedAt
      ) {
        fail('SOURCE_REVISION_CHANGED');
      }

      const connection = readConnection(order.agreements);

      if (!connection.edges.length) {
        if (agreement || agreementCursor !== null || connection.pageInfo.hasNextPage) {
          fail('MISSING_AGREEMENT');
        }
        return agreements;
      }

      if (connection.edges.length !== 1) {
        fail('UNEXPECTED_AGREEMENT_COUNT');
      }

      const [edge] = connection.edges;
      const node = edge?.node;

      if (!node || typeof node.id !== 'string' || !node.id) {
        fail('INVALID_AGREEMENT_ID');
      }

      const { sales: saleConnection, ...metadata } = node;

      if (
        agreement &&
        (
          JSON.stringify(agreement) !== JSON.stringify(metadata) ||
          JSON.stringify(outer.pageInfo) !==
            JSON.stringify(connection.pageInfo)
        )
      ) {
        fail('AGREEMENT_CHANGED_DURING_COLLECTION');
      }

      agreement = metadata;
      outer = connection;

      const page = readConnection(saleConnection);

      if (salesCursor !== null && !page.edges.length) {
        fail('MISSING_SALES_CONTINUATION');
      }

      for (const edge of page.edges) {
        const sale = edge?.node;

        if (
          typeof sale?.id !== 'string' ||
          !sale.id ||
          saleIds.has(sale.id)
        ) {
          fail('INVALID_OR_DUPLICATE_SALE_ID');
        }

        saleIds.add(sale.id);
        sales.push(edge);
      }

      if (!page.pageInfo.hasNextPage) break;

      salesCursor = advance(page, salesCursors);
    }

    if (agreementIds.has(agreement.id)) {
      fail('DUPLICATE_AGREEMENT_ID');
    }

    agreementIds.add(agreement.id);

    agreements.push({
      ...agreement,
      sales: {
        edges: sales,
        pageInfo: {
          hasNextPage: false,
          endCursor: null,
        },
      },
    });

    if (!outer.pageInfo.hasNextPage) return agreements;

    agreementCursor = advance(outer, agreementCursors);
  }
}
