import { Fragment, useEffect, type ReactNode } from 'react';
import { Box, Popper } from '@mui/material';

/** A stage of the order work, as the footer says it. It has no place on the floor. */
export interface MapStation {
  id: 'blocked' | 'pool' | 'staged' | 'shipped';
  label: string;
  count: number;
  notice?: string;
  quiet?: boolean;
  tone?: 'critical';
  deepLink: string;
}

/** A stage has a chip when it has words, a known zero included, or a count. */
export const mapChipStations = (stations: readonly MapStation[]) => stations.filter(s => s.notice || s.count > 0);

/** The operational chips of the Overview map, in its footer, and what an open one shows above itself. */
export function OverviewMapChips({ chips, selectedId, onSelect, onClose, panel }: {
  chips: readonly MapStation[]; selectedId: string | null; onSelect: (id: string) => void; onClose: () => void; panel: ReactNode;
}) {
  const open = chips.some(chip => chip.id === selectedId);
  const chipElement = () => document.querySelector<HTMLElement>(`[data-map-notice="${selectedId}"]`);
  // Not modal: the map and its legend stay usable. Escape closes, and focus that was in the list returns to its chip.
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.activeElement?.closest('[data-map-chip-panel]')) chipElement()?.focus();
      onClose();
    };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  });
  return (
    <Box data-map-chips="" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.75, minWidth: 0 }}>
      {chips.map(chip => {
        const ink = chip.quiet ? 'var(--ink-3)' : chip.tone === 'critical' ? 'var(--critical-ink)' : chip.notice ? 'var(--space-azure)' : 'var(--ink-3)';
        return (
          <Fragment key={chip.id}>
          <Box component="button" type="button" data-map-notice={chip.id}
            aria-pressed={selectedId === chip.id} aria-expanded={selectedId === chip.id}
            data-notice-tone={chip.quiet ? 'default' : chip.tone === 'critical' ? 'critical' : chip.notice ? 'progress' : 'default'}
            onClick={() => onSelect(chip.id)}
            sx={{ font: 'inherit', fontSize: 12, fontWeight: 600, lineHeight: '18px', minHeight: { xs: 44, sm: 30 }, maxWidth: '100%', textAlign: 'left',
              display: 'flex', alignItems: 'center', gap: 0.75, px: 1, color: 'var(--ink)', bgcolor: 'var(--bg)', borderRadius: '6px', cursor: 'pointer',
              border: `1.5px solid ${chip.quiet ? 'var(--rule-2)' : ink}`, '&:hover, &[aria-pressed="true"]': { bgcolor: 'var(--surface)' },
              '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '2px' } }}>
            <Box component="span" aria-hidden="true" sx={{ width: 9, height: 9, borderRadius: '2px', bgcolor: ink, flexShrink: 0 }} />
            {chip.notice ?? `${chip.count} ${chip.label}`}
          </Box>
          {/* In place after its chip, so Tab goes from the chip into the list and on to the next chip. */}
          {selectedId === chip.id && (
            <Popper open disablePortal placement="top-start" anchorEl={chipElement} popperOptions={{ strategy: 'fixed' }} data-map-chip-panel=""
              modifiers={[{ name: 'offset', options: { offset: [0, 6] } }]}
              sx={{ zIndex: 1300, width: 'min(300px, calc(100vw - 24px))', maxHeight: '60vh', overflowY: 'auto' }}>
              {panel}
            </Popper>
          )}
          </Fragment>
        );
      })}
    </Box>
  );
}
