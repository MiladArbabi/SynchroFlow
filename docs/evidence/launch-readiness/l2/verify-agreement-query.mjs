// Read-only acceptance check of getOrderAgreementPage against one installed store.
// Sends ONE GraphQL query. Never refreshes or writes credentials; the database transaction is READ ONLY.
// Run by the owner inside the backend runtime:  node --input-type=module - <shop>.myshopify.com [orderId] < this-file
import db from '@lasyncro/backend-core/db.js';
import { pathToFileURL } from 'url';

const [domain, orderId = '1'] = process.argv.slice(2);
const dist = process.env.BACKEND_DIST || '/app/apps/backend/dist';
const { decrypt } = await import(pathToFileURL(`${dist}/security/encryption.service.js`).href);
const version = process.env.SHOPIFY_API_VERSION;

const QUERY = `
query getOrderAgreementPage(
  $id: ID!,
  $agreementCursor: String,
  $salesCursor: String
) {
  order(id: $id) {
    id
    updatedAt
    agreements(first: 1, after: $agreementCursor) {
      edges {
        cursor
        node {
          __typename
          id
          reason
          happenedAt
          ... on RefundAgreement {
            refund { id }
          }
          sales(first: 100, after: $salesCursor) {
            edges {
              node {
                __typename
                id
                actionType
                lineType
                quantity
                totalAmount {
                  shopMoney { amount currencyCode }
                }
                totalTaxAmount {
                  shopMoney { amount currencyCode }
                }
                totalDiscountAmountBeforeTaxes {
                  shopMoney { amount currencyCode }
                }
                totalDiscountAmountAfterTaxes {
                  shopMoney { amount currencyCode }
                }
                ... on ProductSale {
                  lineItem { id }
                }
              }
            }

pageInfo {
  hasNextPage
  endCursor
}

          }
        }
      }

pageInfo {
  hasNextPage
  endCursor
}

    }
  }
}
`;

function stop(reason) { console.log(`NOT_RUN ${reason}`); process.exitCode = 2; }

try {
  if (!/^[a-z0-9-]+\.myshopify\.com$/.test(domain ?? '') || !/^[1-9]\d*$/.test(orderId) || !version) {
    stop('usage: <shop>.myshopify.com [numericOrderId], with SHOPIFY_API_VERSION set');
  } else {
    const encrypted = await db.transaction(async (trx) => {
      await trx.raw('SET TRANSACTION READ ONLY');
      const shopId = (await trx.raw('SELECT shop_id FROM public.resolve_shopify_reinstall_shop(?)', [domain])).rows[0]?.shop_id;
      if (!shopId) return null;
      await trx.raw("SELECT set_config('app.current_tenant', ?, true)", [String(shopId)]);
      return trx('shopify_app_installations as i')
        .join('shopify_admin_credentials as c', 'c.installation_id', 'i.id')
        .where({ 'i.shop_id': shopId, 'i.shop_domain': domain, 'c.credential_state': 'ACTIVE' })
        .whereNull('i.uninstalled_at')
        .whereRaw('c.rejected_generation IS DISTINCT FROM c.credential_generation')
        .whereRaw("c.access_expires_at > now() + interval '1 minute'")
        .first('c.access_token_encrypted');
    });

    if (!encrypted) {
      stop('no unexpired active credential for this store (nothing was refreshed)');
    } else {
      const response = await fetch(`https://${domain}/admin/api/${version}/graphql.json`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Shopify-Access-Token': decrypt(encrypted.access_token_encrypted, 'shopify.dev'),
        },
        body: JSON.stringify({
          query: QUERY,
          variables: { id: `gid://shopify/Order/${orderId}`, agreementCursor: null, salesCursor: null },
        }),
        signal: AbortSignal.timeout(20_000),
      });
      const body = await response.json().catch(() => ({}));
      const report = {
        httpStatus: response.status,
        requestedVersion: version,
        servedVersion: response.headers.get('x-shopify-api-version'),
        errors: body.errors ?? null,
        orderFound: Boolean(body.data?.order),
        agreements: [],
      };

      // With a real order, walk its agreements and report shapes only: no amounts, ids or customer data.
      let page = body.data?.order?.agreements;
      let cursor = null;
      for (let i = 0; page && i < 20; i++) {
        for (const { node } of page.edges) {
          report.agreements.push({
            type: node.__typename, reason: node.reason, hasRefundId: Boolean(node.refund?.id),
            sales: node.sales.edges.map((e) => `${e.node.lineType}/${e.node.actionType}/${e.node.quantity}`),
          });
        }
        if (!page.pageInfo.hasNextPage) break;
        cursor = page.pageInfo.endCursor;
        const next = await fetch(`https://${domain}/admin/api/${version}/graphql.json`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Shopify-Access-Token': decrypt(encrypted.access_token_encrypted, 'shopify.dev'),
          },
          body: JSON.stringify({
            query: QUERY,
            variables: { id: `gid://shopify/Order/${orderId}`, agreementCursor: cursor, salesCursor: null },
          }),
          signal: AbortSignal.timeout(20_000),
        });
        page = (await next.json()).data?.order?.agreements;
      }
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = response.ok && !body.errors ? 0 : 1;
    }
  }
} finally {
  await db.destroy();
}
