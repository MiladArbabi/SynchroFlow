// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 1 — MI-D20 / MI-D21 / MI-D27.
//
// The single Global Search instance, mounted in the persistent TopNav (via
// OpsConsoleButton, which keeps Cmd/Ctrl+K ownership). Discovery only: Order,
// Batch and Product open the canonical in-place entity inspection; Location
// opens the existing authorized Floor Planning spatial inspection. Category
// pills filter at the backend source (useGlobalSearch → `type`).
//
// Selectively recovered from GlobalQuickScan (c4633d7e7, unverified backup —
// not merged or restored).
import { type Ref, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Box, Typography } from '@mui/material';
import { useNavigate } from 'react-router-dom';

import { useAppTheme } from '../../hooks/useAppTheme';
import { useFreeScanExecution } from '../../runtime/freeScan/freeScanExecutionContext';
import { WAREHOUSE_BROWSER } from '../../runtime/warehouseBrowserRoutes';
import { useWarehouseScannerBusy } from '../../utils/warehouseScannerOwnership';
import { useEntityInspection } from './useEntityInspection';
import { useGlobalSearch, type GlobalSearchCategory, type GlobalSearchResult } from './useGlobalSearch';

const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
export const OPS_SEARCH_HINT = 'FIND ORDER, SKU, BARCODE OR BATCH';
const MAX_RESULTS = 6;

const CATEGORIES: ReadonlyArray<{ id: GlobalSearchCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'variant', label: 'Products' },
  { id: 'order', label: 'Orders' },
  { id: 'location', label: 'Locations' },
  { id: 'batch', label: 'Batches' },
];

/**
 * MI-D21 — Global Search yields to scanner ownership: any Free Scan surface or
 * execution, and Warehouse execution (Pick / Stow / Count) scanner ownership.
 */
export function useGlobalSearchSuspended(): boolean {
  const freeScan = useFreeScanExecution();
  const warehouseScannerBusy = useWarehouseScannerBusy();
  return Boolean(freeScan?.active || freeScan?.scannerOwned || freeScan?.executionActive || warehouseScannerBusy);
}

/** The existing authorized spatial inspection destination for one location. */
export function locationInspectionPath(locationCode: string): string {
  return `${WAREHOUSE_BROWSER.floorPlanning}?location=${encodeURIComponent(locationCode)}`;
}

function typeLabel(type: GlobalSearchResult['type']): string {
  return type === 'variant' ? 'PRODUCT' : type.toUpperCase();
}

function StateLine({ children }: { children: React.ReactNode }) {
  const pal = useAppTheme();
  return (
    <Typography sx={{ fontFamily: MONO, fontSize: 11, color: pal.ink4, px: 1.5, py: 1.25 }}>
      {children}
    </Typography>
  );
}

export function GlobalSearch({
  focusRequest = 0,
  closeRequest = 0,
  locationsAllowed = false,
  onIntentChange,
  inputRef: externalInputRef,
}: {
  /** Each increment above zero focuses search (Cmd/Ctrl+K); zero never does. */
  focusRequest?: number;
  /** C03 — each increment above zero closes search: clears the query and releases focus. */
  closeRequest?: number;
  /** Caller-resolved spatial inspection access (Floor Planning). */
  locationsAllowed?: boolean;
  onIntentChange?: (active: boolean) => void;
  inputRef?: Ref<HTMLInputElement | null>;
}) {
  const pal = useAppTheme();
  const navigate = useNavigate();
  const suspended = useGlobalSearchSuspended();
  const inspection = useEntityInspection();
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useImperativeHandle<HTMLInputElement | null, HTMLInputElement | null>(externalInputRef, () => inputRef.current, []);

  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<GlobalSearchCategory>('all');
  const [activeIndex, setActiveIndex] = useState(-1);
  const [focused, setFocused] = useState(false);

  const effectiveCategory: GlobalSearchCategory =
    category === 'location' && !locationsAllowed ? 'all' : category;
  const categories = CATEGORIES.filter((c) => c.id !== 'location' || locationsAllowed);

  const search = useGlobalSearch(query, !suspended, effectiveCategory);
  const trimmed = query.trim();
  const showResults = !suspended && trimmed.length >= 2;
  const results = showResults ? (search.data?.results ?? []).slice(0, MAX_RESULTS) : [];
  const open = !suspended && (focused || query.length > 0);

  const clear = useCallback(() => {
    setQuery('');
    setActiveIndex(-1);
  }, []);

  useEffect(() => {
    if (focusRequest > 0 && !suspended) inputRef.current?.focus({ preventScroll: true });
    // Only a new request focuses; suspension changes never steal focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest]);

  useEffect(() => {
    if (closeRequest === 0) return;
    clear();
    setFocused(false);
    inputRef.current?.blur();
    // Only a new request closes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [closeRequest]);

  // A scan must never land in search: suspension clears and blurs it.
  useEffect(() => {
    if (!suspended) return;
    clear();
    setFocused(false);
    inputRef.current?.blur();
  }, [suspended, clear]);

  useEffect(() => {
    onIntentChange?.(focused || query.length > 0 || inspection.active);
  }, [focused, query, inspection.active, onIntentChange]);

  useEffect(() => {
    setActiveIndex(results.length > 0 ? 0 : -1);
  }, [query, effectiveCategory, results.length]);

  // Outside pointer dismisses an in-progress query.
  useEffect(() => {
    if (!query) return undefined;
    const dismiss = (event: PointerEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      clear();
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [query, clear]);

  const activate = (result: GlobalSearchResult) => {
    clear();
    if (result.type === 'location') {
      inputRef.current?.blur();
      navigate(locationInspectionPath(result.id));
      return;
    }
    inspection.inspect({ type: result.type, id: result.id });
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      // GH-1165 — a query Escape clears and stays in search; an empty focused
      // Escape leaves search. Neither navigates.
      if (query.length > 0) clear();
      else event.currentTarget.blur();
      return;
    }
    if (!showResults || results.length === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex(activeIndex < 0 ? 0 : Math.min(activeIndex + 1, results.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex(activeIndex <= 0 ? 0 : activeIndex - 1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const selected = results[activeIndex >= 0 ? activeIndex : 0];
      if (selected) activate(selected);
    }
  };

  return (
    <Box
      ref={rootRef}
      data-testid="global-search"
      sx={{
        position: 'relative',
        minWidth: 0,
        flexShrink: 1,
        width: { xs: 'clamp(72px, 32vw, 180px)', sm: 220, md: 300 },
      }}
    >
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 0.75,
          height: 36,
          px: 1.25,
          borderRadius: '8px',
          border: `0.5px solid ${focused ? 'var(--accent-border)' : pal.rule2}`,
          bgcolor: focused ? pal.accentGhost : 'transparent',
          opacity: suspended ? 0.55 : 1,
          transition: 'background-color 150ms ease, border-color 150ms ease',
          '@media (pointer: coarse) and (max-width: 767.98px)': { height: 44 },
        }}
      >
        <Typography aria-hidden sx={{ fontFamily: MONO, fontSize: 12, color: pal.ink3 }}>
          &gt;
        </Typography>
        <Box sx={{ position: 'relative', flex: 1, minWidth: 0 }}>
          {!focused && query.length === 0 && (
            <Box
              aria-hidden
              sx={{
                position: 'absolute', inset: 0, display: 'flex', alignItems: 'center',
                gap: '4px', pointerEvents: 'none', overflow: 'hidden',
              }}
            >
              <Typography
                data-testid="ops-search-idle-hint"
                noWrap
                sx={{ fontFamily: MONO, fontSize: 12, lineHeight: 1.4, color: pal.ink4, minWidth: 0 }}
              >
                {OPS_SEARCH_HINT}
              </Typography>
              <Typography
                data-testid="ops-search-idle-caret"
                sx={{
                  fontFamily: MONO, fontSize: 12, lineHeight: 1.4, color: pal.ink4,
                  animation: 'opsCaretBlink 1.1s steps(1) infinite',
                  '@keyframes opsCaretBlink': { '0%, 48%': { opacity: 1 }, '49%, 100%': { opacity: 0 } },
                  '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
                }}
              >
                _
              </Typography>
            </Box>
          )}
          <Box
            component="input"
            ref={inputRef}
            value={query}
            disabled={suspended}
            onChange={(event: React.ChangeEvent<HTMLInputElement>) => setQuery(event.currentTarget.value)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onKeyDown={handleKeyDown}
            role="combobox"
            aria-expanded={showResults && results.length > 0}
            aria-controls="global-search-results"
            aria-autocomplete="list"
            aria-label={locationsAllowed
              ? 'Search orders, products, SKUs, barcodes, locations, or batches'
              : 'Search orders, products, SKUs, barcodes, or batches'}
            placeholder={OPS_SEARCH_HINT}
            data-testid="ops-global-search-input"
            sx={{
              width: '100%', boxSizing: 'border-box', p: 0, border: 'none', outline: 'none',
              bgcolor: 'transparent', color: pal.ink, fontFamily: MONO, fontSize: 12, lineHeight: 1.4,
              caretColor: pal.accent,
              '&::placeholder': { color: focused ? pal.ink4 : 'transparent', opacity: 1 },
              '&:focus': { outline: 'none' },
              '&:disabled': { cursor: 'not-allowed' },
            }}
          />
        </Box>
      </Box>

      {open && (
        <Box
          data-testid="global-search-panel"
          // Keep focus in the input while pills and results are used.
          onMouseDown={(event) => event.preventDefault()}
          sx={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            right: 0,
            width: 'min(380px, calc(100vw - 24px))',
            zIndex: (theme) => theme.zIndex.appBar + 1,
            bgcolor: pal.surface,
            border: `0.5px solid ${pal.rule2}`,
            borderRadius: '10px',
            boxShadow: pal.shadowMd,
            overflow: 'hidden',
          }}
        >
          <Box
            role="group"
            aria-label="Search category"
            sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, px: 1.25, py: 1 }}
          >
            {categories.map((c) => {
              const selected = effectiveCategory === c.id;
              return (
                <Box
                  key={c.id}
                  component="button"
                  type="button"
                  aria-pressed={selected}
                  data-testid={`global-search-category-${c.id}`}
                  onClick={() => { setCategory(c.id); inputRef.current?.focus({ preventScroll: true }); }}
                  sx={{
                    fontFamily: MONO, fontSize: 10.5, lineHeight: 1, letterSpacing: '0.02em',
                    px: 1, py: 0.5, borderRadius: '999px', cursor: 'pointer',
                    border: `0.5px solid ${selected ? 'var(--accent-border)' : pal.rule2}`,
                    bgcolor: selected ? pal.accentGhost : 'transparent',
                    color: selected ? 'var(--accent-text)' : pal.ink3,
                    '&:hover': { color: pal.ink, bgcolor: selected ? pal.accentGhost : pal.rowHover },
                    '&:focus-visible': { outline: `2px solid ${pal.accent}`, outlineOffset: 1 },
                    '@media (pointer: coarse) and (max-width: 767.98px)': { minHeight: 32, px: 1.25 },
                  }}
                >
                  {c.label}
                </Box>
              );
            })}
          </Box>

          {trimmed.length === 1 && <StateLine>Keep typing…</StateLine>}
          {showResults && search.isLoading && <StateLine>Searching…</StateLine>}
          {showResults && search.isError && <StateLine>Search unavailable.</StateLine>}
          {showResults && !search.isLoading && !search.isError && results.length === 0 && (
            <StateLine>No results.</StateLine>
          )}
          {results.length > 0 && (
            <Box id="global-search-results" role="listbox" aria-label="Search results" sx={{ pb: 0.5 }}>
              {results.map((result, index) => (
                <Box
                  key={`${result.type}:${result.id}`}
                  component="button"
                  type="button"
                  role="option"
                  aria-selected={index === activeIndex}
                  data-testid={`ops-search-result-${result.type}-${result.id}`}
                  onClick={() => activate(result)}
                  sx={{
                    display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', columnGap: 0.75, rowGap: 0.25,
                    width: '100%', px: 1.5, py: 0.625, textAlign: 'left', border: 'none',
                    borderTop: `0.5px solid ${pal.rule}`,
                    bgcolor: index === activeIndex ? pal.accentGhost : 'transparent',
                    color: pal.ink, cursor: 'pointer',
                    '&:hover': { bgcolor: pal.rowHover },
                  }}
                >
                  <Typography
                    sx={{
                      fontFamily: MONO, fontSize: 9, lineHeight: 1, letterSpacing: '0.12em',
                      color: 'var(--accent-text)', minWidth: 58, alignSelf: 'center',
                    }}
                  >
                    {typeLabel(result.type)}
                  </Typography>
                  <Typography noWrap sx={{ fontFamily: MONO, fontSize: 11.5, color: pal.ink, minWidth: 0 }}>
                    {result.label}
                  </Typography>
                  <Box />
                  {(result.secondary || result.meta) && (
                    <Typography noWrap sx={{ fontFamily: MONO, fontSize: 10, color: pal.ink4, minWidth: 0 }}>
                      {[result.secondary, result.meta].filter(Boolean).join(' · ')}
                    </Typography>
                  )}
                </Box>
              ))}
            </Box>
          )}
        </Box>
      )}

      {inspection.modal}
    </Box>
  );
}
