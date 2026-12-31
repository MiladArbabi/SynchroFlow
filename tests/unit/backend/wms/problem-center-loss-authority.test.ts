/**
 * SF-INTEGRATION-RESOLUTION-AUTHORIZATION-IMPLEMENT-001 — loss-decision authority.
 *
 * Query doubles only (no pg client, connection or fixture DML). Real PostgreSQL
 * verification of the same contract remains mandatory in a separately
 * authorized disposable database environment.
 *
 *   Granted operators ('problem_center') keep ordinary resolution and release.
 *   Owner/admin ('management') alone decide write-off and discard.
 *   Refusal is 403 ACTION_FORBIDDEN, raised before any consequential read or write.
 */
import type { Knex } from 'knex';

const mockAccess = jest.fn();
const mockReceiveHeldIdentity = jest.fn();
const mockResolveReceiveHeld = jest.fn();
const mockEligibility = jest.fn();
const mockDbTransaction = jest.fn();

jest.mock('@lasyncro/backend-core/db.js', () => ({
  __esModule: true,
  default: { transaction: (...a: unknown[]) => mockDbTransaction(...a) },
  withTenant: jest.fn(), systemQuery: jest.fn(), systemTransaction: jest.fn(),
  setTenantContext: jest.fn(), runWithTenantContext: jest.fn(),
}));
jest.mock('../../../../apps/backend/src/services/permissions/problemCenterAccess.service', () => ({
  requireProblemCenterAccess: (...a: unknown[]) => mockAccess(...a),
  changeProblemCenterAccess: jest.fn(),
}));
jest.mock('../../../../apps/backend/src/services/wms/stowDestinationEligibility.service', () => {
  class StowDestinationEligibilityError extends Error {}
  return { lockStowDestinationHierarchy: jest.fn(), assertStowDestinationEligible: jest.fn(), StowDestinationEligibilityError };
});
jest.mock('../../../../apps/backend/src/services/wms/stowLocationCapacity.service', () => {
  class LocationCapacityExceededError extends Error {}
  return { assertStowLocationCapacity: jest.fn(), isLocationCapacityEnforced: jest.fn(), LocationCapacityExceededError };
});
jest.mock('../../../../apps/backend/src/services/wms/locationIdentity.service', () => {
  class LocationIdentityAmbiguousError extends Error {}
  const resolveLocationIdentity = jest.fn(async (..._args: unknown[]) => ({ location_code: 'PB' }));
  // Stored proof: the double resolves codes only, so both resolvers give the same answer.
  const resolveStoredLocationScan = jest.fn((...args: unknown[]) => resolveLocationIdentity(...args));
  return { resolveLocationIdentity, resolveStoredLocationScan, LocationIdentityAmbiguousError };
});
jest.mock('../../../../apps/backend/src/services/inventory/scanActTerminalNoncommitment.service', () => ({
  assertScanActOperationOpen: jest.fn(), assertScanActRecoveryRequest: jest.fn(), recordScanActNoncommitment: jest.fn(),
}));
jest.mock('../../../../apps/backend/src/services/audit/operatorAudit.service', () => ({ writeAuditLog: jest.fn() }));
jest.mock('../../../../apps/backend/src/services/shop-snapshot/enqueueShopSnapshotJob', () => ({ enqueueShopSnapshotJob: jest.fn() }));
jest.mock('../../../../apps/backend/src/services/wms/receiveHeldResolution.service', () => {
  class ReceiveHeldResolutionError extends Error {}
  return {
    readReceiveHeldTaskIdentity: (...a: unknown[]) => mockReceiveHeldIdentity(...a),
    resolveReceiveHeldTask: (...a: unknown[]) => mockResolveReceiveHeld(...a),
    ReceiveHeldResolutionError,
  };
});
jest.mock('../../../../apps/backend/src/services/wms/problemCenterResolutionPolicy', () => ({
  ...jest.requireActual('../../../../apps/backend/src/services/wms/problemCenterResolutionPolicy'),
  evaluateProblemResolutionEligibility: (...a: unknown[]) => mockEligibility(...a),
}));

type Settle = (trx: Knex.Transaction, shop: number, actor: number, body: any) => Promise<unknown>;
let settleExactRegistration: Settle, settleAggregateRegistration: Settle, settleCohortRegistration: Settle;
let resolveProblemBinIncident: (trx: Knex.Transaction, input: any) => Promise<unknown>;
let cohortMembershipFingerprint: (ids: string[]) => string;
let httpResolveProblemTask: (req: any, res: any) => Promise<unknown>;

beforeAll(() => {
  process.env.SHOPIFY_API_KEY ??= 'ci-shopify-key';
  process.env.SHOPIFY_API_SECRET ??= 'ci-shopify-secret';
  process.env.SHOPIFY_API_VERSION ??= '2025-04';
  /* eslint-disable @typescript-eslint/no-require-imports */
  ({ settleExactRegistration, settleAggregateRegistration, settleCohortRegistration } =
    require('../../../../apps/backend/src/services/inventory/problemBinRegistrationResolution.service'));
  ({ resolveProblemBinIncident } = require('../../../../apps/backend/src/services/inventory/problemBinResolution.service'));
  ({ cohortMembershipFingerprint } = require('../../../../apps/backend/src/services/inventory/problemBinRegistration.service'));
  ({ httpResolveProblemTask } = require('../../../../apps/backend/src/api/wms/wms.controller'));
  /* eslint-enable @typescript-eslint/no-require-imports */
});

const previousFlag = process.env.PROBLEM_BIN_REGISTRATION_ENABLED;
beforeEach(() => {
  jest.clearAllMocks();
  process.env.PROBLEM_BIN_REGISTRATION_ENABLED = 'true';
});
afterAll(() => {
  if (previousFlag === undefined) delete process.env.PROBLEM_BIN_REGISTRATION_ENABLED;
  else process.env.PROBLEM_BIN_REGISTRATION_ENABLED = previousFlag;
});

const SHOP = 7, ACTOR = 11;
const OP = '00000000-0000-4000-8000-000000000001';
const REG = '00000000-0000-4000-8000-000000000002';
const VARIANT = '00000000-0000-4000-8000-000000000003';
const TASK = '00000000-0000-4000-8000-000000000004';
const MEMBERS = ['00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000b'];
const FORBIDDEN = { statusCode: 403, errorCode: 'ACTION_FORBIDDEN' };

/** Records every write; serves fixed rows for reads. */
function queryDouble(rows: Record<string, unknown> = {}) {
  const mutations: string[] = [];
  const trx: any = jest.fn((table: string) => {
    const q: any = {};
    for (const k of ['where', 'whereIn', 'whereNull', 'orderBy', 'forUpdate', 'forShare', 'noWait', 'select', 'onConflict', 'merge', 'ignore', 'returning', 'join', 'leftJoin'])
      q[k] = jest.fn(() => q);
    q.first = jest.fn(async () => rows[table]);
    q.update = jest.fn(async () => { mutations.push(`update:${table}`); return 1; });
    q.insert = jest.fn(() => { mutations.push(`insert:${table}`); return q; });
    q.del = jest.fn(async () => { mutations.push(`delete:${table}`); return 1; });
    return q;
  });
  trx.raw = jest.fn(async () => ({ rows: [] }));
  trx.fn = { now: () => 'now' };
  return { trx: trx as Knex.Transaction & jest.Mock, mutations };
}

const exactBody = (action: 'release' | 'write_off') => ({
  operation_id: OP, registration_id: REG, action, problem_bin_scan: 'PB', lasyncro_unit_id: 'LSU-one',
  ...(action === 'release' ? { destination_scan: 'PICK' } : { write_off_reason: 'damaged' }),
});
const aggregateBody = (action: 'release' | 'write_off') => ({
  operation_id: OP, registration_id: REG, mode: 'quantity', representation: 'aggregate_counted', variant_id: VARIANT,
  action, problem_bin_scan: 'PB', product_scan: 'LSP-product', quantity: 2, expected_version: 0,
  ...(action === 'release' ? { destination_scan: 'PICK' } : { write_off_reason: 'damaged' }),
});
const cohortBody = (action: 'release' | 'write_off') => ({
  ...aggregateBody(action), representation: 'whole_cohort', member_ids: MEMBERS,
  cohort_fingerprint: cohortMembershipFingerprint(MEMBERS),
});

// ── G3: registration settlement (exact, aggregate, cohort) ────────────────────
describe('G3 registration settlement', () => {
  const paths: Array<[string, () => Settle, (a: 'release' | 'write_off') => object]> = [
    ['exact', () => settleExactRegistration, exactBody],
    ['aggregate', () => settleAggregateRegistration, aggregateBody],
    ['cohort', () => settleCohortRegistration, cohortBody],
  ];

  it.each(paths)('%s write-off by a granted operator is 403 ACTION_FORBIDDEN after only the replay lookup, with no write', async (_n, settle, body) => {
    mockAccess.mockResolvedValue('problem_center');
    const { trx, mutations } = queryDouble();
    await expect(settle()(trx, SHOP, ACTOR, body('write_off'))).rejects.toMatchObject(FORBIDDEN);
    // Only the read-only receipt lookup precedes the refusal: no custody read, no lock, no write.
    expect(trx.mock.calls.map(([t]) => t)).toEqual(['problem_bin_registration_resolutions']);
    expect(mutations).toEqual([]);
  });

  it.each(paths)('%s: revoked actor recovers their own historical write-off receipt with no write', async (_n, settle, body) => {
    mockAccess.mockResolvedValue('problem_center'); // authority revoked since the decision
    const request = body('write_off');
    const receipt = { outcome: 'written_off', authority: 'management', registration_id: REG };
    const { trx, mutations } = queryDouble({ problem_bin_registration_resolutions: { operator_id: ACTOR, request, result: receipt } });
    await expect(settle()(trx, SHOP, ACTOR, request)).resolves.toEqual(receipt);
    expect(trx.mock.calls.map(([t]) => t)).toEqual(['problem_bin_registration_resolutions']);
    expect(mutations).toEqual([]);
  });

  it.each(paths)('%s: replay keeps actor and payload identity (foreign or changed receipt conflicts, no write)', async (_n, settle, body) => {
    mockAccess.mockResolvedValue('problem_center');
    const request = body('write_off');
    for (const prior of [
      { operator_id: ACTOR + 1, request, result: {} },
      { operator_id: ACTOR, request: { ...request, write_off_reason: 'defective' }, result: {} },
    ]) {
      const { trx, mutations } = queryDouble({ problem_bin_registration_resolutions: prior });
      await expect(settle()(trx, SHOP, ACTOR, request)).rejects.toMatchObject({ errorCode: 'PROBLEM_BIN_REPLAY_CONFLICT' });
      expect(mutations).toEqual([]);
    }
  });

  it.each(paths)('%s release by a granted operator passes authority (reaches custody reads)', async (_n, settle, body) => {
    mockAccess.mockResolvedValue('problem_center');
    const { trx, mutations } = queryDouble();
    const outcome = await settle()(trx, SHOP, ACTOR, body('release')).then(() => null, (e) => e);
    expect(outcome?.errorCode).not.toBe('ACTION_FORBIDDEN');
    expect(trx).toHaveBeenCalled();
    expect(mutations).toEqual([]); // double serves no custody: refused downstream, nothing written
  });

  it.each(paths)('%s write-off by owner/admin passes authority (reaches custody reads)', async (_n, settle, body) => {
    mockAccess.mockResolvedValue('management');
    const { trx } = queryDouble();
    const outcome = await settle()(trx, SHOP, ACTOR, body('write_off')).then(() => null, (e) => e);
    expect(outcome?.errorCode).not.toBe('ACTION_FORBIDDEN');
    expect(trx).toHaveBeenCalled();
  });

  it.each(paths)('%s: a non-member still gets the existing access refusal', async (_n, settle, body) => {
    mockAccess.mockRejectedValue(Object.assign(new Error('x'), { statusCode: 403, errorCode: 'PROBLEM_CENTER_ACCESS_FORBIDDEN' }));
    const { trx } = queryDouble();
    await expect(settle()(trx, SHOP, ACTOR, body('write_off'))).rejects.toMatchObject({ errorCode: 'PROBLEM_CENTER_ACCESS_FORBIDDEN' });
    expect(trx).not.toHaveBeenCalled();
  });
});

// ── G2: Problem Bin incident resolution ──────────────────────────────────────
describe('G2 Problem Bin incident resolution', () => {
  const custody = {
    problem_center_tasks: { lasyncro_unit_id: 'LSU-one', status: 'open', problem_bin_location: 'PB', lasyncro_variant_id: VARIANT },
    inventory_units: { lasyncro_unit_id: 'LSU-one', lasyncro_variant_id: VARIANT, status: 'quarantined', current_location_code: 'PB' },
    problem_bin_custody_events: { problem_bin_location: 'PB', quarantine_reason: 'routine' },
    'warehouse_locations as wl': { location_code: 'PICK' },
    shop_wms_settings: { problem_bin_location: 'PB' },
  };
  const input = (action: 'release' | 'write_off') => ({
    shopId: SHOP, actorId: ACTOR, problemTaskId: TASK, problemBinScan: 'PB', unitScan: 'LSU-one', deviceEventId: OP, action,
    ...(action === 'release' ? { destinationScan: 'PICK' } : { writeOffReason: 'damaged' }),
  });

  it('write-off by a granted operator is 403 ACTION_FORBIDDEN with no consequential write', async () => {
    mockAccess.mockResolvedValue('problem_center');
    const { trx, mutations } = queryDouble(custody);
    await expect(resolveProblemBinIncident(trx, input('write_off'))).rejects.toMatchObject(FORBIDDEN);
    expect(mutations).toEqual([]);
  });

  it('revoked actor recovers their own historical write-off event with no write', async () => {
    mockAccess.mockResolvedValue('problem_center');
    const prior = { problem_task_id: TASK, outcome: 'written_off', operator_id: ACTOR, problem_bin_scan: 'PB', unit_scan: 'LSU-one',
      destination_scan: null, write_off_reason: 'damaged', result: { outcome: 'written_off', authority: 'management' } };
    const { trx, mutations } = queryDouble({ ...custody, problem_bin_resolution_events: prior });
    await expect(resolveProblemBinIncident(trx, input('write_off'))).resolves.toEqual({ ...prior.result, replayed: true });
    expect(mutations).toEqual([]);
  });

  it('release by a granted operator still settles (authority problem_center)', async () => {
    mockAccess.mockResolvedValue('problem_center');
    const { resolveLocationIdentity } = jest.requireMock('../../../../apps/backend/src/services/wms/locationIdentity.service');
    (resolveLocationIdentity as jest.Mock).mockImplementation(async (_t: unknown, _s: unknown, scan: string) => ({ location_code: scan }));
    const { trx, mutations } = queryDouble(custody);
    await expect(resolveProblemBinIncident(trx, input('release'))).resolves.toMatchObject({ outcome: 'released', authority: 'problem_center' });
    expect(mutations).toContain('insert:problem_bin_resolution_events');
  });

  it('write-off by owner/admin still settles (authority management)', async () => {
    mockAccess.mockResolvedValue('management');
    const { trx, mutations } = queryDouble(custody);
    await expect(resolveProblemBinIncident(trx, input('write_off'))).resolves.toMatchObject({ outcome: 'written_off', authority: 'management' });
    expect(mutations).toContain('insert:problem_bin_resolution_events');
  });
});

// ── G1: generic Problem Center resolution ─────────────────────────────────────
describe('G1 generic Problem Center resolution', () => {
  async function call(action: string, authority: 'management' | 'problem_center', rows: Record<string, unknown> = {},
    identity: unknown = { problem_task_id: TASK, lasyncro_unit_id: 'LSU-one' }, deviceEventId: string | null = OP, notes: string | null = null) {
    mockAccess.mockResolvedValue(authority);
    mockReceiveHeldIdentity.mockResolvedValue(identity);
    mockResolveReceiveHeld.mockResolvedValue({ problem_task_id: TASK, resolved: true, resolution_action: action });
    const { trx, mutations } = queryDouble(rows);
    mockDbTransaction.mockImplementation(async (work: (t: unknown) => unknown) => work(trx));
    let status = 200; let json: any;
    const res: any = { status(c: number) { status = c; return res; }, json(b: unknown) { json = b; return res; } };
    await httpResolveProblemTask({ user: { shopId: SHOP, userId: ACTOR }, params: { taskId: TASK },
      body: { resolution_action: action, resolution_notes: notes, ...(deviceEventId === null ? {} : { device_event_id: deviceEventId }) } } as any, res);
    return { status, json, mutations, tables: (trx as jest.Mock).mock.calls.map(([t]) => t) };
  }

  it.each(['discard', 'write_off'])('%s by a granted operator is 403 ACTION_FORBIDDEN after only the replay lookup, with no write', async (action) => {
    const r = await call(action, 'problem_center');
    expect(r.status).toBe(403);
    expect(r.json).toMatchObject({ error: 'ACTION_FORBIDDEN', code: 'ACTION_FORBIDDEN' });
    expect(mockResolveReceiveHeld).not.toHaveBeenCalled();
    expect(r.tables.every((t: string) => ['problem_center_tasks', 'receive_held_recovery_events'].includes(t))).toBe(true);
    expect(r.mutations).toEqual([]);
  });

  it.each(['discard', 'write_off'])('generic (non Receive-held) %s by a granted operator is 403 with no task lock or write', async (action) => {
    const r = await call(action, 'problem_center', {}, null);
    expect(r.status).toBe(403);
    expect(r.tables).toEqual([]);
    expect(r.mutations).toEqual([]);
  });

  it.each(['discard', 'write_off'])('revoked actor recovers a recorded Receive-held %s receipt with no write', async (action) => {
    const r = await call(action, 'problem_center', {
      problem_center_tasks: { source: 'receive', lasyncro_unit_id: 'LSU-one', resolution_action: action, resolution_notes: null },
      receive_held_recovery_events: { outcome: 'discarded', device_event_id: OP, recorded_by: ACTOR, shop_id: SHOP, problem_task_id: TASK, lasyncro_unit_id: 'LSU-one' },
    });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ problem_task_id: TASK, resolution_action: action, replayed: true, device_event_id: OP });
    expect(mockResolveReceiveHeld).not.toHaveBeenCalled();
    expect(r.mutations).toEqual([]);
  });

  it('Receive-held replay keeps payload identity: another device event or action is refused, no write', async () => {
    const rows = {
      problem_center_tasks: { source: 'receive', lasyncro_unit_id: 'LSU-one', resolution_action: 'discard', resolution_notes: null },
      receive_held_recovery_events: { outcome: 'discarded', device_event_id: OP, recorded_by: ACTOR, shop_id: SHOP, problem_task_id: TASK, lasyncro_unit_id: 'LSU-one' },
    };
    for (const r of [
      await call('discard', 'problem_center', rows, undefined, '00000000-0000-4000-8000-0000000000ff'),
      await call('write_off', 'problem_center', rows),
    ]) {
      expect(r.status).toBe(403);
      expect(r.mutations).toEqual([]);
    }
    expect(mockResolveReceiveHeld).not.toHaveBeenCalled();
  });

  it.each(['foreign actor', 'foreign tenant', 'foreign unit', 'changed notes', 'missing operation'])('Receive-held disposal refuses %s with zero mutations', async (mismatch) => {
    const task = { source: 'receive', lasyncro_unit_id: 'LSU-one', resolution_action: 'discard', resolution_notes: mismatch === 'changed notes' ? 'different' : null };
    const event = { outcome: 'discarded', device_event_id: OP, recorded_by: mismatch === 'foreign actor' ? ACTOR + 1 : ACTOR,
      shop_id: mismatch === 'foreign tenant' ? SHOP + 1 : SHOP, problem_task_id: TASK,
      lasyncro_unit_id: mismatch === 'foreign unit' ? 'LSU-other' : 'LSU-one' };
    const r = await call('discard', 'problem_center', { problem_center_tasks: task, receive_held_recovery_events: event }, undefined,
      mismatch === 'missing operation' ? null : OP);
    expect(r.status).toBe(403);
    expect(r.mutations).toEqual([]);
    expect(mockResolveReceiveHeld).not.toHaveBeenCalled();
  });

  it.each([' damaged ', '', '   '])('same actor recovers historical receipt with normalized notes %j', async (notes) => {
    const r = await call('discard', 'problem_center', {
      problem_center_tasks: { source: 'receive', lasyncro_unit_id: 'LSU-one', resolution_action: 'discard', resolution_notes: notes.trim() || null },
      receive_held_recovery_events: { outcome: 'discarded', device_event_id: OP, recorded_by: ACTOR, shop_id: SHOP, problem_task_id: TASK, lasyncro_unit_id: 'LSU-one' },
    }, undefined, OP, notes);
    expect(r.status).toBe(200);
    expect(r.json.replayed).toBe(true);
    expect(r.mutations).toEqual([]);
    expect(mockResolveReceiveHeld).not.toHaveBeenCalled();
  });

  it('operator disposal without operation identity returns 403', async () => {
    const r = await call('discard', 'problem_center', {}, undefined, null);
    expect(r.status).toBe(403);
    expect(r.mutations).toEqual([]);
  });

  it.each(['re_stow', 'find_replacement', 'quarantine'])('%s by a granted operator keeps ordinary resolution', async (action) => {
    const r = await call(action, 'problem_center');
    expect(r.status).toBe(200);
    expect(mockResolveReceiveHeld).toHaveBeenCalledTimes(1);
  });

  it.each(['discard', 'write_off'])('%s by owner/admin keeps the loss decision', async (action) => {
    const r = await call(action, 'management');
    expect(r.status).toBe(200);
    expect(mockResolveReceiveHeld).toHaveBeenCalledTimes(1);
  });

  it('a caller without Problem Center access keeps the existing refusal contract', async () => {
    mockAccess.mockRejectedValue(Object.assign(new Error('x'), { statusCode: 403, errorCode: 'PROBLEM_CENTER_ACCESS_FORBIDDEN' }));
    mockDbTransaction.mockImplementation(async (work: (t: unknown) => unknown) => work(queryDouble().trx));
    let status = 200; let json: any;
    const res: any = { status(c: number) { status = c; return res; }, json(b: unknown) { json = b; return res; } };
    await httpResolveProblemTask({ user: { shopId: SHOP, userId: ACTOR }, params: { taskId: TASK },
      body: { resolution_action: 're_stow' } } as any, res);
    expect({ status, json }).toEqual({ status: 403, json: { code: 'PROBLEM_CENTER_ACCESS_FORBIDDEN' } });
  });
});
