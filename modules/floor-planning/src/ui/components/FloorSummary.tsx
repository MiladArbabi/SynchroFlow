// modules/floor-planning/src/ui/components/FloorSummary.tsx
import { useState } from 'react';
import { Box, Typography } from '@mui/material';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { INSPECTOR_WIDTH, PANEL_GAP, PANEL_SX } from './workspaceLayout.js';

/** MAP-02 04.1: shown while nothing is selected. One line; the full list opens on demand. */
export function FloorSummary({ size, unplaced, overlaps, outsideCodes, blockedAccess = [], onSelectOverlap }: {
  size: string | null;
  unplaced: number;
  overlaps: ReadonlyArray<[string, string]>;
  outsideCodes: readonly string[];
  /** Racks whose access space is not free (P5-6). */
  blockedAccess?: readonly string[];
  onSelectOverlap: (codes: [string, string]) => void;
}) {
  const [open, setOpen] = useState(false);
  const issues: string[] = [];
  if (unplaced > 0) issues.push(`${unplaced} zone${unplaced !== 1 ? 's' : ''} not placed on the floor`);
  if (outsideCodes.length > 0) issues.push(outsideCodes.length === 1
    ? `${outsideCodes[0]} is outside the floor` : `${outsideCodes.length} locations are outside the floor`);
  if (blockedAccess.length > 0) issues.push(blockedAccess.length === 1
    ? `Access space of ${blockedAccess[0]} is not free` : `Access space of ${blockedAccess.length} racks is not free`);
  const total = issues.length + overlaps.length;
  const pairSx = { font: 'inherit', fontSize: 11, color: 'var(--ink-2)', bgcolor: 'transparent', cursor: 'pointer', textAlign: 'left', overflowWrap: 'anywhere',
    '&:hover': { color: 'var(--accent-text)' }, '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '1px' } } as const;
  return (
    <Box role="region" aria-label="Floor summary" sx={{ ...PANEL_SX, position: 'absolute', top: PANEL_GAP, right: PANEL_GAP, zIndex: 9,
      width: 'max-content', maxWidth: `min(${INSPECTOR_WIDTH}px, calc(100% - ${PANEL_GAP * 2}px))`, maxHeight: `calc(100% - ${PANEL_GAP * 2}px)`, overflowY: 'auto', boxSizing: 'border-box', px: 1.25, py: 0.75 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 1 }}>
        {size && <Typography component="span" sx={{ fontSize: 11, fontWeight: 600, color: 'var(--ink)' }}>{size}</Typography>}
        <Box component="button" type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}
          sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, p: 0, border: 0, bgcolor: 'transparent', font: 'inherit', fontSize: 11, color: 'var(--ink-3)', cursor: 'pointer',
            '&:hover': { color: 'var(--ink)' }, '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '2px' } }}>
          {/* A hollow square, like the outline on the plan: work alerts are filled diamonds, and this is not one. */}
          <Box component="span" aria-hidden sx={{ width: 8, height: 8, boxSizing: 'border-box', flexShrink: 0, ...(total ? { border: '2px solid var(--warning-text)' } : { borderRadius: '50%', bgcolor: 'var(--good-ink)' }) }} />
          {total === 0 ? 'Layout health: All good' : `Layout health: ${total} to check`}
          {open ? <ChevronUp size={12} aria-hidden /> : <ChevronDown size={12} aria-hidden />}
        </Box>
      </Box>
      {!open && total > 0 && (
        <Box sx={{ mt: 0.5, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.5 }}>
          {issues.map(issue => <Typography key={issue} component="span" sx={{ fontSize: 11, color: 'var(--ink-3)' }}>{issue}</Typography>)}
          {overlaps.slice(0, 2).map(([first, second]) => (
            <Box key={`${first}|${second}`} component="button" type="button" title="Select both locations" onClick={() => onSelectOverlap([first, second])}
              sx={{ ...pairSx, px: 0.75, py: 0.125, border: '1px solid var(--rule)', borderRadius: '6px' }}>{first} + {second}</Box>
          ))}
        </Box>
      )}
      {open && (total === 0
        ? <Typography sx={{ mt: 0.5, fontSize: 11, color: 'var(--ink-3)' }}>No overlaps, nothing outside the floor and nothing left to place.</Typography>
        : <Box component="ul" sx={{ m: 0, mt: 0.75, p: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 0.5 }}>
          {issues.map(issue => <Typography key={issue} component="li" sx={{ fontSize: 11, color: 'var(--ink-3)' }}>{issue}</Typography>)}
          {overlaps.map(([first, second]) => (
            <li key={`${first}|${second}`}>
              <Box component="button" type="button" title="Select both locations" onClick={() => onSelectOverlap([first, second])}
                sx={{ ...pairSx, p: 0, border: 0 }}>{first} and {second} overlap</Box>
            </li>
          ))}
        </Box>)}
    </Box>
  );
}
