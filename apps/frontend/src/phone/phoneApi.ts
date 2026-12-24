/**
 * GH-1392 — the phone's own API client, separate from the computer's (api/axiosConfig). The access token and request
 * keys live in memory only; the refresh token is an httpOnly cookie that only the phone API receives.
 */
import axios, { type AxiosRequestConfig } from 'axios';

export const phoneHttp = axios.create({ baseURL: '/api/v1', withCredentials: true, timeout: 15_000 });

export type PhoneScope = { type: 'all' } | { type: 'task'; taskType: string; taskId: string };
export interface PhoneSession { id: string; shopId: number; worker: { id: number; firstName: string | null }; scope: PhoneScope; endsAt: string; idleEndsAt: string }
export interface PhonePreview { worker: { firstName: string | null }; shop: { name: string | null }; scope: PhoneScope; proof: 'none' | 'signed_in' | 'password' }
export type PhoneEndReason = 'ended' | 'stopped' | 'access_removed' | 'task_completed' | 'task_cancelled';
export type PhoneRequest = <T = unknown>(config: AxiosRequestConfig) => Promise<T>;

/** `answered` is false when the server may or may not have acted: no reply, or a gateway or temporary failure. */
export class PhoneError extends Error {
  readonly answered: boolean;
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown>;
  constructor(status = 0, details: Record<string, unknown> = {}) {
    super(String(details.code ?? details.error ?? 'NO_ANSWER'));
    this.answered = status !== 0 && ![502, 503, 504].includes(status);
    this.status = status;
    this.code = this.message;
    this.details = details;
  }
}

/** Within the server's 60-second recovery window. After these, the worker decides when to try again. */
const RETRY_DELAYS_MS = [400, 1200];
const CREDENTIAL_LOCK = 'lasyncro-phone-credentials';

/** 32 random bytes as base64url, the form the server accepts. */
function newRequestKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function call<T>(config: AxiosRequestConfig): Promise<T> {
  try {
    return (await phoneHttp.request<T>(config)).data;
  } catch (error) {
    const response = axios.isAxiosError(error) ? error.response : undefined;
    const data: unknown = response?.data;
    throw new PhoneError(response?.status, data && typeof data === 'object' ? data as Record<string, unknown> : {});
  }
}

/** Repeats a request that is safe to repeat until some answer arrives. */
async function untilAnswered<T>(send: () => Promise<T>): Promise<T> {
  for (const delay of RETRY_DELAYS_MS) {
    try { return await send(); }
    catch (error) { if (!(error instanceof PhoneError) || error.answered) throw error; }
    await new Promise(resolve => setTimeout(resolve, delay));
  }
  return send();
}

/** Tabs share one refresh cookie, and two refreshes at once would end the session. */
const oneAtATime = <T>(run: () => Promise<T>): Promise<T> =>
  navigator.locks ? navigator.locks.request(CREDENTIAL_LOCK, run) as Promise<T> : run();

const post = (url: string, data: unknown = {}): AxiosRequestConfig => ({ method: 'post', url, data });

export function createPhoneApi(on: { ended: (reason: PhoneEndReason) => void; connection: (up: boolean) => void }) {
  let accessToken: string | null = null;
  let refreshing: Promise<void> | null = null;
  let over = false;
  // Kept until an answer arrives: repeating a request with its own key is safe, a new key would end the session.
  let refreshKey: string | null = null;
  let start: { code: string; key: string } | null = null;

  const end = (reason: PhoneEndReason) => {
    if (over) return;
    over = true;
    accessToken = refreshKey = null;
    on.ended(reason);
  };

  /** Tells the app whether the server can be reached, from the last answer or its absence. */
  async function watched<T>(run: () => Promise<T>): Promise<T> {
    try {
      const result = await run();
      on.connection(true);
      return result;
    } catch (error) {
      if (error instanceof PhoneError) on.connection(error.answered);
      throw error;
    }
  }

  const refresh = (): Promise<void> => refreshing ??= oneAtATime(async () => {
    refreshKey ??= newRequestKey();
    const requestKey = refreshKey;
    try {
      accessToken = (await untilAnswered(() => call<{ accessToken: string }>(post('/phone/sessions/refresh', { requestKey })))).accessToken;
      refreshKey = null;
    } catch (error) {
      if (error instanceof PhoneError && error.status === 401) {
        const { reason } = error.details;
        end(reason === 'task_completed' || reason === 'task_cancelled' ? reason : 'ended');
      }
      throw error;
    }
  }).finally(() => { refreshing = null; });

  async function authorized<T>(config: AxiosRequestConfig): Promise<T> {
    if (over) throw new PhoneError(401, { error: 'PHONE_SESSION_ENDED' });
    if (!accessToken) await refresh();
    const send = () => call<T>({ ...config, headers: { ...config.headers, Authorization: `Bearer ${accessToken}` } });
    const attempt = config.method === 'get' ? () => untilAnswered(send) : send;
    const used = accessToken;
    try {
      return await attempt();
    } catch (error) {
      if (!(error instanceof PhoneError)) throw error;
      if (error.status === 403 && /^(User shop not found|Shop context mismatch)/.test(error.message)) end('access_removed');
      if (error.status !== 401) throw error;
      // The request was refused before it did anything. Refreshing either renews the session or says why it ended.
      if (accessToken === used) await refresh();
      return attempt();
    }
  }

  const request: PhoneRequest = config => watched(() => authorized(config));
  return {
    request,
    preview: (code: string) => watched(() => untilAnswered(() => call<PhonePreview>(post('/phone/codes/preview', { code })))),
    verify: (code: string, password: string) => watched(() => call(post('/phone/codes/verify', { code, password }))),
    start: (code: string) => watched(() => oneAtATime(async () => {
      if (start?.code !== code) start = { code, key: newRequestKey() };
      const { key } = start;
      accessToken = (await untilAnswered(() =>
        call<{ accessToken: string }>(post('/phone/sessions/start', { code, requestKey: key })))).accessToken;
      start = refreshKey = null;
      over = false;
    })),
    session: () => request<PhoneSession>({ method: 'get', url: '/phone/session' }),
    activity: () => request(post('/phone/session/activity')),
    stop: async () => {
      await request(post('/phone/session/end'));
      end('stopped');
    },
  };
}
export type PhoneApi = ReturnType<typeof createPhoneApi>;
