import { readFileSync } from 'fs';
import { join } from 'path';

import {
  planPackOrderResolution,
  type PackResolutionLineFacts
} from '../../../../apps/backend/src/services/wms/packOrderResolutionPlan.service';

/**
 * SF-PACK-EXCEPTION-RECOVERY-001 — subsequent exception cycles and the 0246
 * fresh-verification contract. Pure: no database is touched.
 */

function line(changes: Partial<PackResolutionLineFacts> = {}): PackResolutionLineFacts {
  return {
    lineId: 'line-1',
    orderedQuantity: 5,
    originalPickedQuantity: 5,
    confirmedMissingQuantity: 0,
    approvedTarget: 5,
    outboundUnits: [],
    ...changes
  };
}

const unit = (n: number, disposition: 'usable' | 'damaged') => ({
  lsu: `LSU-${n}`, registrationId: `registration-${n}`, disposition
});

describe('subsequent exception cycles', () => {
  it('never resurrects a unit written off by an earlier cycle', () => {
    // Cycle 1 wrote off one unit; cycle 2 returns a different unit usable.
    expect(() => planPackOrderResolution('partial', [
      line({ approvedTarget: 5, priorWrittenOffQuantity: 1, outboundUnits: [unit(2, 'usable')] })
    ])).toThrow('PACK_RESOLUTION_QUANTITY_INVALID');

    const [result] = planPackOrderResolution('partial', [
      line({ approvedTarget: 4, priorWrittenOffQuantity: 1, outboundUnits: [unit(2, 'usable')] })
    ]);
    expect(result.approvedTarget).toBe(4);
    expect(result.remainingDeficit).toBe(1);
  });

  it('accumulates write-offs across cycles', () => {
    const [result] = planPackOrderResolution('partial', [
      line({ approvedTarget: 3, priorWrittenOffQuantity: 1, outboundUnits: [unit(2, 'damaged')] })
    ]);
    expect(result.approvedTarget).toBe(3);
  });

  it('accepts missing stock already settled by an earlier cycle', () => {
    // Pick found 4 of 5; cycle 1 settled the residual. Cycle 2 is a defect only.
    const [result] = planPackOrderResolution('partial', [
      line({
        originalPickedQuantity: 4, confirmedMissingQuantity: 0,
        priorSettledMissingQuantity: 1, approvedTarget: 3,
        outboundUnits: [unit(3, 'damaged')]
      })
    ]);
    expect(result.approvedTarget).toBe(3);
    expect(result.remainingDeficit).toBe(2);
  });

  it('refuses double-settling missing stock across cycles', () => {
    expect(() => planPackOrderResolution('partial', [
      line({
        originalPickedQuantity: 4, confirmedMissingQuantity: 1,
        priorSettledMissingQuantity: 1, approvedTarget: 4
      })
    ])).toThrow('PACK_RESOLUTION_QUANTITY_INVALID');
  });

  it('refuses outbound units beyond remaining physical Pick custody', () => {
    expect(() => planPackOrderResolution('partial', [
      line({
        orderedQuantity: 2, originalPickedQuantity: 2, approvedTarget: 0,
        priorWrittenOffQuantity: 2, outboundUnits: [unit(9, 'damaged')]
      })
    ])).toThrow('PACK_RESOLUTION_QUANTITY_INVALID');
  });

  it('keeps full restoration exact when no earlier cycle reduced the line', () => {
    const [result] = planPackOrderResolution('full', [
      line({ outboundUnits: [unit(1, 'usable')], priorWrittenOffQuantity: 0 })
    ]);
    expect(result.approvedTarget).toBe(5);
  });
});

describe('migration 0246 fresh-verification contract (source level)', () => {
  const root = join(__dirname, '../../../../apps/backend/migrations');
  const m0244 = readFileSync(join(root, '20261203130000_0244_pack_exception_cycle_foundation.ts'), 'utf8');
  const m0246 = readFileSync(join(root, '20261205130000_0246_pack_atomic_resolution.ts'), 'utf8');

  const constant = (name: string): string => {
    const lineText = m0246.split('\n').find(l => l.startsWith(`const ${name} = `));
    if (!lineText) throw new Error(`missing ${name}`);
    return JSON.parse(lineText.slice(`const ${name} = `.length).replace(/;$/, ''));
  };

  it.each(['creationEpochAnchor', 'epochPackedAnchor', 'epochRotationAnchor'])(
    '%s occurs exactly once in the 0244 definition it patches',
    name => {
      expect(m0244.split(constant(name)).length - 1).toBe(1);
    }
  );

  it('rollback restores the exact original 0244 text', () => {
    expect(m0246).toContain('$restore_epoch$');
    expect(m0246).toContain("DROP FUNCTION public.pack_resumption_epoch_ready(uuid, uuid);");
    // The packed replacement must be a strict superset of the original line.
    expect(constant('epochPackedReplacement').startsWith(
      constant('epochPackedAnchor').replace(/ THEN$/, '')
    )).toBe(true);
    expect(constant('creationEpochReplacement').replace(" AND NEW.status = 'pending'", ''))
      .toBe(constant('creationEpochAnchor'));
  });

  it('epoch rotation requires a same-transaction resolution receipt', () => {
    const branch = constant('epochRotationBranch');
    expect(branch).toContain('e.recorded_txid = txid_current()');
    expect(branch).toContain("e.result->>'resumptionEpoch' = NEW.pack_verification_epoch::text");
    expect(branch).toContain('PACK_EPOCH_ROTATION_REQUIRES_RESOLUTION');
  });

  it('temporary terminal commit refusal removed after PostgreSQL certification', () => {
    // Removed by owner authorization after PostgreSQL certification (SF-PACK-POSTGRESQL-CERTIFICATION-001).
    expect(m0246).not.toContain('PACK_ATOMIC_RESOLUTION_TERMINAL_INTEGRATION_REQUIRED');
    expect(m0246).toContain('PACK_RESOLUTION_RESUMPTION_INVALID');
  });
});
