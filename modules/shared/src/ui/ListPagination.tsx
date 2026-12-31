// modules/shared/src/ui/ListPagination.tsx
//
// The list footer of the Outbound ledger (modules-ux-playbook §6), with real
// buttons. The page-size choice is shown only where the list offers one.
import { Box, Typography } from '@mui/material';

/** Beyond this many pages the numbers give way to "Page x of y". */
const NUMBERED_LIMIT = 7;

const button = (on: boolean, disabled = false) => ({
  px: 1.5, py: 0.5, minHeight: 28, borderRadius: '6px', font: 'inherit', fontSize: 12,
  fontWeight: on ? 600 : 400, border: '1px solid', borderColor: on ? 'var(--accent)' : 'var(--rule)',
  bgcolor: on ? 'var(--accent)' : 'var(--surface)', color: on ? 'var(--accent-ink)' : 'var(--ink-3)',
  cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.4 : 1,
  '@media (pointer: coarse)': { minHeight: 44 },
});

export function ListPagination({ page, perPage, total, noun, onPage, perPageOptions, onPerPage }: {
  page: number; perPage: number; total: number; noun: string;
  onPage: (page: number) => void;
  perPageOptions?: number[];
  onPerPage?: (perPage: number) => void;
}) {
  const pageCount = Math.ceil(total / perPage);
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1, px: 2, py: 0.75, bgcolor: 'var(--bg-2)', borderTop: '1px solid var(--rule)', flexShrink: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
        <Typography sx={{ fontSize: 11, color: 'var(--ink-3)' }}>
          {total === 0 ? `0 ${noun}` : `${(page - 1) * perPage + 1}-${Math.min(page * perPage, total)} of ${total} ${noun}`}
        </Typography>
        {perPageOptions && onPerPage && (
          <Box role="group" aria-label="Rows per page" sx={{ display: 'flex', gap: 0.5 }}>
            {perPageOptions.map(n => (
              <Box key={n} component="button" type="button" aria-pressed={n === perPage} onClick={() => onPerPage(n)}
                sx={{ ...button(false), px: 1, fontSize: 11, ...(n === perPage ? { borderColor: 'var(--accent)', bgcolor: 'var(--accent-ghost)', color: 'var(--accent-text)', fontWeight: 600 } : {}) }}>
                {n}
              </Box>
            ))}
          </Box>
        )}
      </Box>
      {pageCount > 1 && (
        <Box component="nav" aria-label="Pagination" sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
          <Box component="button" type="button" disabled={page <= 1} onClick={() => onPage(page - 1)} sx={button(false, page <= 1)}>← Prev</Box>
          {pageCount <= NUMBERED_LIMIT ? Array.from({ length: pageCount }, (_, i) => (
            <Box key={i} component="button" type="button" aria-current={i + 1 === page ? 'page' : undefined} onClick={() => onPage(i + 1)} sx={button(i + 1 === page)}>{i + 1}</Box>
          )) : <Typography sx={{ fontSize: 11, color: 'var(--ink-3)', px: 0.5 }}>Page {page} of {pageCount}</Typography>}
          <Box component="button" type="button" disabled={page >= pageCount} onClick={() => onPage(page + 1)} sx={button(false, page >= pageCount)}>Next →</Box>
        </Box>
      )}
    </Box>
  );
}
