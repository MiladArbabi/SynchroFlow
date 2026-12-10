// apps/backend/src/api/wms/packagingProfiles.controller.ts
//
// SF-SHIP-OPERATIONS-S1-001 (F3) — merchant packaging profiles: schema + authorized API only.
// Reads: wms:read. Writes: wms:settings:write (owner/admin). Configuration UX is deferred.
// Profiles are never deleted; deactivate them instead. Nothing here selects, recommends or
// applies a profile to a parcel, and no weight or dimension is ever invented.

import type { Request, Response } from 'express';
import type { Knex } from 'knex';
import db from '@lasyncro/backend-core/db.js';

const TYPES = ['box', 'mailer', 'envelope', 'tube', 'custom'] as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLUMNS = [
  'id', 'name', 'packaging_type', 'length_mm', 'width_mm', 'height_mm', 'tare_weight_g', 'max_load_g',
  'cost_amount', 'cost_currency', 'active', 'is_default', 'created_at', 'updated_at',
];
const DIMENSIONS = ['length_mm', 'width_mm', 'height_mm'] as const;

class InvalidProfile extends Error {}

async function inTenant<T>(shopId: number, fn: (trx: Knex.Transaction) => Promise<T>): Promise<T> {
  return db.transaction(async (trx) => {
    await trx.raw(`SET LOCAL "app.current_tenant" = '${Number(shopId)}'`);
    return fn(trx);
  });
}

function intIn(value: unknown, field: string, min: number, max: number): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new InvalidProfile(`${field} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

/** Validate the fields present in `body`. `full` requires name and type (create). */
function parseProfile(body: unknown, full: boolean): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new InvalidProfile('Invalid request body');
  const b = body as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(b, k);
  if (full || has('name')) {
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    if (!name || name.length > 120) throw new InvalidProfile('name is required (at most 120 characters)');
    out.name = name;
  }
  if (full || has('packaging_type')) {
    if (!TYPES.includes(b.packaging_type as typeof TYPES[number])) {
      throw new InvalidProfile(`packaging_type must be one of ${TYPES.join(', ')}`);
    }
    out.packaging_type = b.packaging_type;
  }
  const dims = DIMENSIONS.filter(has);
  if (dims.length > 0 || full) {
    if (dims.length !== 0 && dims.length !== DIMENSIONS.length) {
      throw new InvalidProfile('length_mm, width_mm and height_mm are given together');
    }
    const values = DIMENSIONS.map((k) => (has(k) ? intIn(b[k], k, 1, 10000) : null));
    if (values.some((v) => v === null) && values.some((v) => v !== null)) {
      throw new InvalidProfile('length_mm, width_mm and height_mm are all known or all unknown');
    }
    if (dims.length > 0) DIMENSIONS.forEach((k, i) => { out[k] = values[i]; });
  }
  if (has('tare_weight_g')) out.tare_weight_g = intIn(b.tare_weight_g, 'tare_weight_g', 0, 1_000_000);
  if (has('max_load_g')) out.max_load_g = intIn(b.max_load_g, 'max_load_g', 1, 1_000_000);
  if (has('cost_amount') || has('cost_currency')) {
    const amount = b.cost_amount ?? null;
    const currency = b.cost_currency ?? null;
    if ((amount === null) !== (currency === null)) throw new InvalidProfile('cost_amount and cost_currency are given together');
    if (amount !== null) {
      if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || amount > 1e9) {
        throw new InvalidProfile('cost_amount must be a non-negative amount');
      }
      if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) throw new InvalidProfile('cost_currency must be an ISO 4217 code');
    }
    out.cost_amount = amount;
    out.cost_currency = currency;
  }
  if (!full && has('active')) {
    if (typeof b.active !== 'boolean') throw new InvalidProfile('active must be true or false');
    out.active = b.active;
    if (b.active === false) out.is_default = false; // a retired profile is never the default
  }
  // S3 C02: one optional shop default; new packages start with it.
  if (!full && has('is_default')) {
    if (typeof b.is_default !== 'boolean') throw new InvalidProfile('is_default must be true or false');
    if (b.is_default && b.active === false) throw new InvalidProfile('An inactive profile cannot be the default');
    out.is_default = b.is_default;
  }
  return out;
}

function respondError(res: Response, error: unknown, scope: string) {
  if (error instanceof InvalidProfile) return res.status(400).json({ error: 'PACKAGING_PROFILE_INVALID', message: error.message });
  const code = (error as { code?: string })?.code;
  if (code === '23505') return res.status(409).json({ error: 'PACKAGING_PROFILE_NAME_TAKEN', message: 'An active packaging profile already uses this name.' });
  if (code === '23514') return res.status(400).json({ error: 'PACKAGING_PROFILE_INVALID', message: 'The packaging profile values are inconsistent.' });
  console.error(`[WMS_PACKAGING_PROFILE_${scope}_FAILED]`, { code: code ?? null });
  return res.status(500).json({ error: 'PACKAGING_PROFILE_FAILED', message: 'The packaging profile could not be saved.' });
}

// GET /api/v1/wms/packaging-profiles
export const httpListPackagingProfiles = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const profiles = await inTenant(shopId, (trx) => trx('packaging_profiles').where({ shop_id: shopId })
      .orderBy([{ column: 'active', order: 'desc' }, { column: 'name', order: 'asc' }]).select(COLUMNS));
    return res.status(200).json({ profiles });
  } catch (error) {
    return respondError(res, error, 'LIST');
  }
};

// POST /api/v1/wms/packaging-profiles
export const httpCreatePackagingProfile = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const values = parseProfile(req.body, true);
    const [profile] = await inTenant(shopId, (trx) => trx('packaging_profiles')
      .insert({ ...values, shop_id: shopId, created_by: userId }).returning(COLUMNS));
    return res.status(201).json({ profile });
  } catch (error) {
    return respondError(res, error, 'CREATE');
  }
};

// PATCH /api/v1/wms/packaging-profiles/:profileId
export const httpUpdatePackagingProfile = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });
  const profileId = typeof req.params.profileId === 'string' ? req.params.profileId : '';
  if (!UUID_RE.test(profileId)) return res.status(404).json({ error: 'PACKAGING_PROFILE_NOT_FOUND' });
  try {
    const values = parseProfile(req.body, false);
    if (Object.keys(values).length === 0) throw new InvalidProfile('No changes given');
    const [profile] = await inTenant(shopId, async (trx) => {
      if (values.is_default === true) {
        await trx('packaging_profiles').where({ shop_id: shopId, is_default: true }).whereNot({ id: profileId })
          .update({ is_default: false, updated_at: trx.fn.now() });
      }
      return trx('packaging_profiles').where({ id: profileId, shop_id: shopId })
        .update({ ...values, updated_at: trx.fn.now() }).returning(COLUMNS);
    });
    if (!profile) return res.status(404).json({ error: 'PACKAGING_PROFILE_NOT_FOUND' });
    return res.status(200).json({ profile });
  } catch (error) {
    return respondError(res, error, 'UPDATE');
  }
};
