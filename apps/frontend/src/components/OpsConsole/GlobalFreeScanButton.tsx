import { useEffect, useState } from 'react';
import { Button, Tooltip } from '@mui/material';
import { ScanBarcode } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { useCommercialAccess } from '../../runtime/commercialContext';
import UnitLabelingWorkflow from '../../pages/ft2-pages/UnitLabelingWorkflow';
import FreeScanModeDialog, { type FreeScanMode } from '../../../../../modules/wms/src/ui/components/FreeScanModeDialog';

export default function GlobalFreeScanButton({
  suspended, onBeforeOpen, onActiveChange,
}: {
  suspended: boolean;
  onBeforeOpen: () => void;
  onActiveChange: (active: boolean) => void;
}) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { decide, isResolved } = useCommercialAccess();
  const [surface, setSurface] = useState<'launcher' | 'unit-labels' | null>(null);
  const management = user?.role === 'owner' || user?.role === 'admin';
  const operations = isResolved && decide('warehouse.operations').allowed;

  useEffect(() => {
    onActiveChange(surface !== null);
  }, [surface, onActiveChange]);

  useEffect(() => () => onActiveChange(false), [onActiveChange]);

  if (!isResolved || !decide('warehouse.free_scan').allowed) return null;

  const select = (mode: FreeScanMode) => {
    if (mode === 'unit-labels') { setSurface('unit-labels'); return; }
    setSurface(null);
    navigate(`${operations ? '/wms' : '/wms/free-scan'}?freeScanMode=${mode}`);
  };

  return <>
    <Tooltip title="Free Scan">
    <Button id="global-free-scan-trigger" aria-label="Free Scan"
      aria-haspopup="dialog" aria-expanded={surface === 'launcher'}
      disabled={suspended} variant="contained"
      onClick={() => {
        if (document.querySelector('[aria-modal="true"]')) return;
        onBeforeOpen();
        setSurface('launcher');
      }}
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
    </Tooltip>
    {surface === 'launcher' && <FreeScanModeDialog
      labelingAvailable={operations} onClose={() => setSurface(null)} onSelect={select}
      commerciallyLocked={!operations} stowAvailable={operations}
      reportAvailable={operations} recoveryState="none"
      canReconcile={management} recountLocked={!operations}
    />}
    {surface === 'unit-labels' && <UnitLabelingWorkflow onClose={() => setSurface(null)} />}
  </>;
}
