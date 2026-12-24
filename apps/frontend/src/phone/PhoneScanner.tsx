/**
 * SCAN-UX-01 — the one scanner of every phone screen. It owns the layout, turning the camera on, automatic capture,
 * typing a code, the message, sound and vibration, and waiting out a lost connection. A screen gives it only what
 * differs: what to scan, which barcode types to expect, and what a code means (`resolve`).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Box, Typography } from '@mui/material';
import { BarcodeScanSurface, ReceiveCta, ScannerField, type BarcodeType, type CaptureOutcome } from '@lasyncro/wms';
import { useMobileFeedback, type Feedback } from './mobileFeedback';
import { usePhone } from './PhoneAuthProvider';
import { PhoneError } from './phoneApi';

/** What the server made of a code: whether it was taken, and what to tell the worker. */
export interface PhoneScanResult { accepted: boolean; feedback: Omit<Feedback, 'id'> | null }

export function PhoneScanner({ instruction, types, suspended = false, resolve }: {
  instruction: string;
  /** The screen is waiting for a choice about the last code. Nothing is read or taken until it is made. */
  suspended?: boolean;
  types?: BarcodeType[];
  /**
   * The workflow's rule for one code. After a lost answer it is called again with the same code, so it must be safe to
   * repeat: a write has to find out what happened before it sends anything again.
   */
  resolve: (value: string, source: 'camera' | 'manual') => Promise<PhoneScanResult>;
}) {
  const { paused, used } = usePhone();
  const { give, clear } = useMobileFeedback();
  const [cameraOn, setCameraOn] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  /** The look-up that got no answer, run again when the server answers. */
  const [unanswered, setUnanswered] = useState<{ again: () => void } | null>(null);
  const reading = useRef(false);
  const reads = useRef(0);
  const rule = useRef(resolve);
  rule.current = resolve;
  useEffect(() => clear, [clear]);

  const submit = useCallback((value: string, source: 'camera' | 'manual'): Promise<CaptureOutcome> => {
    reading.current = true;
    setBusy(true);
    clear();
    const id = `scan:${++reads.current}`;
    return new Promise(done => {
      const finish = ({ accepted, feedback }: PhoneScanResult) => {
        reading.current = false;
        setBusy(false);
        // Scanning touches nothing, so an accepted scan says the phone is in use. Typing already does.
        if (accepted && source === 'camera') used();
        if (feedback) give({ ...feedback, id });
        done(accepted ? 'accepted' : 'rejected');
      };
      const attempt = () => {
        rule.current(value, source).then(finish, error => {
          if (error instanceof PhoneError && !error.answered) { setUnanswered({ again: attempt }); return; }
          finish({ accepted: false, feedback: { kind: 'attention', title: 'We couldn’t check that code', detail: 'Scan it again, or type it.' } });
        });
      };
      attempt();
    });
  }, [clear, give, used]);

  useEffect(() => {
    if (paused || !unanswered) return;
    setUnanswered(null);
    unanswered.again();
  }, [paused, unanswered]);

  const type = (value: string) => {
    if (reading.current || paused || suspended) return;
    setTyped('');
    void submit(value, 'manual');
  };

  return (
    <Box sx={{ flex: '0 0 auto', display: 'grid', gap: 1.25 }}>
      <Typography variant="h4" component="p" sx={{ color: 'var(--ink)' }}>{instruction}</Typography>
      {cameraOn ? <>
        <BarcodeScanSurface types={types} suspended={paused || busy || suspended} onStop={() => setCameraOn(false)}
          onScan={value => reading.current ? Promise.resolve('rejected' as const) : submit(value, 'camera')} />
        <ReceiveCta tier="secondary" onClick={() => setCameraOn(false)}>Stop camera</ReceiveCta>
      </> : (
        <Box sx={{ width: '100%', aspectRatio: '4 / 3', display: 'grid', placeItems: 'center', p: 3, bgcolor: 'var(--bg-2)',
          border: '1px solid var(--rule)', borderRadius: '12px' }}>
          <ReceiveCta onClick={() => setCameraOn(true)}>Start camera</ReceiveCta>
        </Box>
      )}
      <ScannerField autoFocus={false} ariaLabel="Type a code" placeholder="Type a code" value={typed} onChange={setTyped}
        onSubmit={type} disabled={busy || paused} loading={busy && !paused} />
    </Box>
  );
}
