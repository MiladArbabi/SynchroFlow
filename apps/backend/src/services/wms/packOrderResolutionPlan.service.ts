import { packExceptionError } from './packExceptionEvidence.service.js';

export interface PackResolutionLineFacts {
  lineId: string;
  orderedQuantity: number;
  originalPickedQuantity: number;
  confirmedMissingQuantity: number;
  approvedTarget: number;
  /** Missing quantity already settled by earlier committed cycles. */
  priorSettledMissingQuantity?: number;
  /** Units already written off by earlier committed cycles. */
  priorWrittenOffQuantity?: number;
  /** Replacement/located units acquired for this line in any cycle. */
  acquiredQuantity?: number;
  outboundUnits: {
    lsu: string;
    registrationId: string;
    disposition: 'usable' | 'damaged';
  }[];
}

/**
 * Pure quantity planner.
 * Inputs must originate from locked authoritative evidence.
 * This function does not establish physical custody or permission.
 */
export function planPackOrderResolution(
  outcome: 'full' | 'partial',
  lines: readonly PackResolutionLineFacts[]
) {
  const refuse = () => {
    throw packExceptionError('PACK_RESOLUTION_QUANTITY_INVALID');
  };

  if (!lines.length || !['full', 'partial'].includes(outcome)) {
    refuse();
  }

  const lineIds = new Set<string>();
  const units = new Set<string>();
  const registrations = new Set<string>();

  const plan = lines.map(line => {
    if (!line.lineId || lineIds.has(line.lineId)) refuse();
    lineIds.add(line.lineId);

    const {
      orderedQuantity: ordered,
      originalPickedQuantity: picked,
      confirmedMissingQuantity: missing,
      approvedTarget: target
    } = line;
    const priorMissing = line.priorSettledMissingQuantity ?? 0;
    const priorWrittenOff = line.priorWrittenOffQuantity ?? 0;
    const acquired = line.acquiredQuantity ?? 0;

    if (
      [ordered, picked, missing, target,
       priorMissing, priorWrittenOff, acquired].some(
        n => !Number.isSafeInteger(n) || n < 0
      ) ||
      ordered === 0 ||
      picked > ordered ||
      missing + priorMissing !== ordered - picked ||
      line.outboundUnits.length + priorWrittenOff > picked + acquired
    ) refuse();

    const usable: string[] = [];
    const damaged: string[] = [];

    for (const unit of line.outboundUnits) {
      if (
        !unit.lsu || !unit.registrationId ||
        units.has(unit.lsu) ||
        registrations.has(unit.registrationId) ||
        !['usable', 'damaged'].includes(unit.disposition)
      ) refuse();

      units.add(unit.lsu);
      registrations.add(unit.registrationId);

      if (unit.disposition === 'usable') {
        usable.push(unit.registrationId);
      } else {
        damaged.push(unit.registrationId);
      }
    }

    // Usable outbound units already belong to Pick quantity.
    // They must never be added to that quantity a second time.
    // Acquired units are verified physical custody for this line; they
    // never exceed the ordered quantity (no over-acquisition surplus).
    const available =
      picked + acquired - priorWrittenOff - damaged.length;

    if (available > ordered || target !== available) refuse();

    if (outcome === 'full' && target !== ordered) refuse();

    return {
      lineId: line.lineId,
      orderedQuantity: ordered,
      originalPickedQuantity: picked,
      missingQuantity: missing,
      usableRegistrationIds: usable,
      damagedRegistrationIds: damaged,
      approvedTarget: target,
      remainingDeficit: ordered - target
    };
  });

  if (plan.every(line => line.approvedTarget === 0)) refuse();

  if (
    outcome === 'partial' &&
    !plan.some(line => line.remainingDeficit > 0)
  ) refuse();

  return plan;
}
