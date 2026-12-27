/** MAP-01 VC16: what counts as newly arising work. */
import { act, renderHook } from '@testing-library/react';
import type { MapWorkState } from '@lasyncro/shared/ui';
import { NEW_WORK_MS, useNewWork } from 'pages/overview/useNewWork';

type Source = { known: boolean; states: Record<string, MapWorkState> };
const off: Source = { known: false, states: {} };
const on = (states: Record<string, MapWorkState>): Source => ({ known: true, states });
const start = (...sources: Source[]) => {
  const shown = (list: Source[]) => Object.assign({}, ...[...list].reverse().map(s => s.states)) as Record<string, MapWorkState>;
  const hook = renderHook(({ list }: { list: Source[] }) => useNewWork(list, shown(list)), { initialProps: { list: sources } });
  return { codes: () => [...hook.result.current].sort(), next: (...list: Source[]) => hook.rerender({ list }) };
};
beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('is quiet while the map loads, whichever source answers first', () => {
  const h = start(off, off);
  h.next(on({ A: 'attention' }), off);
  h.next(on({ A: 'attention' }), on({ B: 'action' }));
  expect(h.codes()).toEqual([]);
});
it('names an obligation that appears later, and forgets it after the pulse', () => {
  const h = start(on({}), on({ B: 'action' }));
  h.next(on({ A: 'attention' }), on({ B: 'action' }));
  expect(h.codes()).toEqual(['A']);
  act(() => { jest.advanceTimersByTime(NEW_WORK_MS); });
  expect(h.codes()).toEqual([]);
});
it('is quiet after a failed read that returns the same work', () => {
  const h = start(on({ B: 'action' }));
  h.next(off); h.next(on({ B: 'action' }));
  expect(h.codes()).toEqual([]);
  h.next(off); h.next(on({ B: 'action', C: 'action' }));
  expect(h.codes()).toEqual(['C']);
});
it('is about obligations: a started count is not new work, a count that waits for review is', () => {
  const h = start(on({ A: 'action' }));
  h.next(on({ A: 'progress', B: 'progress' }));
  expect(h.codes()).toEqual([]);
  h.next(on({ A: 'action', B: 'progress' }));
  expect(h.codes()).toEqual(['A']);
});
it('says nothing when a more urgent obligation at the same place is what the map shows', () => {
  const h = start(on({ A: 'attention' }), on({}));
  h.next(on({ A: 'attention' }), on({ A: 'action' }));
  expect(h.codes()).toEqual([]);
});
