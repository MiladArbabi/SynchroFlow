// MON-REM-01B-3 — permanent commercial-capacity ownership contracts.

import fs from 'fs';
import path from 'path';
import { PLAN_LIMITS } from '@lasyncro/commercial-policy';

const ROOT = process.cwd();
const MEMBERS_CONTROLLER = path.join(
  ROOT,
  'apps/backend/src/api/members/members.controller.ts'
);

const ACCOUNT_STANDING_SERVICE = path.join(process.cwd(), 'packages/backend-core/src/services/account-standing.service.ts');
const SEAT_CAPACITY_SERVICE = path.join(
  ROOT,
  'apps/backend/src/services/billing/seat-capacity.service.ts'
);

function read(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function walk(dir: string): string[] {
  const out: string[] = [];

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      out.push(...walk(full));
      continue;
    }

    if (entry.isFile() && entry.name.endsWith('.ts')) {
      out.push(full);
    }
  }

  return out;
}

function createMemberBody(): string {
  const src = fs.readFileSync(MEMBERS_CONTROLLER, 'utf8');
  const start = src.indexOf('export const createMember');
  const end = src.indexOf('export const revokeMember', start);

  if (start < 0 || end < 0) {
    throw new Error('createMember source boundary not found');
  }

  return src.slice(start, end);
}

describe('MON-REM-01B-3 — seat/location commercial boundaries', () => {
  it('GREEN CONTROL: shared seat-capacity resolver owns canonical commercial-policy limits', () => {
    const service = fs.readFileSync(SEAT_CAPACITY_SERVICE, 'utf8');

    expect(service).toMatch(
      /from\s+['"]@lasyncro\/commercial-policy['"]/
    );

    expect(service).toMatch(
      /standardLimits\s*\(/
    );
  });

  it('GREEN CONTROL: createMember never treats JWT tier as seat-capacity truth', () => {
    const body = createMemberBody();
    const service = fs.readFileSync(SEAT_CAPACITY_SERVICE, 'utf8');

    expect(body).not.toMatch(
      /req\.user(?:!|\?)?\.tier|req\.user!\.tier|req\.user\?\.tier/
    );

    expect(body).toMatch(
      /resolveSeatCapacity\s*\(/
    );

    // PLAN-ACCESS-01: the plan comes from the shared account-standing reader.
    expect(service).toMatch(/readAccountStanding\(\s*trx,\s*shopId/);
    expect(fs.readFileSync(ACCOUNT_STANDING_SERVICE, 'utf8')).toMatch(
      /trx\(['"]shop_subscriptions['"]\)/
    );

    expect(service).toMatch(/standing\.effectiveTier/);
    expect(service).toMatch(/standing\.extraSeats/);
  });

  it('GREEN CONTROL: seat check is serialized on the authoritative per-shop subscription row', () => {
    const body = createMemberBody();
    const service = fs.readFileSync(SEAT_CAPACITY_SERVICE, 'utf8');

    // The shared resolver owns the authoritative subscription-row lock.
    expect(service).toMatch(/readAccountStanding\(\s*trx,\s*shopId,\s*\{\s*lock:\s*options\.lockSubscription\s*\}\)/);
    // The lock is taken before the plan and the time are read.
    expect(fs.readFileSync(ACCOUNT_STANDING_SERVICE, 'utf8')).toMatch(
      /if\s*\(options\.lock\)\s*await\s+trx\(['"]shop_subscriptions['"]\)[\s\S]{0,120}\.forUpdate\(\)[\s\S]{0,250}clock_timestamp\(\)/
    );

    // Capacity observation is performed in that same resolver transaction.
    expect(service).toMatch(
      /trx\(['"]shop_memberships['"]\)[\s\S]{0,700}\.count\(['"]id as count['"]\)/
    );

    // createMember explicitly requests the lock and then performs both writes
    // with the same trx after capacity has been resolved.
    const resolveIndex = body.indexOf('resolveSeatCapacity(trx, shopId');
    const lockIndex = body.indexOf('lockSubscription: true', resolveIndex);
    const userInsertIndex = body.indexOf("trx('users')", lockIndex);
    const membershipInsertIndex = body.indexOf(
      "trx('shop_memberships')",
      userInsertIndex,
    );

    expect(resolveIndex).toBeGreaterThanOrEqual(0);
    expect(lockIndex).toBeGreaterThan(resolveIndex);
    expect(userInsertIndex).toBeGreaterThan(lockIndex);
    expect(membershipInsertIndex).toBeGreaterThan(userInsertIndex);
  });

  it('EXPECTED RED: Scale seat enforcement contains no unlimited/Infinity escape hatch', () => {
    const body = createMemberBody();

    expect(body).not.toMatch(/\bInfinity\b/);
    expect(body).not.toMatch(/Scale[\s\S]{0,100}unlimited/i);
  });

  it('GREEN CONTROL: no merchant warehouse-root creation boundary exists without quota awareness', () => {
    const srcRoot = path.join(ROOT, 'apps/backend/src');

    const allowedBootstrapOwners = new Set([
      'apps/backend/src/api/auth/auth.controller.ts',
      'apps/backend/src/api/integrations/integration.controller.ts',
    ]);

    // Narrow, evidence-backed exception: the post-erasure reinstall bootstrap creates the
    // single initial default warehouse (within the starter locationLimit of 1) for an
    // erased, unclaimed shop. Its guarantees are asserted below rather than assumed.
    const postErasureBootstrap =
      'apps/backend/src/services/shopify/shopifyPostErasureReinstall.service.ts';
    const bootstrapSrc = read(postErasureBootstrap);
    const insertCount = (bootstrapSrc.match(/trx\(['"]warehouses['"]\)\s*\.insert\(/g) ?? []).length;
    const body = bootstrapSrc.slice(bootstrapSrc.indexOf('export async function ensurePostErasureBaseline'));
    const bootstrapGuarded =
      insertCount === 1 &&
      body.indexOf('POST_ERASURE_BASELINE_NOT_ELIGIBLE') >= 0 &&
      body.indexOf('POST_ERASURE_BASELINE_INCONSISTENT') > body.indexOf('POST_ERASURE_BASELINE_NOT_ELIGIBLE') &&
      body.indexOf('SHOPIFY_REPROVISION_REQUIRES_ACTIVE_INSTALLATION') >= 0 &&
      body.indexOf("trx('warehouses')\n    .insert") > body.indexOf('POST_ERASURE_BASELINE_INCONSISTENT') &&
      /is_default:\s*true/.test(body) &&
      PLAN_LIMITS.starter.locationLimit === 1;
    if (bootstrapGuarded) allowedBootstrapOwners.add(postErasureBootstrap);

    const violations: string[] = [];

    for (const file of walk(srcRoot)) {
      const rel = path.relative(ROOT, file).replace(/\\/g, '/');

      if (rel.includes('/scripts/')) continue;

      const src = fs.readFileSync(file, 'utf8');

      const createsWarehouse =
        /(?:trx|db)\(['"]warehouses['"]\)\s*\.insert\(/.test(src);

      if (!createsWarehouse) continue;

      if (allowedBootstrapOwners.has(rel)) continue;

      const quotaAware =
        /\blocationLimit\b|\bstandardLimits\s*\(/.test(src);

      if (!quotaAware) violations.push(rel);
    }

    expect(violations).toEqual([]);
  });

  it('GREEN CONTROL: finite canonical location limits remain ratified', () => {
    const limits = read('packages/commercial-policy/src/limits.ts');

    expect(limits).toMatch(/starter[\s\S]{0,350}locationLimit:\s*1/);
    expect(limits).toMatch(/core[\s\S]{0,350}locationLimit:\s*1/);
    expect(limits).toMatch(/growth[\s\S]{0,350}locationLimit:\s*3/);
    expect(limits).toMatch(/scale[\s\S]{0,350}locationLimit:\s*10/);
  });
});
