import type { AxiosRequestConfig, AxiosInstance } from 'axios';
import type { PackRegistrationRecovery, PackSession, PackQueueOrder } from '../../../../../modules/wms/src/ui/packSession';
import { packErrorCode } from '../../../../../modules/wms/src/ui/packSession';
import type { PackFreeScanResult, PackFreeScanApiResponse, PackParcelView, PackPackagingProfile } from '../../../../../modules/wms/src/ui/pages/WmsModuleFT2';
import type { PackGenericConfirmResult, PackInvoicePrintOutcome } from '../../../../../modules/wms/src/ui/pages/PackSessionPage';

/** Per authenticated page scope; tokens are never reconstructed, persisted, or auto-refreshed on a write. */
export const packMutationConfig: AxiosRequestConfig & { _retry: true } = { _retry: true };

/**
 * SF-PACK-INTEGRATION-F04 G2 — an idempotent Pack write (operation/event id in its body) that is
 * replayed ONLY after the definitive pre-handler authentication refusal: 401 TOKEN_EXPIRED from
 * authenticateToken, which runs before any handler, so nothing was processed. The identical body
 * (same object, same ids) is sent once more through the shared interceptor, which performs its
 * existing single-flight refresh and at most one replay. Every other outcome — including no
 * response (unknown outcome) and every other refusal — is returned to the caller unchanged.
 */
export async function postWithAuthReplay<T = unknown>(
  http: Pick<AxiosInstance, 'post'>, url: string, body: unknown,
): Promise<{ data: T }> {
  try {
    return await http.post(url, body, packMutationConfig);
  } catch (err) {
    const response = (err as { response?: { status?: number; data?: { error?: unknown } } })?.response;
    if (response?.status === 401 && response.data?.error === 'TOKEN_EXPIRED') return http.post(url, body);
    throw err;
  }
}
export function createPackSessionApi(http: Pick<AxiosInstance, 'get' | 'post' | 'patch'>) {
  const sessions = new Map<string, PackSession>();
  const remember = (s?: PackSession | null) => {
    if (!s?.id || !Number.isInteger(s.generation)) return;
    const previous = sessions.get(s.lasyncro_order_id);
    if (!previous || previous.generation < s.generation || previous.id === s.id) sessions.set(s.lasyncro_order_id, s);
  };
  const required = (orderId: string) => {
    const session = sessions.get(orderId);
    if (!session) throw Object.assign(new Error('Start or resume this order before packing.'), { code: 'PACK_SESSION_REQUIRED' });
    return session;
  };
  const path = (batch: string, order: string) => `/api/v1/wms/batch/${batch}/pack/orders/${order}`;
  // S3 C02: packaging chosen for Package 1 before its first scan (null = none). Ignored by the server once Package 1 exists.
  const pendingFirstPackaging = new Map<string, string | null>();
  const firstPackaging = (order: string) => (pendingFirstPackaging.has(order) ? { first_packaging_profile_id: pendingFirstPackaging.get(order) } : {});
  const write = async <T,>(order: string, action: (s: PackSession) => Promise<T>): Promise<T> => {
    const session = required(order);
    try { return await action(session); }
    catch (err) {
      if (['PACK_SESSION_SUPERSEDED', 'PACK_SESSION_REQUIRED', 'PACK_SESSION_HELD_BY_OTHER', 'PACK_ORDER_ALREADY_PACKED']
        .includes(packErrorCode(err) ?? '') && sessions.get(order)?.id === session.id) sessions.delete(order);
      throw err; // Never replay a consequential write, including retryable conflicts.
    }
  };
  return {
    recovery: async (batch: string, order: string, session: string, event?: string): Promise<PackRegistrationRecovery> =>
      (await http.get(path(batch, order) + '/registration-recovery', {
        headers: { 'X-Pack-Session-Id': session }, params: { report_event_id: event },
      })).data,
    session: (order: string) => sessions.get(order),
    queue: async (): Promise<PackQueueOrder[]> => (await http.get('/api/v1/wms/pack/queue')).data.orders,
    open: async (batch: string, order: string): Promise<PackFreeScanResult> => {
      const { data } = await http.post(`${path(batch, order)}/open`, {}); remember(data.pack_session); return data;
    },
    takeover: async (batch: string, order: string, expected: string) => {
      const { data } = await http.post(`${path(batch, order)}/takeover`, { expected_session_id: expected });
      remember(data.pack_session); return data.pack_session as PackSession;
    },
    authorize: async (batch: string, order: string, expected: string, operator: number, reason: string) => {
      await http.patch(`${path(batch, order)}/takeover-authorization`, {
        expected_session_id: expected, authorized_operator_id: operator, reason,
      }); // Authorization alone never changes this caller's session.
    },
    acknowledge: async (batch: string, order: string) => write(order, async (s) => {
      const { data } = await http.post(`${path(batch, order)}/custody-ack`, { pack_session_id: s.id });
      remember(data.pack_session); return data.pack_session as PackSession;
    }),
    release: async (batch: string, order: string) => write(order, async (s) => {
      await http.post(`${path(batch, order)}/release`, { pack_session_id: s.id }); sessions.delete(order);
    }),
    // SF-SHIP-S7 RC05: `returnJobId` carries the operator's answer when this order has several
    // packages expected back from the carrier. It names one of that order's own open returns; the
    // server refuses anything else, and it is ignored on every non-return outcome.
    freeScan: async (value: string, order?: string, returnJobId?: string): Promise<PackFreeScanApiResponse> => {
      if (order) return write(order, async (s) => {
        const { data } = await http.post('/api/v1/wms/pack/free-scan', {
          scanned_value: value, expected_lasyncro_order_id: order, pack_session_id: s.id, ...firstPackaging(order),
          ...(returnJobId ? { return_job_id: returnJobId } : {}),
        }); remember(data.pack_session); return data;
      });
      // OD-3 is the only session-free contents entry. The server atomically starts a FREE order.
      if (!value.startsWith('LSU-')) throw Object.assign(new Error('Choose and open an order before scanning its invoice or product.'), { code: 'PACK_SESSION_REQUIRED' });
      const { data } = await http.post('/api/v1/wms/pack/free-scan', {
        scanned_value: value,
        ...(returnJobId ? { return_job_id: returnJobId } : {}),
      });
      remember(data.pack_session); return data;
    },
    // SF-SHIP-S2 — "New package": idempotent per client_event_id, so the auth-only replay is safe.
    nextParcel: async (batch: string, order: string, clientEventId: string): Promise<{ parcels: PackParcelView }> =>
      write(order, async (s) => (await postWithAuthReplay<{ parcels: PackParcelView }>(http, `${path(batch, order)}/parcels/next`,
        { pack_session_id: s.id, client_event_id: clientEventId })).data),
    // SF-SHIP-S2 — optional packaging of the open parcel (null clears). Never defaulted by the client.
    // S3 C02: parcelId '' = Package 1 before its first scan — the choice travels with that scan (no parcel yet).
    setParcelPackaging: async (batch: string, order: string, parcelId: string, profileId: string | null): Promise<{ parcels: PackParcelView }> =>
      parcelId === '' ? (pendingFirstPackaging.set(order, profileId), { parcels: null as unknown as PackParcelView }) : write(order, async (s) => (await http.patch(`${path(batch, order)}/parcels/${parcelId}/packaging`,
        { pack_session_id: s.id, packaging_profile_id: profileId })).data),
    packagingProfiles: async (): Promise<PackPackagingProfile[]> =>
      ((await http.get('/api/v1/wms/packaging-profiles')).data.profiles ?? []).filter((p: PackPackagingProfile) => p.active),
    scan: async (batch: string, params: { lasyncro_order_id: string } & Record<string, unknown>): Promise<PackGenericConfirmResult & { order_complete: boolean }> =>
      write(params.lasyncro_order_id, async (s) => (await http.post('/api/v1/wms/pack/scan', {
        ...params, ...firstPackaging(params.lasyncro_order_id), pick_batch_id: batch, pack_session_id: s.id,
      })).data),
    exception: async (batch: string, order: string, params: Record<string, unknown>) => write(order, async (s) =>
      (await postWithAuthReplay(http, `/api/v1/wms/batch/${batch}/exception`, { ...params, stage: 'pack', pack_session_id: s.id })).data),
    decision: async (params: { lasyncro_order_id: string } & Record<string, unknown>) => write(params.lasyncro_order_id, async (s) =>
      (await http.post('/api/v1/wms/pack/decision-request', { ...params, pack_session_id: s.id })).data.request),
  };
}

/**
 * Invoice printing reuses the order's single server invoice job (GET is idempotent).
 * Marker per order: 'attempted' is written BEFORE an automatic dispatch, 'printed' after the
 * print callback resolves. Any marker suppresses further AUTOMATIC attempts in every tab, so an
 * uncertain or failed attempt is never silently replayed. An explicit operator request ignores the
 * marker. A settled flight is always removed, so a failure never poisons the next explicit retry.
 */
type InvoiceMarker = 'attempted' | 'printed';
const invoiceFlights = new Map<string, Promise<PackInvoicePrintOutcome | void>>();
const memoryMarkers = new Map<string, InvoiceMarker>();
const readMarker = (key: string): InvoiceMarker | null => {
  try { const v = localStorage.getItem(key); if (v === 'attempted' || v === 'printed') return v; } catch { /* memory fallback */ }
  return memoryMarkers.get(key) ?? null;
};
const writeMarker = (key: string, marker: InvoiceMarker) => {
  memoryMarkers.set(key, marker);
  try { localStorage.setItem(key, marker); } catch { /* memory fallback retained */ }
};
export async function printPackInvoiceOnce(
  scope: string, order: string, print: () => Promise<PackInvoicePrintOutcome | void>,
  options: { explicit?: boolean } = {},
): Promise<PackInvoicePrintOutcome | void> {
  const key = `sf:pack-invoice:${scope}:${order}`;
  // Join any request this page already has in flight (including one still waiting for the lock),
  // so repeated triggers never queue a second dispatch behind the first.
  const existing = invoiceFlights.get(key);
  if (existing) return existing;
  const run = async (): Promise<PackInvoicePrintOutcome | void> => {
    if (!options.explicit) {
      const marker = readMarker(key);
      if (marker) return { status: 'skipped', previous: marker };
      writeMarker(key, 'attempted');
    }
    const outcome = await print();
    writeMarker(key, 'printed');
    return outcome;
  };
  // Serialize same-order print triggers across tabs when Web Locks is available.
  const request = (async (): Promise<PackInvoicePrintOutcome | void> => (
    typeof navigator !== 'undefined' && navigator.locks ? await navigator.locks.request(key, run) : await run()))();
  const flight = request.finally(() => { if (invoiceFlights.get(key) === flight) invoiceFlights.delete(key); });
  invoiceFlights.set(key, flight);
  return flight;
}
