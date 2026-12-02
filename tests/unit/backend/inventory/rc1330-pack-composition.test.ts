import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * SF-PACK-RC1330-SOURCE-COMPOSITION-001 — source-level composition checks for
 * the legacy Problem Bin settlement authority chain (b9a0→b9df→2cb6) in the
 * Pack candidate. DB-bound collaborators are mocked; the RC1330 terminal
 * non-commitment service and the shared resolution writer run for real.
 */
const mockCalls: string[] = [];
const mockAccess = jest.fn(async () => { mockCalls.push('authority'); return 'problem_center'; });

jest.mock('../../../../apps/backend/src/services/permissions/problemCenterAccess.service', () => ({
  requireProblemCenterAccess: (...a: unknown[]) => (mockAccess as any)(...a),
}));
jest.mock('../../../../apps/backend/src/services/wms/stowDestinationEligibility.service', () => ({
  lockStowDestinationHierarchy: async () => { mockCalls.push('hierarchy_lock'); },
  assertStowDestinationEligible: async () => undefined,
}));
jest.mock('../../../../apps/backend/src/services/wms/stowLocationCapacity.service', () => ({
  assertStowLocationCapacity: async () => undefined, isLocationCapacityEnforced: () => false,
}));
jest.mock('../../../../apps/backend/src/services/wms/locationIdentity.service', () => ({ resolveLocationIdentity: async () => null }));
jest.mock('../../../../apps/backend/src/services/inventory/problemBinQuarantine.service', () => ({
  QUARANTINE_REASONS: [],
  problemBinError: (code: string, statusCode = 409) => Object.assign(new Error(code), { code, statusCode }),
}));
jest.mock('../../../../apps/backend/src/services/audit/operatorAudit.service', () => ({ writeAuditLog: async () => undefined }));
jest.mock('../../../../apps/backend/src/services/shop-snapshot/enqueueShopSnapshotJob', () => ({ enqueueShopSnapshotJob: async () => undefined }));

import { resolveProblemBinIncident } from '../../../../apps/backend/src/services/inventory/problemBinResolution.service';
import { assertScanActRecoveryRequest } from '../../../../apps/backend/src/services/inventory/scanActTerminalNoncommitment.service';

const OP = '11111111-1111-4111-8111-111111111111';
const TASK = '22222222-2222-4222-8222-222222222222';

function fakeTrx(rows: { closed?: object | null; prior?: object | null }) {
  return ((table: string) => {
    mockCalls.push(`read:${table}`);
    const chain: any = {
      where: () => chain,
      first: async () => {
        if (table === 'scan_act_terminal_noncommitments') return rows.closed ?? undefined;
        if (table === 'problem_bin_resolution_events') return rows.prior ?? undefined;
        throw new Error(`STOP_AFTER_REPLAY:${table}`);
      },
    };
    return chain;
  }) as any;
}

const input = {
  shopId: 7, actorId: 42, problemTaskId: TASK, problemBinScan: 'PB-1', unitScan: 'LSU-1',
  deviceEventId: OP, action: 'write_off' as const, writeOffReason: 'damaged' as const,
};

beforeEach(() => { mockCalls.length = 0; mockAccess.mockClear(); });

describe('composed legacy settlement order (b9df authority + RC1330 closure)', () => {
  it('hierarchy lock → current authority → terminal closure → replay', async () => {
    await expect(resolveProblemBinIncident(fakeTrx({}), input as any)).rejects.toThrow('STOP_AFTER_REPLAY');
    expect(mockCalls.slice(0, 4)).toEqual([
      'hierarchy_lock', 'authority',
      'read:scan_act_terminal_noncommitments', 'read:problem_bin_resolution_events',
    ]);
  });

  it('a terminally closed operation is refused before any replay or custody read', async () => {
    await expect(resolveProblemBinIncident(fakeTrx({ closed: { operation_id: OP } }), input as any))
      .rejects.toMatchObject({ message: 'SCAN_ACT_OPERATION_CLOSED', statusCode: 409 });
    expect(mockCalls).not.toContain('read:problem_bin_resolution_events');
  });

  it("replay never exposes another actor's committed operation", async () => {
    const prior = { problem_task_id: TASK, outcome: 'written_off', operator_id: 99, problem_bin_scan: 'PB-1',
      unit_scan: 'LSU-1', destination_scan: null, write_off_reason: 'damaged', result: { secret: true } };
    await expect(resolveProblemBinIncident(fakeTrx({ prior }), input as any))
      .rejects.toMatchObject({ message: 'PROBLEM_BIN_REPLAY_CONFLICT' });
  });

  it('own committed operation replays its frozen result while authority is current', async () => {
    const prior = { problem_task_id: TASK, outcome: 'written_off', operator_id: 42, problem_bin_scan: 'PB-1',
      unit_scan: 'LSU-1', destination_scan: null, write_off_reason: 'damaged', result: { outcome: 'written_off' } };
    await expect(resolveProblemBinIncident(fakeTrx({ prior }), input as any))
      .resolves.toEqual({ outcome: 'written_off', replayed: true });
  });

  it('revoked authority refuses before any operation state is read', async () => {
    mockAccess.mockImplementationOnce(async () => { mockCalls.push('authority'); throw Object.assign(new Error('PROBLEM_CENTER_ACCESS_FORBIDDEN'), { statusCode: 403 }); });
    await expect(resolveProblemBinIncident(fakeTrx({}), input as any)).rejects.toMatchObject({ statusCode: 403 });
    expect(mockCalls).toEqual(['hierarchy_lock', 'authority']);
  });

  it('terminal recovery request must match exactly', () => {
    expect(() => assertScanActRecoveryRequest({ a: 1 }, { a: 1 })).not.toThrow();
    expect(() => assertScanActRecoveryRequest({ a: 1 }, { a: 2 })).toThrow('SCAN_ACT_RECOVERY_REQUEST_MISMATCH');
  });
});

describe('composition checksums and dependency order', () => {
  const root = join(__dirname, '../../../../apps/backend');
  const sha = (p: string) => createHash('sha256').update(readFileSync(join(root, p))).digest('hex');

  // SF-INTEGRATION-RESOLUTION-AUTHORIZATION-IMPLEMENT-001 advances 2cb6 → 1751:
  // assertLossDecisionAuthority (write-off owner/admin only) in resolveAuthority.
  it('shared service equals the verified sequence b9a0 → b9df → 2cb6 → 1751', () => {
    expect(sha('src/services/inventory/problemBinResolution.service.ts'))
      .toBe('1751a6c0f916d58b36b3215ccd083e54e1c25f0ef47f327f95c94c414b3800b8');
  });
  // Pack 38991eae pins 526c791...; Scan Act 96fca5f2 adds only the
  // 'recount' operation-kind union member. Executable bodies are identical.
  it('composed RC1330 service and unchanged historical migration match their pins', () => {
    expect(sha('src/services/inventory/scanActTerminalNoncommitment.service.ts'))
      .toBe('d2fc90d272998eb4f7694ceb836d4279907f13ebb21468b2def54a3bb52b9881');
    expect(sha('migrations/20261206130000_0247_problem_bin_terminal_noncommitment.ts'))
      .toBe('75acd8dfdcf658d24b7fb38560db9b5ecffc82ebbf4e9ba7eecd3967e834c15f');
  });
  it('0247 follows 0246; both Pack commit refusals removed after PostgreSQL certification', () => {
    const m0246 = readFileSync(join(root, 'migrations/20261205130000_0246_pack_atomic_resolution.ts'), 'utf8');
    expect('20261205130000_0246' < '20261206130000_0247').toBe(true);
    // Removed by owner authorization after PostgreSQL certification (SF-PACK-POSTGRESQL-CERTIFICATION-001).
    expect(m0246).not.toContain('PACK_ATOMIC_RESOLUTION_TERMINAL_INTEGRATION_REQUIRED');
    expect(m0246).not.toContain('PACK_REPLACEMENT_CERTIFICATION_REQUIRED');
  });
});
