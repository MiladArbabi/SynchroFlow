/**
 * GH-1392 — the phone's frame: heading, content that alone may scroll, one pinned action and the navigation. Colours,
 * type and controls come from the theme and the warehouse session components.
 */
import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { BottomNavigation, BottomNavigationAction, Box, Typography } from '@mui/material';
import { ListChecks, ScanBarcode, User, WifiOff } from 'lucide-react';
import { ReceiveCta, WmsConnectionBadge } from '@lasyncro/wms';
import { FeedbackMessage } from './mobileFeedback';
import { usePhone } from './PhoneAuthProvider';
import { saveUnconfirmed } from './savedWork';

/** Only what is built. Search and Problems join when they work. */
const PLACES = [{ to: '/', label: 'Tasks', Icon: ListChecks }, { to: '/scan-info', label: 'Scan Info', Icon: ScanBarcode },
  { to: '/you', label: 'You', Icon: User }];

export function PhoneNavigation() {
  return (
    <Box component="nav" aria-label="Main" sx={{ flex: '0 0 auto', bgcolor: 'var(--bg-2)', borderTop: '1px solid var(--rule)',
      pb: 'env(safe-area-inset-bottom, 0px)' }}>
      <BottomNavigation showLabels sx={{ bgcolor: 'transparent' }}>
        {PLACES.map(({ to, label, Icon }) => (
          <BottomNavigationAction key={to} component={NavLink} to={to} end label={label} icon={<Icon size={20} aria-hidden="true" />}
            sx={{ gap: 0.5, color: 'var(--ink-3)', '&.active': { color: 'var(--ink)', '& .MuiBottomNavigationAction-label': { fontWeight: 600 } },
              '&.Mui-focusVisible': { outline: '2px solid var(--accent)', outlineOffset: -4 } }} />
        ))}
      </BottomNavigation>
    </Box>
  );
}

export function ConnectionState() {
  const { paused } = usePhone();
  // The badge's own palette colours are too dim on the dark theme.
  const ink = paused ? 'var(--warning-text)' : 'var(--confirm-ink)';
  return (
    <Box sx={{ flexShrink: 0, '& .MuiTypography-root': { color: ink }, '& svg': { stroke: ink } }}>
      <WmsConnectionBadge isOnline={!paused} queuedCount={0} />
    </Box>
  );
}

/** Stays until the server answers again. The phone never queues work, and says so. */
export function PausedNotice() {
  const { paused, tryAgain } = usePhone();
  return (
    <Box role="status">
      {paused && (
        <FeedbackMessage kind="attention" icon={<WifiOff size={20} aria-hidden="true" />} title="Paused, no connection"
          detail={saveUnconfirmed() ? 'Your last save isn’t confirmed yet. Try again to check it.' : 'What you confirmed is saved. Nothing is waiting to send.'}
          action={<ReceiveCta tier="secondary" sx={{ mt: 1.5 }} onClick={() => { void tryAgain(); }}>Try again</ReceiveCta>} />
      )}
    </Box>
  );
}

export function MobileAppLayout({ title, detail, children, action, navigation = false }: {
  title?: ReactNode; detail?: ReactNode; children: ReactNode; action?: ReactNode; navigation?: boolean;
}) {
  const { paused } = usePhone();
  return (
    <Box data-testid="phone-layout" sx={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden',
      bgcolor: 'var(--bg)', color: 'var(--ink)', pt: 'env(safe-area-inset-top, 0px)' }}>
      {title && (
        <Box component="header" sx={{ flex: '0 0 auto', px: 2.5, pt: 2, pb: 1.5 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2 }}>
            <Typography variant="h2" component="h1" sx={{ color: 'var(--ink)', overflowWrap: 'anywhere' }}>{title}</Typography>
            <ConnectionState />
          </Box>
          {detail && <Typography variant="body1" sx={{ color: 'var(--ink-3)', mt: 0.5 }}>{detail}</Typography>}
        </Box>
      )}
      <Box component="main" sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', px: 2.5, pb: 1.5,
        display: 'flex', flexDirection: 'column' }}>
        {children}
      </Box>
      <Box sx={{ flex: '0 0 auto', display: 'grid', gap: 1.25, px: 2.5, ...((paused || action) && { pt: 1 }),
        pb: navigation ? ((paused || action) ? 1.5 : 0) : 'max(12px, env(safe-area-inset-bottom, 0px))' }}>
        <PausedNotice />
        {!paused && action}
      </Box>
      {navigation && <PhoneNavigation />}
    </Box>
  );
}
