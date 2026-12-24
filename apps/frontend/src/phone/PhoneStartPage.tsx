/** GH-1392 — from a scanned code to a signed-in phone: who is this for, a password if needed, then Start. */
import { useState, type FormEvent } from 'react';
import { Box, TextField, Typography } from '@mui/material';
import { Lock, QrCode, Timer } from 'lucide-react';
import { ReceiveCta } from '@lasyncro/wms';
import { MobileAppLayout } from './MobileAppLayout';
import { FeedbackSlot, useMobileFeedback } from './mobileFeedback';
import { usePhone, type PhoneRefusal } from './PhoneAuthProvider';
import { PhoneError, type PhonePreview } from './phoneApi';
import { PhoneMessage } from './PhoneMessage';
import { whatIsSaved } from './savedWork';

export function PhoneNeedsCode() {
  return (
    <PhoneMessage icon={QrCode} title="Scan a code to start">
      <span>On the computer, choose Use phone and scan the code.</span>
      <span>A phone signs out after 30 minutes without use. {whatIsSaved()}</span>
    </PhoneMessage>
  );
}

export function PhoneRefused({ why }: { why: PhoneRefusal }) {
  const { tryAgain } = usePhone();
  if (why === 'busy') return (
    <PhoneMessage icon={Timer} title="Too many phones are connecting"
      action={<ReceiveCta onClick={() => { void tryAgain(); }}>Try again</ReceiveCta>}>Wait a minute, then try again.</PhoneMessage>
  );
  if (why === 'other_person') return (
    <PhoneMessage icon={Lock} title="This code is for someone else">
      Someone else is signed in to LaSyncro on this phone. On the computer, make a code for them instead.
    </PhoneMessage>
  );
  return (
    <PhoneMessage icon={QrCode} title="This code no longer works">
      A code works once, for 2 minutes. On the computer, choose Use phone and scan the new code.
    </PhoneMessage>
  );
}

const WORK: Record<string, string> = { pick: 'One pick', count: 'One count' };

function Password({ name }: { name: string | null }) {
  const { confirmPassword } = usePhone();
  const { give, clear } = useMobileFeedback();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  const confirm = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !password) return;
    setBusy(true);
    clear();
    try {
      await confirmPassword(password);
    } catch (error) {
      if (!(error instanceof PhoneError) || !error.answered) return;
      const id = `password-${performance.now()}`;
      const left = Number(error.details.attemptsLeft);
      if (error.code === 'PHONE_PASSWORD_INCORRECT') give({ id, kind: 'rejection', title: 'That password isn’t right',
        detail: Number.isInteger(left) ? `${left} ${left === 1 ? 'try' : 'tries'} left.` : undefined });
      else if (error.status === 429) give({ id, kind: 'rejection', title: 'Too many tries', detail: 'Wait 15 minutes, then scan a new code.' });
      else give({ id, kind: 'rejection', title: 'That didn’t work', detail: 'Try again.' });
    } finally { setPassword(''); setBusy(false); }
  };
  return (
    <Box component="form" id="phone-password" onSubmit={event => { void confirm(event); }} sx={{ display: 'grid', gap: 2 }}>
      <Typography variant="body1" sx={{ color: 'var(--ink-2)', lineHeight: 1.5 }}>
        Someone else made this code for you. Confirm with the password you use for LaSyncro.
      </Typography>
      {/* 1rem keeps iPhones from zooming in on the field. */}
      <TextField id="phone-password-field" label="Password" type="password" autoComplete="current-password" autoFocus fullWidth
        value={password} onChange={event => setPassword(event.target.value)} sx={{ mt: 1, '& input': { fontSize: '1rem' } }} />
      <FeedbackSlot />
      <Box component="input" type="submit" hidden aria-label={`Confirm ${name ?? ''}`.trim()} />
    </Box>
  );
}

const Fact = ({ label, children }: { label: string; children: string }) => (
  <Box sx={{ py: 1.5, display: 'flex', justifyContent: 'space-between', gap: 2, borderBottom: '1px solid var(--rule)' }}>
    <Typography component="dt" variant="body1" sx={{ color: 'var(--ink-3)' }}>{label}</Typography>
    <Typography component="dd" variant="h4" sx={{ m: 0, minWidth: 0, textAlign: 'right', overflowWrap: 'anywhere', color: 'var(--ink)' }}>{children}</Typography>
  </Box>
);

export function PhoneStartPage({ preview, needsPassword }: { preview: PhonePreview; needsPassword: boolean }) {
  const { start, notMe } = usePhone();
  const [busy, setBusy] = useState(false);
  const { firstName } = preview.worker;
  const startNow = async () => { setBusy(true); try { await start(); } finally { setBusy(false); } };
  const title = needsPassword ? (firstName ? `Is this you, ${firstName}?` : 'Is this you?') : (firstName ? `Start as ${firstName}?` : 'Start on this phone?');
  return (
    <MobileAppLayout title={title} action={<>
      {needsPassword ? <ReceiveCta type="submit" form="phone-password">Confirm</ReceiveCta>
        : <ReceiveCta disabled={busy} onClick={() => { void startNow(); }}>Start</ReceiveCta>}
      <ReceiveCta tier="secondary" disabled={busy} onClick={notMe}>Not me</ReceiveCta>
    </>}>
      {needsPassword ? <Password name={firstName} /> : (
        <Box sx={{ display: 'grid', gap: 2 }}>
          <Box component="dl" sx={{ m: 0 }}>
            {/* An older server does not name the shop. */}
            {preview.shop?.name && <Fact label="Warehouse">{preview.shop.name}</Fact>}
            <Fact label="Work">{preview.scope.type === 'all' ? 'All your tasks' : WORK[preview.scope.taskType] ?? 'One task'}</Fact>
          </Box>
          <Typography variant="body1" sx={{ color: 'var(--ink-2)', lineHeight: 1.5 }}>
            The computer keeps each task until you start it on this phone.
          </Typography>
        </Box>
      )}
    </MobileAppLayout>
  );
}
