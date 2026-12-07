import { collectShopifyOrderSnapshot }
  from 'api-src/services/shopify/shopifyPagination.service';

const id = 'gid://shopify/Order/123';

const line = (n: number) => ({
  node: {
    id: `gid://shopify/LineItem/${n}`,
    quantity: 3,
    currentQuantity: 2,
    unfulfilledQuantity: 1,
  },
});

function page(
  edges: any[],
  hasNextPage = false,
  endCursor: string | null = null,
  updatedAt = '2026-12-07T10:00:00Z'
) {
  return {
    data: {
      order: {
        id,
        updatedAt,
        lineItems: {
          edges,
          pageInfo: { hasNextPage, endCursor },
        },
      },
    },
  };
}

describe('Complete Shopify order snapshot', () => {
  it('collects all 101 lines across multiple pages', async () => {
    const client = {
      request: jest.fn()
        .mockResolvedValueOnce(
          page(Array.from({ length: 100 }, (_, i) => line(i + 1)), true, 'A')
        )
        .mockResolvedValueOnce(page([line(101)])),
    };

    const result = await collectShopifyOrderSnapshot({
      client,
      orderId: '123',
    });

    expect(result.lineItems.edges).toHaveLength(101);
    expect(result.lineItems.edges[0].node.currentQuantity).toBe(2);
    expect(result.lineItems.pageInfo.hasNextPage).toBe(false);
    expect(client.request).toHaveBeenCalledTimes(2);
    expect(client.request.mock.calls[1][1].variables.cursor).toBe('A');
  });

  it('accepts a complete empty connection', async () => {
    const client = { request: jest.fn().mockResolvedValue(page([])) };

    const result = await collectShopifyOrderSnapshot({
      client, orderId: id,
    });

    expect(result.lineItems.edges).toEqual([]);
  });

  it.each([
    ['duplicate line', page([line(1), line(1)])],
    ['missing connection', { data: { order: { id, updatedAt: '2026-12-07T10:00:00Z' } } }],
    ['missing cursor', page([line(1)], true)],
    ['invalid quantity', page([{ node: { ...line(1).node, currentQuantity: -1 } }])],
    ['provider errors', { ...page([line(1)]), errors: [{ message: 'Failure' }] }],
    ['wrong order', { data: { order: { ...page([]).data.order, id: 'gid://shopify/Order/999' } } }],
  ])('rejects %s', async (_label, response) => {
    const client = { request: jest.fn().mockResolvedValue(response) };

    await expect(
      collectShopifyOrderSnapshot({ client, orderId: id })
    ).rejects.toThrow('SHOPIFY_ORDER_SNAPSHOT_INCOMPLETE');
  });

  it('rejects cursor cycles', async () => {
    const client = {
      request: jest.fn()
        .mockResolvedValueOnce(page([line(1)], true, 'A'))
        .mockResolvedValueOnce(page([line(2)], true, 'B'))
        .mockResolvedValueOnce(page([line(3)], true, 'A')),
    };

    await expect(
      collectShopifyOrderSnapshot({ client, orderId: id })
    ).rejects.toThrow('INVALID_OR_REPEATED_CURSOR');
  });

  it('rejects an order changed during collection', async () => {
    const client = {
      request: jest.fn()
        .mockResolvedValueOnce(page([line(1)], true, 'A'))
        .mockResolvedValueOnce(
          page([line(2)], false, null, '2026-12-07T10:01:00Z')
        ),
    };

    await expect(
      collectShopifyOrderSnapshot({ client, orderId: id })
    ).rejects.toThrow('ORDER_CHANGED_DURING_COLLECTION');
  });
});
