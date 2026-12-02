import { readFileSync } from 'fs';
import { join } from 'path';

import {
  planPackOrderResolution,
  type PackResolutionLineFacts
} from '../../../../apps/backend/src/services/wms/packOrderResolutionPlan.service';
import { planReplacementOutstanding } from '../../../../apps/backend/src/services/wms/packReplacement.service';
import {
  beginPackReadOnlyValidation,
  isPackReadOnlyValidation,
  lockForUpdate
} from '../../../../apps/backend/src/services/wms/packResolutionReadMode.service';
import { validatePackOrderResolutionEvidence } from '../../../../apps/backend/src/services/wms/packExceptionEvidence.service';

/** SF-PACK-REPLACEMENT-RECOVERY-001 — pure accounting and contract checks (no database). */

// Pure functions only: DB-bound collaborators are never invoked here.
jest.mock('../../../../apps/backend/src/services/permissions/problemCenterAccess.service', () => ({}));
jest.mock('../../../../apps/backend/src/services/wms/barcodeResolution.service', () => ({}));
jest.mock('../../../../apps/backend/src/services/wms/stowDestinationEligibility.service', () => ({}));
jest.mock('../../../../apps/backend/src/services/wms/pickLocationTruth.service', () => ({}));

const line = (c: Partial<PackResolutionLineFacts> = {}): PackResolutionLineFacts => ({
  lineId: 'line-1', orderedQuantity: 3, originalPickedQuantity: 3, confirmedMissingQuantity: 0,
  approvedTarget: 3, outboundUnits: [], ...c,
});
const damaged = { lsu: 'LSU-D', registrationId: 'reg-d', disposition: 'damaged' as const };

describe('replacement accounting in the resolution plan', () => {
  it('original missing item located → full restoration', () => {
    const [r] = planPackOrderResolution('full', [
      line({ originalPickedQuantity: 2, confirmedMissingQuantity: 1, acquiredQuantity: 1, approvedTarget: 3 }),
    ]);
    expect(r.approvedTarget).toBe(3);
    expect(r.remainingDeficit).toBe(0);
  });

  it('replacement from another location → full restoration', () => {
    const [r] = planPackOrderResolution('full', [
      line({ originalPickedQuantity: 1, confirmedMissingQuantity: 2, acquiredQuantity: 2, approvedTarget: 3 }),
    ]);
    expect(r.approvedTarget).toBe(3);
  });

  it('damaged item written off and replaced → full restoration', () => {
    const [r] = planPackOrderResolution('full', [
      line({ acquiredQuantity: 1, approvedTarget: 3, outboundUnits: [damaged] }),
    ]);
    expect(r.approvedTarget).toBe(3);
    expect(r.damagedRegistrationIds).toEqual(['reg-d']);
  });

  it('damaged without replacement stays a commercial partial', () => {
    expect(() => planPackOrderResolution('full', [line({ approvedTarget: 3, outboundUnits: [damaged] })]))
      .toThrow('PACK_RESOLUTION_QUANTITY_INVALID');
    const [r] = planPackOrderResolution('partial', [line({ approvedTarget: 2, outboundUnits: [damaged] })]);
    expect(r.remainingDeficit).toBe(1);
  });

  it('refuses over-acquisition beyond the ordered quantity', () => {
    expect(() => planPackOrderResolution('full', [
      line({ acquiredQuantity: 1, approvedTarget: 3 }),
    ])).toThrow('PACK_RESOLUTION_QUANTITY_INVALID');
  });

  it('subsequent cycle: earlier write-off plus replacement restores fully, never resurrects', () => {
    const [r] = planPackOrderResolution('full', [
      line({ priorWrittenOffQuantity: 1, acquiredQuantity: 1, approvedTarget: 3 }),
    ]);
    expect(r.approvedTarget).toBe(3);
    expect(() => planPackOrderResolution('full', [
      line({ priorWrittenOffQuantity: 1, acquiredQuantity: 0, approvedTarget: 3 }),
    ])).toThrow('PACK_RESOLUTION_QUANTITY_INVALID');
  });
});

describe('replacement outstanding quantity', () => {
  it('counts missing, pending defects and committed write-offs; subtracts acquisitions', () => {
    expect(planReplacementOutstanding({ ordered: 3, picked: 2, acquired: 0, writtenOffCommitted: 0, pendingDefects: 0 })).toBe(1);
    expect(planReplacementOutstanding({ ordered: 3, picked: 3, acquired: 0, writtenOffCommitted: 0, pendingDefects: 1 })).toBe(1);
    expect(planReplacementOutstanding({ ordered: 3, picked: 3, acquired: 1, writtenOffCommitted: 0, pendingDefects: 1 })).toBe(0);
    expect(planReplacementOutstanding({ ordered: 3, picked: 3, acquired: 0, writtenOffCommitted: 1, pendingDefects: 0 })).toBe(1);
  });
  it('rejects malformed evidence', () => {
    expect(() => planReplacementOutstanding({ ordered: 3, picked: -1, acquired: 0, writtenOffCommitted: 0, pendingDefects: 0 }))
      .toThrow('PACK_REPLACEMENT_EVIDENCE_INVALID');
    expect(() => planReplacementOutstanding({ ordered: 3, picked: 0, acquired: 0, writtenOffCommitted: 1, pendingDefects: 0 }))
      .toThrow('PACK_REPLACEMENT_EVIDENCE_INVALID');
  });
});

describe('read-only validation mode', () => {
  it('declares the transaction READ ONLY and skips row locks only for it', async () => {
    const raw = jest.fn().mockResolvedValue(undefined);
    const trx = { raw } as any;
    const other = {} as any;
    await beginPackReadOnlyValidation(trx);
    expect(raw).toHaveBeenCalledWith('SET TRANSACTION READ ONLY');
    expect(isPackReadOnlyValidation(trx)).toBe(true);
    expect(isPackReadOnlyValidation(other)).toBe(false);
    const q = { forUpdate: jest.fn(function (this: any) { return 'locked'; }) } as any;
    expect(lockForUpdate(trx, q)).toBe(q);
    expect(q.forUpdate).not.toHaveBeenCalled();
    expect(lockForUpdate(other, q)).toBe('locked');
  });
});

describe('ordinary operator self-resolution', () => {
  it('structural evidence accepts requester === resolver', () => {
    const at = new Date().toISOString();
    expect(() => validatePackOrderResolutionEvidence([{
      version: 1, outcome: 'full', device_event_id: '11111111-1111-4111-8111-111111111111',
      payload_fingerprint: 'a'.repeat(64), operation_id: '22222222-2222-4222-8222-222222222222',
      cycle_id: '33333333-3333-4333-8333-333333333333',
      source_exception_ids: ['44444444-4444-4444-8444-444444444444'],
      ordered_quantity: 1, original_pick_refs: [], affected_quantity: 1, present_unit_refs: [],
      damaged_unit_refs: [], missing_quantity: 1, usable_refs: [], acquisition_refs: ['55555555-5555-4555-8555-555555555555'],
      disposition_refs: [], reservation_settlement_refs: [], approved_target: 1, remaining_deficit: 0,
      requester_id: 7, resolver_id: 7, resolved_at: at,
    }])).not.toThrow();
  });
});

describe('migration 0246 replacement contract (source level)', () => {
  const m = readFileSync(join(__dirname, '../../../../apps/backend/migrations/20261205130000_0246_pack_atomic_resolution.ts'), 'utf8');

  it('acquisitions are immutable, tenant-scoped and movement-backed', () => {
    expect(m).toContain('PACK_REPLACEMENT_HISTORY_IMMUTABLE');
    expect(m).toContain("m.reference_type = 'pack_replacement_acquisition'");
    expect(m).toContain('CREATE POLICY pack_replacement_tenant');
    expect(m).toContain('uq_pack_replacement_located_allocation');
  });
  it('located recovery and loss settlement are mutually exclusive', () => {
    expect(m).toContain('PACK_REPLACEMENT_LOCATED_SCOPE_INVALID');
    expect(m).toMatch(/kind = 'located_original'\s+AND a\.source_exception_id = p\.pick_exception_id/);
  });
  it('separation relaxes only when the receipt books no inventory loss', () => {
    expect(m).toContain("x.result->>'inventoryLoss' IS DISTINCT FROM 'false'");
    expect(m).toContain('PACK_RESOLUTION_LOSS_FLAG_INVALID');
  });
  it('both temporary commit refusals removed after PostgreSQL certification', () => {
    // Removed by owner authorization after PostgreSQL certification (SF-PACK-POSTGRESQL-CERTIFICATION-001).
    expect(m).not.toContain('PACK_REPLACEMENT_CERTIFICATION_REQUIRED');
    expect(m).not.toContain('PACK_ATOMIC_RESOLUTION_TERMINAL_INTEGRATION_REQUIRED');
    expect(m).not.toMatch(/->'unit_ids' \?/);
  });
});
