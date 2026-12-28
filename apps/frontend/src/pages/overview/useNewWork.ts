/**
 * MAP-01 VC16 — which work on the map has just arisen. Each source is compared with its own last successful read, so loading
 * the map, changing the view and recovering from a failed read are never mistaken for new work.
 */
import { useContext, useEffect, useRef, useState } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import type { MapWorkState } from '@lasyncro/shared/ui';

export interface WorkSource { known: boolean; states: Readonly<Record<string, MapWorkState>> }
/** How long new work stays new: just longer than its pulse. */
export const NEW_WORK_MS = 3000;
const NONE: ReadonlySet<string> = new Set();
// An obligation is work that waits for somebody. A count that somebody has started is not.
const URGENCY: Record<MapWorkState, number> = { attention: 3, action: 2, progress: 1 };

/** `shown` is what the map says of each location: work that a more urgent obligation hides is not announced. */
export function useNewWork(sources: readonly WorkSource[], shown: Readonly<Record<string, MapWorkState>>): ReadonlySet<string> {
  const last = useRef<Array<WorkSource['states'] | undefined>>([]);
  const [fresh, setFresh] = useState(NONE);
  useEffect(() => {
    const arisen: string[] = [];
    sources.forEach(({ known, states }, i) => {
      if (!known) return;
      const before = last.current[i];
      last.current[i] = states;
      if (before && before !== states) for (const [code, state] of Object.entries(states)) {
        if (state !== 'progress' && shown[code] === state && URGENCY[state] > (before[code] ? URGENCY[before[code]] : 0)) arisen.push(code);
      }
    });
    if (arisen.length) setFresh(current => new Set([...current, ...arisen]));
  });
  useEffect(() => {
    if (fresh.size === 0) return undefined;
    const timer = setTimeout(() => setFresh(NONE), NEW_WORK_MS);
    return () => clearTimeout(timer);
  }, [fresh]);
  return fresh;
}

/** New work on the map of Overview or Floor Planning, from the three sources of `projectMapInventoryStates`. */
export function useMapNewWork(
  inventory: { states: Readonly<Record<string, MapWorkState>>; belowZero: Readonly<Record<string, MapWorkState>> },
  { problems, countWork, problemsKnown, stockKnown }: {
    problems: Readonly<Record<string, number>>; countWork: Readonly<Record<string, { state: MapWorkState }>>; problemsKnown: boolean; stockKnown: boolean;
  },
): ReadonlySet<string> {
  const countsKnown = useCountsKnown();
  return useNewWork([
    { known: problemsKnown, states: Object.fromEntries(Object.entries(problems).filter(([, n]) => n > 0).map(([code]) => [code, 'attention' as const])) },
    { known: countsKnown, states: Object.fromEntries(Object.entries(countWork).map(([code, { state }]) => [code, state])) },
    { known: stockKnown, states: inventory.belowZero },
  ], inventory.states);
}

/** Whether the counts per location (`useLocationCountWork`) are complete: both lists, and the locations of every listed count. */
function useCountsKnown(): boolean {
  const cache = useContext(QueryClientContext);
  return cache != null && [['wms', 'recount-tasks'], ['wms', 'opening-inventory', 'progress']].every(key => cache.getQueryState(key)?.status === 'success')
    && cache.isFetching({ queryKey: ['wms', 'recount-task-locations'], predicate: query => query.state.data === undefined }) === 0;
}
