import { readFileSync } from 'fs';
import { join } from 'path';

import { physicalRetainedQuantity } from '../../../../apps/backend/src/services/wms/cancellationUnwind.service';
import {
  evaluateProblemResolutionEligibility,
  findCancelledShortageRecountTarget,
  PROBLEM_RESOLUTION_ACTIONS,
} from '../../../../apps/backend/src/services/wms/problemCenterResolutionPolicy';

/**
 * SF-PACK-CANCELLATION-CLOSURE-001 — cancellation credits only physically
 * recoverable stock, diverted units recover once, and obsolete shortage tasks
 * hand off to a recount. Pure: no database.
 */
const retained = (e: Partial<Parameters<typeof physicalRetainedQuantity>[0]>) => physicalRetainedQuantity({
  pickedQuantity: 0, acquiredQuantity: 0, writtenOffQuantity: 0, quarantinedQuantity: 0, ...e,
});

describe('blocker 2 — short-picked cancellation accounting', () => {
  it('a full pick retains exactly the picked units (legacy unchanged)', () => {
    expect(retained({ pickedQuantity: 3 })).toBe(3);
  });
  it('a short pick credits only units found, never the unlocated missing slot', () => {
    // allocation 3, found 2: the old allocation-based quantity was 3
    expect(retained({ pickedQuantity: 2 })).toBe(2);
  });
  it('a located original is real recovered stock', () => {
    expect(retained({ pickedQuantity: 2, acquiredQuantity: 1 })).toBe(3);
  });
  it('a replacement acquisition is real stock even when the original stays missing', () => {
    expect(retained({ pickedQuantity: 2, acquiredQuantity: 1 })).toBe(3);
  });
  it('written-off units are never credited again', () => {
    expect(retained({ pickedQuantity: 3, writtenOffQuantity: 1 })).toBe(2);
    expect(retained({ pickedQuantity: 3, acquiredQuantity: 1, writtenOffQuantity: 1 })).toBe(3);
  });
  it('units still in Problem Bin custody are excluded (they recover via their own disposition)', () => {
    expect(retained({ pickedQuantity: 3, quarantinedQuantity: 1 })).toBe(2);
  });
  it('fails closed on impossible or malformed evidence', () => {
    expect(() => retained({ pickedQuantity: 1, writtenOffQuantity: 2 })).toThrow('PACK_RECOVERY_EVIDENCE_INVALID');
    expect(() => retained({ pickedQuantity: Number.NaN })).toThrow('PACK_RECOVERY_EVIDENCE_INVALID');
  });
});

describe('blocker 3 — cancelled-order shortage task handoff', () => {
  const trx = jest.fn(() => { throw new Error('no query expected'); }) as any;
  const task = (c: object = {}) => ({
    source: 'pick', exception_type: 'item_missing', source_exception_id: 'x',
    source_pick_exception_id: 'pe-1', lasyncro_variant_id: 'v-1', ...c,
  });

  it('is an allowed Problem Center action', () => {
    expect(PROBLEM_RESOLUTION_ACTIONS).toContain('transfer_to_recount');
  });
  it('never applies to non-shortage or system incidents (no evidence read)', async () => {
    for (const t of [task({ exception_type: 'product_defect' }), task({ source: 'stow' }), task({ source_pick_exception_id: null })]) {
      expect(await findCancelledShortageRecountTarget(trx, 1, t)).toBeNull();
    }
    expect(trx).not.toHaveBeenCalled();
  });
  it('order_cancelled tasks keep their outside-truth actions only', async () => {
    const q = { where: () => q, first: async () => ({ lasyncro_order_id: 'o' }) };
    const t2 = jest.fn(() => q) as any;
    expect(await evaluateProblemResolutionEligibility(t2, 1,
      task({ exception_type: 'order_cancelled', source_pick_exception_id: null }), 'transfer_to_recount'))
      .toEqual({ eligible: false, reason: 'action_not_supported_for_incident' });
  });
});

describe('migration 0246 cancellation closure contract (source level)', () => {
  const m = readFileSync(join(__dirname, '../../../../apps/backend/migrations/20261205130000_0246_pack_atomic_resolution.ts'), 'utf8');

  it('blocker 1 — cancelled diverted units use a distinct validated mode, not a guard bypass', () => {
    expect(m).toContain("IF z.request->>'mode' = 'pack_outbound_cancelled' THEN");
    expect(m).toContain('PACK_OUTBOUND_ORDER_NOT_CANCELLED');
    expect(m).toMatch(/w\.status::text = 'cancelled'\s+AND f\.status::text = 'cancelled'/);
    expect(m).toContain("z.request->>'mode' IN ('pack_outbound','pack_outbound_cancelled')");
  });
  it('blocker 1 — credit exactly once, never a movement, damage keeps defect evidence', () => {
    expect(m).toContain('PACK_OUTBOUND_CANCELLED_CREDIT_INVALID');
    expect(m).toContain("t.exception_type::text = 'order_cancelled'");
    expect(m).toContain('AND t.quantity = 1');
    expect(m).toMatch(/validate_pack_outbound_cancelled_recovery[\s\S]*PACK_DEFECT_EVIDENCE_REQUIRED/);
    expect(m).toContain('DROP FUNCTION public.validate_pack_outbound_cancelled_recovery(');
  });
  it('blocker 3 — cycle-owned shortage tasks close only via a same-transaction recount on cancelled orders', () => {
    expect(m).toContain("NEW.resolution_action = 'transfer_to_recount'");
    expect(m).toContain('FROM public.inventory_recount_tasks rt');
    expect(m).toMatch(/p\.resolved IS FALSE\s+AND w\.status::text = 'cancelled'/);
  });
  it('both temporary commit refusals removed after PostgreSQL certification', () => {
    // Removed by owner authorization after PostgreSQL certification (SF-PACK-POSTGRESQL-CERTIFICATION-001).
    expect(m).not.toContain('PACK_ATOMIC_RESOLUTION_TERMINAL_INTEGRATION_REQUIRED');
    expect(m).not.toContain('PACK_REPLACEMENT_CERTIFICATION_REQUIRED');
  });
});
