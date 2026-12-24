import { orderReference } from '@lasyncro/shared';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, Box, Button, CircularProgress, Typography } from '@mui/material';
import { Package } from 'lucide-react';
import { EntityDetailModal } from '@lasyncro/shared/ui';
import { ScannerField } from './ScannerField.js';

export interface ScanInfoStock {
  state: 'positive' | 'confirmed_zero' | 'unknown' | 'inconsistent';
  quantity: number | null;
  locations: { location_code: string; quantity: number; state?: ScanInfoStock['state'] }[];
}
interface ProductInfo {
  variant_id: string; product_name: string | null; variant: string | null;
  image_url: string | null; sku: string | null; barcode: string | null;
}
/** Exact physical unit. Receive/order custody only from the Quick Scan opt-in. */
export interface ScanInfoUnit {
  identity: string; status: string; location_code: string | null;
  receive?: { receive_job_id: string; status: string } | null;
  order?: { lasyncro_order_id: string; external_order_id: string | null; external_order_name?: string | null; pick_batch_id: string } | null;
}
export type ScanUnitAction = { type: 'stow'; task_id: string } | { type: 'pack'; batch_id: string; order_id: string };
export type ScanInfoMatch =
  | (ProductInfo & { kind: 'product'; stock: ScanInfoStock })
  | (ProductInfo & { kind: 'lsu'; lsu: ScanInfoUnit; action?: ScanUnitAction | null })
  | { kind: 'location'; location_code: string; contents: (ProductInfo & { stock: ScanInfoStock })[] }
  | { kind: 'order'; lasyncro_order_id: string; external_order_id: string | null; external_order_name?: string | null; via: 'invoice' | 'external_order'; wms_barcode: string | null; fulfillment_status: string | null };
export interface ScanInfoResponse { status: 'found' | 'ambiguous' | 'not_found'; matches: ScanInfoMatch[] }
/**
 * Canonical entity presentation supplied by the host (modules cannot import
 * app pages): Product/LSU -> Variant detail, Order -> Order detail. Return
 * null to use this module's own view. 'readOnly' = Scan Info (no edits or
 * consequential actions); 'action' = Quick Scan.
 */
export type ScanEntityRenderer = (match: ScanInfoMatch, mode: 'action' | 'readOnly') => ReactNode | null;
export interface ScanInfoDialogProps {
  open: boolean; onClose: () => void; suspended?: boolean;
  contextKey: string; isContextCurrent: () => boolean;
  lookup: (scan: string) => Promise<ScanInfoResponse>;
  renderEntity?: ScanEntityRenderer;
  /** L1.3 FS-D13: Back returns to the Free Scan launcher (global entry only). */
  onBack?: () => void;
}

export function ProductImage({ src, name }: { src: string | null; name: string }) {
  const [broken, setBroken] = useState(false);
  useLayoutEffect(() => setBroken(false), [src]);
  return <Box sx={{ width: 80, height: 80, display: 'grid', placeItems: 'center', bgcolor: 'var(--bg-2)', borderRadius: '12px', flexShrink: 0 }}>
    {src && !broken
      ? <Box component="img" src={src} alt={name} onError={() => setBroken(true)} sx={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
      : <Box role="img" aria-label="Product image unavailable"><Package size={22} aria-hidden="true" /></Box>}
  </Box>;
}
function ProductIdentity({ product }: { product: ProductInfo }) {
  return <Box sx={{ display: 'flex', gap: 2, alignItems: 'center' }}>
    <ProductImage src={product.image_url} name={product.product_name ?? 'Product'} />
    <Box><Typography>{product.product_name ?? 'Product name unavailable'}</Typography>
      {product.variant && product.variant !== 'Default Title' && <Typography>{product.variant}</Typography>}
      <Typography>SKU: {product.sku ?? 'Not assigned'} · Barcode: {product.barcode ?? 'Not assigned'}</Typography>
    </Box>
  </Box>;
}
function StockInfo({ stock }: { stock: ScanInfoStock }) {
  return <Box>
    {stock.state === 'unknown' ? <Alert severity="info">Physical quantity unknown.</Alert>
      : stock.state === 'inconsistent' ? <Alert severity="warning">Recorded inventory is inconsistent. Quantity is not confirmed.</Alert>
        : <Typography>Recorded physical quantity: {stock.quantity}{stock.state === 'confirmed_zero' ? ' (confirmed zero)' : ''}</Typography>}
    {stock.locations.map(row => <Typography key={row.location_code}>
      Recorded stock location: {row.location_code || 'Unknown'} · {row.state === 'unknown' ? 'Quantity unknown' : `${row.quantity} units`}
      {row.state === 'inconsistent' ? ' · inconsistent' : ''}
    </Typography>)}
  </Box>;
}
/** Canonical location detail (recorded contents with stock certainty). */
export function ScanLocationDetail({ match }: { match: Extract<ScanInfoMatch, { kind: 'location' }> }) {
  return <Box>
    <Typography>Recorded location: {match.location_code}</Typography>
    {match.contents.length === 0 && <Alert severity="info">No recorded contents. Physical quantity is unknown.</Alert>}
    {match.contents.map(product => <Box key={product.variant_id} sx={{ mt: 2 }}><ProductIdentity product={product} /><StockInfo stock={product.stock} /></Box>)}
  </Box>;
}
function Result({ match }: { match: ScanInfoMatch }) {
  if (match.kind === 'location') return <ScanLocationDetail match={match} />;
  if (match.kind === 'order') return <Typography>Order {orderReference(match.external_order_name, match.external_order_id, match.lasyncro_order_id)}</Typography>;
  return <Box><ProductIdentity product={match} />
    {match.kind === 'product' ? <StockInfo stock={match.stock} /> : <Box>
      <Typography>Exact LSU: {match.lsu.identity}</Typography>
      <Typography>Recorded LSU status: {match.lsu.status}</Typography>
      <Typography>Recorded current location: {match.lsu.location_code ?? 'Unknown'}</Typography>
    </Box>}
  </Box>;
}

export function scanMatchKindLabel(match: ScanInfoMatch): string {
  return match.kind === 'product' ? 'Product / variant' : match.kind === 'lsu' ? 'Exact LSU'
    : match.kind === 'order' ? (match.via === 'invoice' ? 'Order (invoice)' : 'Order') : 'Warehouse location';
}
export function scanMatchName(match: ScanInfoMatch): string {
  if (match.kind === 'location') return match.location_code;
  if (match.kind === 'order') return `Order ${orderReference(match.external_order_name, match.external_order_id, match.lasyncro_order_id)}`;
  const name = match.product_name ?? 'Product';
  const variant = match.variant && match.variant !== 'Default Title' ? ` · ${match.variant}` : '';
  return match.kind === 'lsu' ? `${match.lsu.identity} · ${name}${variant}` : `${name}${variant}`;
}

/**
 * The ONE scan entity presentation shared by Quick Scan and Scan Info.
 * Several matches -> explicit selection (never auto-chosen); one match ->
 * the canonical entity detail.
 */
export function ScanEntityPresentation({ result, selected, onSelect, renderEntity, mode }: {
  result: ScanInfoResponse; selected: number | null; onSelect: (index: number | null) => void;
  renderEntity?: ScanEntityRenderer; mode: 'action' | 'readOnly';
}) {
  if (result.status === 'not_found' || result.matches.length === 0) return <Typography role="status">Identifier not found.</Typography>;
  const index = result.matches.length === 1 ? 0 : selected;
  if (index == null || !result.matches[index]) {
    return <Box>
      <Alert severity="warning">Multiple matches. Choose the one you scanned.</Alert>
      <Box role="list" aria-label="Scan matches" sx={{ display: 'grid', gap: 1, mt: 2 }}>
        {result.matches.map((match, i) => <Box key={`${match.kind}:${i}`} role="listitem">
          <Button fullWidth variant="outlined" onClick={() => onSelect(i)}
            sx={{ justifyContent: 'flex-start', textTransform: 'none', textAlign: 'left' }}>
            {scanMatchKindLabel(match)}: {scanMatchName(match)}
          </Button>
        </Box>)}
      </Box>
    </Box>;
  }
  const match = result.matches[index];
  const canonical = match.kind === 'location' ? null : renderEntity?.(match, mode) ?? null;
  return <Box>
    {result.matches.length > 1 && <Button onClick={() => onSelect(null)} sx={{ textTransform: 'none', mb: 1 }}>Back to {result.matches.length} matches</Button>}
    <Typography variant="subtitle2">{scanMatchKindLabel(match)}</Typography>
    {canonical ?? <Result match={match} />}
  </Box>;
}

export default function ScanInfoDialog(props: ScanInfoDialogProps) {
  // Each entry/context owns a separate request lifetime; suspension preserves it.
  return props.open ? <ScanInfoSession key={props.contextKey} {...props} /> : null;
}
function ScanInfoSession({ lookup, onClose, suspended = false, isContextCurrent, renderEntity, onBack }: ScanInfoDialogProps) {
  const [value, setValue] = useState('');
  const [selected, setSelected] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ScanInfoResponse | null>(null);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const focusBoundary = useRef<HTMLDivElement>(null);
  const alive = useRef(true);
  const epoch = useRef(0);
  const pending = useRef(false);
  const interruptedScan = useRef<string | null>(null);
  const [waiting, setWaiting] = useState(!navigator.onLine);
  const waitingRef = useRef(!navigator.onLine);
  const focusOwner = useRef<'scanner' | 'close'>('scanner');
  const restoreFocus = () => {
    if (focusOwner.current === 'scanner') input.current?.focus();
    else input.current?.closest('[role="dialog"]')?.querySelector<HTMLButtonElement>('button[aria-label="Close"]')?.focus();
  };
  useLayoutEffect(() => { alive.current = true; return () => { alive.current = false; epoch.current++; pending.current = false; }; }, []);
  useEffect(() => {
    if (suspended) {
      const active = document.activeElement;
      if (input.current?.closest('[role="dialog"]')?.contains(active)) {
        input.current?.blur();
        // Disabled inputs may ignore blur; withdraw focus without taking it
        // from an already-focused Console control.
        if (document.activeElement === active) focusBoundary.current?.focus({ preventScroll: true });
      }
    } else if (!busy && !waiting) restoreFocus();
  }, [suspended, busy, waiting]);
  const close = () => { epoch.current++; pending.current = false; alive.current = false; onClose(); };
  // S8.1 B3 — an active scanner surface is not dismissed by a stray pointer
  // press outside it (e.g. on the topnav Free Scan trigger behind the
  // backdrop). Close and Escape still close it.
  const closeUnlessBackdrop = (_event?: unknown, reason?: string) => { if (reason !== 'backdropClick') close(); };
  const pauseLookup = () => {
    epoch.current++;
    pending.current = false;
    waitingRef.current = true;
    setWaiting(true);
    setBusy(false);
  };

  const runLookup = async (scan: string) => {
    if (suspended || pending.current || !alive.current
        || !isContextCurrent() || !navigator.onLine) return;

    const request = ++epoch.current;
    const current = () => alive.current
      && request === epoch.current && isContextCurrent();

    interruptedScan.current = scan;
    pending.current = true;
    waitingRef.current = false;
    setWaiting(false);
    setBusy(true);
    setResult(null);
    setSelected(null);
    setError('');

    try {
      const response = await lookup(scan);
      if (!current()) return;
      if (!navigator.onLine) {
        pauseLookup();
        return;
      }
      interruptedScan.current = null;
      setResult(response);
    } catch (err) {
      if (!current()) return;

      const status = (err as { response?: { status?: number } })?.response?.status;
      const code = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;

      if (!navigator.onLine || !status) {
        pauseLookup();
        return;
      }

      interruptedScan.current = null;
      setError(status === 401 || status === 403
        ? 'You are not authorized to use Scan Info. Check your access with your shop owner.'
        : code === 'SCAN_INFO_INVALID_IDENTIFIER' || status === 400
          ? 'Invalid identifier. Enter a barcode, SKU, LSU or location.'
          : 'Scan Info is unavailable right now. Please try again.');
    } finally {
      if (current()) {
        pending.current = false;
        setBusy(false);
      }
    }
  };

  const resumeLookup = () => {
    if (suspended || !waitingRef.current || pending.current
        || !alive.current || !isContextCurrent()
        || !navigator.onLine) return;

    if (interruptedScan.current !== null) {
      void runLookup(interruptedScan.current);
    } else {
      waitingRef.current = false;
      setWaiting(false);
    }
  };

  const recoveryHandlers = useRef({ pauseLookup, resumeLookup });
  recoveryHandlers.current = { pauseLookup, resumeLookup };

  useEffect(() => {
    const offline = () => recoveryHandlers.current.pauseLookup();
    const online = () => recoveryHandlers.current.resumeLookup();

    window.addEventListener('offline', offline);
    window.addEventListener('online', online);

    return () => {
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', online);
    };
  }, []);

  useEffect(() => {
    if (!waiting || suspended) return;
    const timer = window.setInterval(
      () => recoveryHandlers.current.resumeLookup(), 5000
    );
    return () => window.clearInterval(timer);
  }, [waiting, suspended]);

  const submit = async () => {
    if (suspended || pending.current || waitingRef.current
        || !alive.current || !isContextCurrent()) return;

    if (!navigator.onLine) {
      pauseLookup();
      return;
    }

    const scan = value.trim();
    if (!scan || scan.length > 255 || /[\u0000-\u001f\u007f]/.test(scan)) {
      setError('Invalid identifier. Enter a barcode, SKU, LSU or location.');
      return;
    }

    setValue('');
    await runLookup(scan);
  };
  return <Box ref={focusBoundary} tabIndex={-1} onFocusCapture={event => {
    const target = event.target as HTMLElement;
    if (suspended) { target.blur(); return; }
    if (target === input.current) focusOwner.current = 'scanner';
    else if (target.closest('button[aria-label="Close"]')) focusOwner.current = 'close';
    else if (target.getAttribute('role') === 'dialog') restoreFocus();
  }}>
    <EntityDetailModal entityId={suspended ? null : 'scan-info'} title="Scan Info" onClose={closeUnlessBackdrop} maxWidth="md"
      parentNavigation={onBack ? { label: 'Free Scan', onNavigate: () => { epoch.current++; pending.current = false; alive.current = false; onBack(); } } : undefined}>
      <ScannerField inputRef={input} allowEmptySubmit ariaLabel="Scan Info barcode" placeholder="Scan item or location"
        value={value} onChange={setValue} onSubmit={() => { void submit(); }} disabled={busy || suspended || waiting}
        loading={busy} error={Boolean(error)} statusLabel={waiting ? 'Waiting for connection' : undefined} />
      {waiting && <Typography role="status" sx={{ mt: 1, fontSize: 12, color: 'var(--ink-3)' }}>Waiting for connection. Scan preserved.</Typography>}
      {busy && <CircularProgress aria-label="Looking up identifier" size={20} sx={{ mt: 2 }} />}
      {error && <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>}
      {result && <Box sx={{ mt: 2 }}>
        <ScanEntityPresentation result={result} selected={selected} onSelect={setSelected} renderEntity={renderEntity} mode="readOnly" />
      </Box>}
    </EntityDetailModal>
  </Box>;
}
