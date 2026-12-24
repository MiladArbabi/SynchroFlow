// modules/wms/src/ui/components/OpeningIdentityScanStep.tsx
//
// GH-1372 — a labelled opening count that went down needs to know WHICH units
// are still there: scan each one, then declare the scan finished.
import { useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material';
import { ScannerField } from './ScannerField.js';

const COPY: Record<string, string> = {
  OPENING_SCAN_NOT_A_UNIT: 'Scan the unit label (it starts with LSU-), not the product barcode.',
  OPENING_SCAN_UNRESOLVED: 'That unit label is not recognised.',
  OPENING_SCAN_UNIT_NOT_AT_BIN: 'That label belongs to another product or bin.',
  OPENING_SCAN_COUNT_MISMATCH: 'The units scanned do not match the quantity you counted.',
  OPENING_SCAN_CAPTURE_SEALED: 'Scanning for this product is already finished.',
  OPENING_SCAN_STALE_CLAIM: 'This count changed hands. Return to Warehouse.',
  OPENING_SCAN_NOT_CLAIMANT: 'This count belongs to another operator.',
  TASK_ON_PHONE: 'This count is on a phone. Choose “Continue here” to scan the labels.',
};

export function openingScanErrorCopy(error: unknown): string {
  const code = (error as { response?: { data?: { code?: string } } })?.response?.data?.code;
  return (code && COPY[code]) || 'That did not save. Try again.';
}

export function OpeningIdentityScanStep({
  productName, locationCode, counted, initialScanned, onScan, onFinish, onCannotScan, onClose,
}: {
  productName: string;
  locationCode: string;
  counted: number;
  initialScanned: number;
  onScan: (value: string) => Promise<{ scanned_units: number }>;
  onFinish: () => Promise<void>;
  onCannotScan: () => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState('');
  const [scanned, setScanned] = useState(initialScanned);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await work(); } catch (failure) { setError(openingScanErrorCopy(failure)); } finally { setBusy(false); }
  };

  return (
    <Dialog open fullWidth maxWidth="xs" onClose={() => { if (!busy) onClose(); }}>
      <DialogTitle>Scan the units still here</DialogTitle>
      <DialogContent>
        <Typography sx={{ mb: 1.5 }}>
          {counted === 0
            ? `You counted no ${productName} at ${locationCode}. Confirm that none of its labelled units are there.`
            : `${productName} at ${locationCode} has unit labels. Scan each unit that is still there.`}
        </Typography>
        {error && <Alert severity="error" sx={{ mb: 1.5 }}>{error}</Alert>}
        {counted > 0 && (
          <>
            <ScannerField ariaLabel="Scan unit label" placeholder="Scan unit label" value={value}
              onChange={setValue} loading={busy} disabled={busy}
              onSubmit={(raw) => void run(async () => {
                setValue('');
                setScanned((await onScan(raw)).scanned_units);
              })} />
            <Typography role="status" sx={{ mt: 1, fontWeight: 600 }}>{scanned} of {counted} scanned</Typography>
          </>
        )}
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 1, '& .MuiButton-root': { minHeight: 44 } }}>
        <Button onClick={onCannotScan} disabled={busy}>I can't scan these units</Button>
        <Button onClick={onClose} disabled={busy}>Go back</Button>
        <Button variant="contained" disabled={busy || scanned !== counted} onClick={() => void run(onFinish)}>
          {counted === 0 ? 'Confirm none are here' : 'Finish unit scan'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
