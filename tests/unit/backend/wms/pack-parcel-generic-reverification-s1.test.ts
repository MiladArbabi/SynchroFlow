/**
 * SF-SHIP-OPERATIONS-S1-001 ATTEMPT 3 — generic (count-only) re-verification under a new verification
 * epoch never silently relocates physical contents between parcels. Pure decision; no database.
 */
import { chooseGenericReverificationTarget } from 'api-src/services/wms/packParcelReverification';

const P1 = 'p1';
const P2 = 'p2';
const at = (epoch: string | null, parcelId: string, quantity: number) => ({ epoch, parcelId, quantity });

describe('S1 generic re-verification target', () => {
  it('no superseded generic allocation → ordinary active-parcel allocation', () => {
    expect(chooseGenericReverificationTarget({ prior: [], currentQuantity: 0, scanQuantity: 1 })).toEqual({ kind: 'active' });
  });

  it('every earlier count of the line is in one parcel → stays there (provable), including a closed parcel', () => {
    const prior = [at(null, P1, 1), at(null, P1, 1)];
    expect(chooseGenericReverificationTarget({ prior, currentQuantity: 0, scanQuantity: 1 })).toEqual({ kind: 'parcel', parcelId: P1 });
    expect(chooseGenericReverificationTarget({ prior, currentQuantity: 1, scanQuantity: 1 })).toEqual({ kind: 'parcel', parcelId: P1 });
  });

  it('earlier counts split across parcels → fail closed, never guessed', () => {
    const prior = [at(null, P1, 1), at(null, P2, 1)];
    expect(chooseGenericReverificationTarget({ prior, currentQuantity: 0, scanQuantity: 1 })).toEqual({ kind: 'ambiguous' });
    expect(chooseGenericReverificationTarget({ prior, currentQuantity: 1, scanQuantity: 1 })).toEqual({ kind: 'ambiguous' });
  });

  it('a scan crossing the most-ever-verified boundary (part old, part new) → fail closed', () => {
    expect(chooseGenericReverificationTarget({ prior: [at(null, P1, 2)], currentQuantity: 1, scanQuantity: 2 })).toEqual({ kind: 'ambiguous' });
  });

  it('quantities beyond anything ever verified are new items (e.g. replacement) → active parcel', () => {
    expect(chooseGenericReverificationTarget({ prior: [at(null, P1, 1), at(null, P2, 1)], currentQuantity: 2, scanQuantity: 1 }))
      .toEqual({ kind: 'active' });
  });

  it('several superseded epochs are not double counted: the bound is the largest single-epoch total', () => {
    const prior = [at(null, P1, 2), at('e1', P1, 1)];
    expect(chooseGenericReverificationTarget({ prior, currentQuantity: 1, scanQuantity: 1 })).toEqual({ kind: 'parcel', parcelId: P1 });
    expect(chooseGenericReverificationTarget({ prior, currentQuantity: 2, scanQuantity: 1 })).toEqual({ kind: 'active' });
  });
});
