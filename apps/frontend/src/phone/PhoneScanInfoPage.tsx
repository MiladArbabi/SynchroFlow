/** GH-1392 — Scan Info: view product details. It looks things up and offers nothing that changes them. */
import { useState, type ComponentProps } from 'react';
import { Box, Typography } from '@mui/material';
import { EntityDetailModal } from '@lasyncro/shared/ui';
import { ReceiveCta, ScanEntityPresentation, scanMatchName, ScanProductImage, type ScanInfoResponse } from '@lasyncro/wms';
import { MobileAppLayout } from './MobileAppLayout';
import { FeedbackMessage, FeedbackSlot, useMobileFeedback } from './mobileFeedback';
import { usePhone } from './PhoneAuthProvider';
import { PhoneError } from './phoneApi';
import { PhoneScanner, type PhoneScanResult } from './PhoneScanner';

type Match = ScanInfoResponse['matches'][number];
type Product = Extract<Match, { kind: 'product' }>;

/** The shared result view, with its notices and choices fitted to the phone's dark theme and touch size. */
const RESULT_SX = {
  color: 'var(--ink)',
  '& .MuiAlert-root': { bgcolor: 'var(--bg-2)', color: 'var(--ink)', border: '1px solid var(--rule)' },
  '& .MuiButton-outlined': { minHeight: 56, color: 'var(--ink)', borderColor: 'var(--rule-2)' },
};

function Row({ label, value }: { label: string; value: string }) {
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '2px 16px', py: 1.25, borderBottom: '1px solid var(--rule)',
      typography: 'body1', overflowWrap: 'anywhere' }}>
      <Box component="span" sx={{ color: 'var(--ink-3)' }}>{label}</Box>
      <Box component="span" sx={{ ml: 'auto', fontWeight: 500 }}>{value}</Box>
    </Box>
  );
}

/** How many and where, first. A number is shown only when the records are sure of it. */
function ProductSheet({ product: { stock, ...product } }: { product: Product }) {
  const variant = product.variant && product.variant !== 'Default Title' ? product.variant : null;
  const sure = stock.state === 'positive' || stock.state === 'confirmed_zero';
  return (
    <Box sx={{ display: 'grid', gap: 1.5 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.75 }}>
        <ScanProductImage src={product.image_url} name={product.product_name ?? 'Product'} />
        <Box sx={{ minWidth: 0 }}>
          {sure && <Typography sx={{ fontSize: 34, fontWeight: 600, lineHeight: 1, fontVariantNumeric: 'tabular-nums' }}>{stock.quantity}</Typography>}
          <Typography variant="body1" component="div" sx={{ color: 'var(--ink-3)', overflowWrap: 'anywhere' }}>
            {[sure && 'in stock', variant].filter(Boolean).join(', ')}
          </Typography>
        </Box>
      </Box>
      {!sure && <FeedbackMessage kind="attention" title={stock.state === 'unknown' ? 'Physical quantity unknown.' : 'Quantity is not confirmed.'}
        detail={stock.state === 'unknown' ? undefined : 'Recorded inventory is inconsistent.'} />}
      <Box>
        {stock.locations.map(row => <Row key={row.location_code} label={row.location_code ? `Bin ${row.location_code}` : 'Bin unknown'}
          value={row.state === 'unknown' ? 'Unknown' : row.state === 'inconsistent' ? `${row.quantity}, not confirmed` : String(row.quantity)} />)}
        <Row label="SKU" value={product.sku ?? 'Not assigned'} />
      </Box>
      <Typography variant="body2" sx={{ color: 'var(--ink-3)' }}>A product barcode shows what it is, not which exact unit.</Typography>
    </Box>
  );
}
const renderEntity: ComponentProps<typeof ScanEntityPresentation>['renderEntity'] = match =>
  match.kind === 'product' ? <ProductSheet product={match} /> : null;

export function PhoneScanInfoPage() {
  const { request } = usePhone();
  const { clear } = useMobileFeedback();
  /** Kept while the sheet closes, so it does not empty on its way out. */
  const [result, setResult] = useState<ScanInfoResponse | null>(null);
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const shown = result && (result.matches.length === 1 ? result.matches[0] : result.matches[selected ?? -1]);
  const choosing = open && !shown;
  const close = () => { setOpen(false); clear(); };
  const choose = (index: number | null) => { setSelected(index); clear(); };

  const lookUp = async (scan: string): Promise<PhoneScanResult> => {
    setOpen(false);
    let found: ScanInfoResponse;
    try {
      found = await request<ScanInfoResponse>({ method: 'get', url: '/wms/scan-info', params: { scan } });
    } catch (error) {
      if (!(error instanceof PhoneError) || error.status !== 403) throw error;
      return { accepted: false, feedback: { kind: 'attention', title: 'Scan Info isn’t available to you', detail: 'Ask your shop owner.' } };
    }
    if (found.status === 'not_found') {
      return { accepted: false, feedback: { kind: 'rejection', title: 'Code not recognised', detail: 'Try another label, or type it.' } };
    }
    setResult(found);
    setSelected(null);
    setOpen(true);
    return { accepted: true, feedback: found.status === 'ambiguous'
      ? { kind: 'attention', title: 'Which one is it?', detail: `This code matches ${found.matches.length}. Choose one.` }
      : { kind: 'success', title: 'Found', detail: scanMatchName(found.matches[0]) } };
  };

  return (
    <MobileAppLayout title="Scan Info" detail="View product details." navigation action={<FeedbackSlot />}>
      <PhoneScanner instruction="Scan a product, bin or unit" suspended={choosing} resolve={lookUp} />
      <EntityDetailModal placement="bottom" entityId={open ? 'result' : null} onClose={close}
        title={!shown ? 'Which one is it?' : shown.kind === 'product' ? shown.product_name ?? 'Product' : scanMatchName(shown)}
        footerActions={shown && <ReceiveCta onClick={close}>Scan next</ReceiveCta>}>
        {result && (
          <Box sx={RESULT_SX}>
            <ScanEntityPresentation result={result} selected={selected} onSelect={choose} renderEntity={renderEntity} mode="readOnly" />
          </Box>
        )}
      </EntityDetailModal>
    </MobileAppLayout>
  );
}
