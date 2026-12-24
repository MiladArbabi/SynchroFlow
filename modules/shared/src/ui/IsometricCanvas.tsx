// modules/shared/src/ui/IsometricCanvas.tsx
/**
 * IsometricCanvas — 2.5D isometric SVG floor plan renderer (Phase 3)
 * -------------------------------------------------------------------
 * Pure SVG isometric projection — no Three.js dependency.
 * Read-only surface — editing remains in 2D mode.
 *
 * Coordinate system (world → screen):
 *   screenX = (worldX - worldY) * TILE_W / 2  + originX
 *   screenY = (worldX + worldY) * TILE_H / 2  - worldZ * LEVEL_H + originY
 *
 * Each zone renders as a 3-face isometric box:
 *   TOP   face — zone_type colour at full opacity
 *   LEFT  face — 70% opacity (shadow)
 *   RIGHT face — 50% opacity (deeper shadow)
 *
 * Frame zones (warehouse/lane/shelf) render as flat floor tiles (z=0).
 * Bins render with height = rack_levels × LEVEL_HEIGHT metres.
 *
 * Render order: painter's algorithm — sort by (x + y) ascending so
 * back zones render first and front zones paint over them correctly.
 */
import { useState, useRef, useCallback, useEffect, useLayoutEffect, useMemo } from 'react';
import { Box, Typography } from '@mui/material';
import { boundsOfPoints, unionViewportBounds, fitViewport, clampViewportOffset, preserveViewport, zoomViewportAtCenter } from './warehouseViewport.js';
import { DEFAULT_COMPONENT_FOOTPRINT, floorObjects, projectWarehouseRoot } from './warehouseGeometry.js';
import { rackLevelHostOf, rackLevelIndex } from '../contracts/rack-levels.js';
import type { LocationPulse, WarehouseZone, OperationalMapState, OperationalMapPresentation, DestinationHighlight, DestinationHighlightTone } from './IsometricCanvas.types.js';

// ── IsometricZoneView ─────────────────────────────────────────────────────────
/**
 * Embeddable presentational component — renders a single zone as an isometric box.
 * No pan/zoom/interaction. Intended for product/order detail page embeds.
 * Props:
 *   zone    — the zone to render (must have width, depth, rack_levels)
 *   width   — SVG viewport width in px (default 120)
 *   height  — SVG viewport height in px (default 90)
 */
export interface IsometricZoneViewProps {
  zone: WarehouseZone;
  width?: number;
  height?: number;
}

// ── Constants ────────────────────────────────────────────────────────────────
const ISO_SCALE    = 60;   // px per metre (world scale)
const LEVEL_HEIGHT = 0.5;  // metres per rack level
const TILE_W       = ISO_SCALE;       // width of one metre in screen px
const TILE_H       = TILE_W / 2;     // height of one metre in screen px (2:1 ratio)
const LEVEL_H      = ISO_SCALE * 0.6; // screen px per rack level height

// Physical zones share one neutral base family. Zone type remains encoded by
// label, geometry and alpha hierarchy — strong colour is reserved for live
// operational state and explicit analytical overlays.
const ZONE_KEYS = ['lane','shelf','warehouse','storage','pick','pack','receive','ship','returns','problem','kitting','quarantine'] as const;

const FILL_A: Record<string, number> = {
  warehouse: 0.15, shelf: 0.20, lane: 0.25, storage: 0.30,
  pick: 0.35, receive: 0.35, ship: 0.35, pack: 0.40,
  returns: 0.40, problem: 0.48, kitting: 0.40, quarantine: 0.50,
};

const STROKE_A: Record<string, number> = {
  warehouse: 0.4, shelf: 0.5, lane: 0.6, storage: 0.7,
  pick: 0.9, pack: 0.9, receive: 0.9, ship: 0.9,
  returns: 0.9, problem: 1.0, kitting: 0.9, quarantine: 1.0,
};

// Keep zone colours as live CSS references so theme availability and mode changes
// are reflected without rebuilding module-level constants.
function zoneRGBVar(key: string): string {
  return `var(--zone-${key}, 100,116,139)`;
}

const ZONE_COLORS: Record<string, string> = Object.fromEntries(
  ZONE_KEYS.map(k => [
    k,
    `rgba(${zoneRGBVar('storage')},${FILL_A[k] ?? 0.30})`,
  ])
);

const ZONE_STROKE: Record<string, string> = Object.fromEntries(
  ZONE_KEYS.map(k => [
    k,
    `rgba(${zoneRGBVar('storage')},${STROKE_A[k] ?? 0.7})`,
  ])
);

// ── Operational state visual grammar ────────────────────────────────────────
// OVERVIEW-LIVE-MAP-01 Slice C: the renderer paints an explicit,
// caller-resolved OperationalMapState as an overlay/treatment on top of the
// existing base and analytical fill — it never decides severity itself.
// Pure and renderer-only so state→visual mapping stays testable without a
// DOM render.
export interface OperationalVisualTreatment {
  /** Stroke/ring colour token for this state. */
  stroke: string;
  /** Fill opacity of the semantic ring overlay — quieter than active/critical for 'healthy'. */
  ringOpacity: number;
  /** Top-face outline width when this state applies and the object is not selected. */
  strokeWidth: number;
  /** Rack-level side-face outline width for the same state. */
  sideStrokeWidth: number;
}

const OPERATIONAL_TREATMENT: Record<Exclude<OperationalMapState, 'neutral'>, OperationalVisualTreatment> = {
  active:   { stroke: 'var(--space-azure)',  ringOpacity: 0.10, strokeWidth: 1.4, sideStrokeWidth: 0.6 },
  // Quieter than active/critical by design — recent completion, not a permanent success banner.
  healthy:  { stroke: 'var(--good-ink)',     ringOpacity: 0.07, strokeWidth: 1.2, sideStrokeWidth: 0.5 },
  stale:    { stroke: 'var(--warning-ink)',  ringOpacity: 0.10, strokeWidth: 1.3, sideStrokeWidth: 0.6 },
  // Same amber family as 'stale' but a stronger intensity, per the approved grammar.
  warning:  { stroke: 'var(--warning-ink)',  ringOpacity: 0.16, strokeWidth: 1.7, sideStrokeWidth: 0.7 },
  // Critical must clearly override every other treatment's visual emphasis.
  critical: { stroke: 'var(--critical-ink)', ringOpacity: 0.18, strokeWidth: 1.8, sideStrokeWidth: 0.8 },
};

/**
 * Resolves the explicit visual treatment for a non-neutral operational
 * state. 'neutral' or undefined returns null, leaving base/analytical
 * rendering completely unchanged — this is how backward compatibility for
 * every caller that never passes an operational state is preserved.
 */
export function resolveOperationalVisualTreatment(
  state: OperationalMapState | undefined
): OperationalVisualTreatment | null {
  if (!state || state === 'neutral') return null;
  return OPERATIONAL_TREATMENT[state];
}

// SF-STOW-UX-REFINEMENT-01 — destination emphasis paints the WHOLE geometry
// (top face and every rack-level side slice), so a lit rack can never read as
// one assigned level. Opt-in: no tone leaves rendering unchanged.
export interface DestinationVisualTreatment {
  color: string;
  topFillOpacity: number;
  sideFillOpacity: number;
  strokeWidth: number;
  /** Draws an inset cavity on the top face: the bin reads as open, ready to receive. */
  openBin: boolean;
  /** L2.8 UX-04: subtle pulse (dropped under prefers-reduced-motion). */
  pulse?: boolean;
}

const DESTINATION_TREATMENT: Record<DestinationHighlightTone, DestinationVisualTreatment> = {
  confirmed: { color: 'var(--good-ink)', topFillOpacity: 0.45, sideFillOpacity: 0.35, strokeWidth: 2, openBin: true },
  // Restrained: guidance only until the bin's label is scanned.
  suggested: { color: 'var(--accent)', topFillOpacity: 0.16, sideFillOpacity: 0.1, strokeWidth: 1.4, openBin: false },
  // Same amber channel and pulse as the UX-C13 search highlight.
  active: { color: 'var(--warning-ink)', topFillOpacity: 0.34, sideFillOpacity: 0.22, strokeWidth: 1.8, openBin: false, pulse: true },
};

export function resolveDestinationVisualTreatment(
  tone: DestinationHighlightTone | undefined,
): DestinationVisualTreatment | null {
  return tone ? DESTINATION_TREATMENT[tone] : null;
}

// ── Isometric projection ──────────────────────────────────────────────────────
/**
 * Project a 3D world point to 2D screen coordinates.
 * @param wx  world X (metres, rightward)
 * @param wy  world Y (metres, downward/depth)
 * @param wz  world Z (metres, upward height)
 * @param zoom current zoom level
 */
function project(wx: number, wy: number, wz: number, zoom: number, flipped = false): { sx: number; sy: number } {
  const tw = TILE_W * zoom;
  const th = TILE_H * zoom;
  const lh = LEVEL_H * zoom;
  const sx = flipped ? (wy - wx) * tw / 2 : (wx - wy) * tw / 2;
  return {
    sx,
    sy: (wx + wy) * th / 2 - wz * lh,
  };
}

/** Camera bounds use the same projected corners/heights as the renderer. */
function projectedGeometryBounds(zones: readonly WarehouseZone[], flipped: boolean) {
  const points: { sx: number; sy: number }[] = [];
  for (const zone of zones) {
    if (zone.position_x == null || zone.position_y == null) continue;
    const x = Number(zone.position_x), y = Number(zone.position_y);
    const w = Number(zone.width ?? DEFAULT_COMPONENT_FOOTPRINT.width);
    const d = Number(zone.depth ?? DEFAULT_COMPONENT_FOOTPRINT.depth);
    if (![x, y, w, d].every(Number.isFinite) || w <= 0 || d <= 0) continue;
    const height = ['warehouse', 'lane', 'shelf'].includes(zone.type) ? 0 : Number(zone.rack_levels ?? 1) * LEVEL_HEIGHT;
    for (const z of [0, Number.isFinite(height) ? height : 0]) {
      for (const [px, py] of [[x, y], [x + w, y], [x + w, y + d], [x, y + d]]) points.push(project(px, py, z, 1, flipped));
    }
  }
  return boundsOfPoints(points);
}


type ScreenPoint = ReturnType<typeof project>;

function rotateScreenPoint(
  point: ScreenPoint,
  origin: ScreenPoint,
  angle: number
): ScreenPoint {
  const radians = (angle * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const dx = point.sx - origin.sx;
  const dy = point.sy - origin.sy;

  return {
    sx: origin.sx + dx * cos - dy * sin,
    sy: origin.sy + dx * sin + dy * cos,
  };
}

/**
 * OV-133: shared edge-label geometry for warehouse frames and synthetic
 * stations. The same metrics drive SVG rendering and station fit bounds so a
 * detached plate can never be clipped or drift away from its measured area.
 */
/**
 * Shared text-width heuristic for every label plate in this renderer
 * (identity edge plates and the Slice D.1 primary operational badge) so
 * sizing logic is written once and stays visually consistent.
 */
function measureLabelPlateWidth(label: string, fontSize: number): number {
  return label.length * (fontSize * 0.6 + 0.5);
}

function getEdgeLabelGeometry(
  label: string,
  start: ScreenPoint,
  end: ScreenPoint,
  zoom: number
) {
  const angle =
    (Math.atan2(end.sy - start.sy, end.sx - start.sx) * 180) / Math.PI;
  const fontSize = Math.round(8 * zoom);
  const textWidth = measureLabelPlateWidth(label, fontSize);
  const plateX = start.sx - 4 * zoom;
  const plateY = start.sy + 11 * zoom;
  const plateWidth = textWidth + 8 * zoom;
  const plateHeight = fontSize + 6 * zoom;

  const plateCorners = [
    { sx: plateX, sy: plateY },
    { sx: plateX + plateWidth, sy: plateY },
    { sx: plateX + plateWidth, sy: plateY + plateHeight },
    { sx: plateX, sy: plateY + plateHeight },
  ].map(point => rotateScreenPoint(point, start, angle));

  return {
    angle,
    fontSize,
    plateX,
    plateY,
    plateWidth,
    plateHeight,
    plateCorners,
  };
}

function EdgeLabelPlate({
  label,
  start,
  end,
  zoom,
}: {
  label: string;
  start: ScreenPoint;
  end: ScreenPoint;
  zoom: number;
}) {
  const geometry = getEdgeLabelGeometry(label, start, end, zoom);

  return (
    <g
      transform={`rotate(${geometry.angle} ${start.sx} ${start.sy})`}
      style={{ pointerEvents: 'none' }}
    >
      <rect
        x={geometry.plateX}
        y={geometry.plateY}
        width={geometry.plateWidth}
        height={geometry.plateHeight}
        rx={2 * zoom}
        fill="var(--ink)"
        opacity={0.82}
      />
      <text
        x={start.sx}
        y={geometry.plateY}
        dy={geometry.plateHeight / 2}
        textAnchor="start"
        dominantBaseline="middle"
        fontSize={geometry.fontSize}
        fontWeight="600"
        fill="var(--bg)"
        fontFamily="monospace"
        letterSpacing={0.5}
      >
        {label}
      </text>
    </g>
  );
}

/** Convert 6 projected corners to SVG polygon points string */
function pts(...coords: { sx: number; sy: number }[]): string {
  return coords.map(c => `${c.sx.toFixed(1)},${c.sy.toFixed(1)}`).join(' ');
}

// ── IsometricBox ──────────────────────────────────────────────────────────────
type FocusTone = 'empty' | 'risk';

/**
 * ZONE-SHAPE-01: which building edge a dock zone faces. The bay is carved from
 * the top face on this side, so a SHIP or RECEIVE zone reads as a truck berth
 * by silhouette before its label is legible.
 */
type DockBay = 'north' | 'south' | 'east' | 'west';

interface BoxProps {
  wx: number; wy: number;
  ww: number; wd: number;
  wh: number;
  colorKey: string;
  isSelected: boolean;
  /** OV-HOVER-01: transient pointer focus, weaker than persistent selection. */
  isHovered?: boolean;
  /** OV-HOVER-01: restrained dimming of unrelated physical bins. */
  isHoverDimmed?: boolean;
  /** Occupancy 0–1 fraction overrides the normal zone fill. */
  occupancyFraction?: number;
  /** Explicit semantic emphasis used by empty and stock-out overlays. */
  focusTone?: FocusTone;
  /** Operational critical state overlays the physical/analytical fill without replacing it. */
  isCritical?: boolean;
  /**
   * OVERVIEW-LIVE-MAP-01 Slice C: explicit merchant-facing operational state,
   * resolved entirely by the caller (e.g. Overview). Overlay only — never
   * replaces base/analytical fill. 'critical' here and isCritical=true are
   * treated identically; both come from independent, page-owned sources.
   */
  operationalState?: OperationalMapState;
  /** SF-STOW-UX-REFINEMENT-01 — whole-geometry destination emphasis; overrides selection paint. */
  destinationTone?: DestinationHighlightTone;
  /**
   * MI-D11 — contextual search match. Its own channel: a marker glyph above
   * the top face. Never a fill, selection stroke or status ring.
   */
  searchMatchCode?: string;
  /** UX-C13 — this box itself is an exact search match (amber highlight). */
  searchHighlight?: boolean;
  /** UX-C13 — prefers-reduced-motion: keep the highlight, drop the pulse. */
  reduceMotion?: boolean;
  /**
   * MI-D13 / MI-D16 — rack levels claimed by a child location (rack_level).
   * Only these slices carry an identity and are selectable; every other
   * slice stays decorative geometry.
   */
  addressableLevels?: ReadonlyArray<{ code: string; level: number; selected: boolean; matched: boolean; destination?: DestinationHighlightTone }>;
  /** Exact level selection; never selects the host rack. */
  onSelectLevel?: (code: string) => void;
  /** Level slices are keyboard targets only when the canvas is inspectable. */
  levelsFocusable?: boolean;
  /**
   * ZONE-SHAPE-01: carve a truck berth out of the top face on this building
   * edge. Derived in IsometricCanvas, which owns the world bbox — this is
   * geometry, not business truth, so the renderer resolves it.
   */
  dockBay?: DockBay | null;
  isFrame: boolean;
  isDimmed?: boolean;
  /** Opt-in opacity for focus/filter dimming. Defaults to the historic 0.25. */
  dimmedOpacity?: number;
  /**
   * FP-214: warehouse_locations.active = false. Distinct from isDimmed —
   * isDimmed is transient view state (filter rail, focus overlay) and clears
   * when the user changes filters; isInactive is persisted zone state and
   * must survive every view change. Rendered at higher opacity than dimming
   * plus a dashed outline so the two are never confused.
   */
  isInactive?: boolean;
  label: string;
  rackLevels: number | null;
  zoom: number;
  flipped: boolean;
  onClick: () => void;
}

function IsometricBox({
  wx, wy, ww, wd, wh,
  colorKey,
  isSelected,
  isHovered,
  isHoverDimmed,
  isFrame,
  isDimmed,
  dimmedOpacity,
  isInactive,
  label,
  rackLevels,
  zoom,
  onClick,
  flipped,
  occupancyFraction,
  focusTone,
  isCritical,
  operationalState,
  destinationTone,
  searchMatchCode,
  searchHighlight,
  reduceMotion,
  addressableLevels,
  onSelectLevel,
  levelsFocusable,
  dockBay,
}: BoxProps) {
  const baseFill      = ZONE_COLORS[colorKey] ?? ZONE_COLORS.storage;
  const stroke        = ZONE_STROKE[colorKey] ?? ZONE_STROKE.storage;
  const selStroke      = 'var(--accent)';
  const hoverStroke    = 'var(--ink-2)';
  // Legacy problemByLocation-derived isCritical and the new operationalState
  // are independent inputs from the same page; either alone is enough to
  // reach the highest-severity treatment.
  const resolvedOperationalState: OperationalMapState | undefined =
    isCritical || operationalState === 'critical' ? 'critical' : operationalState;
  const operationalTreatment = resolveOperationalVisualTreatment(resolvedOperationalState);
  const destinationTreatment = resolveDestinationVisualTreatment(destinationTone);
  const faceStroke     = operationalTreatment
    ? operationalTreatment.stroke
    : isHovered
      ? hoverStroke
      : stroke;

  // Occupancy heatmap: empty grey → low green → medium orange → high red.
  const fillOverride = occupancyFraction != null
    ? occupancyFraction >= 0.85 ? `rgba(${zoneRGBVar('quarantine')},0.75)`
    : occupancyFraction >= 0.5  ? `rgba(${zoneRGBVar('pack')},0.65)`
    : occupancyFraction > 0     ? `rgba(${zoneRGBVar('receive')},0.55)`
    : 'rgba(100,116,139,0.25)'
    : null;

  // Focus overlays use explicit semantics instead of relying only on dimming.
  const focusFill = focusTone === 'risk'
    ? `rgba(${zoneRGBVar('quarantine')},0.72)`
    : focusTone === 'empty'
      ? 'rgba(100,116,139,0.55)'
      : null;

  // Apply the active overlay colour to the complete bin.
  const fill = focusFill ?? fillOverride ?? baseFill;
  // RECOUNT-CTA-33b: focusFill/fillOverride paint a saturated red/orange top
  // face (e.g. focusTone="risk"). var(--accent) is also orange, so a selected
  // label loses contrast on that fill — var(--bg) is the existing high-contrast
  // text-on-saturated-fill token already used elsewhere in this file (see the
  // problem-count badge and EdgeLabelPlate below).
  const hasColoredOverlay = focusFill != null || fillOverride != null;

  // Per-level fill cycles dark → light → default every three levels.
  const LEVEL_ALPHA_FACTORS = [0.85, 0.55, 1.0];
  function levelFill(levelIndex: number): string {
    const factor = LEVEL_ALPHA_FACTORS[levelIndex % 3];
    return fill.replace(/[\d.]+\)$/, m => `${Math.min(1, parseFloat(m) * factor * 2.5)})`);
  }

  // 8 corners of the box in world space → projected
  // Bottom face corners
  const b00 = project(wx,      wy,      0,  zoom, flipped);
  const b10 = project(wx + ww, wy,      0,  zoom, flipped);
  const b11 = project(wx + ww, wy + wd, 0,  zoom, flipped);
  const b01 = project(wx,      wy + wd, 0,  zoom, flipped);
  // Top face corners
  const t00 = project(wx,      wy,      wh, zoom, flipped);
  const t10 = project(wx + ww, wy,      wh, zoom, flipped);
  const t11 = project(wx + ww, wy + wd, wh, zoom, flipped);
  const t01 = project(wx,      wy + wd, wh, zoom, flipped);

  // ZONE-SHAPE-01: top face as 4 points normally, 8 when a dock bay is carved.
  // The notch is cut in WORLD space and projected through the same project(),
  // so `flipped` needs no special handling. Both dock zone types are flat
  // slabs (rack_levels null), so the notch in the top face is the whole shape —
  // there are no interior walls to draw.
  const BAY_ALONG = 0.40;  // fraction of the wall-facing extent
  const BAY_DEEP  = 0.35;  // fraction of the perpendicular extent
  const topFacePoints: ScreenPoint[] = (() => {
    if (!dockBay) return [t00, t10, t11, t01];
    const p = (x: number, y: number) => project(x, y, wh, zoom, flipped);
    if (dockBay === 'north' || dockBay === 'south') {
      const bw = ww * BAY_ALONG;
      const x0 = wx + (ww - bw) / 2;
      const x1 = x0 + bw;
      const bd = wd * BAY_DEEP;
      if (dockBay === 'north') {
        // Notch bites into the wy edge.
        return [t00, p(x0, wy), p(x0, wy + bd), p(x1, wy + bd), p(x1, wy), t10, t11, t01];
      }
      // South: notch bites into the wy + wd edge.
      return [t00, t10, t11, p(x1, wy + wd), p(x1, wy + wd - bd), p(x0, wy + wd - bd), p(x0, wy + wd), t01];
    }
    const bh = wd * BAY_ALONG;
    const y0 = wy + (wd - bh) / 2;
    const y1 = y0 + bh;
    const bdx = ww * BAY_DEEP;
    if (dockBay === 'west') {
      // Notch bites into the wx edge.
      return [t00, t10, t11, t01, p(wx, y1), p(wx + bdx, y1), p(wx + bdx, y0), p(wx, y0)];
    }
    // East: notch bites into the wx + ww edge (the t10→t11 boundary segment).
    // D.2 GEOMETRY FIX: t10 must lead the notch trace, not trail it — the
    // previous point order (notch trace, then t10, then t11) crossed edge
    // t00→p(wx+ww,y0) over edge p(wx+ww,y1)→t10, producing a self-intersecting
    // top face whose outline no longer matched the (correctly computed) side
    // walls below it — the "detached" RECEIVE-1/SHIP-1 faces. Every other
    // direction already orders its untouched corners before its notch trace
    // (north starts the trace at t00 itself; south lists t00,t10,t11 first;
    // west lists all four corners first) — this mirrors that same rule.
    return [t00, t10, p(wx + ww, y0), p(wx + ww - bdx, y0), p(wx + ww - bdx, y1), p(wx + ww, y1), t11, t01];
  })();

  // Darken side faces
  const leftFill   = fill.replace(/[\d.]+\)$/, m => `${Math.min(1, parseFloat(m) * 1.4)})`).replace('rgba', 'rgba').replace(/,[\d.]+\)/, `,${0.55})`);
  const rightFill  = fill.replace(/,[\d.]+\)/, `,${0.40})`);

  const isFlat = wh < 0.01;

  // OV-145: bin height already treats a missing rack_levels value as one level.
  // Apply the same fallback to the side slices so every non-flat bin is closed.
  const renderedRackLevels = Math.max(1, rackLevels ?? 1);

  return (
    /* Group opacity keeps top, sides, labels, and strokes in one focus state. */
    <g
      onClick={onClick}
      style={{ cursor: 'pointer' }}
      opacity={
        isDimmed
          ? (dimmedOpacity ?? 0.25)
          : isInactive
            ? 0.4
            : isHoverDimmed
              ? 0.55
              : 1
      }
    >
      {/* Left and right faces are now rendered as per-level slices below.
          Full-height polygons removed to avoid double-painting over level bands. */}
      {/* Top face */}
      <polygon
        points={pts(...topFacePoints)}
        fill={fill}
        stroke={destinationTreatment ? destinationTreatment.color : isSelected ? selStroke : faceStroke}
        strokeWidth={
          destinationTreatment
            ? destinationTreatment.strokeWidth
            : isSelected
            ? 2
            : operationalTreatment
              ? operationalTreatment.strokeWidth
              : isHovered
                ? 1.4
                : 1
        }
        strokeDasharray={isInactive ? '3 2' : undefined}
        opacity={isFlat ? 0.6 : 1}
      />

      {/* UX-C13 — exact search match: amber wash + outline on the top face with
          a subtle pulse (none under prefers-reduced-motion). Drawn beneath the
          status/selection overlays so those channels stay on top. */}
      {searchHighlight && searchMatchCode != null && (
        <g data-search-highlight={searchMatchCode} style={{ pointerEvents: 'none' }}>
          <polygon points={pts(...topFacePoints)} fill="var(--warning-ink)" fillOpacity={0.34}
            stroke="var(--warning-ink)" strokeWidth={1.8}>
            {!reduceMotion && <animate attributeName="fill-opacity" values="0.34;0.14;0.34" dur="2.4s" repeatCount="indefinite" />}
          </polygon>
        </g>
      )}

      {operationalTreatment && (
        <polygon
          points={pts(...topFacePoints)}
          fill={operationalTreatment.stroke}
          fillOpacity={operationalTreatment.ringOpacity}
          stroke={operationalTreatment.stroke}
          strokeWidth={1.2}
          style={{ pointerEvents: 'none' }}
        />
      )}
      {destinationTreatment && (
        <polygon
          data-destination-tone={destinationTone}
          points={pts(...topFacePoints)}
          fill={destinationTreatment.color}
          fillOpacity={destinationTreatment.topFillOpacity}
          stroke={destinationTreatment.color}
          strokeWidth={destinationTreatment.strokeWidth}
          style={{ pointerEvents: 'none' }}
        >
          {destinationTreatment.pulse && !reduceMotion && (
            <animate attributeName="fill-opacity" values={`${destinationTreatment.topFillOpacity};0.14;${destinationTreatment.topFillOpacity}`} dur="2.4s" repeatCount="indefinite" />
          )}
        </polygon>
      )}
      {destinationTreatment?.openBin && !isFlat && renderedRackLevels === 1 && (() => {
        // Open bin: an inset cavity on the top face, shaded like depth. Single
        // level only: on a multilevel rack a top-face opening would point at
        // the top shelf, a level that is never addressed. The whole-geometry
        // tint alone confirms a rack.
        const INSET = 0.18;
        const ix = ww * INSET;
        const iy = wd * INSET;
        const c = (x: number, y: number) => project(x, y, wh, zoom, flipped);
        return (
          <polygon
            data-testid="destination-open-bin"
            points={pts(c(wx + ix, wy + iy), c(wx + ww - ix, wy + iy), c(wx + ww - ix, wy + wd - iy), c(wx + ix, wy + wd - iy))}
            fill="var(--ink)"
            fillOpacity={0.28}
            stroke={destinationTreatment.color}
            strokeWidth={1}
            style={{ pointerEvents: 'none' }}
          />
        );
      })()}
      {/* Selection highlight */}
      {isSelected && !destinationTreatment && (
        <polygon
          points={pts(...topFacePoints)}
          fill="none"
          stroke={selStroke}
          strokeWidth="2"
          strokeDasharray="4 2"
          opacity="0.8"
        />
      )}
      {/* Label on top face */}
      {(() => {
        const centre = project(wx + ww / 2, wy + wd / 2, wh + 0.05, zoom, flipped);
        const fontSize = Math.max(7, Math.min(10, TILE_W * zoom * ww * 0.12));
        return (
          <text
            x={centre.sx} y={centre.sy}
            textAnchor="middle" dominantBaseline="middle"
            fontSize={fontSize}
            fontFamily="monospace" fontWeight={isSelected ? 700 : 600}
            fill={destinationTreatment ? 'var(--ink)' : isSelected ? (hasColoredOverlay ? 'var(--bg)' : 'var(--accent)') : isFrame ? `rgba(${zoneRGBVar('lane')},0.9)` : 'var(--ink)'}
            style={{ pointerEvents: 'none', userSelect: 'none' }}>
            {label}
          </text>
        );
      })()}
      {searchMatchCode != null && (() => {
        // MI-D11 — search-match marker: an ink pin above the top face, outlined
        // in the background colour so it reads on any fill or status ring.
        const top = project(wx + ww / 2, wy + wd / 2, wh + 0.05, zoom, flipped);
        const r = Math.max(3, Math.min(5, TILE_W * zoom * 0.05));
        const cy = top.sy - r * 3.2;
        return (
          <g data-search-match={searchMatchCode} style={{ pointerEvents: 'none' }}>
            <line x1={top.sx} y1={cy + r} x2={top.sx} y2={top.sy - r * 0.6} stroke="var(--warning-ink)" strokeWidth={1.4} />
            <circle cx={top.sx} cy={cy} r={r} fill="var(--warning-ink)" stroke="var(--bg)" strokeWidth={1.2} />
          </g>
        );
      })()}
      {/* Rack level faces — every non-flat bin receives at least one filled slice.
          Additional levels retain the existing dark→light→default cycle. */}
      {!isFlat && Array.from({ length: renderedRackLevels }, (_, i) => {
        const z0 = i * LEVEL_HEIGHT;
        const z1 = (i + 1) * LEVEL_HEIGHT;
        const lFill = levelFill(i);
        const lFillDark  = lFill.replace(/[\d.]+\)$/, m => `${Math.min(1, parseFloat(m) * 0.75)})`);
        // ZONE-SHAPE-01: a dock bay cuts the slab, so the affected side face is
        // rendered as two segments with the notch's inner wall between them.
        // Only two faces are visible in this projection — the wy+wd edge (left)
        // and the wx+ww edge (right) — so a north or west bay cuts a hidden
        // face and contributes only its inner wall.
        const q = (x: number, y: number, z: number) => project(x, y, z, zoom, flipped);
        const bayAlongX = dockBay === 'north' || dockBay === 'south';
        const bw = bayAlongX ? ww * BAY_ALONG : wd * BAY_ALONG;
        const bd = bayAlongX ? wd * BAY_DEEP  : ww * BAY_DEEP;
        const a0 = bayAlongX ? wx + (ww - bw) / 2 : wy + (wd - bw) / 2;
        const a1 = a0 + bw;

       // ZONE-SHAPE-01: the bay is a cut through the slab — no floor, no lid.
        // Only walls of the REMAINING solid are drawn, and only those facing
        // +x or +y (toward the viewer). North and west bays cut the far edges,
        // so every exposed wall faces away and nothing extra is drawn: the
        // notch in the top face alone shows the ground through the gap.
        const faces: Array<{ pts: ScreenPoint[]; fill: string }> = [];

        if (dockBay === 'south') {
          const yb = wy + wd - bd;
          faces.push({ pts: [q(wx, wy + wd, z0), q(a0, wy + wd, z0), q(a0, wy + wd, z1), q(wx, wy + wd, z1)], fill: lFill });
          faces.push({ pts: [q(a1, wy + wd, z0), q(wx + ww, wy + wd, z0), q(wx + ww, wy + wd, z1), q(a1, wy + wd, z1)], fill: lFill });
          // Back of the recess, facing +y.
          faces.push({ pts: [q(a0, yb, z0), q(a1, yb, z0), q(a1, yb, z1), q(a0, yb, z1)], fill: lFill });
          // Only the a0 return faces +x; the a1 return faces -x and is hidden.
          faces.push({ pts: [q(a0, yb, z0), q(a0, wy + wd, z0), q(a0, wy + wd, z1), q(a0, yb, z1)], fill: lFillDark });
        } else {
          faces.push({ pts: [q(wx, wy + wd, z0), q(wx + ww, wy + wd, z0), q(wx + ww, wy + wd, z1), q(wx, wy + wd, z1)], fill: lFill });
        }

        if (dockBay === 'east') {
          const xb = wx + ww - bd;
          faces.push({ pts: [q(wx + ww, wy, z0), q(wx + ww, a0, z0), q(wx + ww, a0, z1), q(wx + ww, wy, z1)], fill: lFillDark });
          faces.push({ pts: [q(wx + ww, a1, z0), q(wx + ww, wy + wd, z0), q(wx + ww, wy + wd, z1), q(wx + ww, a1, z1)], fill: lFillDark });
          faces.push({ pts: [q(xb, a0, z0), q(xb, a1, z0), q(xb, a1, z1), q(xb, a0, z1)], fill: lFillDark });
          faces.push({ pts: [q(xb, a0, z0), q(wx + ww, a0, z0), q(wx + ww, a0, z1), q(xb, a0, z1)], fill: lFill });
        } else {
          faces.push({ pts: [q(wx + ww, wy, z0), q(wx + ww, wy + wd, z0), q(wx + ww, wy + wd, z1), q(wx + ww, wy, z1)], fill: lFillDark });
        }

        const addressable = addressableLevels?.find((l) => l.level === i + 1);
        const select = addressable && onSelectLevel ? () => onSelectLevel(addressable.code) : undefined;
        return (
          <g key={i}
            data-rack-level-code={addressable?.code}
            data-rack-level={addressable ? String(addressable.level) : undefined}
            data-level-selected={addressable?.selected ? 'true' : undefined}
            data-level-search-match={addressable?.matched ? 'true' : undefined}
            data-level-destination={addressable?.destination}
            role={addressable ? 'button' : undefined}
            aria-label={addressable ? `Inspect level ${addressable.level} · ${addressable.code}` : undefined}
            aria-pressed={addressable ? addressable.selected : undefined}
            tabIndex={addressable && levelsFocusable ? 0 : undefined}
            onClick={select ? (event) => { event.stopPropagation(); select(); } : undefined}
            onKeyDown={select ? (event) => {
              if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
                event.preventDefault(); event.stopPropagation(); select();
              }
            } : undefined}
          >
            {faces.map((f, fi) => (
              <polygon
                key={fi}
                points={pts(...f.pts)}
                fill={f.fill}
                stroke={destinationTreatment ? destinationTreatment.color : faceStroke}
                strokeWidth={destinationTreatment ? 0.8 : operationalTreatment ? operationalTreatment.sideStrokeWidth : 0.4}
              />
            ))}
            {/* Addressable level: a thin ink tick on the visible edge marks it as a
                real position; selection (accent dashed) and search (ink outline)
                use the same channels as whole-bin selection and search. */}
            {addressable && faces.map((f, fi) => (
              <polygon
                key={`level-${fi}`}
                points={pts(...f.pts)}
                fill="none"
                stroke={addressable.destination ? resolveDestinationVisualTreatment(addressable.destination)?.color ?? selStroke
                  : addressable.selected ? selStroke : addressable.matched ? 'var(--warning-ink)' : 'var(--ink-3)'}
                strokeWidth={addressable.destination ? 2 : addressable.selected ? 1.6 : addressable.matched ? 2 : 0.6}
                strokeDasharray={addressable.selected ? '4 2' : undefined}
                style={{ pointerEvents: 'none' }}
              />
            ))}
            {destinationTreatment && faces.map((f, fi) => (
              <polygon
                key={`dest-${fi}`}
                points={pts(...f.pts)}
                fill={destinationTreatment.color}
                fillOpacity={destinationTreatment.sideFillOpacity}
                stroke="none"
                style={{ pointerEvents: 'none' }}
              />
            ))}
          </g>
        );
      })}
    </g>
  );
}

// ── OperationalBadge ──────────────────────────────────────────────────────────
/**
 * OVERVIEW-LIVE-MAP-01 Slice D — the ONE compact badge a map object may show.
 * Renders the already-resolved `primaryBadge` primitive from the caller (e.g.
 * Overview) — this component decides only pixels (size/placement/colour
 * token), never which fact wins. Reuses the existing pill-badge visual
 * language already established by the problem/stow/dock markers below.
 */
function OperationalBadge({
  pt,
  zoom,
  label,
  ariaLabel,
  fill,
  strong,
  symbol,
}: {
  pt: ScreenPoint;
  zoom: number;
  label: string;
  ariaLabel: string;
  fill: string;
  symbol?: string;
  /** Slightly stronger visual weight — used for the critical state only. */
  strong?: boolean;
}) {
  // OVERVIEW-LIVE-MAP-01 Slice D.2: modestly larger for comfortable scanning
  // at normal Overview zoom (live-browser feedback: "8 blocked orders" read
  // as technically legible but too small). Sized from label length via the
  // SAME shared text-width heuristic the identity edge plate already uses
  // (measureLabelPlateWidth) — one sizing rule driven by zoom + label
  // length, not a per-station-id special case, so "20 ready" stays compact
  // while "8 blocked orders" gets the width it needs. Still one line, still
  // the same semantic fill token, still anchored above the object.
  const baseFontSize = 7; // was 6 pre-D.2
  const padX = 5; // was 4 pre-D.2
  const h = 12; // was 10 pre-D.2
  const visibleLabel = symbol ? `${symbol} ${label}` : label;
  const w = Math.max(20, measureLabelPlateWidth(visibleLabel, baseFontSize) + padX * 2);
  return (
    <g role="img" aria-label={ariaLabel} style={{ pointerEvents: 'none' }}>
      <title>{ariaLabel}</title>
      <rect
        x={pt.sx - (w / 2) * zoom}
        y={pt.sy - (h / 2) * zoom}
        width={w * zoom}
        height={h * zoom}
        rx={2.5 * zoom}
        fill={fill}
        opacity={strong ? 1 : 0.9}
      />
      <text
        x={pt.sx}
        y={pt.sy}
        textAnchor="middle"
        dominantBaseline="middle"
        fontSize={Math.round(baseFontSize * zoom)}
        fontWeight="700"
        fill="var(--bg)"
        fontFamily="monospace"
      >
        {label}
      </text>
      {symbol && <text aria-hidden="true" x={pt.sx - (w / 2 - padX) * zoom} y={pt.sy}
        dominantBaseline="middle" fontSize={Math.round(baseFontSize * zoom)} fill="var(--bg)">{symbol}</text>}
    </g>
  );
}

// ── IsometricCanvas ───────────────────────────────────────────────────────────
export interface IsometricCanvasProps {
  zones: WarehouseZone[];
  onSelect?: (locationCode: string | null) => void;
  /** Fires for every physical-zone click without changing onSelect toggle semantics. */
  onZoneClick?: (locationCode: string) => void;
  /** Controlled physical-zone selection for callers that own inspection state. */
  selectedLocationCode?: string | null;
  /** Generic synthetic station selection, kept separate from physical location codes. */
  onStationSelect?: (stationId: string | null) => void;
  /** Controlled synthetic-station selection for callers that own inspection state. */
  selectedStationId?: string | null;
  /** Generic action for the pinned pulse card; caller owns label and behavior. */
  pinnedAction?: { label: string; onClick: () => void } | null;
  /** UX-C14/C15 — activate a pinned-card product match (exact variant). */
  onInspectProduct?: (variantId: string) => void;
  /** UX-C14 — optional thumbnail URL per variant id. */
  productThumbnails?: Readonly<Record<string, string | null | undefined>>;
  /** Optional pinned card width in pixels; hover and default pinned width stay 228. */
  pinnedPulseWidth?: number;
  /** Called when the pinned pulse close control clears selection. */
  onPinnedClose?: () => void;
  /**
   * Optional physical-location inspection eligibility. Absent: every physical
   * location may enter hover focus and selection (historic behaviour).
   * Present: only listed location_codes may; other geometry still renders
   * normally but is not an inspection target. Synthetic stations and
   * onZoneClick are unaffected.
   */
  inspectableLocationCodes?: ReadonlySet<string>;
  filteredCodes?: Set<string>;
  highlightZoneTypes?: Set<string>;
  /**
   * OV-HOVER-01: transient physical-bin hover focus.
   * Opt-in so existing IsometricCanvas consumers remain unchanged.
   */
   enableHoverFocus?: boolean;
  /**
   * OV-HOVER-02: hover plate payloads, keyed by bin location_code and station
   * id. The canvas never composes these — the page decides what is true and
   * how it is worded. Absent key = no plate, which is how a bin with nothing
   * to say stays silent.
   */
  locationPulseByCode?: Record<string, LocationPulse>;
  stationPulseById?: Record<string, LocationPulse>;
  /** Bin location codes to emphasize; an empty array means focus mode has zero matches. */
  focusedBins?: string[];
  /**
   * MI-D08 / MI-D11 — contextual search matches (exact location codes). Each
   * match carries a marker; other bins are dimmed. Independent of selection,
   * hover, overlays and operational status. Absent = rendering unchanged; an
   * empty set means the search has zero matches.
   */
  searchMatchCodes?: ReadonlySet<string>;
  /** Semantic colour applied to bins contained in focusedBins. */
  focusTone?: FocusTone;
  /** Opt-in contrast for non-focused bins; default preserves existing rendering. */
  focusDimOpacity?: number;
  occupancy?: Record<string, { on_hand_quantity: number }>;
  /**
   * Optional occupancy knowledge. Absent: historic behaviour — once
   * `occupancy` is supplied, a location missing from it paints the empty tier.
   * Present: only listed location_codes may paint the empty tier when their
   * occupancy entry is missing or zero; an unlisted code with no entry keeps
   * the base (no-occupancy) fill, because missing data is not confirmed zero.
   */
  knownOccupancyLocationCodes?: ReadonlySet<string>;
  /**
   * OVERVIEW-LIVE-MAP-01 Slice D.1: 'neutral' suppresses the occupancy-driven
   * strong base-fill override (the red/orange/green heatmap in IsometricBox)
   * so operational state (Slice C) owns the strong semantic colour channel
   * instead of competing with it. Topology and the `occupancy` data itself
   * are unaffected — a caller may still read `occupancy` for its own use
   * (e.g. an "on hand" hover row) while opting the fill out. Absent or
   * 'heatmap' preserves every existing caller's rendering exactly.
   */
  occupancyPresentation?: 'heatmap' | 'neutral';
  /**
   * OVERVIEW-LIVE-MAP-01 Slice C: explicit operational state per physical
   * location_code, resolved entirely by the caller (Overview owns the
   * business interpretation — this renderer only paints it). Absent key =
   * 'neutral' = base/analytical rendering unchanged. Never inferred here.
   */
  operationalStateByLocation?: Record<string, import('./IsometricCanvas.types.js').OperationalMapState>;
  /**
   * SF-STOW-UX-REFINEMENT-01 — one caller-resolved destination painted across
   * its whole geometry. Absent = rendering unchanged for every other caller.
   */
  destinationHighlight?: DestinationHighlight | null;
  /** Same contract as operationalStateByLocation, keyed by SyntheticStation.id. */
  operationalStateByStation?: Record<string, import('./IsometricCanvas.types.js').OperationalMapState>;
  /**
   * OVERVIEW-LIVE-MAP-01 Slice D: the single already-resolved badge (plus its
   * state, for colour) per physical location_code. When present for a given
   * location, this renderer paints ONE unified badge from it and suppresses
   * the older per-fact stow/problem/dock markers for that location only, so
   * a merchant never sees two competing count badges on the same bin.
   * Absent key = no badge, exactly like every pre-Slice-D caller today.
   */
  operationalPresentationByLocation?: Record<string, OperationalMapPresentation>;
  /** Same contract as operationalPresentationByLocation, keyed by SyntheticStation.id. */
  operationalPresentationByStation?: Record<string, OperationalMapPresentation>;
  showFloor?: boolean;
  showBins?: boolean;
  /** Override default zoom for embedded contexts (default: 0.9) */
  initialZoom?: number;
  /** Override default pan offset for embedded contexts (default: { x:420, y: 120 }) */
  initialOffset?: { x: number; y: number };
  /** Auto-fit the whole layout to the container on mount/resize/zone-change (default: true) */
  autoFit?: boolean;
  fitPadding?: number;
  /**
   * GH-1392: when fitting the whole floor would draw the highlighted destination narrower than this many pixels, the same
   * map is centred on it at that width instead. For small screens; absent = the whole floor, as for every other caller.
   */
  minDestinationWidth?: number;
  /**
   * Fit physical warehouse geometry independently from synthetic apron stations.
   * Used by Overview so workflow rail volume does not shrink the actual floor.
   */
  fitPhysicalFloorFirst?: boolean;
  /** Fraction of canvas width reserved on the right for the apron rail. */
  apronReserveRatio?: number;
  /** Hide the FACES opacity legend — false for embedded/overview contexts (default: true) */
  showLegend?: boolean;
  /** Hide zoom/reset/angle controls — false for embedded/overview contexts (default: true) */
  showControls?: boolean;

  /**
   * Screen-aligned warehouse context. Unlike physical zone labels, this is UI
   * chrome rather than warehouse geometry so it remains readable and can become
   * the multi-warehouse selector without changing the floor renderer.
   */
  showWarehouseContext?: boolean;

  /**
   * Future multi-warehouse selector hook. When absent, the warehouse context is
   * informational only and exposes no fake clickable affordance.
   */
  onWarehouseContextClick?: () => void;

  /** Disable pan and scroll — true for embedded/overview contexts where autoFit owns positioning (default: false) */
  disablePan?: boolean;
  /**
   * Synthetic apron stations — order pool (inbound) and shipped-today (outbound).
   * Not backed by warehouse_locations. See overview-live-map-playbook.md §5.
   */
  stations?: import('./IsometricCanvas.types.js').SyntheticStation[];
  /**
   * Live picker activity keyed by location_code.
   * Renders operator dot markers on active bins.
   * Populated by useWmsLiveActivity — absent until v2 is wired at page level.
   */
  liveActivity?: Record<string,import('./IsometricCanvas.types.js').LiveBinActivity>;
  packQueueCount?: number;
  /**
   * OV-129: pending stow units keyed by location_code. Rendered as a badge on
   * the bin's top face — work waiting to be put away, distinct from an
   * operator being present (liveActivity). See overview-live-map-playbook §6.4.
   */
  stowPending?: Record<string, number>;
  /** OV-41: unresolved Problem Center task count keyed by physical bin. */
  problemByLocation?: Record<string, number>;
  /** OV-41: all unresolved tasks; must reconcile with located + unlocated tasks. */
  problemTaskTotal?: number;
  unlocatedProblemTaskTotal?: number;
  /**
   * OV-129c: show the live-marker key (stow / pick / pack glyphs with words).
   * Deliberately separate from `showLegend`, which controls the occupancy
   * COLOR-SCALE legend and is false on Overview. A glyph at 6px can remind a
   * user of a label they already learned; it cannot teach one. Without this
   * key the badges are unexplained integers.
   */
  showMarkerKey?: boolean;
  /**
   * OV-129d: floor-wide units awaiting stow, shown in the marker key.
   * Units, not task count — must reconcile with the sum of the badges.
   */
  stowPendingTotal?: number;
  /**
   * OV-131: units physically at a dock, keyed by location_code. Sourced from
   * inventory_units.current_location_code where status='received' — receive_jobs
   * has no location column, and its totals are expected PO quantities rather
   * than observations. See overview-live-map-playbook §6.5.
   */
  receiveAtDock?: Record<string, number>;
  /** OV-131: floor-wide units at dock, for the marker key. */
  receiveAtDockTotal?: number;
  awaitingPackCount?: number;
  /**
   * FP-NULL1: called when the unplaced-zones badge is clicked. Provide on
   * surfaces with a placement affordance (Map tab → Setup Canvas); omit on
   * read-only surfaces (Overview, Display) to render an informational-only
   * badge with no click affordance.
   */
  onUnplacedZonesClick?: () => void;
  /**
   * FP-LEGEND1: which color-scale legend to render in the top-right slot
   * (replaces the old static FACES legend). 'occupancy' shows the 4-tier
   * heatmap scale matching fillOverride's thresholds; 'stockout'/'empty'
   * show their single focusFill color; 'none' or omitted renders no legend.
   * Colors are pulled from the same rgba(var(--zone-x,...)) strings used
   * in IsometricBox's actual paint logic so this can't drift from the
   * real render.
   */
  overlay?: 'occupancy' | 'stockout' | 'empty' | 'none';
  /**
  * FP-SUMMARY1: headline counts rendered top-left, above the
  * unplaced-zones badge (FP-NULL1) if both are present. Replaces the
  * earlier FP-CTRL1 statusLabel string — this is now the primary
  * first-glance answer to "is anything wrong", not secondary status
  * text, so it's passed as structured counts (computed page-side from
  * gridLocations/gridOccupancy — a different array than `zones`, so
  * recomputing here risked the same count-mismatch found during
  * FP-NULL1/FP-SCROLL1 verification) rather than one flat string.
  */
 summaryCounts?: { atRisk: number; empty: number; total: number; unknown?: number; occupancyAvailable?: boolean };
  /**
   * FP-CTRL1: optional manual refresh trigger, rendered in the bottom-right
   * controls cluster alongside zoom/reset/mirror. useFloorPlanning has no
   * auto-refetch (staleTime: 60s, no polling, no refetchOnWindowFocus —
   * "refetch on demand" by design) so this is the only way to pull fresh
   * layout data without a full page reload once the page-level toolbar
   * button (its previous home) was removed.
   */
  onRefresh?: () => void;
}
export function IsometricCanvas({ 
    zones: allZones,
    onSelect,
    onZoneClick,
    selectedLocationCode,
    onStationSelect,
    selectedStationId,
    pinnedAction,
    onInspectProduct,
    productThumbnails,
    pinnedPulseWidth,
    onPinnedClose,
    inspectableLocationCodes,
    filteredCodes, 
    highlightZoneTypes,
    enableHoverFocus = false,
    locationPulseByCode,
    stationPulseById,
    focusedBins,
    searchMatchCodes,
    focusTone,
    focusDimOpacity = 0.25,
    occupancy,
    knownOccupancyLocationCodes,
    occupancyPresentation,
    operationalStateByLocation,
    destinationHighlight,
    operationalStateByStation,
    operationalPresentationByLocation,
    operationalPresentationByStation,
    showFloor = true,
    showBins = true, 
    initialZoom = 0.9, 
    initialOffset = { x: 420, y: 120 },
    autoFit = true,
    fitPadding = 0.68,
    minDestinationWidth,
    fitPhysicalFloorFirst = false,
    apronReserveRatio = 0.22,
    showLegend = true,
    showControls = true,
    showWarehouseContext = false,
    onWarehouseContextClick,
    disablePan = false,
    stations,
    liveActivity,
    packQueueCount,
    stowPending,
    problemByLocation,
    problemTaskTotal,
    unlocatedProblemTaskTotal,
    showMarkerKey = false,
    stowPendingTotal,
    receiveAtDock,
    receiveAtDockTotal,
    onUnplacedZonesClick,
    overlay,
    summaryCounts,
    onRefresh,
  }: IsometricCanvasProps) {
  // UX-C13 — honour prefers-reduced-motion for the search pulse.
  const [reduceMotion] = useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const svgRef = useRef<SVGSVGElement>(null);
  const [zoom, setZoom]         = useState(initialZoom);
  const [offset, setOffset]     = useState(initialOffset);
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedStation, setSelectedStation] = useState<string | null>(null);
  const [hovered, setHovered]   = useState<string | null>(null);
  const [hoveredStationId, setHoveredStationId] = useState<string | null>(null);
  // OV-HOVER-02: projected anchor of the hovered object in SVG user units.
  // Captured at hover time because the plate is an HTML sibling of the <svg>
  // and cannot reach into the scene graph. offset is added at render.
  const [hoverAnchor, setHoverAnchor] = useState<{ x: number; y: number; leftX: number } | null>(null);
  const [pinnedAnchor, setPinnedAnchor] = useState<{ x: number; y: number; leftX: number } | null>(null);
  const [flipped, setFlipped]   = useState(false);
  const [size, setSize]         = useState({ w: 0, h: 0 });
  const [visibleCanvasBottom, setVisibleCanvasBottom] = useState(0);
  const automaticViewportRef = useRef(autoFit);
  const manuallyNavigatedRef = useRef(false);
  const previousViewportSize = useRef({ w: 0, h: 0 });
  const disablePanRef = useRef(disablePan);
  disablePanRef.current = disablePan;
  const panRef = useRef<{ startX: number; startY: number; startOX: number; startOY: number } | null>(null);
  const zoomRef   = useRef(zoom);
  const offsetRef = useRef(offset);
  const sizeRef   = useRef(size);
  const bboxRef   = useRef<{ minX: number; maxX: number; minY: number; maxY: number } | null>(null);
  zoomRef.current   = zoom;
  offsetRef.current = offset;
  sizeRef.current   = size;
  const zones = useMemo(() => floorObjects(allZones).map(projectWarehouseRoot), [allZones]);
  // MI-D13: addressable levels come only from persisted child locations.
  const levelIndex = useMemo(() => rackLevelIndex(allZones), [allZones]);
  const isInspectableLocation = (code: string): boolean =>
    inspectableLocationCodes == null || inspectableLocationCodes.has(code);
  const requestedSelectedLocation = selectedLocationCode !== undefined ? selectedLocationCode : selected;
  // An ineligible location never becomes the active inspection selection.
  const activeSelectedLocation =
    requestedSelectedLocation != null && isInspectableLocation(requestedSelectedLocation)
      ? requestedSelectedLocation
      : null;
  const activeSelectedStation = selectedStationId !== undefined ? selectedStationId : selectedStation;

   // Apply zone filter rail selection; if no filter provided, show all positioned zones.
  const isFrame = (z: WarehouseZone) => z.type === 'warehouse' || z.type === 'lane' || z.type === 'shelf';
  const positionedZones = zones.filter(z =>
    z.position_x != null && z.position_y != null &&
    (filteredCodes == null || filteredCodes.has(z.location_code)) &&
    (isFrame(z) ? showFloor : showBins)
  );

  const warehouseContextName =
    zones.find(z => z.type === 'warehouse' && z.warehouse_name)?.warehouse_name ?? null;

  // ZONE-SHAPE-01: world-space extent of the physical floor. Deliberately NOT
  // bboxRef — that one projects to screen space and includes synthetic
  // stations. The isometric transform collapses wx and wy into a single sx, so
  // a screen bbox cannot answer "which building edge is this zone near", and
  // `flipped` would mirror north into south.
  const worldBox = (() => {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const z of positionedZones) {
      if (isFrame(z)) continue;
      const wx = parseFloat(String(z.position_x ?? 0));
      const wy = parseFloat(String(z.position_y ?? 0));
      const ww = parseFloat(String(z.width ?? DEFAULT_COMPONENT_FOOTPRINT.width));
      const wd = parseFloat(String(z.depth ?? DEFAULT_COMPONENT_FOOTPRINT.depth));
      if (wx < minX) minX = wx;
      if (wx + ww > maxX) maxX = wx + ww;
      if (wy < minY) minY = wy;
      if (wy + wd > maxY) maxY = wy + wd;
    }
    return Number.isFinite(minX) ? { minX, maxX, minY, maxY } : null;
  })();

  // ZONE-SHAPE-01b: explicit merchant dock direction is authoritative.
  // NULL/undefined keeps legacy layouts on Auto; `none` deliberately suppresses
  // the opening. Auto remains conservative at ambiguous corners rather than
  // inventing a physical warehouse direction.
  const DOCK_BAY_AMBIGUITY = 0.15;
  const dockBayFor = (z: WarehouseZone): DockBay | null => {
    if (z.zone_type !== 'ship' && z.zone_type !== 'receive') return null;

    if (z.dock_face === 'none') return null;
    if (
      z.dock_face === 'north' ||
      z.dock_face === 'south' ||
      z.dock_face === 'east' ||
      z.dock_face === 'west'
    ) {
      return z.dock_face;
    }

    if (!worldBox) return null;
    const w = worldBox.maxX - worldBox.minX;
    const h = worldBox.maxY - worldBox.minY;
    if (w <= 0 || h <= 0) return null;

    const cx = parseFloat(String(z.position_x ?? 0)) + parseFloat(String(z.width ?? DEFAULT_COMPONENT_FOOTPRINT.width)) / 2;
    const cy = parseFloat(String(z.position_y ?? 0)) + parseFloat(String(z.depth ?? DEFAULT_COMPONENT_FOOTPRINT.depth)) / 2;
    const sides: Array<{ side: DockBay; d: number }> = [
      { side: 'north', d: (cy - worldBox.minY) / h },
      { side: 'south', d: (worldBox.maxY - cy) / h },
      { side: 'west',  d: (cx - worldBox.minX) / w },
      { side: 'east',  d: (worldBox.maxX - cx) / w },
    ];

    const candidates = sides.sort((a, b) => a.d - b.d);
    return candidates[1].d - candidates[0].d < DOCK_BAY_AMBIGUITY
      ? null
      : candidates[0].side;
  };

  // OV-HOVER-01: rendered bins and explicitly opted-in shelves may own hover focus.
  // This prevents stale hover state from dimming the map after filters/layout change.
  const activeHoveredCode =
    enableHoverFocus &&
    hovered != null &&
    isInspectableLocation(hovered) &&
    positionedZones.some(
      z => (z.type === 'bin' || (z.type === 'shelf' && inspectableLocationCodes?.has(z.location_code))) && z.location_code === hovered
    )
      ? hovered
      : null;

  // OV-HOVER-02: a physical bin outranks a rail block; only one plate at a time.
  const hoverPulse: LocationPulse | null =
    activeHoveredCode != null
      ? locationPulseByCode?.[activeHoveredCode] ?? null
      : hoveredStationId != null
        ? stationPulseById?.[hoveredStationId] ?? null
        : null;
  const pinnedPulse: LocationPulse | null =
    activeSelectedLocation != null
      ? locationPulseByCode?.[activeSelectedLocation] ?? null
      : activeSelectedStation != null
        ? stationPulseById?.[activeSelectedStation] ?? null
        : null;
  const activePulse = pinnedPulse ?? hoverPulse;
  const activePulseAnchor = pinnedPulse ? pinnedAnchor : hoverAnchor;
  const isPinnedPulse = pinnedPulse != null;

  // FP-NULL1: unfiltered count — independent of filteredCodes/showFloor/
  // showBins so toggling display filters never changes what merchants are
  // told about their actual data completeness.
  //
  // GH-1177 / GH-1176: the warehouse root is the floor boundary, not a
  // placeable child location. A configured root may legitimately keep an
  // implicit null origin, so it must never manufacture an "unplaced location"
  // warning. Ordinary child zones still count when either coordinate is absent.
  const unplacedCount = zones.filter(
    z => z.type !== 'warehouse' && (z.position_x == null || z.position_y == null)
  ).length;

  // FP-LEGEND1: mirrors IsometricBox's fillOverride/focusFill thresholds
  // exactly — same zoneRGBVar keys, same alpha values — so the legend
  // can never show a color that doesn't match what's actually painted.
    const legendItems = (() => {
    if (overlay === 'stockout') {
      return [{ label: 'At risk · ≤3 units', rgba: `rgba(${zoneRGBVar('quarantine')},0.72)` }];
    }
    if (overlay === 'empty') {
      return [{ label: 'Empty', rgba: 'rgba(100,116,139,0.55)' }];
    }
    if (overlay === 'occupancy') {
      return [
        { label: 'Empty',        rgba: 'rgba(100,116,139,0.25)' },
        { label: 'Below 50%',    rgba: `rgba(${zoneRGBVar('receive')},0.55)` },
        { label: '50–85%',       rgba: `rgba(${zoneRGBVar('pack')},0.65)` },
        { label: 'Hot · 85%',   rgba: `rgba(${zoneRGBVar('quarantine')},0.75)` },
      ];
    }
    return null; // 'none' or omitted — no legend
  })();

  // OV-136: the map marker explains one location; the key explains the
  // floor-wide meaning. Legacy callers without phase counts fall back to status.
  const operatorSummary = useMemo(
    () =>
      Object.values(liveActivity ?? {}).reduce(
        (summary, activity) => ({
          total: summary.total + activity.operatorCount,
          picking:
            summary.picking +
            (activity.pickingCount ??
              (activity.status === 'picking' ? activity.operatorCount : 0)),
          packing:
            summary.packing +
            (activity.packingCount ??
              (activity.status === 'packing' ? activity.operatorCount : 0)),
          // OV-132: legacy callers omit staleCount — absent means not stale.
          stale: summary.stale + (activity.staleCount ?? 0),
        }),
        { total: 0, picking: 0, packing: 0, stale: 0 }
      ),
    [liveActivity]
  );

  const worldBounds = useMemo(() => {
    if (positionedZones.length === 0) return null;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const z of positionedZones) {
      const wx = parseFloat(String(z.position_x ?? 0));
      const wy = parseFloat(String(z.position_y ?? 0));
      const ww = parseFloat(String(z.width ?? DEFAULT_COMPONENT_FOOTPRINT.width));
      const wd = parseFloat(String(z.depth ?? DEFAULT_COMPONENT_FOOTPRINT.depth));
      if (wx < minX) minX = wx;
      if (wx + ww > maxX) maxX = wx + ww;
      if (wy < minY) minY = wy;
      if (wy + wd > maxY) maxY = wy + wd;
    }
    return { minX, maxX, minY, maxY };
  }, [positionedZones]);

  /**
   * OV-13 — apron geometry, resolved once and shared by the renderer and by
   * both fit bboxes so a station can never be painted outside the fitted view.
   *
   * Placement works in ISOMETRIC SCREEN space, not world X. Because
   *   sx = (wx - wy) * TILE_W/2      sy = (wx + wy) * TILE_H/2 - wz * LEVEL_H
   * changing world X alone moves a box diagonally — right AND down-screen —
   * which is why the old `worldBounds.minX - 4.0` anchor pushed the order pool
   * up-left INTO the PICK-0B rack column instead of beside the slab. We work in
   * the rotated basis instead:
   *   v = wx - wy  → drives screen X only
   *   u = wx + wy  → drives screen Y only
   * pin the apron a fixed gutter clear of the slab's rightmost screen edge
   * (max v), vertically centred on it (mid u), then invert back to world
   * coords. Since the gutter is applied in v, the apron column is horizontally
   * disjoint from every zone at ANY bar height, zone count, or zoom level.
   */
  const stationPlacements = useMemo(() => {
    if (!stations || !worldBounds) return [];
    const { minX, maxX, minY, maxY } = worldBounds;
    const vMax = maxX - minY;                       // slab's rightmost screen edge
    const vMin = minX - maxY;                       // slab's leftmost screen edge
    const uMid = (minX + minY + maxX + maxY) / 2;   // slab's vertical screen centre

    const GUTTER = 2.0;          // world-diagonal metres of clear space from the slab
    const RANK_GAP = 0.6;        // OV-40: clear space between blocks on one rail
    const DEF_TW = 1.5, DEF_TD = 0.75;
    const MAX_BAR_H = 2.5;

    return stations
      // OV-40: a block with nothing in it is not information. Zero-count
      // stages are omitted entirely rather than rendered as an empty volume,
      // so the rail only ever shows stages that have work in them.
      .filter(s => s.count > 0)
      .map(station => {
        const tw = station.footprint?.tw ?? DEF_TW;
        const td = station.footprint?.td ?? DEF_TD;

        // OV-40: rank offsets each block outward along v (screen X only, per
        // the rotated-basis note above). rank 1 sits at the base gutter; each
        // further rank steps one footprint + gap further from the slab, so
        // blocks on one rail never overlap regardless of their footprints.
        // Mirrored view negates screen X, so both the base anchor and the
        // rank step invert with `flipped`.
        const rank = Math.max(1, station.rank ?? 1);
        const step = (rank - 1) * (tw + RANK_GAP);
        const outward = station.side === 'inbound' ? 1 : -1;
        const dir = flipped ? -outward : outward;
        const base = dir > 0 ? vMax + GUTTER + td : vMin - GUTTER - tw;
        const v0 = base + dir * step;
        const u0 = uMid - (tw + td) / 2;

        // OV-40: one stage, one quantity, one height. The urgent sub-bar and
        // its stackTotal/clampedUrgent arithmetic (OV-13/15/18/39) are gone —
        // they existed only to pack two stages into one volume.
        const totalBarH = Math.min(MAX_BAR_H, 0.4 + station.count * 0.06);

        return {
          station,
          wx: (u0 + v0) / 2,
          wy: (u0 - v0) / 2,
          tw, td, totalBarH,
        };
      });
  }, [stations, worldBounds, flipped]);

  // Apron height and visibility track the counts, so the fit must react to
  // count changes exactly as it reacts to layout changes.
  const stationSig = stationPlacements
  .map(p =>
`${p.station.id}:${p.station.label}:${p.station.side}:${p.station.rank}:${p.station.count}:${p.wx},${p.wy},${p.tw},${p.td},${p.totalBarH}`
  )
  .join('|');

  // Signature of what's drawn — refit only when the layout actually changes,
  // never on every render (so manual pan/zoom survives between changes).
  // World-space bounding box — used to anchor synthetic apron stations.
  const zoneSig = positionedZones
    .map(z => `${z.location_code}:${z.position_x},${z.position_y},${z.width},${z.depth},${z.rack_levels ?? ''}`)
    .join('|');

  const rootViewportSignature = zones.filter(z => z.type === 'warehouse')
    .map(z => `${z.location_code}:${z.position_x},${z.position_y},${z.width},${z.depth}`).join('|');
  const physicalViewportBounds = useMemo(() => {
    const roots = zones.filter(z => z.type === 'warehouse');
    const root = roots.length === 1 ? roots[0] : undefined;
    if (root && root.position_x != null && root.position_y != null && root.width != null && root.depth != null
      && [root.position_x, root.position_y, root.width, root.depth].every(v => Number.isFinite(Number(v)))
      && Number(root.width) > 0 && Number(root.depth) > 0) {
      // The authoritative root owns the footprint. Preserve vertical bounds
      // for physical objects inside it without letting legacy outliers set scale.
      const contained = positionedZones.filter(z => z.type !== 'warehouse' && z.position_x != null && z.position_y != null
        && Number(z.position_x) >= Number(root.position_x) && Number(z.position_y) >= Number(root.position_y)
        && Number(z.position_x) + Number(z.width ?? DEFAULT_COMPONENT_FOOTPRINT.width) <= Number(root.position_x) + Number(root.width)
        && Number(z.position_y) + Number(z.depth ?? DEFAULT_COMPONENT_FOOTPRINT.depth) <= Number(root.position_y) + Number(root.depth));
      return projectedGeometryBounds([root, ...contained], flipped);
    }
    return projectedGeometryBounds(positionedZones, flipped)
      ?? boundsOfPoints([[0, 0], [20, 0], [20, 15], [0, 15]].map(([x, y]) => project(x, y, 0, 1, flipped)));
    // Signatures deliberately exclude occupancy and other operational overlays.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rootViewportSignature, zoneSig, flipped]);
  const stationViewportBounds = useMemo(() => {
    const points: { sx: number; sy: number }[] = [];
    for (const p of stationPlacements) {
      for (const z of [0, p.totalBarH + 0.6]) {
        for (const [x, y] of [[p.wx, p.wy], [p.wx + p.tw, p.wy], [p.wx + p.tw, p.wy + p.td], [p.wx, p.wy + p.td]]) {
          points.push(project(x, y, z, 1, flipped));
        }
      }
      const start = project(p.wx, p.wy + p.td, 0, 1, flipped);
      const end = project(p.wx + p.tw, p.wy + p.td, 0, 1, flipped);
      points.push(...getEdgeLabelGeometry(p.station.label, start, end, 1).plateCorners);
    }
    return boundsOfPoints(points);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stationSig, flipped]);
  const navigationBounds = useMemo(() => unionViewportBounds(physicalViewportBounds,
    projectedGeometryBounds(positionedZones, flipped), stationViewportBounds),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [physicalViewportBounds, zoneSig, flipped, stationViewportBounds]);
  bboxRef.current = navigationBounds;
  const approvedFitBounds = useMemo(() => fitPhysicalFloorFirst ? physicalViewportBounds
    : unionViewportBounds(physicalViewportBounds, stationViewportBounds),
    [fitPhysicalFloorFirst, physicalViewportBounds, stationViewportBounds]);
  const destinationCode = minDestinationWidth ? destinationHighlight?.locationCode : undefined;
  const destinationBounds = useMemo(() => {
    if (!destinationCode) return null;
    const shown = [destinationCode, rackLevelHostOf(destinationCode, levelIndex)];
    return projectedGeometryBounds(positionedZones.filter(z => shown.includes(z.location_code)), flipped);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [destinationCode, levelIndex, zoneSig, flipped]);
  function fittedViewport(canvas: { w: number; h: number }) {
    const floor = fitViewport(approvedFitBounds, canvas, 2.5, fitPadding, fitPhysicalFloorFirst ? apronReserveRatio : 0);
    if (!floor || !destinationBounds || !minDestinationWidth) return floor;
    const width = destinationBounds.maxX - destinationBounds.minX;
    if (width * floor.zoom >= minDestinationWidth) return floor;
    const near = fitViewport(destinationBounds, canvas, Math.min(2.5, minDestinationWidth / width), 1);
    return near && { zoom: near.zoom, offset: clampViewportOffset(near.offset, near.zoom, navigationBounds, canvas, 80) };
  }

  // Painter's algorithm: sort by (position_x + position_y) ascending — back zones first
  // Painter's algorithm: ascending = back-to-front for standard view.
  // Flipped view mirrors the projection axis so sort must reverse to maintain correct occlusion.
  const sorted = [...positionedZones].sort((a, b) => {
    const da = parseFloat(String(a.position_x ?? 0)) + parseFloat(String(a.position_y ?? 0));
    const db = parseFloat(String(b.position_x ?? 0)) + parseFloat(String(b.position_y ?? 0));
    const typeOrder = { warehouse: 0, lane: 1, shelf: 2, bin: 3 };
    if (Math.abs(da - db) < 0.01) return (typeOrder[a.type] ?? 3) - (typeOrder[b.type] ?? 3);
    return flipped ? db - da : da - db;
  });

  function handleSelect(code: string, anchor?: { x: number; y: number; leftX: number }) {
    onZoneClick?.(code);
    if (!isInspectableLocation(code)) return;
    const next = activeSelectedLocation === code ? null : code;
    setSelected(next);
    setSelectedStation(null);
    setPinnedAnchor(next ? anchor ?? null : null);
    onStationSelect?.(null);
    onSelect?.(next);
  }

  function handleStationSelect(stationId: string, anchor?: { x: number; y: number; leftX: number }) {
    const next = activeSelectedStation === stationId ? null : stationId;
    setSelectedStation(next);
    setSelected(null);
    setPinnedAnchor(next ? anchor ?? null : null);
    onSelect?.(null);
    onStationSelect?.(next);
  }

  function clearPinnedPulse() {
    setSelected(null);
    setSelectedStation(null);
    setPinnedAnchor(null);
    onSelect?.(null);
    onStationSelect?.(null);
    onPinnedClose?.();
  }

  function applyViewport(viewport: { zoom: number; offset: { x: number; y: number } }) {
    zoomRef.current = viewport.zoom; offsetRef.current = viewport.offset;
    setZoom(viewport.zoom); setOffset(viewport.offset);
  }
  function clampOffset(x: number, y: number, z: number) {
    return clampViewportOffset({ x, y }, z, bboxRef.current, sizeRef.current, 80);
  }
  function resetViewport() {
    automaticViewportRef.current = true; manuallyNavigatedRef.current = false;
    const viewport = fittedViewport(sizeRef.current);
    if (viewport) applyViewport(viewport);
  }
  function zoomFromCenter(delta: number) {
    automaticViewportRef.current = false; manuallyNavigatedRef.current = true;
    applyViewport(zoomViewportAtCenter({ zoom: zoomRef.current, offset: offsetRef.current }, delta,
      sizeRef.current, physicalViewportBounds, 0.3, 2.5, 80));
  }

  function onCanvasMouseDown(e: React.MouseEvent) {
    if (disablePanRef.current) return;
    panRef.current = { startX: e.clientX, startY: e.clientY, startOX: offset.x, startOY: offset.y };
  }

  useEffect(() => {
    function onMouseMove(e: MouseEvent) {
      if (disablePanRef.current || !panRef.current) return;
      const rawX = panRef.current.startOX + (e.clientX - panRef.current.startX);
      const rawY = panRef.current.startOY + (e.clientY - panRef.current.startY);
      if (rawX === offsetRef.current.x && rawY === offsetRef.current.y) return;
      const next = clampOffset(rawX, rawY, zoomRef.current);
      if (next.x !== offsetRef.current.x || next.y !== offsetRef.current.y) {
        automaticViewportRef.current = false; manuallyNavigatedRef.current = true;
        offsetRef.current = next;
        setOffset(next);
      }
    }
    function onMouseUp() { panRef.current = null; }
    function onWheel(e: WheelEvent) {
      if (disablePanRef.current) return;
      e.preventDefault();
      automaticViewportRef.current = false; manuallyNavigatedRef.current = true;
      setOffset(prev => {
        const rawX = prev.x - (e.shiftKey ? e.deltaY : e.deltaX) * 0.8;
        const rawY = prev.y - (e.shiftKey ? 0 : e.deltaY) * 0.8;
        return clampOffset(rawX, rawY, zoomRef.current);
      });
    }
    if (disablePan) panRef.current = null;
    const svgEl = svgRef.current;
    if (svgEl && !disablePan) svgEl.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      if (svgEl) svgEl.removeEventListener('wheel', onWheel);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [disablePan]);

  const measureVisibleCanvas = useCallback(() => {
    const el = svgRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const bottom = Math.max(0, Math.min(rect.bottom, window.innerHeight) - rect.top);
    setVisibleCanvasBottom(prev => prev === bottom ? prev : bottom);
  }, []);

  // Layout shifts can move the canvas without resize/scroll notifications.
  // Refresh the pinned card's visible bound before it is painted.
  useLayoutEffect(() => {
    if (isPinnedPulse) measureVisibleCanvas();
  }, [isPinnedPulse, pinnedAnchor, measureVisibleCanvas]);

  // Track the real rendered size of the canvas so the fit adapts to whatever
  // column / aspect ratio it lands in (Order Flow, detail embeds, etc.).
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const ro = new ResizeObserver(entries => {
      const r = entries[0]?.contentRect;
      if (!r) return;
      const w = Math.round(r.width);
      const h = Math.round(r.height);
      setSize(prev => (prev.w === w && prev.h === h ? prev : { w, h }));
      measureVisibleCanvas();
    });
    ro.observe(el);
    measureVisibleCanvas();
    window.addEventListener('resize', measureVisibleCanvas);
    window.addEventListener('scroll', measureVisibleCanvas, true);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measureVisibleCanvas);
      window.removeEventListener('scroll', measureVisibleCanvas, true);
    };
  }, [measureVisibleCanvas]);

  useLayoutEffect(() => { automaticViewportRef.current = autoFit; }, [autoFit]);
  useLayoutEffect(() => {
    if (size.w <= 0 || size.h <= 0) return;
    if (automaticViewportRef.current || (disablePan && autoFit)) {
      const viewport = fittedViewport(size);
      if (viewport) applyViewport(viewport);
    } else if (manuallyNavigatedRef.current) {
      applyViewport(preserveViewport({ zoom: zoomRef.current, offset: offsetRef.current },
        previousViewportSize.current, size, navigationBounds, 80));
    }
    previousViewportSize.current = size;
    // Camera refs are the current state; operational rerenders must not refit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size.w, size.h, approvedFitBounds, destinationBounds, minDestinationWidth, navigationBounds, fitPadding, apronReserveRatio, fitPhysicalFloorFirst, autoFit, disablePan]);

  return (
    <Box sx={{ display: 'flex', width: '100%', height: '100%', position: 'relative', overflow: 'hidden', bgcolor: 'var(--bg-2)' }}>
      <svg ref={svgRef} width="100%" height="100%"
        style={{ cursor: disablePan ? 'default' : 'grab', userSelect: 'none', display: 'block' }}
        onMouseDown={onCanvasMouseDown}>
        <g transform={`translate(${offset.x},${offset.y})`}>
          {sorted.map((zone) => {
            const wx = parseFloat(String(zone.position_x ?? 0));
            const wy = parseFloat(String(zone.position_y ?? 0));
            const ww = parseFloat(String(zone.width  ?? DEFAULT_COMPONENT_FOOTPRINT.width));
            const wd = parseFloat(String(zone.depth  ?? DEFAULT_COMPONENT_FOOTPRINT.depth));
            const isFrame = zone.type === 'warehouse' || zone.type === 'lane' || zone.type === 'shelf';
            const rackLevels = zone.rack_levels ?? null;
            const wh = isFrame ? 0 : (rackLevels ?? 1) * LEVEL_HEIGHT;
            const levelCodes = isFrame ? [] : levelIndex.get(zone.location_code) ?? [];
            const matchedLevel = levelCodes.find((l) => searchMatchCodes?.has(l.code));
            const colorKey = isFrame ? zone.type : (zone.zone_type ?? 'storage');
            // Occupancy fraction: bins only. Capacity = rack_levels × 10 units (fallback 10).
            // FP-214: inactive zones are excluded from occupancy heat. A
            // decommissioned bin colouring as 85%-full red is contradictory —
            // it is out of service, so it reports no stock signal.
            const occ = !isFrame && zone.active && occupancy ? occupancy[zone.location_code] : undefined;
            const capacity = (zone.rack_levels ?? 1) * 10;
            // OVERVIEW-LIVE-MAP-01 Slice D.1: occupancyPresentation="neutral"
            // suppresses the fill entirely at the source — IsometricBox never
            // receives a fraction, so its existing fillOverride logic is
            // untouched and every other caller's heatmap keeps rendering
            // exactly as before.
            // A location with no occupancy entry is only painted as empty
            // when the caller confirms it knows that location's occupancy.
            const occupancyKnown =
              knownOccupancyLocationCodes == null ||
              occ != null ||
              knownOccupancyLocationCodes.has(zone.location_code);
            const occupancyFraction = !isFrame && zone.active && occupancy && occupancyPresentation !== 'neutral' && occupancyKnown
              ? Math.min(1, (occ?.on_hand_quantity ?? 0) / capacity)
              : undefined;
                        const activity = liveActivity?.[zone.location_code];
            const operatorCount = activity?.operatorCount ?? 0;
            const pickingOperatorCount =
              activity?.pickingCount ??
              (activity?.status === 'picking' ? operatorCount : 0);
            const packingOperatorCount =
              activity?.packingCount ??
              (activity?.status === 'packing' ? operatorCount : 0);
            // OV-132: stale operators render amber, never hidden. Legacy
            // callers omit staleCount — absent means not stale.
            const staleOperatorCount = activity?.staleCount ?? 0;
            const allStale =
              operatorCount > 0 && staleOperatorCount === operatorCount;
            const operatorStatusText = [
              pickingOperatorCount > 0
                ? `${pickingOperatorCount} picking`
                : null,
              packingOperatorCount > 0
                ? `${packingOperatorCount} packing`
                : null,
            ]
              .filter(Boolean)
              .join(', ');
            const operatorAriaLabel =
              `${operatorCount} active ${operatorCount === 1 ? 'operator' : 'operators'} ` +
              `at ${zone.location_code}` +
              (operatorStatusText ? `: ${operatorStatusText}` : '') +
              (staleOperatorCount > 0
                ? `. ${staleOperatorCount} with no recent scan`
                : '');
            const dotPt = activity?.hasActivePick
              ? project(wx + ww / 2, wy + wd / 2, wh + 0.35, zoom, flipped)
              : null;
            const packPt = !isFrame && zone.zone_type === 'pack' && (packQueueCount ?? 0) > 0
              ? project(wx + ww + 0.3, wy + wd / 2, wh + 0.35, zoom, flipped)
              : null;

            // OVERVIEW-LIVE-MAP-01 Slice D: when the caller supplies one
            // already-resolved presentation for this location, it owns the
            // single badge below and the older per-fact stow/problem/dock
            // markers are suppressed for THIS location only — never two
            // competing count badges on the same bin. Callers that never
            // pass operationalPresentationByLocation are unaffected.
            const locationPresentation = operationalPresentationByLocation?.[zone.location_code];

            // OV-129: stow badge sits on the bin's top face — inside the box,
            // per the agreed split: identity stays inline, live state goes on
            // the face. Suppressed while an operator is present so the pick
            // dot and the badge never contend for the same anchor.
            const stowUnits = !isFrame && zone.active ? stowPending?.[zone.location_code] : undefined;
            // OV-129: offset toward the near-right corner of the top face —
            // IsometricBox draws the location code at the face centre, so a
            // badge anchored there buries the bin's identity. Bins are
            // 3-level towers here, hence a real collision rather than a
            // theoretical one.
            const stowPt = (stowUnits ?? 0) > 0 && !activity?.hasActivePick && !locationPresentation
              ? project(wx + ww * 0.85, wy + wd * 0.85, wh + 0.05, zoom, flipped)
              : null;

            // OV-41: problems occupy the opposite face corner from stow/dock markers.
            // The badge counts tasks, not units: one problem-center task = one decision.
            const problemCount =
              !isFrame && zone.active && zone.type === 'bin'
                ? problemByLocation?.[zone.location_code]
                : undefined;
            const problemPt = (problemCount ?? 0) > 0 && !locationPresentation
              ? project(wx + ww * 0.18, wy + wd * 0.18, wh + 0.2, zoom, flipped)
              : null;

            // OV-131: dock zones are flat (wh = 0 for frames, low for bins), so
            // the badge sits just above the face rather than on a tower top.
            const dockUnits = zone.active ? receiveAtDock?.[zone.location_code] : undefined;
            // Offset to the near corner like the stow badge — the dock face
            // carries its own location label at centre, so 0.5 buries it.
            // Lower lift than stow (0.15 vs 0.35) because dock zones are flat:
            // there is no tower to clear.
            const dockPt = (dockUnits ?? 0) > 0 && !activity?.hasActivePick && !locationPresentation
              ? project(wx + ww * 0.82, wy + wd * 0.82, wh + 0.15, zoom, flipped)
              : null;

            // OVERVIEW-LIVE-MAP-01 Slice D: the one unified badge, anchored at
            // the same corner problemPt used — free real estate once the
            // per-fact markers above are suppressed for this location.
            const operationalBadgePt = locationPresentation?.primaryBadge
              ? project(wx + ww * 0.18, wy + wd * 0.18, wh + 0.2, zoom, flipped)
              : null;

            // Warehouse identity is rendered as screen-aligned UI chrome outside the SVG
            // geometry. Physical floor labels remain world-aligned; warehouse selection
            // must stay readable and future-ready for multi-warehouse switching.

            // Keyboard inspection shares the hover-focus eligibility: only an
            // inspectable physical location of an inspection-enabled canvas is a
            // keyboard target. Enter / Space run the same handleSelect toggle as
            // a pointer click; Escape clears through clearPinnedPulse.
            const isInspectionTarget =
              enableHoverFocus && (!isFrame || (zone.type === 'shelf' && inspectableLocationCodes?.has(zone.location_code))) && isInspectableLocation(zone.location_code);
            const selectionAnchor = () => ({
              x: project(wx + ww, wy, wh, zoom, flipped).sx,
              y: project(wx + ww, wy, wh, zoom, flipped).sy,
              leftX: project(wx, wy + wd, 0, zoom, flipped).sx,
            });
            const showHoverFocus = () => {
              setHovered(zone.location_code);
              const a = project(wx + ww, wy, wh, zoom, flipped);
              const aL = project(wx, wy + wd, 0, zoom, flipped);
              setHoverAnchor({ x: a.sx, y: a.sy, leftX: aL.sx });
            };
            const clearHoverFocus = () => {
              setHovered(current =>
                current === zone.location_code ? null : current
              );
              setHoverAnchor(null);
            };

            return (
              <g
                key={zone.location_code}
                role={isInspectionTarget ? 'button' : undefined}
                tabIndex={isInspectionTarget ? 0 : undefined}
                // Focus remains visible through the geometry treatment and pulse.
                style={isInspectionTarget ? { outline: 'none' } : undefined}
                aria-label={isInspectionTarget ? `Inspect location ${zone.location_code}` : undefined}
                aria-pressed={isInspectionTarget ? activeSelectedLocation === zone.location_code : undefined}
                onKeyDown={
                  isInspectionTarget
                    ? (event) => {
                        if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
                          event.preventDefault();
                          handleSelect(zone.location_code, selectionAnchor());
                        } else if (event.key === 'Escape' && activeSelectedLocation != null) {
                          event.preventDefault();
                          clearPinnedPulse();
                        }
                      }
                    : undefined
                }
                onFocus={isInspectionTarget ? showHoverFocus : undefined}
                onBlur={isInspectionTarget ? clearHoverFocus : undefined}
                onMouseEnter={isInspectionTarget ? showHoverFocus : undefined}
                onMouseLeave={isInspectionTarget ? clearHoverFocus : undefined}
              >
                <IsometricBox
                  key={zone.location_code}
                  wx={wx} wy={wy} ww={ww} wd={wd} wh={wh}
                  colorKey={colorKey}
                  dockBay={dockBayFor(zone)}
                  isSelected={activeSelectedLocation === zone.location_code}
                  isHovered={
                    !isFrame &&
                    activeHoveredCode === zone.location_code
                  }
                  isHoverDimmed={
                    !isFrame &&
                    (activeHoveredCode != null || hoveredStationId != null) &&
                    activeHoveredCode !== zone.location_code &&
                    activeSelectedLocation !== zone.location_code &&
                    (problemCount ?? 0) === 0
                  }
                  isDimmed={
                    !isFrame && (
                      (highlightZoneTypes != null &&
                        highlightZoneTypes.size > 0 &&
                        !highlightZoneTypes.has(zone.zone_type ?? '')) ||
                      (focusedBins != null &&
                        zone.type === 'bin' &&
                        !focusedBins.includes(zone.location_code)) ||
                      (searchMatchCodes != null &&
                        zone.type === 'bin' &&
                        !searchMatchCodes.has(zone.location_code) &&
                        matchedLevel == null)
                    )
                  }
                  searchMatchCode={
                    !isFrame && searchMatchCodes?.has(zone.location_code) ? zone.location_code : matchedLevel?.code
                  }
                  searchHighlight={!isFrame && (searchMatchCodes?.has(zone.location_code) ?? false)}
                  reduceMotion={reduceMotion}
                  addressableLevels={levelCodes.length ? levelCodes.map((l) => ({
                    code: l.code, level: l.level,
                    selected: activeSelectedLocation === l.code,
                    matched: searchMatchCodes?.has(l.code) ?? false,
                    destination: destinationHighlight?.locationCode === l.code ? destinationHighlight.tone : undefined,
                  })) : undefined}
                  levelsFocusable={enableHoverFocus}
                  onSelectLevel={(code) => handleSelect(code, selectionAnchor())}
                  dimmedOpacity={focusDimOpacity}
                  focusTone={
                    !isFrame &&
                    zone.type === 'bin' &&
                    focusedBins?.includes(zone.location_code)
                      ? focusTone
                      : undefined
                  }
                  isCritical={(problemCount ?? 0) > 0}
                  operationalState={operationalStateByLocation?.[zone.location_code]}
                  destinationTone={
                    destinationHighlight && destinationHighlight.locationCode === zone.location_code
                      ? destinationHighlight.tone
                      : undefined
                  }
                  isFrame={isFrame}
                  isInactive={!zone.active}
                  label={zone.type === 'warehouse' ? '' : zone.location_code}
                  rackLevels={rackLevels}
                  zoom={zoom}
                  flipped={flipped}
                  onClick={() =>
                    handleSelect(zone.location_code, {
                      x: project(wx + ww, wy, wh, zoom, flipped).sx,
                      y: project(wx + ww, wy, wh, zoom, flipped).sy,
                      leftX: project(wx, wy + wd, 0, zoom, flipped).sx,
                    })
                  }
                  occupancyFraction={occupancyFraction}
                />
                                {/* OV-136: semantic operator pill replaces the ambiguous count dot. */}
                {dotPt && (
                  <g role="img" aria-label={operatorAriaLabel}>
                    <title>{operatorAriaLabel}</title>
                    <rect
                      x={dotPt.sx - 19 * zoom}
                      y={dotPt.sy - 6.5 * zoom}
                      width={38 * zoom}
                      height={13 * zoom}
                      rx={6.5 * zoom}
                      fill="var(--bg)"
                      stroke="var(--rule)"
                      strokeWidth={0.8 * zoom}
                      opacity={0.96}
                    />

                    <circle
                      cx={dotPt.sx - 13.5 * zoom}
                      cy={dotPt.sy - 2.2 * zoom}
                      r={1.6 * zoom}
                      fill="var(--ink-2)"
                    />
                    <rect
                      x={dotPt.sx - 16 * zoom}
                      y={dotPt.sy + 0.2 * zoom}
                      width={5 * zoom}
                      height={3.8 * zoom}
                      rx={1.9 * zoom}
                      fill="var(--ink-2)"
                    />

                    <text
                      x={dotPt.sx - 1.5 * zoom}
                      y={dotPt.sy + 0.5 * zoom}
                      textAnchor="middle"
                      dominantBaseline="middle"
                      fontSize={Math.round(6 * zoom)}
                      fontWeight="600"
                      fill={allStale ? 'var(--warning-ink)' : 'var(--ink-2)'}
                      fontFamily="monospace"
                    >
                      {`${operatorCount} ${operatorCount === 1 ? 'op' : 'ops'}`}
                    </text>

                    {pickingOperatorCount > 0 && (
                      <circle
                        cx={dotPt.sx + 14.5 * zoom}
                        cy={
                          packingOperatorCount > 0
                            ? dotPt.sy - 2.2 * zoom
                            : dotPt.sy
                        }
                        r={1.6 * zoom}
                        fill="#1FA8FF"
                      />
                    )}
                    {packingOperatorCount > 0 && (
                      <circle
                        cx={dotPt.sx + 14.5 * zoom}
                        cy={
                          pickingOperatorCount > 0
                            ? dotPt.sy + 2.2 * zoom
                            : dotPt.sy
                        }
                        r={1.6 * zoom}
                        fill="#FF6B2B"
                      />
                    )}
                  </g>
                )}

                {/* OV-129: pending stow units on the bin's top face.
                    OV-129b: a bare number can't say what it counts — stock,
                    picks and stow would all read as an unlabelled integer once
                    the pick and pack markers land. The arrow-into-tray glyph
                    makes the badge self-describing, and reserves the same slot
                    for the other marker types so they read as one family. */}
                {stowPt && (
                  <g style={{ pointerEvents: 'none' }}>
                    <rect
                      x={stowPt.sx - 10 * zoom} y={stowPt.sy - 5 * zoom}
                      width={20 * zoom} height={10 * zoom} rx={2 * zoom}
                      fill="var(--ink)" opacity={0.78}
                    />
                    {/* Stow glyph: arrow descending into an open tray.
                        Silhouette weight only — detail is illegible at ~6px. */}
                    <g stroke="var(--bg)" strokeWidth={0.9 * zoom} fill="none" strokeLinecap="round">
                      <line
                        x1={stowPt.sx - 6 * zoom} y1={stowPt.sy - 3 * zoom}
                        x2={stowPt.sx - 6 * zoom} y2={stowPt.sy + 0.5 * zoom}
                      />
                      <polyline
                        points={`${stowPt.sx - 7.6 * zoom},${stowPt.sy - 1 * zoom} ${stowPt.sx - 6 * zoom},${stowPt.sy + 0.7 * zoom} ${stowPt.sx - 4.4 * zoom},${stowPt.sy - 1 * zoom}`}
                      />
                      <polyline
                        points={`${stowPt.sx - 8.2 * zoom},${stowPt.sy + 1.6 * zoom} ${stowPt.sx - 8.2 * zoom},${stowPt.sy + 3.2 * zoom} ${stowPt.sx - 3.8 * zoom},${stowPt.sy + 3.2 * zoom} ${stowPt.sx - 3.8 * zoom},${stowPt.sy + 1.6 * zoom}`}
                      />
                    </g>
                    <text
                      x={stowPt.sx + 3 * zoom} y={stowPt.sy}
                      textAnchor="middle" dominantBaseline="middle"
                      fontSize={Math.round(6 * zoom)} fontWeight="600"
                      fill="var(--bg)" fontFamily="monospace"
                    >
                      {stowUnits}
                    </text>
                  </g>
                )}

                {problemPt && problemCount && (
                <g
                  role="img"
                  aria-label={`${problemCount} open ${problemCount === 1 ? 'problem' : 'problems'} at ${zone.location_code}`}
                  style={{ pointerEvents: 'none' }}
                >
                  <title>
                    {`${problemCount} open ${problemCount === 1 ? 'problem' : 'problems'} at ${zone.location_code}`}
                  </title>
                  <rect
                    x={problemPt.sx - 11 * zoom}
                    y={problemPt.sy - 5 * zoom}
                    width={22 * zoom}
                    height={10 * zoom}
                    rx={2 * zoom}
                    fill="var(--critical-ink)"
                    opacity={0.92}
                  />
                  <text
                    x={problemPt.sx}
                    y={problemPt.sy}
                    textAnchor="middle"
                    dominantBaseline="middle"
                    fontSize={Math.round(6 * zoom)}
                    fontWeight="700"
                    fill="var(--bg)"
                    fontFamily="monospace"
                  >
                    {`! ${problemCount}`}
                  </text>
                </g>
              )}

                {/* OVERVIEW-LIVE-MAP-01 Slice D: the one already-resolved
                    badge for this location. Colour follows the same Slice C
                    treatment tokens so badge and ring never disagree. */}
                {operationalBadgePt && locationPresentation?.primaryBadge && (
                  <OperationalBadge
                    pt={operationalBadgePt}
                    zoom={zoom}
                    label={locationPresentation.primaryBadge.label}
                    symbol={locationPresentation.state === 'critical' ? '!' : locationPresentation.state === 'warning' || locationPresentation.state === 'stale' ? '△' : locationPresentation.state === 'active' ? '↻' : '○'}
                    ariaLabel={`${locationPresentation.primaryBadge.label} at ${zone.location_code}`}
                    fill={
                      resolveOperationalVisualTreatment(
                        locationPresentation.state === 'neutral' ? undefined : locationPresentation.state
                      )?.stroke ?? 'var(--ink)'
                    }
                    strong={locationPresentation.state === 'critical'}
                  />
                )}

                {/* OV-131: units physically at the dock. */}
                {dockPt && (
                  <g style={{ pointerEvents: 'none' }}>
                    <rect
                      x={dockPt.sx - 10 * zoom} y={dockPt.sy - 5 * zoom}
                      width={20 * zoom} height={10 * zoom} rx={2 * zoom}
                      fill="var(--ink)" opacity={0.78}
                    />
                    {/* Receive glyph: box with an arrow entering from above. */}
                    <g stroke="var(--bg)" strokeWidth={0.9 * zoom} fill="none" strokeLinecap="round">
                      <rect
                        x={dockPt.sx - 8.4 * zoom} y={dockPt.sy - 0.4 * zoom}
                        width={5 * zoom} height={3.8 * zoom} rx={0.5 * zoom}
                      />
                      <line
                        x1={dockPt.sx - 5.9 * zoom} y1={dockPt.sy - 4.2 * zoom}
                        x2={dockPt.sx - 5.9 * zoom} y2={dockPt.sy - 1.4 * zoom}
                      />
                      <polyline
                        points={`${dockPt.sx - 7.3 * zoom},${dockPt.sy - 2.6 * zoom} ${dockPt.sx - 5.9 * zoom},${dockPt.sy - 1.2 * zoom} ${dockPt.sx - 4.5 * zoom},${dockPt.sy - 2.6 * zoom}`}
                      />
                    </g>
                    <text
                      x={dockPt.sx + 3 * zoom} y={dockPt.sy}
                      textAnchor="middle" dominantBaseline="middle"
                      fontSize={Math.round(6 * zoom)} fontWeight="600"
                      fill="var(--bg)" fontFamily="monospace"
                    >
                      {dockUnits}
                    </text>
                  </g>
                )}

                {/* Parcel icon — qty queued to pack, PACK zone only, hidden at 0 */}
                {packPt && (
                  <g>
                    <g>
                      <rect
                        x={packPt.sx - 5 * zoom} y={packPt.sy - 5 * zoom}
                        width={10 * zoom} height={9 * zoom} rx={1 * zoom}
                        fill="var(--warning-ink)" stroke="var(--bg)" strokeWidth={0.75} opacity={0.92}
                      />
                      <line
                        x1={packPt.sx} y1={packPt.sy - 5 * zoom}
                        x2={packPt.sx} y2={packPt.sy + 4 * zoom}
                        stroke="var(--bg)" strokeWidth={0.75} opacity={0.6}
                      />
                      <animate attributeName="opacity" values="1;0.6;1" dur="2.6s" repeatCount="indefinite" />
                    </g>
                    <text
                      x={packPt.sx + 9 * zoom} y={packPt.sy + 1}
                      textAnchor="start" dominantBaseline="middle"
                      fontSize={Math.round(7 * zoom)} fontWeight="600"
                      fill="var(--ink)" fontFamily="monospace">
                      {packQueueCount}
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* ── SYNTHETIC APRON STATIONS ──
              OV-13: geometry, urgency clamp, and screen-space placement all
              resolved in `stationPlacements` above so the renderer and the fit
              bboxes can never disagree about where an apron actually is. */}
            {stationPlacements.map(({ station, wx, wy, tw, td, totalBarH }) => {
            // Normal (lower) bar
            const nb00 = project(wx,      wy,           0,       zoom, flipped);
            const nb10 = project(wx + tw, wy,           0,       zoom, flipped);
            const nb11 = project(wx + tw, wy + td,      0,       zoom, flipped);
            // OV-40: one stage, one volume. The normal/urgent two-bar stack is
            // gone — each block now carries a single quantity, so there is one
            // base quad at z=0 and one top quad at totalBarH.
            const b00 = project(wx,      wy,      0,         zoom, flipped);
            const b10 = project(wx + tw, wy,      0,         zoom, flipped);
            const b11 = project(wx + tw, wy + td, 0,         zoom, flipped);
            const b01 = project(wx,      wy + td, 0,         zoom, flipped);
            const t00 = project(wx,      wy,      totalBarH, zoom, flipped);
            const t10 = project(wx + tw, wy,      totalBarH, zoom, flipped);
            const t11 = project(wx + tw, wy + td, totalBarH, zoom, flipped);
            const t01 = project(wx,      wy + td, totalBarH, zoom, flipped);
            const ut11 = project(wx + tw, wy + td,      totalBarH,         zoom, flipped);
            const ut01 = project(wx,      wy + td,      totalBarH,         zoom, flipped);

            const countPt = project(
              wx + tw / 2,
              wy + td / 2,
              totalBarH + 0.45,
              zoom,
              flipped
            );
            // OVERVIEW-LIVE-MAP-01 Slice D.1: the primary operational label
            // (e.g. "8 blocked orders") sits well clear of the block's top
            // face — countPt's +0.45 lift reads fine for a bare 1-2 digit
            // count but a merchant-worded label at that height visually
            // overlaps the coloured geometry. Anchored to the same footprint
            // centre (not a fixed screen offset) so it still lands correctly
            // when flipped or re-zoomed.
            const primaryLabelPt = project(
              wx + tw / 2,
              wy + td / 2,
              totalBarH + 1.1,
              zoom,
              flipped
            );
            // OV-133: station identity belongs on the near footprint edge, not over
            // the variable-height bar. The projected endpoints also handle flipped mode.
            const labelPt = project(wx, wy + td, 0, zoom, flipped);
            const labelEdgePt = project(wx + tw, wy + td, 0, zoom, flipped);
            // OV-40: tone is reinforcement only (WCAG 1.4.1). The block's label
            // and count must stand alone for an operator who cannot tell these
            // hues apart — which is why each stage now has its own named block
            // rather than sharing one bar with a colour-coded sub-stack.
            // OVERVIEW-LIVE-MAP-01 Slice C: when the caller supplies an
            // explicit operational state for this station id, it takes full
            // precedence over the legacy `tone` field — e.g. 'staged' carries
            // a hardcoded tone: 'critical' for alarm styling even though its
            // resolved operational state is 'active'. Callers that never pass
            // operationalStateByStation keep the original tone-only behaviour.
            const stationOperationalState = operationalStateByStation?.[station.id];
            const stationTreatment = stationOperationalState
              ? resolveOperationalVisualTreatment(
                  stationOperationalState === 'neutral' ? undefined : stationOperationalState
                )
              : resolveOperationalVisualTreatment(station.tone === 'critical' ? 'critical' : undefined);
            const isCritical = stationOperationalState
              ? stationOperationalState === 'critical'
              : station.tone === 'critical';
            const barFill = stationTreatment ? stationTreatment.stroke : 'var(--accent)';
            // OVERVIEW-LIVE-MAP-01 Slice D: when supplied, the resolved badge
            // label (merchant wording, e.g. "4 awaiting pickup") replaces the
            // bare count in the same text slot — one label, no second badge
            // stacked on an already-coloured block. Absent -> bare count,
            // unchanged from every pre-Slice-D caller.
            const stationPresentation = operationalPresentationByStation?.[station.id];
            const stationBadgeLabel = stationPresentation?.primaryBadge?.label;
            const isHoveredStation =
              enableHoverFocus && hoveredStationId === station.id;
            const isSelectedStation = activeSelectedStation === station.id;
            const stationStroke = isSelectedStation
              ? 'var(--accent)'
              : isHoveredStation
              ? 'var(--ink-2)'
              : 'transparent';
            const stationOpacity =
              activeHoveredCode != null && !isCritical ? 0.55 : 1;

            return (
              <g
                key={station.id}
                style={{ cursor: 'pointer' }}
                opacity={stationOpacity}
                onMouseEnter={
                  enableHoverFocus
                    ? () => {
                        setHoveredStationId(station.id);
                        // OV-HOVER-02: anchor on the far top corner, not the
                        // bar centre — countPt sits mid-block, so a plate hung
                        // off it covers the very object being pointed at.
                        // OV-HOVER-02: anchor spans the block's projected
                        // width — flipping mirrors around the anchor, so a
                        // single mid-object point overlaps on either side.
                        setHoverAnchor({
                          x: t11.sx,
                          y: t11.sy,
                          leftX: b01.sx,
                        });
                      }
                    : undefined
                }
                onMouseLeave={
                  enableHoverFocus
                    ? () =>
                        {
                          setHoveredStationId(current =>
                            current === station.id ? null : current
                          );
                          setHoverAnchor(null);
                        }
                    : undefined
                }
                onClick={() =>
                  handleStationSelect(station.id, {
                    x: t11.sx,
                    y: t11.sy,
                    leftX: b01.sx,
                  })
                }
              >
              {/* Stage bar — sides first, top face last (painter order).
                    OV-18: face planes match IsometricBox's level bands — one
                    constant-Y (front-left, lighter) + one constant-X (right,
                    darker). Drawing two parallel constant-X planes instead
                    left the visible front face undrawn and the solid rendered
                    as a hollow doorway. */}
                <polygon
                  points={pts(t01, t11, b11, b01)}
                  fill={barFill}
                  fillOpacity={0.45}
                  stroke={stationStroke}
                  strokeWidth={isSelectedStation ? 2 : isHoveredStation ? 1.1 : 0}
                  strokeDasharray={isSelectedStation ? '4 2' : undefined}
                />
                <polygon
                  points={pts(t10, b10, b11, t11)}
                  fill={barFill}
                  fillOpacity={0.32}
                  stroke={stationStroke}
                  strokeWidth={isSelectedStation ? 2 : isHoveredStation ? 1.1 : 0}
                  strokeDasharray={isSelectedStation ? '4 2' : undefined}
                />
                <polygon
                  points={pts(t00, t10, t11, t01)}
                  fill={barFill}
                  fillOpacity={0.75}
                  stroke={stationStroke}
                  strokeWidth={isSelectedStation ? 2.2 : isHoveredStation ? 1.4 : 0}
                  strokeDasharray={isSelectedStation ? '4 2' : undefined}
                />
                {/* OVERVIEW-LIVE-MAP-01 Slice D.1: merchant-worded primary
                    label, painted as a badge plate clearly above the block
                    (primaryLabelPt) instead of bare text over the geometry.
                    Legacy callers with no presentation keep the original
                    bare-count text at its original position, unchanged. */}
                {stationBadgeLabel ? (
                  <OperationalBadge
                    pt={primaryLabelPt}
                    zoom={zoom}
                    label={stationBadgeLabel}
                    symbol={stationPresentation?.state === 'critical' ? '!' : stationPresentation?.state === 'healthy' ? '✓' : '↻'}
                    ariaLabel={`${stationBadgeLabel} — ${station.label}`}
                    fill={barFill}
                    strong={isCritical}
                  />
                ) : (
                  <text
                    x={countPt.sx} y={countPt.sy} textAnchor="middle"
                    fontSize={Math.round(11 * zoom)}
                    fontWeight="600" fill={barFill} fontFamily="monospace"
                  >
                    {station.count}
                  </text>
                )}
                {/* OVERVIEW-LIVE-MAP-01 Slice D.1: Overview decides when the
                    separate identity plate is redundant with the primary
                    label above (e.g. "8 blocked orders" already says
                    everything "Blocked" would) via showIdentityLabel. No
                    presentation supplied -> identity always shown, exactly
                    as every caller before Slice D.1 already saw. */}
                {(stationPresentation?.showIdentityLabel ?? true) && (
                  <EdgeLabelPlate
                    label={station.label}
                    start={labelPt}
                    end={labelEdgePt}
                    zoom={zoom}
                  />
                )}
              </g>
            );
          })}
        </g>
      </svg>

      {/* Zoom controls — hidden in embedded contexts via showControls={false} */}
      {showControls && <Box sx={{ position: 'absolute', bottom: 12, right: 12, display:'flex', flexDirection: 'column', gap: 0.5 }}>
        {[{ label: '+', delta: 0.15 }, { label: '−', delta: -0.15 }].map(({ label, delta }) => (
          <Box key={label} onClick={() => zoomFromCenter(delta)}
            sx={{ width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center',
              border: '1px solid var(--rule)', borderRadius: 1, cursor: 'pointer', fontSize: 16,
              color: 'var(--ink-3)', bgcolor: 'var(--bg)', '&:hover': { borderColor: 'var(--accent)', color: 'var(--accent-text)' } }}>
            {label}
          </Box>
        ))}
       <Box onClick={resetViewport}
          sx={{ px: 0.5, height: 22, display: 'flex', alignItems: 'center', justifyContent: 'center',
            border: '1px solid var(--rule)', borderRadius: 1, fontSize: 9, color: 'var(--ink-4)',
            bgcolor: 'var(--bg)', cursor: 'pointer', fontFamily: 'monospace',
            '&:hover': { borderColor: 'var(--accent)', color: 'var(--accent-text)' } }}>
          Reset
        </Box>
        {/* Angle preset toggle */}
        <Box onClick={() => setFlipped(f => !f)}
          title={flipped ? 'Switch to standard view' : 'Switch to mirrored view'}
          sx={{ px: 0.5, height: 22, display: 'flex', alignItems: 'center', justifyContent: 'center',
            border: '1px solid var(--rule)', borderRadius: 1, fontSize: 9,
            color: flipped ? 'var(--accent)' : 'var(--ink-4)',
            borderColor: flipped ? 'var(--accent)' : 'var(--rule)',
            bgcolor: 'var(--bg)', cursor: 'pointer', fontFamily: 'monospace',
            '&:hover': { borderColor: 'var(--accent)', color: 'var(--accent-text)' } }}>
          {flipped ? '↙' : '↗'}
        </Box>
        {/* FP-CTRL1: manual refresh — only rendered if the page provides onRefresh */}
       {onRefresh && (
         <Box onClick={onRefresh} title="Refresh layout data"
           sx={{ width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center',
             border: '1px solid var(--rule)', borderRadius: 1, cursor: 'pointer', fontSize: 14,
             color: 'var(--ink-3)', bgcolor: 'var(--bg)',
             '&:hover': { borderColor: 'var(--accent)', color: 'var(--accent-text)' } }}>
           ↻
         </Box>
       )}
      </Box>
      }

      {/* OV-HOVER-02: Location Pulse. Read-only, pointer-transparent, outside
          the projection bbox and auto-fit. Flips left near the right edge and
          clamps vertically so it never leaves the map container. */}
      {activePulse && activePulseAnchor && (() => {
        const HOVER_PULSE_WIDTH = 228;
        const PW = isPinnedPulse ? activePulse.table ? Math.max(pinnedPulseWidth ?? 0, 368) : pinnedPulseWidth ?? HOVER_PULSE_WIDTH : HOVER_PULSE_WIDTH;
        const GAP = 14;
        const rows = isPinnedPulse
          ? activePulse.rows.filter(row => row.label !== 'State')
          : activePulse.rows;
        const visibleRows = isPinnedPulse && activePulse.table
          ? rows.filter(row => row.label === 'Condition' || row.label === 'Coverage')
          : rows;
        const stateLine = isPinnedPulse
          ? activePulse.rows.find(row => row.label === 'State')?.value ?? activePulse.subtitle
          : activePulse.subtitle;
        const ax = activePulseAnchor.x + offset.x;
        const ay = activePulseAnchor.y + offset.y;
        const alx = activePulseAnchor.leftX + offset.x;
        const flipLeft = ax + GAP + PW > size.w - 8;
        const left = Math.max(8, Math.min(flipLeft ? alx - GAP - PW : ax + GAP, size.w - Math.min(PW, Math.max(0, size.w - 16)) - 8));
        const pinnedMatches = isPinnedPulse ? activePulse.matches ?? [] : [];
        const estH = 46 + (visibleRows.length + (isPinnedPulse ? activePulse.table?.rows.length ?? 0 : 0)) * 20 + pinnedMatches.length * 40 + (pinnedAction && isPinnedPulse ? 34 : 0);
        const top = Math.max(8, Math.min(ay - estH / 2, size.h - estH - 8));
        return (
          <Box
            aria-hidden={!isPinnedPulse}
            data-testid="isometric-pulse-card"
            data-pinned={isPinnedPulse ? 'true' : 'false'}
            onKeyDown={
              isPinnedPulse
                ? (event) => {
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      clearPinnedPulse();
                    }
                  }
                : undefined
            }
            sx={{
              position: 'absolute', left, top, width: PW, maxWidth: 'calc(100% - 16px)', zIndex: 3,
              pointerEvents: isPinnedPulse ? 'auto' : 'none',
              border: isPinnedPulse ? '1px solid rgba(255,255,255,0.24)' : '1px solid var(--rule)',
              borderRadius: '6px',
              bgcolor: isPinnedPulse ? 'var(--surface)' : 'var(--bg)',
              px: 1.15,
              py: 0.9,
              boxShadow: isPinnedPulse ? 'none' : '0 4px 14px rgba(0,0,0,0.28)',
              // Pinned cards also respect the viewport bottom. Keep the anchor
              // fixed and scroll only the rows below the title / close control.
              maxHeight: isPinnedPulse
                ? Math.max(0, Math.min(size.h, visibleCanvasBottom) - top - 8)
                : `calc(100% - ${Math.round(top) + 8}px)`,
              boxSizing: isPinnedPulse ? 'border-box' : undefined,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              // Long unbroken identifiers break inside the fixed-width card.
              overflowWrap: 'anywhere',
              wordBreak: 'break-word',
            }}
          >
            <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, flexShrink: 0 }}>
              <Typography sx={{ flex: 1, minWidth: 0, fontSize: 11, fontWeight: 600, color: 'var(--ink)', fontFamily: 'monospace' }}>
                {activePulse.title}
              </Typography>
              {isPinnedPulse && (
                <Box
                  component="button"
                  type="button"
                  aria-label="Close map inspection"
                  onClick={clearPinnedPulse}
                  sx={{
                    width: 18,
                    height: 18,
                    flexShrink: 0,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    border: 'none',
                    bgcolor: 'transparent',
                    color: 'var(--ink-3)',
                    cursor: 'pointer',
                    fontSize: 14,
                    lineHeight: 1,
                    p: 0,
                    '&:hover': { color: 'var(--ink)' },
                  }}
                >
                  ×
                </Box>
              )}
            </Box>
            {activePulse.qualification && (
              <Typography sx={{ fontSize: 10, color: 'var(--ink-2)', flexShrink: 0 }}>
                {activePulse.qualification}
              </Typography>
            )}
            {stateLine && (
              <Typography sx={{ fontSize: 10, color: 'var(--ink-3)', flexShrink: 0 }}>
                {stateLine}
              </Typography>
            )}
            <Box sx={{ borderTop: '1px solid var(--rule)', mt: 0.75, pt: 0.75, minHeight: 0, overflowY: 'auto' }}>
              {pinnedMatches.length > 0 && (
                <Box component="ul" aria-label="Matching products" sx={{ listStyle: 'none', m: 0, p: 0, mb: 0.75, display: 'flex', flexDirection: 'column', gap: 0.5 }}>
                  {pinnedMatches.map((m) => {
                    const thumb = productThumbnails?.[m.variantId];
                    const body = (
                      <>
                        <Box sx={{ width: 28, height: 28, flexShrink: 0, borderRadius: '4px', overflow: 'hidden', bgcolor: 'var(--bg-3)', border: '0.5px solid var(--rule)' }}>
                          {thumb && <Box component="img" src={thumb} alt="" sx={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />}
                        </Box>
                        <Box sx={{ minWidth: 0, flex: 1, textAlign: 'left' }}>
                          <Typography sx={{ fontSize: 10.5, fontWeight: 600, color: 'var(--ink)', lineHeight: 1.25 }}>{m.title}</Typography>
                          {m.detail && <Typography sx={{ fontSize: 10, color: 'var(--ink-3)', lineHeight: 1.25 }}>{m.detail}</Typography>}
                          <Typography sx={{ fontSize: 10, fontFamily: 'monospace', lineHeight: 1.25, color: m.critical ? 'var(--critical-ink)' : 'var(--ink-2)' }}>{m.quantity}</Typography>
                        </Box>
                      </>
                    );
                    const rowSx = { display: 'flex', alignItems: 'center', gap: 0.75, width: '100%', p: 0.5, borderRadius: '5px' } as const;
                    return (
                      <Box component="li" key={m.variantId}>
                        {onInspectProduct ? (
                          <Box component="button" type="button" data-tone={m.critical ? 'critical' : 'default'}
                            onClick={() => onInspectProduct(m.variantId)}
                            sx={{ ...rowSx, font: 'inherit', color: 'inherit', bgcolor: 'transparent', border: 'none', cursor: 'pointer',
                              '&:hover': { bgcolor: 'var(--bg-3)' }, '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '1px' } }}>
                            {body}
                          </Box>
                        ) : <Box data-tone={m.critical ? 'critical' : 'default'} sx={rowSx}>{body}</Box>}
                      </Box>
                    );
                  })}
                </Box>
              )}
              {[...visibleRows, ...(!isPinnedPulse ? activePulse.preview ?? [] : [])].map((r, i) => (
                <Box key={i} sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, py: 0.25 }}>
                  <Typography sx={{ fontSize: 10, color: 'var(--ink-3)', minWidth: 0 }}>{r.label}</Typography>
                  <Typography sx={{
                    fontSize: 10, fontFamily: 'monospace', textAlign: 'right', minWidth: 0,
                    color: r.tone === 'critical' ? 'var(--critical-ink)'
                         : r.tone === 'warning'  ? 'var(--accent)'
                         : r.tone === 'muted'    ? 'var(--ink-3)'
                         : 'var(--ink)',
                  }}>{r.value}</Typography>
                </Box>
              ))}
              {isPinnedPulse && activePulse.table && (
                <Box sx={{ overflowX: 'auto', mt: 0.75 }}>
                  <Box component="table" sx={{ width: '100%', minWidth: 320, borderCollapse: 'collapse', tableLayout: 'fixed', fontSize: 10, fontVariantNumeric: 'tabular-nums', '& th': { textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 600, color: 'var(--ink-2)', py: 0.5, px: 0.4 }, '& td': { textAlign: 'right', fontFamily: 'monospace', fontVariantNumeric: 'tabular-nums', py: 0.4, px: 0.4, verticalAlign: 'top' }, '& th:first-child': { textAlign: 'left', overflowWrap: 'anywhere', whiteSpace: 'normal' } }}>
                    <colgroup><col style={{ width: '40%' }} /><col style={{ width: '20%' }} /><col style={{ width: '20%' }} /><col style={{ width: '20%' }} /></colgroup>
                    <thead><tr>{activePulse.table.columns.map(column => <th key={column} scope="col">{column}</th>)}</tr></thead>
                    <tbody>{activePulse.table.rows.map((row, i) => (
                      <tr key={`${row.label}-${i}`}>
                        <th scope="row" style={{ textAlign: 'left', overflowWrap: 'anywhere', fontWeight: 400, color: row.tone === 'critical' ? 'var(--critical-ink)' : 'var(--ink)' }}>{row.label}</th>
                        {row.values.map((value, j) => <td key={j} style={{ color: row.tone === 'critical' ? 'var(--critical-ink)' : 'var(--ink)' }}>{value == null ? 'Unknown' : value.toLocaleString()}</td>)}
                      </tr>
                    ))}</tbody>
                  </Box>
                </Box>
              )}
            </Box>
            {!isPinnedPulse && (activePulse.previewRemainder ?? 0) > 0 && (
              <Typography sx={{ fontSize: 10, color: 'var(--ink-3)' }}>
                +{activePulse.previewRemainder} more · select for all SKUs
              </Typography>
            )}
            {isPinnedPulse && pinnedAction && (
              <Box
                component="button"
                type="button"
                onClick={pinnedAction.onClick}
                sx={{
                  flexShrink: 0,
                  alignSelf: 'flex-start',
                  mt: 0.9,
                  border: 'none',
                  bgcolor: 'transparent',
                  color: 'var(--accent-text)',
                  cursor: 'pointer',
                  fontSize: 11,
                  fontWeight: 600,
                  p: 0,
                  '&:hover': { opacity: 0.78 },
                }}
              >
                {pinnedAction.label}
              </Box>
            )}
          </Box>
        );
      })()}

      {showWarehouseContext && warehouseContextName && (
      <Box
        onClick={onWarehouseContextClick}
        role={onWarehouseContextClick ? 'button' : undefined}
        tabIndex={onWarehouseContextClick ? 0 : undefined}
        onKeyDown={
          onWarehouseContextClick
            ? event => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  onWarehouseContextClick();
                }
              }
            : undefined
        }
        aria-label={
          onWarehouseContextClick
            ? `Select warehouse. Current warehouse: ${warehouseContextName}`
            : undefined
        }
        sx={{
          position: 'absolute',
          top: 12,
          left: 12,
          zIndex: 2,
          display: 'inline-flex',
          alignItems: 'center',
          px: 1.25,
          py: 0.625,
          border: '1px solid var(--rule)',
          borderRadius: '6px',
          bgcolor: 'var(--bg)',
          color: 'var(--ink)',
          cursor: onWarehouseContextClick ? 'pointer' : 'default',
          '&:hover': onWarehouseContextClick
            ? { borderColor: 'var(--accent)' }
            : undefined,
        }}
      >
        <Typography
          sx={{
            fontSize: 11,
            fontWeight: 500,
            color: 'var(--ink)',
          }}
        >
          {warehouseContextName}
        </Typography>
      </Box>
    )}

      {/* OV-129c: live-marker key. Rendered only when markers can appear. */}
      {/* OV-129c/OV-131: marker key. One row per live marker type present on
          the floor — a row is omitted entirely when its count is zero, so the
          key never explains a glyph the user cannot see. */}
      {showMarkerKey && (
        operatorSummary.total > 0 ||
        (stowPendingTotal ?? 0) > 0 ||
        (receiveAtDockTotal ?? 0) > 0 ||
        (problemTaskTotal ?? 0) > 0
      ) && (
        <Box sx={{
          position: 'absolute', bottom: 12, left: 12, display: 'flex', flexDirection: 'column', gap: 0.25,
          px: 1, py: 0.5, border: '1px solid var(--rule)', borderRadius: 1,
          bgcolor: 'var(--bg)', opacity: 0.92,
        }}>
          {(problemTaskTotal ?? 0) > 0 && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
              <Typography
                aria-hidden
                sx={{ fontSize: 11, fontWeight: 700, color: 'var(--critical-ink)', lineHeight: 1 }}
              >
                !
              </Typography>
              <Typography sx={{ fontSize: 10, color: 'var(--ink-3)', fontFamily: 'monospace' }}>
                {`${problemTaskTotal} open ${
                  problemTaskTotal === 1 ? 'problem' : 'problems'
                }${
                  (unlocatedProblemTaskTotal ?? 0) > 0
                    ? ` · ${unlocatedProblemTaskTotal} location unknown`
                    : ''
                }`}
              </Typography>
            </Box>
          )}

          {(receiveAtDockTotal ?? 0) > 0 && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
              <svg width={14} height={12} viewBox="0 0 14 12" aria-hidden>
                <g stroke="var(--ink-3)" strokeWidth={1} fill="none" strokeLinecap="round">
                  <rect x={4.5} y={6} width={5} height={4} rx={0.5} />
                  <line x1={7} y1={1.5} x2={7} y2={4.5} />
                  <polyline points="5.6,3.2 7,4.7 8.4,3.2" />
                </g>
              </svg>
              <Typography sx={{ fontSize: 10, color: 'var(--ink-3)', fontFamily: 'monospace' }}>
                {`${receiveAtDockTotal} units at dock`}
              </Typography>
            </Box>
          )}
                    {(stowPendingTotal ?? 0) > 0 && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
              <svg width={14} height={12} viewBox="0 0 14 12" aria-hidden>
                <g stroke="var(--ink-3)" strokeWidth={1} fill="none" strokeLinecap="round">
                  <line x1={7} y1={2} x2={7} y2={6.5} />
                  <polyline points="5.2,4.6 7,6.7 8.8,4.6" />
                  <polyline points="4,8 4,10 10,10 10,8" />
                </g>
              </svg>
              <Typography sx={{ fontSize: 10, color: 'var(--ink-3)', fontFamily: 'monospace' }}>
                {`${stowPendingTotal} units awaiting stow`}
              </Typography>
            </Box>
          )}

          {operatorSummary.total > 0 && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
              <svg width={14} height={12} viewBox="0 0 14 12" aria-hidden>
                <circle cx={4} cy={3} r={1.5} fill="var(--ink-3)" />
                <rect x={1.5} y={5.5} width={5} height={4} rx={2} fill="var(--ink-3)" />
                {operatorSummary.picking > 0 && (
                  <circle
                    cx={10.5}
                    cy={operatorSummary.packing > 0 ? 3.5 : 6}
                    r={1.5}
                    fill="#1FA8FF"
                  />
                )}
                {operatorSummary.packing > 0 && (
                  <circle
                    cx={10.5}
                    cy={operatorSummary.picking > 0 ? 8.5 : 6}
                    r={1.5}
                    fill="#FF6B2B"
                  />
                )}
              </svg>
              <Typography sx={{ fontSize: 10, color: 'var(--ink-3)', fontFamily: 'monospace' }}>
                {/* OV-132: stale is reported, never subtracted — an operator
                    who stopped moving still occupies the floor. */}
                {`${operatorSummary.total} active ${
                  operatorSummary.total === 1 ? 'operator' : 'operators'
                }${
                  operatorSummary.picking > 0
                    ? ` · ${operatorSummary.picking} picking`
                    : ''
                }${
                  operatorSummary.packing > 0
                    ? ` · ${operatorSummary.packing} packing`
                    : ''
                }${
                  operatorSummary.stale > 0
                    ? ` · ${operatorSummary.stale} idle`
                    : ''
                }`}
              </Typography>
            </Box>
          )}
        </Box>
      )}

      {/* Legend — hidden in embedded contexts via showLegend={false} */}
      {/* FP-LEGEND1: overlay-aware color-scale legend, replaces FACES */}
      {showLegend && legendItems && (
        <Box sx={{ position: 'absolute', top: 8, right: 8, display: 'flex', flexDirection: 'column', gap: 0.5,
          bgcolor: 'var(--bg)', border: '1px solid var(--rule)', borderRadius: 1.5, p: 1, opacity: 0.85 }}>
          {legendItems.map((item) => (
            <Box key={item.label} sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
              <Box sx={{ width: 12, height: 12, borderRadius: 0.5, bgcolor: item.rgba, border: '1px solid var(--rule)' }} />
              <Typography sx={{ fontSize: 9, fontWeight: 500, color: 'var(--ink-4)' }}>{item.label}</Typography>
            </Box>
          ))}
        </Box>
      )}

      {summaryCounts && (
        <Box sx={{
          position: 'absolute', top: 8, left: 8,
          display: 'flex', alignItems: 'center', gap: 0.75,
          bgcolor: 'var(--bg)', border: '1px solid var(--rule)', borderRadius: 1.5,
          px: 1.25, py: 0.75, opacity: 0.95,
        }}>
          {summaryCounts.occupancyAvailable === false ? (
            <Typography sx={{ fontSize: 12, color: 'var(--ink-4)' }}>Occupancy unavailable</Typography>
          ) : <>
          <Typography sx={{
           fontSize: 12, fontWeight: 700,
           color: summaryCounts.atRisk > 0 ? `rgba(${zoneRGBVar('pack')},1)` : 'var(--ink-4)',
         }}>
           {summaryCounts.atRisk} low on stock
         </Typography>
         <Typography sx={{ fontSize: 12, color: 'var(--ink-4)' }}>·</Typography>
         <Typography sx={{
           fontSize: 12, fontWeight: 700,
           color: summaryCounts.empty > 0 ? `rgba(${zoneRGBVar('quarantine')},1)` : 'var(--ink-4)',
         }}>
           {summaryCounts.empty} out of stock
         </Typography>
         </>}
         {summaryCounts.occupancyAvailable !== false && (summaryCounts.unknown ?? 0) > 0 && (
           <Typography sx={{ fontSize: 12, color: 'var(--ink-4)' }}>{summaryCounts.unknown} unknown</Typography>
         )}
         <Typography sx={{ fontSize: 11, color: 'var(--ink-4)', ml: 0.5 }}>
           / {summaryCounts.total} bins
         </Typography>
        </Box>
      )}

      {/* FP-NULL1: unplaced-zones badge — always visible when relevant, independent of showControls/showLegend */}
     {unplacedCount > 0 && (
       <Box
         onClick={onUnplacedZonesClick}
         sx={{
           position: 'absolute', top: summaryCounts ? 44 : 8, left: 8,
           display: 'flex', alignItems: 'center', gap: 0.5,
           bgcolor: 'var(--bg)', border: '1px solid var(--rule)', borderRadius: 1.5,
           px: 1, py: 0.5, opacity: 0.9,
           cursor: onUnplacedZonesClick ? 'pointer' : 'default',
           '&:hover': onUnplacedZonesClick ? { borderColor: 'var(--accent)' } : undefined,
         }}
       >
         <Typography sx={{ fontSize: 9, fontWeight: 600, color: 'var(--ink-3)' }}>
           {unplacedCount} location{unplacedCount === 1 ? '' : 's'} not placed on the floor
         </Typography>
       </Box>
     )}
    </Box>
  );
}

export function IsometricZoneView({ zone, width = 120, height = 90 }: IsometricZoneViewProps) {
  const ww = parseFloat(String(zone.width  ?? DEFAULT_COMPONENT_FOOTPRINT.width));
  const wd = parseFloat(String(zone.depth  ?? DEFAULT_COMPONENT_FOOTPRINT.depth));
  const wh = (zone.rack_levels ?? 1) * LEVEL_HEIGHT;
  const isFrame = zone.type === 'warehouse' || zone.type === 'lane' || zone.type === 'shelf';
  const colorKey = isFrame ? zone.type : (zone.zone_type ?? 'storage');

  // Fixed zoom to fit zone in viewport — scale to the smaller axis
  const zoom = Math.min((width * 0.5) / ((ww + wd) * TILE_W / 2), (height * 0.6) / ((ww + wd) * TILE_H / 2 + wh * LEVEL_H));

  // Centre the box in the viewport: project the centre bottom of the bounding diamond
  const cx = width  / 2;
  const cy = height * 0.65;

  // Render at world origin (0,0) then translate to centre via SVG transform
  const originPt = project(0, 0, 0, zoom);

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      xmlns="http://www.w3.org/2000/svg"
      style={{ display: 'block', overflow: 'visible' }}
    >
      <g transform={`translate(${cx - originPt.sx}, ${cy - originPt.sy})`}>
        <IsometricBox
          wx={0} wy={0}
          ww={ww} wd={wd} wh={wh}
          colorKey={colorKey}
          isSelected={false}
          isFrame={isFrame}
          isInactive={!zone.active}
          label={zone.location_code}
          rackLevels={zone.rack_levels ?? null}
          zoom={zoom}
          flipped={false}
          onClick={() => {}}
        />
      </g>
    </svg>
  );
}
