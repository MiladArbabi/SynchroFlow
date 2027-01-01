/**
 * GH-1392 M3.2 — counting on the phone: scan the bin, scan a product, say how many, save. One product at a time.
 * The count is blind: nothing here knows or shows what the shop has recorded. Saving uses the computer's own Count
 * operations and their recovery, so a lost answer is settled by asking, never by sending again.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Box, CircularProgress, TextField, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { ReceiveCta, ReceiveExitSheet, type ExecutionProgressTone } from '@lasyncro/wms';
import { EntityDetailModal, type WarehouseLocation } from '@lasyncro/shared/ui';
import { createRecountRecoveryOver, type PendingRecount, type RecountAction, type RecountRecordedResult, type RecountRequest,
} from '../../../../modules/wms/src/ui/recountPendingRecovery';
import { warehouseLocationToZone } from '../../../../modules/wms/src/ui/pages/recountSelection';
import { CAMERA_BESIDE, MobileWorkflowShell, QuantityStepper, SHORT } from './MobileWorkflowShell';
import { useMobileFeedback, type FeedbackKind } from './mobileFeedback';
import { usePhone } from './PhoneAuthProvider';
import { PhoneError } from './phoneApi';
import { PhoneScanner, type PhoneScanResult } from './PhoneScanner';
import { PhoneTaskVisual } from './PhoneTaskVisual';
import type { PhoneWorkflowProps } from './phoneTasks';

interface Line { recount_line_id: string; lasyncro_variant_id: string; location_code: string; product_title: string | null; variant_title: string | null;
  sku: string | null; image_url?: string | null; counted_quantity: number | null; counted_at: string | null; skipped_at: string | null; capture_required?: boolean; identity_sealed?: boolean;
  /** The values that name this line's bin and no other: its code, override and full address. */
  location_scans?: string[] }
/** The number being counted now. It is on this phone only, until it is saved. */
interface Draft { lineId: string; quantity: number | null; scans: number; labels: string[];
  /** The number replaces one that is already saved. */
  correction?: true }
interface Found { lasyncro_variant_id: string; product_title: string | null; variant_title: string | null }
type Sheet = { is: 'choose' | 'type' | 'leave' | 'correct' } | { is: 'skip'; lines: Line[] } | { is: 'report'; found: Found; quantity: number };

const SKIP = [['bin_inaccessible', 'Cannot access bin'], ['stock_in_motion', 'Stock is moving'], ['bin_not_found', 'Cannot find bin'], ['other', 'Other']] as const;
/** The operation belongs to a claim that has ended, so the server can never record it any more. */
const CLAIM_ENDED = ['RECOUNT_STALE_CLAIM_GENERATION', 'RECOUNT_OWNERSHIP_CHANGED'];

/** The server's reasons why a saved count can no longer be replaced from here. */
const SETTLED = ['RECOUNT_CORRECTION_NOT_ALLOWED', 'RECOUNT_CORRECTION_HAS_FINDINGS', 'OPENING_COUNT_SEALED'];

const correctable = (line: Line) => line.counted_at !== null && !line.identity_sealed;
const open = (line: Line) => line.counted_at === null && line.skipped_at === null;
const nameOf = (item: { product_title: string | null; variant_title: string | null }) => item.product_title ?? item.variant_title ?? 'Product';
const variantOf = (item: { product_title: string | null; variant_title: string | null }) =>
  item.product_title && item.variant_title && item.variant_title !== 'Default Title' ? item.variant_title : undefined;
const isBin = (scanned: string, bin: string) => [bin.trim().toUpperCase(), `LOC-${bin.trim().toUpperCase()}`].includes(scanned.trim().toUpperCase());
/** The server's list decides alone, by exact match; an empty list confirms nothing. Only an older server sends none. */
const confirmsBin = (scanned: string, line: Line) =>
  line.location_scans ? line.location_scans.includes(scanned) : isBin(scanned, line.location_code);
const wholeNumber = (value: string) => /^\d{1,6}$/.test(value.trim()) ? Number(value) : null;

const Pair = ({ children }: { children: ReactNode }) => <Box sx={{ display: 'grid', gridAutoFlow: 'column', gridAutoColumns: 'minmax(0, 1fr)', gap: 1.25 }}>{children}</Box>;

function SkipSheet({ onSkip }: { onSkip: (reason: string, notes?: string) => void }) {
  const [notes, setNotes] = useState<string | null>(null);
  return (
    <Box sx={{ display: 'grid', gap: 1.25 }}>
      {notes === null
        ? SKIP.map(([reason, label]) => <ReceiveCta key={reason} tier="secondary" onClick={() => reason === 'other' ? setNotes('') : onSkip(reason)}>{label}</ReceiveCta>)
        : <>
          <TextField autoFocus fullWidth label="What happened?" value={notes} onChange={event => setNotes(event.target.value)} sx={{ mt: 1 }} />
          <ReceiveCta disabled={!notes.trim()} onClick={() => onSkip('other', notes.trim())}>Skip</ReceiveCta>
        </>}
    </Box>
  );
}

function TypeSheet({ onUse }: { onUse: (value: number) => void }) {
  const [typed, setTyped] = useState('');
  const value = wholeNumber(typed);
  const use = () => { if (value !== null) onUse(value); };
  return (
    <Box sx={{ display: 'grid', gap: 1.25 }}>
      <TextField autoFocus fullWidth label="Quantity counted" value={typed} onChange={event => setTyped(event.target.value)} sx={{ mt: 1 }}
        onKeyDown={event => { if (event.key === 'Enter') use(); }} inputProps={{ inputMode: 'numeric', autoComplete: 'off' }} />
      <ReceiveCta disabled={value === null} onClick={use}>Use this number</ReceiveCta>
    </Box>
  );
}

export function PhoneCountPage({ session, task, generation, request, onFinished, onLeave }: PhoneWorkflowProps) {
  const { give } = useMobileFeedback();
  const { paused } = usePhone();
  const says = useRef(0);
  const say = useCallback((kind: FeedbackKind, title: string, detail?: string) => give({ id: `count:${performance.now()}:${says.current++}`, kind, title, detail }), [give]);

  const [lines, setLines] = useState<Line[] | null>(null);
  const [atBin, setAtBin] = useState<string | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [unexpected, setUnexpected] = useState<string | null>(null);
  /** A counted product that was scanned again. */
  const [counted, setCounted] = useState<Line | null>(null);
  const [busy, setBusy] = useState(false);
  /** Set when something has to be asked again before the count can go on. */
  const [again, setAgain] = useState(false);
  /** The end is asked from the server: which products still need their unit labels scanned. */
  const [checked, setChecked] = useState(false);

  // An unsaved number survives a reload of this page, and nothing else does.
  const draftKey = `lasyncro.phone.count:${session.id}:${task.id}:${generation}`;
  const latest = useRef<Draft | null | undefined>(undefined);
  if (latest.current === undefined) {
    try { latest.current = JSON.parse(sessionStorage.getItem(draftKey) ?? 'null') as Draft | null; } catch { latest.current = null; }
  }
  const [draft, showDraft] = useState<Draft | null>(latest.current);
  const setDraft = useCallback((next: Draft | null) => {
    latest.current = next;
    try { if (next) sessionStorage.setItem(draftKey, JSON.stringify(next)); else sessionStorage.removeItem(draftKey); } catch { /* it stays on screen */ }
    showDraft(next);
  }, [draftKey]);

  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  // The map only helps: without it the bin code is shown, and nothing waits for it.
  const { data: zones } = useQuery({ queryKey: ['phone', 'map'], retry: false, staleTime: Infinity,
    queryFn: async () => (await request<{ locations: WarehouseLocation[] }>({ method: 'get', url: '/floor-planning/grid' })).locations.map(warehouseLocationToZone) });

  const [shopId, userId] = [session.shopId, session.worker.id];
  const finished = useRef(false);
  const recovery = useMemo(() => createRecountRecoveryOver({ shopId, userId }, session.id, {
    get: url => request({ method: 'get', url }),
    post: async (url, data) => {
      const answer = await request<{ finished?: boolean }>({ method: 'post', url, data });
      if (answer?.finished === true) finished.current = true;
      return answer;
    },
  }, () => here.current, () => true), [request, session.id, shopId, userId]);
  /** An operation the server says it did not record. The next one replaces it. */
  const closed = useRef<PendingRecount | undefined>(undefined);
  const forget = useCallback(() => { localStorage.removeItem(`sf:recount-pending:v1:${shopId}:${userId}`); }, [shopId, userId]);

  const load = useCallback(async () => {
    const answer = await request<{ lines: Line[] }>({ method: 'get', url: `/wms/recount-tasks/${task.id}/lines` });
    if (!here.current) return;
    setLines(answer.lines);
    const kept = latest.current && answer.lines.find(line => line.recount_line_id === latest.current!.lineId);
    if (kept && (latest.current!.correction ? correctable(kept) : open(kept))) setAtBin(kept.location_code); else if (latest.current) setDraft(null);
  }, [request, setDraft, task.id]);

  const done = useCallback(() => {
    setDraft(null);
    onFinished({ title: 'Count finished', detail: 'Your counts are saved.' });
  }, [onFinished, setDraft]);

  /** What the server has recorded, shown on this screen. */
  const recorded = useCallback(({ action, payload }: Pick<RecountRequest, 'action' | 'payload'>, answer: RecountRecordedResult) => {
    closed.current = undefined;
    if (action === 'finish') { done(); return; }
    if (action === 'finding') { setSheet(null); setUnexpected(null); say('success', 'Reported'); return; }
    const at = new Date().toISOString();
    setLines(now => now && now.map(line => line.recount_line_id !== payload.line_id ? line
      : answer.action !== 'count' ? { ...line, skipped_at: at }
      // A correction is a new line that takes the place of the old one.
      : { ...line, recount_line_id: answer.result.replacement_line_id ?? line.recount_line_id, counted_at: at, counted_quantity: payload.counted_quantity as number }));
    if (payload.correction) setChecked(false);
    if (latest.current?.lineId === payload.line_id) setDraft(null);
    setUnexpected(null);
    setCounted(null);
    say('success', action === 'count' ? 'Saved' : 'Skipped');
  }, [done, say, setDraft]);

  const otherCount = useCallback(() => say('attention', 'Check your last Count', 'Its last save isn’t confirmed.'), [say]);

  /** Asks what happened to the operation this phone last sent. False while there is still no answer. */
  const settle = useCallback(async (): Promise<boolean> => {
    const pending = recovery.read();
    if (!pending) return true;
    const mine = pending.request.task_id === task.id;
    try {
      const outcome = await recovery.resolve();
      closed.current = outcome.status === 'not_committed' && outcome.retained ? outcome.pending : undefined;
      if (!mine) { if (outcome.status !== 'recorded') otherCount(); return true; }
      if (outcome.status === 'recorded') recorded(pending.request, outcome.result);
      else say('attention', 'Not saved', 'Save it again.');
      return true;
    } catch (error) {
      if (!(error instanceof PhoneError) || !error.answered || error.status === 401) return false;
      // Another Count shows its own truth when it is opened. This one can only be let go once its claim has ended.
      if (mine && !CLAIM_ENDED.includes(error.code)) return false;
      forget();
      if (mine) say('attention', 'Not saved', 'Save it again.'); else otherCount();
      return true;
    }
  }, [forget, otherCount, recorded, recovery, say, task.id]);

  const start = useCallback(async () => {
    setBusy(true);
    try {
      const settled = await settle();
      if (settled) await load();
      if (here.current) setAgain(!settled);
    } catch { if (here.current) setAgain(true); } finally { if (here.current) setBusy(false); }
  }, [load, settle]);
  const started = useRef(false);
  useEffect(() => { if (!started.current) { started.current = true; void start(); } }, [start]);

  // Back online: what was left open is asked again without another tap.
  const wasPaused = useRef(false);
  useEffect(() => {
    if (wasPaused.current && !paused && again) void start();
    wasPaused.current = paused;
  }, [again, paused, start]);

  /** Sends one operation. True once the server has it; otherwise the screen says what is needed. */
  const save = async (action: RecountAction, payload: Record<string, unknown>): Promise<boolean> => {
    setBusy(true);
    finished.current = false;
    let sent: PendingRecount | undefined;
    try {
      const answer = await recovery.submit(task.id, action, generation, payload, closed.current, pending => { sent = pending; });
      recorded({ action, payload }, answer);
      return true;
    } catch (error) {
      // Finishing ends a one-task session, so nothing can be asked after the server has said it is finished.
      if (finished.current) { forget(); done(); return false; }
      if (!here.current) return false;
      const refused = error instanceof PhoneError && error.answered && error.status !== 401;
      setSheet(null);
      if (!sent && !refused) say('attention', 'Not saved', 'Check the connection and try again.');
      else {
        const settled = refused && await settle();
        setAgain(!settled);
        if (settled && SETTLED.includes(error.code)) { setDraft(null); say('attention', 'This count can’t be changed here', 'The saved count stays.'); }
      }
      return false;
    } finally { if (here.current) setBusy(false); }
  };

  const bins = useMemo(() => [...new Set(lines?.map(line => line.location_code))], [lines]);
  const correcting = draft?.correction && lines?.find(line => line.recount_line_id === draft.lineId);
  const bin = (correcting || lines?.find(open))?.location_code ?? null;
  const inBin = lines?.filter(line => line.location_code === bin) ?? [];
  const left = inBin.filter(open);
  const line = correcting || (draft && left.find(item => item.recount_line_id === draft.lineId));
  const step = !bin ? 'end' : atBin !== bin ? 'bin' : line ? 'number' : 'item';
  const unsaved = !!line && draft!.quantity !== null;

  useEffect(() => {
    if (!lines || bin || checked) return;
    load().then(() => setChecked(true), () => { if (here.current) setAgain(true); });
  }, [bin, checked, lines, load]);

  const choose = (item: Line) => {
    setSheet(null); setUnexpected(null); setCounted(null);
    setDraft({ lineId: item.recount_line_id, quantity: null, scans: 0, labels: [], ...(!open(item) && { correction: true }) });
  };
  /** A number that is not the sum of the scans is a counted total. */
  const setQuantity = (quantity: number) => { setSheet(null); setDraft({ ...latest.current!, quantity, scans: -1 }); };

  const scan = async (value: string): Promise<PhoneScanResult> => {
    const no = (kind: FeedbackKind, title: string, detail: string): PhoneScanResult => ({ accepted: false, feedback: { kind, title, detail } });
    setUnexpected(null);
    setCounted(null);
    if (step === 'bin') {
      if (!confirmsBin(value, inBin[0])) return no('rejection', `That’s not ${bin}`, `Go to ${bin} and scan it.`);
      setAtBin(bin);
      return { accepted: true, feedback: { kind: 'success', title: `Bin ${bin}` } };
    }
    const notExpected = () => { setUnexpected(value); return no('rejection', `Not expected in ${bin}`, 'If it is here, report it.'); };
    let found: Pick<Found, 'lasyncro_variant_id'>;
    try {
      found = await request({ method: 'post', url: '/wms/barcode/resolve', data: { scanned_value: value, recount_task_id: task.id } });
    } catch (error) {
      if (error instanceof PhoneError && error.status === 404) return notExpected();
      throw error;
    }
    const item = inBin.find(each => each.lasyncro_variant_id === found.lasyncro_variant_id);
    if (!item) return notExpected();
    const now = latest.current ?? null;
    const same = now?.lineId === item.recount_line_id ? now : null;
    if (now && !same && now.quantity !== null) return no('attention', 'Save this count first', `Then scan ${nameOf(item)}.`);
    if (!same && !open(item)) {
      if (!correctable(item)) return no('attention', 'Already done', nameOf(item));
      setCounted(item);
      return no('attention', 'Already counted', nameOf(item));
    }
    const label = /^LSU-/i.test(value.trim()) ? value.trim().toUpperCase() : null;
    if (label && same?.labels.includes(label)) return no('attention', 'Already scanned', 'This unit is in your count.');
    const quantity = (same?.quantity ?? 0) + 1;
    setDraft({ ...same, lineId: item.recount_line_id, quantity, scans: !same || same.scans >= 0 ? (same?.scans ?? 0) + 1 : -1,
      labels: label ? [...(same?.labels ?? []), label] : same?.labels ?? [] });
    return { accepted: true, feedback: { kind: 'success', title: `${quantity} counted`, detail: nameOf(item) } };
  };

  const identify = async () => {
    setBusy(true);
    try {
      const found = await request<Found>({ method: 'post', url: '/wms/barcode/resolve',
        data: { scanned_value: unexpected, recount_task_id: task.id, purpose: 'unexpected_item' } });
      // A product of this Count that belongs in another bin is already named here.
      const known = lines!.find(item => item.lasyncro_variant_id === found.lasyncro_variant_id);
      setSheet({ is: 'report', found: known ?? found, quantity: 1 });
    } catch (error) {
      if (error instanceof PhoneError && error.status === 404) { setUnexpected(null); say('rejection', 'Code not recognised', 'Put the item aside and tell your manager.'); }
      else if (error instanceof PhoneError && error.answered) say('attention', 'We couldn’t check that code', 'Try again.');
    } finally { if (here.current) setBusy(false); }
  };
  const saveCount = () => {
    const { lineId, quantity, scans, correction } = latest.current!;
    void save('count', { line_id: lineId, counted_quantity: quantity, ...(quantity === scans ? { count_method: 'unit_scan', scan_count: scans } : { count_method: 'bin_quantity' }), ...(correction && { correction }) });
  };
  const skip = async (items: Line[], reason: string, notes?: string) => {
    setSheet(null);
    for (const item of items) if (!await save('skip', { line_id: item.recount_line_id, skip_reason: reason, ...(notes && { notes }) })) return;
  };
  const report = ({ found, quantity }: { found: Found; quantity: number }) => save('finding', { line_id: null, client_event_id: crypto.randomUUID(),
    lasyncro_variant_id: found.lasyncro_variant_id, location_code: bin, finding_type: 'unexpected_item', quantity });

  const progress = bins.map((code): ExecutionProgressTone => code === bin ? 'current'
    : lines!.some(item => item.location_code === code && open(item)) ? 'idle' : lines!.some(item => item.location_code === code && item.skipped_at) ? 'flagged' : 'done');
  const labels = lines?.filter(item => item.counted_at && item.capture_required && !item.identity_sealed) ?? [];
  const toComputer = step === 'end' && labels.length > 0;
  const held = busy || again;

  const cannotCount = (items: Line[], what: string) =>
    <ReceiveCta tier="secondary" disabled={held} onClick={() => setSheet({ is: 'skip', lines: items })}>{what}</ReceiveCta>;
  const keepSaved = <ReceiveCta tier="secondary" disabled={held} onClick={() => { setUnexpected(null); setCounted(null); setDraft(null); }}>Keep saved count</ReceiveCta>;
  const correctOne = lines?.some(correctable) && <ReceiveCta tier="secondary" disabled={held} onClick={() => setSheet({ is: 'correct' })}>Correct a count</ReceiveCta>;
  const actions = again ? <ReceiveCta disabled={busy} onClick={() => { void start(); }}>Try again</ReceiveCta>
    : !lines || (step === 'end' && !checked) ? null
    : toComputer ? <><ReceiveCta onClick={onLeave}>Done here</ReceiveCta>{correctOne}</>
    : step === 'end' ? <>
      <ReceiveCta disabled={held} onClick={() => { void save('finish', {}); }}>Finish count</ReceiveCta>
      {correctOne}
    </>
    : step === 'bin' ? correcting ? keepSaved : cannotCount(left, 'Can’t count this bin')
    : <>
      {step === 'number' && (unsaved
        ? <ReceiveCta disabled={held} onClick={saveCount}>{`Save count of ${draft!.quantity}`}</ReceiveCta>
        : <ReceiveCta disabled={held} onClick={() => setQuantity(0)}>None here</ReceiveCta>)}
      {unexpected ? <ReceiveCta tier="secondary" disabled={held} onClick={() => { void identify(); }}>Report this item</ReceiveCta>
        : counted ? <ReceiveCta tier="secondary" disabled={held} onClick={() => choose(counted)}>Correct this count</ReceiveCta>
        : step === 'item' ? <ReceiveCta tier="secondary" disabled={held} onClick={() => setSheet({ is: 'choose' })}>Choose a product</ReceiveCta>
        : <Pair>
          <ReceiveCta tier="secondary" disabled={held} onClick={() => setSheet({ is: 'type' })}>Type a number</ReceiveCta>
          {correcting ? keepSaved : cannotCount([line!], 'Can’t count')}
        </Pair>}
    </>;

  const [lead, title, detail] = !lines ? ['Count', task.title]
    : step === 'bin' ? ['Go to bin', bin!]
    : step === 'item' ? [`In ${bin}`, 'Scan a product', `${left.length} left in this bin`]
    : step === 'number' ? [`How many are in ${bin}?`, nameOf(line!), [variantOf(line!), correcting && `Saved count: ${correcting.counted_quantity}`].filter(Boolean).join('. ') || undefined]
    : toComputer ? ['Counts saved', 'Continue on the computer', 'Choose “Continue here” and scan the unit labels for:']
    : ['Count', 'All done here', lines.some(item => item.skipped_at) ? `${lines.filter(item => item.skipped_at).length} not counted` : undefined];

  // Never a quantity here: a Count is blind.
  const visual = step === 'number' ? <PhoneTaskVisual show="product" name={[nameOf(line!), variantOf(line!)].filter(Boolean).join(', ')} imageUrl={line!.image_url ?? null} />
    : bin ? <PhoneTaskVisual show="location" code={bin} zones={zones} accepted={step === 'item'} /> : undefined;

  const sheetTitle = sheet?.is === 'choose' ? 'Choose a product' : sheet?.is === 'correct' ? 'Correct a count' : sheet?.is === 'type' ? 'How many are here?' : sheet?.is === 'skip' ? 'Why can’t it be counted?' : 'Report this item';
  return (
    <>
      <Box sx={{ display: 'contents', ...(step === 'number' && { '& h1': { fontSize: 24, [SHORT]: { fontSize: 18 } } }) }}>
      <MobileWorkflowShell workflow="Count" task={task} position={bin ? `${bins.indexOf(bin) + 1} of ${bins.length}` : ''} progress={progress}
        steps={[{ id: 'bin', label: bin ?? 'Bin' }, { id: 'item', label: 'Item' }, { id: 'number', label: 'Number' }]} currentStep={step === 'end' ? 'number' : step}
        lead={lead!} title={title!} detail={detail} visual={visual} processing={busy} onLeave={() => unsaved ? setSheet({ is: 'leave' }) : onLeave()} actions={actions}>
        {!lines && !again && <CircularProgress size={24} aria-label="Loading" sx={{ m: 'auto', color: 'var(--ink-3)' }} />}
        {step === 'number' && <QuantityStepper value={draft!.quantity} min={0} disabled={held} onChange={setQuantity} />}
        {bin && <Box sx={{ ...CAMERA_BESIDE, ...(step === 'number' && { [SHORT]: { '& > div': { gridTemplateColumns: '128px minmax(0, 1fr)' },
          // "Type a number" stands in for typing a code.
          '& > div > div:nth-of-type(2)': { display: 'none' } } }) }}>
          <PhoneScanner instruction={step === 'bin' ? `Scan bin ${bin}` : step === 'item' ? 'Scan a product or unit' : 'Scan again to add one'}
            suspended={held || sheet !== null} resolve={scan} />
        </Box>}
        {toComputer && <Box component="ul" sx={{ m: 0, p: 0, listStyle: 'none' }}>
          {labels.map(item => <Typography key={item.recount_line_id} component="li" variant="body1" sx={{ py: 1.25, borderBottom: '1px solid var(--rule)', overflowWrap: 'anywhere' }}>
            {`${nameOf(item)}, ${item.location_code}`}</Typography>)}
        </Box>}
      </MobileWorkflowShell>
      </Box>
      <EntityDetailModal placement="bottom" entityId={sheet && sheet.is !== 'leave' ? sheet.is : null} title={sheetTitle} onClose={() => { if (!busy) setSheet(null); }}
        footerActions={sheet?.is === 'report' ? <ReceiveCta disabled={held} onClick={() => { void report(sheet); }}>{`Report ${sheet.quantity}`}</ReceiveCta> : undefined}>
        {sheet?.is === 'choose' && <Box sx={{ display: 'grid', gap: 1.25 }}>
          {left.map(item => <ReceiveCta key={item.recount_line_id} tier="secondary" sx={{ height: 'auto', minHeight: 52, py: 1 }} onClick={() => choose(item)}>
            {[nameOf(item), variantOf(item)].filter(Boolean).join(', ')}</ReceiveCta>)}
        </Box>}
        {sheet?.is === 'correct' && <Box sx={{ display: 'grid', gap: 1.25 }}>
          {lines!.filter(correctable).map(item => <ReceiveCta key={item.recount_line_id} tier="secondary" sx={{ height: 'auto', minHeight: 52, py: 1 }}
            onClick={() => { setAtBin(null); choose(item); }}>{`${[nameOf(item), variantOf(item)].filter(Boolean).join(', ')} in ${item.location_code}`}</ReceiveCta>)}
        </Box>}
        {sheet?.is === 'type' && <TypeSheet onUse={setQuantity} />}
        {sheet?.is === 'skip' && <SkipSheet onSkip={(reason, notes) => { void skip(sheet.lines, reason, notes); }} />}
        {sheet?.is === 'report' && <Box sx={{ display: 'grid', gap: 2 }}>
          <Typography variant="body1" sx={{ color: 'var(--ink-2)', overflowWrap: 'anywhere' }}>{`${[nameOf(sheet.found), variantOf(sheet.found)].filter(Boolean).join(', ')} in ${bin}`}</Typography>
          <QuantityStepper value={sheet.quantity} min={1} disabled={held} onChange={quantity => setSheet({ ...sheet, quantity })} />
        </Box>}
      </EntityDetailModal>
      <ReceiveExitSheet open={sheet?.is === 'leave'} eyebrow="Not saved" title="Leave without" accent="saving?" onDismiss={() => setSheet(null)}
        body={line ? `Your count for ${nameOf(line)} is only on this phone. ${correcting ? 'The saved count stays as it was.' : 'The computer won’t have it.'}` : ''}>
        <ReceiveCta onClick={() => setSheet(null)}>Keep counting</ReceiveCta>
        <ReceiveCta tier="secondary" onClick={onLeave}>Leave</ReceiveCta>
      </ReceiveExitSheet>
    </>
  );
}
