/** Write-ahead fence, never an offline queue. Recovery can only GET. */
export interface FreeStowScope { shopId: number; userId: number }
export interface ExactFreeStowBody { operation_id: string; source_scan: string; destination_scan: string; lasyncro_unit_id: string; custody_version: string }
export interface QuantityFreeStowBody { operation_id: string; mode: 'quantity'; representation: 'aggregate_counted' | 'whole_cohort'; source_scan: string; destination_scan: string; product_scan: string; variant_id: string; quantity: number; custody_version: string }
export type FreeStowBody = ExactFreeStowBody | QuantityFreeStowBody;
export type FreeStowIntent = Omit<ExactFreeStowBody, 'operation_id'> | Omit<QuantityFreeStowBody, 'operation_id'>;
export type PendingFreeStow = FreeStowScope & ({ version: 1; body: ExactFreeStowBody } | { version: 2; body: QuantityFreeStowBody });
export interface FreeStowConfirmation { quantity: number }
export interface FreeStowPreview { product_title?: string; variant_title?: string; image_url?: string; sku?: string; source_location: string; destination_location?: string; source_custody_version?: string; custody_version?: string; lasyncro_unit_id?: string; variant_id?: string; representation?: QuantityFreeStowBody['representation']; quantity_max?: number; quantity_required?: number }
export interface FreeStowPreviewInput { source_scan: string; destination_scan?: string; lasyncro_unit_id?: string; product_scan?: string }
export interface FreeStowRecovery {
  scopeKey: string; writesEnabled: boolean;
  read: () => PendingFreeStow | null;
  preview: (input: FreeStowPreviewInput) => Promise<FreeStowPreview>;
  submit: (body: FreeStowIntent, replacement?: PendingFreeStow,
    observe?: (pending: PendingFreeStow) => void) => Promise<FreeStowConfirmation | void>;
  check: () => Promise<FreeStowConfirmation | void>;
  resolve?: (options?: FreeStowResolutionOptions) => Promise<FreeStowResolution>;
  probeConnection?: () => Promise<void>;
}
const encodedSize = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).byteLength;
const failure = () => new Error('Movement confirmation remains pending. Do not repeat it; check the recorded outcome.');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 255 && v === v.trim() && !/[\u0000-\u001f\u007f]/.test(v);
const key = (s: FreeStowScope) => {
  if (![s.shopId, s.userId].every(v => Number.isSafeInteger(v) && v > 0)) throw failure();
  return `sf:free-stow-pending:v1:${s.shopId}:${s.userId}`;
};
function valid(p: PendingFreeStow, s: FreeStowScope): boolean {
  const b = p?.body;
  if (p?.shopId !== s.shopId || p?.userId !== s.userId || !b || !uuid.test(b.operation_id) || !text(b.source_scan) || !text(b.destination_scan) || !text(b.custody_version)) return false;
  if (p.version === 1) return /^LSU-[A-Za-z0-9-]{1,16}$/.test(p.body.lasyncro_unit_id)
    && Object.keys(b).sort().join(',') === 'custody_version,destination_scan,lasyncro_unit_id,operation_id,source_scan';
  if (p.version !== 2 || encodedSize(p) > 8192 || encodedSize(b) > 8192) return false;
  const q = p.body;
  return q.mode === 'quantity' && ['aggregate_counted', 'whole_cohort'].includes(q.representation) && uuid.test(q.variant_id)
    && text(q.product_scan) && !/^(LSU|LSO)-/.test(q.product_scan) && /^[0-9a-f]{64}$/.test(q.custody_version)
    && Number.isInteger(q.quantity) && q.quantity > 0 && q.quantity <= 2147483647
    && Object.keys(q).sort().join(',') === 'custody_version,destination_scan,mode,operation_id,product_scan,quantity,representation,source_scan,variant_id';
}
export function readPendingFreeStow(scope: FreeStowScope): PendingFreeStow | null {
  try {
    const raw = window.localStorage.getItem(key(scope));
    if (raw === null) return null;
    const p = JSON.parse(raw);
    if (!valid(p, scope)) throw failure();
    return p;
  } catch { throw failure(); }
}
const samePending = (a: PendingFreeStow | null, b: PendingFreeStow | null) =>
  JSON.stringify(a) === JSON.stringify(b);

function save(p: PendingFreeStow, expected: PendingFreeStow | null = null) {
  if (!valid(p, p) || encodedSize(p) > 8192 || encodedSize(p.body) > 8192
    || !samePending(readPendingFreeStow(p), expected)) throw failure();
  const encoded = JSON.stringify(p);
  window.localStorage.setItem(key(p), encoded);
  if (window.localStorage.getItem(key(p)) !== encoded) throw failure();
}
async function locked<T>(scope: FreeStowScope, work: () => Promise<T>): Promise<T> {
  if (!navigator.locks?.request) throw failure();
  return navigator.locks.request(key(scope), { mode: 'exclusive', ifAvailable: true }, async lock => {
    if (!lock) throw failure();
    return work();
  });
}
const assertCurrent = (current: () => boolean) => { if (!current()) throw failure(); };
function matches(p: PendingFreeStow, receipt: unknown) {
  const r = receipt as Record<string, any> | null;
  const result = r?.result;
  if (!(r?.status === 'recorded' && r.shop_id === p.shopId && r.operator_id === p.userId && r.operation_identity === p.body.operation_id
    && r.request && Object.keys(p.body).every(k => r.request[k] === (p.body as any)[k])
    && result?.context === 'free_stow' && result.operation_id === p.body.operation_id && result.custody_version === p.body.custody_version
    && text(result.source_location) && text(result.destination_location) && result.source_location !== result.destination_location)) return false;
  if (p.version === 1) return result.quantity === 1 && result.lasyncro_unit_id === p.body.lasyncro_unit_id;
  const q = p.body;
  if (encodedSize(receipt) > 16384 || Object.keys(r.request).length !== Object.keys(q).length || result.mode !== 'quantity'
    || result.representation !== q.representation || result.quantity !== q.quantity || result.variant_id !== q.variant_id
    || result.source_location !== q.source_scan || result.destination_location !== q.destination_scan
    || !Array.isArray(result.scanned_unit_ids) || result.scanned_unit_ids.length !== 0) return false;
  if (q.representation === 'aggregate_counted') return result.verification === 'aggregate_count' && result.member_ids === undefined;
  return result.verification === 'whole_cohort_count' && Array.isArray(result.member_ids) && result.member_ids.length === q.quantity
    && new Set(result.member_ids).size === q.quantity && result.member_ids.every((id: unknown) => typeof id === 'string' && uuid.test(id));
}
async function confirm(p: PendingFreeStow, get: (id: string) => Promise<unknown>, current: () => boolean) {
  assertCurrent(current);
  const receipt = await get(p.body.operation_id);
  assertCurrent(current);
  if (!matches(p, receipt) || JSON.stringify(readPendingFreeStow(p)) !== JSON.stringify(p)) throw failure();
  window.localStorage.removeItem(key(p));
  if (window.localStorage.getItem(key(p)) !== null) throw failure();
  return { quantity: p.version === 2 ? p.body.quantity : 1 };
}
export async function submitFreeStowOperation(
  p: PendingFreeStow,
  post: (body: FreeStowBody) => Promise<unknown>,
  get: (id: string) => Promise<unknown>,
  current: () => boolean,
  replacement?: ClosedFreeStowReplacement
): Promise<FreeStowConfirmation> {
  const immutable = JSON.parse(JSON.stringify(p)) as PendingFreeStow;
  const previous = replacement
    ? JSON.parse(JSON.stringify(replacement.pending)) as PendingFreeStow
    : null;
  const resolvePrevious = replacement?.resolve;

  return locked(immutable, async () => {
    assertCurrent(current);

    if (previous) {
      if (!valid(immutable,immutable) || !valid(previous,immutable)
        || immutable.body.operation_id === previous.body.operation_id
        || !samePending(readPendingFreeStow(immutable),previous)
        || !resolvePrevious) throw failure();

      const closure = await resolvePrevious(JSON.parse(JSON.stringify(previous.body)));
      assertCurrent(current);

      if (!matchesNoncommitment(previous,closure)) throw failure();
    }

    save(immutable,previous);
    assertCurrent(current);
    await post({ ...immutable.body });
    return confirm(immutable, get, current);
  });
}
export async function recoverFreeStowOperation(scope: FreeStowScope, get: (id: string) => Promise<unknown>, current: () => boolean): Promise<FreeStowConfirmation> {
  return locked(scope, async () => {
    assertCurrent(current);
    const p = readPendingFreeStow(scope);
    if (!p) throw failure();
    return confirm(p, get, current);
  });
}



function exactRecoveryRequest(p: PendingFreeStow, value: unknown): boolean {
  const r = value as Record<string, any> | null;
  return Boolean(r?.request && typeof r.request === 'object'
    && !Array.isArray(r.request)
    && Object.keys(r.request).sort().join(',') === Object.keys(p.body).sort().join(',')
    && Object.entries(p.body).every(([k,v]) =>
      JSON.stringify(r.request[k]) === JSON.stringify(v)));
}

function matchesNoncommitment(p: PendingFreeStow, value: unknown): boolean {
  const r = value as Record<string, any> | null;
  return exactRecoveryRequest(p,value)
    && r?.status === 'not_committed'
    && r.shop_id === p.shopId
    && r.operator_id === p.userId
    && r.operation_identity === p.body.operation_id
    && r.result === undefined;
}

export interface ClosedFreeStowReplacement {
  pending: PendingFreeStow;
  resolve: (body: FreeStowBody) => Promise<unknown>;
}

export interface FreeStowResolutionOptions {
  observed?: PendingFreeStow;
  retainNoncommitment?: boolean;
}

// RC1330: terminal resolution is not an original movement retry.
export type FreeStowResolution =
  | { status: 'recorded'; pending: PendingFreeStow; quantity: number }
  | { status: 'not_committed'; pending: PendingFreeStow };

export async function resolvePendingFreeStowOperation(
  scope: FreeStowScope,
  resolve: (body: FreeStowBody) => Promise<unknown>,
  current: () => boolean,
  options: FreeStowResolutionOptions = {}
): Promise<FreeStowResolution> {
  const observed = options.observed
    ? JSON.parse(JSON.stringify(options.observed)) as PendingFreeStow
    : null;
  const retain = options.retainNoncommitment === true;

  return locked(scope, async () => {
    assertCurrent(current);

    const durable = readPendingFreeStow(scope);

    if (observed && !valid(observed,scope)) throw failure();
    if (durable && observed && !samePending(durable,observed)) throw failure();

    const p = durable ?? observed;
    if (!p) throw failure();

    const value = await resolve(JSON.parse(JSON.stringify(p.body)));
    assertCurrent(current);

    const closed = matchesNoncommitment(p,value);
    const recorded = exactRecoveryRequest(p,value) && matches(p,value);

    if (!closed && !recorded) throw failure();
    if (!samePending(readPendingFreeStow(scope),durable)) throw failure();

    // Retain existing fences, never recreate cleared ones.
    if (!(closed && retain) && durable) {
      window.localStorage.removeItem(key(scope));
      if (window.localStorage.getItem(key(scope)) !== null) throw failure();
    }

    return closed
      ? {status:'not_committed',pending:p}
      : {status:'recorded',pending:p,quantity:p.version===2?p.body.quantity:1};
  });
}
