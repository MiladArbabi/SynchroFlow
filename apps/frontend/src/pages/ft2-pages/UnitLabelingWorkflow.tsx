import { useEffect, useState } from 'react';
import { Box, TextField, Typography } from '@mui/material';
import { ActionButton } from '@lasyncro/problem-center';
import { EntityDetailModal } from '@lasyncro/shared/ui';
import { ScannerField } from '../../../../../modules/wms/src/ui/components/ScannerField';
import { axiosInstance } from '../../api/axiosConfig';
import { printViaQz } from '../../utils/qzPrint';
import { useAuth } from '../../contexts/AuthContext';
import {
  getUnitLabelHistory, getUnitLabelIssuance, getUnitLabelStock, getUnitLabelsPdf,
  issueUnitLabels, type Issuance, type LabelHistoryItem, type LabelStock,
} from '../../wms/unitLabelIssuanceApi';
import UnitLabelHistoryModal from './UnitLabelHistoryModal';

type Draft = { operation_id: string; variant_id?: string; product_name?: string; scan?: string; location_code: string; quantity: number };
type ScanResult = { status: 'found' | 'ambiguous' | 'not_found'; matches: Array<{
  kind: string; variant_id?: string; product_name?: string; variant?: string; location_code?: string;
}> };
const message = (error: unknown) => {
  const code = (error as { response?: { data?: { error?: string } } })?.response?.data?.error;
  const copy: Record<string, string> = {
    UNIT_LABEL_SCAN_AMBIGUOUS: 'The scan does not identify one product. Check its barcode or SKU.',
    UNIT_LABEL_ELIGIBLE_QUANTITY_CHANGED: 'That many eligible unlabeled units are no longer available here. Check the stock and try again.',
    UNIT_LABEL_STOCK_INELIGIBLE: 'This location has reserved or inconsistent stock. Choose another location or resolve the stock first.',
    UNIT_LABEL_STOCK_CHANGED: 'Stock changed after labels were issued. Keep these labels and ask a manager to reconcile them.',
    UNIT_LABEL_CUSTODY_CHANGED: 'This unit moved or its identity became uncertain. Keep its label and ask a manager to reconcile it.',
    UNIT_LABEL_STOCK_BUSY: 'Stock is being changed. Try again shortly.',
    UNIT_LABEL_RETRY_CONFLICT: 'This print attempt has different details. Resume its original labels.',
    UNIT_LABEL_CONTEXT_MISSING: 'Product details are incomplete. Resync the item before printing its LSU labels.',
    UNIT_LABEL_TEXT_DOES_NOT_FIT: 'The product or variant text does not fit on the label. Shorten it before printing.',
  };
  return code && copy[code] ? copy[code] : 'Labeling could not be completed. Check labeling history before requesting new labels.';
};

/** One authority for Global Free Scan and Inventory Items. */
export default function UnitLabelingWorkflow({ variantId, variantName, onClose, onBack }: {
  variantId?: string; variantName?: string; onClose: () => void;
  /** L1.3 FS-D13: Back returns to the Free Scan launcher (global entry only). */
  onBack?: () => void }) {
  const { user } = useAuth();
  const key = `unit-label-draft:${user?.shop_id}:${user?.id}`;
  const [scan, setScan] = useState('');
  const [resolved, setResolved] = useState<{ id: string; name: string } | null>(variantId ? { id: variantId, name: variantName ?? 'Product details unavailable' } : null);
  const [locationScan, setLocationScan] = useState('');
  const [location, setLocation] = useState<string | null>(null);
  const [quantity, setQuantity] = useState('');
  const [issuance, setIssuance] = useState<Issuance | null>(null);
  const [recoveryReady, setRecoveryReady] = useState(false);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [dispatched, setDispatched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stock, setStock] = useState<LabelStock | null>(null);
  const [last, setLast] = useState<LabelHistoryItem | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [refreshEpoch, setRefreshEpoch] = useState(0);
  const [feedback, setFeedback] = useState<{ text: string; returnToForm: boolean } | null>(null);

  useEffect(() => {
    let active = true;
    setIssuance(null); setPdfUrl(null);
    setDispatched(false); setLocation(null);
    setError(null); setRecoveryReady(false);
    setResolved(variantId
      ? { id: variantId, name: variantName ?? 'Product details unavailable' }
      : null);

    void (async () => {
      try {
        const saved = localStorage.getItem(key);

        if (saved) {
          const previous = JSON.parse(saved) as Draft;
          try {
            await getUnitLabelIssuance(previous.operation_id);
          } catch (e) {
            if ((e as { response?: { status?: number } })
              ?.response?.status !== 404) throw e;

            await issueUnitLabels({
              operation_id: previous.operation_id,
              variant_id: previous.variant_id,
              scan: previous.scan,
              location_code: previous.location_code,
              quantity: previous.quantity,
            });
          }

          if (!active) return;

          if (localStorage.getItem(key) === saved)
            localStorage.removeItem(key);
        }

        if (active) setRecoveryReady(true);
      } catch (e) {
        if (active) setError(message(e));
      }
    })();

    return () => { active = false; };
  }, [key, variantId, variantName]);
  useEffect(() => () => { if (pdfUrl) URL.revokeObjectURL(pdfUrl); }, [pdfUrl]);
  useEffect(() => {
    setLast(null);
    if (!resolved) return;
    let active = true;

    void getUnitLabelHistory({
      page: 1, variant_id: resolved.id,
    }).then(history => {
      if (active) setLast(history.items[0] ?? null);
    }).catch(() => {
      if (active) setError('Label history is unavailable.');
    });

    return () => { active = false; };
  }, [resolved?.id, refreshEpoch]);

  useEffect(() => {
    setStock(null);
    if (!resolved || !location) return;
    let active = true;

    void getUnitLabelStock(resolved.id, location)
      .then(next => { if (active) setStock(next); })
      .catch(() => {
        if (active) setError('Labeling stock could not be refreshed.');
      });

    return () => { active = false; };
  }, [resolved?.id, location, refreshEpoch]);

  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(null), 3000);
    return () => clearTimeout(timer);
  }, [feedback]);

  const close = () => {
    if (!busy) onClose();
  };

  const resetProduct = () => {
    setScan(''); setResolved(null); setLocation(null);
    setLocationScan(''); setQuantity(''); setIssuance(null);
    setPdfUrl(null); setDispatched(false);
    setFeedback(null); setError(null);
  };

  async function resolveProduct(value: string) {
    resetProduct();
    setScan(value);
    setBusy(true);
    try {
      const { data } = await axiosInstance.get<ScanResult>('/api/v1/wms/scan-info', { params: { scan: value } });
      const match = data.matches[0];
      if (data.status !== 'found' || match?.kind !== 'product' || !match.variant_id) {
        setError('Scan one EAN, UPC, GTIN, SKU or LSP that identifies a single item.'); return;
      }
      setResolved({ id: match.variant_id, name: [match.product_name, match.variant !== 'Default Title' ? match.variant : null].filter(Boolean).join(' · ') || 'Product details unavailable' });
    } catch { setError('The item could not be resolved. Check the scan and try again.'); }
    finally { setBusy(false); }
  }
  async function verifyLocation(value: string) {
    setBusy(true); setError(null); setLocation(null);
    try {
      const { data } = await axiosInstance.get<ScanResult>('/api/v1/wms/scan-info', { params: { scan: value } });
      const match = data.matches[0];
      if (data.status !== 'found' || match?.kind !== 'location' || !match.location_code) {
        setError('Scan one known warehouse location.'); return;
      }
      setLocation(match.location_code);
    } catch { setError('Location verification failed. Scan again.'); }
    finally { setBusy(false); }
  }
  async function issue() {
    const q = Number(quantity);
    if (busy || !recoveryReady || !resolved || !location ||
        !Number.isSafeInteger(q) || q < 1 || q > 500) return;

    const request: Draft = {
      operation_id: crypto.randomUUID(),
      variant_id: resolved.id,
      product_name: resolved.name,
      scan: variantId ? undefined : scan.trim(),
      location_code: location,
      quantity: q,
    };

    setBusy(true); setError(null); setFeedback(null);

    try {
      if (localStorage.getItem(key)) {
        setRecoveryReady(false);
        setError('An earlier print request needs checking. Reopen labeling.');
        return;
      }

      localStorage.setItem(key, JSON.stringify(request));

      const next = await issueUnitLabels({
        operation_id: request.operation_id,
        variant_id: request.variant_id,
        scan: request.scan,
        location_code: request.location_code,
        quantity: request.quantity,
      });

      // The server now owns durable recovery for this issuance.
      localStorage.removeItem(key);

      setIssuance(next);
      setQuantity('');
      setPdfUrl(null); setDispatched(false);
      setRefreshEpoch(n => n + 1);
      await preparePdfFor(next);
    } catch (e) {
      // Preserve an uncertain request; never allocate a new identity
      // merely because its response was lost.
      if (localStorage.getItem(key)) setRecoveryReady(false);
      setError(message(e));
    } finally { setBusy(false); }
  }
  async function preparePdfFor(next: Issuance) {
      const pdf = await getUnitLabelsPdf(next.operation_id);
      setPdfUrl(URL.createObjectURL(pdf));
      const result = await printViaQz(pdf, 'unit_label', axiosInstance);
      setDispatched(result.status === 'dispatched');
      setFeedback({ text: result.status === 'dispatched' ? 'Print request sent' : 'Label ready', returnToForm: false });
  }
  return <>
    <EntityDetailModal
      entityId={historyOpen ? null : 'unit-labeling'}
      onClose={close}
      parentNavigation={onBack ? { label: 'Free Scan', onNavigate: () => { if (!busy) onBack(); } } : undefined}
      title="Print LSU Labels"
      maxWidth="md">
      <Box sx={{ display: 'grid', gap: 2 }}>
        {error && <Typography role="alert"
          sx={{ color: 'var(--critical-text)', fontSize: 13 }}>
          {error}
        </Typography>}

        {!resolved && !variantId && <ScannerField
          value={scan} onChange={setScan}
          onSubmit={v => void resolveProduct(v)}
          placeholder="Scan EAN, UPC, GTIN, SKU or LSP"
          ariaLabel="Scan item to label"
          disabled={busy || !recoveryReady} />}

        {resolved && <>
          <Box sx={{ display: 'flex', justifyContent: 'space-between',
            alignItems: 'center', gap: 1 }}>
            <Typography sx={{ fontWeight: 600, fontSize: 16 }}>
              {resolved.name}
            </Typography>
            {!variantId && <ActionButton tone="secondary"
              disabled={busy} onClick={resetProduct}>
              Scan another item
            </ActionButton>}
          </Box>

          {!location ? <ScannerField
            value={locationScan} onChange={setLocationScan}
            onSubmit={v => void verifyLocation(v)}
            placeholder="Scan stock location"
            ariaLabel="Scan stock location"
            disabled={busy} /> :
            <Typography sx={{ fontSize: 13 }}>
              {location}
            </Typography>}

          {location && <>
            <Box sx={{ display: 'grid',
              gridTemplateColumns: '1fr 1fr', gap: 1.5 }}>
              <Box sx={{ border: '1px solid var(--rule)',
                borderRadius: 2, p: 1.5 }}>
                <Typography sx={{ fontSize: 12 }}>
                  Stock at location
                </Typography>
                <Typography sx={{ fontSize: 24, fontWeight: 600 }}>
                  {stock
                    ? stock.total_stock
                    : '…'}
                </Typography>
              </Box>
              <Box sx={{ border: '1px solid var(--rule)',
                borderRadius: 2, p: 1.5 }}>
                <Typography sx={{ fontSize: 12 }}>
                  LSU labels issued
                </Typography>
                <Typography sx={{ fontSize: 24, fontWeight: 600 }}>
                  {stock?.issued_units ?? '…'}
                </Typography>
              </Box>
            </Box>

            <TextField label="Quantity to print"
              type="number" size="small" value={quantity}
              autoComplete="off"
              onChange={e => setQuantity(e.target.value)}
              inputProps={{ min: 1, max: 500, step: 1,
                autoComplete: 'off' }}
              disabled={busy} />

            <ActionButton tone="primary"
              disabled={busy || !recoveryReady ||
                !Number.isSafeInteger(Number(quantity)) ||
                Number(quantity) < 1 || Number(quantity) > 500}
              onClick={() => void issue()}>
              {Number(quantity) > 0
                ? `Print ${quantity} LSU label${Number(quantity) === 1 ? '' : 's'}`
                : 'Print LSU Labels'}
            </ActionButton>

            {feedback && <Typography role="status"
              sx={{ fontWeight: 600, fontSize: 14 }}>
              {feedback.text}
            </Typography>}

            {pdfUrl && !dispatched &&
              issuance?.variant_id === resolved.id &&
              issuance?.location_code === location &&
              <a href={pdfUrl} target="_blank" rel="noopener noreferrer">
                Open label PDF
              </a>}
          </>}

          <Box sx={{ borderTop: '1px solid var(--rule)', pt: 1.5 }}>
            <Typography sx={{ fontSize: 12, fontWeight: 600 }}>
              Last issuance
            </Typography>
            <Typography sx={{ fontSize: 13 }}>
              {last ? `${last.quantity} label${last.quantity === 1 ? '' : 's'} · ${last.lifecycle_stage === 'stored_inventory' ? 'Stored inventory' : 'Stage unavailable'} · ${last.location_code}` :
                'No issuance recorded'}
            </Typography>
            {last && <Typography sx={{ fontSize: 12 }}>
              {last.operator_name ?? 'Operator unavailable'} ·
              {' '}{new Date(last.issued_at).toLocaleString()}
            </Typography>}
            <Box sx={{ mt: 1.5 }}>
              <ActionButton tone="secondary"
              onClick={() => setHistoryOpen(true)}>
              View labeling history
            </ActionButton>
            </Box>
          </Box>
        </>}
      </Box>
    </EntityDetailModal>

    {historyOpen && <UnitLabelHistoryModal operatorId={Number(user?.id)} onClose={() => setHistoryOpen(false)} />}
  </>;
}
