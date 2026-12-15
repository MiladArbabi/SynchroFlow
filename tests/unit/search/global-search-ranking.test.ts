import {
  rankSearchResults,
  SearchCandidate,
} from 'api-src/api/search/searchRanking';

function candidate(input: Partial<SearchCandidate> & Pick<SearchCandidate, 'type' | 'id' | 'label'>): SearchCandidate {
  return {
    secondary: null,
    meta: null,
    match: 'text',
    identifiers: [input.id],
    text: [input.label],
    ...input,
  };
}

describe('global search ranking', () => {
  it('exact identifier matches outrank prefix and text matches', () => {
    const results = rankSearchResults('ABC123', [
      candidate({ type: 'variant', id: 'text', label: 'Widget ABC123', identifiers: ['SKU-1'] }),
      candidate({ type: 'batch', id: 'prefix', label: 'ABC123-REST', identifiers: ['ABC123-REST'] }),
      candidate({ type: 'order', id: 'exact', label: 'ABC123', identifiers: ['ABC123'] }),
    ]);

    expect(results.map((result) => result.id)).toEqual(['exact', 'prefix', 'text']);
    expect(results.map((result) => result.match)).toEqual(['exact', 'prefix', 'text']);
  });

  it('"order" intent boosts orders without becoming mandatory syntax', () => {
    const candidates = [
      candidate({ type: 'variant', id: 'variant-42', label: 'Product 1042', identifiers: ['SKU-1042'] }),
      candidate({ type: 'order', id: 'order-42', label: '1042', identifiers: ['1042'] }),
    ];

    expect(rankSearchResults('order 1042', candidates)[0]).toMatchObject({
      type: 'order',
      id: 'order-42',
    });
    expect(rankSearchResults('1042', candidates).map((result) => result.id))
      .toContain('order-42');
  });

  it('normalizes deterministically and caps responses at 6', () => {
    const candidates = Array.from({ length: 8 }, (_, index) =>
      candidate({
        type: index % 2 === 0 ? 'order' : 'variant',
        id: `id-${index}`,
        label: `ABC-${index}`,
        identifiers: [`ABC-${index}`],
      })
    );

    const first = rankSearchResults('  #abc ', candidates);
    const second = rankSearchResults('#ABC', candidates);

    expect(first).toHaveLength(6);
    expect(second).toEqual(first);
  });
});

// MI-D26 final closure — an exact DISPLAYED address is an exact discovery
// match, ranked above partial matches, but never a scan identifier: an exact
// identifier (location_code / barcode) still ranks first.
describe('MI-D26 — exact displayed-address ranking', () => {
  const ADDRESS = 'A-01-PICK-02-B-02';
  const loc = (id: string, address: string) => candidate({ type: 'location', id, label: address,
    identifiers: [id], text: [address], addresses: [address] } as Partial<SearchCandidate> & Pick<SearchCandidate, 'type' | 'id' | 'label'>);

  it('ranks the exact address first among many partial address matches, as an exact match', () => {
    const partials = Array.from({ length: 8 }, (_, i) => loc(`C-${i}`, `${ADDRESS}-C-${i}`));
    const results = rankSearchResults(ADDRESS, [...partials, loc('B-02', ADDRESS)]);
    expect(results[0]).toMatchObject({ id: 'B-02', match: 'exact' });
  });

  it('is case-insensitive for discovery', () => {
    expect(rankSearchResults(ADDRESS.toLowerCase(), [loc('B-02', ADDRESS)])[0]).toMatchObject({ id: 'B-02', match: 'exact' });
  });

  it('an exact scan identifier still outranks an exact displayed address', () => {
    const results = rankSearchResults('X-1', [loc('OTHER', 'X-1'), loc('X-1', 'LANE-X-1')]);
    expect(results.map((r) => r.id)).toEqual(['X-1', 'OTHER']);
  });
});
