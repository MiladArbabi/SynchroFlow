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
  active: T;
  onSelect: (key: T) => void;
}) {
  return (
    <Box role="group" aria-label={label} sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
      {options.map(option => (
        <Box
          key={option.key}
          component="button"
          type="button"
          aria-pressed={active === option.key}
          onClick={() => onSelect(option.key)}
          sx={{
            px: 1.5, py: 0.625, borderRadius: '6px', cursor: 'pointer',
            fontSize: 12, fontWeight: 500, fontFamily: 'inherit',
            bgcolor: active === option.key ? 'var(--accent)' : 'var(--surface)',
            color: active === option.key ? 'var(--accent-ink)' : 'var(--ink-3)',
            border: '1px solid',
            borderColor: active === option.key ? 'var(--accent)' : 'var(--rule)',
            transition: 'all 0.12s ease',
          }}
        >
          {option.label}
        </Box>
      ))}
    </Box>
  );
}

export default FilterChipGroup;
