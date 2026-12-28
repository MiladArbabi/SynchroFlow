/** MAP-01 F02: what each location is known to need, from recorded stock, counts and problems only. */
import { projectLocationCountWork, projectMapInventoryStates } from 'pages/overview/mapInventoryStates';

const zone = (location_code: string, over = {}) => ({ location_code, type: 'bin', parent_location_code: null, position_x: 1, position_y: 1, rack_levels: 1, zone_type: 'pick', active: true, ...over }) as never;
const stock = (n: number) => ({ on_hand_quantity: n, available_quantity: n, reserved_quantity: 0, variants: [] });
const task = (id: string, status: string, over = {}) => ({ recount_task_id: id, status, purpose: 'recount', scope_location_code: null, assigned_to: null, claimed_by: null, ...over });
const bin = (location_code: string, progress_state: string, over = {}) => ({ recount_task_id: `t-${location_code}`, warehouse_id: 'w', location_code, status: 'dispatched', progress_state, assigned_to: null, claimed_by: null, ...over }) as never;
const me = { id: 9, manages: true };

describe('count work', () => {
  it('reads an opening count per location, and says nothing once it is complete', () => {
    const work = projectLocationCountWork([], { bins: [bin('A', 'not_started'), bin('B', 'in_progress', { status: 'counting', claimed_by: 4 }), bin('C', 'needs_review', { status: 'manual_review' }), bin('D', 'complete')], uncounted_locations: ['E'] }, {}, me);
    expect(work.A).toMatchObject({ state: 'action', label: 'Opening count due', action: { to: '/warehouse/operations?countTaskId=t-A' } });
    expect(work.B).toMatchObject({ state: 'progress', label: 'Opening count in progress' });
    expect(work.B.action).toBeUndefined();
    expect(work.C).toMatchObject({ state: 'action', label: 'Opening count needs review', action: { to: '/warehouse/operations?reviewCountId=t-C' } });
    expect(work.D).toBeUndefined();
    expect(work.E).toEqual({ state: 'action', label: 'Opening count due' });
  });
  it('places a recount only at the locations its own lines name', () => {
    const work = projectLocationCountWork([task('r1', 'dispatched'), task('r2', 'counting', { claimed_by: 9 }), task('r3', 'dispatched'), task('r4', 'draft')], undefined, { r1: ['A', 'B'], r2: ['B', 'C'], r4: ['D'] }, me);
    expect(Object.fromEntries(Object.entries(work).map(([k, v]) => [k, v.state]))).toEqual({ A: 'action', B: 'action', C: 'progress' });
    expect(work.C.action?.to).toBe('/warehouse/operations?countTaskId=r2');
  });
  it('offers review only to people who may review, and a count only to the person who may do it', () => {
    const work = projectLocationCountWork([task('r1', 'manual_review'), task('r2', 'dispatched', { assigned_to: 5 })], undefined, { r1: ['A'], r2: ['B'] }, { id: 9, manages: false });
    expect(work.A).toEqual({ state: 'action', label: 'Count needs review' });
    expect(work.B).toEqual({ state: 'action', label: 'Count due' });
  });
});

describe('states', () => {
  const zones = [zone('A'), zone('B'), zone('C'), zone('D'), zone('E'), zone('F')];
  const rack = [zone('R', { rack_levels: 2 }), ...[1, 2].map(n => zone(`R-L${n}`, { parent_location_code: 'R', rack_level: n, position_x: null, position_y: null }))];
  it('keeps recorded stock and work apart, and a problem before a due count', () => {
    const { stock: recorded, states } = projectMapInventoryStates(zones, { A: stock(3), B: stock(0), C: stock(3), D: stock(0), E: stock(-1) } as never,
      { C: { state: 'action', label: 'Count due' }, D: { state: 'progress', label: 'Count in progress' }, E: { state: 'action', label: 'Count due' } }, {});
    expect(recorded).toEqual({ A: 'stocked', B: 'empty', C: 'stocked', D: 'empty', E: 'below' });
    expect(states).toEqual({ C: 'action', D: 'progress', E: 'attention' });
  });
  it('never turns unknown stock into empty, and marks a confirmed problem', () => {
    expect(projectMapInventoryStates(zones, undefined, {}, {})).toMatchObject({ stock: undefined, states: {} });
    const { stock: recorded, states, work } = projectMapInventoryStates(zones, {}, {}, { F: 2 });
    expect(recorded).toEqual({});
    expect(states).toEqual({ F: 'attention' });
    expect(work.F).toMatchObject({ label: '2 open issues', action: { to: '/warehouse/problem-center' } });
  });
  it('a product below zero is never shown as an empty location', () => {
    const mixed = { ...stock(0), variants: [{ on_hand_quantity: 2, available_quantity: 2 }, { on_hand_quantity: -2, available_quantity: -2 }] };
    const { stock: recorded, states } = projectMapInventoryStates(zones, { A: mixed } as never, {}, {});
    expect(recorded.A).toBe('below');
    expect(states.A).toBe('attention');
  });
  it('gives every level its own stock and work, and leaves the rack to its own record', () => {
    const { stock: recorded, states } = projectMapInventoryStates(rack, { 'R-L1': stock(4), R: stock(1) } as never, { 'R-L2': { state: 'action', label: 'Count due' } }, {});
    expect(recorded).toEqual({ R: 'stocked', 'R-L1': 'stocked' });
    expect(states).toEqual({ 'R-L2': 'action' });
  });
  it('shows the stock of a location that is not on the map on the place that holds it', () => {
    const inside = [zone('P'), ...['P-1', 'P-2'].map(c => zone(c, { parent_location_code: 'P', position_x: null, position_y: null })), zone('LOST', { position_x: null, position_y: null })];
    expect(projectMapInventoryStates(inside, { 'P-1': stock(0) } as never, {}, {}).stock).toEqual({});
    expect(projectMapInventoryStates(inside, { P: stock(0), 'P-1': stock(0), 'P-2': stock(0), LOST: stock(2) } as never, {}, {}).stock).toEqual({ P: 'empty' });
    expect(projectMapInventoryStates(inside, { 'P-1': stock(3), 'P-2': stock(-1) } as never, {}, {})).toMatchObject({ stock: { P: 'stocked' }, states: { P: 'attention' } });
  });
});
