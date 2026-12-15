// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 UX-C09 — one plain-language refresh notice.
// Truthful distinctions stay: outdated (cached, refresh failed), unavailable
// (never loaded), updating (loading), healthy (no notice). One Refresh action
// retries only the failed sources.
import { describeDataRefresh } from '../../../modules/shared/src/contracts/data-refresh';

describe('describeDataRefresh', () => {
  it('healthy sources produce no notice', () => {
    expect(describeDataRefresh([{ name: 'stock levels', state: 'healthy' }])).toBeNull();
  });
  it('outdated: plain language, refreshable, only the failed source retried', () => {
    expect(describeDataRefresh([
      { name: 'warehouse activity', state: 'outdated' }, { name: 'stock levels', state: 'healthy' },
    ])).toEqual({ message: 'Warehouse activity may be out of date.', refreshable: ['warehouse activity'] });
  });
  it('unavailable and updating stay distinct in one message', () => {
    expect(describeDataRefresh([
      { name: 'open problems', state: 'unavailable' }, { name: 'stock levels', state: 'unavailable' },
      { name: 'warehouse activity', state: 'updating' }, { name: 'floor map', state: 'outdated' },
    ])).toEqual({
      message: "Couldn't load open problems and stock levels. Floor map may be out of date. Updating warehouse activity…",
      refreshable: ['open problems', 'stock levels', 'floor map'],
    });
  });
  it('updating alone offers no Refresh', () => {
    expect(describeDataRefresh([{ name: 'warehouse activity', state: 'updating' }]))
      .toEqual({ message: 'Updating warehouse activity…', refreshable: [] });
  });
  it('never uses technical jargon', () => {
    const d = describeDataRefresh([{ name: 'a', state: 'outdated' }, { name: 'b', state: 'unavailable' }, { name: 'c', state: 'updating' }, { name: 'd', state: 'outdated' }, { name: 'e', state: 'outdated' }])!;
    expect(d.message).not.toMatch(/refresh failed|last loaded|fetch|error|retry|source/i);
    expect(d.message).toContain('a, d and e may be out of date.'.replace(/^a/, 'A'));
  });
});
