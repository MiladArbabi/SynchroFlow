// apps/frontend/src/components/LiveMapFooter.tsx
//
// LiveMapFooter
// -------------
// CROSS-SCREEN-UX-01 — the footer bar under every LIVE warehouse map
// (Overview, Orders, Inventory). Page-owned status on the left; domain
// actions, then the one canonical spatial-edit shortcut, on the right.
//
// PURELY PRESENTATIONAL. The caller owns navigation and passes handlers in.
// Only the live map uses this footer — missing-floor, loading and error map
// states keep their own setup CTAs.

import type { ReactNode } from 'react';
import { Box } from '@mui/material';
import { Pencil, Tags } from 'lucide-react';

/** The single spatial-edit destination shared by every live map. */
export const EDIT_FLOOR_MAP_ROUTE = '/warehouse/floor-planning?tab=setup&view=canvas';

const FOOTER_ACTION_SX = {
  appearance: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
  height: { xs: 44, sm: 32 }, px: { xs: 1, sm: 1.5 }, borderRadius: '6px', border: '1px solid var(--rule-2)', bgcolor: 'transparent',
  fontFamily: 'inherit', fontSize: 12, fontWeight: 500, color: 'var(--ink)', whiteSpace: 'nowrap', cursor: 'pointer',
  '&:hover': { bgcolor: 'var(--surface)' },
  '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '2px' },
} as const;

const EDIT_ACTION_SX = { ...FOOTER_ACTION_SX, borderColor: 'var(--accent)', color: 'var(--accent-text)' } as const;

export interface LiveMapFooterAction {
  label: string;
  onClick: () => void;
}

export interface LiveMapFooterProps {
  /** Page-owned live status; omitted when the domain has none to show. */
  status?: ReactNode;
  /** Domain workflow actions, rendered before the spatial-edit shortcut. */
  actions?: LiveMapFooterAction[];
  /** Omitted for a role that may not edit the floor. */
  onEditFloorMap?: () => void;
}

export function LiveMapFooter({ status, actions = [], onEditFloorMap }: LiveMapFooterProps) {
  if (!status && actions.length === 0 && !onEditFloorMap) return null;
  return (
    <Box data-live-map-footer="" sx={{
      display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, p: '5px', m: 1,
      border: '1px solid var(--rule)', borderRadius: '8px', bgcolor: 'var(--bg)', flexShrink: 0,
    }}>
      {status}
      <Box sx={{ flex: 1 }} />
      <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: 1, ml: 'auto' }}>
        {actions.map((action) => (
          <Box key={action.label} component="button" type="button" onClick={action.onClick} sx={FOOTER_ACTION_SX}>
            <Tags size={14} aria-hidden="true" />
            {action.label}
          </Box>
        ))}
        {onEditFloorMap && <Box component="button" type="button" onClick={onEditFloorMap} sx={EDIT_ACTION_SX}>
          <Pencil size={14} aria-hidden="true" />
          Edit floor map →
        </Box>}
      </Box>
    </Box>
  );
}
