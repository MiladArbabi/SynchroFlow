// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 UX-C09 — one plain-language refresh notice.
//
// Every map surface reports its data sources through this ONE describer:
//   outdated    — a refresh failed; the last loaded data is still shown
//   unavailable — the data never loaded
//   updating    — loading now
//   healthy     — confirmed; no notice at all
// Merchant copy only: no "refresh failed", "source", "fetch" or "retry".
// `refreshable` names exactly the failed sources the single Refresh retries.

export type DataRefreshState = 'healthy' | 'outdated' | 'unavailable' | 'updating';

export interface DataRefreshSource {
  /** Plain merchant name, lower case (e.g. "stock levels"). */
  name: string;
  state: DataRefreshState;
}

export interface DataRefreshNotice {
  message: string;
  /** Names of the sources one Refresh action retries (failed ones only). */
  refreshable: string[];
}

function list(names: string[]): string {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function describeDataRefresh(sources: DataRefreshSource[]): DataRefreshNotice | null {
  const named = (state: DataRefreshState) => sources.filter((s) => s.state === state).map((s) => s.name);
  const unavailable = named('unavailable');
  const outdated = named('outdated');
  const updating = named('updating');
  const parts: string[] = [];
  if (unavailable.length) parts.push(`Couldn't load ${list(unavailable)}.`);
  if (outdated.length) parts.push(`${capitalize(list(outdated))} may be out of date.`);
  if (updating.length) parts.push(`Updating ${list(updating)}…`);
  if (!parts.length) return null;
  return { message: parts.join(' '), refreshable: [...unavailable, ...outdated] };
}
