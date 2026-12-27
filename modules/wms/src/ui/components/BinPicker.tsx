// OPS-UX-01 (JC3, JC4) — the one way to choose bins for a count: groups, search
// and pages that fit the window. The caller owns the selection, so it survives
// paging, filters and leaving this view.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { Box } from '@mui/material';
import { ActionButton, FilterChipGroup } from '@lasyncro/shared/ui';

export interface PickerBin { code: string; detail?: string }
export interface PickerGroup<K extends string = string> { key: K; label: string; bins: PickerBin[]; unavailable?: boolean }

const GAP = 8;
const SEARCH_FROM = 25;
const WINDOW_MAX_HEIGHT = 660;

/**
 * Whole rows that fit the dialog, after everything else in it has its space.
 * Without layout (tests) it returns the fallback; a short window keeps minRows
 * and scrolls instead of shrinking targets.
 */
export function useFitRows(ref: RefObject<HTMLElement | null>, rowHeight: number, gap: number, fallback: number, minRows = 3): { rows: number; width: number } {
  const [fit, setFit] = useState({ rows: fallback, width: 0 });
  const measure = useCallback(() => {
    const list = ref.current;
    const paper = list?.closest<HTMLElement>('[role="dialog"]');
    if (!list || !paper || list.clientHeight === 0) return;
    const others = Array.from(paper.children).reduce((sum, child) => {
      const el = child as HTMLElement;
      return sum + (el.contains(list) ? el.scrollHeight - list.offsetHeight : el.offsetHeight);
    }, 0);
    const limit = Math.min(WINDOW_MAX_HEIGHT, window.innerHeight - (window.innerWidth <= 600 ? 56 : 68));
    const rows = Math.max(minRows, Math.floor((limit - others + gap) / (rowHeight + gap)));
    const width = list.clientWidth;
    setFit((prev) => (prev.rows === rows && prev.width === width ? prev : { rows, width }));
  }, [ref, rowHeight, gap, minRows]);
  useLayoutEffect(measure);
  useEffect(() => {
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure]);
  return fit;
}

export function PageControls({ page, pageSize, total, noun, onPage, children }: {
  page: number; pageSize: number; total: number; noun: string; onPage: (page: number) => void; children?: React.ReactNode;
}) {
  const previousRef = useRef<HTMLButtonElement | null>(null);
  const nextRef = useRef<HTMLButtonElement | null>(null);
  const pages = Math.ceil(total / pageSize);
  if (pages <= 1 && !children) return null;
  const go = (target: number) => {
    onPage(target);
    // The pressed button is disabled at either end: keep focus in the pager.
    if (target === 0) nextRef.current?.focus();
    else if (target === pages - 1) previousRef.current?.focus();
  };
  return (
    <Box sx={{ mt: 1.5, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, fontSize: 12.5, color: 'var(--ink-3)', fontVariantNumeric: 'tabular-nums' }}>
      {children}
      {pages > 1 && (
        <Box sx={{ ml: 'auto', display: 'flex', alignItems: 'center', gap: 1 }}>
          <span>{page * pageSize + 1}–{Math.min(total, (page + 1) * pageSize)} of {total}</span>
          <ActionButton ref={previousRef} tone="secondary" size="adaptive" aria-label={`Previous ${noun}`} disabled={page === 0} onClick={() => go(page - 1)}>← Prev</ActionButton>
          <ActionButton ref={nextRef} tone="secondary" size="adaptive" aria-label={`Next ${noun}`} disabled={page >= pages - 1} onClick={() => go(page + 1)}>Next →</ActionButton>
        </Box>
      )}
    </Box>
  );
}

export function BinPicker<K extends string>({ groups, group, onGroup, selected, onChange, disabled }: {
  groups: PickerGroup<K>[];
  group: K;
  onGroup: (key: K) => void;
  selected: ReadonlySet<string>;
  onChange: (selected: Set<string>) => void;
  disabled?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [requestedPage, setPage] = useState(0);
  const [activeCode, setActiveCode] = useState<string | null>(null);
  const listRef = useRef<HTMLElement | null>(null);
  const shown = groups.filter((g) => g.bins.length > 0);
  const current = shown.find((g) => g.key === group) ?? shown[0];
  const detailed = Boolean(current?.unavailable || current?.bins.some((b) => b.detail));
  const narrow = typeof window !== 'undefined' && window.innerWidth <= 600;
  const rowHeight = narrow ? 44 : 40;
  const { rows, width } = useFitRows(listRef, rowHeight, GAP, 8);
  const columns = width === 0 ? (detailed ? 3 : 6) : Math.max(detailed ? 1 : 2, Math.floor((width + GAP) / (detailed ? 260 : 132)));
  if (!current) return null;

  const needle = query.trim().toLowerCase();
  const matches = needle ? current.bins.filter((b) => b.code.toLowerCase().includes(needle)) : current.bins;
  const pageSize = rows * columns;
  const page = Math.min(requestedPage, Math.max(0, Math.ceil(matches.length / pageSize) - 1));
  const visible = matches.slice(page * pageSize, (page + 1) * pageSize);
  const allSelected = matches.length > 0 && matches.every((b) => selected.has(b.code));
  const tabStop = visible.some((b) => b.code === activeCode) ? activeCode : visible[0]?.code;

  const set = (codes: string[], on: boolean) => {
    const next = new Set(selected);
    codes.forEach((code) => (on ? next.add(code) : next.delete(code)));
    onChange(next);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns }[event.key];
    const tiles = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
    const from = tiles.indexOf(document.activeElement as HTMLButtonElement);
    if (from < 0 || (step === undefined && event.key !== 'Home' && event.key !== 'End')) return;
    event.preventDefault();
    const to = event.key === 'Home' ? 0 : event.key === 'End' ? tiles.length - 1 : from + (step ?? 0);
    tiles[to]?.focus();
  };
  const tileSx = {
    display: 'flex', alignItems: 'center', gap: 1, width: '100%', minWidth: 0, height: rowHeight, px: 1.25, borderRadius: '6px',
    border: '1px solid var(--rule-2)', bgcolor: 'var(--surface)', color: 'var(--ink)', fontFamily: 'inherit', fontSize: 13, fontWeight: 500, textAlign: 'left',
  } as const;
  const gridSx = { listStyle: 'none', m: 0, p: 0, display: 'grid', gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gap: `${GAP}px` };
  const code = (text: string) => <Box component="span" title={text} sx={{ flexShrink: 0, maxWidth: detailed ? '60%' : 'calc(100% - 24px)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{text}</Box>;
  const detail = (text?: string) => text && <Box component="span" title={text} sx={{ ml: 'auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12, fontWeight: 400, color: 'var(--ink-3)' }}>{text}</Box>;

  return (
    <Box sx={{ minWidth: 0 }}>
      {(shown.length > 1 || current.bins.length >= SEARCH_FROM) && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.25, mb: 1.5,
          '& [role=group]': { flexWrap: 'wrap' }, '@media (max-width: 600px), (pointer: coarse)': { '& [role=group] button': { minHeight: 44 } } }}>
          {shown.length > 1 && (
            <FilterChipGroup label="Show bins" active={current.key} onSelect={(key) => { onGroup(key); setPage(0); }}
              options={shown.map((g) => ({ key: g.key, label: `${g.label} ${g.bins.length}` }))} />
          )}
          {shown.some((g) => g.bins.length >= SEARCH_FROM) && (
            <Box component="input" type="search" aria-label="Find a bin" placeholder="Find a bin" value={query} autoComplete="off"
              onChange={(event: { target: { value: string } }) => { setQuery(event.target.value); setPage(0); }}
              sx={{ flex: '1 1 170px', minWidth: 0, height: 36, px: 1.25, border: '1px solid var(--rule-2)', borderRadius: '6px', bgcolor: 'var(--bg)', color: 'var(--ink)', fontFamily: 'inherit', fontSize: 13,
                '&::placeholder': { color: 'var(--ink-3)', opacity: 1 }, '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '1px' },
                '@media (max-width: 600px), (pointer: coarse)': { height: 44, fontSize: 16 } }} />
          )}
        </Box>
      )}

      {current.unavailable ? (
        <Box component="ul" ref={listRef} aria-label="Bins not available" sx={gridSx}>
          {visible.map((b) => <Box component="li" key={b.code} sx={{ ...tileSx, bgcolor: 'var(--bg-2)' }}>{code(b.code)}{detail(b.detail)}</Box>)}
        </Box>
      ) : (
        <Box role="group" ref={listRef} aria-label="Bins" onKeyDown={onKeyDown} sx={gridSx}>
          {visible.map((b) => {
            const on = selected.has(b.code);
            return (
              <Box component="button" type="button" key={b.code} aria-pressed={on} disabled={disabled}
                tabIndex={b.code === tabStop ? 0 : -1} onFocus={() => setActiveCode(b.code)} onClick={() => set([b.code], !on)}
                sx={{ ...tileSx, cursor: 'pointer', ...(on && { borderColor: 'var(--accent)', bgcolor: 'var(--accent-ghost)' }),
                  '&:disabled': { cursor: 'not-allowed', opacity: 0.55 }, '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '1px' } }}>
                <Box component="span" aria-hidden="true" sx={{ display: 'grid', placeItems: 'center', width: 16, height: 16, flexShrink: 0, borderRadius: '4px', border: '1.5px solid', borderColor: on ? 'var(--accent)' : 'var(--ink-3)', bgcolor: on ? 'var(--accent)' : 'transparent' }}>
                  {on && <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--accent-ink)" strokeWidth="1.8"><path d="M1.5 5.2 4 7.6 8.5 2.6" /></svg>}
                </Box>
                {code(b.code)}{detail(b.detail)}
              </Box>
            );
          })}
        </Box>
      )}
      {matches.length === 0 && <Box role="status" sx={{ fontSize: 13, color: 'var(--ink-3)' }}>No bin matches.</Box>}

      <PageControls page={page} pageSize={pageSize} total={matches.length} noun="bins" onPage={setPage}>
        {!current.unavailable && matches.length > 1 && (
          <ActionButton tone="secondary" size="adaptive" disabled={disabled} onClick={() => set(matches.map((b) => b.code), !allSelected)}>
            {allSelected ? `Clear ${matches.length}` : `Select all ${matches.length}`}
          </ActionButton>
        )}
      </PageControls>
    </Box>
  );
}
