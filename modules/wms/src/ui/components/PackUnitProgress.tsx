// modules/wms/src/ui/components/PackUnitProgress.tsx
//
// Pack active-product stage (SF-PACK-UX-1337 (B), S8.4 D02).
// Server-confirmed progress only: a line counts as packed only as far as the
// server's packed_quantity covers it. The hero is the next suggested product
// (first incomplete line) with its quantity progress; every OTHER product is one
// compact thumbnail (green when complete). The last verified scan is confirmed in
// green with its authoritative identity. Scan order stays unrestricted: the hero
// is a suggestion, never a gate. Identity comes from the order line the verified
// unit counted toward, never from SKU matching.
import { Box, Typography } from '@mui/material';
import { Check, Package } from 'lucide-react';

export interface PackUnitProgressLine {
  lasyncro_line_item_id: string;
  product_title: string;
  /** SF-PACK-INTEGRATION-F10: catalog variant title; optional for older payloads. */
  variant_title?: string | null;
  image_url: string | null;
  sku: string | null;
  /** S8.4: product barcode, rendered when the payload carries one. */
  barcode?: string | null;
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
  /** S8.4: the product barcode the server resolved and accepted for this verification (generic scans). */
  scannedValue?: string | null;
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

const PENDING_BORDER = 'var(--rule-2, #bdbdbd)';

/** S8.4 D02: the next suggested product — the first line the server has not fully confirmed. */
export function suggestedLine(lines: PackUnitProgressLine[]): PackUnitProgressLine | null {
  return lines.find((l) => packed(l) < required(l)) ?? null;
}

/** S8.4 D04: short viewports put scanner, identity, quantity and controls ahead of decorative imagery. */
export const SHORT_HEIGHT = '@media (max-height: 680px)';

export default function PackUnitProgress({ lines, latest, packageLabel, hideThumbnails = false }: {
  lines: PackUnitProgressLine[]; latest: PackLatestUnit | null;
  /** S8.4 D04: the caller already shows per-product progress (persistent ledger) on a short viewport. */
  hideThumbnails?: boolean;
  /** Where the next scan goes, e.g. "Package 2" (shown on the stage). */
  packageLabel?: string | null;
}) {
  const units = lines.filter((l) => required(l) > 0);
  if (units.length === 0) return null;
  const done = units.reduce((n, l) => n + packed(l), 0);
  const total = units.reduce((n, l) => n + required(l), 0);
  const latestLine = latest ? units.find((l) => l.lasyncro_line_item_id === latest.lineId) : undefined;
  const confirmed = latestLine && packed(latestLine) > 0 ? latestLine : null;
  // Hero: the next product to pack; once everything is confirmed, the last verified product (else the last line).
  const hero = suggestedLine(units) ?? confirmed ?? units[units.length - 1];
  const heroDone = packed(hero) >= required(hero);
  const heroIds = [lineVariantLabel(hero, hero === confirmed ? latest?.variantTitle : null), hero.sku, hero.barcode]
    .filter(Boolean).join(' · ');
  const others = units.filter((l) => l !== hero);
  const confirmedId = confirmed ? (latest?.unitId ?? latest?.scannedValue ?? null) : null;
  return (
    <Box data-testid="pack-unit-progress" aria-label={`${done} of ${total} units verified`}
      sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: { xs: 0.75, md: 1.25 }, minWidth: 0, width: '100%',
        flex: '1 1 auto', minHeight: 0 }}>
      <Box data-testid="pack-unit-hero" data-line-id={hero.lasyncro_line_item_id} data-verified={heroDone ? 'true' : 'false'}
        sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: { xs: 0.5, md: 1 }, minWidth: 0, width: '100%',
          textAlign: 'center', flex: '1 1 auto', minHeight: 0 }}>
        {/* Pick's technique (SF-PICK-ADAPTIVE-001): a zero-basis flex slot takes the panel height actually left after
            the identifiers, scanner and controls; the square tile is sized from that height, so the image is never
            clipped, distorted or allowed to push the workspace into scrolling. */}
        <Box data-testid="pack-unit-hero-image" sx={{ flex: '1 1 0', minHeight: { xs: 56, md: 72 }, maxHeight: 240, width: '100%', position: 'relative',
          [SHORT_HEIGHT]: { display: 'none' } }}>
          <Box sx={{ position: 'absolute', top: 0, bottom: 0, left: '50%', transform: 'translateX(-50%)', height: '100%',
            aspectRatio: '1 / 1', maxWidth: '100%', borderRadius: '18px', overflow: 'hidden', bgcolor: 'var(--surface)',
            border: `3px solid ${heroDone ? VERIFIED : PENDING_BORDER}`, boxSizing: 'border-box',
            '& img, & > div > *': { width: '100% !important', height: '100% !important', borderRadius: 0 } }}>
            <Box sx={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Img line={hero} size={220} />
            </Box>
            {heroDone && (
              <Box aria-hidden sx={{ position: 'absolute', top: 8, right: 8, width: 26, height: 26, borderRadius: '50%', bgcolor: VERIFIED,
                color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Check size={16} /></Box>
            )}
          </Box>
        </Box>
        <Box sx={{ minWidth: 0, overflowWrap: 'anywhere', flex: 'none' }}>
          <Typography variant="caption" sx={{ color: heroDone ? VERIFIED : 'var(--ink-3)', fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase',
            [SHORT_HEIGHT]: { display: heroDone || packageLabel ? 'inline' : 'none' } }}>
            {heroDone ? 'Verified' : 'Scan next'}{packageLabel ? ` · ${packageLabel}` : ''}
          </Typography>
          <Typography fontWeight={600} sx={{ fontSize: { xs: 18, md: 20 }, color: 'var(--ink)' }} data-testid="pack-unit-hero-title">
            {lineProductTitle(hero)}
          </Typography>
          {heroIds && <Typography variant="body2" sx={{ color: 'var(--ink-3)' }}>{heroIds}</Typography>}
          <Typography data-testid="pack-unit-hero-qty" sx={{ fontSize: 14, fontWeight: 600, color: heroDone ? VERIFIED : 'var(--ink-2)', mt: 0.25 }}>
            {packed(hero)} of {required(hero)}
          </Typography>
        </Box>
      </Box>
      {confirmed && (
        <Box data-testid="pack-unit-confirmation" role="status"
          sx={{ display: 'inline-flex', flex: 'none', alignItems: 'center', gap: 0.75, maxWidth: '100%', px: 1.25, py: 0.5, borderRadius: '100px',
            bgcolor: 'var(--confirm-ghost)', border: '1px solid var(--confirm-border)', color: 'var(--ink)', fontSize: 13, minWidth: 0 }}>
          <Check size={14} color={VERIFIED} aria-hidden style={{ flex: 'none' }} />
          <Typography component="span" noWrap sx={{ fontSize: 13, fontWeight: 500, minWidth: 0 }}>
            {['Verified', lineProductTitle(confirmed), lineVariantLabel(confirmed, latest?.variantTitle), confirmedId].filter(Boolean).join(' · ')}
          </Typography>
        </Box>
      )}
      {others.length > 0 && !hideThumbnails && (
        <Box component="ul" aria-label="Products in this order"
          sx={{ m: 0, p: '2px', listStyle: 'none', display: 'flex', flexWrap: 'nowrap', justifyContent: 'safe center', gap: 1,
            flex: 'none', maxWidth: '100%', overflowX: 'auto', overflowY: 'hidden', scrollbarWidth: 'thin' }}>
          {others.map((l) => {
            const complete = packed(l) >= required(l);
            return (
              <Box component="li" key={l.lasyncro_line_item_id} data-testid="pack-unit-thumb" data-line-id={l.lasyncro_line_item_id}
                data-verified={complete ? 'true' : 'false'}
                title={`${[lineProductTitle(l), lineVariantLabel(l)].filter(Boolean).join(' · ')} · ${packed(l)} of ${required(l)}`}
                sx={{ position: 'relative', flex: 'none', width: 52, height: 52, [SHORT_HEIGHT]: { width: 44, height: 44 },
                  borderRadius: '10px', overflow: 'hidden', bgcolor: 'var(--surface)',
                  border: `2px solid ${complete ? VERIFIED : PENDING_BORDER}`,
                  '& img': { width: '100% !important', height: '100% !important', borderRadius: 0 } }}>
                <Box sx={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <Img line={l} size={48} />
                </Box>
                {complete ? (
                  <Box aria-label="verified" sx={{ position: 'absolute', bottom: 2, right: 2, width: 15, height: 15, borderRadius: '50%',
                    bgcolor: VERIFIED, color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Check size={10} /></Box>
                ) : required(l) > 1 && (
                  <Box sx={{ position: 'absolute', bottom: 2, right: 2, px: 0.5, borderRadius: '6px', bgcolor: 'var(--bg)',
                    color: 'var(--ink)', fontSize: 11, fontWeight: 600, lineHeight: '15px' }}>{packed(l)}/{required(l)}</Box>
                )}
              </Box>
            );
          })}
        </Box>
      )}
    </Box>
  );
}
