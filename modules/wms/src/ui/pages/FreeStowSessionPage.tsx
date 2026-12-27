import { useEffect, useRef, useState } from 'react';
import { formatLocationAddress, isLocationOnMap } from '@lasyncro/shared';
import { Alert, Box, Button, TextField, Typography, useMediaQuery, useTheme } from '@mui/material';
import type { WarehouseZone } from '@lasyncro/shared/ui';
import { ExecutionSessionShell } from '../components/ExecutionSessionShell.js';
import { ReceiveCta, ReceiveExitSheet, ReceiveFooterButton } from '../components/receive/ReceiveSessionShell.js';
import { StowFloorMap, hasPlacedFloor } from './StowSessionPage.js';
import { ScanProductCard } from '../components/ScanProductCard.js';
import { ScannerField } from '../components/ScannerField.js';
import { seatRefusalMessage } from '../seatRefusal.js';
import type { FreeStowRecovery, FreeStowPreview, FreeStowIntent, PendingFreeStow } from '../freeStowPendingRecovery.js';
const unitLabelErrors = new Set(['FREE_STOW_COHORT_LABEL_OR_CUSTODY_REQUIRED', 'FREE_STOW_COHORT_INDIVIDUAL_SCAN_REQUIRED', 'FREE_STOW_COHORT_CARDINALITY_OR_LABEL_REQUIRED']);
const responseCode = (error: unknown) => (error as { response?: { data?: { error?: string } } })?.response?.data?.error;
const responseStatus = (error: unknown) => (error as { response?: { status?: number } })?.response?.status;
function scanError(error: unknown, locationStage: boolean) {
  const code = responseCode(error) ?? '';
  const status = responseStatus(error);
  if (status === 401) return 'Session expired. Sign in again.';
  if (status === 403) return seatRefusalMessage(error) ?? 'You do not have permission to move stock.';
  if (unitLabelErrors.has(code)) return 'Scan the individual unit label.';
  if (code === 'FREE_STOW_STOCK_RESERVED') return 'This stock is reserved for another task. Move available stock instead.';
  if (code === 'FREE_STOW_ASSIGNED_STOW_REQUIRED') return 'There is an unfinished Stow task for this product. Check the task before moving this stock.';
  if (code === 'FREE_STOW_UNDER_RECOUNT') return 'This stock is being counted. Finish the count first.';
  if (code === 'FREE_STOW_PROTECTED_CUSTODY') return 'This stock is on hold. Check its open issue.';
  if (code === 'LOCATION_CAPACITY_EXCEEDED') return 'The new location has no space for this stock.';
  if (code === 'FREE_STOW_IDENTITY_AMBIGUOUS') return 'Barcode matches more than one item. Scan a unique product or unit label.';
  if (code === 'FREE_STOW_LEGACY_SCAN_DISABLED') return 'Scan the product’s LSP label or a unit label.';
  if (['FREE_STOW_CUSTODY_CHANGED', 'FREE_STOW_COHORT_CHANGED', 'FREE_STOW_IDENTITY_CHANGED'].includes(code)) return 'Stock changed. Start this movement again.';
  if (code === 'FREE_STOW_AGGREGATE_IDENTITY_UNPROVEN')
    return 'We cannot verify the individual items in this bin. Scan the unit label if available, or ask your manager to review the stock.';
  if (code === 'FREE_STOW_AGGREGATE_COUNT_UNPROVEN')
    return 'The quantity in this bin has not been verified. Ask your manager to check the stock.';
  if (code === 'FREE_STOW_STOCK_INCONSISTENT')
    return 'The stock records do not match. Ask your manager to check this location.';
  if (code === 'FREE_STOW_SOURCE_CUSTODY_UNPROVEN')
    return 'This item is not verified at the selected location. Check its current location.';
  if (code === 'FREE_STOW_DISABLED') return 'New movements are unavailable.';
  if (status === 404 || status === 400) return locationStage ? 'Location not recognized. Scan a location label.' : 'Product not found. Scan a product barcode or unit label.';
  if (status === 409) return locationStage ? 'This location cannot be used. Scan another location.' : 'We cannot verify this movement. Check the item and its current location or ask your manager for help.';
  if (error instanceof Error && ['Scan the individual unit label.', 'Location already selected. Scan a product.', 'Stock changed. Start this movement again.'].includes(error.message)) return error.message;
  return 'Could not verify this scan. Try again.';
}
interface Props { recovery: FreeStowRecovery; onExit: () => void; suspended?: boolean; floorZones?: WarehouseZone[] }
export default function FreeStowSessionPage(props: Props) { return <Session key={props.recovery.scopeKey} {...props} />; }
function Session({ recovery, onExit, suspended = false, floorZones }: Props) {
  // L1.3 FS-D15/D19/D24: canonical shell map region and exit sheet.
  const theme = useTheme();
  const isDesktop = useMediaQuery(theme.breakpoints.up('md'));
  const [mobileMapOpen, setMobileMapOpen] = useState(false);
  const [exitOpen, setExitOpen] = useState(false);
  const [source, setSource] = useState(''), [destination, setDestination] = useState('');
  const [scan, setScan] = useState(''), [busy, setBusy] = useState(false), [pending, setPending] = useState(false);
  const [error, setError] = useState(''), [confirmed, setConfirmed] = useState(0);
  const [quantity, setQuantity] = useState(0), [productScan, setProductScan] = useState(''), [confirmedUnits, setConfirmedUnits] = useState(0);
  const [locationScans, setLocationScans] = useState<string[]>([]), [unitLabelRequired, setUnitLabelRequired] = useState(false), [success, setSuccess] = useState(false);
  const [quantityConfirmed, setQuantityConfirmed] = useState(false);
  const [product, setProduct] = useState<FreeStowPreview | null>(null);
  const guard = useRef(false), mounted = useRef(true), input = useRef<HTMLInputElement>(null);
  const observed = useRef<PendingFreeStow | null>(null);
  const closed = useRef<PendingFreeStow | null>(null);
  const same = (a:PendingFreeStow|null,b:PendingFreeStow|null) =>
    JSON.stringify(a) === JSON.stringify(b);
  const automatic = Boolean(recovery.resolve);
  const connectionRef = useRef(automatic && !navigator.onLine);
  const connectionEpoch = useRef(0);
  const [connectionPaused,setConnectionPaused] = useState(connectionRef.current);

  const pauseConnection = () => {
    connectionEpoch.current++;
    connectionRef.current = true;
    setConnectionPaused(true);
  };

  const connectionLost = (e:unknown) => {
    const err = e as {isAxiosError?:boolean;response?:unknown;code?:string};
    return automatic && (!navigator.onLine ||
      (err?.isAxiosError === true && !err.response
        && err.code !== 'ERR_CANCELED'));
  };

  useEffect(() => {
    if (!automatic) return;
    const offline = () => pauseConnection();
    window.addEventListener('offline',offline);
    if (!navigator.onLine) offline();
    return () => window.removeEventListener('offline',offline);
  },[automatic]);
  const refresh = () => {
    try {
      const durable = recovery.read();

      if (!automatic) {
        setPending(Boolean(durable));
        return;
      }

      if (durable && same(durable,closed.current)) return;

      if (durable) {
        observed.current = durable;
        closed.current = null;
        setPending(true);
        setSuccess(false);
      } else if (observed.current) {
        // Absence is not evidence that the operation committed.
        closed.current = null;
        setPending(true);
      }
    } catch {
      setPending(true);
      setError('Browser recovery is unavailable. Do not repeat a movement.');
    }
  };
  useEffect(() => {
    mounted.current = true; refresh();
    window.addEventListener('focus', refresh); window.addEventListener('storage', refresh);
    return () => { mounted.current = false; window.removeEventListener('focus', refresh); window.removeEventListener('storage', refresh); };
  }, [recovery]);
  useEffect(() => { if (!exitOpen && !busy && !pending && !connectionPaused && !suspended && recovery.writesEnabled) input.current?.focus(); }, [exitOpen, mobileMapOpen, busy, pending, connectionPaused, suspended, source, destination, productScan, quantityConfirmed, product, success, recovery.writesEnabled]);
  const fail = (e: unknown, attempted = false) => {
    if (!mounted.current) return;
    let unresolved = false;
    try {
      const durable = recovery.read();
      if (durable) observed.current = durable;
      unresolved = Boolean(durable || (automatic && observed.current));
      if (unresolved) closed.current = null;
    } catch { unresolved = true; }
    setPending(unresolved);
    setError(unresolved || attempted
      ? automatic ? 'Movement not confirmed. Verifying its outcome.' : 'Movement not confirmed. Check its outcome before trying again.'
      : scanError(e, !source || Boolean(product)));
    if (!unresolved && !attempted && unitLabelErrors.has(responseCode(e) ?? '')) setUnitLabelRequired(true);
  };
  const label = !source ? 'Scan current location' : product ? 'Scan new location' : unitLabelRequired ? 'Scan unit label' : 'Scan product';
  const question = !source ? 'Where is the stock now?' : !product ? 'What are you moving?' : productScan && !quantityConfirmed ? 'How many are you moving?' : 'Where is it going?';
  const quantityValid = Number.isInteger(quantity) && quantity > 0 && quantity <= 2147483647 && quantity <= Number(product?.quantity_max)
    && (!product?.quantity_required || quantity === product.quantity_required);
  const confirmQuantity = () => {
    if (guard.current || connectionRef.current || (automatic && !navigator.onLine) || suspended || pending || !recovery.writesEnabled || !quantityValid) return;
    setQuantityConfirmed(true); setError('');
  };
  const submit = async () => {
    if (automatic && !navigator.onLine) { pauseConnection(); return; }
    if (connectionRef.current || guard.current || suspended || pending || success || (productScan && !quantityConfirmed) || !recovery.writesEnabled) return;
    const value = scan.trim(); if (!value) return;
    guard.current = true; setBusy(true); setScan(''); setError('');
    let attempted = false;
    const epoch = connectionEpoch.current;
    const requireConnection = () => {
      if (automatic && (!navigator.onLine || connectionRef.current || connectionEpoch.current !== epoch)) {
        pauseConnection();
        throw new Error('Connection interrupted.');
      }
    };
    try {
      requireConnection();
      const durable = recovery.read();
      if ((durable && !same(durable,closed.current)) || (!durable && closed.current)) {
        if (durable) observed.current = durable;
        closed.current = null;
        setPending(true);
        return;
      }
      const replacement = closed.current ?? undefined;
      if (!source) {
        const r = await recovery.preview({ source_scan: value });
        requireConnection();
        if (mounted.current) { setSource(r.source_location); setLocationScans([value, r.source_location]); }
      } else if (!product) {
        if (locationScans.includes(value) || (floorZones ?? []).some(zone => zone.active && (zone.location_code === value || zone.barcode === value))) throw new Error('Location already selected. Scan a product.');
        if (value.startsWith('LSU-')) {
          if (!/^LSU-[A-Za-z0-9-]{1,16}$/.test(value)) throw new Error('Scan the individual unit label.');
          const r = await recovery.preview({ source_scan: source, lasyncro_unit_id: value });
          requireConnection();
          if (r.source_location !== source || r.lasyncro_unit_id !== value || !r.variant_id || !r.custody_version) throw new Error('Custody could not be verified.');
          if (mounted.current) { setProduct(r); setQuantity(1); setQuantityConfirmed(true); }
        } else {
          let r: FreeStowPreview;
          try { r = await recovery.preview({ source_scan: source, product_scan: value }); requireConnection(); }
          catch (e) {
            if (connectionLost(e) || connectionRef.current) throw e;
            if (responseStatus(e) === 404) {
              let recognized = false;
              try { recognized = Boolean((await recovery.preview({ source_scan: value })).source_location); }
              catch (locationError) { if (connectionLost(locationError) || [401, 403].includes(responseStatus(locationError) ?? 0)) throw locationError; }
              requireConnection();
              if (recognized) throw new Error('Location already selected. Scan a product.');
            }
            throw e;
          }
          if (!['aggregate_counted', 'whole_cohort'].includes(r.representation ?? '') || !r.variant_id || !/^[0-9a-f-]{36}$/.test(r.variant_id)
            || !/^[0-9a-f]{64}$/.test(r.source_custody_version ?? '') || r.source_location !== source || r.destination_location
            || !Number.isInteger(r.quantity_max) || Number(r.quantity_max) < 1 || Number(r.quantity_max) > 2147483647
            || (r.representation === 'whole_cohort' && r.quantity_required !== r.quantity_max)) throw new Error('Quantity custody could not be verified.');
          if (mounted.current) { setProduct(r); setProductScan(value); setQuantity(0); setQuantityConfirmed(false); }
        }
      } else {
        // The final valid destination scan expresses intent. Never adopt a new
        // product or cohort from this revalidation; retain the verified choice.
        const r = await recovery.preview({ source_scan: source, destination_scan: value,
          ...(productScan ? { product_scan: productScan } : { lasyncro_unit_id: product.lasyncro_unit_id }) });
        if (!mounted.current) return;
        requireConnection();
        if (!r.destination_location || r.destination_location === source || r.source_location !== source
          || r.variant_id !== product.variant_id || !r.custody_version) throw new Error('Stock changed. Start this movement again.');
        if (productScan) {
          if (r.representation !== product.representation || r.source_custody_version !== product.source_custody_version
            || !quantityValid || quantity > Number(r.quantity_max) || (r.quantity_required != null && quantity !== r.quantity_required)) throw new Error('Stock changed. Start this movement again.');
        } else if (r.lasyncro_unit_id !== product.lasyncro_unit_id || r.custody_version !== product.custody_version) throw new Error('Stock changed. Start this movement again.');
        setDestination(r.destination_location);
        requireConnection();
        attempted = true;
        const intent:FreeStowIntent = productScan
          ? {mode:'quantity',representation:product.representation!,source_scan:source,
             destination_scan:r.destination_location,product_scan:productScan,
             variant_id:product.variant_id!,quantity,custody_version:r.custody_version}
          : {source_scan:source,destination_scan:r.destination_location,
             lasyncro_unit_id:product.lasyncro_unit_id!,custody_version:product.custody_version!};

        if (automatic) {
          await recovery.submit(intent,replacement,p => { observed.current = p; });
        } else {
          await recovery.submit(intent);
        }

        if (mounted.current) {
          observed.current = null;
          closed.current = null;
          setPending(false);
          setConfirmed(n => n + 1);
          setConfirmedUnits(n => n + quantity);
          setSuccess(true);
          setUnitLabelRequired(false);
          refresh();
        }
      }
    } catch (e) {
      if (mounted.current && (connectionLost(e) || connectionRef.current)) {
        pauseConnection();
        if (!attempted) setScan(value);
        try {
          const durable = recovery.read();
          if (durable) observed.current = durable;
          const unresolved = Boolean(durable || observed.current);
          if (unresolved) closed.current = null;
          setPending(unresolved);
          if (!unresolved && attempted) {
            setScan(value);
            setDestination('');
          }
        } catch { setPending(true); }
      } else {
        fail(e, attempted);
      }
    }
    finally { guard.current = false; if (mounted.current) setBusy(false); }
  };
  const resetLocations = () => { setSource(''); setDestination(''); setLocationScans([]); setProduct(null); setProductScan(''); setQuantity(0); setQuantityConfirmed(false); setScan(''); setError(''); setSuccess(false); setUnitLabelRequired(false); };

  const recover = async () => {
    if (!recovery.resolve || guard.current || suspended || !navigator.onLine) return;
    guard.current = true;
    setBusy(true);
    const epoch = connectionEpoch.current;

    const stillConnected = () =>
      mounted.current && navigator.onLine && epoch === connectionEpoch.current;

    const adoptClosed = (p:PendingFreeStow) => {
      const durable = recovery.read();
      if (durable && !same(durable,p)) {
        observed.current = durable;
        closed.current = null;
        setPending(true);
        return false;
      }
      observed.current = p;
      closed.current = p;
      return true;
    };

    let terminal:PendingFreeStow|null = null;

    try {
      const durable = recovery.read();
      if (durable) observed.current = durable;

      if (!observed.current) {
        if (!recovery.probeConnection) return;
        await recovery.probeConnection();
        if (!stillConnected() || recovery.read()) return;
        // No known identity: refresh to a neutral stage, never report success.
        resetLocations();
        setPending(false);
        return;
      }

      const outcome = await recovery.resolve({observed:observed.current});
      if (!mounted.current) return;

      if (outcome.status === 'recorded') {
        observed.current = null;
        closed.current = null;
        resetLocations();
        setSource(outcome.pending.body.source_scan);
        setDestination(outcome.pending.body.destination_scan);
        setConfirmed(n => n + 1);
        setConfirmedUnits(n => n + outcome.quantity);
        setSuccess(true);
        setPending(false);
        refresh();
        return;
      }

      if (!stillConnected()) return;

      const remaining = recovery.read();

      if (!same(remaining,outcome.pending)) {
        observed.current = remaining;
        closed.current = null;
        if (!remaining) resetLocations();
        setPending(Boolean(remaining));
        return;
      }

      terminal = outcome.pending;
      observed.current = terminal;
      if (!stillConnected()) return;

      if (!recovery.writesEnabled) {
        setError('Previous movement was not recorded. New movements are unavailable.');
        return;
      }

      const p = terminal;
      const b = p.body;
      const identity = p.version === 2
        ? {product_scan:p.body.product_scan}
        : {lasyncro_unit_id:p.body.lasyncro_unit_id};

      const proof = await recovery.preview({source_scan:b.source_scan,...identity});
      if (!stillConnected()) return;

      const destinationProof = await recovery.preview({
        source_scan:b.source_scan,destination_scan:b.destination_scan,...identity
      });
      if (!stillConnected()) return;

      const common = proof.source_location === b.source_scan
        && destinationProof.source_location === b.source_scan
        && destinationProof.destination_location === b.destination_scan
        && !!proof.variant_id
        && proof.variant_id === destinationProof.variant_id
        && destinationProof.custody_version === b.custody_version;

      const valid = common && (p.version === 2
        ? proof.variant_id === p.body.variant_id
          && proof.representation === p.body.representation
          && destinationProof.representation === p.body.representation
          && /^[0-9a-f]{64}$/.test(proof.source_custody_version ?? '')
          && proof.source_custody_version === destinationProof.source_custody_version
          && Number.isInteger(proof.quantity_max)
          && Number.isInteger(destinationProof.quantity_max)
          && p.body.quantity <= Number(proof.quantity_max)
          && p.body.quantity <= Number(destinationProof.quantity_max)
          && (p.body.representation !== 'whole_cohort'
            || (p.body.quantity === proof.quantity_required
              && p.body.quantity === destinationProof.quantity_required))
        : proof.lasyncro_unit_id === p.body.lasyncro_unit_id
          && destinationProof.lasyncro_unit_id === p.body.lasyncro_unit_id
          && proof.custody_version === b.custody_version);

      if (!adoptClosed(p)) return;

      if (!valid) {
        resetLocations();
        setPending(false);
        setError('Stock changed. Start this movement again.');
        return;
      }

      setSource(b.source_scan);
      setDestination('');
      setLocationScans([b.source_scan]);
      setProduct(proof);
      setProductScan(p.version === 2 ? p.body.product_scan : '');
      setQuantity(p.version === 2 ? p.body.quantity : 1);
      setQuantityConfirmed(true);
      setScan(b.destination_scan);
      setSuccess(false);
      setUnitLabelRequired(false);
      setPending(false);
      setError('Movement was not recorded. Confirm the destination again.');
    } catch(e) {
      if (!mounted.current) return;

      if (connectionLost(e)) pauseConnection();

      if (terminal && stillConnected() && [400,404,409].includes(responseStatus(e) ?? 0)) {
        try {
          if (adoptClosed(terminal)) {
            resetLocations();
            setPending(false);
            setError('Stock changed. Start this movement again.');
            return;
          }
        } catch { /* unavailable storage remains fenced */ }
      }

      setPending(true);
      setError('Confirmation remains pending. Do not repeat the movement.');
    } finally {
      guard.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const resumeConnection = async () => {
    if (!connectionRef.current || guard.current || suspended
      || !navigator.onLine || !recovery.probeConnection) return;
    guard.current = true;
    setBusy(true);
    const epoch = connectionEpoch.current;
    try {
      await recovery.probeConnection();
      if (!mounted.current || !navigator.onLine || connectionEpoch.current !== epoch) return;
      refresh();
      connectionRef.current = false;
      setConnectionPaused(false);
      setError('');
    } catch {
      // A browser online event alone is not authoritative connectivity proof.
    } finally {
      guard.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const recoverRef = useRef(recover);
  recoverRef.current = recover;
  const resumeRef = useRef(resumeConnection);
  resumeRef.current = resumeConnection;
  useEffect(() => {
    if (!automatic || (!pending && !connectionPaused) || suspended) return;
    const probe = () => {
      if (pending) void recoverRef.current();
      else void resumeRef.current();
    };
    probe();
    window.addEventListener('online', probe);
    const timer = window.setInterval(probe, 5000);
    return () => {
      window.removeEventListener('online', probe);
      window.clearInterval(timer);
    };
  }, [automatic, pending, connectionPaused, suspended]);

  const check = async () => {
    if (guard.current || suspended) return;
    guard.current = true; setBusy(true); setError(''); setSuccess(false);
    try { const confirmed = await recovery.check(); if (mounted.current) { setConfirmed(n => n + 1); setConfirmedUnits(n => n + (confirmed ? confirmed.quantity : 1)); setSuccess(true); setUnitLabelRequired(false); refresh(); } }
    catch { if (mounted.current) setError('Confirmation remains pending. Do not repeat the movement.'); }
    finally { guard.current = false; if (mounted.current) setBusy(false); }
  };
  if (suspended) return null;
  const stage = success ? 3 : !source ? 0 : !product || (productScan && !quantityConfirmed) ? 1 : 2;
  // FS-D09: only a placed floor (never the bootstrapped root, unplaced bins
  // or unresolved geometry) earns a map — same rule as task-based Stow.
  const showMap = hasPlacedFloor(floorZones);
  const desktopMapLayout = showMap && isDesktop;
  const address = (code: string) => (floorZones ? formatLocationAddress(code, floorZones) : code);
  const mapCode = destination || source || null;
  const mapCodeOnMap = isLocationOnMap(mapCode, floorZones ?? []);
  const mapRegion = showMap && (isDesktop || mobileMapOpen) ? <StowFloorMap zones={floorZones ?? []} regionId="free-stow-warehouse-map"
    destinationCode={mapCode} destinationConfirmed={Boolean(destination && success)} destinationOnMap={mapCodeOnMap} placements={[]}
    status={!mapCode ? undefined : mapCodeOnMap
      ? `${destination ? 'New location' : 'Current location'} ${address(mapCode)} is highlighted on the map.`
      : `${mapCode} is not placed on this map. Follow its location label.`} /> : null;
  // A5: Exit always presents the canonical task-based Stow exit sheet; copy states the consequence.
  const inProgress = pending || (Boolean(source) && !success);
  const leave = () => { setExitOpen(false); onExit(); };
  return <ExecutionSessionShell workflowLabel="FREE STOW" workflowAsHeading testId="free-stow-session" backAriaLabel="Exit Free Stow"
      sourceLabel="Move stock between locations" positionLabel=""
      progressLabel={`Movements: ${confirmed}`} bars={Array.from({ length: Math.min(confirmed, 12) }, () => 'done' as const)}
      onExit={() => { if (busy) return; setExitOpen(true); }} exitDisabled={busy}
      map={mapRegion} desktopMapLayout={desktopMapLayout}
      footer={showMap && !isDesktop ? <ReceiveFooterButton onClick={() => setMobileMapOpen(o => !o)}
        aria-expanded={mobileMapOpen} aria-controls="free-stow-warehouse-map">{mobileMapOpen ? 'Hide map' : 'Show map'}</ReceiveFooterButton> : undefined}
      overlay={<ReceiveExitSheet open={exitOpen} eyebrow="Leave Free Stow"
        title={pending ? 'Confirmation is' : inProgress ? 'This movement is' : 'No movement is'}
        accent={pending ? 'pending.' : inProgress ? 'not finished.' : 'in progress.'}
        body={pending
          ? 'This movement is still being confirmed. Its record stays on this device: reopen Free Stow to check the outcome before moving this stock again.'
          : inProgress
            ? 'Movements already confirmed stay recorded. The movement you started is not saved and will be discarded.'
            : 'Movements already confirmed stay recorded. Nothing else changes when you leave.'}
        onDismiss={() => setExitOpen(false)}>
        <ReceiveCta onClick={() => setExitOpen(false)}>Keep moving</ReceiveCta>
        <ReceiveCta tier="secondary" onClick={leave}>Leave Free Stow</ReceiveCta>
      </ReceiveExitSheet>}>
        <Box sx={{ display: 'grid', gap: { xs: 2, sm: 3 }, minWidth: 0, width: '100%' }}>
          <Box component="ol" aria-label="Movement steps" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 1 }}>
            {['Current location', 'Product', 'New location'].map((name, index) => <Box component="li" key={name} aria-current={!pending && !connectionPaused && index === stage ? 'step' : undefined}
              sx={{ borderTop: '3px solid', borderColor: index < stage ? 'var(--good-ink)' : index === stage ? 'var(--accent)' : 'var(--rule)', pt: 1, fontSize: { xs: 11, sm: 13 }, fontWeight: index === stage ? 600 : 400, color: index < stage ? 'var(--good-ink)' : index === stage ? 'var(--accent-text)' : 'var(--ink-3)' }}>{name}</Box>)}
          </Box>
          {(source || destination) && <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 1 }}>
            {source && <Typography sx={{ p: 1.5, borderRadius: 2, bgcolor: 'var(--bg-2)', borderLeft: '3px solid var(--good-ink)', overflowWrap: 'anywhere' }}>Current location: {address(source)}</Typography>}
            {destination && <Typography sx={{ p: 1.5, borderRadius: 2, bgcolor: success ? 'var(--good-bg, var(--bg-2))' : 'var(--bg-2)', borderLeft: success ? '3px solid var(--good-ink)' : '3px solid var(--accent)', overflowWrap: 'anywhere' }}>New location: {address(destination)}</Typography>}
          </Box>}
          {source && destination && <Typography aria-label="Movement direction" sx={{ fontWeight: 600 }}>{address(source)} → {address(destination)}</Typography>}
          <Typography component="h1" sx={{ fontSize: { xs: 23, sm: 28 }, fontWeight: 500, lineHeight: 1.2 }}>{connectionPaused ? (navigator.onLine ? 'Verifying connection' : 'Waiting for connection') : pending ? automatic ? 'Verifying movement' : 'Movement confirmation pending' : success ? 'Stock moved' : question}</Typography>
          {error && !connectionPaused && <Alert severity="warning" role="alert">{error}</Alert>}
          {success && !connectionPaused && <Alert severity="success" role="status">Movement confirmed</Alert>}
          {connectionPaused
            ? <Typography role="status">Scanning paused. Your current movement is preserved.</Typography>
            : pending ? automatic
            ? (!error && <Typography role="status">Scanning paused while the movement is verified.</Typography>)
            : <Button variant="outlined" onClick={() => void check()} disabled={busy}>Check movement outcome</Button>
            : success ? <Button variant="contained" onClick={resetLocations}>Move another product</Button>
            : productScan && !quantityConfirmed ? <Box sx={{ display: 'grid', gap: 2 }}>
                <TextField inputRef={input} type="number" label="Quantity to move" value={quantity} disabled={busy || !recovery.writesEnabled}
                  inputProps={{ min: 0, max: product?.quantity_max, step: 1 }} helperText={product?.quantity_required ? `Move all ${product.quantity_required} units together.` : `Up to ${product?.quantity_max} units.`} onChange={e => setQuantity(Number(e.target.value))} />
                <Button variant="contained" disabled={busy || !quantityValid || !recovery.writesEnabled} onClick={() => void confirmQuantity()}
                  sx={{ bgcolor: 'var(--accent)', color: 'var(--accent-ink)', minHeight: 48, '&:hover': { bgcolor: 'var(--accent-text)' } }}>Confirm quantity</Button>
              </Box>
            : recovery.writesEnabled ? <Box sx={{ display: 'grid', gap: 1 }}>
                <ScannerField inputRef={input} ariaLabel={label} placeholder={label} value={scan} disabled={busy}
                  loading={busy} error={Boolean(error)} onChange={setScan} onSubmit={() => { void submit(); }} />
                {source && !product && <Typography sx={{ fontSize: 12, color: 'var(--ink-3)' }}>
                  {unitLabelRequired ? 'Use the label on the individual unit.' : 'Product barcode, SKU, LSP or unit label.'}
                </Typography>}
              </Box>
              : <Alert severity="info">New movements are unavailable.</Alert>}
          {product && <ScanProductCard stage="units" productTitle={product.product_title || 'Product'} imageUrl={product.image_url}
            variantTitle={product.variant_title} sku={product.sku} scanUnitId={product.lasyncro_unit_id} quantity={productScan ? quantity : 1} />}
          <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 1, borderTop: '1px solid var(--rule)', pt: 1.5 }}>
            <Typography role="status" sx={{ color: 'var(--ink-2)', fontSize: 13 }}>Units moved: {confirmedUnits}</Typography>
            {!pending && !success && !connectionPaused && <Button disabled={busy} onClick={resetLocations} sx={{ color: 'var(--ink-3)', minHeight: 44 }}>Change locations</Button>}
          </Box>
        </Box>
    </ExecutionSessionShell>;
}
