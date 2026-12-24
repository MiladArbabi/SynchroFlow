/**
 * GH-1396 — write-ahead record for a counted Stow. The request is stored before
 * it is sent, so a lost reply or a refresh sends the SAME operation again; the
 * server then returns the recorded result instead of placing units twice.
 * One pending placement per shop, user and task. Not an offline queue.
 */
export interface StowQuantityScope { shopId: number; userId: number }
export interface StowQuantityIntent { quantity_placed: number; product_scan: string; location_code: string }
export interface StowQuantityBody extends StowQuantityIntent { mode: 'quantity'; operation_id: string }
export interface PendingStowQuantity extends StowQuantityScope { version: 1; stowTaskId: string; body: StowQuantityBody }
export interface StowQuantityResult { stow_task_id: string; placed_now?: number }

export interface StowQuantityRecovery<R extends StowQuantityResult> {
  read: (stowTaskId: string) => PendingStowQuantity | null;
  /** Stores a new operation, then sends it. Refuses while one is pending. */
  submit: (stowTaskId: string, intent: StowQuantityIntent) => Promise<R>;
  /** Sends the stored operation again, unchanged. */
  retry: (stowTaskId: string) => Promise<R>;
}

/** The outcome is unknown and the stored operation stays pending. */
export class StowPlacementUnconfirmedError extends Error {
  constructor() { super('STOW_PLACEMENT_UNCONFIRMED'); }
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 255 && v === v.trim();
const sameKeys = (value: object, keys: string) => Object.keys(value).sort().join(',') === keys;

function valid(p: PendingStowQuantity | null, scope: StowQuantityScope, stowTaskId: string): p is PendingStowQuantity {
  const b = p?.body;
  return !!p && !!b && p.version === 1 && p.shopId === scope.shopId && p.userId === scope.userId && p.stowTaskId === stowTaskId
    && sameKeys(b, 'location_code,mode,operation_id,product_scan,quantity_placed') && b.mode === 'quantity'
    && uuid.test(b.operation_id) && Number.isInteger(b.quantity_placed) && b.quantity_placed > 0
    && text(b.product_scan) && text(b.location_code);
}

/**
 * True only when the server answered this very operation with a refusal, so
 * nothing was placed. Sign-in, access and rate-limit answers come from in front
 * of the operation: after a lost reply they say nothing about the first request.
 */
function refused(error: unknown, retrying: boolean): boolean {
  const response = (error as { response?: { status?: number; data?: { code?: unknown } } })?.response;
  if (![400, 403, 404, 409, 422].includes(Number(response?.status))) return false;
  // Only the placement itself answers 409, and it looks for the recorded operation first.
  return !retrying || response?.status === 409 || (response?.status !== 403 && typeof response?.data?.code === 'string');
}

export function createStowQuantityRecovery<R extends StowQuantityResult>(
  scope: StowQuantityScope,
  post: (stowTaskId: string, body: StowQuantityBody) => Promise<R>,
): StowQuantityRecovery<R> {
  const key = (stowTaskId: string) => `sf:stow-quantity-pending:v1:${scope.shopId}:${scope.userId}:${stowTaskId}`;
  const usable = [scope.shopId, scope.userId].every((id) => Number.isSafeInteger(id) && id > 0);

  const read = (stowTaskId: string): PendingStowQuantity | null => {
    if (!usable) return null;
    try {
      const pending = JSON.parse(window.localStorage.getItem(key(stowTaskId)) ?? 'null');
      return valid(pending, scope, stowTaskId) ? pending : null;
    } catch { return null; }
  };

  const send = async (pending: PendingStowQuantity, retrying: boolean): Promise<R> => {
    let result: R;
    try {
      result = await post(pending.stowTaskId, { ...pending.body });
    } catch (error) {
      if (!refused(error, retrying)) throw new StowPlacementUnconfirmedError();
      window.localStorage.removeItem(key(pending.stowTaskId));
      throw error;
    }
    if (result?.stow_task_id !== pending.stowTaskId || result.placed_now !== pending.body.quantity_placed) {
      throw new StowPlacementUnconfirmedError();
    }
    window.localStorage.removeItem(key(pending.stowTaskId));
    return result;
  };

  return {
    read,
    async submit(stowTaskId, intent) {
      if (read(stowTaskId)) throw new StowPlacementUnconfirmedError();
      const pending: PendingStowQuantity = {
        version: 1, ...scope, stowTaskId,
        body: { mode: 'quantity', operation_id: globalThis.crypto.randomUUID(), ...intent },
      };
      // Never send what could not be stored: a lost reply would be unrecoverable.
      if (!usable || !valid(pending, scope, stowTaskId)) throw new Error('STOW_PLACEMENT_NOT_STORED');
      const encoded = JSON.stringify(pending);
      try { window.localStorage.setItem(key(stowTaskId), encoded); } catch { throw new Error('STOW_PLACEMENT_NOT_STORED'); }
      if (window.localStorage.getItem(key(stowTaskId)) !== encoded) throw new Error('STOW_PLACEMENT_NOT_STORED');
      return send(pending, false);
    },
    async retry(stowTaskId) {
      const pending = read(stowTaskId);
      if (!pending) throw new Error('STOW_PLACEMENT_NOT_STORED');
      return send(pending, true);
    },
  };
}
