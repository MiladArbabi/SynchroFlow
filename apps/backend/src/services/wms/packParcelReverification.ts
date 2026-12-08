/**
 * SF-SHIP-OPERATIONS-S1-001 — pure generic re-verification decision. No database or configuration imports:
 * unit tests load it without initializing a database pool.
 */
/** One superseded-epoch generic allocation of the scanned line (quantity only; no unit identity). */
export interface PriorGenericAllocation { epoch: string | null; parcelId: string; quantity: number }

export type GenericReverificationTarget =
  | { kind: 'active' }
  | { kind: 'parcel'; parcelId: string }
  | { kind: 'ambiguous' };

/**
 * S1 criterion 7 (generic quantities): a count re-verified under a new epoch must not silently move physical
 * contents between parcels, and a count has no unit identity to prove which items it covers.
 *
 *   - Nothing verified for this line under a superseded epoch     → active parcel (ordinary allocation).
 *   - Re-verification already covers the most ever verified       → active parcel (surplus = newly added items,
 *                                                                    e.g. a replacement).
 *   - The scan crosses that boundary                              → ambiguous (part old, part new).
 *   - Every earlier generic allocation of the line is in ONE parcel → that parcel (provable; it may be closed).
 *   - Earlier allocations span several parcels                    → ambiguous. Fail closed; never guess.
 *
 * Pure: the caller reads the allocations under the order anchor → batch → session locks.
 */
export function chooseGenericReverificationTarget(input: {
  prior: PriorGenericAllocation[]; currentQuantity: number; scanQuantity: number;
}): GenericReverificationTarget {
  if (input.prior.length === 0) return { kind: 'active' };
  const perEpoch = new Map<string, number>();
  for (const p of input.prior) perEpoch.set(String(p.epoch), (perEpoch.get(String(p.epoch)) ?? 0) + p.quantity);
  const mostEverVerified = Math.max(...perEpoch.values());
  if (input.currentQuantity >= mostEverVerified) return { kind: 'active' };
  if (input.currentQuantity + input.scanQuantity > mostEverVerified) return { kind: 'ambiguous' };
  const parcels = new Set(input.prior.map((p) => p.parcelId));
  return parcels.size === 1 ? { kind: 'parcel', parcelId: [...parcels][0] } : { kind: 'ambiguous' };
}
