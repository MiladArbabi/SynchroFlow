// modules/shared/src/ui/ProductSearchField.tsx
//
// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 UX-C12 — the ONE map product search field,
// shared by Overview and Floor Planning. A combobox: typing filters the map
// (the caller owns the query); 2+ characters offer compact exact-variant
// suggestions (from `productSuggestions`). Choosing one selects that exact
// variant (the caller opens the canonical product inspection); the typed query
// is kept so closing the inspection restores the same search.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react';
import { Box, Typography, type SxProps, type Theme } from '@mui/material';

export interface ProductSearchSuggestion {
  variantId: string;
  title: string;
  detail: string | null;
  /** Map scope only. Omitted (with onHand) for blind counting: no quantity line. */
  locations?: number;
  onHand?: number;
  /** L2.8: thumbnail. When the key is present a fixed slot renders (placeholder if null). */
  imageUrl?: string | null;
  /** L2.8: short status label, e.g. Archived or Draft. */
  badge?: string | null;
  /** L2.8: contextual warning shown under the detail line. */
  warning?: string | null;
}

export interface ProductSearchFieldProps {
  /** Scanner autofocus must not automatically open suggestions. */
  openOnFocus?: boolean;
  value: string;
  onChange: (value: string) => void;
  suggestions: readonly ProductSearchSuggestion[];
  onSelectSuggestion?: (variantId: string) => void;
  placeholder?: string;
  /** Optional trailing control (e.g. a clear button). */
  trailing?: ReactNode;
  /** L2.8: fill the container (execution surfaces) instead of the map toolbar width. */
  fullWidth?: boolean;
  /** L2.8: inert while the execution surface is locked. */
  disabled?: boolean;
  /**
   * L2.8 UX-01: unified scan/search. Enter with no highlighted suggestion
   * submits the typed value (the caller decides barcode authority).
   */
  onSubmit?: (value: string) => void;
  /** L2.8 UX-01: execution surfaces replace the search glyph and frame (scanner chrome). */
  leading?: ReactNode;
  frameSx?: SxProps<Theme>;
  inputStyle?: CSSProperties;
  inputRef?: Ref<HTMLInputElement>;
}

/** L2.8 UX-02: the established list height; reduced only when the viewport is shorter. */
const LIST_MAX_HEIGHT = 280;
const VIEWPORT_MARGIN = 8;
const LIST_GAP = 4;

export type SuggestionPlacement = { side: 'top' | 'bottom'; maxHeight: number };

/** Opens toward the side with room; bounded so the list never extends the page. */
export function resolveSuggestionPlacement(anchor: { top: number; bottom: number }, viewportHeight: number): SuggestionPlacement {
  const below = viewportHeight - anchor.bottom - VIEWPORT_MARGIN - LIST_GAP;
  const above = anchor.top - VIEWPORT_MARGIN - LIST_GAP;
  const side = below >= LIST_MAX_HEIGHT || below >= above ? 'bottom' : 'top';
  return { side, maxHeight: Math.max(0, Math.min(LIST_MAX_HEIGHT, side === 'bottom' ? below : above)) };
}

const SearchGlyph = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--ink-3)" strokeWidth="2" aria-hidden="true">
    <circle cx="11" cy="11" r="7" /><line x1="20" y1="20" x2="16.5" y2="16.5" />
  </svg>
);

export function ProductSearchField({
  value, onChange, suggestions, onSelectSuggestion,
  placeholder = 'Find product · name, SKU or barcode', trailing, fullWidth = false, disabled = false,
  onSubmit, leading, frameSx, inputStyle, inputRef, openOnFocus = true,
}: ProductSearchFieldProps) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const expanded = open && suggestions.length > 0 && onSelectSuggestion != null;
  const frameRef = useRef<HTMLDivElement | null>(null);
  const [placement, setPlacement] = useState<SuggestionPlacement>({ side: 'bottom', maxHeight: LIST_MAX_HEIGHT });
  const measure = useCallback(() => {
    const frame = frameRef.current;
    if (!frame || typeof window === 'undefined') return;
    const rect = frame.getBoundingClientRect();
    const next = resolveSuggestionPlacement(rect, window.innerHeight);
    setPlacement((prev) => (prev.side === next.side && prev.maxHeight === next.maxHeight ? prev : next));
  }, []);
  useLayoutEffect(() => { if (expanded) measure(); }, [expanded, measure]);
  useEffect(() => {
    if (!expanded) return;
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => { window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true); };
  }, [expanded, measure]);
  const setInputRef = (el: HTMLInputElement | null) => {
    if (typeof inputRef === 'function') inputRef(el);
    else if (inputRef) (inputRef as { current: HTMLInputElement | null }).current = el;
  };
  const optionId = (i: number) => `${listId}-opt-${suggestions[i]?.variantId}`;
  const choose = (i: number) => {
    const s = suggestions[i];
    if (!s || !onSelectSuggestion) return;
    setOpen(false); setActive(-1);
    onSelectSuggestion(s.variantId);
  };

  return (
    <Box sx={fullWidth ? { position: 'relative', width: '100%' } : { position: 'relative', flex: '1 1 180px', minWidth: 160, maxWidth: 300 }}>
      <Box ref={frameRef} sx={frameSx ?? { display: 'flex', alignItems: 'center', gap: 0.5, height: fullWidth ? 44 : 32, pl: 1, pr: 0.5,
        border: '0.5px solid var(--rule-2)', borderRadius: '8px', bgcolor: 'var(--surface)' }}>
        {leading ?? <SearchGlyph />}
        <input
          ref={setInputRef}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          type="search"
          role="combobox"
          aria-label="Find product"
          aria-autocomplete="list"
          aria-expanded={expanded}
          aria-controls={listId}
          aria-activedescendant={expanded && active >= 0 ? optionId(active) : undefined}
          placeholder={placeholder}
          value={value}
          disabled={disabled}
          onChange={(e) => { onChange(e.target.value); setOpen(true); setActive(-1); }}
          onFocus={() => { if (openOnFocus) setOpen(true); }}
          onClick={() => { if (!openOnFocus) setOpen(true); }}
          onBlur={() => setOpen(false)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && onSubmit && !(expanded && active >= 0)) {
              e.preventDefault(); e.stopPropagation();
              const v = value.trim();
              if (v && !disabled) onSubmit(v);
              return;
            }
            if (!expanded) { if (e.key === 'ArrowDown') setOpen(true); return; }
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => Math.min(suggestions.length - 1, i + 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(-1, i - 1)); }
            else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); choose(active); }
            else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); setActive(-1); }
          }}
          style={{ border: 0, outline: 0, flex: 1, minWidth: 0, font: 'inherit', fontSize: 12, background: 'transparent', color: 'var(--ink)', ...inputStyle }}
        />
        {trailing}
      </Box>
      {expanded && (
        <Box component="ul" id={listId} role="listbox" aria-label="Product suggestions" data-placement={placement.side}
          style={{ maxHeight: placement.maxHeight }}
          sx={{ position: 'absolute', zIndex: 20, left: 0, right: 0, m: 0, p: 0.5, listStyle: 'none',
            ...(placement.side === 'bottom' ? { top: `calc(100% + ${LIST_GAP}px)` } : { bottom: `calc(100% + ${LIST_GAP}px)` }),
            bgcolor: 'var(--surface)', border: '0.5px solid var(--rule-2)', borderRadius: '8px',
            boxShadow: '0 6px 18px rgba(0,0,0,0.16)', overflowY: 'auto', overscrollBehavior: 'contain' }}>
          {suggestions.map((s, i) => (
            <Box component="li" key={s.variantId} id={optionId(i)} role="option" aria-selected={i === active}
              // mousedown (not click) so the input's blur cannot close the list first.
              onMouseDown={(e) => { e.preventDefault(); choose(i); }}
              onMouseEnter={() => setActive(i)}
              sx={{ px: 1, py: 0.6, borderRadius: '6px', cursor: 'pointer', bgcolor: i === active ? 'var(--bg-3)' : 'transparent',
                display: 'flex', alignItems: 'center', gap: 1 }}>
              {'imageUrl' in s && (
                <Box sx={{ width: 36, height: 36, flex: '0 0 36px', borderRadius: '6px', overflow: 'hidden', bgcolor: 'var(--bg-2)' }}>
                  {s.imageUrl && <img src={s.imageUrl} alt={s.title} width={36} height={36} style={{ objectFit: 'cover', display: 'block' }} />}
                </Box>
              )}
              <Box sx={{ minWidth: 0 }}>
                <Typography sx={{ fontSize: 12, fontWeight: 500, color: 'var(--ink)', lineHeight: 1.3 }}>
                  {s.title}
                  {s.badge && <Box component="span" sx={{ ml: 0.75, px: 0.5, fontSize: 10, border: '0.5px solid var(--rule-2)', borderRadius: '4px', color: 'var(--ink-3)' }}>{s.badge}</Box>}
                </Typography>
                <Typography sx={{ fontSize: 11, color: 'var(--ink-3)', lineHeight: 1.3 }}>
                  {[s.detail, s.locations !== undefined && s.onHand !== undefined
                    ? `${s.locations} ${s.locations === 1 ? 'location' : 'locations'} · ${s.onHand.toLocaleString()} on hand`
                    : null].filter(Boolean).join(' · ')}
                </Typography>
                {s.warning && <Typography sx={{ fontSize: 11, color: 'var(--warning-text, #8a5a00)', lineHeight: 1.3 }}>{s.warning}</Typography>}
              </Box>
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
}
