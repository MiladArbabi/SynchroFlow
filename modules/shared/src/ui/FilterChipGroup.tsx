// modules/shared/src/ui/FilterChipGroup.tsx
//
// The canonical filter chip group. Extracted verbatim from the Outbound ledger
// (apps/frontend/src/pages/ft2-pages/OrdersOutboundPage.tsx) so Outbound and
// the Problem Center share ONE implementation and one set of styles — the
// chips must stay visually identical on both surfaces.
import { Box } from '@mui/material';

export function FilterChipGroup<T extends string>({ label, options, active, onSelect }: {
  label: string;
  options: { key: T; label: string }[];
  /** One key, or the set of keys that are on when several filters combine. */
  active: T | ReadonlySet<T>;
  onSelect: (key: T) => void;
}) {
  const on = (key: T) => (typeof active === 'string' ? active === key : active.has(key));
  return (
    <Box role="group" aria-label={label} sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
      {options.map(option => (
        <Box
          key={option.key}
          component="button"
          type="button"
          aria-pressed={on(option.key)}
          onClick={() => onSelect(option.key)}
          sx={{
            px: 1.5, py: 0.625, borderRadius: '6px', cursor: 'pointer',
            fontSize: 12, fontWeight: 500, fontFamily: 'inherit', minHeight: 32,
            bgcolor: on(option.key) ? 'var(--accent)' : 'var(--surface)',
            color: on(option.key) ? 'var(--accent-ink)' : 'var(--ink-3)',
            border: '1px solid',
            borderColor: on(option.key) ? 'var(--accent)' : 'var(--rule)',
            transition: 'all 0.12s ease',
            '@media (pointer: coarse)': { minHeight: 44 },
          }}
        >
          {option.label}
        </Box>
      ))}
    </Box>
  );
}

export default FilterChipGroup;
