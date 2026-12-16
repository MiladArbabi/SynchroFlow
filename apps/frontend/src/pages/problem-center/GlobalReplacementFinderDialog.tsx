// apps/frontend/src/pages/problem-center/GlobalReplacementFinderDialog.tsx
//
// SF-S8-FIND-REPLACEMENT-001 — the global Free Scan entry to the CANONICAL
// Replacement Finder.
//
// Per the owner clarification, Find Replacement always serves an existing
// Pick/Pack order exception. A global scan therefore does not acquire
// anything: it resolves the scanned item to the exact variant and lists the
// open exception contexts for it. Choosing one deep-links into Problem
// Center, where the same Finder opens with a valid context — so acquisition
// still runs through acquirePackReplacement() with full cycle scope.
//
// Read-only throughout. Nothing consequential is sent from this dialog.
import { useRef, useState } from 'react';
import { Box, Typography } from '@mui/material';
import { ActionButton } from '@lasyncro/problem-center';
import { EntityDetailModal, type WarehouseZone } from '@lasyncro/shared/ui';
import { ScannerField } from '../../../../../modules/wms/src/ui/components/ScannerField';
import ReplacementFinderPanels, {
  type FinderCandidate, type FinderEligible,
} from './ReplacementFinderPanels';
import { axiosInstance } from 'api/axiosConfig';
import { packCenterMessage } from './PackCycleDetail';

export interface ReplacementContext {
  batch_id: string;
  order_id: string;
  line_id: string;
  cycle_id: string;
  order_name: string | null;
  exception_type: string;
  outstanding: number;
}

interface ContextLookup {
  scan: string;
  product: { variant_id: string; title: string | null; sku: string | null; barcode: string | null } | null;
  exact_unit: string | null;
  contexts: ReplacementContext[];
  /** The variant's matching warehouse stock — returned regardless of exceptions. */
  stock: FinderCandidate[];
  floor: WarehouseZone[];
  eligible: FinderEligible;
  reason: 'ok' | 'unresolved' | 'no_open_exception' | 'no_stock';
}

const TYPE_LABEL: Record<string, string> = {
  item_missing: 'Item missing',
  short_pick: 'Short pick',
  product_defect: 'Product damaged',
  packaging_defect: 'Packaging damaged',
};

export default function GlobalReplacementFinderDialog({
  onClose, onEnterContext, onBack,
}: {
  onClose: () => void;
  /** L1.3 FS-D13: Back returns to the Free Scan launcher (global entry only). */
  onBack?: () => void;
  onEnterContext: (context: ReplacementContext) => void;
}) {
  const [scan, setScan] = useState('');
  const [selectedLocation, setSelectedLocation] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ContextLookup | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const lookup = async () => {
    const value = scan.trim();
    if (!value || busy) return;
    setBusy(true); setError(null); setResult(null); setSelectedLocation(null);
    try {
      const { data } = await axiosInstance.get('/api/v1/wms/problem-center/replacement-contexts', { params: { scan: value } });
      setResult(data);
    } catch (err) {
      setError(packCenterMessage(err));
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  };

  return (
    <EntityDetailModal
      entityId="global-replacement-finder"
      onClose={onClose}
      parentNavigation={onBack ? { label: 'Free Scan', onNavigate: () => { if (!busy) onBack(); } } : undefined}
      title="Find Replacement"
      subtitle="Scan a product barcode to locate matching stock."
      maxWidth="md"
      footerActions={
        <Box sx={{ display: 'flex', gap: 1, justifyContent: 'flex-end' }}>
          <ActionButton tone="secondary" onClick={onClose}>Close</ActionButton>
          <ActionButton tone="primary" disabled={busy || !scan.trim()} onClick={() => void lookup()}>
            {busy ? 'Looking…' : 'Find'}
          </ActionButton>
        </Box>
      }
    >
      <Box data-testid="global-replacement-finder" sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <ScannerField
          value={scan}
          onChange={(v) => { setScan(v); setError(null); }}
          onSubmit={() => void lookup()}
          placeholder="Scan a product barcode…"
          ariaLabel="Scan item or product barcode"
          loading={busy}
          error={!!error}
          inputRef={inputRef}
          testId="global-replacement-scanner"
        />

        {error && <Typography role="alert" sx={{ fontSize: 13, color: 'var(--critical-ink)' }}>{error}</Typography>}

        {result?.reason === 'unresolved' && (
          <Typography role="status" sx={{ fontSize: 13, color: 'var(--ink-3)' }}>
            That barcode is not recognised. Check the label and scan again.
          </Typography>
        )}

        {result?.product && (
          <Box sx={{ fontSize: 14 }}>
            <b>{result.product.title ?? result.product.sku ?? 'Item'}</b>
            {result.product.sku ? ` · ${result.product.sku}` : ''}
            {result.exact_unit ? ` · ${result.exact_unit}` : ''}
          </Box>
        )}

        {result && result.stock.length > 0 && (
          // The SAME shared panels the contextual Finder uses. No renderAction:
          // Take item stays behind the order exception's acquisition authority.
          <ReplacementFinderPanels
            floor={result.floor ?? []}
            eligible={result.eligible}
            candidates={result.stock}
            located={[]}
            selectedLocation={selectedLocation}
            onSelectLocation={setSelectedLocation}
          />
        )}

        {result?.reason === 'no_stock' && (
          <Typography role="status" sx={{ fontSize: 13, color: 'var(--ink-3)' }}>
            No stock of this item is recorded anywhere in the warehouse.
          </Typography>
        )}

        {result && result.contexts.length > 0 && (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
            <Typography component="h3" sx={{ fontSize: 12, fontWeight: 500, color: 'var(--ink-3)' }}>
              Orders waiting for this item
            </Typography>
            <Box component="ul" aria-label="Orders waiting for this item"
              sx={{ m: 0, p: 0, listStyle: 'none', border: '1px solid var(--rule)', borderRadius: '8px', overflow: 'hidden' }}>
              {result.contexts.map((c) => (
                <Box component="li" key={c.cycle_id} data-testid={`replacement-context-${c.cycle_id}`}
                  sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 1.5, py: 1,
                    borderBottom: '1px solid var(--rule)', '&:last-of-type': { borderBottom: 'none' } }}>
                  <Box sx={{ flex: 1, minWidth: 0, fontSize: 13 }}>
                    <b>Order {c.order_name}</b>
                    {' · '}{TYPE_LABEL[c.exception_type] ?? c.exception_type.replace(/_/g, ' ')}
                    {' · '}{c.outstanding} needed
                  </Box>
                  <ActionButton tone="secondary" onClick={() => onEnterContext(c)}>Open Finder</ActionButton>
                </Box>
              ))}
            </Box>
          </Box>
        )}
      </Box>
    </EntityDetailModal>
  );
}
