import {
  planPackOrderResolution,
  type PackResolutionLineFacts
} from '../../../../apps/backend/src/services/wms/packOrderResolutionPlan.service';

function line(
  changes: Partial<PackResolutionLineFacts> = {}
): PackResolutionLineFacts {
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

const usable = {
  lsu: 'LSU-1',
  registrationId: 'registration-1',
  disposition: 'usable' as const
};

const damaged = {
  ...usable,
  disposition: 'damaged' as const
};

it('restores full quantity without double-counting usable units', () => {
  const [result] = planPackOrderResolution('full', [
    line({ outboundUnits: [usable] })
  ]);

  expect(result.approvedTarget).toBe(5);
  expect(result.remainingDeficit).toBe(0);
});

it('supports confirmed missing stock', () => {
  const [result] = planPackOrderResolution('partial', [
    line({
      originalPickedQuantity: 3,
      confirmedMissingQuantity: 2,
      approvedTarget: 3
    })
  ]);

  expect(result.remainingDeficit).toBe(2);
});

it('reduces usable quantity for a damaged outbound unit', () => {
  const [result] = planPackOrderResolution('partial', [
    line({
      outboundUnits: [damaged],
      approvedTarget: 4
    })
  ]);

  expect(result.remainingDeficit).toBe(1);
});

it('refuses full resolution with missing stock', () => {
  expect(() => planPackOrderResolution('full', [
    line({
      originalPickedQuantity: 3,
      confirmedMissingQuantity: 2,
      approvedTarget: 3
    })
  ])).toThrow('PACK_RESOLUTION_QUANTITY_INVALID');
});

it('refuses fabricated missing-stock evidence', () => {
  expect(() => planPackOrderResolution('partial', [
    line({
      originalPickedQuantity: 3,
      confirmedMissingQuantity: 0,
      approvedTarget: 3
    })
  ])).toThrow('PACK_RESOLUTION_QUANTITY_INVALID');
});

it('refuses duplicate LSU evidence across order lines', () => {
  expect(() => planPackOrderResolution('full', [
    line({ outboundUnits: [usable] }),
    line({ lineId: 'line-2', outboundUnits: [usable] })
  ])).toThrow('PACK_RESOLUTION_QUANTITY_INVALID');
});

it('refuses unauthorized quantity reduction', () => {
  expect(() => planPackOrderResolution('partial', [
    line({ approvedTarget: 2 })
  ])).toThrow('PACK_RESOLUTION_QUANTITY_INVALID');
});

it('refuses an entirely empty shipment', () => {
  expect(() => planPackOrderResolution('partial', [
    line({
      originalPickedQuantity: 0,
      confirmedMissingQuantity: 5,
      approvedTarget: 0
    })
  ])).toThrow('PACK_RESOLUTION_QUANTITY_INVALID');
});

it('refuses partial resolution without an actual deficit', () => {
  expect(() => planPackOrderResolution('partial', [
    line()
  ])).toThrow('PACK_RESOLUTION_QUANTITY_INVALID');
});
