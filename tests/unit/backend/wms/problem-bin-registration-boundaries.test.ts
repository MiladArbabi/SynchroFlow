import type { Knex } from 'knex';
import db from '@lasyncro/backend-core/db.js';
import { inspectFreeStow, inspectFreeStowQuantity } from 'api-src/services/wms/freeStow.service';
import { inspectRegistration, inspectAggregateRegistration, inspectCohortRegistration } from 'api-src/services/inventory/problemBinRegistration.service';
import { settleExactRegistration, settleAggregateRegistration, settleCohortRegistration } from 'api-src/services/inventory/problemBinRegistrationResolution.service';
import { httpRegistrationOutcome } from 'api-src/api/wms/problemBinRegistration.controller';
import { resolveLocationIdentity } from 'api-src/services/wms/locationIdentity.service';
import { requireProblemCenterAccess } from 'api-src/services/permissions/problemCenterAccess.service';
import { lockStowDestinationHierarchy, assertStowDestinationEligible } from 'api-src/services/wms/stowDestinationEligibility.service';

jest.mock('@lasyncro/backend-core/db.js', () => ({ __esModule: true, default: { transaction: jest.fn() } }));
jest.mock('api-src/services/wms/locationIdentity.service', () => ({ resolveLocationIdentity: jest.fn() }));
jest.mock('api-src/services/wms/receiveHeldCustody.service', () => ({ resolveActiveProblemBin: jest.fn(async () => ({ location_code: 'PB' })) }));
jest.mock('api-src/services/wms/stowDestinationEligibility.service', () => ({ lockStowDestinationHierarchy: jest.fn(), assertStowDestinationEligible: jest.fn() }));
jest.mock('api-src/services/wms/stowLocationCapacity.service', () => ({ assertStowLocationCapacity: jest.fn(), isLocationCapacityEnforced: jest.fn() }));
jest.mock('api-src/services/audit/operatorAudit.service', () => ({ writeAuditLog: jest.fn() }));
jest.mock('api-src/services/shop-snapshot/enqueueShopSnapshotJob', () => ({ enqueueShopSnapshotJob: jest.fn() }));
jest.mock('api-src/services/permissions/problemCenterAccess.service', () => ({ requireProblemCenterAccess: jest.fn(async () => 'management'), changeProblemCenterAccess: jest.fn() }));
jest.mock('api-src/services/inventory/problemBinQuarantine.service', () => ({ problemBinError: (code: string, statusCode = 409) => Object.assign(new Error(code), { errorCode: code, statusCode }) }));

const SHOP = 7, ACTOR = 11, OP = '00000000-0000-4000-8000-000000000001';
const locations: Record<string, any> = {
  ROOT: { location_code: 'ROOT', type: 'warehouse', active: true, warehouse_id: 'warehouse', parent_location_code: null, zone_type: null },
  STORAGE: { location_code: 'STORAGE', type: 'bin', active: true, warehouse_id: 'warehouse', parent_location_code: 'ROOT', zone_type: 'storage' },
  PICK: { location_code: 'PICK', type: 'bin', active: true, warehouse_id: 'warehouse', parent_location_code: 'ROOT', zone_type: 'pick' },
  PB: { location_code: 'PB', type: 'bin', active: true, warehouse_id: 'warehouse', parent_location_code: 'ROOT', zone_type: 'problem' },
};
// Query-double only: no pg client, connection or fixture DML. A real active
// Stow observation deliberately stops each registration reader AFTER location
// admission, proving storage does not bypass existing custody protections.
function sourceTrx() {
  const trx: any = jest.fn((table: string) => {
    const filters: Record<string, unknown> = {};
    const rows = () => table === 'stow_tasks' ? [{ stow_task_id: 'active-stow' }]
      : table === 'variants' ? [{ lasyncro_variant_id: 'variant', lasyncro_barcode: 'LSP-product' }] : [];
    const q: any = {};
    for (const key of ['whereIn', 'whereNull', 'orderBy', 'forUpdate', 'forShare', 'noWait', 'limit']) q[key] = jest.fn(() => q);
    q.where = jest.fn((key: any, value?: unknown) => { if (typeof key === 'object') Object.assign(filters, key); else if (typeof key === 'string') filters[key] = value; return q; });
    q.first = jest.fn(async (...columns: string[]) => {
      if (table === 'warehouses') return { root_location_code: 'ROOT' };
      if (table === 'warehouse_locations') return locations[String(filters.location_code)];
      if (table === 'inventory_units') return filters.lasyncro_unit_id === 'LSU-one' ? { status: 'stowed', current_location_code: 'STORAGE', receive_job_line_id: 'receive', identity_unverified: false, held_placed_at: null, quarantined_from_location: null } : undefined;
      if (table === 'variants' && columns[0] !== 'lasyncro_variant_id') return { lasyncro_variant_id: 'variant' };
      return undefined;
    });
    q.select = jest.fn(() => q);
    q.then = (yes: any, no: any) => Promise.resolve(rows()).then(yes, no);
    return q;
  });
  trx.raw = jest.fn();
  return trx as Knex.Transaction;
}
beforeEach(() => {
  jest.clearAllMocks();
  (resolveLocationIdentity as jest.Mock).mockImplementation(async (_trx, shop, scan) => shop === SHOP ? locations[scan] : undefined);
});

describe('F1 registration storage source and unchanged Free Stow admission', () => {
  it.each([
    ['exact', (trx: Knex.Transaction) => inspectRegistration(trx, SHOP, 'LSU-one', 'PB')],
    ['aggregate', (trx: Knex.Transaction) => inspectAggregateRegistration(trx, SHOP, ACTOR, 'LSP-product', 'STORAGE', 'PB')],
    ['cohort', (trx: Knex.Transaction) => inspectCohortRegistration(trx, SHOP, ACTOR, 'LSP-product', 'STORAGE', 'PB')],
  ])('%s storage source reaches and preserves active-Stow refusal', async (_kind, inspect) => {
    await expect(inspect(sourceTrx())).rejects.toMatchObject({ errorCode: 'FREE_STOW_ASSIGNED_STOW_REQUIRED' });
  });
  it.each([
    ['exact source', (trx: Knex.Transaction) => inspectFreeStow(trx, SHOP, 'STORAGE')],
    ['quantity source', (trx: Knex.Transaction) => inspectFreeStowQuantity(trx, SHOP, 'STORAGE', undefined, 'LSP-product', ACTOR)],
    ['exact destination', (trx: Knex.Transaction) => inspectFreeStow(trx, SHOP, 'PICK', 'STORAGE')],
    ['quantity destination', (trx: Knex.Transaction) => inspectFreeStowQuantity(trx, SHOP, 'PICK', 'STORAGE', 'LSP-product', ACTOR)],
  ])('Free Stow still refuses storage %s', async (_kind, inspect) => {
    await expect(inspect(sourceTrx())).rejects.toMatchObject({ errorCode: 'FREE_STOW_LOCATION_INELIGIBLE' });
  });
  it('registration refuses a structural storage source before custody evaluation', async () => {
    (assertStowDestinationEligible as jest.Mock).mockImplementation(async (_trx, _shop, code) => {
      if (code === 'STORAGE') throw Object.assign(new Error('STOW_DESTINATION_STRUCTURAL'), { code: 'STOW_DESTINATION_STRUCTURAL' });
    });
    try {
      await expect(inspectRegistration(sourceTrx(), SHOP, 'LSU-one', 'PB')).rejects.toMatchObject({ code: 'STOW_DESTINATION_STRUCTURAL' });
    } finally { (assertStowDestinationEligible as jest.Mock).mockReset(); }
  });
  it('registration does not admit a source resolved outside the tenant', async () => {
    await expect(inspectAggregateRegistration(sourceTrx(), 99, ACTOR, 'LSP-product', 'STORAGE', 'PB')).rejects.toMatchObject({ errorCode: 'FREE_STOW_LOCATION_INELIGIBLE' });
  });
});

describe('F2 exact settlement authority without a rollout switch', () => {
  const saved = process.env.PROBLEM_BIN_REGISTRATION_ENABLED;
  afterEach(() => { if (saved === undefined) delete process.env.PROBLEM_BIN_REGISTRATION_ENABLED; else process.env.PROBLEM_BIN_REGISTRATION_ENABLED = saved; });
  it.each([undefined, 'false', 'TRUE', '1'].flatMap(flag => ['release', 'write_off'].map(action => [flag, action] as const)))('flag %s does not bypass %s resolver authority', async (flag, action) => {
    if (flag === undefined) delete process.env.PROBLEM_BIN_REGISTRATION_ENABLED; else process.env.PROBLEM_BIN_REGISTRATION_ENABLED = flag;
    (requireProblemCenterAccess as jest.Mock).mockRejectedValueOnce(new Error('AUTHORITY_REQUIRED'));
    const trx = jest.fn(() => { throw new Error('UNEXPECTED_DATABASE_ACCESS'); });
    await expect(settleExactRegistration(trx as unknown as Knex.Transaction, SHOP, ACTOR, { operation_id: OP, registration_id: OP, action: action as 'release' | 'write_off', problem_bin_scan: 'PB', lasyncro_unit_id: 'LSU-one', destination_scan: 'PICK', write_off_reason: 'damaged' })).rejects.toThrow('AUTHORITY_REQUIRED');
    expect(trx).not.toHaveBeenCalled();
    expect(lockStowDestinationHierarchy).toHaveBeenCalledWith(trx,SHOP);
    expect(requireProblemCenterAccess).toHaveBeenCalledWith(trx,SHOP,ACTOR);
  });
  it('enabled exact settlement still requires current resolver authorization', async () => {
    process.env.PROBLEM_BIN_REGISTRATION_ENABLED = 'true';
    (requireProblemCenterAccess as jest.Mock).mockRejectedValueOnce(new Error('AUTHORITY_REQUIRED'));
    const trx = jest.fn();
    await expect(settleExactRegistration(trx as unknown as Knex.Transaction, SHOP, ACTOR, { operation_id: OP, registration_id: OP, action: 'write_off', problem_bin_scan: 'PB', lasyncro_unit_id: 'LSU-one', write_off_reason: 'damaged' })).rejects.toThrow('AUTHORITY_REQUIRED');
    expect(trx).not.toHaveBeenCalled();
  });
  it.each([settleAggregateRegistration, settleCohortRegistration])('retains aggregate/cohort request validation', async settle => {
    process.env.PROBLEM_BIN_REGISTRATION_ENABLED = 'false';
    const trx = jest.fn();
    await expect(settle(trx as unknown as Knex.Transaction, SHOP, ACTOR, {} as any)).rejects.toMatchObject({ statusCode: 400 });
    expect(trx).not.toHaveBeenCalled();
  });
  it.each([[SHOP, ACTOR, 'recorded'], [SHOP, ACTOR + 1, 'unresolved'], [SHOP + 1, ACTOR, 'unresolved']])('disabled own GET recovery keeps tenant/actor boundary %s/%s', async (shop, actor, status) => {
    process.env.PROBLEM_BIN_REGISTRATION_ENABLED = 'false';
    const where = jest.fn(), raw = jest.fn();
    const trx: any = jest.fn(() => ({ where: (filters: any) => { where(filters); return { first: async () => filters.shop_id === SHOP && filters.operator_id === ACTOR ? { operator_id: ACTOR, request: { operation_id: OP }, result: { outcome: 'released' } } : undefined }; } }));
    trx.raw = raw;
    (db.transaction as jest.Mock).mockImplementationOnce(async fn => fn(trx));
    const json = jest.fn(), res: any = { set: jest.fn(), json, status: jest.fn().mockReturnThis() };
    await httpRegistrationOutcome({ user: { shopId: shop, userId: actor }, params: { kind: 'registration-resolutions', operationId: OP } } as any, res);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ status, operation_identity: OP }));
    expect(raw).toHaveBeenCalledWith('SET TRANSACTION READ ONLY');
    expect(where).toHaveBeenCalledWith({ shop_id: shop, operator_id: actor, operation_id: OP });
  });
});
