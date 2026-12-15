// apps/frontend/src/pages/problem-center/ReplacementFinderPanels.tsx
//
// SF-S8-FIND-REPLACEMENT-001 — the canonical Replacement Finder's two panels.
//
//   Left   canonical IsometricCanvas, task-scoped: only the eligible stock
//          locations for the affected order line are inspection targets, each
//          badged with its available quantity.
//   Right  the same eligible set as a list, with quantities and locations.
//
// Both panels are driven by ONE `eligible` set from the server (RC03), so a
// location can never be selectable on one side and missing from the other.
// Selection is owned here and pushed into both panels, so clicking a bin on
// the map highlights its row and vice versa.
//
// This component renders no consequential action. "Take item" and its
// verification/confirmation stay in the host dialog, which commits through
// acquirePackReplacement() unchanged.
import { useMemo } from 'react';
import { Box, Typography } from '@mui/material';
import { formatLocationAddress } from '@lasyncro/shared';
import { IsometricCanvas, type LocationPulse, type WarehouseZone } from '@lasyncro/shared/ui';

export interface FinderCandidate {
  location_code: string;
  available_quantity: number;
  /** Present but not free to take (reserved or committed). Optional. */
  unavailable_quantity?: number;
  acquirable: boolean;
  ineligible_reason: string | null;
  identity: { verification: string; exact_lsu_required: boolean };
}

export interface FinderLocatedOriginal {
  source_exception_id: string;
  location_code: string | null;
  reserved_for_this_order: number;
  acquirable: boolean;
  identity: { verification: string } | null;
}

export interface FinderEligible {
  codes: string[];
  acquirable: string[];
}

export interface ReplacementFinderPanelsProps {
  floor: WarehouseZone[];
  /**
   * The server's eligible set. Optional: when absent it is derived from the
   * same candidates/located rows by the same rule, so the panels never lose
   * their actions just because a caller did not forward the field.
   */
  eligible?: FinderEligible;
  candidates: FinderCandidate[];
  located: FinderLocatedOriginal[];
  selectedLocation: string | null;
  onSelectLocation: (code: string | null) => void;
  /** Rendered as the row action for an acquirable location. */
  renderAction?: (row: { location_code: string; kind: 'located_original' | 'replacement'; sourceExceptionId?: string; exact: boolean }) => React.ReactNode;
  disabled?: boolean;
}

/**
 * The one eligible set, mirroring the server's own derivation: every
 * discovered location, with only the acquirable ones marked.
 */
export function deriveEligible(
  candidates: readonly { location_code: string | null; acquirable: boolean }[],
  located: readonly { location_code: string | null; acquirable: boolean }[],
): FinderEligible {
  const codes: string[] = [];
  const acquirable = new Set<string>();
  for (const row of [...candidates, ...located]) {
    const code = row.location_code;
    if (!code) continue;
    if (!codes.includes(code)) codes.push(code);
    if (row.acquirable) acquirable.add(code);
  }
  return { codes, acquirable: codes.filter((c) => acquirable.has(c)) };
}

/** A floor exists only when some zone carries geometry (Overview/Products semantics). */
export function hasFinderFloor(zones: readonly WarehouseZone[]): boolean {
  return zones.some((z) => z.position_x != null && z.position_y != null && z.type !== 'warehouse');
}

export default function ReplacementFinderPanels({
  floor, eligible, candidates, located, selectedLocation, onSelectLocation, renderAction, disabled = false,
}: ReplacementFinderPanelsProps) {
  const set = useMemo(() => eligible ?? deriveEligible(candidates, located), [eligible, candidates, located]);
  const acquirable = useMemo(() => new Set(set.acquirable), [set.acquirable]);
  const inspectable = useMemo(() => new Set(set.codes), [set.codes]);

  // Quantity badge + hover plate per eligible location. Nothing is painted for
  // a location outside the eligible set — this map answers one question only.
  const { presentation, states, pulses } = useMemo(() => {
    const presentation: Record<string, { state: 'healthy' | 'warning'; primaryBadge: { label: string } | null }> = {};
    const states: Record<string, 'healthy' | 'warning'> = {};
    const pulses: Record<string, LocationPulse> = {};
    for (const c of candidates) {
      const tone = c.acquirable ? ('healthy' as const) : ('warning' as const);
      presentation[c.location_code] = { state: tone, primaryBadge: { label: `${c.available_quantity}` } };
      states[c.location_code] = tone;
      pulses[c.location_code] = {
        title: c.location_code,
        subtitle: c.acquirable ? 'Available to take' : 'Not usable',
        qualification: 'Verified stock quantities',
        rows: [
          { label: 'Available', value: `${c.available_quantity}` },
          ...((c.unavailable_quantity ?? 0) > 0
            ? [{ label: 'Unavailable', value: `${c.unavailable_quantity}`, tone: 'muted' as const }]
            : []),
          { label: 'Verify by', value: c.identity.exact_lsu_required ? 'Each item label' : 'Product barcode', tone: 'muted' },
          ...(c.ineligible_reason
            ? [{ label: 'Blocked', value: c.ineligible_reason.replace(/_/g, ' '), tone: 'critical' as const }]
            : []),
        ],
      };
    }
    for (const o of located) {
      if (!o.location_code) continue;
      presentation[o.location_code] = { state: 'healthy', primaryBadge: { label: `${o.reserved_for_this_order}` } };
      states[o.location_code] = 'healthy';
      pulses[o.location_code] = {
        title: o.location_code,
        subtitle: 'Original spot',
        qualification: 'Verified stock quantities',
        rows: [{ label: 'Reserved for this order', value: `${o.reserved_for_this_order}` }],
      };
    }
    return { presentation, states, pulses };
  }, [candidates, located]);

  // Totals the operator reads before walking: how much is free, and in how
  // many places. Counts only genuinely takeable locations.
  const totals = useMemo(() => {
    const takeable = candidates.filter((c) => c.acquirable);
    return {
      units: takeable.reduce((n, c) => n + c.available_quantity, 0)
        + located.reduce((n, o) => n + (o.location_code ? o.reserved_for_this_order : 0), 0),
      locations: new Set([
        ...takeable.map((c) => c.location_code),
        ...located.filter((o) => o.location_code).map((o) => o.location_code as string),
      ]).size,
    };
  }, [candidates, located]);

  const rows = useMemo(() => [
    ...located
      .filter((o) => o.location_code)
      .map((o) => ({
        key: `o-${o.source_exception_id}`,
        location_code: o.location_code as string,
        label: 'original spot',
        quantity: o.reserved_for_this_order,
        quantityLabel: 'reserved for this order',
        acquirable: o.acquirable,
        blocked: null as string | null,
        unavailable: 0,
        action: { location_code: o.location_code as string, kind: 'located_original' as const,
          sourceExceptionId: o.source_exception_id, exact: o.identity?.verification === 'scan_each_lsu' },
      })),
    ...candidates.map((c) => ({
      key: `c-${c.location_code}`,
      location_code: c.location_code,
      label: 'free stock',
      quantity: c.available_quantity,
      quantityLabel: 'available',
      acquirable: c.acquirable,
      blocked: c.acquirable ? null : c.ineligible_reason,
      unavailable: c.unavailable_quantity ?? 0,
      action: { location_code: c.location_code, kind: 'replacement' as const, exact: c.identity.exact_lsu_required },
    })),
  ], [candidates, located]);

  const showMap = hasFinderFloor(floor);

  return (
    <Box
      data-testid="replacement-finder-panels"
      sx={{
        display: 'grid',
        gridTemplateColumns: { xs: '1fr', md: showMap ? 'minmax(0, 1fr) minmax(0, 1fr)' : '1fr' },
        gap: 2,
        alignItems: 'stretch',
      }}
    >
      {showMap && (
        <Box
          data-testid="replacement-finder-map"
          sx={{
            position: 'relative', minHeight: { xs: 300, md: 460 },
            borderRadius: '12px', overflow: 'hidden', border: '0.5px solid var(--rule)',
            opacity: disabled ? 0.6 : 1, pointerEvents: disabled ? 'none' : 'auto',
          }}
        >
          <IsometricCanvas
            zones={floor}
            inspectableLocationCodes={inspectable}
            locationPulseByCode={pulses}
            operationalPresentationByLocation={presentation}
            operationalStateByLocation={states}
            // The selected bin takes the canonical green 'confirmed'
            // destination treatment (open bin), exactly as Stow uses it.
            destinationHighlight={selectedLocation ? { locationCode: selectedLocation, tone: 'confirmed' } : null}
            selectedLocationCode={selectedLocation}
            onSelect={onSelectLocation}
            onPinnedClose={() => onSelectLocation(null)}
            pinnedAction={null}
            pinnedPulseWidth={248}
            occupancyPresentation="neutral"
            showLegend={false}
            showControls={false}
            enableHoverFocus
            disablePan
            autoFit
            fitPhysicalFloorFirst
            fitPadding={0.97}
          />
        </Box>
      )}

      <Box sx={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 0.75 }}>
        <Typography component="h3" data-testid="finder-totals"
          sx={{ fontSize: 12, fontWeight: 500, color: 'var(--ink-3)' }}>
          {totals.locations === 0
            ? 'Where to find it'
            : `${totals.units} available ${totals.units === 1 ? 'unit' : 'units'} · ${totals.locations} ${totals.locations === 1 ? 'location' : 'locations'}`}
        </Typography>
        {rows.length === 0 ? (
          <Box sx={{ px: 1.5, py: 1, fontSize: 13, color: 'var(--ink-3)', border: '1px solid var(--rule)', borderRadius: '8px' }}>
            No usable stock found for this product.
          </Box>
        ) : (
          <Box
            component="ul"
            aria-label="Where to find it"
            sx={{ m: 0, p: 0, listStyle: 'none', border: '1px solid var(--rule)', borderRadius: '8px', overflow: 'hidden' }}
          >
            {rows.map((r) => {
              const selected = r.location_code === selectedLocation;
              return (
                <Box
                  component="li"
                  key={r.key}
                  aria-selected={selected}
                  data-testid={`finder-row-${r.location_code}`}
                  sx={{
                    display: 'flex', alignItems: 'center', gap: 1, px: 1.5, py: 1,
                    borderBottom: '1px solid var(--rule)', '&:last-of-type': { borderBottom: 'none' },
                    bgcolor: selected ? 'var(--accent-selected)' : 'transparent',
                  }}
                >
                  <Box
                    component="button"
                    type="button"
                    disabled={disabled}
                    aria-label={`Show ${formatLocationAddress(r.location_code, floor)} on the map`}
                    onClick={() => onSelectLocation(selected ? null : r.location_code)}
                    sx={{
                      flex: 1, minWidth: 0, textAlign: 'left', background: 'none', border: 'none', p: 0,
                      font: 'inherit', fontSize: 13, cursor: disabled ? 'default' : 'pointer',
                      color: r.acquirable ? 'var(--ink)' : 'var(--ink-3)',
                      '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: 2 },
                    }}
                  >
                    <b>{formatLocationAddress(r.location_code, floor)}</b>{' · '}{r.label}{' · '}{r.quantity} {r.quantityLabel}
                    {r.unavailable > 0 ? ` · ${r.unavailable} unavailable` : ''}
                    {r.blocked ? ` · can’t use (${r.blocked.replace(/_/g, ' ')})` : ''}
                  </Box>
                  {r.acquirable && acquirable.has(r.location_code) && renderAction?.(r.action)}
                </Box>
              );
            })}
          </Box>
        )}
      </Box>
    </Box>
  );
}
