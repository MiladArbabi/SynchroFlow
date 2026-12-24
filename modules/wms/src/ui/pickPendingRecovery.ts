import type { LineItem } from './pages/PickSessionPage.js';
export interface PickReceipt {
  status: 'recorded' | 'unresolved'; operation_identity: string; operation_type?: 'pick' | 'exception';
  pick_batch_id?: string; reservation_allocation_id?: string | null; lasyncro_line_item_id?: string;
  lasyncro_variant_id?: string; location_code?: string | null; operator_id?: number;
  quantity_required?: number; quantity_confirmed?: number; quantity_found?: number;
  lasyncro_unit_ids?: string[]; scan_id?: string | null; inventory_movement_id?: string | null;
  pick_exception_id?: string | null; exception_type?: string | null; device_event_id?: string | null;
}
export interface PickPendingDraft {
  kind: 'pick' | 'exception'; body: Record<string, any>; item: LineItem;
}
export interface PendingPickOperation extends PickPendingDraft {
  version: 1; shopId: number; userId: number; batchId: string; generation: string; requestId: string;
}
const prefix = 'sf:pick-pending:v1:';
const key = (shopId: number, userId: number, batchId: string) => `${prefix}${shopId}:${userId}:${batchId}`;
const storageError = () => Object.assign(new Error('Pick cannot continue until its pending confirmation can be saved or read on this browser.'), { code: 'PICK_PENDING_STORAGE_FAILED' });
export function readPendingPick(shopId: number, userId: number, batchId: string): PendingPickOperation | null {
  try {
    if (!Number.isSafeInteger(shopId) || shopId <= 0 || !Number.isSafeInteger(userId) || userId <= 0 || !batchId) throw storageError();
    const raw = window.localStorage.getItem(key(shopId, userId, batchId));
    if (raw === null) return null;
    const p = JSON.parse(raw) as PendingPickOperation;
    if (p.version !== 1 || p.shopId !== shopId || p.userId !== userId || p.batchId !== batchId
      || !p.generation || !p.requestId || !['pick', 'exception'].includes(p.kind)
      || !p.body || !p.item || !p.body.lasyncro_line_item_id || !p.body.lasyncro_variant_id
      || p.item.lasyncro_line_item_id !== p.body.lasyncro_line_item_id
      || (p.item.reservation_allocation_id ?? null) !== (p.body.reservation_allocation_id ?? null)) throw storageError();
    const b = p.body;
    const ids = b.lasyncro_unit_ids ?? (b.lasyncro_unit_id ? [b.lasyncro_unit_id] : []);
    if (b.pick_claim_generation !== p.generation || b.device_event_id !== p.requestId
      || p.item.lasyncro_variant_id !== b.lasyncro_variant_id || typeof p.item.product_title !== 'string'
      || !Number.isInteger(p.item.quantity) || p.item.quantity <= 0 || !Array.isArray(ids)
      || ids.some((id: unknown) => typeof id !== 'string' || !id) || new Set(ids).size !== ids.length
      || (p.kind === 'pick' ? b.quantity_confirmed !== p.item.quantity :
        b.quantity_required !== p.item.quantity || !Number.isInteger(b.quantity_found) || b.quantity_found < 0 || b.quantity_found > p.item.quantity || typeof b.exception_type !== 'string')) throw storageError();
    return p;
  } catch { throw storageError(); }
}
/** Write-ahead safety fence only: never replayed, never an offline queue. */
export function savePendingPick(p: PendingPickOperation): void {
  try {
    const old = readPendingPick(p.shopId, p.userId, p.batchId);
    if (old) throw storageError(); // no new submission may replace unresolved work
    const encoded = JSON.stringify(p);
    window.localStorage.setItem(key(p.shopId, p.userId, p.batchId), encoded);
    if (window.localStorage.getItem(key(p.shopId, p.userId, p.batchId)) !== encoded || !readPendingPick(p.shopId, p.userId, p.batchId)) throw storageError();
  } catch { throw storageError(); }
}
export function clearPendingPick(p: PendingPickOperation): void {
  try {
    const old = readPendingPick(p.shopId, p.userId, p.batchId);
    if (!old || old.requestId !== p.requestId) throw storageError();
    window.localStorage.removeItem(key(p.shopId, p.userId, p.batchId));
    if (window.localStorage.getItem(key(p.shopId, p.userId, p.batchId)) !== null) throw storageError();
  } catch { throw storageError(); }
}
export function pickOutcomeSelector(p: PendingPickOperation): Record<string, string> {
  return { operation_type: p.kind, lasyncro_line_item_id: p.body.lasyncro_line_item_id,
    ...(p.body.reservation_allocation_id ? { reservation_allocation_id: p.body.reservation_allocation_id } : {}),
    ...(p.kind === 'exception' ? { device_event_id: p.requestId } : {}) };
}
export function matchesPickReceipt(p: PickPendingDraft, receipt: PickReceipt, batchId: string, operatorId?: number): boolean {
  const b = p.body;
  const identity = p.kind === 'pick' ? `pick:${batchId}:${b.reservation_allocation_id ?? b.lasyncro_line_item_id}` : `exception:${b.device_event_id}`;
  const ids = b.lasyncro_unit_ids ?? (b.lasyncro_unit_id ? [b.lasyncro_unit_id] : []);
  const actual = receipt.lasyncro_unit_ids;
  return receipt.status === 'recorded' && receipt.operation_identity === identity && receipt.operation_type === p.kind
    && receipt.pick_batch_id === batchId && receipt.lasyncro_line_item_id === b.lasyncro_line_item_id
    && (receipt.reservation_allocation_id ?? null) === (b.reservation_allocation_id ?? null)
    && receipt.lasyncro_variant_id === b.lasyncro_variant_id
    && (receipt.location_code === (b.location_code ?? p.item.location_code) || (!b.reservation_allocation_id && receipt.location_code === null))
    && (operatorId === undefined || receipt.operator_id === operatorId)
    && receipt.quantity_required === p.item.quantity
    && receipt.quantity_confirmed === (p.kind === 'pick' ? b.quantity_confirmed : b.quantity_found)
    && Array.isArray(actual) && new Set(actual).size === actual.length && actual.length === ids.length
    && [...actual].sort().every((v, i) => v === [...ids].sort()[i])
    && (p.kind === 'pick' ? Boolean(receipt.scan_id && receipt.inventory_movement_id) :
      Boolean(receipt.pick_exception_id) && receipt.device_event_id === b.device_event_id && receipt.exception_type === b.exception_type
        && (b.quantity_found === 0 || Boolean(receipt.scan_id && receipt.inventory_movement_id)));
}

export async function withPickPendingLock<T>(shopId: number, userId: number, batchId: string, run: () => Promise<T>): Promise<T> {
  if (!navigator.locks?.request) throw storageError();
  return navigator.locks.request(key(shopId, userId, batchId), { mode: 'exclusive', ifAvailable: true }, async lock => {
    if (!lock) throw storageError();
    return run();
  });
}

/** A signed-in client. Paths are relative to the API root, and each call returns the response body. */
export interface PickHttp {
  get: (path: string, config: { headers: Record<string, string>; params: Record<string, string> }) => Promise<unknown>;
  post: (path: string, body: unknown) => Promise<unknown>;
}
export type PickSettlement =
  | { status: 'none' }
  | { status: 'recorded'; pending: PendingPickOperation; receipt?: PickReceipt }
  /** Nothing was saved. */
  | { status: 'refused'; pending: PendingPickOperation; error: unknown }
  /** The claim it belonged to is over, so it can no longer be saved; whether it was is not known here. */
  | { status: 'closed'; pending: PendingPickOperation; code: string }
  /**
   * Saved or not is unknown: the save is kept and scanning stays blocked. `needsHelp`: the server answered, and trying again
   * cannot settle it safely, so the worker is pointed to support.
   */
  | { status: 'unknown'; pending: PendingPickOperation; needsHelp: boolean };

const CLAIM_OVER = ['PICK_BATCH_NOT_FOUND', 'PICK_BATCH_NOT_PICKING', 'PICK_OWNERSHIP_REVOKED', 'PICK_GENERATION_STALE'];
type AnsweredError = { response?: { status?: number; data?: { code?: string; error?: string } } };
/** The phone's client says whether the server answered; the rules below read the computer's error shape. */
function asHttpError(error: unknown): AnsweredError {
  const e = error as { answered?: unknown; status?: number; details?: { code?: string; error?: string } } | null;
  if (typeof e?.answered !== 'boolean') return (error ?? {}) as AnsweredError;
  return e.answered ? { response: { status: e.status, data: e.details } } : { isAxiosError: true } as AnsweredError;
}
const codeOf = (error: unknown) => { const data = asHttpError(error).response?.data; return data?.code ?? data?.error ?? ''; };
/** The server allows one result for each reservation, so only these can be repeated safely. */
const repeatable = (p: PendingPickOperation) => Boolean(p.body.reservation_allocation_id);

/**
 * GH-1392 — Pick saves over any signed-in client. A save is stored before it is sent and kept until its outcome is known.
 * Nothing is ever repeated by itself: only the worker's own "Try again" may repeat the stored request, unchanged.
 * `isUncertain` is Pick's one rule for that, isUncertainPickOutcome; passed in, because importing the Pick page here is a cycle.
 */
export function createPickRecoveryOver({ shopId, userId }: { shopId: number; userId: number }, http: PickHttp,
  isUncertain: (error: unknown) => boolean) {
  const uncertain = (error: unknown) => isUncertain(asHttpError(error));
  const send = (p: PendingPickOperation) =>
    http.post(p.kind === 'pick' ? '/wms/pick/scan' : `/wms/batch/${p.batchId}/exception`, p.body);
  const locked = <T>(batchId: string, run: () => Promise<T>) => withPickPendingLock(shopId, userId, batchId, run);

  const unknown = (pending: PendingPickOperation, needsHelp = false): PickSettlement => ({ status: 'unknown', pending, needsHelp });
  const notRecorded = (pending: PendingPickOperation) => unknown(pending, !repeatable(pending));
  const drop = <S extends PickSettlement>(p: PendingPickOperation, settlement: S): S => { clearPendingPick(p); return settlement; };

  /** Asks what happened. 'absent' means that nothing is recorded so far: the save may still be on its way. */
  async function ask(p: PendingPickOperation): Promise<PickSettlement | 'absent'> {
    let data: { pick_claim_generation?: unknown; outcome?: PickReceipt };
    try {
      data = await http.get(`/wms/batch/${p.batchId}/pick-session`,
        { headers: { 'X-Pick-Claim-Generation': p.generation }, params: pickOutcomeSelector(p) }) as typeof data;
    } catch (error) {
      const code = codeOf(error);
      return CLAIM_OVER.includes(code) ? drop(p, { status: 'closed', pending: p, code }) : unknown(p);
    }
    if (data?.pick_claim_generation !== p.generation || !data.outcome) return unknown(p, true);
    if (data.outcome.status === 'unresolved') return 'absent';
    return matchesPickReceipt(p, data.outcome, p.batchId, userId)
      ? drop(p, { status: 'recorded', pending: p, receipt: data.outcome }) : unknown(p, true);
  }

  return {
    read: (batchId: string) => readPendingPick(shopId, userId, batchId),

    submit: (batchId: string, generation: string, draft: PickPendingDraft): Promise<PickSettlement> => locked(batchId, async () => {
      const requestId = crypto.randomUUID();
      const pending: PendingPickOperation = { version: 1, shopId, userId, batchId, generation, requestId, kind: draft.kind, item: draft.item,
        body: { pick_batch_id: batchId, ...draft.body, device_event_id: requestId, pick_claim_generation: generation } };
      savePendingPick(pending);
      try { await send(pending); } catch (error) {
        if (!uncertain(error)) return drop(pending, { status: 'refused', pending, error });
        const found = await ask(pending);
        return found === 'absent' ? notRecorded(pending) : found;
      }
      return drop(pending, { status: 'recorded', pending });
    }),

    /**
     * Settles the stored save, if there is one, without sending it. `left`: the server said the task is no longer on this
     * phone, so a save that has not been recorded is refused if it still arrives, and can be let go.
     */
    settle: (batchId: string, { left = false } = {}): Promise<PickSettlement> => locked(batchId, async () => {
      const pending = readPendingPick(shopId, userId, batchId);
      if (!pending) return { status: 'none' };
      const found = await ask(pending);
      if (found !== 'absent') return found;
      return left ? drop(pending, { status: 'closed', pending, code: 'PHONE_TASK_NOT_ACTIVE' }) : notRecorded(pending);
    }),

    /** "Try again" (D7). Asks what happened first, and repeats only what the server has just said is not recorded. */
    tryAgain: ({ batchId, requestId }: PendingPickOperation): Promise<PickSettlement> => locked(batchId, async () => {
      const pending = readPendingPick(shopId, userId, batchId);
      if (pending?.requestId !== requestId) return { status: 'none' };
      const before = await ask(pending);
      if (before !== 'absent') return before;
      if (!repeatable(pending)) return notRecorded(pending);
      try { await send(pending); } catch (error) {
        // The first request may have been saved in the meantime, so a refusal counts only while nothing is recorded.
        const after = await ask(pending);
        if (after !== 'absent') return after;
        return uncertain(error) ? unknown(pending) : drop(pending, { status: 'refused', pending, error });
      }
      return drop(pending, { status: 'recorded', pending });
    }),
  };
}
export type PickRecovery = ReturnType<typeof createPickRecoveryOver>;
