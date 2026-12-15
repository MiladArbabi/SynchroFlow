import { Button, Tooltip } from '@mui/material';
import { ScanBarcode } from 'lucide-react';
import { useCommercialAccess } from '../../runtime/commercialContext';
import { useFreeScanExecution } from '../../runtime/freeScan/freeScanExecutionContext';

// L1.3 FS-D28 — the global Free Scan entry is only a trigger. The launcher,
// every entry modal and execution belong to the persistent shell owner
// (FreeScanExecutionProvider), which survives this TopNav button unmounting.
export default function GlobalFreeScanButton() {
  const { decide, isResolved } = useCommercialAccess();
  const freeScan = useFreeScanExecution();

  if (!isResolved || !decide('warehouse.free_scan').allowed) return null;

  return <Tooltip title="Free Scan">
    <Button id="global-free-scan-trigger" aria-label="Free Scan"
      aria-haspopup="dialog" aria-expanded={Boolean(freeScan?.active)}
      // FS-D47: Warehouse scanner ownership or an active execution suspends entry.
      disabled={!freeScan || freeScan.triggerDisabled} variant="contained"
      onClick={() => freeScan?.openLauncher()}
      disableElevation
      sx={{
        // Icon-only at every width, matching the Ops Console trigger: a 36px
        // square (44px on coarse-pointer mobile for the touch target), 8px
        // radius, subtle accent wash rather than a solid accent fill. The
        // accessible name and tooltip carry the label.
        height: 36, width: 36, minWidth: 36, flexShrink: 0,
        p: 0, borderRadius: '8px',
        bgcolor: 'var(--accent-ghost)',
        color: 'var(--accent-text)',
        border: '0.5px solid var(--accent-border)',
        boxShadow: 'none',
        '&:hover': { bgcolor: 'var(--accent-selected)', borderColor: 'var(--accent)', boxShadow: 'none' },
        '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: 2 },
        '&.Mui-disabled': { bgcolor: 'var(--accent-ghost)', color: 'var(--ink-4)', borderColor: 'var(--rule)' },
        '@media (pointer: coarse) and (max-width: 767.98px)': { width: 44, height: 44 },
      }}>
      <ScanBarcode size={17} />
    </Button>
  </Tooltip>;
}
