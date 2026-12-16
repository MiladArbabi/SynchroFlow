import { useRef, useState } from 'react';
import { Alert, Box, Button, Typography } from '@mui/material';
import { EntityDetailModal } from '@lasyncro/shared/ui';
import { ScannerField } from '../../../../../modules/wms/src/ui/components/ScannerField';
import { useReturnScan, type ReturnScanResult } from './useReturnScan';

type Choice = NonNullable<ReturnScanResult['candidates']>;

// S7 canonical return intake. S8 can mount the same component from Free Scan.
export default function ReturnScanDialog({ onClose, onResolved, onBack }: {
  onClose: () => void;
  /** L1.3 FS-D13: Back returns to the Free Scan launcher (global entry only). */
  onBack?: () => void;
  onResolved: (result: ReturnScanResult) => void;
}) {
  const scan = useReturnScan();
  const guard = useRef(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [choice, setChoice] = useState<{ value: string; candidates: Choice } | null>(null);

  const submit = async (scannedValue: string, returnJobId?: string) => {
    if (guard.current || !scannedValue.trim()) return;
    if (!navigator.onLine) { setError('Offline — reconnect before scanning.'); return; }
    guard.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await scan.mutateAsync({ scannedValue: scannedValue.trim(), returnJobId });
      if (result.ambiguous) {
        if (!result.candidates?.length) throw new Error('No return package could be identified.');
        setChoice({ value: scannedValue.trim(), candidates: result.candidates });
        return;
      }
      if (result.claimedByOther) throw new Error('This return is already claimed by another operator.');
      if (!result.returnJobId || !['in_progress', 'awaiting_decision'].includes(result.status)) {
        throw new Error('The return could not be opened. Scan again.');
      }
      onResolved(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Return intake could not be confirmed. Retry the same scan.');
    } finally {
      guard.current = false;
      setBusy(false);
    }
  };

  return (
    <EntityDetailModal entityId="return-scan" title="Scan a return" maxWidth="md"
      onClose={() => { if (!guard.current) onClose(); }}
      parentNavigation={onBack ? { label: 'Free Scan', onNavigate: () => { if (!guard.current) onBack(); } } : undefined}>
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {choice ? (
          <>
            <Typography role="status" sx={{ fontSize: 14, fontWeight: 600 }}>
              Which package are you holding?
            </Typography>
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
              {choice.candidates.map((candidate, i) => (
                <Button key={candidate.returnJobId} variant="outlined" disabled={busy}
                  onClick={() => void submit(choice.value, candidate.returnJobId)}>
                  {candidate.parcelSequence != null ? `Package ${candidate.parcelSequence}` : `Return ${i + 1}`}
                </Button>
              ))}
            </Box>
            <Button size="small" disabled={busy} onClick={() => { setChoice(null); setError(null); }}>
              Scan again
            </Button>
          </>
        ) : (
          <Box component="form" sx={{ display: 'flex', gap: 1, alignItems: 'center' }}
            onSubmit={(e) => { e.preventDefault(); void submit(value); }}>
            <ScannerField ariaLabel="Invoice or unit barcode" placeholder="Scan invoice or unit barcode" value={value}
              onChange={setValue} onSubmit={v => void submit(v)} disabled={busy} loading={busy} error={Boolean(error)} />
            <Button type="submit" variant="contained" disabled={busy || !value.trim()}>Scan</Button>
          </Box>
        )}
        {busy && <Typography role="status" sx={{ fontSize: 12 }}>Checking return…</Typography>}
        {error && <Alert severity="error">{error}</Alert>}
      </Box>
    </EntityDetailModal>
  );
}
