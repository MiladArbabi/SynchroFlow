// modules/wms/src/ui/components/OperationsWorkspace.tsx
//
// OPS-UX-01 — Owner/Admin Operations workspace: six equal stage filters above
// three columns that answer "what needs me, what is running, what can start".
// Presentation only. The caller decides each task's stage and column; this file
// never claims, writes, fetches or derives warehouse state.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Box, Typography } from '@mui/material';
import { ArrowDownToLine, Boxes, ClipboardCheck, ListChecks, PackageCheck, Truck, type LucideIcon } from 'lucide-react';

export type WorkspaceStage = 'receive' | 'stow' | 'count' | 'pick' | 'pack' | 'ship';
export type WorkspaceColumn = 'attention' | 'progress' | 'ready';

export type WorkspaceItem = {
  key: string;
  stage: WorkspaceStage;
  column: WorkspaceColumn;
  node: ReactNode;
};

/** Why a stage has no number. Never shown as zero: zero means "counted, none". */
export type WorkspaceUnavailable = Partial<Record<WorkspaceStage, string>>;

export const WORKSPACE_STAGES: ReadonlyArray<{ stage: WorkspaceStage; label: string; Icon: LucideIcon }> = [
  { stage: 'receive', label: 'Receive', Icon: ArrowDownToLine },
  { stage: 'stow', label: 'Stow', Icon: Boxes },
  { stage: 'count', label: 'Count', Icon: ClipboardCheck },
  { stage: 'pick', label: 'Pick', Icon: ListChecks },
  { stage: 'pack', label: 'Pack', Icon: PackageCheck },
  { stage: 'ship', label: 'Ship', Icon: Truck },
];

const COLUMNS: ReadonlyArray<{ column: WorkspaceColumn; label: string; empty: string; dot: string }> = [
  { column: 'attention', label: 'Needs attention', empty: 'Nothing needs attention.', dot: 'var(--warning-ink)' },
  { column: 'progress', label: 'In progress', empty: 'Nothing in progress.', dot: 'var(--space-azure)' },
  { column: 'ready', label: 'Ready to start', empty: 'Nothing waiting to start.', dot: 'var(--ink-4)' },
];

/** Desktop sizes where the workspace fills the window; anything smaller flows and the page scrolls. */
export const WORKSPACE_FIT_QUERY = '(min-width: 1100px) and (min-height: 640px)';
/** Cards per page when the available height cannot be measured. */
const FALLBACK_PAGE_SIZE = 5;
const CARD_GAP = 8;
const ESTIMATED_CARD_HEIGHT = 84;

const SR_ONLY_SX = {
  position: 'absolute', width: '1px', height: '1px', p: 0, m: '-1px', overflow: 'hidden',
  clip: 'rect(0 0 0 0)', clipPath: 'inset(50%)', whiteSpace: 'nowrap', border: 0,
} as const;

const FOCUS_SX = { '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: 2 } } as const;

const TEXT_BUTTON_SX = {
  border: '1px solid var(--rule)', borderRadius: '6px', bgcolor: 'var(--surface)', color: 'var(--ink)',
  font: 'inherit', fontSize: 12, fontWeight: 500, px: 1.25, minHeight: 32, cursor: 'pointer',
  '@media (max-width: 1099.95px)': { minHeight: 44 },
  '&:hover:not(:disabled)': { bgcolor: 'var(--bg-2)' },
  '&:disabled': { color: 'var(--ink-4)', cursor: 'default' },
  ...FOCUS_SX,
} as const;

/** "Receive", "Stow"… with its icon, so a card still says its stage when no filter is on. */
export function WorkStageTag({ stage }: { stage: WorkspaceStage }) {
  const { label, Icon } = WORKSPACE_STAGES.find((entry) => entry.stage === stage)!;
  return (
    <Box component="span" sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mb: 0.25, fontSize: 11, fontWeight: 600, color: 'var(--ink-3)' }}>
      <Icon size={13} aria-hidden="true" />
      {label}
    </Box>
  );
}

function useFitsWindow(): boolean {
  const read = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && Boolean(window.matchMedia(WORKSPACE_FIT_QUERY)?.matches);
  const [fits, setFits] = useState(read);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const query = window.matchMedia(WORKSPACE_FIT_QUERY);
    if (!query?.addEventListener) return undefined;
    const update = () => setFits(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return fits;
}

/** Whole cards only, in order. A card taller than the column gets a page of its own. */
export function paginateByHeight(
  keys: readonly string[],
  heights: ReadonlyMap<string, number>,
  available: number | null,
): string[][] {
  if (keys.length === 0) return [[]];
  const pages: string[][] = [];
  if (available === null) {
    for (let i = 0; i < keys.length; i += FALLBACK_PAGE_SIZE) pages.push(keys.slice(i, i + FALLBACK_PAGE_SIZE));
    return pages;
  }
  let page: string[] = [];
  let used = 0;
  for (const key of keys) {
    const height = heights.get(key) ?? ESTIMATED_CARD_HEIGHT;
    const needed = page.length === 0 ? height : used + CARD_GAP + height;
    if (page.length > 0 && needed > available) {
      pages.push(page);
      page = [key];
      used = height;
    } else {
      page.push(key);
      used = needed;
    }
  }
  pages.push(page);
  return pages;
}

function WorkColumn({ label, dot, empty, items, unavailable, fits }: {
  label: string;
  dot: string;
  empty: string;
  items: WorkspaceItem[];
  /** Set when the chosen stage is not tracked: no number and no "nothing to do" claim. */
  unavailable?: string;
  fits: boolean;
}) {
  const headingId = useId();
  const descriptionId = useId();
  const listRef = useRef<HTMLUListElement | null>(null);
  const previousRef = useRef<HTMLButtonElement | null>(null);
  const nextRef = useRef<HTMLButtonElement | null>(null);
  const heightsRef = useRef<{ width: number; byKey: Map<string, number> }>({ width: 0, byKey: new Map() });
  const [available, setAvailable] = useState<number | null>(null);
  const [, remeasured] = useState(0);
  const [requestedPage, setRequestedPage] = useState(0);

  const keys = items.map((item) => item.key);
  const pages = paginateByHeight(keys, heightsRef.current.byKey, fits ? available : null);
  // Work can finish while someone is on the last page: show the nearest page that still exists.
  const page = Math.min(requestedPage, pages.length - 1);
  const visible = new Set(pages[page]);
  const first = pages.slice(0, page).reduce((sum, entry) => sum + entry.length, 0) + 1;

  const measure = useCallback(() => {
    const list = listRef.current;
    if (!list || !fits || list.clientHeight === 0) {
      setAvailable(null);
      return;
    }
    const cache = heightsRef.current;
    let changed = false;
    if (Math.abs(cache.width - list.offsetWidth) > 1) {
      cache.width = list.offsetWidth;
      cache.byKey.clear();
      changed = true;
    }
    list.querySelectorAll<HTMLElement>(':scope > [data-work-key]').forEach((row) => {
      const key = row.dataset.workKey as string;
      const height = Math.ceil(row.getBoundingClientRect().height);
      if (Math.abs((cache.byKey.get(key) ?? 0) - height) > 1) {
        cache.byKey.set(key, height);
        changed = true;
      }
    });
    setAvailable(list.clientHeight);
    if (changed) remeasured((n) => n + 1);
  }, [fits]);

  useLayoutEffect(measure);
  useEffect(() => {
    if (!listRef.current || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => measure());
    observer.observe(listRef.current);
    return () => observer.disconnect();
  }, [measure]);

  const go = (target: number) => {
    setRequestedPage(target);
    // The pressed button is about to be disabled at either end: keep keyboard focus in the pager.
    if (target === 0) nextRef.current?.focus();
    else if (target === pages.length - 1) previousRef.current?.focus();
  };

  return (
    <Box
      component="section"
      role="region"
      aria-labelledby={headingId}
      aria-describedby={descriptionId}
      data-surface="canvas"
      sx={{
        display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0, position: 'relative',
        border: '1px solid var(--rule)', borderRadius: '12px', bgcolor: 'var(--bg)', p: 1.5,
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.25, flexShrink: 0 }}>
        <Box component="span" aria-hidden="true" sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: dot, flexShrink: 0 }} />
        <Typography id={headingId} component="h2" sx={{ fontSize: 14, fontWeight: 600, color: 'var(--ink)' }}>{label}</Typography>
        <Typography component="span" aria-hidden="true" sx={{ ml: 'auto', fontSize: 14, fontWeight: 600, color: 'var(--ink-3)', fontVariantNumeric: 'tabular-nums' }}>
          {unavailable ? '—' : items.length}
        </Typography>
        <Box component="span" id={descriptionId} sx={SR_ONLY_SX}>
          {unavailable ?? `${items.length} ${items.length === 1 ? 'task' : 'tasks'}`}
        </Box>
      </Box>

      <Box
        component="ul"
        ref={listRef}
        sx={{
          listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: `${CARD_GAP}px`, minWidth: 0,
          // Only a single card taller than the column can overflow; it stays reachable.
          ...(fits ? { flex: '1 1 0', minHeight: 0, overflowY: 'auto' } : {}),
        }}
      >
        {items.filter((item) => visible.has(item.key)).map((item) => (
          <Box component="li" key={item.key} data-work-key={item.key} sx={{ minWidth: 0, flexShrink: 0 }}>{item.node}</Box>
        ))}
        {items.length === 0 && (
          <Typography component="li" sx={{ fontSize: 13, color: 'var(--ink-3)', py: 1 }}>{unavailable ?? empty}</Typography>
        )}
      </Box>

      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minHeight: 32, mt: 1, flexShrink: 0 }}>
        {pages.length > 1 && (
          <>
            <Typography aria-live="polite" sx={{ fontSize: 12, color: 'var(--ink-3)', fontVariantNumeric: 'tabular-nums', mr: 'auto' }}>
              {`${first}–${first + pages[page].length - 1} of ${items.length}`}
            </Typography>
            <Box component="button" type="button" ref={previousRef} aria-label={`Previous page, ${label}`}
              disabled={page === 0} onClick={() => go(page - 1)} sx={TEXT_BUTTON_SX}>
              <span aria-hidden="true">←</span> Prev
            </Box>
            <Box component="button" type="button" ref={nextRef} aria-label={`Next page, ${label}`}
              disabled={page === pages.length - 1} onClick={() => go(page + 1)} sx={TEXT_BUTTON_SX}>
              Next <span aria-hidden="true">→</span>
            </Box>
          </>
        )}
      </Box>
    </Box>
  );
}

function stageStatus(items: WorkspaceItem[]): string {
  const attention = items.filter((item) => item.column === 'attention').length;
  if (attention > 0) return `${attention} ${attention === 1 ? 'needs' : 'need'} attention`;
  const progress = items.filter((item) => item.column === 'progress').length;
  if (progress > 0) return `${progress} in progress`;
  return items.length > 0 ? `${items.length} ready to start` : '';
}

export function OperationsWorkspace({ items, unavailable = {}, shipPanel }: {
  items: WorkspaceItem[];
  unavailable?: WorkspaceUnavailable;
  /** Setup shown with the Ship filter, which has no tracked work of its own. */
  shipPanel?: ReactNode;
}) {
  const [filter, setFilter] = useState<WorkspaceStage | null>(null);
  const fits = useFitsWindow();
  const filtersRef = useRef<HTMLDivElement | null>(null);
  const shown = filter ? items.filter((item) => item.stage === filter) : items;
  const filterLabel = WORKSPACE_STAGES.find((entry) => entry.stage === filter)?.label;
  const filterUnavailable = filter && shown.length === 0 ? unavailable[filter] : undefined;

  const clearFilter = () => {
    // "Show all tasks" disappears once pressed: hand focus back to the stage it cleared.
    filtersRef.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
    setFilter(null);
  };

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0, ...(fits ? { flex: '1 1 0', minHeight: 360 } : {}) }}>
      <Box
        ref={filtersRef}
        role="group"
        aria-label="Filter by stage"
        sx={{
          display: 'grid', gap: 1, flexShrink: 0,
          gridTemplateColumns: 'repeat(6, minmax(0, 1fr))',
          '@media (max-width: 1099.95px)': { gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' },
          '@media (max-width: 599.95px)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
        }}
      >
        {WORKSPACE_STAGES.map(({ stage, label, Icon }) => {
          const stageItems = items.filter((item) => item.stage === stage);
          const missing = stageItems.length === 0 ? unavailable[stage] : undefined;
          const pressed = filter === stage;
          return (
            <Box
              key={stage}
              component="button"
              type="button"
              aria-pressed={pressed}
              onClick={() => setFilter(pressed ? null : stage)}
              sx={{
                display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', columnGap: 1, alignItems: 'center',
                textAlign: 'left', font: 'inherit', cursor: 'pointer', minWidth: 0, minHeight: 64, px: 1.5, py: 1,
                borderRadius: '10px', border: '1px solid', borderColor: pressed ? 'var(--accent)' : 'var(--rule)',
                bgcolor: pressed ? 'var(--accent-ghost)' : 'var(--surface)', color: 'var(--ink)',
                boxShadow: pressed ? 'inset 0 0 0 1px var(--accent)' : 'none',
                '&:hover': { borderColor: 'var(--accent-border)' },
                ...FOCUS_SX,
              }}
            >
              <Box component="span" sx={{ display: 'flex', alignItems: 'center', gap: 0.75, fontSize: 13, fontWeight: 600, minWidth: 0 }}>
                <Icon size={16} aria-hidden="true" />{label}
              </Box>
              {' '}
              <Box component="span" sx={{ fontSize: 24, fontWeight: 600, lineHeight: 1, fontVariantNumeric: 'tabular-nums', color: stageItems.length === 0 ? 'var(--ink-4)' : 'var(--ink)' }}>
                {missing ? '—' : stageItems.length}
              </Box>
              {' '}
              <Box component="span" sx={{ gridColumn: '1 / -1', fontSize: 12, color: stageItems.some((item) => item.column === 'attention') ? 'var(--warning-text)' : 'var(--ink-3)' }}>
                {missing ?? stageStatus(stageItems)}
              </Box>
            </Box>
          );
        })}
      </Box>

      <Box component="span" role="status" sx={SR_ONLY_SX}>{filterLabel ? `Showing ${filterLabel} only` : 'Showing all tasks'}</Box>
      {filter && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap', flexShrink: 0 }}>
          <Typography aria-hidden="true" sx={{ fontSize: 13, color: 'var(--ink-2)' }}>Showing {filterLabel} only</Typography>
          <Box component="button" type="button" onClick={clearFilter} sx={TEXT_BUTTON_SX}>Show all tasks</Box>
          {filter === 'ship' && shipPanel}
        </Box>
      )}

      <Box
        sx={{
          display: 'grid', gap: 1.5, minWidth: 0, gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
          ...(fits ? { flex: '1 1 0', minHeight: 0, gridTemplateRows: 'minmax(0, 1fr)' } : {}),
          '@media (max-width: 1099.95px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
          // Work under way is blue here; orange stays for the action to press.
          '--work-now-bg': 'color-mix(in srgb, var(--space-azure) 8%, var(--surface))',
          '--work-now-border': 'color-mix(in srgb, var(--space-azure) 40%, var(--surface))',
          '--work-now-bar': 'var(--space-azure)',
          '--work-now-text': 'var(--ink-2)',
        }}
      >
        {COLUMNS.map(({ column, label, empty, dot }) => (
          // A new filter is a new list, so each column starts at its first page.
          <WorkColumn key={`${column}:${filter ?? 'all'}`} label={label} dot={dot} empty={empty} fits={fits}
            unavailable={filterUnavailable} items={shown.filter((item) => item.column === column)} />
        ))}
      </Box>
    </Box>
  );
}
