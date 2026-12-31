/**
 * MAP-01 VISUAL-SEMANTICS-01 — what is recorded at each location on the map, and what it needs. Shared by Overview and Floor Planning.
 *
 * Sources, all existing: recorded stock per exact location, count tasks and their lines, the opening count per location, and
 * confirmed problems. Nothing is derived from a missing record: a location without one stays out of the result.
 */
import type { LocationStockDetail, MapLegendItem, MapStockState, MapWorkState, WarehouseZone } from '@lasyncro/shared/ui';
import { rackLevelIndex } from '@lasyncro/shared';
import type { OpeningInventoryBin } from 'hooks/useActivationChecklist';
import { stockQuality } from './overviewMapStock';

export interface LocationWork {
  state: MapWorkState;
  label: string;
  /** Existing workflow for this work; absent when this person cannot open it. */
  action?: { label: string; to: string };
}
/** What this needs to know of a location; Overview and Floor Planning load slightly different records. */
type PlacedLocation = Pick<WarehouseZone, 'location_code' | 'parent_location_code' | 'position_x' | 'position_y' | 'rack_level'> & { type: string };
export interface CountTask {
  recount_task_id: string;
  status: string;
  purpose?: string | null;
  scope_location_code?: string | null;
  assigned_to: number | null;
  claimed_by: number | null;
}
export interface OpeningCountView { bins?: readonly OpeningInventoryBin[]; uncounted_locations?: readonly string[] }

// Highest first: a problem, then work that waits for someone, then work under way.
const PRECEDENCE: readonly MapWorkState[] = ['attention', 'action', 'progress'];

/** What is recorded, in the symbols of the map. */
export const STOCK_LEGEND: readonly MapLegendItem[] = [
  { mark: 'stocked', label: 'Stock recorded' }, { mark: 'empty', label: '0 units' }, { mark: 'unknown', label: 'No stock record' },
];
export const WORK_LEGEND: readonly MapLegendItem[] = [
  { mark: 'action', label: 'Action required' }, { mark: 'progress', label: 'In progress' }, { mark: 'attention', label: 'Needs attention' },
];

/** `linesByTask` holds the locations each task's own lines name; a task whose locations are not known is not placed. */
export function projectLocationCountWork(
  tasks: readonly CountTask[], opening: OpeningCountView | undefined,
  linesByTask: Readonly<Record<string, readonly string[]>>, person: { id: number | null; manages: boolean },
): Record<string, LocationWork> {
  const work: Record<string, LocationWork> = {};
  const add = (code: string, next: LocationWork) => {
    if (!work[code] || PRECEDENCE.indexOf(next.state) < PRECEDENCE.indexOf(work[code].state)) work[code] = next;
  };
  const describe = (task: Pick<CountTask, 'recount_task_id' | 'status' | 'assigned_to' | 'claimed_by'>, name: string): LocationWork | null => {
    const id = encodeURIComponent(task.recount_task_id);
    if (task.status === 'manual_review') return { state: 'action', label: `${name} needs review`,
      ...(person.manages ? { action: { label: 'Review count →', to: `/warehouse/operations?reviewCountId=${id}` } } : {}) };
    // The same rule Warehouse Operations applies when a count is opened from a link.
    const mine = task.status === 'dispatched' ? task.assigned_to === null || task.assigned_to === person.id : task.claimed_by !== null && task.claimed_by === person.id;
    const action = (label: string) => mine ? { action: { label, to: `/warehouse/operations?countTaskId=${id}` } } : {};
    if (task.status === 'dispatched') return { state: 'action', label: `${name} due`, ...action('Open count →') };
    if (task.status === 'claimed' || task.status === 'counting') return { state: 'progress', label: `${name} in progress`, ...action('Continue count →') };
    return null;
  };
  for (const task of tasks) {
    if (task.purpose === 'opening_inventory') continue;
    const next = describe(task, 'Count');
    if (next) for (const code of task.scope_location_code ? [task.scope_location_code] : linesByTask[task.recount_task_id] ?? []) add(code, next);
  }
  for (const bin of opening?.bins ?? []) {
    if (bin.progress_state === 'complete') continue;
    // A cancelled opening count also waits for review, but there is no count left to open.
    const next = describe(bin, 'Opening count') ?? (bin.progress_state === 'needs_review' ? { state: 'action' as const, label: 'Opening count needs review' } : null);
    if (next) add(bin.location_code, next);
  }
  for (const code of opening?.uncounted_locations ?? []) add(code, { state: 'action', label: 'Opening count due' });
  return work;
}

/**
 * Stock and work of every address on the map, kept apart: work never says what is recorded, and stock never says what to do.
 * `stock` is undefined until stock has been loaded. Stock of a location that is not on the map itself is shown on the placed
 * location that holds it; which shelf it is on is then not known.
 */
export function projectMapInventoryStates(
  zones: readonly PlacedLocation[], inspection: Readonly<Record<string, LocationStockDetail>> | undefined,
  countWork: Readonly<Record<string, LocationWork>>, problems: Readonly<Record<string, number>>,
): { stock: Record<string, MapStockState> | undefined; states: Record<string, MapWorkState>; work: Record<string, LocationWork>; belowZero: Record<string, MapWorkState> } {
  const states: Record<string, MapWorkState> = {}, belowZero: Record<string, MapWorkState> = {}, work: Record<string, LocationWork> = {};
  const byCode = new Map(zones.map((zone) => [zone.location_code, zone])), levels = rackLevelIndex(zones);
  // A bin inside another bin or a shelf is not drawn, also when it has a position (`floorObjects`): what holds it shows it.
  const inside = (zone: PlacedLocation) => zone.type === 'bin' && ['bin', 'shelf'].includes(byCode.get(zone.parent_location_code ?? '')?.type ?? '');
  const placed = zones.filter((zone) => zone.type !== 'warehouse' && zone.position_x != null && zone.position_y != null && !inside(zone));
  const shown = new Set(placed.flatMap((zone) => [zone.location_code, ...(levels.get(zone.location_code) ?? []).map((level) => level.code)]));
  const placeOf = (code: string) => {
    let at = byCode.get(code);
    for (let steps = 0; at && !shown.has(at.location_code) && steps < 8; steps++) at = at.parent_location_code ? byCode.get(at.parent_location_code) : undefined;
    return at && shown.has(at.location_code) ? at.location_code : undefined;
  };
  const records = new Map<string, { details: LocationStockDetail[]; missing: number }>();
  for (const zone of zones) {
    const code = zone.location_code, place = placeOf(code), detail = inspection?.[code];
    if (place) {
      const at = records.get(place) ?? { details: [], missing: 0 };
      if (detail) at.details.push(detail);
      // The place itself is a container here: only a location inside it that has no record leaves it unconfirmed.
      else if (code !== place) at.missing++;
      records.set(place, at);
      if (detail && stockQuality(detail) === 'Phantom') states[place] = belowZero[place] = 'attention';
    }
    if (!shown.has(code)) continue;
    const count = problems[code] ?? 0;
    if (count > 0) work[code] = { state: 'attention', label: `${count} open ${count === 1 ? 'issue' : 'issues'}`, action: { label: 'Open Problem Center →', to: '/warehouse/problem-center' } };
    else if (countWork[code]) work[code] = countWork[code];
    if (work[code]) states[code] = states[code] ?? work[code].state;
  }
  if (!inspection) return { stock: undefined, states, work, belowZero };
  const stock: Record<string, MapStockState> = {};
  for (const [place, { details, missing }] of records) {
    if (details.length === 0) continue;
    if (details.some((detail) => detail.on_hand_quantity > 0)) stock[place] = 'stocked';
    else if (details.some((detail) => detail.on_hand_quantity < 0 || detail.variants.some((v) => v.on_hand_quantity < 0))) stock[place] = 'below';
    else if (missing === 0) stock[place] = 'empty';
  }
  return { stock, states, work, belowZero };
}

/** VC20: the layers of the Overview map that a person can show or hide. */
export interface MapLayers { stock: boolean; action: boolean; progress: boolean }

/**
 * The most urgent mark of each location among the layers that are shown. A stock discrepancy is a problem and is always shown;
 * a problem and waiting work belong to what needs action, and started work to what is in progress. A mark that a more urgent one hid appears once that is off.
 */
export function visibleWorkStates(
  inventory: Pick<ReturnType<typeof projectMapInventoryStates>, 'states' | 'work' | 'belowZero'>, countWork: Readonly<Record<string, LocationWork>>, layers: MapLayers,
): Record<string, MapWorkState> {
  const shown: Record<string, MapWorkState> = {};
  for (const code of Object.keys(inventory.states)) {
    const work = inventory.work[code];
    const states = [...(work ? [work.state, countWork[code]?.state] : [])].filter(state => state && (state === 'progress' ? layers.progress : layers.action));
    if (inventory.belowZero[code]) states.push(inventory.belowZero[code]);
    const first = PRECEDENCE.find(state => states.includes(state));
    if (first) shown[code] = first;
  }
  return shown;
}
