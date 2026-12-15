// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 2 — MI-D22 / MI-D26.
// Backend adapter for the ONE shared address formatter: loads only the
// requested locations and their explicit ancestors (one bounded recursive
// query, tenant-scoped), then formats with @lasyncro/shared. No address is
// stored, migrated or used as an identity.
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
