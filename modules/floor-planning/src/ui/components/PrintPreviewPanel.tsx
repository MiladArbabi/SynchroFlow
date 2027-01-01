// modules/floor-planning/src/ui/components/PrintPreviewPanel.tsx

/**
 * PrintPreviewPanel — Barcodes tab right panel.
 *
 * Renders a first-sheet visual preview for any printable code and owns the
 * reviewer-visible print status machine. Data-shape agnostic since
 * SHOP-REV-01m cycle 2: callers map their rows to PrintableLabel and supply
 * their own format list, so the same panel serves both the Locations and
 * Products sub-tabs without forking.
 *
 * SHOP-REVIEW-BARCODE-PRINT-05 — reviewer-safe printing:
 *   - Print sends EVERY selected id (was: first sheet only). The server PDF
 *     paginates; this panel's visual grid stays a "sheet 1 of M" preview and
 *     says so.
 *   - The caller's onBatchPrint returns a PrintSubmitResult. On a browser
 *     fallback the returned Blob is kept in panel state and rendered as
 *     durable "Open printable PDF" / "Download PDF" controls — the basic
 *     browser path never depends on a delayed window.open. A best-effort
 *     auto-open is attempted but its failure cannot strand the reviewer.
 *   - Every branch has a visible status: PREPARING / BROWSER_READY /
 *     QZ_DISPATCHED / ERROR. Console logging is supplemental only.
 *   - Empty selection disables the Print button (the handler keeps a guard).
 *
 * Barcode type is Code128 for all formats.
 *
 * PRINT-02: format geometry here is duplicated server-side in
 * warehouseLabelPdf.SHEET_FORMATS and productLabelPdf.PRODUCT_FORMATS,
 * kept in sync by comment only. Drift means the preview lies about the
 * printed sheet. (Carried DEFER for this issue.)
 */

import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  Box,
  Typography,
  Paper,
  Radio,
  RadioGroup,
  FormControlLabel,
  Button,
  Divider,
  IconButton,
} from '@mui/material';
import { ChevronLeft, ChevronRight, Printer, ExternalLink, Download, CheckCircle2, AlertTriangle } from 'lucide-react';
import JsBarcode from 'jsbarcode';

export interface LabelFormat {
  id: string;
  label: string;
  labelsPerSheet: number;
  columns: number;
  labelWidthMm: number;
  labelHeightMm: number;
  paperSize: 'A4' | '4x6' | '1x2' | 'thermal';
}

/**
 * One printable label, decoupled from any particular row shape.
 *
 * `id` is the batch-print lookup key — location_code for locations,
 * lasyncro_variant_id for products. It is deliberately separate from `code`:
 * httpBatchPrintProductBarcodes looks variants up by id, not by barcode.
 */
export interface PrintableLabel {
  id: string;
  code: string;
  caption: string;
}

/**
 * SHOP-REVIEW-BARCODE-PRINT-05 — why QZ silent dispatch did not happen.
 * Mirrors PrintFallbackReason in apps/frontend/src/utils/qzPrint.ts. Kept as a
 * local type so the module has no dependency on the host app.
 */
export type PrintFallbackReason =
  | 'no_default_printer'
  | 'qz_unavailable'
  | 'qz_failed';

/**
 * Outcome of a caller's batch-print submission. The caller owns the HTTP call
 * and the (optional) QZ dispatch; the panel owns the resulting UI.
 *   dispatched — QZ Tray accepted the job for `printerName`
 *   browser    — a printable PDF exists; render durable Open/Download controls
 *   empty      — server had nothing printable in the selection (400/404)
 *   error      — any other failure; message is already UI-safe if present
 */
export type PrintSubmitResult =
  | { outcome: 'dispatched'; printerName: string }
  | { outcome: 'browser'; blob: Blob; reason: PrintFallbackReason }
  | { outcome: 'empty' }
  /** The map changed after the preview was drawn. No label was generated. */
  | { outcome: 'stale' }
  | { outcome: 'error'; message?: string };

type PrintStatus = 'idle' | 'preparing' | 'browser_ready' | 'qz_dispatched' | 'error';

/** Pixels per mm at 96dpi screen resolution */
const MM_TO_PX = 96 / 25.4;

interface BarcodeSVGProps {
  value: string;
  widthMm: number;
  heightMm: number;
  /** Keeps the bars inside a label drawn at its real proportions. */
  maxHeight?: string;
}

function BarcodeSVG({ value, heightMm, maxHeight }: BarcodeSVGProps) {
  const ref = useRef<SVGSVGElement>(null);

  useEffect(() => {
    if (!ref.current || !value) return;
    try {
      JsBarcode(ref.current, value, {
        format:      'CODE128',
        width:       1.2,
        height:      Math.max(20, heightMm * MM_TO_PX * 0.45),
        // UX-C04: the address is printed beneath the barcode, left-aligned with
        // the first bar — no embedded human-readable text, no preview margin.
        displayValue: false,
        margin:      0,
        background:  'transparent',
      });
    } catch (e) {
      console.warn('[PrintPreviewPanel] JsBarcode failed for value:', value, e);
    }
  }, [value, heightMm]);

  return (
    <svg
      ref={ref}
      preserveAspectRatio="xMinYMid meet"
      style={{ width: '100%', height: 'auto', display: 'block', maxHeight }}
    />
  );
}

interface PrintPreviewPanelProps {
  items: PrintableLabel[];
  formats: LabelFormat[];
  defaultFormatId: string;
  emptyMessage: string;
  // SHOP-REV-01m: takes ids, not codes — see PrintableLabel.
  // SHOP-REVIEW-BARCODE-PRINT-05: returns a discriminated PrintSubmitResult so
  // this panel can render a truthful, durable outcome. The caller performs the
  // HTTP call + optional QZ dispatch and never opens a browser tab itself.
  onBatchPrint?: (ids: string[], formatId: string) => Promise<PrintSubmitResult>;
  /**
   * MI-D24 — per-format compatibility of EVERY selected label (not just the
   * previewed sheet), decided by the server label authority:
   * `{ [formatId]: ids that cannot print with their full address }`.
   * Absent for product labels: no guard.
   */
  onCheckFormats?: (ids: string[]) => Promise<Record<string, string[]>>;
  /**
   * UNIFIED-MAP-01: the spacious composition of the print window. The caller supplies what chooses the labels;
   * it stands with the formats beside a large preview, above one Print action. Without it the panel is as before.
   */
  window?: { selection: ReactNode; phone: boolean };
}

const REASON_HINT: Record<PrintFallbackReason, string> = {
  no_default_printer: 'No printer is configured, so the labels are ready to print in your browser.',
  qz_unavailable: 'The printer app is not running, so the labels are ready to print in your browser.',
  qz_failed: 'The printer did not accept the job, so the labels are ready to print in your browser.',
};

export function PrintPreviewPanel({ items, formats, defaultFormatId, emptyMessage, onBatchPrint, onCheckFormats, window: printWindow }: PrintPreviewPanelProps) {
  const [formatId, setFormatId] = useState<string>(defaultFormatId);
  const format = formats.find((f) => f.id === formatId) ?? formats[0];

  const [status, setStatus] = useState<PrintStatus>('idle');
  const [message, setMessage] = useState<string>('');
  // Stays while the preview behind it loads the new addresses, until the next attempt.
  const [stale, setStale] = useState(false);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const pdfUrlRef = useRef<string | null>(null);
  const downloadName = format.paperSize === 'thermal' || format.paperSize === '1x2'
    ? 'product-labels.pdf'
    : 'warehouse-labels.pdf';

  // Object-URL lifecycle (SHOP-REVIEW-BARCODE-PRINT-05 §16): one live URL at a
  // time, revoked when replaced and on unmount — never on a timer.
  function setPdf(blob: Blob | null) {
    if (pdfUrlRef.current) {
      URL.revokeObjectURL(pdfUrlRef.current);
      pdfUrlRef.current = null;
    }
    if (blob) {
      const url = URL.createObjectURL(blob);
      pdfUrlRef.current = url;
      setPdfUrl(url);
    } else {
      setPdfUrl(null);
    }
  }
  useEffect(() => () => {
    if (pdfUrlRef.current) URL.revokeObjectURL(pdfUrlRef.current);
    pdfUrlRef.current = null;
  }, []);

  // Selection changed → any prior outcome is stale.
  // A location that got another address is another label. A product may get its code by printing, so there only the id counts.
  const selectionKey = items.map((i) => (onCheckFormats ? `${i.id}=${i.code}` : i.id)).join('|');
  useEffect(() => {
    setStatus('idle');
    setMessage('');
    setPdf(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectionKey]);

  // MI-D24 — one server decision per selection; switching format is instant.
  const [compat, setCompat] = useState<{ key: string; formats: Record<string, string[]> | null } | null>(null);
  const checkRef = useRef(onCheckFormats);
  checkRef.current = onCheckFormats;
  const guarded = Boolean(onCheckFormats);
  useEffect(() => {
    const check = checkRef.current;
    if (!check || items.length === 0) { setCompat(null); return; }
    let live = true;
    setCompat(null);
    check(items.map((i) => i.id))
      .then((result) => { if (live) setCompat({ key: selectionKey, formats: result }); })
      // A failed check does not block: the server still rejects incompatible prints.
      .catch(() => { if (live) setCompat({ key: selectionKey, formats: null }); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectionKey, guarded]);
  const checking = Boolean(onCheckFormats) && items.length > 0 && compat?.key !== selectionKey;
  const compatFormats = compat?.key === selectionKey ? compat.formats : null;
  const incompatibleHere = compatFormats?.[format.id] ?? [];
  const compatibleAlternatives = compatFormats
    ? formats.filter((f) => f.id !== format.id && (compatFormats[f.id] ?? null)?.length === 0)
    : [];

  const sheetCount = Math.max(1, Math.ceil(items.length / format.labelsPerSheet));
  // One sheet is drawn at a time. The narrow panel always shows the first.
  const [sheet, setSheet] = useState(0);
  useEffect(() => { setSheet(0); }, [selectionKey, format.id]);
  const shownSheet = Math.min(sheet, sheetCount - 1);
  const previewSheet = items.slice(shownSheet * format.labelsPerSheet, (shownSheet + 1) * format.labelsPerSheet);
  const labelPxW = format.labelWidthMm  * MM_TO_PX * 0.6; // 0.6 = preview scale

  async function handlePrint() {
    // Defense-in-depth guard — the button is also disabled when empty.
    if (items.length === 0 || !onBatchPrint || status === 'preparing' || checking || incompatibleHere.length > 0) return;
    setStatus('preparing');
    setStale(false);
    setMessage('');
    setPdf(null);
    try {
      // Send EVERY selected id — the server PDF paginates across sheets.
      const result = await onBatchPrint(items.map((i) => i.id), format.id);
      switch (result.outcome) {
        case 'dispatched':
          setStatus('qz_dispatched');
          setMessage(`Sent to ${result.printerName}`);
          break;
        case 'browser': {
          setPdf(result.blob);
          setStatus('browser_ready');
          setMessage(REASON_HINT[result.reason]);
          // Best-effort convenience open — its failure cannot strand the user
          // because the durable Open/Download controls are rendered below.
          try {
            if (pdfUrlRef.current) globalThis.window.open(pdfUrlRef.current, '_blank');
          } catch { /* ignored — controls remain */ }
          break;
        }
        case 'stale':
          setStatus('idle');
          setStale(true);
          break;
        case 'empty':
          setStatus('error');
          setMessage('These labels are no longer available. Refresh the barcode list and try again.');
          break;
        case 'error':
        default:
          setStatus('error');
          setMessage(result.outcome === 'error' && result.message
            ? result.message
            : 'Could not prepare the labels. Please try again.');
          break;
      }
    } catch (e) {
      console.error('[PrintPreviewPanel] batch print failed', e);
      setStatus('error');
      setMessage('Could not prepare the labels. Please try again.');
    }
  }

  const emptySelection = items.length === 0;

  const formatChoice = (
    <Box>
        <Typography sx={{ fontSize: 10, fontWeight: 500, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--ink-4)', mb: 1 }}>
          Format
        </Typography>
        <RadioGroup aria-label="Format" value={format.id} onChange={(_, v) => setFormatId(v)}>
          {formats.map((f) => (
            <FormControlLabel
              key={f.id}
              value={f.id}
              // In the print window a format that cannot show every full address is no choice; the notice names those that can.
              disabled={printWindow != null && (compatFormats?.[f.id]?.length ?? 0) > 0}
              control={<Radio size="small" sx={{ color: 'var(--ink-4)', '&.Mui-checked': { color: 'var(--accent)' }, py: 0.25 }} />}
              label={<Typography sx={{ fontSize: 12, color: 'var(--ink-3)' }}>{f.label}{compatFormats?.[f.id]?.length ? ' · doesn’t fit' : ''}</Typography>}
            />
          ))}
        </RadioGroup>
      </Box>
  );
  const printButton = (label: string) => (
    <Button
        fullWidth={!printWindow}
        onClick={handlePrint}
        disabled={emptySelection || status === 'preparing' || checking || incompatibleHere.length > 0}
        startIcon={<Printer size={15} />}
        sx={{
          bgcolor: 'var(--accent)',
          color: 'var(--accent-ink)',
          fontWeight: 600,
          fontSize: 13,
          py: printWindow ? 1 : 1.25,
          px: printWindow ? 3 : undefined,
          whiteSpace: 'nowrap',
          flexShrink: 0,
          minHeight: printWindow?.phone ? 44 : undefined,
          borderRadius: '6px',
          textTransform: 'none',
          '&:hover': { bgcolor: 'var(--accent-hover)' },
          '&.Mui-disabled': { bgcolor: 'var(--rule)', color: 'var(--ink-4)' },
        }}
      >
        {status === 'preparing' ? 'Preparing…' : checking ? 'Checking labels…' : label}
      </Button>
  );
  const notices = (
    <>
      {incompatibleHere.length > 0 && (
        <Box data-testid="label-format-incompatible" role="alert" sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
          <Box sx={{ display: 'flex', gap: 0.75, alignItems: 'flex-start' }}>
            <AlertTriangle size={14} color="var(--critical-ink)" style={{ marginTop: 2, flexShrink: 0 }} />
            <Typography sx={{ fontSize: 12, color: 'var(--critical-ink)' }}>
              {`${incompatibleHere.length} label${incompatibleHere.length === 1 ? '' : 's'} can’t show the full address on ${format.label}: `}
              {incompatibleHere.slice(0, 5).map((id) => (printWindow ? items.find((item) => item.id === id)?.caption ?? id : id)).join(', ')}
              {incompatibleHere.length > 5 ? ` and ${incompatibleHere.length - 5} more` : ''}.
            </Typography>
          </Box>
          {compatibleAlternatives.length > 0 ? (
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
              {compatibleAlternatives.map((f) => (
                <Button key={f.id} size="small" variant="outlined" onClick={() => setFormatId(f.id)}
                  aria-label={`Use ${f.label}`} sx={{ textTransform: 'none', fontSize: 12 }}>
                  {`Use ${f.label}`}
                </Button>
              ))}
            </Box>
          ) : (
            <Typography sx={{ fontSize: 12, color: 'var(--ink-3)' }}>
              No available format fits these addresses. Remove the listed locations from this print to continue.
            </Typography>
          )}
        </Box>
      )}

      {/* Reviewer-visible outcome (SHOP-REVIEW-BARCODE-PRINT-05 §7) */}
      {status === 'qz_dispatched' && (
        <Box sx={{ display: 'flex', gap: 0.75, alignItems: 'flex-start' }}>
          <CheckCircle2 size={14} color="var(--accent)" style={{ marginTop: 2, flexShrink: 0 }} />
          <Typography sx={{ fontSize: 12, color: 'var(--ink-3)' }}>{message}</Typography>
        </Box>
      )}

      {status === 'browser_ready' && pdfUrl && (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
          <Typography sx={{ fontSize: 12, color: 'var(--ink-3)' }}>
            Ready to print in your browser. {message}
          </Typography>
          <Box sx={{ display: 'flex', gap: 0.75 }}>
            <Button
              component="a"
              href={pdfUrl}
              target="_blank"
              rel="noopener noreferrer"
              size="small"
              startIcon={<ExternalLink size={13} />}
              sx={{ textTransform: 'none', fontSize: 12, color: 'var(--accent-text)' }}
            >
              Open printable PDF
            </Button>
            <Button
              component="a"
              href={pdfUrl}
              download={downloadName}
              size="small"
              startIcon={<Download size={13} />}
              sx={{ textTransform: 'none', fontSize: 12, color: 'var(--ink-3)' }}
            >
              Download PDF
            </Button>
          </Box>
        </Box>
      )}

      {stale && (
        <Box role="alert" sx={{ display: 'flex', gap: 0.75, alignItems: 'flex-start' }}>
          <AlertTriangle size={14} color="var(--critical-ink)" style={{ marginTop: 2, flexShrink: 0 }} />
          <Typography sx={{ fontSize: 12, color: 'var(--critical-ink)' }}>Some locations changed, so no label was generated. Check the preview and try again.</Typography>
        </Box>
      )}

      {status === 'error' && (
        <Box sx={{ display: 'flex', gap: 0.75, alignItems: 'flex-start' }}>
          <AlertTriangle size={14} color="var(--critical-ink)" style={{ marginTop: 2, flexShrink: 0 }} />
          <Typography sx={{ fontSize: 12, color: 'var(--critical-ink)' }}>{message}</Typography>
        </Box>
      )}

    </>
  );

  if (printWindow) {
    const cqw = (mm: number) => `calc(100cqw * ${(mm / (format.columns * format.labelWidthMm)).toFixed(4)})`;
    const count = `${items.length} label${items.length === 1 ? '' : 's'}`;
    const pager = sheetCount > 1 && (
      <Box role="group" aria-label="Sheets" sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
        <IconButton aria-label="Previous sheet" disabled={shownSheet === 0} onClick={() => setSheet(shownSheet - 1)} sx={{ width: 36, height: 36, color: 'var(--ink-2)' }}><ChevronLeft size={18} /></IconButton>
        <Typography aria-live="polite" sx={{ fontSize: 12.5, color: 'var(--ink-2)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{`Sheet ${shownSheet + 1} of ${sheetCount}`}</Typography>
        <IconButton aria-label="Next sheet" disabled={shownSheet === sheetCount - 1} onClick={() => setSheet(shownSheet + 1)} sx={{ width: 36, height: 36, color: 'var(--ink-2)' }}><ChevronRight size={18} /></IconButton>
      </Box>
    );
    const preview = previewSheet.length === 0 ? (
      <Typography sx={{ py: 6, fontSize: 13, color: 'var(--ink-3)', textAlign: 'center' }}>{emptyMessage}</Typography>
    ) : (
      // Labels keep the proportions of the printed ones; the barcode and address come from the same source as the sheet.
      <Box sx={{ width: '100%', maxWidth: Math.min(720, format.columns * format.labelWidthMm * 3.4), mx: 'auto', containerType: 'inline-size' }}>
        <Box data-print-sheet sx={{ display: 'grid', gridTemplateColumns: `repeat(${format.columns}, minmax(0, 1fr))`, bgcolor: '#fff', border: '1px solid var(--rule)' }}>
          {previewSheet.map((item) => (
            <Box key={item.id} data-testid={`print-label-${item.id}`} sx={{ minWidth: 0, minHeight: cqw(format.labelHeightMm), p: cqw(2.5), boxSizing: 'border-box', outline: '0.5px solid #d9d9d9', display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
              <BarcodeSVG value={item.code} widthMm={format.labelWidthMm} heightMm={format.labelHeightMm} maxHeight={cqw(format.labelHeightMm * 0.6)} />
              <Typography data-label-line="address" sx={{ fontSize: `max(8px, ${cqw(3)})`, fontFamily: 'monospace', color: '#000', mt: 0.25, lineHeight: 1.2, overflowWrap: 'anywhere' }}>{item.caption}</Typography>
            </Box>
          ))}
        </Box>
      </Box>
    );
    return (
      <Box sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <Box sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: printWindow.phone ? 'column' : 'row', overflowY: printWindow.phone ? 'auto' : 'hidden' }}>
          <Box sx={{ width: printWindow.phone ? '100%' : 320, boxSizing: 'border-box', flexShrink: 0, p: 2.25, display: 'flex', flexDirection: 'column', gap: 2, overflowY: printWindow.phone ? 'visible' : 'auto', borderRight: printWindow.phone ? 0 : '0.5px solid var(--rule)' }}>
            {printWindow.selection}
            {formatChoice}
          </Box>
          {printWindow.phone ? (
            <Box component="details" sx={{ mx: 2.25, mb: 2.25, flexShrink: 0, '& > summary': { minHeight: 44, boxSizing: 'border-box', py: 1.5, fontSize: 13, fontWeight: 600, color: 'var(--accent-text)', cursor: 'pointer' } }}>
              <summary>Preview</summary>
              {pager}
              {preview}
            </Box>
          ) : (
            <Box role="region" aria-label="Preview" sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', bgcolor: 'var(--bg)' }}>
              <Box sx={{ minHeight: 44, px: 2.25, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexShrink: 0 }}>
                <Typography sx={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)' }}>Preview</Typography>
                {pager}
              </Box>
              <Box tabIndex={0} role="group" aria-label="Sheet preview" sx={{ flex: 1, minHeight: 0, overflowY: 'auto', p: 2.25, pt: 0.5 }}>{preview}</Box>
            </Box>
          )}
        </Box>
        <Box sx={{ p: '12px 18px', borderTop: '0.5px solid var(--rule)', flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
          {notices}
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2 }}>
            <Typography role="status" aria-label="Labels to print" sx={{ minWidth: 0, fontSize: 12.5, color: 'var(--ink-2)' }}>
              {`${count} · ${items.length === 0 ? 0 : sheetCount} sheet${items.length > 0 && sheetCount === 1 ? '' : 's'} · ${format.label}`}
            </Typography>
            {printButton(items.length === 0 ? 'Print labels' : `Print ${count}`)}
          </Box>
        </Box>
      </Box>
    );
  }

  return (
    <Box sx={{ width: 260, maxWidth: '100%', flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
      {/* Header */}
      <Box>
        <Typography sx={{ fontSize: 10, fontWeight: 500, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--ink-4)', mb: 0.5 }}>
          Print Preview{sheetCount > 1 ? ` — sheet 1 of ${sheetCount}` : ''}
        </Typography>
        <Typography sx={{ fontSize: 16, fontWeight: 600, color: 'var(--ink)' }}>
          {format.label}
        </Typography>
      </Box>

      {/* Label sheet preview (first sheet only) */}
      <Paper
        variant="outlined"
        sx={{
          p: 1.5,
          borderRadius: 2,
          bgcolor: 'var(--surface)',
          display: 'grid',
          gridTemplateColumns: `repeat(${format.columns}, minmax(0, 1fr))`,
          gap: '2px',
          maxHeight: 320,
          overflowY: 'auto',
        }}
        id="lasyncro-print-sheet"
      >
        {previewSheet.length === 0 ? (
          <Box sx={{ gridColumn: `1 / -1`, py: 4, textAlign: 'center' }}>
            <Typography sx={{ fontSize: 11, color: 'var(--ink-4)' }}>{emptyMessage}</Typography>
          </Box>
        ) : (
          previewSheet.map((item) => (
            <Box
              key={item.id}
              data-testid={`print-label-${item.id}`}
              className="lsy-label"
              sx={{
                // The whole sheet fits the panel; a long address makes its label higher instead of being cut.
                width: '100%',
                maxWidth: labelPxW,
                aspectRatio: `${format.labelWidthMm} / ${format.labelHeightMm}`,
                boxSizing: 'border-box',
                border: '1px solid var(--rule)',
                borderRadius: 0.5,
                p: 0.5,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'stretch',
                justifyContent: 'center',
                bgcolor: '#fff',
              }}
            >
              <BarcodeSVG
                value={item.code}
                widthMm={format.labelWidthMm}
                heightMm={format.labelHeightMm}
              />
              <Typography data-label-line="address" sx={{ fontSize: 7, fontFamily: 'monospace', color: '#000', mt: 0.25, textAlign: 'left', lineHeight: 1.2, overflowWrap: 'anywhere' }}>
                {item.caption}
              </Typography>
            </Box>
          ))
        )}
      </Paper>

      {/* Honest label / sheet count */}
      <Typography sx={{ fontSize: 11, color: 'var(--ink-4)' }}>
        {items.length} label{items.length !== 1 ? 's' : ''} · {sheetCount} sheet{sheetCount !== 1 ? 's' : ''} · CODE128 · {format.paperSize === 'A4' ? 'A4' : format.paperSize}
      </Typography>

      <Divider />

      {formatChoice}

      <Divider />

      {printButton('Print sheet')}

      {notices}

      {/* Reviewer guidance — QZ is optional (SHOP-REVIEW-BARCODE-PRINT-05 §13) */}
      <Typography sx={{ fontSize: 10.5, color: 'var(--ink-4)', lineHeight: 1.4 }}>
        Printer app optional — labels can also be opened as a PDF and printed from your browser.
      </Typography>
    </Box>
  );
}
