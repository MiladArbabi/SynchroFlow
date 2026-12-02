import type { Knex } from 'knex';
import { resolveActiveProblemBin } from '../wms/receiveHeldCustody.service.js';

const table = 'problem_bin_physical_presence';

export type PresenceOperation =
  | { action: 'register'; operation_id: string; unit: string; bin: string; previous: string | null }
  | { action: 'collect'; operation_id: string; unit: string; registration: string };

export function presenceError(message: string, statusCode: number) {
  return Object.assign(new Error(message), { statusCode, errorCode: message });
}

export async function verifyPresenceUnit(trx: Knex.Transaction, shop: number, unit: string) {
  const identity = await trx('inventory_units')
    .where({ shop_id: shop, lasyncro_unit_id: unit })
    .first('identity_unverified');
  if (identity?.identity_unverified !== false) throw presenceError('PROBLEM_BIN_UNIT_NOT_VERIFIED', 404);
}

async function latestPresence(trx: Knex.Transaction, shop: number, unit: string) {
  // Follow the registration chain so a system-clock adjustment cannot
  // make an earlier, collected registration supersede the current one.
  return trx(`${table} as presence`)
    .where({ 'presence.shop_id': shop, 'presence.lasyncro_unit_id': unit })
    .whereNotExists(trx(`${table} as successor`).select(trx.raw('1')).whereRaw(
      'successor.shop_id = presence.shop_id AND successor.lasyncro_unit_id = presence.lasyncro_unit_id AND successor.previous_registration_id = presence.registration_id',
    ))
    .first('presence.*');
}

export async function inspectPresence(trx: Knex.Transaction, shop: number, unit: string) {
  await verifyPresenceUnit(trx, shop, unit);
  const latest = await latestPresence(trx, shop, unit);
  return {
    previous: latest?.registration_id ?? null,
    active: latest && !latest.collected_at
      ? { registration: latest.registration_id, location: latest.location_code } : null,
  };
}

export async function readPresenceOutcome(trx: Knex.Transaction, shop: number, actor: number, id: string) {
  const row = await trx(table).where('shop_id', shop).where(function () {
    this.where({ registration_id: id, registered_by: actor }).orWhere({ collection_id: id, collected_by: actor });
  }).first();
  if (!row) return { status: 'unresolved', operation_id: id };
  const common = { operation_id: id, unit: row.lasyncro_unit_id };
  const request: PresenceOperation = row.registration_id === id
    ? { ...common, action: 'register', bin: row.bin_scan, previous: row.previous_registration_id }
    : { ...common, action: 'collect', registration: row.registration_id };
  return { status: 'recorded', request, result: { operation_id: id, action: request.action, location: row.location_code } };
}

export async function writePresence(trx: Knex.Transaction, shop: number, actor: number, op: PresenceOperation) {
  // Serialize retries by operation ID and transitions by physical item.
  await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [`presence-op:${shop}:${op.operation_id}`]);
  const recorded = await trx(table).where('shop_id', shop).where(function () {
    this.where('registration_id', op.operation_id).orWhere('collection_id', op.operation_id);
  }).first();
  if (recorded) {
    const matches = recorded.lasyncro_unit_id === op.unit && (op.action === 'register'
      ? recorded.registration_id === op.operation_id && recorded.registered_by === actor &&
        recorded.previous_registration_id === op.previous && recorded.bin_scan === op.bin
      : recorded.collection_id === op.operation_id && recorded.collected_by === actor &&
        recorded.registration_id === op.registration);
    if (!matches) throw presenceError('PROBLEM_BIN_OPERATION_CONFLICT', 409);
    return { operation_id: op.operation_id, action: op.action, location: recorded.location_code };
  }
  await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [`presence-unit:${shop}:${op.unit}`]);
  await verifyPresenceUnit(trx, shop, op.unit);
  const latest = await latestPresence(trx, shop, op.unit);
  if (op.action === 'collect') {
    if (!latest || latest.registration_id !== op.registration || latest.collected_at) {
      throw presenceError('PROBLEM_BIN_COLLECTION_CHANGED', 409);
    }
    await trx(table).where({ shop_id: shop, registration_id: op.registration }).update({
      collection_id: op.operation_id, collected_by: actor, collected_at: trx.fn.now(),
    });
    return { operation_id: op.operation_id, action: op.action, location: latest.location_code };
  }

  if ((latest?.registration_id ?? null) !== op.previous) throw presenceError('PROBLEM_BIN_PRESENCE_CHANGED', 409);
  if (latest && !latest.collected_at) throw presenceError('PROBLEM_BIN_ALREADY_REGISTERED', 409);

  const bin = await resolveActiveProblemBin(trx, shop, op.bin);
  await trx(table).insert({
    shop_id: shop, registration_id: op.operation_id, previous_registration_id: op.previous,
    lasyncro_unit_id: op.unit, bin_scan: op.bin, location_code: bin.location_code, registered_by: actor,
  });
  return { operation_id: op.operation_id, action: op.action, location: bin.location_code };
}
