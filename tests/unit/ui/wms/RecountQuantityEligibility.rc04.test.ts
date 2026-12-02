import { classifyRepresentation, requiresDisposition, dispositionOf, isUnresolvedLine } from '../../../../apps/backend/src/services/wms/recountCorrectionEligibility.service';
import type { RepresentationEvidence, LineFacts } from '../../../../apps/backend/src/services/wms/recountCorrectionEligibility.service';
const aggregate = { unitsHere: [], labelledFootprint: false, onHand: 10, countMethod: 'bin_quantity', scanCount: null, aggregateVerified: true };
const facts: LineFacts = { counted: true, skipped: false, variance: 0, countedQuantity: 10, contested: true, varianceReason: null, escalated: false, superseded: false };
describe('independent quantity representation and terminal dispositions', () => {
  it('method plus an empty LSU query is insufficient', () => {
    expect(classifyRepresentation({ ...aggregate, aggregateVerified: false } as RepresentationEvidence).code).toBe('RECOUNT_AGGREGATE_UNVERIFIED');
  });
  it('independent persisted aggregate proof permits quantity correction', () => {
    expect(classifyRepresentation(aggregate as RepresentationEvidence)).toEqual({ class: 'quantity_managed', code: null });
  });
  it.each([true, false])('a labelled footprint overrides aggregate proof=%s', (proof) => {
    expect(classifyRepresentation({ ...aggregate, aggregateVerified: proof, labelledFootprint: true } as RepresentationEvidence).code).toBe('RECOUNT_REPRESENTATION_UNCERTAIN');
  });
  it('exact labelled and mixed stock remain refused', () => {
    const unit = { status: 'stowed', identity_unverified: false, held_placed_at: null, quarantined_from_location: null };
    expect(classifyRepresentation({ ...aggregate, unitsHere: [unit], onHand: 1 } as RepresentationEvidence).code).toBe('RECOUNT_EXACT_UNIT_INVESTIGATION_REQUIRED');
    expect(classifyRepresentation({ ...aggregate, unitsHere: [unit], onHand: 2 } as RepresentationEvidence).code).toBe('RECOUNT_REPRESENTATION_UNCERTAIN');
  });
  it('superseded and escalated contest no longer needs disposition', () => {
    expect(requiresDisposition({ ...facts, superseded: true })).toBe(false);
    expect(requiresDisposition({ ...facts, escalated: true })).toBe(false);
    expect(dispositionOf({ ...facts, escalated: true })).toBe('escalated');
    expect(requiresDisposition(facts)).toBe(true);
  });
  it('unresolved active lines remain non-committable, including forged reason', () => {
    expect(isUnresolvedLine({ ...facts, counted: false, countedQuantity: null, varianceReason: 'shrinkage' })).toBe(true);
    expect(isUnresolvedLine({ ...facts, counted: false, skipped: true })).toBe(false);
    expect(isUnresolvedLine({ ...facts, counted: false, superseded: true })).toBe(false);
    expect(isUnresolvedLine({ ...facts, counted: false, escalated: true })).toBe(false);
  });
});
