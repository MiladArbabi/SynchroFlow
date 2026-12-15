import { Box, Typography } from '@mui/material';
import { Archive, ClipboardList, Info, TriangleAlert, PackageSearch, RotateCcw, Printer } from 'lucide-react';
import { EntityDetailModal } from '@lasyncro/shared/ui';

export type FreeScanMode = 'stow' | 'problem' | 'reconcile' | 'info' | 'replacement' | 'return' | 'unit-labels';
interface FreeScanModeDialogProps {
  suspended?: boolean;
  extended?: boolean;
  replacementAvailable?: boolean;
  returnAvailable?: boolean;
  labelingAvailable?: boolean;
  stowAvailable?: boolean;
  stowStatus?: 'loading' | 'ready' | 'unavailable' | 'error';
  commerciallyLocked?: boolean;
  onClose: () => void;
  onSelect: (mode: FreeScanMode) => void;
  reportAvailable: boolean;
  recoveryState: 'none' | 'pending' | 'unavailable';
  canReconcile: boolean;
  recountLocked: boolean;
}

/** Discovery only. Existing child flows retain all write and access authority. */
export default function FreeScanModeDialog({ suspended = false, onClose, onSelect, reportAvailable, recoveryState, canReconcile, recountLocked, commerciallyLocked = false, stowAvailable = false, stowStatus = 'loading', extended = false,
    replacementAvailable = false, returnAvailable = false, labelingAvailable = false }: FreeScanModeDialogProps) {
  const modes = [
    { label: 'Free Stow', icon: Archive, disabled: commerciallyLocked || !stowAvailable, hint: commerciallyLocked ? 'Core plan required' : stowAvailable ? 'Move stock between locations' : stowStatus === 'loading' ? 'Checking availability…' : stowStatus === 'error' ? 'Could not check availability. Reopen Free Scan to retry.' : 'Free Stow is disabled for this warehouse', mode: 'stow' },
    { label: 'Register into Problem Bin', icon: TriangleAlert, disabled: !reportAvailable && !commerciallyLocked,
      hint: recoveryState === 'pending' ? 'Confirmation pending' : recoveryState === 'unavailable' ? 'Check previous report' : commerciallyLocked ? 'Core required · availability not verified' : reportAvailable ? 'Register or collect items at a Problem Bin.' : 'Reporting unavailable', mode: 'problem' },
    { label: 'Reconcile Inventory', icon: ClipboardList, disabled: !canReconcile,
      hint: !canReconcile ? (commerciallyLocked ? 'Core required · Restricted to your role' : 'Restricted to your role') : recountLocked ? 'Core required' : 'Review or start a count', mode: 'reconcile' },
    { label: 'Scan Info', icon: Info, disabled: false, hint: 'Look up a barcode', mode: 'info' },
    ...(labelingAvailable ? [{ label: 'Print LSU Labels', icon: Printer, disabled: false,
      hint: 'Label physically unlabeled stock', mode: 'unit-labels' as const }] : []),
    ...(extended ? [
      { label: 'Find Replacement', icon: PackageSearch, disabled: !replacementAvailable,
        hint: 'Find matching stock', mode: 'replacement' as const },
      { label: 'Scan a Return', icon: RotateCcw, disabled: !returnAvailable,
        hint: 'Receive a returned package', mode: 'return' as const },
    ] : []),
  ] as const;
  return <EntityDetailModal entityId={suspended ? null : "free-scan"} title="Free Scan" subtitle="Choose what you want to do" onClose={onClose} maxWidth="md">
    <Box component="ul" aria-label="Free Scan modes" sx={{ m: 0, p: 0, listStyle: 'none', display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', md: extended ? 'repeat(3, minmax(0, 1fr))' : 'repeat(4, minmax(0, 1fr))' }, gap: { xs: 0.75, sm: 1.5 } }}>
      {modes.map(({ label, icon: Icon, disabled, hint, mode }) => <Box component="li" key={label} sx={{ minWidth: 0 }}>
        <Box component="button" type="button" aria-label={label} disabled={disabled} onClick={() => { if (mode) onSelect(mode); }}
          sx={{ width: '100%', minHeight: { xs: 88, sm: 140 }, height: '100%', p: { xs: 0.75, sm: 2 }, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: { xs: 0.5, sm: 1 },
            border: '1px solid var(--rule)', borderRadius: '10px', bgcolor: 'var(--surface)', color: 'var(--ink)', fontFamily: 'inherit', cursor: 'pointer',
            '&:hover:not(:disabled)': { bgcolor: 'var(--accent-ghost)', borderColor: 'var(--accent-border)' },
            '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: 2 },
            '&:disabled': { color: 'var(--ink-4)', cursor: 'default' } }}>
          <Icon size={20} aria-hidden="true" />
          <Typography component="span" sx={{ fontSize: { xs: 12, sm: 14 }, fontWeight: 500, overflowWrap: 'anywhere' }}>{label}</Typography>
          <Typography component="span" sx={{ fontSize: 11, color: 'var(--ink-3)', overflowWrap: 'anywhere' }}>{hint}</Typography>
        </Box>
      </Box>)}
    </Box>
  </EntityDetailModal>;
}
