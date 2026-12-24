/** GH-1392 — "Use phone" in the top bar and the operator bar. Absent until the phone has a task screen (R30). */
import { useState } from 'react';
import { Button, IconButton, Tooltip } from '@mui/material';
import { Smartphone } from 'lucide-react';
import { useCommercialAccess } from 'runtime/commercialContext';
import { useFreeScanExecution } from 'runtime/freeScan/freeScanExecutionContext';
import { PHONE_WORKFLOWS } from '../../phone/phoneWorkflows';
import { UsePhoneDialog } from './UsePhoneDialog';

type Place = 'top-bar' | 'operator-bar';

function Entry({ place }: { place: Place }) {
  const { decide, isResolved } = useCommercialAccess();
  const freeScan = useFreeScanExecution();
  const [open, setOpen] = useState(false);
  if (!isResolved || decide('warehouse.operations')?.allowed !== true) return null;
  // Like Reports: never competes with an open Free Scan for the scanner.
  const common = { onClick: () => setOpen(true), disabled: Boolean(freeScan?.active), 'aria-haspopup': 'dialog' as const, size: 'small' as const };
  return (
    <>
      {place === 'operator-bar' ? (
        <Button {...common} variant="text" startIcon={<Smartphone size={14} strokeWidth={1.75} />}
          sx={{ fontSize: 12, color: 'var(--ink-3)', textTransform: 'none', minWidth: 0, px: 1 }}>Use phone</Button>
      ) : (
        <Tooltip title={open ? '' : 'Use phone'}>
          {/* A disabled button sends no events, so the tooltip listens on the wrapper. */}
          <span>
            <IconButton {...common} disableRipple aria-label="Use phone" sx={{
              borderRadius: '8px', color: 'text.secondary', '&:hover': { color: 'var(--accent-hover)' },
              '&.Mui-focusVisible': { boxShadow: '0 0 0 2px var(--accent)' },
              // On a phone-sized screen this is already the phone.
              '@media (max-width: 767.98px)': { display: 'none' } }}>
              <Smartphone size={18} strokeWidth={1.8} />
            </IconButton>
          </span>
        </Tooltip>
      )}
      {open && <UsePhoneDialog onClose={() => setOpen(false)} />}
    </>
  );
}

export function UsePhoneButton({ place }: { place: Place }) {
  return Object.keys(PHONE_WORKFLOWS).length > 0 ? <Entry place={place} /> : null;
}
