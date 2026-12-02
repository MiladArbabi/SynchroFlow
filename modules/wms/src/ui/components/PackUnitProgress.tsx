// modules/wms/src/ui/components/PackUnitProgress.tsx
//
// SF-PACK-UX-1337 (B) — per-unit visual progression for Pack.
// Server-confirmed progress only: a slot is "verified" only when the server's
// packed_quantity for its line covers it. The latest verified unit is the hero
// (green border); every other unit is a thumbnail beneath it. Identity comes
// from the order line the verified unit counted toward, never from SKU matching.
import { Box, Typography } from '@mui/material';
import { Check, Package } from 'lucide-react';

export interface PackUnitProgressLine {
  lasyncro_line_item_id: string;
  product_title: string;
  /** SF-PACK-INTEGRATION-F10: catalog variant title; optional for older payloads. */
  variant_title?: string | null;
  image_url: string | null;
  sku: string | null;
  quantity: number;
  packable_quantity?: number;
  packed_quantity?: number;
  pack_scanned?: boolean;
}

export interface PackLatestUnit {
  lineId: string;
  /** Exact LSU when the verification was a unit scan; absent for product-barcode verification. */
  unitId?: string | null;
  /** Variant title reported by the server for this scan (omitted when it is a default title). */
  variantTitle?: string | null;
}

type Slot = { key: string; line: PackUnitProgressLine; index: number; verified: boolean };

const required = (l: PackUnitProgressLine) => l.packable_quantity ?? l.quantity;
const packed = (l: PackUnitProgressLine) =>
  Math.min(required(l), l.packed_quantity ?? (l.pack_scanned ? required(l) : 0));

export function unitSlots(lines: PackUnitProgressLine[]): Slot[] {
  return lines.flatMap((line) => Array.from({ length: required(line) }, (_, index) => ({
    key: `${line.lasyncro_line_item_id}:${index}`, line, index, verified: index < packed(line),
  })));
}

/**
 * The line whose server-confirmed packed quantity increased between two
 * authoritative snapshots. Null when none (or more than one) increased.
 */
export function progressedLine(prev: PackUnitProgressLine[], next: PackUnitProgressLine[]): string | null {
  const grew = next.filter((n) => {
    const p = prev.find((x) => x.lasyncro_line_item_id === n.lasyncro_line_item_id);
    return packed(n) > (p ? packed(p) : 0);
  });
  return grew.length === 1 ? grew[0].lasyncro_line_item_id : null;
}

/**
 * SF-PACK-INTEGRATION-F10: the variant name worth showing for a line, or null.
 * Uses the line's own variant_title; falls back to a scan-reported title only
 * for older payloads that carry none. Suppresses blank, "Default Title" and
 * names already conveyed by the product title.
 */
export function lineVariantLabel(
  line: { product_title?: string | null; variant_title?: string | null },
  fallback?: string | null,
): string | null {
  const variant = (line.variant_title ?? fallback ?? '').trim();
  if (!variant || /^default title$/i.test(variant)) return null;
  const product = (line.product_title ?? '').trim().toLowerCase();
  const v = variant.toLowerCase();
  if (product === v || product.endsWith(` - ${v}`) || product.endsWith(` / ${v}`) || product.endsWith(` (${v})`)) return null;
  return variant;
}

/** Product title with a stable fallback when a payload carries none. */
export const lineProductTitle = (line: { product_title?: string | null }) => line.product_title?.trim() || 'Unknown product';

const VERIFIED = 'var(--confirm-ink, #2e7d32)';

function Img({ line, size }: { line: PackUnitProgressLine; size: number }) {
  return line.image_url
    ? <Box component="img" src={line.image_url} alt="" sx={{ width: size, height: size, objectFit: 'cover', display: 'block', borderRadius: '6px' }} />
    : <Box sx={{ width: size, height: size, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--ink-3)' }}>
        <Package size={Math.round(size * 0.5)} aria-hidden />
      </Box>;
}

export default function PackUnitProgress({ lines, latest }: { lines: PackUnitProgressLine[]; latest: PackLatestUnit | null }) {
  const slots = unitSlots(lines);
  if (slots.length === 0) return null;
  // Hero: the latest verified unit = the last verified slot of the line that progressed.
  const latestLine = latest ? lines.find((l) => l.lasyncro_line_item_id === latest.lineId) : undefined;
  const hero = latestLine && packed(latestLine) > 0
    ? slots.find((s) => s.line === latestLine && s.index === packed(latestLine) - 1)!
    : null;
  const thumbs = slots.filter((s) => s !== hero);
  const heroVariant = hero ? lineVariantLabel(hero.line, latest?.variantTitle) : null;
  const done = slots.filter((s) => s.verified).length;

  return (
    <Box data-testid="pack-unit-progress" aria-label={`${done} of ${slots.length} units verified`}
      sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, mb: 2, minWidth: 0 }}>
      {hero && (
        <Box data-testid="pack-unit-hero" data-line-id={hero.line.lasyncro_line_item_id} data-verified="true"
          sx={{ display: 'flex', alignItems: 'center', gap: 2, p: 1.5, borderRadius: 2, border: `3px solid ${VERIFIED}`,
            bgcolor: 'var(--surface)', flexWrap: { xs: 'wrap', sm: 'nowrap' }, minWidth: 0 }}>
          <Box sx={{ flex: 'none', width: { xs: 120, sm: 160 }, height: { xs: 120, sm: 160 }, position: 'relative' }}>
            <Box sx={{ width: '100%', height: '100%', '& > *': { width: '100% !important', height: '100% !important' } }}>
              <Img line={hero.line} size={160} />
            </Box>
            <Box aria-hidden sx={{ position: 'absolute', top: 6, right: 6, width: 22, height: 22, borderRadius: '50%', bgcolor: VERIFIED,
              color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Check size={14} /></Box>
          </Box>
          <Box sx={{ flex: '1 1 160px', minWidth: 0, overflowWrap: 'anywhere' }}>
            <Typography variant="caption" sx={{ color: VERIFIED, fontWeight: 600 }}>Verified</Typography>
            <Typography fontWeight={600} data-testid="pack-unit-hero-title">{lineProductTitle(hero.line)}</Typography>
            <Typography variant="body2" color="text.secondary">
              {[heroVariant, hero.line.sku, latest?.unitId].filter(Boolean).join(' · ')}
            </Typography>
          </Box>
        </Box>
      )}
      <Box component="ul" aria-label="Units in this order" sx={{ m: 0, p: 0, listStyle: 'none', display: 'flex', flexWrap: 'wrap', gap: 1 }}>
        {thumbs.map((s) => (
          <Box component="li" key={s.key} data-testid="pack-unit-thumb" data-verified={s.verified ? 'true' : 'false'}
            title={`${[lineProductTitle(s.line), lineVariantLabel(s.line)].filter(Boolean).join(' · ')}${s.verified ? ' · verified' : ' · not verified yet'}`}
            sx={{ position: 'relative', width: 64, height: 64, borderRadius: '8px', overflow: 'hidden', bgcolor: 'var(--surface)',
              border: s.verified ? `2px solid ${VERIFIED}` : '2px dashed var(--rule-2, #bdbdbd)',
              opacity: s.verified ? 1 : 0.55, filter: s.verified ? 'none' : 'grayscale(0.6)' }}>
            <Img line={s.line} size={60} />
            {s.verified && (
              <Box aria-label="verified" sx={{ position: 'absolute', bottom: 2, right: 2, width: 16, height: 16, borderRadius: '50%',
                bgcolor: VERIFIED, color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Check size={11} /></Box>
            )}
          </Box>
        ))}
      </Box>
    </Box>
  );
}
