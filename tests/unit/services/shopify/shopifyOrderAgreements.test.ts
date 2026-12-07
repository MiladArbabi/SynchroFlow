import { collectShopifyOrderAgreements }
  from 'api-src/services/shopify/shopifyPagination.service';

const id = 'gid://shopify/Order/123';
const stamp = '2026-12-07T10:00:00Z';

function page(
  agreementId: string | null,
  sales: string[],
  salesNext: string | null = null,
  agreementNext: string | null = null,
  updatedAt = stamp
) {
  return {
    data: {
      order: {
        id,
        updatedAt,
        agreements: {
          edges: agreementId === null ? [] : [{
            node: {
              id: agreementId,
              __typename: 'OrderEditAgreement',
              reason: 'ORDER_EDIT',
              happenedAt: stamp,
              sales: {
                edges: sales.map(id => ({
                  node: { id, quantity: 1 }
                })),
                pageInfo: {
                  hasNextPage: salesNext !== null,
                  endCursor: salesNext,
                },
              },
            },
          }],
          pageInfo: {
            hasNextPage: agreementNext !== null,
            endCursor: agreementNext,
          },
        },
      },
    },
  };
}

function collect(...pages: any[]) {
  const request = jest.fn();
  pages.forEach(p => request.mockResolvedValueOnce(p));

  return {
    request,
    result: collectShopifyOrderAgreements({
      client: { request },
      orderId: id,
      expectedUpdatedAt: stamp,
    }),
  };
}

describe('Complete Shopify commercial agreements', () => {
  it('collects nested sales and subsequent agreements', async () => {
    const { request, result } = collect(
      page('A1', ['S1'], 'C1', 'A_CURSOR'),
      page('A1', ['S2'], null, 'A_CURSOR'),
      page('A2', ['S3'])
    );

    const agreements = await result;
    expect(agreements).toHaveLength(2);
    expect(agreements[0].sales.edges).toHaveLength(2);
    expect(agreements[1].sales.edges).toHaveLength(1);
    expect(request).toHaveBeenCalledTimes(3);
    expect(request.mock.calls[1][1].variables.salesCursor)
      .toBe('C1');
    expect(request.mock.calls[2][1].variables.agreementCursor)
      .toBe('A_CURSOR');
  });

  it('returns an explicitly empty initial connection', async () => {
    await expect(collect(page(null, [])).result)
      .resolves.toEqual([]);
  });

  it('rejects duplicate sale identities', async () => {
    await expect(collect(
      page('A1', ['S1'], 'C1'),
      page('A1', ['S1'])
    ).result).rejects.toThrow('INVALID_OR_DUPLICATE_SALE_ID');
  });

  it('rejects missing agreement continuation', async () => {
    await expect(collect(
      page('A1', ['S1'], null, 'A_CURSOR'),
      page(null, [])
    ).result).rejects.toThrow('MISSING_AGREEMENT');
  });

  it('rejects missing sales continuation', async () => {
    await expect(collect(
      page('A1', ['S1'], 'C1'),
      page('A1', [])
    ).result).rejects.toThrow('MISSING_SALES_CONTINUATION');
  });

  it('rejects changed source revision', async () => {
    await expect(collect(
      page('A1', ['S1'], 'C1'),
      page('A1', ['S2'], null, null, '2026-12-07T11:00:00Z')
    ).result).rejects.toThrow('SOURCE_REVISION_CHANGED');
  });

  it('rejects repeated sales cursor', async () => {
    await expect(collect(
      page('A1', ['S1'], 'C1'),
      page('A1', ['S2'], 'C1')
    ).result).rejects.toThrow('INVALID_OR_REPEATED_CURSOR');
  });

  it('rejects changed agreement identity during pagination', async () => {
    await expect(collect(
      page('A1', ['S1'], 'C1'),
      page('A2', ['S2'])
    ).result).rejects.toThrow('AGREEMENT_CHANGED_DURING_COLLECTION');
  });

  it('rejects provider errors', async () => {
    await expect(collect({
      ...page('A1', ['S1']),
      errors: [{ message: 'Provider failure' }],
    }).result).rejects.toThrow('PROVIDER_ERRORS');
  });
});
