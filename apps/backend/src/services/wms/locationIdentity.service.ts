import type { Knex } from 'knex';
import { loadLocationAddresses } from '../inventory/locationAddress.service.js';

export class LocationIdentityAmbiguousError extends Error {
  readonly statusCode = 409;
  readonly errorCode = 'LOCATION_IDENTITY_AMBIGUOUS';
  constructor() { super('LOCATION_IDENTITY_AMBIGUOUS'); }
}

/** No address a barcode can hold is longer. */
const MAX_ADDRESS_LENGTH = 512;

/** Every location one scanned or typed value denotes: its code, its override or
 * its full canonical address (Release D). Inactive locations are included, so
 * callers judge ambiguity before eligibility. Exact matching: merchant barcodes
 * are never normalized.
 */
export async function matchLocationIdentities(trx: Knex.Transaction, shopId: number, scannedValue: string) {
  // An address always ends with the location's own code after a '-', so only
  // these few codes can carry it; the shared formatter then confirms each one.
  const endings = typeof scannedValue === 'string' && scannedValue.length <= MAX_ADDRESS_LENGTH
    ? scannedValue.split('-').map((_, index, parts) => parts.slice(index).join('-')).slice(1).filter(Boolean) : [];
  const rows = await trx('warehouse_locations')
    .where({ shop_id: shopId })
    .where((qb) => {
      qb.where('location_code', scannedValue).orWhere('barcode', scannedValue);
      if (endings.length > 0) qb.orWhereIn('location_code', endings);
    })
    .orderBy('location_code');
  const direct = (row: { location_code: string; barcode: string | null }) =>
    row.location_code === scannedValue || row.barcode === scannedValue;
  const candidates = rows.filter((row) => !direct(row)).map((row) => row.location_code as string);
  const addresses = await loadLocationAddresses(trx, shopId, candidates);
  return rows.filter((row) => direct(row) || addresses.get(row.location_code) === scannedValue);
}

/** One location or none; a value that denotes two locations is refused. */
export async function resolveLocationIdentity(trx: Knex.Transaction, shopId: number, scannedValue: string) {
  const matches = await matchLocationIdentities(trx, shopId, scannedValue);
  if (matches.length > 1) throw new LocationIdentityAmbiguousError();
  return matches[0] ?? null;
}

/** For a person scanning a bin: also accepts the older `LOC-` form of a value. */
export async function resolveScannedLocation(trx: Knex.Transaction, shopId: number, scannedValue: string) {
  return (await resolveLocationIdentity(trx, shopId, scannedValue))
    ?? (/^LOC-/i.test(scannedValue) ? resolveLocationIdentity(trx, shopId, scannedValue.slice(4)) : null);
}

/** For scans that are stored as proof and checked again by database guards,
 * which know codes and overrides only. Clients resolve an address to its code
 * first; one that arrives here unresolved is no match, before anything is written.
 */
export async function resolveStoredLocationScan(trx: Knex.Transaction, shopId: number, scannedValue: string) {
  const location = await resolveLocationIdentity(trx, shopId, scannedValue);
  return location && (location.location_code === scannedValue || location.barcode === scannedValue) ? location : null;
}
