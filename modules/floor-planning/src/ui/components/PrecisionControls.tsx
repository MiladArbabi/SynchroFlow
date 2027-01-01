// modules/floor-planning/src/ui/components/PrecisionControls.tsx
// MAP-02 M03 — the grid and snapping settings, and the align and distribute buttons.
import { useId, useState } from 'react';
import { Box, Button, IconButton, Popover, TextField, Typography } from '@mui/material';
import {
  AlignEndHorizontal, AlignEndVertical, AlignHorizontalSpaceBetween, AlignStartHorizontal, AlignStartVertical, AlignVerticalSpaceBetween, Grid3x3,
} from 'lucide-react';
import { GRID_SPACINGS, type ArrangeAction, type ArrangePlan, type PrecisionSettings } from './precision.js';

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

const REASON_SX = { mt: 0.75, fontSize: 11, lineHeight: 1.4, color: 'var(--ink-3)' } as const;

/** `reasons`: why an action is not possible now. Such a button stays reachable, so that hover, keyboard and touch all get the explanation. */
export function ArrangeButtons({ count, disabled, reasons, onArrange }: { count: number; disabled: boolean; reasons: Partial<Record<ArrangeAction, string>>; onArrange: (action: ArrangeAction) => void }) {
  const [explained, setExplained] = useState<ArrangeAction | null>(null);
  const id = useId();
  const why = (action: ArrangeAction) => reasons[action] ?? ((action === 'horizontal' || action === 'vertical') && count < 3 ? 'Select three or more to make the space between them equal.' : undefined);
  const reason = explained && !disabled ? why(explained) : undefined;
  return (
    <Box>
    <Box role="group" aria-label="Align and distribute" onMouseLeave={() => setExplained(null)} sx={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 0.5, mt: 0.75 }}>
      {ARRANGE.map(([action, label, Icon]) => {
        return (
          <IconButton key={action} size="small" aria-label={label} title={why(action) ? `${label}: ${why(action)}` : label} disabled={disabled} aria-disabled={why(action) ? true : undefined} onClick={() => onArrange(action)}
            aria-describedby={reason && explained === action ? id : undefined}
            onMouseEnter={() => setExplained(action)} onFocus={() => setExplained(action)} onBlur={() => setExplained(null)}
            sx={{ height: 30, borderRadius: '6px', border: '1px solid var(--rule-2)', color: 'var(--ink-2)', '&[aria-disabled="true"]': { opacity: 0.4 }, '&:hover': { borderColor: 'var(--ink-3)', bgcolor: 'transparent' }, '&.Mui-focusVisible': FOCUS }}>
            <Icon size={15} aria-hidden />
          </IconButton>
        );
      })}
    </Box>
    {reason && <Typography id={id} data-testid="arrange-reason" sx={REASON_SX}>{reason}</Typography>}
    </Box>
  );
}

type GapAxis = 'x' | 'y';
export type GapState = { gap: number | 'mixed' } | { reason: string };
const gapText = (state: GapState) => 'gap' in state && state.gap !== 'mixed' ? String(state.gap) : '';

/**
 * P2-4: the space between edges, in metres. Typing previews it; Enter or leaving the field saves it once, Escape puts
 * everything back. `onPreview` returns why a value is not possible, and shows nothing then.
 */
export function GapFields({ gaps, disabled, onPreview, onCommit, onCancel }: {
  gaps: Record<GapAxis, GapState>; disabled: boolean; onPreview: (axis: GapAxis, gap: number) => ArrangePlan; onCommit: () => void; onCancel: () => void;
}) {
  const [draft, setDraft] = useState<{ axis: GapAxis; text: string; error: string | null } | null>(null);
  const errorId = useId();
  const change = (axis: GapAxis, text: string) => {
    const value = /^\d*(?:[.,]\d{0,3})?$/.test(text) && /\d/.test(text) ? Number(text.replace(',', '.')) : NaN;
    // An empty field is not a value yet: the locations stand where they were.
    if (!Number.isFinite(value)) { onCancel(); setDraft({ axis, text, error: text.trim() ? 'Enter 0 or more, in metres.' : null }); return; }
    const plan = onPreview(axis, value);
    setDraft({ axis, text, error: 'reason' in plan ? plan.reason : null });
  };
  const finish = (save: boolean) => { if (!draft) return; if (save && !draft.error) onCommit(); else onCancel(); setDraft(null); };
  const field = (axis: GapAxis, label: string) => {
    const state = gaps[axis], mine = draft?.axis === axis ? draft : null, reason = 'reason' in state ? state.reason : null;
    return (
      <TextField size="small" label={`${label} (m)`} value={mine ? mine.text : gapText(state)} disabled={!!reason && !mine} title={reason ?? undefined} error={!!mine?.error}
        placeholder={'gap' in state && state.gap === 'mixed' ? 'Mixed' : '–'} InputLabelProps={{ shrink: true }}
        inputProps={{ readOnly: disabled, inputMode: 'decimal', autoComplete: 'off', 'aria-describedby': mine?.error ? errorId : undefined, style: { fontSize: 12, height: 14 } }}
        onChange={event => change(axis, event.target.value)} onBlur={() => finish(true)}
        onKeyDown={event => {
          if (event.key === 'Enter') { event.preventDefault(); if (!draft?.error) finish(true); }
          else if (event.key === 'Escape' && draft) { event.preventDefault(); event.stopPropagation(); finish(false); }
          else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            const text = mine?.text ?? gapText(state);
            if (disabled || !text.trim()) return; // different gaps have no number to start from
            const from = Number(text.replace(',', '.')) || 0, step = (event.shiftKey ? 100 : 10) * (event.key === 'ArrowUp' ? 1 : -1);
            change(axis, String(Math.max(0, Math.round(from * 1000) + step) / 1000));
          }
        }} />
    );
  };
  return (
    <Box role="group" aria-label="Space between">
      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 1, mt: 1.25 }}>{field('x', 'Horizontal gap')}{field('y', 'Vertical gap')}</Box>
      {draft?.error && <Typography id={errorId} role="status" data-testid="gap-error" sx={{ ...REASON_SX, color: 'var(--critical-text)' }}>{draft.error}</Typography>}
    </Box>
  );
}
