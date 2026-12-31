// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 2 — MI-D22 / MI-D26.
// Backend adapter for the ONE shared address formatter: loads only the
// requested locations and their explicit ancestors (one bounded recursive
// query, tenant-scoped), then formats with @lasyncro/shared. No address is
// stored. Release D: a scan may name a location by its address, so no two
// locations of a shop may answer to the same value.
import type { Knex } from 'knex';
import { formatLocationAddress, type AddressableLocation } from '@lasyncro/shared';

export async function loadLocationAddresses(
  trx: Knex.Transaction,
  shopId: number,
  codes: readonly string[],
): Promise<Map<string, string>> {
  const unique = Array.from(new Set(codes));
  if (unique.length === 0) return new Map();
  // UNION (not UNION ALL) terminates even on a malformed cyclic chain.
  const result = await trx.raw<{ rows: AddressableLocation[] }>(
    `WITH RECURSIVE chain AS (
       SELECT location_code, parent_location_code, type, barcode
         FROM warehouse_locations
        WHERE shop_id = ? AND location_code = ANY(?::text[])
       UNION
       SELECT p.location_code, p.parent_location_code, p.type, p.barcode
         FROM warehouse_locations p
         JOIN chain c ON p.location_code = c.parent_location_code
        WHERE p.shop_id = ?
     )
     SELECT location_code, parent_location_code, type, barcode FROM chain`,
    [shopId, unique, shopId],
  );
  const byCode = new Map(result.rows.map((row) => [row.location_code, row]));
  return new Map(unique.map((code) => [code, formatLocationAddress(code, byCode)]));
}

/** Every value the shop's locations answer to (code, override, address), and which locations share it. */
async function loadLocationValues(trx: Knex.Transaction, shopId: number) {
  const rows: AddressableLocation[] = await trx('warehouse_locations').where({ shop_id: shopId })
    .select('location_code', 'parent_location_code', 'type', 'barcode', 'label_address');
  const byCode = new Map(rows.map((row) => [row.location_code, row]));
  const holders = new Map<string, Set<string>>();
  for (const row of rows) {
    for (const value of [row.location_code, row.barcode, formatLocationAddress(row.location_code, byCode)]) {
      if (value) holders.set(value, (holders.get(value) ?? new Set()).add(row.location_code));
    }
  }
  return { rows, holders };
}

/** Per location, the values that name it and no other. For a device that may not look locations up. */
export async function loadUniqueLocationScans(
  trx: Knex.Transaction, shopId: number, codes: readonly string[],
): Promise<Map<string, string[]>> {
  const scans = new Map(codes.map((code) => [code, [] as string[]]));
  if (scans.size === 0) return scans;
  for (const [value, owners] of (await loadLocationValues(trx, shopId)).holders) {
    if (owners.size === 1) for (const code of owners) scans.get(code)?.push(value);
  }
  return scans;
}

/**
 * Refuses a write after which a changed location, or one beneath it, shares its
 * code, override or address with another location, or answers to the address on
 * another location's last generated label (CA-10): that label may still hang there. Call after the write and
 * under lockLocationHierarchy: the rows then show the outcome, a refusal rolls
 * it back, and simultaneous writers are judged one after the other. Two equal
 * codes or overrides are already refused by the database.
 */
export async function assertCanonicalAddressesAvailable(
  trx: Knex.Transaction, shopId: number, changedCodes: readonly string[],
): Promise<void> {
  const { rows, holders } = await loadLocationValues(trx, shopId);
  const children = new Map<string, string[]>();
  for (const row of rows) {
    if (row.parent_location_code) children.set(row.parent_location_code, [...(children.get(row.parent_location_code) ?? []), row.location_code]);
  }
  const affected = new Set(changedCodes);
  for (const code of affected) for (const child of children.get(code) ?? []) affected.add(child);
  for (const codes of holders.values()) {
    if (codes.size > 1 && [...codes].some((code) => affected.has(code))) throw new Error('LOCATION_ADDRESS_COLLISION');
  }
  for (const { location_code: labelled, label_address: value } of rows) {
    if (value && [...(holders.get(value) ?? [])].some((code) => code !== labelled && affected.has(code))) throw new Error('LOCATION_ADDRESS_COLLISION');
  }
}

/** Refuses a label whose address another location answers to, or carries on its own last label. Call under lockLocationHierarchy. */
export async function assertLabelAddressesUnique(
  trx: Knex.Transaction, shopId: number, addresses: ReadonlyMap<string, string>,
): Promise<void> {
  const { rows, holders } = await loadLocationValues(trx, shopId);
  const labelled = new Map(rows.filter((row) => row.label_address).map((row) => [row.label_address!, row.location_code]));
  for (const [code, address] of addresses) {
    const others = [...(holders.get(address) ?? []), labelled.get(address) ?? code].filter((other) => other !== code);
    if (others.length > 0) throw new Error('LOCATION_ADDRESS_COLLISION');
  }
}
