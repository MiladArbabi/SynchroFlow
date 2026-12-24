/* eslint-disable react-refresh/only-export-components */
/**
 * GH-1392 — how the phone tells a worker what happened: a message, a sound and a vibration. Give feedback only for an
 * answer from the server or a decision the app itself makes, never for a request still under way or lost.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, AlertTitle, Box } from '@mui/material';

export type FeedbackKind = 'success' | 'rejection' | 'attention' | 'completion';
/** `id` names the action: the same action answered again shows its message without sounding or vibrating again. */
export interface Feedback { id: string; kind: FeedbackKind; title: string; detail?: string }

const VIBRATION: Record<FeedbackKind, number[]> = {
  success: [60], rejection: [100, 80, 100], attention: [180], completion: [60, 60, 180],
};
/** Hz, one short soft tone each. */
const TONES: Record<FeedbackKind, number[]> = {
  success: [880], rejection: [196], attention: [523, 523], completion: [659, 880],
};
const TONE_SECONDS = 0.12;
const TONE_VOLUME = 0.08;
const SUCCESS_SHOWN_MS = 1800;
const REMEMBERED_ACTIONS = 200;
const SOUND_PREFERENCE = 'lasyncro.phone.sound';

type AudioWindow = Window & { webkitAudioContext?: typeof AudioContext };
const audioContextOf = () => window.AudioContext ?? (window as AudioWindow).webkitAudioContext;

interface MobileFeedback {
  message: Feedback | null;
  give: (feedback: Feedback) => void;
  clear: () => void;
  /** null when this browser cannot play sound. */
  sound: { on: boolean; set: (on: boolean) => void } | null;
}
const Context = createContext<MobileFeedback | null>(null);

export function useMobileFeedback(): MobileFeedback {
  const value = useContext(Context);
  if (!value) throw new Error('useMobileFeedback needs MobileFeedbackProvider');
  return value;
}

export function MobileFeedbackProvider({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState<Feedback | null>(null);
  const [soundOn, setSoundOn] = useState(() => localStorage.getItem(SOUND_PREFERENCE) !== 'off');
  const audio = useRef<AudioContext | null>(null);
  const given = useRef(new Set<string>());

  /** Browsers allow sound only after a touch, so the first touch prepares it. */
  const readyAudio = useCallback(() => {
    const Audio = audioContextOf();
    if (!Audio) return null;
    try {
      audio.current ??= new Audio();
      if (audio.current.state !== 'running') void audio.current.resume().catch(() => undefined);
      return audio.current;
    } catch { return null; }
  }, []);
  useEffect(() => {
    window.addEventListener('pointerdown', readyAudio);
    return () => {
      window.removeEventListener('pointerdown', readyAudio);
      void audio.current?.close?.().catch(() => undefined);
      audio.current = null;
    };
  }, [readyAudio]);

  const play = useCallback((kind: FeedbackKind) => {
    const context = readyAudio();
    if (!context) return;
    try {
      TONES[kind].forEach((frequency, index) => {
        const from = context.currentTime + index * TONE_SECONDS * 1.4;
        const tone = context.createOscillator();
        const volume = context.createGain();
        tone.frequency.value = frequency;
        volume.gain.setValueAtTime(0, from);
        volume.gain.linearRampToValueAtTime(TONE_VOLUME, from + 0.01);
        volume.gain.linearRampToValueAtTime(0, from + TONE_SECONDS);
        tone.connect(volume);
        volume.connect(context.destination);
        tone.start(from);
        tone.stop(from + TONE_SECONDS);
      });
    } catch { /* the message on screen is enough */ }
  }, [readyAudio]);

  const give = useCallback((feedback: Feedback) => {
    setMessage(feedback);
    const action = `${feedback.kind}:${feedback.id}`;
    if (given.current.has(action)) return;
    given.current.add(action);
    if (given.current.size > REMEMBERED_ACTIONS) given.current.delete(given.current.values().next().value!);
    if (soundOn) play(feedback.kind);
    try { navigator.vibrate?.(VIBRATION[feedback.kind]); } catch { /* not allowed here */ }
  }, [play, soundOn]);
  const clear = useCallback(() => setMessage(null), []);

  useEffect(() => {
    if (message?.kind !== 'success') return undefined;
    const timer = setTimeout(clear, SUCCESS_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [message, clear]);

  const value = useMemo<MobileFeedback>(() => ({ message, give, clear,
    sound: audioContextOf() ? { on: soundOn, set: on => {
      setSoundOn(on);
      localStorage.setItem(SOUND_PREFERENCE, on ? 'on' : 'off');
    } } : null }), [message, give, clear, soundOn]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

const LOOK = {
  success: { severity: 'success', ground: 'var(--confirm-ghost)', edge: 'var(--confirm-border)', icon: 'var(--confirm-ink)' },
  completion: { severity: 'success', ground: 'var(--confirm-ghost)', edge: 'var(--confirm-border)', icon: 'var(--confirm-ink)' },
  rejection: { severity: 'error', ground: 'var(--critical-ghost)', edge: 'var(--critical-border)', icon: 'var(--critical-text)' },
  attention: { severity: 'warning', ground: 'var(--warning-ghost)', edge: 'var(--warning-border)', icon: 'var(--warning-text)' },
} as const;

/** The app's standard Alert in the phone's token colours; the theme's Alert does not follow the dark theme. */
export function FeedbackMessage({ kind, title, detail, icon, action }: Omit<Feedback, 'id'> & { icon?: ReactNode; action?: ReactNode }) {
  const look = LOOK[kind];
  return (
    <Alert
      data-feedback={kind}
      role={kind === 'rejection' ? 'alert' : 'presentation'}
      severity={look.severity}
      icon={icon}
      sx={{ bgcolor: look.ground, color: 'var(--ink)', border: `1px solid ${look.edge}`, borderRadius: '10px', textAlign: 'left',
        '& .MuiAlert-icon': { color: look.icon }, '& .MuiAlert-message': { flex: 1, minWidth: 0 } }}
    >
      <AlertTitle sx={{ typography: 'h4', m: 0 }}>{title}</AlertTitle>
      {detail && <Box sx={{ typography: 'body1', color: 'var(--ink-2)', mt: 0.25 }}>{detail}</Box>}
      {action}
    </Alert>
  );
}

/** Where the latest feedback appears. The region is always present so screen readers announce changes. */
export function FeedbackSlot() {
  const { message } = useMobileFeedback();
  return <Box role="status">{message && <FeedbackMessage {...message} />}</Box>;
}
