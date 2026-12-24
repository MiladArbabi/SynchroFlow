/* eslint-disable react-refresh/only-export-components */
/** GH-1392 — who is using this phone. Separate from the computer's AuthContext: neither can see or end the other. */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { createPhoneApi, PhoneError, type PhoneApi, type PhoneEndReason, type PhonePreview, type PhoneSession } from './phoneApi';
import { takePhoneCode, whenPhoneCodeArrives } from './phoneLinkSecret';

export type PhoneRefusal = 'other_person' | 'code_unavailable' | 'busy';
export type PhoneStage =
  | { at: 'checking' }
  | { at: 'needs_code' }
  | { at: 'confirm'; preview: PhonePreview; needsPassword: boolean }
  | { at: 'refused'; why: PhoneRefusal }
  | { at: 'signed_in'; session: PhoneSession }
  | { at: 'over'; reason: PhoneEndReason };

const ACTIVITY_EVERY_MS = 60_000;
const SHORTEST_CHECK_MS = 30_000;

function refusal(error: unknown): PhoneRefusal | null {
  if (!(error instanceof PhoneError) || !error.answered) return null;
  if (error.status === 429) return 'busy';
  return error.code === 'PHONE_SIGNED_IN_AS_OTHER' ? 'other_person' : 'code_unavailable';
}

interface Phone {
  stage: PhoneStage;
  /** The server cannot be reached. Nothing is queued; the worker carries on when it can. */
  paused: boolean;
  tryAgain: () => Promise<void>;
  start: () => Promise<void>;
  confirmPassword: (password: string) => Promise<void>;
  notMe: () => void;
  stop: () => Promise<void>;
  /** The worker did something, which keeps the session. Sent at most once a minute. Never for checking or waiting. */
  used: () => void;
  request: PhoneApi['request'];
}
const Context = createContext<Phone | null>(null);
export function usePhone(): Phone {
  const value = useContext(Context);
  if (!value) throw new Error('usePhone needs PhoneAuthProvider');
  return value;
}

export function PhoneAuthProvider({ children }: { children: ReactNode }) {
  const queries = useQueryClient();
  const [stage, setStage] = useState<PhoneStage>({ at: 'checking' });
  const [paused, setPaused] = useState(false);
  const code = useRef<string | null>(null);
  /** The step the connection interrupted. */
  const unfinished = useRef<(() => Promise<void>) | null>(null);
  const wasSignedIn = useRef(false);
  const starting = useRef(false);
  const lastUse = useRef(-Infinity);

  const [api] = useState(() => createPhoneApi({
    connection: up => setPaused(!up),
    ended: reason => {
      queries.clear();
      unfinished.current = null;
      // A page opened without a session gets the same answer as one whose session ended; only the second had one here.
      setStage(reason === 'ended' && !wasSignedIn.current ? { at: 'needs_code' } : { at: 'over', reason });
      wasSignedIn.current = false;
    },
  }));

  /** Runs one sign-in step. Without an answer it stays where it is, ready to be repeated. */
  const step = useCallback(async (run: () => Promise<void>, refused: (error: unknown) => void) => {
    unfinished.current = null;
    try { await run(); }
    catch (error) {
      if (error instanceof PhoneError && (!error.answered || error.status === 429)) unfinished.current = () => step(run, refused);
      refused(error);
    }
  }, []);
  const refuse = useCallback((error: unknown) => {
    const why = refusal(error);
    if (why) setStage({ at: 'refused', why });
  }, []);

  const readSession = useCallback(async () => {
    const session = await api.session();
    wasSignedIn.current = true;
    setStage({ at: 'signed_in', session });
  }, [api]);

  const open = useCallback(async () => {
    const found = takePhoneCode();
    code.current = found;
    setStage({ at: 'checking' });
    if (found) {
      await step(async () => {
        const preview = await api.preview(found);
        if (code.current === found) setStage({ at: 'confirm', preview, needsPassword: preview.proof === 'password' });
      }, refuse);
    } else {
      // Reopened: the phone may still be signed in.
      await step(readSession, error => {
        if (error instanceof PhoneError && error.status === 429) setStage({ at: 'refused', why: 'busy' });
      });
    }
  }, [api, readSession, refuse, step]);

  useEffect(() => {
    void open();
    return whenPhoneCodeArrives(() => { void open(); });
  }, [open]);

  const start = useCallback(async () => {
    if (starting.current) return;
    starting.current = true;
    await step(async () => {
      if (!code.current) return;
      await api.start(code.current);
      code.current = null;
      await step(readSession, () => undefined);
    }, refuse);
    starting.current = false;
  }, [api, readSession, refuse, step]);

  const confirmPassword = useCallback(async (password: string) => {
    try {
      await api.verify(code.current ?? '', password);
      setStage(now => now.at === 'confirm' ? { ...now, needsPassword: false } : now);
    } catch (error) {
      if (error instanceof PhoneError && error.code === 'PHONE_CODE_UNAVAILABLE') refuse(error);
      throw error;
    }
  }, [api, refuse]);

  const notMe = useCallback(() => { code.current = null; unfinished.current = null; setPaused(false); setStage({ at: 'needs_code' }); }, []);
  const signedIn = stage.at === 'signed_in';

  /** Looks at the session without counting as use. The API client reports an end or a lost connection. */
  const check = useCallback(async () => {
    await Promise.allSettled([readSession(), queries.invalidateQueries()]);
  }, [queries, readSession]);
  const tryAgain = useCallback(async () => {
    if (unfinished.current) await unfinished.current();
    else if (signedIn) await check();
  }, [check, signedIn]);

  useEffect(() => {
    const online = () => { void tryAgain(); };
    const offline = () => setPaused(true);
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    return () => { window.removeEventListener('online', online); window.removeEventListener('offline', offline); };
  }, [tryAgain]);

  const used = useCallback(() => {
    if (performance.now() - lastUse.current < ACTIVITY_EVERY_MS) return;
    lastUse.current = performance.now();
    api.activity().catch(() => undefined);
  }, [api]);
  useEffect(() => {
    if (!signedIn) return undefined;
    lastUse.current = -Infinity;
    const shown = () => { if (!document.hidden) void check(); };
    window.addEventListener('pointerdown', used);
    window.addEventListener('keydown', used);
    document.addEventListener('visibilitychange', shown);
    return () => {
      window.removeEventListener('pointerdown', used);
      window.removeEventListener('keydown', used);
      document.removeEventListener('visibilitychange', shown);
    };
  }, [check, signedIn, used]);

  // An unused phone finds out when its time is up.
  const session = stage.at === 'signed_in' ? stage.session : null;
  useEffect(() => {
    if (!session) return undefined;
    const left = Math.min(Date.parse(session.idleEndsAt), Date.parse(session.endsAt)) - Date.now();
    const timer = setTimeout(() => { void check(); }, Math.max(left + 1000, SHORTEST_CHECK_MS));
    return () => clearTimeout(timer);
  }, [check, session]);

  const value = useMemo<Phone>(() => ({ stage, paused, tryAgain, start, confirmPassword, notMe, stop: api.stop, used, request: api.request }),
    [stage, paused, tryAgain, start, confirmPassword, notMe, used, api]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
