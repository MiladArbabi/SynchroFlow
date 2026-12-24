/**
 * GH-1392 — the one dialog that hands work to a phone: for all of someone's work ("Use phone") or for one task
 * ("Continue on phone"). It shows a single-use code. The computer keeps its work until the phone takes a task over.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Box, CircularProgress, FormControlLabel, Radio, RadioGroup, Typography } from '@mui/material';
import { DecisionConfirmationModal } from '@lasyncro/shared/ui';
import { axiosInstance } from 'api/axiosConfig';

export const PHONE_API = '/api/v1/phone';
const CHECK_SECONDS = 2;

interface Worker { id: number; name: string | null; role: string; me: boolean }
interface Code { id: string; qr: string; secondsLeft: number; worker: { firstName: string | null }; shop: { name: string | null } }
type Stage = { at: 'loading' } | { at: 'choose'; workers: Worker[] } | { at: 'code'; code: Code; endsAt: number; confirmed: boolean }
  | { at: 'expired' } | { at: 'failed'; busy: boolean };

const errorStatus = (error: unknown) => (error as { response?: { status?: number } })?.response?.status;
const cancelCode = (id: string) => axiosInstance.post<{ cancelled: boolean }>(`${PHONE_API}/codes/${id}/cancel`).then(r => r.data.cancelled);
const nameOf = (worker: Worker) => worker.name ?? 'You';
const roleOf = (worker: Worker) => worker.role.charAt(0).toUpperCase() + worker.role.slice(1);

function Message({ title, children }: { title: string; children: string }) {
  return (
    <Box role="status">
      <Typography sx={{ fontSize: 13, fontWeight: 500, color: 'var(--ink)' }}>{title}</Typography>
      <Typography sx={{ mt: 0.5, fontSize: 13, color: 'var(--ink-3)' }}>{children}</Typography>
    </Box>
  );
}

export function UsePhoneDialog({ task, onClose }: { task?: { type: string; id: string }; onClose: () => void }) {
  const [stage, setStage] = useState<Stage>({ at: 'loading' });
  const [workerId, setWorkerId] = useState<number | undefined>();
  const [now, setNow] = useState(() => Date.now());
  /** The code this dialog still has to stop when it closes. */
  const openCode = useRef<string | null>(null);
  /** Changes when the dialog closes, so an answer that was still on its way is not used. */
  const visit = useRef(0);
  const taskType = task?.type; const taskId = task?.id;

  const makeCode = useCallback(async (forWorker?: number) => {
    const mine = visit.current;
    setStage({ at: 'loading' });
    try {
      const { data: code } = await axiosInstance.post<Code>(`${PHONE_API}/codes`, {
        scope: taskType ? { type: 'task', taskType, taskId } : { type: 'all' }, ...(forWorker === undefined ? {} : { workerId: forWorker }) });
      if (mine !== visit.current) { cancelCode(code.id).catch(() => undefined); return; }
      openCode.current = code.id;
      setNow(Date.now());
      setStage({ at: 'code', code, endsAt: Date.now() + code.secondsLeft * 1000, confirmed: false });
    } catch (error) {
      if (mine === visit.current) setStage({ at: 'failed', busy: errorStatus(error) === 429 });
    }
  }, [taskType, taskId]);

  /** A task is for the person doing it. Otherwise the server says whose phone this may be; with one answer there is no choice. */
  const begin = useCallback(async () => {
    const mine = visit.current;
    if (taskType) return makeCode();
    setStage({ at: 'loading' });
    try {
      const { data: { workers } } = await axiosInstance.get<{ workers: Worker[] }>(`${PHONE_API}/workers`);
      if (mine !== visit.current) return;
      setWorkerId(workers[0].id);
      if (workers.length === 1) return await makeCode(workers[0].id);
      setStage({ at: 'choose', workers });
    } catch (error) {
      if (mine === visit.current) setStage({ at: 'failed', busy: errorStatus(error) === 429 });
    }
  }, [makeCode, taskType]);

  useEffect(() => {
    void begin();
    return () => {
      visit.current += 1;
      if (openCode.current) cancelCode(openCode.current).catch(() => undefined);
      openCode.current = null;
    };
  }, [begin]);

  const shown = stage.at === 'code' ? stage : null;
  const codeId = shown?.code.id; const endsAt = shown?.endsAt ?? 0;
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!codeId) return;
    const mine = visit.current;
    let live = true; let asking = false; let seconds = 0; let confirmed = false;
    const started = () => { live = false; openCode.current = null; close.current(); };
    const expire = () => {
      live = false;
      openCode.current = null;
      setStage({ at: 'expired' });
      // "Expired" must be true here too. If the phone started in the last moment, it did work after all.
      cancelCode(codeId).then(cancelled => { if (!cancelled && mine === visit.current) close.current(); }).catch(() => undefined);
    };
    const check = async () => {
      if (asking) return;
      asking = true;
      try {
        const { data } = await axiosInstance.get<{ state: string }>(`${PHONE_API}/codes/${codeId}`);
        if (!live) return;
        if (data.state === 'started') started();
        else if (data.state === 'over') expire();
        else if (data.state === 'confirmed' && !confirmed) {
          confirmed = true;
          setStage(s => (s.at === 'code' ? { ...s, confirmed } : s));
        }
      } catch { /* The clock below still ends it. */ } finally { asking = false; }
    };
    const timer = setInterval(() => {
      if (!live) return;
      seconds += 1;
      setNow(Date.now());
      // After the password is accepted the worker has as long again to tap Start.
      if (Date.now() >= endsAt + (confirmed ? 120_000 : 0)) expire();
      else if (seconds % CHECK_SECONDS === 0) void check();
    }, 1000);
    return () => { live = false; clearInterval(timer); };
  }, [codeId, endsAt]);

  const chosen = stage.at === 'choose' ? stage.workers.find(w => w.id === workerId) : undefined;
  const left = Math.max(0, Math.ceil((endsAt - now) / 1000));
  const action = { choose: 'Show code', expired: 'New code', failed: 'Try again', loading: undefined, code: undefined }[stage.at];
  const act = () => { if (stage.at === 'choose' || stage.at === 'expired') void makeCode(workerId); else void begin(); };

  return (
    <DecisionConfirmationModal open onClose={onClose} onConfirm={act} confirmLabel={action}
      title={stage.at === 'choose' ? 'Who will use the phone?' : task ? 'Continue on phone' : 'Use phone'}>
      {stage.at === 'loading' && (
        <Box role="status" aria-label="Loading" sx={{ display: 'flex', justifyContent: 'center', py: 4 }}><CircularProgress size={24} /></Box>
      )}
      {stage.at === 'choose' && (
        <>
          <RadioGroup aria-label="Who will use the phone?" value={workerId ?? ''} onChange={(_, value) => setWorkerId(Number(value))} sx={{ gap: 1 }}>
            {stage.workers.map(worker => (
              <FormControlLabel key={worker.id} value={worker.id} control={<Radio size="small" />} sx={{
                m: 0, px: 1, py: 0.5, borderRadius: '8px', border: '1px solid',
                borderColor: worker.id === workerId ? 'var(--ink)' : 'var(--rule-2)' }}
                label={<>
                  <Typography component="span" sx={{ display: 'block', fontSize: 13, fontWeight: 500, color: 'var(--ink)', overflowWrap: 'anywhere' }}>
                    {worker.me ? (worker.name ? `Me (${worker.name})` : 'Me') : nameOf(worker)}
                  </Typography>
                  {!worker.me && <Typography component="span" sx={{ display: 'block', fontSize: 12, color: 'var(--ink-3)' }}>{roleOf(worker)}</Typography>}
                </>} />
            ))}
          </RadioGroup>
          {chosen && !chosen.me && (
            <Typography role="status" sx={{ mt: 1.5, fontSize: 13, color: 'var(--ink-3)' }}>
              {`${nameOf(chosen)} will confirm with their LaSyncro password on the phone.`}
            </Typography>
          )}
        </>
      )}
      {shown && (
        <Box sx={{ display: 'grid', justifyItems: 'center', gap: 1.5, textAlign: 'center' }}>
          <Typography sx={{ fontSize: 13, color: 'var(--ink)', textAlign: 'left' }}>Scan this with your phone camera, then tap Start on the phone.</Typography>
          <Box component="img" src={shown.code.qr} alt="Code to scan with the phone"
            sx={{ width: 208, height: 208, border: '1px solid var(--rule-2)', borderRadius: '8px', imageRendering: 'pixelated' }} />
          <Box>
            <Typography sx={{ fontSize: 13, fontWeight: 500, color: 'var(--ink)' }}>
              {[shown.code.worker.firstName, shown.code.shop.name].filter(Boolean).join(', ')}
            </Typography>
            <Typography role={shown.confirmed ? 'status' : undefined} sx={{ fontSize: 13, color: 'var(--ink-3)' }}>
              {shown.confirmed ? 'Confirmed on the phone. Tap Start there.'
                : `Works once. ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left.`}
            </Typography>
          </Box>
        </Box>
      )}
      {stage.at === 'expired' && <Message title="This code has expired">Nothing changed. You can keep working here.</Message>}
      {stage.at === 'failed' && (stage.busy ? <Message title="Too many codes">Wait a minute, then try again.</Message>
        : <Message title="That didn’t work">Nothing changed. You can keep working here.</Message>)}
    </DecisionConfirmationModal>
  );
}
