// modules/shared/src/ui/ListSort.tsx
//
// Column sorting of a list, as the Order Pool does it (UX-COMPLIANCE-01): the
// heading is a button, the sorted column takes the accent colour and an arrow,
// a new column starts ascending and every sort returns to page one. A list
// sorted here must hold every row it can show; a paged or capped server list
// sorts on the server or not at all.
import { Box, Typography } from '@mui/material';

export type SortDir = 'asc' | 'desc';
export type ListSort<K extends string = string> = { key: K; dir: SortDir };

export function SortHeader({ label, active, dir, onClick }: { label: string; active: boolean; dir: SortDir; onClick: () => void }) {
  return (
    <Box component="button" type="button" onClick={onClick}
      sx={{ display: 'flex', alignItems: 'center', gap: 0.5, cursor: 'pointer', minHeight: 32, '@media (pointer: coarse)': { minHeight: 44 }, px: 0, py: 0, bgcolor: 'transparent', border: 0, fontFamily: 'inherit', textAlign: 'left' }}>
      <Typography component="span" sx={{ fontSize: 11, fontWeight: 500, letterSpacing: { xs: 0, lg: '0.06em' }, textTransform: 'uppercase', color: active ? 'var(--accent)' : 'var(--ink-3)' }}>
        {label}
      </Typography>
      {active && <Typography component="span" aria-hidden sx={{ fontSize: 11, color: 'var(--accent-text)' }}>{dir === 'asc' ? '↑' : '↓'}</Typography>}
    </Box>
  );
}

export function nextSort<K extends string>(sort: ListSort<K> | null, key: K): ListSort<K> {
  return { key, dir: sort?.key === key && sort.dir === 'asc' ? 'desc' : 'asc' };
}

/** A sorted copy. Unknown or empty values stay last in both directions. */
export function sortRows<T>(rows: readonly T[], value: (row: T) => string | number | null | undefined, dir: SortDir): T[] {
  const unknown = (v: unknown) => v === null || v === undefined || v === '' || Number.isNaN(v);
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = value(a), y = value(b);
    if (unknown(x) || unknown(y)) return unknown(x) === unknown(y) ? 0 : unknown(x) ? 1 : -1;
    return sign * (typeof x === 'number' && typeof y === 'number' ? x - y
      : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' }));
  });
}
