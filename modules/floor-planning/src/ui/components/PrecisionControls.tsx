// modules/floor-planning/src/ui/components/PrecisionControls.tsx
// MAP-02 M03 — the grid and snapping settings, and the align and distribute buttons.
import { useState } from 'react';
import { Box, Button, IconButton, Popover, Typography } from '@mui/material';
import {
  AlignEndHorizontal, AlignEndVertical, AlignHorizontalSpaceBetween, AlignStartHorizontal, AlignStartVertical, AlignVerticalSpaceBetween, Grid3x3,
} from 'lucide-react';
import { GRID_SPACINGS, type ArrangeAction, type PrecisionSettings } from './precision.js';

const FOCUS = { outline: '2px solid var(--accent-text)', outlineOffset: '1px' } as const;
const ROW_SX = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2, minHeight: 30, fontSize: 12, color: 'var(--ink)', cursor: 'pointer' } as const;

export function PrecisionMenu({ settings, onChange }: { settings: PrecisionSettings; onChange: (change: Partial<PrecisionSettings>) => void }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const check = (label: string, key: 'showGrid' | 'snapToGrid' | 'snapToObjects') => (
    <Box component="label" sx={ROW_SX}>
      {label}
      <Box component="input" type="checkbox" checked={settings[key]} onChange={(event: React.ChangeEvent<HTMLInputElement>) => onChange({ [key]: event.target.checked })}
        sx={{ m: 0, width: 16, height: 16, accentColor: 'var(--accent-text)', cursor: 'pointer', '&:focus-visible': FOCUS }} />
    </Box>
  );
  return (
    <>
      <Button size="small" variant="outlined" aria-label="Grid and snapping" title="Grid and snapping" aria-haspopup="dialog" aria-expanded={!!anchor}
        onClick={event => setAnchor(event.currentTarget)}
        sx={{ height: 26, minWidth: 26, gap: 0.5, px: 0.75, fontSize: 11, textTransform: 'none', '&.Mui-focusVisible': FOCUS }}>
        <Grid3x3 size={12} aria-hidden />
        <Box component="span" sx={{ display: { xs: 'none', lg: 'inline' } }}>Grid</Box>
      </Button>
      <Popover open={!!anchor} anchorEl={anchor} onClose={() => setAnchor(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{ paper: { role: 'dialog', 'aria-label': 'Grid and snapping', sx: { mt: 0.5, width: 220, px: 1.5, py: 1, bgcolor: 'var(--surface)', backgroundImage: 'none', border: '1px solid var(--rule)', borderRadius: '10px' } } as object }}>
        {check('Show grid', 'showGrid')}
        <Box component="label" sx={ROW_SX}>
          Grid spacing
          <Box component="select" value={settings.gridSpacing} onChange={(event: React.ChangeEvent<HTMLSelectElement>) => onChange({ gridSpacing: Number(event.target.value) })}
            sx={{ height: 26, px: 0.5, font: 'inherit', color: 'var(--ink)', bgcolor: 'var(--surface)', border: '1px solid var(--rule-2)', borderRadius: '6px', '&:focus-visible': FOCUS }}>
            {GRID_SPACINGS.map(spacing => <option key={spacing} value={spacing}>{spacing} m</option>)}
          </Box>
        </Box>
        <Box sx={{ my: 0.5, borderTop: '1px solid var(--rule)' }} />
        {check('Snap to grid', 'snapToGrid')}
        {check('Snap to objects', 'snapToObjects')}
        <Typography sx={{ mt: 0.5, fontSize: 11, lineHeight: 1.4, color: 'var(--ink-3)' }}>Arrow keys move a selection by the grid spacing, with Shift by 1 m.</Typography>
      </Popover>
    </>
  );
}

const ARRANGE = [
  ['left', 'Align left', AlignStartVertical], ['right', 'Align right', AlignEndVertical],
  ['top', 'Align top', AlignStartHorizontal], ['bottom', 'Align bottom', AlignEndHorizontal],
  ['horizontal', 'Distribute horizontally', AlignHorizontalSpaceBetween], ['vertical', 'Distribute vertically', AlignVerticalSpaceBetween],
] as const;

/** `reasons`: why an action is not possible now. Such a button stays reachable, so that hover, keyboard and touch all get the explanation. */
export function ArrangeButtons({ count, disabled, reasons, onArrange }: { count: number; disabled: boolean; reasons: Partial<Record<ArrangeAction, string>>; onArrange: (action: ArrangeAction) => void }) {
  return (
    <Box role="group" aria-label="Align and distribute" sx={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 0.5, mt: 0.75 }}>
      {ARRANGE.map(([action, label, Icon]) => {
        const tooFew = (action === 'horizontal' || action === 'vertical') && count < 3;
        return (
          <IconButton key={action} size="small" aria-label={label} title={tooFew ? `${label}: select three or more` : reasons[action] ? `${label}: ${reasons[action]}` : label} disabled={disabled || tooFew} aria-disabled={reasons[action] ? true : undefined} onClick={() => onArrange(action)}
            sx={{ height: 30, borderRadius: '6px', border: '1px solid var(--rule-2)', color: 'var(--ink-2)', '&[aria-disabled="true"]': { opacity: 0.4 }, '&:hover': { borderColor: 'var(--ink-3)', bgcolor: 'transparent' }, '&.Mui-focusVisible': FOCUS }}>
            <Icon size={15} aria-hidden />
          </IconButton>
        );
      })}
    </Box>
  );
}
