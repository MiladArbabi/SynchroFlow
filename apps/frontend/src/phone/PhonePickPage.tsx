/**
 * GH-1392 M3.3b — picking on a phone: the bin, the item, the number, one item at a time. The server decides what may be
 * picked and how it must be proved. Each save goes through the shared Pick recovery: while its outcome is unknown nothing
 * can be scanned, changed or finished, and only "Try again" may send it again. Picking needs a connection.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, CircularProgress, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { Monitor } from 'lucide-react';
import { ReceiveCta, ReceiveExitSheet, createPickRecoveryOver, isUncertainPickOutcome, type ExecutionProgressTone, type LineItem,
  type PendingPickOperation, type PickSettlement } from '@lasyncro/wms';
import { formatLocationAddress } from '@lasyncro/shared';
import { EntityDetailModal, type WarehouseLocation } from '@lasyncro/shared/ui';
import { warehouseLocationToZone } from '../../../../modules/wms/src/ui/pages/recountSelection';
import { CAMERA_BESIDE, MobileWorkflowShell, QuantityStepper, SHORT } from './MobileWorkflowShell';
import { useMobileFeedback, type FeedbackKind } from './mobileFeedback';
import { usePhone } from './PhoneAuthProvider';
import { PhoneError, type PhoneRequest } from './phoneApi';
import { PhoneMessage } from './PhoneMessage';
import { PhoneScanner, type PhoneScanResult } from './PhoneScanner';
import { PhoneTaskVisual } from './PhoneTaskVisual';
import type { PhoneWorkflowProps } from './phoneTasks';

/** What the worker has done for the item in hand. It is on this screen only, until it is saved. */
interface Draft {
  key: string;
  /** The code the server accepted for this bin. */
  bin?: string;
  identified?: boolean;
  /** The product code that was scanned. */
  product?: string;
  labels: string[];
  number: number;
  /** The server refused the pick for lack of labels; its number of labels replaces the first one. */
  refused?: { labels?: number };
}
type Found = { lasyncro_variant_id: string; resolution_method?: string; lasyncro_unit_id?: string };
type Sheet = 'problem' | 'missing' | 'leave';

const PROBLEMS = [['item_missing', 'Item not found'], ['product_defect', 'Item damaged'], ['packaging_defect', 'Packaging damaged'],
  ['wrong_item', 'Wrong item in the bin']] as const;
const SUPPORT = 'Contact support: contact@laSyncro.com';
/** The server says this phone no longer holds the task. The task page shows that; a waiting save is settled here. */
const LEFT_PHONE = ['PHONE_TASK_MOVED', 'PHONE_TASK_NOT_ACTIVE'];
const REASSIGNED = ['PICK_OWNERSHIP_REVOKED', 'PICK_GENERATION_STALE', 'PICK_BATCH_NOT_FOUND'];
/** How long the accepted bin stays on the map before the product takes its place. */
const BIN_ACCEPTED_MS = 700;

const keyOf = (item: Pick<LineItem, 'reservation_allocation_id' | 'lasyncro_line_item_id'>) => item.reservation_allocation_id ?? item.lasyncro_line_item_id;
const variantOf = (item: LineItem) => item.variant_title && item.variant_title !== 'Default Title' ? item.variant_title : undefined;
const units = (n: number) => `${n} unit${n === 1 ? '' : 's'}`;
/** A finish whose answer was lost: the server says that this Pick is already finished. */
const isFinished = (error: unknown) => error instanceof PhoneError && error.code === 'PICK_BATCH_NOT_PICKING' && error.details.status === 'pick_complete';
const answered = (error: unknown): error is PhoneError => error instanceof PhoneError && error.answered && error.status !== 401;

export function PhonePickPage({ session, task, generation, request, onFinished, onLeave }: PhoneWorkflowProps) {
  const { give } = useMobileFeedback();
  const { paused } = usePhone();
  const says = useRef(0);
  const say = useCallback((kind: FeedbackKind, title: string, detail?: string) =>
    give({ id: `pick:${performance.now()}:${says.current++}`, kind, title, detail }), [give]);
  const claim = generation ?? '';

  const [lines, setLines] = useState<LineItem[] | null>(null);
  const [settled, setSettled] = useState<ExecutionProgressTone[]>([]);
  /** Units an earlier picker has picked, while this worker still has to say that they have them. */
  const [custody, setCustody] = useState<number | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [busy, setBusy] = useState(false);
  /** Something is unknown, and picking waits until it is known. */
  const [stuck, setStuck] = useState<{ pending?: PendingPickOperation } | null>(null);
  const [reassigned, setReassigned] = useState(false);
  const [binShown, setBinShown] = useState<string | null>(null);

  const latest = useRef<Draft | null>(null);
  const [draft, showDraft] = useState<Draft | null>(null);
  const setDraft = useCallback((next: Draft | null) => { latest.current = next; showDraft(next); }, []);

  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);

  const left = useRef(false);
  const send = useCallback<PhoneRequest>(async config => {
    try { return await request(config); } catch (error) {
      if (error instanceof PhoneError && LEFT_PHONE.includes(error.code)) left.current = true;
      throw error;
    }
  }, [request]);
  const [shopId, userId] = [session.shopId, session.worker.id];
  const recovery = useMemo(() => createPickRecoveryOver({ shopId, userId }, {
    get: (url, config) => send({ method: 'get', url, ...config }),
    post: (url, data) => send({ method: 'post', url, data }),
  }, isUncertainPickOutcome), [send, shopId, userId]);

  // The map only helps: without it the bin code is shown, and nothing waits for it.
  const { data: zones } = useQuery({ queryKey: ['phone', 'map'], retry: false, staleTime: Infinity,
    queryFn: async () => (await send<{ locations: WarehouseLocation[] }>({ method: 'get', url: '/floor-planning/grid' })).locations.map(warehouseLocationToZone) });

  const failures = useRef(0);
  const wait = useCallback((pending?: PendingPickOperation, needsHelp = false) => {
    failures.current += 1;
    setStuck({ pending });
    setSheet(null);
    say('attention', pending ? 'Your last save isn’t confirmed' : 'We couldn’t load this pick',
      needsHelp || failures.current > 2 ? `Your progress is kept. ${SUPPORT}` : 'Try again.');
  }, [say]);
  const goOn = useCallback(() => { failures.current = 0; setStuck(null); }, []);
  const done = useCallback(() => onFinished({ title: 'Picking done', detail: 'Ready to pack.' }), [onFinished]);

  /** Shows what became of a save. `reload`: the server's list has to be read again before picking can go on. */
  const show = useCallback(async (outcome: PickSettlement): Promise<'saved' | 'none' | 'reload' | 'wait'> => {
    if (outcome.status === 'unknown' && left.current) { await recovery.settle(task.id, { left: true }).catch(() => undefined); return 'wait'; }
    if (!here.current) return 'wait';
    if (outcome.status === 'unknown') { wait(outcome.pending, outcome.needsHelp); return 'wait'; }
    goOn();
    if (outcome.status === 'none') return 'none';
    const { kind, item, body } = outcome.pending;
    if (outcome.status === 'recorded') {
      const found: number = kind === 'pick' ? item.quantity : body.quantity_found;
      setLines(now => now && now.filter(each => keyOf(each) !== keyOf(item)));
      setSettled(now => [...now, kind === 'pick' ? 'done' : 'flagged']);
      setDraft(null);
      setSheet(null);
      say('success', kind === 'pick' ? `Picked ${found}` : found ? `Picked ${found}, reported ${item.quantity - found}` : 'Reported');
      return 'saved';
    }
    setSheet(null);
    if (outcome.status === 'closed') return 'reload';
    const { error } = outcome, now = latest.current;
    if (error instanceof PhoneError && error.code.startsWith('PICK_UNIT_IDENTITY_')) {
      const required = error.details.units_required;
      if (now) setDraft({ key: now.key, bin: now.bin, labels: [], number: 0,
        refused: typeof required === 'number' && (!item.visual_pick_eligible || (item.unit_scan_required ?? 0) > 0) ? { labels: required } : {} });
      say('attention', 'Scan the label on each item', 'Nothing was saved.');
      return 'none';
    }
    // A single item is saved by its scan, so it has to be possible to scan it again.
    if (now && item.quantity === 1) setDraft({ ...now, labels: [] });
    if (!left.current) say('attention', 'Not saved', 'Try again. If it still doesn’t work, report the problem.');
    return 'reload';
  }, [goOn, recovery, say, setDraft, task.id, wait]);

  /** Asks the server for the whole truth: the last save, whose Pick this is, and what is left. It sends no save. */
  const load = useCallback(async () => {
    setBusy(true);
    try {
      if (await show(await recovery.settle(task.id)) === 'wait') return;
      const now = await send<{ custody_ack_required?: boolean; units_picked?: number }>({ method: 'get', url: `/wms/batch/${task.id}/pick-session`,
        headers: { 'X-Pick-Claim-Generation': claim } });
      const { line_items } = await send<{ line_items: LineItem[] }>({ method: 'get', url: `/wms/batch/${task.id}/line-items` });
      if (!here.current) return;
      setCustody(now.custody_ack_required ? now.units_picked ?? 0 : null);
      setLines(line_items);
      goOn();
    } catch (error) {
      if (!here.current) return;
      if (isFinished(error)) done();
      else if (error instanceof PhoneError && REASSIGNED.includes(String(error.details.code))) setReassigned(true);
      else wait();
    } finally { if (here.current) setBusy(false); }
  }, [claim, done, goOn, recovery, send, show, task.id, wait]);
  const started = useRef(false);
  useEffect(() => { if (!started.current) { started.current = true; void load(); } }, [load]);

  // Back online: what is unknown is asked again without a tap. Nothing is sent again.
  const wasPaused = useRef(false);
  useEffect(() => {
    if (wasPaused.current && !paused && stuck && !busy) void load();
    if (paused || !busy) wasPaused.current = paused;
  }, [busy, load, paused, stuck]);

  const tryAgain = async () => {
    const pending = stuck?.pending;
    if (!pending) { await load(); return; }
    setBusy(true);
    let next: Awaited<ReturnType<typeof show>> = 'wait';
    try { next = await show(await recovery.tryAgain(pending)); } catch { wait(pending, true); } finally { if (here.current) setBusy(false); }
    if (here.current && (next === 'reload' || (next !== 'wait' && !lines))) await load();
  };

  /** Sends one result. True once the server has it. */
  const save = async (kind: 'pick' | 'exception', body: Record<string, unknown>): Promise<boolean> => {
    const item = line!;
    setBusy(true);
    let next: Awaited<ReturnType<typeof show>> = 'wait';
    try {
      next = await show(await recovery.submit(task.id, claim, { kind, item, body: { lasyncro_line_item_id: item.lasyncro_line_item_id,
        lasyncro_variant_id: item.lasyncro_variant_id, location_code: item.location_code,
        ...(item.reservation_allocation_id && { reservation_allocation_id: item.reservation_allocation_id }), ...body } }));
    } catch {
      // This phone could not keep the save, or still keeps an earlier one, so nothing may be sent.
      let kept: PendingPickOperation | null = null;
      try { kept = recovery.read(task.id); } catch { /* this phone's storage cannot be read either */ }
      if (here.current) { failures.current += 2; wait(kept ?? undefined); }
    } finally { if (here.current) setBusy(false); }
    if (next === 'reload' && here.current && !left.current) await load();
    return next === 'saved';
  };

  const line = lines?.[0];
  const code = line?.location_code ?? '';
  const now: Draft | null = line ? draft?.key === keyOf(line) ? draft : { key: keyOf(line), labels: [], number: 0 } : null;
  const noBin = line?.location_scan_required === false;
  const blocked = line?.location_pickable === false;
  const visualPick = !!line?.visual_pick_eligible && !!line.reservation_allocation_id && !!line.location_scan_required && !!now?.bin && !now.refused;
  const labelsNeeded = line && !visualPick ? Math.min(line.quantity, now?.refused?.labels ?? line.unit_scan_required ?? 0) : 0;
  const step = custody !== null ? 'items' : !lines ? 'loading' : !line ? 'end' : blocked || (!noBin && !now!.bin) ? 'bin'
    : visualPick || now!.identified ? 'number' : 'item';
  const one = line?.quantity === 1;
  const number = one && step === 'number' ? 1 : now?.number ?? 0;

  /** Only what was really scanned counts as proof: the labels, or else the bin where the server accepts that. */
  const proof = (of: Draft) => of.labels.length ? { lasyncro_unit_ids: of.labels }
    : visualPick ? { verification_method: 'location_visual', scanned_location_value: of.bin } : {};
  const confirmAll = (of: Draft) => save('pick', { quantity_confirmed: line!.quantity, ...proof(of) });
  const report = (exception_type: string, quantity_found = 0) => save('exception', { exception_type, stage: 'pick', quantity_required: line!.quantity,
    quantity_found, ...(quantity_found > 0 && (Object.keys(proof(now!)).length ? proof(now!) : now!.product && { scanned_product_value: now!.product })) });

  const scan = async (raw: string): Promise<PhoneScanResult> => {
    const value = raw.trim();
    const no = (kind: FeedbackKind, title: string, detail: string): PhoneScanResult => ({ accepted: false, feedback: { kind, title, detail } });
    const yes = (title: string, detail?: string): PhoneScanResult => ({ accepted: true, feedback: { kind: 'success', title, detail } });
    const item = line!, of = now!;
    if (step === 'bin') {
      try {
        await send({ method: 'post', url: '/wms/pick/location/verify', data: { pick_batch_id: task.id, lasyncro_line_item_id: item.lasyncro_line_item_id,
          reservation_allocation_id: item.reservation_allocation_id ?? undefined, location_code: code, scanned_value: value } });
      } catch (error) {
        if (error instanceof PhoneError && error.status === 422) return no('rejection', `That’s not ${code}`, `Go to ${code} and scan it.`);
        if (error instanceof PhoneError && error.code === 'PICK_LOCATION_NOT_PICKABLE') {
          setLines(all => all && all.map(each => keyOf(each) === of.key ? { ...each, location_pickable: false } : each));
          return { accepted: false, feedback: null };
        }
        throw error;
      }
      setBinShown(of.key);
      setDraft({ ...of, bin: value });
      return yes(`Bin ${code}`);
    }
    let found: Found;
    try {
      found = await send<Found>({ method: 'post', url: '/wms/barcode/resolve', data: { scanned_value: value, pick_batch_id: task.id } });
    } catch (error) {
      if (error instanceof PhoneError && error.status === 404) return no('rejection', 'Code not recognised', 'Scan the item or its label.');
      throw error;
    }
    if (found.lasyncro_variant_id !== item.lasyncro_variant_id) return no('rejection', 'Wrong item', `Look for ${item.product_title}.`);
    const isLabel = found.resolution_method === 'unit_barcode', label = isLabel ? found.lasyncro_unit_id : undefined;
    if (label && of.labels.includes(label)) return no('attention', 'Already scanned', 'This item is in your pick.');
    if ((isLabel && !label) || (!label && of.labels.length < labelsNeeded)) return no('rejection', 'Scan the label on the item', 'Each of these items has its own label.');
    if (label && of.labels.length >= item.quantity) return no('attention', `You have all ${item.quantity}`, 'Put this one back.');
    const labels = label ? [...of.labels, label] : of.labels;
    const next: Draft = { ...of, labels, number: Math.max(of.number, labels.length), ...(!label && { product: value }) };
    if (one) {
      // The accepted scan is the pick. A lost answer is settled by "Try again", never by the scanner repeating the scan.
      setDraft(next);
      return { accepted: await confirmAll(next), feedback: null };
    }
    setDraft({ ...next, identified: true });
    return label && labelsNeeded ? yes(`${labels.length} of ${labelsNeeded} labels scanned`) : yes('Right item', 'Set how many you have.');
  };

  useEffect(() => {
    if (!binShown) return undefined;
    const timer = setTimeout(() => setBinShown(null), BIN_ACCEPTED_MS);
    return () => clearTimeout(timer);
  }, [binShown]);

  const takeCustody = async () => {
    setBusy(true);
    try {
      await send({ method: 'post', url: `/wms/batch/${task.id}/custody-ack`, data: { pick_claim_generation: claim } });
      if (here.current) setCustody(null);
    } catch (error) {
      if (here.current) { if (answered(error)) await load(); else wait(); }
    } finally { if (here.current) setBusy(false); }
  };
  const finish = async () => {
    setBusy(true);
    try {
      await send({ method: 'post', url: `/wms/batch/${task.id}/pick-complete`, data: { pick_claim_generation: claim } });
      done();
    } catch (error) {
      if (!here.current || left.current) return;
      if (isFinished(error)) { done(); return; }
      // Whether it was finished is asked, never assumed.
      await load();
      if (here.current && answered(error)) say('attention', 'Not finished', 'Try again.');
    } finally { if (here.current) setBusy(false); }
  };

  if (reassigned) return (
    <PhoneMessage icon={Monitor} tone="attention" title="This task moved to the computer" action={<ReceiveCta onClick={onLeave}>Back</ReceiveCta>}>
      Everything you confirmed is saved. Nothing after that was recorded.
    </PhoneMessage>
  );

  const held = busy || !!stuck;
  const full = number === line?.quantity;
  const missing = line ? line.quantity - number : 0;
  const problem = <ReceiveCta tier="secondary" disabled={held} onClick={() => setSheet('problem')}>Report problem</ReceiveCta>;
  const actions = stuck ? <ReceiveCta disabled={busy} onClick={() => { void tryAgain(); }}>Try again</ReceiveCta>
    : step === 'loading' ? null
    : step === 'items' ? <>
      <ReceiveCta disabled={held} onClick={() => { void takeCustody(); }}>I have them</ReceiveCta>
      <ReceiveCta tier="secondary" disabled={held} onClick={onLeave}>Not now</ReceiveCta>
    </>
    : step === 'end' ? <ReceiveCta disabled={held} onClick={() => { void finish(); }}>Finish picking</ReceiveCta>
    : step === 'number' ? <>
      <ReceiveCta disabled={held || number === 0 || (full && now!.labels.length < labelsNeeded)}
        onClick={() => { if (full) void confirmAll(now!); else setSheet('missing'); }}>
        {number > 0 && !full ? `Confirm ${number} of ${line!.quantity} picked` : `Confirm ${line!.quantity} picked`}</ReceiveCta>
      {(number === 0 || one) && problem}
    </> : problem;

  const address = line && zones ? formatLocationAddress(code, zones) : code;
  const flagged = settled.filter(tone => tone === 'flagged').length;
  const [lead, title, detail] = step === 'loading' ? ['Pick', task.title]
    : step === 'items' ? ['Pick', 'Do you have these items?', `${units(custody!)} already picked`]
    : step === 'end' ? ['Pick', 'All picked', flagged ? `${flagged} reported` : undefined]
    : blocked ? ['Problem', `${code} can’t be picked from`, 'Report it to go on.']
    : step === 'bin' ? ['Go to bin', code, address === code ? undefined : address]
    : [noBin ? `Take ${line!.quantity}` : `Take ${line!.quantity} from ${code}`, line!.product_title, variantOf(line!)];
  const visual = !line || step === 'items' || blocked ? undefined
    : step === 'bin' || binShown === now!.key ? <PhoneTaskVisual show="location" code={code} zones={zones} accepted={step !== 'bin'} />
    : <PhoneTaskVisual show="product" name={[line.product_title, variantOf(line)].filter(Boolean).join(', ')} imageUrl={line.image_url} quantity={line.quantity} />;
  const labelsLeft = labelsNeeded - (now?.labels.length ?? 0);
  const count = settled.length + (lines?.length ?? 0);
  const stepper = step === 'number' && !one;
  return (
    <>
      <Box sx={{ display: 'contents', ...((step === 'item' || step === 'number') && { '& h1': { fontSize: 24, [SHORT]: { fontSize: 18 } } }) }}>
        <MobileWorkflowShell workflow="Pick" task={task} position={line ? `${settled.length + 1} of ${count}` : ''}
          progress={[...settled, ...(lines ?? []).map((_, index): ExecutionProgressTone => index === 0 ? 'current' : 'idle')]}
          steps={[{ id: 'bin', label: line && !noBin ? code : 'Bin' }, { id: 'item', label: 'Item' }, { id: 'number', label: 'Number' }]}
          currentStep={step === 'item' ? 'item' : step === 'number' || step === 'end' ? 'number' : 'bin'}
          lead={lead!} title={title!} detail={detail} visual={visual} processing={busy}
          onLeave={() => (now?.number || now?.labels.length) && !stuck ? setSheet('leave') : onLeave()} actions={actions}>
          {step === 'loading' && !stuck && <CircularProgress size={24} aria-label="Loading" sx={{ m: 'auto', color: 'var(--ink-3)' }} />}
          {stepper && <QuantityStepper value={number} min={now!.labels.length} max={line!.quantity} disabled={held}
            onChange={value => setDraft({ ...now!, number: value })} />}
          {line && step !== 'items' && !blocked && (
            <Box sx={{ ...CAMERA_BESIDE, ...(stepper && { [SHORT]: { '& > div': { gridTemplateColumns: '128px minmax(0, 1fr)' },
              // Room for the item. A code can still be typed for as long as one is needed.
              ...(labelsLeft <= 0 && { '& > div > div:nth-of-type(2)': { display: 'none' } }) } }) }}>
              <PhoneScanner instruction={step === 'bin' ? `Scan bin ${code}` : labelsLeft > 0 ? labelsLeft === 1 ? 'Scan the label' : `Scan ${labelsLeft} labels`
                : step === 'item' ? 'Scan the item' : 'Scan to check the item'} suspended={held || sheet !== null} resolve={scan} />
            </Box>
          )}
        </MobileWorkflowShell>
      </Box>
      <EntityDetailModal placement="bottom" entityId={sheet === 'problem' || sheet === 'missing' ? sheet : null}
        title={sheet === 'missing' ? `Only ${number} of ${line?.quantity}?` : 'What’s the problem?'} onClose={() => { if (!busy) setSheet(null); }}>
        {sheet === 'problem' && <Box sx={{ display: 'grid', gap: 1.25 }}>
          {PROBLEMS.map(([reason, label]) => <ReceiveCta key={reason} tier="secondary" disabled={held} onClick={() => { void report(reason); }}>{label}</ReceiveCta>)}
        </Box>}
        {sheet === 'missing' && <Box sx={{ display: 'grid', gap: 1.25 }}>
          <Typography variant="body1" sx={{ color: 'var(--ink-2)', mb: 0.75 }}>{noBin ? 'Look once more.' : `Look in ${code} once more.`}</Typography>
          <ReceiveCta disabled={held} onClick={() => { void report('short_pick', number); }}>{`Report ${missing} missing`}</ReceiveCta>
          <ReceiveCta tier="secondary" disabled={held} onClick={() => setSheet(null)}>Keep looking</ReceiveCta>
        </Box>}
      </EntityDetailModal>
      <ReceiveExitSheet open={sheet === 'leave'} eyebrow="Not saved" title="Leave without" accent="saving?" onDismiss={() => setSheet(null)}
        body={line ? `Your pick of ${line.product_title} is only on this phone.` : ''}>
        <ReceiveCta onClick={() => setSheet(null)}>Keep picking</ReceiveCta>
        <ReceiveCta tier="secondary" onClick={onLeave}>Leave</ReceiveCta>
      </ReceiveExitSheet>
    </>
  );
}
