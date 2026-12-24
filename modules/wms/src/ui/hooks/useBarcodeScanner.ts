// modules/wms/src/ui/hooks/useBarcodeScanner.ts
/**
 * SCAN-UX-01 — the camera of the phone scanner. Mounting it turns the camera on (the screen mounts it only after a tap);
 * it then reads continuously until unmounted or the page goes to the background.
 *
 * - One read per presentation: a code must be seen to leave the view before it is read again. Not being able to read it
 *   is not leaving, and in doubt it is still there.
 * - Only a code under the mark in the middle of the scanning frame is read, and only if it is alone in the frame.
 * - Two different codes in the frame: nothing is read, until position shows that the other is outside the frame. That
 *   one of them cannot be read, or that time passes, never releases the other.
 * - While a read is being resolved, or the host is suspended, nothing is read. Watching continues, so a code that
 *   stayed in view is still not read twice.
 * - `onScan` resolves only with an authoritative outcome. If it throws, capture stays closed.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { BarcodeType, Box, Known, Sighting } from './barcodeFrame.js';

export type CaptureOutcome = 'accepted' | 'rejected';
export type CameraProblem = 'denied' | 'no_camera' | 'unsupported' | 'unavailable';
/** An accepted read, to be shown: where in the frame, if the decoder could say. */
export interface ScanPulse { id: number; box: Box | null; frame: { width: number; height: number } }

export interface BarcodeScannerOptions {
  onScan: (value: string) => CaptureOutcome | Promise<CaptureOutcome>;
  /** No captures while true: a lost connection, or an operation started elsewhere on the screen. */
  suspended?: boolean;
  /** The barcode types this step expects. Absent: every supported type. */
  types?: BarcodeType[];
  /** The page went to the background and the camera was stopped. Starting again takes a tap. */
  onStop?: () => void;
}

/** The scanning frame, as shares of the preview. It is drawn and searched from these same numbers. */
export const SCAN_FRAME = { wide: 0.9, tall: 0.6 };
export type Guidance = 'aim' | 'closer';
/** Two codes for this long: say how to go on. It changes the words only, never what is read. */
const EXPLAIN_AFTER_MS = 3000;

const LOOK_EVERY_MS = 150;
/** The same single value this many looks in a row, so a half-seen second barcode or a misread is not taken. */
const STEADY_LOOKS = 2;
/** A code has left once the picture has shown, for this long and this many looks in a row, that it is not there. */
const GONE_MS = 1000;
const GONE_LOOKS = 4;
const PULSE_MS = 800;

const problemOf = (name: string): CameraProblem =>
  name === 'NotAllowedError' || name === 'SecurityError' ? 'denied'
    : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'no_camera' : 'unavailable';

export function useBarcodeScanner(options: BarcodeScannerOptions) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const latest = useRef(options);
  latest.current = options;
  const track = useRef<MediaStreamTrack | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [isScanning, setScanning] = useState(false);
  const [problem, setProblem] = useState<CameraProblem | null>(null);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [guidance, setGuidance] = useState<Guidance | null>(null);
  const [pulse, setPulse] = useState<ScanPulse | null>(null);

  const restart = useCallback(() => { setProblem(null); setAttempt(n => n + 1); }, []);
  const toggleTorch = useCallback(async () => {
    try {
      await track.current?.applyConstraints({ advanced: [{ torch: !torchOn } as MediaTrackConstraintSet] });
      setTorchOn(!torchOn);
    } catch { /* the light stays as it is */ }
  }, [torchOn]);

  useEffect(() => {
    if (!pulse) return undefined;
    const timer = setTimeout(() => setPulse(null), PULSE_MS);
    return () => clearTimeout(timer);
  }, [pulse]);

  useEffect(() => {
    let over = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const canvas = document.createElement('canvas');
    /** Codes already read and not yet seen to leave: how each looked and where, and since when it has been gone. */
    const held = new Map<string, { seen: Sighting; since: number | null; looks: number }>();
    /** Codes that were in the scanning frame together, and where they must be now. Empty when nothing is ambiguous. */
    let known: Known[] = [];
    let ambiguousSince = 0;
    let candidate: { value: string; looks: number } | null = null;
    let pending = false;
    let captures = 0;

    const stop = () => {
      over = true;
      if (timer) clearTimeout(timer);
      stream?.getTracks().forEach(t => t.stop());
      stream = null;
      track.current = null;
    };
    /** The page went away: the camera stops, and the host asks for a new tap. */
    const leave = () => {
      if (over) return;
      stop();
      latest.current.onStop?.();
    };
    const hidden = () => { if (document.hidden) leave(); };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', leave);

    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) { setProblem('unsupported'); return; }
      // Held as soon as it opens, so it is stopped even if loading the decoder fails.
      const opening = navigator.mediaDevices
        .getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } })
        .then(opened => {
          if (over) opened.getTracks().forEach(t => t.stop()); else stream = opened;
          return opened;
        });
      const [{ follow, grabFrame, readTarget, sight, stillInFrame, targetIn, underMark }, opened] = await Promise.all([import('./barcodeFrame.js'), opening]);
      if (over) return;
      const video = videoRef.current;
      if (!video) return;
      const [camera] = opened.getVideoTracks();
      track.current = camera;
      camera.addEventListener?.('ended', () => { if (!over) { stop(); setScanning(false); setProblem('unavailable'); } });
      setTorchSupported(!!(camera.getCapabilities?.() as { torch?: boolean } | undefined)?.torch);
      video.srcObject = opened;
      await video.play();
      if (over) return;
      setScanning(true);

      const capture = (value: string, box: Box | null, frame: { width: number; height: number }) => {
        pending = true;
        setWaiting(true);
        void (async () => latest.current.onScan(value))().then(outcome => {
          pending = false;
          if (over) return;
          setWaiting(false);
          if (outcome === 'accepted') setPulse({ id: ++captures, box, frame });
        }, () => undefined);
      };

      const lookOnce = () => {
        const frame = grabFrame(video, canvas);
        if (!frame) return;
        const target = targetIn(frame, SCAN_FRAME);
        const found = readTarget(frame, target, latest.current.types);
        const now = Date.now();
        held.forEach((code, value) => {
          const read = found.find(d => d.value === value);
          const there = read ? sight(frame, read.box) : follow(code.seen, frame, found);
          if (there) { held.set(value, { seen: there, since: null, looks: 0 }); return; }
          code.since ??= now;
          code.looks += 1;
          if (code.looks >= GONE_LOOKS && now - code.since >= GONE_MS) held.delete(value);
        });
        const [only] = found;
        if (!known.length) ambiguousSince = now;
        known = stillInFrame(known, found, target);
        const ambiguous = known.length > 0;
        const aimed = !!only && underMark(only, target);
        setGuidance(ambiguous ? (now - ambiguousSince >= EXPLAIN_AFTER_MS ? 'closer' : 'aim')
          : only && !aimed && !held.has(only.value) ? 'aim' : null);
        if (!only || ambiguous || !aimed || held.has(only.value) || pending || latest.current.suspended) { candidate = null; return; }
        candidate = { value: only.value, looks: candidate?.value === only.value ? candidate.looks + 1 : 1 };
        if (candidate.looks < STEADY_LOOKS) return;
        candidate = null;
        held.set(only.value, { seen: sight(frame, only.box), since: null, looks: 0 });
        capture(only.value, only.box, { width: frame.width, height: frame.height });
      };
      const loop = () => {
        if (over) return;
        try { lookOnce(); } catch { /* one bad frame; the next is read */ }
        timer = setTimeout(loop, LOOK_EVERY_MS);
      };
      loop();
    };

    setScanning(false);
    setWaiting(false);
    start().catch((error: unknown) => {
      if (over) return;
      stop();
      setProblem(problemOf((error as { name?: string })?.name ?? ''));
    });

    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', leave);
      stop();
      setTorchOn(false);
    };
  }, [attempt]);

  return { videoRef, isScanning, problem, restart, torchSupported, torchOn, toggleTorch, waiting, guidance, pulse };
}
