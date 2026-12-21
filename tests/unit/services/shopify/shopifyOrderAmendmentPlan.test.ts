import { planShopifyOrderAmendment, planShopifyAmendmentFinancials }
  from 'api-src/services/shopify/shopifyOrderAmendmentPlan.service';

const id = (n: number) => `gid://shopify/LineItem/${n}`;

const snapshot = {
  lineItems: {
    edges: [1, 2].map(n => ({
      node: { id: id(n) }
    })),
    pageInfo: { hasNextPage: false },
  },
};

const sale = (
  saleId: string,
  line: number,
  actionType: string,
  quantity: number
) => ({
  node: {
    id: saleId,
    lineType: 'PRODUCT',
    actionType,
    quantity,
    lineItem: { id: id(line) },
  },
});

const agreement = (
  agreementId: string,
  reason: string,
  edges: any[]
) => ({
  id: agreementId,
  reason,
  sales: { edges, pageInfo: { hasNextPage: false } },
});

const placement = agreement('A1', 'ORDER', [
  sale('S1', 1, 'ORDER', 3),
]);

const storedLines = [
  { externalLineItemId: id(1), quantity: 3 },
];

function plan(...agreements: any[]) {
  return planShopifyOrderAmendment({
    snapshot,
    storedLines,
    agreements: [placement, ...agreements],
  });
}

describe('Shopify amendment planning', () => {
  it('calculates quantity increase', () => {
    expect(plan(agreement('A2', 'ORDER_EDIT', [
      sale('S2', 1, 'ORDER', 2),
    ])).changes).toEqual([{
      externalLineItemId: id(1),
      previousQuantity: 3,
      targetQuantity: 5,
      delta: 2,
    }]);
  });

  it('handles removal and addition together', () => {
    const result = plan(agreement('A2', 'ORDER_EDIT', [
      sale('S2', 1, 'RETURN', -3),
      sale('S3', 2, 'ORDER', 2),
    ]));

    expect(result.changes.map(x => x.targetQuantity))
      .toEqual([0, 2]);
  });

  it('does not apply refunds twice', () => {
    const result = plan(agreement('A2', 'REFUND', [
      sale('S2', 1, 'RETURN', 1),
    ]));

    expect(result.changes).toEqual([]);
    expect(result.refundAgreementIds).toEqual(['A2']);
  });

  it('preserves physical requirements for price updates', () => {
    expect(plan(agreement('A2', 'ORDER_EDIT', [
      sale('S2', 1, 'UPDATE', 3),
    ])).changes).toEqual([]);
  });

  it('rejects negative contractual quantities', () => {
    expect(() => plan(agreement('A2', 'ORDER_EDIT', [
      sale('S2', 1, 'RETURN', 4),
    ]))).toThrow('NEGATIVE_CONTRACT_QUANTITY');
  });

  it('rejects missing line history', () => {
    expect(() => planShopifyOrderAmendment({
      snapshot,
      agreements: [placement],
      storedLines: [
        { externalLineItemId: id(2), quantity: 2 },
      ],
    })).toThrow('MISSING_LINE_HISTORY');
  });

  it('rejects incomplete agreements', () => {
    const incomplete = agreement('A2', 'ORDER_EDIT', [
      sale('S2', 1, 'RETURN', 1),
    ]);

    incomplete.sales.pageInfo.hasNextPage = true;

    expect(() => plan(incomplete))
      .toThrow('INCOMPLETE_OR_DUPLICATE_AGREEMENT');
  });
});

describe('Amendment financial reconciliation', () => {
  const money = (amount: string, currencyCode = 'EUR') => ({
    shopMoney: { amount, currencyCode },
  });

  function financial(
    saleId: string,
    action: string,
    amount: string,
    tax = '0'
  ) {
    return {
      node: {
        ...sale(saleId, 1, action, 1).node,
        totalAmount: money(amount),
        totalTaxAmount: money(tax),
      },
    };
  }

  const original = agreement('F1', 'ORDER', [
    financial('FS1', 'ORDER', '60'),
  ]);

  it('preserves original revenue and records removal separately', () => {
    const result = planShopifyAmendmentFinancials({
      currency: 'EUR',
      agreements: [
        original,
        agreement('F2', 'ORDER_EDIT', [
          financial('FS2', 'RETURN', '-20'),
        ]),
      ],
    });

    expect(result[0]).toMatchObject({
      originalRevenue: '60.000000',
      amendmentAdjustment: '-20.000000',
      effectiveRevenue: '40.000000',
    });
  });

  it('accounts for a separate merchandise refund once', () => {
    const result = planShopifyAmendmentFinancials({
      currency: 'EUR',
      agreements: [
        original,
        agreement('F2', 'ORDER_EDIT', [
          financial('FS2', 'RETURN', '-20'),
        ]),
        agreement('F3', 'REFUND', [
          financial('FS3', 'RETURN', '-20'),
        ]),
      ],
    });

    expect(result[0].effectiveRevenue).toBe('20.000000');
  });

  it('handles price-only adjustments and excludes tax', () => {
    const result = planShopifyAmendmentFinancials({
      currency: 'EUR',
      agreements: [
        agreement('F1', 'ORDER', [
          financial('FS1', 'ORDER', '75', '15'),
        ]),
        agreement('F2', 'ORDER_EDIT', [
          financial('FS2', 'UPDATE', '-12.50', '-2.50'),
        ]),
      ],
    });

    expect(result[0].effectiveRevenue).toBe('50.000000');
  });

  it('rejects duplicate financial evidence', () => {
    expect(() => planShopifyAmendmentFinancials({
      currency: 'EUR',
      agreements: [original, original],
    })).toThrow('AMENDMENT_FINANCIAL_AGREEMENT_INVALID');
  });

  it('rejects mismatched currencies', () => {
    expect(() => planShopifyAmendmentFinancials({
      currency: 'USD',
      agreements: [original],
    })).toThrow('AMENDMENT_FINANCIAL_AMOUNT_INVALID');
  });
});

describe('Non-catalog line exclusion', () => {
  const custom = id(9);
  const withCustom = {
    lineItems: { edges: [1, 9].map(n => ({ node: { id: id(n) } })), pageInfo: { hasNextPage: false } },
  };
  const placedWithCustom = agreement('A1', 'ORDER', [
    sale('S1', 1, 'ORDER', 3),
    sale('S9', 9, 'ORDER', 1),
  ]);

  it('does not report an excluded line as a change', () => {
    expect((planShopifyOrderAmendment as any)({
      snapshot: withCustom,
      agreements: [placedWithCustom],
      storedLines,
      excludedLineIds: [custom],
    }).changes).toEqual([]);
  });

  it('still reports a non-stored line that was not excluded', () => {
    expect(planShopifyOrderAmendment({
      snapshot: withCustom, agreements: [placedWithCustom], storedLines,
    }).changes.map(c => c.externalLineItemId)).toEqual([custom]);
  });
});
