// Release D, canonical warehouse address, slice 2 — the one way a location label is generated, for one location and for a sheet.
//
// The PDF is made between two short transactions, because Stow and every map change wait for the same location lock. The second one
// takes that lock, reads the locations again and records address and date for the whole selection, or refuses all of it. A recorded
// label was generated; whether it was printed is not known.
import db from '@lasyncro/backend-core/db.js';
import type { Knex } from 'knex';
import { assertLabelAddressesUnique, loadLocationAddresses } from '../inventory/locationAddress.service.js';
import { lockLocationHierarchy } from '../inventory/locationHierarchy.service.js';
import {
  generateWarehouseLabelPdf, generateWarehouseLabelSheetPdf, SINGLE_LABEL_FORMAT, type WarehouseLabelZone,
} from './warehouseLabelPdf.service.js';

/** The selection is not what the person saw: a location moved, became inactive or is gone. */
export class LabelSelectionStaleError extends Error {
  readonly code = 'LABEL_SELECTION_STALE';
  constructor(readonly locations: string[]) { super('LABEL_SELECTION_STALE'); }
}

type LabelSource = WarehouseLabelZone & { address: string; active: boolean; inside: string[] };

async function inTenant<T>(shopId: number, body: (trx: Knex.Transaction) => Promise<T>): Promise<T> {
  return db.transaction(async (trx) => {
    await trx.raw(`SET LOCAL "app.current_tenant" = '${Number(shopId)}'`);
    return body(trx);
  });
}

/** Everything a label shows. `lock` also holds the rows, for writers that do not take the location lock. */
async function readLabelSources(trx: Knex.Transaction, shopId: number, codes: readonly string[], lock = false): Promise<LabelSource[]> {
  const query = trx('warehouse_locations').where({ shop_id: shopId }).whereIn('location_code', codes)
    .orderBy('location_code').select('location_code', 'type', 'zone_type', 'active');
  const rows: Array<Omit<LabelSource, 'address' | 'inside'>> = await (lock ? query.forUpdate() : query);
  const addresses = await loadLocationAddresses(trx, shopId, rows.map((row) => row.location_code));
  const aisles = rows.filter((row) => row.type === 'lane').map((row) => row.location_code);
  const children: Array<{ location_code: string; parent_location_code: string }> = aisles.length === 0 ? []
    : await trx('warehouse_locations').where({ shop_id: shopId }).whereIn('parent_location_code', aisles)
      .orderBy('location_code').select('location_code', 'parent_location_code');
  return rows.map((row) => ({ ...row, address: addresses.get(row.location_code)!,
    inside: children.filter((child) => child.parent_location_code === row.location_code).map((child) => child.location_code) }));
}

/**
 * Generates the labels and records them, or throws and records nothing. Returns null when none of the locations exists.
 * `shown` holds the addresses the person saw; without them only a change during generation is noticed.
 */
export async function generateLocationLabels(shopId: number, request: {
  codes: readonly string[]; formatId: string; shown?: Readonly<Record<string, string>>;
}): Promise<Buffer | null> {
  const codes = Array.from(new Set(request.codes));
  const sources = await inTenant(shopId, (trx) => readLabelSources(trx, shopId, codes));
  if (sources.length === 0) return null;
  const shown = new Map(Object.entries(request.shown ?? {}));
  const byCode = new Map(sources.map((source) => [source.location_code, source]));
  const stale = codes.filter((code) => {
    const source = byCode.get(code);
    return !source?.active || (shown.has(code) && shown.get(code) !== source.address);
  });
  if (stale.length > 0) throw new LabelSelectionStaleError(stale);

  const pdf = request.formatId === SINGLE_LABEL_FORMAT
    ? await generateWarehouseLabelPdf(sources[0], sources[0].inside)
    : await generateWarehouseLabelSheetPdf(sources, request.formatId);

  await inTenant(shopId, async (trx) => {
    await lockLocationHierarchy(trx, shopId);
    const now = new Map((await readLabelSources(trx, shopId, codes, true)).map((source) => [source.location_code, source]));
    const changed = codes.filter((code) => JSON.stringify(now.get(code)) !== JSON.stringify(byCode.get(code)));
    if (changed.length > 0) throw new LabelSelectionStaleError(changed);
    await assertLabelAddressesUnique(trx, shopId, new Map(sources.map((source) => [source.location_code, source.address])));
    await trx.raw(
      `UPDATE warehouse_locations wl SET label_address = label.address, last_printed_at = now()
         FROM unnest(?::text[], ?::text[]) AS label(code, address)
        WHERE wl.shop_id = ? AND wl.location_code = label.code`,
      [sources.map((source) => source.location_code), sources.map((source) => source.address), shopId],
    );
  });
  return pdf;
}
