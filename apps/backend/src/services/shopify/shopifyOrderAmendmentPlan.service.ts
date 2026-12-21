type StoredOrderLine = {
  externalLineItemId: string;
  quantity: number;
};

/**
 * Derive revised commercial commitments from placement and
 * edit agreements. Refunds and returns remain separately owned.
 * This planner never authorizes physical inventory movements.
 */
export function planShopifyOrderAmendment({
  snapshot,
  agreements,
  storedLines,
  excludedLineIds = [],
}: {
  snapshot: any;
  agreements: any[];
  storedLines: StoredOrderLine[];
  /** Evidenced non-catalog lines: commercial only, never a planned warehouse change. */
  excludedLineIds?: string[];
}) {
  const fail = (reason: string): never => {
    throw new Error(`SHOPIFY_AMENDMENT_PLAN_INVALID:${reason}`);
  };

  function lineId(value: unknown): string {
    if (typeof value !== 'string') {
      return fail('INVALID_LINE_ID');
    }

    const match =
      /^(?:gid:\/\/shopify\/LineItem\/)?([1-9]\d*)$/.exec(value);

    if (!match) return fail('INVALID_LINE_ID');

    return `gid://shopify/LineItem/${match[1]}`;
  }

  if (
    !Array.isArray(snapshot?.lineItems?.edges) ||
    snapshot.lineItems.pageInfo?.hasNextPage !== false
  ) {
    fail('INCOMPLETE_ORDER_SNAPSHOT');
  }

  const sourceLines = new Map<string, any>();

  for (const edge of snapshot.lineItems.edges) {
    const id = lineId(edge?.node?.id);

    if (sourceLines.has(id)) fail('DUPLICATE_SOURCE_LINE');

    sourceLines.set(id, edge.node);
  }

  const target = new Map<string, number>();
  const seenAgreements = new Set<string>();
  const seenSales = new Set<string>();

  const editAgreementIds: string[] = [];
  const refundAgreementIds: string[] = [];
  const returnAgreementIds: string[] = [];

  let hasPlacement = false;

  for (const agreement of agreements) {
    if (
      typeof agreement?.id !== 'string' ||
      !agreement.id ||
      seenAgreements.has(agreement.id) ||
      !Array.isArray(agreement.sales?.edges) ||
      agreement.sales.pageInfo?.hasNextPage !== false
    ) {
      fail('INCOMPLETE_OR_DUPLICATE_AGREEMENT');
    }

    seenAgreements.add(agreement.id);

    switch (agreement.reason) {
      case 'ORDER':
        hasPlacement = true;
        break;
      case 'ORDER_EDIT':
        editAgreementIds.push(agreement.id);
        break;
      case 'REFUND':
        refundAgreementIds.push(agreement.id);
        break;
      case 'RETURN':
        returnAgreementIds.push(agreement.id);
        break;
      default:
        fail('UNSUPPORTED_AGREEMENT_REASON');
    }

    for (const edge of agreement.sales.edges) {
      const sale = edge?.node;

      if (
        typeof sale?.id !== 'string' ||
        !sale.id ||
        seenSales.has(sale.id)
      ) {
        fail('INVALID_OR_DUPLICATE_SALE');
      }

      seenSales.add(sale.id);

      if (
        agreement.reason === 'REFUND' ||
        agreement.reason === 'RETURN'
      ) continue;

      if (!['ORDER', 'RETURN', 'UPDATE'].includes(sale.actionType)) {
        fail('UNSUPPORTED_SALE_ACTION');
      }

      if (sale.lineType === 'UNKNOWN') {
        fail('UNSUPPORTED_SALE_LINE_TYPE');
      }

      if (sale.lineType !== 'PRODUCT') continue;

      const id = lineId(sale.lineItem?.id);

      if (sale.actionType === 'UPDATE') continue;

      const quantity = sale.quantity;

      if (
        !Number.isSafeInteger(quantity) ||
        quantity === 0 ||
        (sale.actionType === 'ORDER' && quantity < 0)
      ) {
        fail('INVALID_SALE_QUANTITY');
      }

      const delta = sale.actionType === 'RETURN'
        ? -Math.abs(quantity)
        : quantity;

      const next = (target.get(id) ?? 0) + delta;

      if (!Number.isSafeInteger(next)) {
        fail('QUANTITY_OVERFLOW');
      }

      target.set(id, next);
    }
  }

  if (!hasPlacement) fail('MISSING_PLACEMENT_AGREEMENT');

  const previous = new Map<string, number>();

  for (const line of storedLines) {
    const id = lineId(line.externalLineItemId);

    if (
      previous.has(id) ||
      !Number.isSafeInteger(line.quantity) ||
      line.quantity < 0
    ) {
      fail('INVALID_STORED_LINE');
    }

    if (!target.has(id)) {
      fail('MISSING_LINE_HISTORY');
    }

    previous.set(id, line.quantity);
  }

  const changes: {
    externalLineItemId: string;
    previousQuantity: number;
    targetQuantity: number;
    delta: number;
  }[] = [];

  const excluded = new Set(excludedLineIds.map(lineId));

  for (const [id, quantity] of target) {
    if (excluded.has(id)) continue;

    if (quantity < 0) fail('NEGATIVE_CONTRACT_QUANTITY');

    if (quantity > 0 && !sourceLines.has(id)) {
      fail('MISSING_ACTIVE_SOURCE_LINE');
    }

    const oldQuantity = previous.get(id) ?? 0;

    if (quantity !== oldQuantity) {
      changes.push({
        externalLineItemId: id,
        previousQuantity: oldQuantity,
        targetQuantity: quantity,
        delta: quantity - oldQuantity,
      });
    }
  }

  return {
    changes: changes.sort((a, b) =>
      a.externalLineItemId.localeCompare(b.externalLineItemId)
    ),
    editAgreementIds,
    refundAgreementIds,
    returnAgreementIds,
  };
}

/**
 * Calculate effective merchandise revenue from signed Shopify
 * sales evidence. Never deduct local refunds a second time.
 * Historical cost snapshots remain independently authoritative.
 */
export function planShopifyAmendmentFinancials({
  currency,
  agreements,
}: {
  currency: string;
  agreements: any[];
}) {
  const scale = 1000000n;

  function money(value: any): bigint {
    const raw = value?.shopMoney?.amount;

    if (
      value?.shopMoney?.currencyCode !== currency ||
      typeof raw !== 'string' ||
      !/^-?\d+(\.\d{1,6})?$/.test(raw)
    ) {
      throw new Error('AMENDMENT_FINANCIAL_AMOUNT_INVALID');
    }

    const negative = raw.startsWith('-');
    const [whole, fraction = ''] =
      raw.replace(/^-/, '').split('.');

    const amount =
      BigInt(whole) * scale +
      BigInt(fraction.padEnd(6, '0'));

    return negative ? -amount : amount;
  }

  function decimal(value: bigint): string {
    const absolute = value < 0n ? -value : value;

    return `${value < 0n ? '-' : ''}${absolute / scale}.` +
      String(absolute % scale).padStart(6, '0');
  }

  const seenAgreements = new Set<string>();
  const seenSales = new Set<string>();
  const lines = new Map<string, {
    placement: bigint;
    amendments: bigint;
    refundsAndReturns: bigint;
  }>();

  for (const agreement of agreements) {
    if (
      !agreement.id ||
      seenAgreements.has(agreement.id) ||
      agreement.sales?.pageInfo?.hasNextPage !== false ||
      !Array.isArray(agreement.sales?.edges) ||
      !['ORDER', 'ORDER_EDIT', 'REFUND', 'RETURN']
        .includes(agreement.reason)
    ) {
      throw new Error('AMENDMENT_FINANCIAL_AGREEMENT_INVALID');
    }

    seenAgreements.add(agreement.id);

    for (const edge of agreement.sales.edges) {
      const sale = edge.node;

      if (
        !sale?.id ||
        seenSales.has(sale.id) ||
        !['ORDER', 'RETURN', 'UPDATE'].includes(sale.actionType)
      ) {
        throw new Error('AMENDMENT_FINANCIAL_SALE_INVALID');
      }

      seenSales.add(sale.id);

      if (sale.lineType === 'UNKNOWN') {
        throw new Error('AMENDMENT_FINANCIAL_LINE_UNKNOWN');
      }

      // Merchandise revenue only; shipping, fees and other
      // commercial amounts remain separate source evidence.
      if (sale.lineType !== 'PRODUCT') continue;

      const id = sale.lineItem?.id;

      if (
        typeof id !== 'string' ||
        !/^gid:\/\/shopify\/LineItem\/[1-9]\d*$/.test(id)
      ) {
        throw new Error('AMENDMENT_FINANCIAL_LINE_INVALID');
      }

      const amount =
        money(sale.totalAmount) - money(sale.totalTaxAmount);

      const line = lines.get(id) ?? {
        placement: 0n,
        amendments: 0n,
        refundsAndReturns: 0n,
      };

      switch (agreement.reason) {
        case 'ORDER':
          line.placement += amount;
          break;
        case 'ORDER_EDIT':
          line.amendments += amount;
          break;
        case 'REFUND':
        case 'RETURN':
          line.refundsAndReturns += amount;
          break;
      }

      lines.set(id, line);
    }
  }

  return [...lines.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([externalLineItemId, line]) => ({
      externalLineItemId,
      currency,
      originalRevenue: decimal(line.placement),
      amendmentAdjustment: decimal(line.amendments),
      refundReturnAdjustment: decimal(line.refundsAndReturns),
      effectiveRevenue: decimal(
        line.placement +
        line.amendments +
        line.refundsAndReturns
      ),
    }));
}
