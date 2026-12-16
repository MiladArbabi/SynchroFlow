// modules/shared/src/ui/ProductSearchField.tsx
//
// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 UX-C12 — the ONE map product search field,
// shared by Overview and Floor Planning. A combobox: typing filters the map
// (the caller owns the query); 2+ characters offer compact exact-variant
// suggestions (from `productSuggestions`). Choosing one selects that exact
// variant (the caller opens the canonical product inspection); the typed query
// is kept so closing the inspection restores the same search.
import { useId, useState, type ReactNode } from 'react';
import { Box, Typography } from '@mui/material';

export interface ProductSearchSuggestion {
  variantId: string;
  title: string;
  detail: string | null;
  locations: number;
  onHand: number;
}

export interface ProductSearchFieldProps {
  value: string;
  onChange: (value: string) => void;
  suggestions: readonly ProductSearchSuggestion[];
  onSelectSuggestion?: (variantId: string) => void;
  placeholder?: string;
  /** Optional trailing control (e.g. a clear button). */
  trailing?: ReactNode;
}

const SearchGlyph = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--ink-3)" strokeWidth="2" aria-hidden="true">
    <circle cx="11" cy="11" r="7" /><line x1="20" y1="20" x2="16.5" y2="16.5" />
  </svg>
);

export function ProductSearchField({
  value, onChange, suggestions, onSelectSuggestion,
  placeholder = 'Find product · name, SKU or barcode', trailing,
}: ProductSearchFieldProps) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const expanded = open && suggestions.length > 0 && onSelectSuggestion != null;
  const optionId = (i: number) => `${listId}-opt-${suggestions[i]?.variantId}`;
  const choose = (i: number) => {
    const s = suggestions[i];
    if (!s || !onSelectSuggestion) return;
    setOpen(false); setActive(-1);
    onSelectSuggestion(s.variantId);
  };

  return (
    <Box sx={{ position: 'relative', flex: '1 1 180px', minWidth: 160, maxWidth: 300 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, height: 32, pl: 1, pr: 0.5,
        border: '0.5px solid var(--rule-2)', borderRadius: '8px', bgcolor: 'var(--surface)' }}>
        <SearchGlyph />
        <input
          type="search"
          role="combobox"
          aria-label="Find product"
          aria-autocomplete="list"
          aria-expanded={expanded}
          aria-controls={listId}
          aria-activedescendant={expanded && active >= 0 ? optionId(active) : undefined}
          placeholder={placeholder}
          value={value}
          onChange={(e) => { onChange(e.target.value); setOpen(true); setActive(-1); }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={(e) => {
            if (!expanded) { if (e.key === 'ArrowDown') setOpen(true); return; }
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => Math.min(suggestions.length - 1, i + 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(-1, i - 1)); }
            else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); choose(active); }
            else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); setActive(-1); }
          }}
          style={{ border: 0, outline: 0, flex: 1, minWidth: 0, font: 'inherit', fontSize: 12, background: 'transparent', color: 'var(--ink)' }}
        />
        {trailing}
      </Box>
      {expanded && (
        <Box component="ul" id={listId} role="listbox" aria-label="Product suggestions"
          sx={{ position: 'absolute', zIndex: 20, top: 'calc(100% + 4px)', left: 0, right: 0, m: 0, p: 0.5, listStyle: 'none',
            bgcolor: 'var(--surface)', border: '0.5px solid var(--rule-2)', borderRadius: '8px',
            boxShadow: '0 6px 18px rgba(0,0,0,0.16)', maxHeight: 280, overflowY: 'auto' }}>
          {suggestions.map((s, i) => (
            <Box component="li" key={s.variantId} id={optionId(i)} role="option" aria-selected={i === active}
              // mousedown (not click) so the input's blur cannot close the list first.
              onMouseDown={(e) => { e.preventDefault(); choose(i); }}
              onMouseEnter={() => setActive(i)}
              sx={{ px: 1, py: 0.6, borderRadius: '6px', cursor: 'pointer', bgcolor: i === active ? 'var(--bg-3)' : 'transparent' }}>
              <Typography sx={{ fontSize: 12, fontWeight: 500, color: 'var(--ink)', lineHeight: 1.3 }}>{s.title}</Typography>
              <Typography sx={{ fontSize: 11, color: 'var(--ink-3)', lineHeight: 1.3 }}>
                {[s.detail, `${s.locations} ${s.locations === 1 ? 'location' : 'locations'} · ${s.onHand.toLocaleString()} on hand`].filter(Boolean).join(' · ')}
              </Typography>
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
}
