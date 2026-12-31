import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Alert, Box, Button, Stack, Typography } from '@mui/material';
import { ExecutionSessionShell } from './ExecutionSessionShell.js';
import { ReceiveCta, ReceiveExitSheet } from './receive/ReceiveSessionShell.js';
import { ScannerField } from './ScannerField.js';

import {
  physicalPresenceStorageKey, readPendingPhysicalPresence, type PhysicalPresenceOperation,
} from '../problemBinPresencePending.js';

export interface PhysicalPresenceAdapter {
  scope: string;
  session: string;
  verifyBin(scan: string): Promise<{ location_code: string; barcode?: string | null }>;
  inspectUnit(unit: string): Promise<{
    previous: string | null;
    active: { registration: string; location: string } | null;
  }>;
  submit(operation: PhysicalPresenceOperation): Promise<{ operation_id: string; action: PhysicalPresenceOperation['action']; location: string }>;
}

function readInitialState(key: string) {
  try {
    return { pending: readPendingPhysicalPresence(key), storageUnavailable: false };
  } catch {
    return { pending: null, storageUnavailable: true };
  }
}

export default function ProblemBinPresenceFlow({ adapter, onExit, disabled }: {
  adapter: PhysicalPresenceAdapter;
  onExit(): void;
  disabled: boolean;
}) {
  const key = physicalPresenceStorageKey(adapter.scope);
  const [{ pending, storageUnavailable }, setRecovery] = useState(() => readInitialState(key));
  const [mode, setMode] = useState<'register' | 'collect'>('register');
  const [bin, setBin] = useState<{ scan: string; code: string } | null>(null);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const [exitOpen, setExitOpen] = useState(false);

  useEffect(() => {
    if (!disabled && !busy && !pending) input.current?.focus();
  }, [disabled, busy, pending, mode, bin]);

  async function send(operation: PhysicalPresenceOperation) {
    if (!navigator.locks?.request) throw new Error('Scan recovery is unavailable in this browser.');
    await navigator.locks.request(key, { ifAvailable: true }, async lock => {
      if (!lock) throw new Error('A Problem Bin scan is in progress in another tab.');
      await sendLocked(operation);
    });
  }

  async function sendLocked(operation: PhysicalPresenceOperation) {
    const existing = readPendingPhysicalPresence(key);
    if (existing && existing.operation_id !== operation.operation_id) {
      setRecovery({ pending: existing, storageUnavailable: false });
      throw new Error('Recover the pending scan first.');
    }
    localStorage.setItem(key, JSON.stringify(operation));
    setRecovery({ pending: operation, storageUnavailable: false });
    try {
      const result = await adapter.submit(operation);
      if (result?.operation_id !== operation.operation_id || result.action !== operation.action ||
          typeof result.location !== 'string' || !result.location) {
        throw new Error('Invalid scan receipt.');
      }
      setMessage({ error: false, text: result.action === 'register'
        ? `${operation.unit} registered in ${result.location}.`
        : `${operation.unit} collected from ${result.location}.` });
      setValue('');
    } catch (error) {
      const response = (error as { response?: { status?: number; data?: { code?: string } } }).response;
      const code = response?.data?.code;
      if (!code || ![400, 404, 409].includes(response?.status ?? 0) || code === 'PROBLEM_BIN_OPERATION_REFUSED') {
        throw new Error('The scan could not be confirmed. Retry the pending scan.');
      }
      setMessage({ error: true, text: 'The scan was refused. Scan the item again to check its current registration.' });
    }
    if (readPendingPhysicalPresence(key)?.operation_id === operation.operation_id) localStorage.removeItem(key);
    setRecovery(readInitialState(key));
  }

  async function run(event: FormEvent) {
    event.preventDefault();
    if (disabled || submitting.current || storageUnavailable || (!pending && !value.trim())) return;
    submitting.current = true;
    setBusy(true);
    setMessage(null);
    const scan = value.trim();
    try {
      if (pending) {
        await send(pending);
      } else if (mode === 'register' && !bin) {
        const verified = await adapter.verifyBin(scan);
        // The record keeps the scanned code or override; a full address is recorded by its code.
        const direct = verified.barcode === undefined || scan === verified.location_code || scan === verified.barcode;
        setBin({ scan: direct ? scan : verified.location_code, code: verified.location_code });
        setValue('');
      } else {
        const proof = await adapter.inspectUnit(scan);
        if (mode === 'collect') {
          if (!proof.active) throw new Error('This item has no active Problem Bin registration.');
          await send({ action: 'collect', operation_id: crypto.randomUUID(), unit: scan, registration: proof.active.registration });
        } else if (proof.active) {
          setValue('');
          setMessage({ error: false, text: `${scan} is already registered in ${proof.active.location}.` });
        } else if (bin) {
          await send({ action: 'register', operation_id: crypto.randomUUID(), unit: scan, bin: bin.scan, previous: proof.previous });
        }
      }
    } catch (error) {
      const text = error instanceof Error && !('response' in error) ? error.message : 'The scan could not be verified.';
      setMessage({ error: true, text });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  const label = mode === 'register' && !bin ? 'Scan Problem Bin' : 'Scan item LSU';
  return (
    <ExecutionSessionShell workflowLabel="PROBLEM BIN" workflowAsHeading testId="problem-bin-presence-session"
      backAriaLabel="Exit Problem Bin" sourceLabel={mode === 'register' ? 'Register items' : 'Collect items'}
      positionLabel={bin ? `Problem Bin ${bin.code}` : 'Scan a Problem Bin label'}
      progressLabel={pending ? 'Confirmation pending' : bin ? 'Bin confirmed' : 'Ready to scan'}
      bars={bin ? ['done', 'current'] : ['current', 'idle']} onExit={() => { if (!busy) setExitOpen(true); }} exitDisabled={busy}
      map={null} desktopMapLayout={false}
      overlay={<ReceiveExitSheet open={exitOpen} eyebrow="Leave Problem Bin"
        title={pending ? 'Confirmation is' : 'Progress is'} accent={pending ? 'pending.' : 'saved.'}
        body={pending
          ? 'This scan is still being confirmed. Its record stays on this device: reopen Problem Bin to retry it before scanning this item again.'
          : 'Items already registered or collected stay recorded. Nothing else changes when you leave.'}
        onDismiss={() => setExitOpen(false)}>
        <ReceiveCta onClick={() => setExitOpen(false)}>Keep scanning</ReceiveCta>
        <ReceiveCta tier="secondary" disabled={busy} onClick={() => { setExitOpen(false); onExit(); }}>Leave Problem Bin</ReceiveCta>
      </ReceiveExitSheet>}>
    <Box component="form" onSubmit={run} sx={{ width: '100%', maxWidth: 600, mx: 'auto' }}>
      <Stack spacing={2}>
        <Stack direction="row" spacing={1}>
          <Button type="button" disabled={disabled || busy || !!pending} onClick={() => { setMode('register'); setBin(null); setValue(''); setMessage(null); }}>Register items</Button>
          <Button type="button" disabled={disabled || busy || !!pending} onClick={() => { setMode('collect'); setBin(null); setValue(''); setMessage(null); }}>Collect items</Button>
        </Stack>
        {bin && <Typography>Scanning items into {bin.code}</Typography>}
        {mode === 'collect' && !pending && <Typography>Scan each item as you collect it.</Typography>}
        {storageUnavailable && <Alert severity="error">Scan recovery storage is unavailable. Reopen Problem Bin to try again.</Alert>}
        {message && <Alert severity={message.error ? 'error' : 'success'}>{message.text}</Alert>}
        {pending ? <Alert severity="warning">Pending {pending.action === 'register' ? 'registration' : 'collection'} for {pending.unit}.</Alert> :
          <ScannerField inputRef={input} ariaLabel={label} placeholder={label} disabled={disabled || busy || storageUnavailable}
            loading={busy} error={Boolean(message?.error)} value={value} onChange={setValue}
            onSubmit={() => input.current?.form?.requestSubmit()} />}
        <Button type="submit" variant="contained" disabled={disabled || busy || storageUnavailable || (!pending && !value.trim())}>
          {pending ? 'Retry pending scan' : 'Continue'}
        </Button>
      </Stack>
    </Box>
    </ExecutionSessionShell>
  );
}
