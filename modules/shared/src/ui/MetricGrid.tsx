// modules/shared/src/ui/MetricGrid.tsx
//
// Comparable metrics as equal tiles, value first (UX-CONSISTENCY-01). Theme
// tokens only: values are neutral and tiles are static, never controls. Columns follow the grid's own width.
import type { ReactNode } from 'react';
import { Box } from '@mui/material';

export type Metric = {
  label: string; value: ReactNode;
  /** The value is a "no data" phrase, not a figure. */ unknown?: boolean;
};

export function MetricGrid({ metrics, oneRow = false }: { metrics: Metric[]; /** All tiles on one row when the grid is wide enough for them. */ oneRow?: boolean }) {
  // Two across on small widths; three or four when that leaves no orphan tile.
  const wide = metrics.length % 3 === 0 ? 3 : metrics.length === 4 ? 4 : 2;
  return (
    <Box sx={{ containerType: 'inline-size', minWidth: 0 }}>
      <Box component="dl" sx={{ m: 0, display: 'grid', gap: 1, gridAutoRows: '1fr', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
        '@container (min-width: 420px)': { gridTemplateColumns: `repeat(${wide}, minmax(0, 1fr))` },
        ...(oneRow ? { '@container (min-width: 700px)': { gridTemplateColumns: `repeat(${metrics.length}, minmax(0, 1fr))` } } : {}) }}>
        {metrics.map((metric) => (
          <Box key={metric.label} sx={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: '2px', minWidth: 0, px: 1.5, py: 1,
            bgcolor: 'var(--bg-2)', border: '1px solid var(--rule)', borderRadius: '8px' }}>
            {/* The label precedes the value for screen readers; the value is shown first. */}
            <Box component="dt" sx={{ fontSize: 11, fontWeight: 500, lineHeight: 1.3, color: 'var(--ink-3)' }}>{metric.label}</Box>
            <Box component="dd" sx={{ order: -1, m: 0, fontSize: metric.unknown ? 13 : 20, fontWeight: metric.unknown ? 400 : 600, lineHeight: '24px', color: metric.unknown ? 'var(--ink-3)' : 'var(--ink)', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }}>{metric.value}</Box>
          </Box>
        ))}
      </Box>
    </Box>
  );
}
