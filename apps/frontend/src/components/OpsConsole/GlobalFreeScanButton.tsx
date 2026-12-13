import { useEffect, useState } from 'react';
import { Button, Tooltip } from '@mui/material';
import { ScanBarcode } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { useCommercialAccess } from '../../runtime/commercialContext';
import UnitLabelingWorkflow from '../../pages/ft2-pages/UnitLabelingWorkflow';
import { useProblemCenterAccess } from '../../pages/problem-center/useProblemCenterAccess';
import GlobalReplacementFinderDialog from '../../pages/problem-center/GlobalReplacementFinderDialog';
import ReturnScanDialog from '../../pages/returns/ReturnScanDialog';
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
  const [surface, setSurface] = useState<'launcher' | 'replacement' | 'return' | 'unit-labels' | null>(null);
  const management = user?.role === 'owner' || user?.role === 'admin';
  const operations = isResolved && decide('warehouse.operations').allowed;
  const pc = useProblemCenterAccess(surface === 'launcher' && operations);

  useEffect(() => {
    onActiveChange(surface !== null);
  }, [surface, onActiveChange]);

  useEffect(() => () => onActiveChange(false), [onActiveChange]);

  if (!isResolved || !decide('warehouse.free_scan').allowed) return null;

  const select = (mode: FreeScanMode) => {
    if (mode === 'unit-labels') { setSurface('unit-labels'); return; }
    if (mode === 'return') { setSurface('return'); return; }
    if (mode === 'replacement') {
      // SF-S8-FIND-REPLACEMENT-001 — the canonical Finder needs a real
      // exception context; resolve the scan to one before going anywhere.
      setSurface('replacement');
      return;
    }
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
      extended labelingAvailable={operations} onClose={() => setSurface(null)} onSelect={select}
      commerciallyLocked={!operations} stowAvailable={operations}
      reportAvailable={operations} recoveryState="none"
      canReconcile={management} recountLocked={!operations}
      replacementAvailable={operations && pc.canAccess && pc.canResolve}
      returnAvailable={operations && management && decide('returns.intake').allowed}
    />}
    {surface === 'replacement' && <GlobalReplacementFinderDialog
      onClose={() => setSurface(null)}
      onEnterContext={context => {
        setSurface(null);
        navigate(`/problem-center?findReplacement=${encodeURIComponent(context.cycle_id)}`);
      }}
    />}
    {surface === 'unit-labels' && <UnitLabelingWorkflow onClose={() => setSurface(null)} />}
    {surface === 'return' && <ReturnScanDialog
      onClose={() => setSurface(null)}
      onResolved={result => {
        if (!result.returnJobId) return;
        setSurface(null);
        const id = encodeURIComponent(result.returnJobId);
        navigate(result.status === 'awaiting_decision'
          ? `/returns/items?returnJobId=${id}` : `/wms?returnJobId=${id}`);
      }} />}
  </>;
}
