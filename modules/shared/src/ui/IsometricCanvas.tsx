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
 * Objects are drawn as what they are (warehouseStructures.tsx): open racks, bins,
 * benches, docks, problem bins and cages. The scene has three layers, back to front:
 *   1. floor areas and contact shadows
 *   2. structures, in the exact order the viewer would see them (paintOrder)
 *   3. names, counts and target callouts, which no structure may cover
 * Whatever hides the active target fades until the target clears.
 */
import { Fragment, useState, useRef, useCallback, useEffect, useLayoutEffect, useMemo, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Box, Typography } from '@mui/material';
import { boundsOfPoints, unionViewportBounds, fitViewport, clampViewportOffset, preserveViewport, zoomViewportAtCenter } from './warehouseViewport.js';
import {
  DEFAULT_COMPONENT_FOOTPRINT, mapObjects, projectWarehouseRoot, isoProject as project, hidesMostOf, obstructs, paintOrder, placeCard, placeMapLabels, readableScale,
  ISO_METRE_HEIGHT as LEVEL_H, ISO_TILE_DEPTH as TILE_H, ISO_TILE_WIDTH as TILE_W, RACK_LEVEL_HEIGHT as LEVEL_HEIGHT,
  boxObstacle, labelBlocker, type BoxedObstacle, type MapLabel, type PlacedLabel, type ScreenBox, type ScreenPoint, type Solid,
  isoUnprojectFloor as unprojectFloor,
} from './warehouseGeometry.js';
import {
  ContactShadows, FloorSlab, FocusCorners, LevelRing, RackLevel, RackPosts, RackStockSign, ShelfBin, StationBody, StationMarks, STOCK_NAME, StockBin, UnconfirmedShelf, WORK_HIGHLIGHT, WorkSurface, workPulses, frontFaces, groundAround, drawnHeight, shelfHeight,
  polygonPoints as pts, silhouette, structureHeight, structureKind, STATION_ZONES, surfaceHeight, surfacePoints, type DockBay, type StockBay, type StructureKind, type StructureView,
} from './warehouseStructures.js';
import { AccessRegionShape, EdgeMotion, type AccessLook } from './AccessSpace.js';
import { accessAreas, accessRegions, openBorders, uncertainAccess } from '../contracts/access-space.js';
import { zoneRect } from '../contracts/floor-space.js';
import { rackLevelHostOf, rackLevelIndex } from '../contracts/rack-levels.js';
import type { LocationPulse, MapLegendItem, MapStockState, MapWorkState, WarehouseZone, OperationalMapState, OperationalMapPresentation, SyntheticStation, DestinationHighlight, DestinationHighlightTone } from './IsometricCanvas.types.js';

const ACCESS_LOOK = Object.fromEntries(Object.entries(WORK_HIGHLIGHT).map(([state, { color, edge, fill }]) => [state, { color, edge, middle: fill }])) as Record<MapWorkState, AccessLook>;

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

// Keep zone colours as live CSS references so theme availability and mode changes
// are reflected without rebuilding module-level constants.
function zoneRGBVar(key: string): string {
  return `var(--zone-${key}, 100,116,139)`;
}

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
  confirmed: { color: 'var(--good-ink)', topFillOpacity: 0.45, sideFillOpacity: 0.5, strokeWidth: 2, openBin: true },
  // Restrained: guidance only until the bin's label is scanned.
  suggested: { color: 'var(--accent)', topFillOpacity: 0.24, sideFillOpacity: 0.28, strokeWidth: 1.4, openBin: false },
  // Same amber channel and pulse as the UX-C13 search highlight.
  active: { color: 'var(--warning-ink)', topFillOpacity: 0.34, sideFillOpacity: 0.4, strokeWidth: 1.8, openBin: false, pulse: true },
};

export function resolveDestinationVisualTreatment(
  tone: DestinationHighlightTone | undefined,
): DestinationVisualTreatment | null {
  return tone ? DESTINATION_TREATMENT[tone] : null;
}

/** Camera bounds use the same projected corners/heights as the renderer. */
function projectedGeometryBounds(zones: readonly WarehouseZone[], flipped: boolean, isFlat: (zone: WarehouseZone) => boolean) {
  const points: { sx: number; sy: number }[] = [];
  for (const zone of zones) {
    if (zone.position_x == null || zone.position_y == null) continue;
    const x = Number(zone.position_x), y = Number(zone.position_y);
    const w = Number(zone.width ?? DEFAULT_COMPONENT_FOOTPRINT.width);
    const d = Number(zone.depth ?? DEFAULT_COMPONENT_FOOTPRINT.depth);
    if (![x, y, w, d].every(Number.isFinite) || w <= 0 || d <= 0) continue;
    const height = isFlat(zone) ? 0 : Number(zone.rack_levels ?? 1) * LEVEL_HEIGHT;
    for (const z of [0, Number.isFinite(height) ? height : 0]) {
      for (const [px, py] of [[x, y], [x + w, y], [x + w, y + d], [x, y + d]]) points.push(project(px, py, z, 1, flipped));
    }
  }
  return boundsOfPoints(points);
}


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
  const scale = readableScale(zoom, 8);
  const fontSize = Math.round(8 * scale);
  const textWidth = measureLabelPlateWidth(label, fontSize);
  const plateX = start.sx - 4 * scale;
  const plateY = start.sy + 11 * zoom;
  const plateWidth = textWidth + 8 * scale;
  const plateHeight = fontSize + 6 * scale;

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
        letterSpacing={0.5}
      >
        {label}
      </text>
    </g>
  );
}

// ── IsometricBox ──────────────────────────────────────────────────────────────
type FocusTone = 'empty' | 'risk';

const footprintOf = (zone: WarehouseZone) => ({
  x: parseFloat(String(zone.position_x ?? 0)),
  y: parseFloat(String(zone.position_y ?? 0)),
  w: parseFloat(String(zone.width ?? DEFAULT_COMPONENT_FOOTPRINT.width)),
  d: parseFloat(String(zone.depth ?? DEFAULT_COMPONENT_FOOTPRINT.depth)),
});
/** Aisles and shelf areas: floor space that groups locations. */
const isAreaZone = (zone: WarehouseZone) => zone.type === 'lane' || zone.type === 'shelf';
/** Levels as drawn. A station is one surface, unless its levels are locations of their own. */
const levelsOf = (zone: WarehouseZone, addressable = false) =>
  !addressable && STATION_ZONES.has(zone.zone_type ?? '') ? 1 : Math.max(1, Math.floor(Number(zone.rack_levels ?? 1)) || 1);
/** A shelf whose levels are locations of their own stands on the floor like a rack (P6-6); any other shelf is floor space. */
const kindOf = (zone: WarehouseZone, addressable = false) => structureKind(addressable && zone.type === 'shelf' ? 'bin' : zone.type, zone.zone_type, levelsOf(zone, addressable));
/** Space above a target for its name on a small screen, in pixels. */
const CALLOUT_SPACE = 40;

interface BoxProps {
  /** Identity of the object; also what tests and tools find it by. */
  code: string;
  kind: StructureKind;
  zoneType: string;
  levels: number;
  view: StructureView;
  isSelected: boolean;
  /** OV-HOVER-01: transient pointer focus, weaker than persistent selection. */
  isHovered?: boolean;
  /** OV-HOVER-01: restrained dimming of unrelated physical bins. */
  isHoverDimmed?: boolean;
  /** P6-A: dimmed for a selection, which is all that shows it. */
  isUnselected?: boolean;
  /** MAP-01: this object hides the active target, so it steps back until the target clears. */
  isObstructing?: boolean;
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
  /** UX-C13 — prefers-reduced-motion: keep the highlight, drop the pulse. */
  reduceMotion?: boolean;
  /**
   * MI-D13 / MI-D16 — rack levels claimed by a child location (rack_level).
   * Only these slices carry an identity and are selectable; every other
   * slice stays decorative geometry.
   */
  addressableLevels?: ReadonlyArray<{ code: string; level: number; selected: boolean; matched: boolean; hovered?: boolean; destination?: DestinationHighlightTone; description?: string }>;
  /** Exact level selection; never selects the host rack. */
  onSelectLevel?: (code: string) => void;
  /** The level under the pointer or with keyboard focus; null for the rack itself. Absent where the map is not inspectable. */
  onHoverLevel?: (code: string | null) => void;
  /** Level slices are keyboard targets only when the canvas is inspectable. */
  levelsFocusable?: boolean;
  /**
   * ZONE-SHAPE-01: carve a truck berth out of the dock on this building edge.
   * Derived in IsometricCanvas, which owns the world bbox — this is geometry,
   * not business truth, so the renderer resolves it.
   */
  dockBay?: DockBay | null;
  /** Direction of goods at a dock without a known opening. */
  dockFlow?: DockBay | null;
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
  /** VS02: what is recorded at each address of this structure, bottom first. Absent: the structure alone, without any claim about stock. */
  /** The stock layer is off: no cardboard symbol. The shelves and what they are marked with stay. */
  symbolsHidden?: boolean;
  bays?: readonly StockBay[];
  /** Work here: of the whole object, or of one of its levels. That of a whole rack is on the ground, outside this box. */
  /** Boundary of an aisle on the maps that inspect the floor: quiet, or clear while the aisle or something in it is inspected (P5-13). */
  areaLine?: 'quiet' | 'clear';
  /** Work of this rack that the map shows on the floor where it cannot be seen (P5-14). */
  fallback?: MapWorkState;
  work?: ReadonlyArray<{ code: string; level?: number; state: MapWorkState; isNew?: boolean; pulses?: boolean }>;
  /** Stock recorded on the object itself where no bay can show it: on a station, or on a rack whose levels have codes of their own. */
  ownBin?: { x: number; y: number; z: number; w: number; d: number; height: number };
  /** Stock recorded on a rack: a symbol in its bottom compartment, or a sign on its frame where the levels are addresses. */
  rackStock?: 'bin' | 'sign';
  /** An inspected map outlines its selection above every structure, so this object is not painted for it. */
  inspecting?: boolean;
  onClick: () => void;
}

/** One emphasis on a face: colour, strength and outline of a target, a selection or a search match. */
type FaceMark = { color: string; opacity: number; width: number; dashed?: boolean; pulse?: boolean };

/** What a screen reader hears about a location that work is directed to; its drawn name plate is hidden from it. */
const DESTINATION_DESCRIPTION: Record<DestinationHighlightTone, string> = {
  confirmed: 'Confirmed destination', suggested: 'Suggested destination', active: 'Current destination',
};

const mixInto = (color: string, share: number, shade: string) => `color-mix(in srgb, ${color} ${Math.round(share)}%, ${shade})`;

/** One stable function, so shelves whose colours did not change are not drawn again. */
const plainTint = (shade: string) => shade;

/** Legacy problem counts and the caller's explicit state are independent; either alone reaches the highest severity. */
const resolveState = (isCritical: boolean | undefined, state: OperationalMapState | undefined): OperationalMapState | undefined =>
  isCritical || state === 'critical' ? 'critical' : state;

/** P6-A: how far everything unrelated to a selection steps back. It stays solid and recognizable. */
const UNSELECTED = 0.4;
/** Mixed, not transparent: where two aisles meet the line is not darker. */
const QUIET_LINE = 'color-mix(in srgb, var(--map-edge) 28%, var(--map-floor))';

function IsometricBox({
  code, kind, zoneType, levels, view, isSelected: isChosen, isHovered, isHoverDimmed, isUnselected, isObstructing, isDimmed, dimmedOpacity, isInactive,
  onClick, focusTone, isCritical, operationalState, destinationTone, reduceMotion,
  symbolsHidden, addressableLevels, onSelectLevel, onHoverLevel, levelsFocusable, dockBay, dockFlow, bays, ownBin, rackStock, work, inspecting, areaLine, fallback,
}: BoxProps) {
  const isSelected = isChosen && !inspecting;
  const selStroke = 'var(--accent)';
  const isFrame = kind === 'floor' || kind === 'area';
  const operationalTreatment = resolveOperationalVisualTreatment(resolveState(isCritical, operationalState));
  const destinationTreatment = resolveDestinationVisualTreatment(destinationTone);
  const neutralStroke = kind === 'floor' ? 'var(--map-line)' : 'var(--map-edge)';
  const faceStroke = operationalTreatment ? operationalTreatment.stroke : isHovered ? 'var(--ink-2)' : neutralStroke;

  // Focus overlays use explicit semantics instead of relying only on dimming.
  const focusFill = focusTone === 'risk'
    ? `rgba(${zoneRGBVar('quarantine')},0.72)`
    : focusTone === 'empty'
      ? 'rgba(100,116,139,0.55)'
      : null;

  // The active overlay colours the complete object. Structures stay opaque: the colour is mixed into each shade.
  const stockFill = focusFill;
  const stockStrength = stockFill ? Math.min(1, parseFloat(/([\d.]+)\)$/.exec(stockFill)?.[1] ?? '1') * 1.3) : 0;
  const stockColor = stockFill?.replace(/,\s*[\d.]+\)$/, ',1)');
  const stockTint = stockColor ? (shade: string, share: number) => mixInto(stockColor, share * stockStrength, shade) : plainTint;
  const markTint = (mark: Pick<FaceMark, 'color' | 'opacity'>) => (shade: string, share: number) =>
    mixInto(mark.color, share * Math.min(1, mark.opacity * 2), shade);

  const height = structureHeight(kind, levels);
  /** Where the object ends as drawn: a rack at its flat top shelf (P6-7). Its top level still answers the pointer above it. */
  const crown = kind === 'rack' || bays ? shelfHeight(levels - 1) : height;
  const surface = surfacePoints(view, kind, levels, dockBay, bays ? shelfHeight(levels - 1) : undefined);
  const wholeMark: FaceMark | null = destinationTreatment
    ? { color: destinationTreatment.color, opacity: destinationTreatment.sideFillOpacity, width: destinationTreatment.strokeWidth, pulse: destinationTreatment.pulse }
    : isSelected ? { color: selStroke, opacity: 0.3, width: 2, dashed: true } : null;
  const pulse = (mark: FaceMark) => mark.pulse && !reduceMotion && (
    <animate attributeName="fill-opacity" values={`${mark.opacity};0.14;${mark.opacity}`} dur="2.4s" repeatCount="indefinite" />
  );

  const topLevelAddressable = kind === 'rack' && addressableLevels?.some(l => l.level === levels);
  const surfaceFace = (
    <Fragment key="surface">
      {stockFill && <path d={`M${surface.replace(/ /g, 'L')}Z`} fill="var(--map-top)" />}
      <polygon
        data-face="top"
        data-area-line={areaLine}
        points={surface}
        // The surface answers for the whole object, also where it lies inside an addressable top level.
        onClick={topLevelAddressable ? (event) => { event.stopPropagation(); onClick(); } : undefined}
        fill={stockFill ?? (kind === 'floor' ? 'var(--map-floor)' : kind === 'area' ? 'var(--map-floor-edge)' : wholeMark ? markTint(wholeMark)('var(--map-top)', 30) : 'var(--map-top)')}
        fillOpacity={kind === 'area' ? (isChosen && inspecting ? 1 : 0.38) : undefined}
        stroke={destinationTreatment ? destinationTreatment.color : isSelected ? selStroke : areaLine === 'quiet' && !operationalTreatment ? QUIET_LINE : faceStroke}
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
      />
    </Fragment>
  );

  const levelMark = (l: NonNullable<BoxProps['addressableLevels']>[number]): FaceMark | null => {
    const destination = resolveDestinationVisualTreatment(l.destination);
    if (destination) return { color: destination.color, opacity: destination.sideFillOpacity, width: 2, dashed: l.selected, pulse: destination.pulse };
    if (l.selected && !inspecting) return { color: selStroke, opacity: 0.42, width: 2, dashed: true };
    return l.hovered && !l.selected ? { color: 'var(--ink-2)', opacity: 0.16, width: 1.4 } : null;
  };

  // A bin whose stock is shown is an open shelf like any other.
  const shelved = kind === 'rack' || bays != null;
  const levelGroups = isFrame ? null : Array.from({ length: levels }, (_, i) => {
    // A rack whose levels have no code is one address: its one record says nothing about a single shelf.
    const bay = bays?.[i], record = bay ?? bays?.[0], named = bays?.length === levels;
    const addressable = addressableLevels?.find((l) => l.level === i + 1);
    const select = addressable && onSelectLevel ? () => onSelectLevel(addressable.code) : undefined;
    const mark = addressable ? levelMark(addressable) : null;
    const tint = mark ? markTint(mark) : wholeMark ? markTint(wholeMark) : stockTint;
    const faces = mark || wholeMark ? frontFaces(view, i * LEVEL_HEIGHT, !mark && i === levels - 1 ? crown : kind === 'rack' ? (i + 1) * LEVEL_HEIGHT : height) : [];
    const isTop = i === levels - 1, workHere = work?.find(w => w.level === i + 1);
    const isOtherLevel = inspecting && !addressable?.selected && workHere?.state !== 'attention' && addressableLevels?.some(l => l.selected);
    return (
      <g key={i} opacity={isOtherLevel ? UNSELECTED : undefined}
        data-rack-level-code={addressable?.code}
        data-rack-level={addressable ? String(addressable.level) : undefined}
        data-level-selected={addressable?.selected ? 'true' : undefined}
        data-level-search-match={addressable?.matched ? 'true' : undefined}
        data-level-destination={addressable?.destination}
        data-bay={bay?.state}
        role={addressable ? 'button' : undefined}
        aria-label={addressable ? `Inspect level ${addressable.level} · ${addressable.code}` : undefined}
        aria-pressed={addressable ? addressable.selected : undefined}
        aria-description={levelsFocusable ? addressable?.description : undefined}
        // The surface belongs to the rack, also where it lies inside an addressable top level.
        onMouseOver={addressable && onHoverLevel ? (event) => onHoverLevel((event.target as Element).closest('[data-face="top"],[data-answers="rack"]') ? null : addressable.code) : undefined}
        onMouseLeave={addressable && onHoverLevel ? () => onHoverLevel(null) : undefined}
        // Keyboard focus only: a press also focuses, and must not redraw the shape under the pointer before the click lands.
        onFocus={addressable && onHoverLevel ? (event) => { if (event.currentTarget.matches(':focus-visible')) onHoverLevel(addressable.code); } : undefined}
        onBlur={addressable && onHoverLevel ? () => onHoverLevel(null) : undefined}
        style={addressable && onHoverLevel ? { outline: 'none' } : undefined}
        tabIndex={addressable && levelsFocusable ? 0 : undefined}
        onClick={select ? (event) => { event.stopPropagation(); select(); } : undefined}
        onKeyDown={select ? (event) => {
          if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
            event.preventDefault(); event.stopPropagation(); select();
          }
        } : undefined}
      >
        {shelved ? <RackLevel view={view} index={i} top={isTop} tint={tint} tagged={addressable != null} />
          : <StationBody view={view} kind={kind} zoneType={zoneType} bay={dockBay} tint={tint} />}
        {shelved && isTop && surfaceFace}
        {shelved && workHere && <WorkSurface code={workHere.code} state={workHere.state} isNew={workHere.isNew} pulses={workHere.pulses} points={surfacePoints(view, kind, levels, null, shelfHeight(i))} />}
        {(record?.state === 'unknown' || record?.state === 'below') && <UnconfirmedShelf view={view} z={shelfHeight(i)} />}
        {!symbolsHidden && named && bay?.state === 'stocked' && <ShelfBin code={addressable?.code ?? code} view={view} index={i} />}
        {rackStock === 'bin' && i === 0 && <ShelfBin code={code} view={view} index={i} />}
        {/* The exact level: filled and outlined in the colour of what makes it matter. */}
        {mark && faces.map((points, fi) => (
          <polygon key={`mark-${fi}`} points={points} fill={mark.color} fillOpacity={mark.opacity} stroke={mark.color} strokeWidth={mark.width}
            strokeLinejoin="round" strokeDasharray={mark.dashed ? '4 2' : undefined}>
            {pulse(mark)}
          </polygon>
        ))}
        {/* A marked top level is drawn over part of the surface; the surface still answers for the rack. */}
        {mark && isTop && topLevelAddressable && (
          <polygon data-answers="rack" points={surface} fill="transparent" onClick={(event) => { event.stopPropagation(); onClick(); }} />
        )}
        {wholeMark && !mark && faces.map((points, fi) => (
          <polygon key={`whole-${fi}`} points={points} fill={wholeMark.color} fillOpacity={wholeMark.opacity} stroke="none" style={{ pointerEvents: 'none' }}>
            {pulse(wholeMark)}
          </polygon>
        ))}
      </g>
    );
  });

  return (
    /* Group opacity keeps the surface, sides and strokes in one focus state. */
    <g
      data-location-code={code}
      data-structure={kind}
      data-obstructing={isObstructing ? 'true' : undefined}
      onClick={onClick}
      style={{ cursor: 'pointer' }}
      opacity={
        isObstructing
          ? 0.2
          : isDimmed
          ? (dimmedOpacity ?? 0.25)
          : isInactive
            ? 0.4
            : isHoverDimmed
              ? (isUnselected ? UNSELECTED : 0.55)
              : 1
      }
    >
      {!shelved && kind !== 'bench' && kind !== 'supplies' && surfaceFace}
      {kind === 'floor' && <FloorSlab view={view} />}
      {levelGroups}
      {!shelved && (kind === 'bench' || kind === 'supplies') && surfaceFace}
      {!shelved && work?.map(w => <WorkSurface key={w.code} code={w.code} state={w.state} isNew={w.isNew} pulses={w.pulses} points={surface} />)}
      {/* The bin stands in the far corner of a bench, behind the equipment. */}
      {ownBin && kind === 'bench' && <StockBin code={code} view={view} {...ownBin} />}
      {!isFrame && <StationMarks view={view} kind={kind} zoneType={zoneType} bay={dockBay} flow={dockFlow} />}

      {ownBin && kind !== 'bench' && <StockBin code={code} view={view} {...ownBin} />}
      {rackStock === 'sign' && <RackStockSign code={code} view={view} height={shelfHeight(levels - 1)} />}
      {fallback && <polygon data-work-fallback={code} points={surface} fill="none" stroke={WORK_HIGHLIGHT[fallback].color} strokeWidth={1.6} strokeLinejoin="round" style={{ pointerEvents: 'none' }} />}

      {operationalTreatment && (
        <polygon
          points={surface}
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
          points={surface}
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
      {destinationTreatment?.openBin && !isFrame && levels === 1 && (() => {
        // Open bin: an inset cavity on the surface, shaded like depth. Single
        // level only: on a multilevel rack an opening would point at the top
        // shelf, a level that is never addressed. The whole-geometry tint
        // alone confirms a rack.
        const INSET = 0.18, { x, y, w, d, zoom, flipped } = view, z = surfaceHeight(kind, levels);
        const c = (px: number, py: number) => project(px, py, z, zoom, flipped);
        return (
          <polygon
            data-testid="destination-open-bin"
            points={pts(c(x + w * INSET, y + d * INSET), c(x + w * (1 - INSET), y + d * INSET), c(x + w * (1 - INSET), y + d * (1 - INSET)), c(x + w * INSET, y + d * (1 - INSET)))}
            fill="var(--ink)"
            fillOpacity={0.28}
            stroke={destinationTreatment.color}
            strokeWidth={1}
            style={{ pointerEvents: 'none' }}
          />
        );
      })()}
      {shelved && <RackPosts view={view} levels={levels} color={operationalTreatment?.stroke} />}
      {/* Selection highlight */}
      {isSelected && !destinationTreatment && (
        <polygon
          points={isFrame ? surface : silhouette(view, 0, crown)}
          fill="none"
          stroke={selStroke}
          strokeWidth="2"
          strokeDasharray="4 2"
          strokeLinejoin="round"
        />
      )}
      {/* The outline of a target, of the object under the pointer, or of one that is out of use. */}
      {!isFrame && (destinationTreatment || (!isSelected && ((isHovered && !inspecting) || isInactive))) && (
        <polygon
          points={silhouette(view, 0, crown)}
          fill="none"
          stroke={destinationTreatment?.color ?? (isHovered ? 'var(--ink-2)' : 'var(--map-post)')}
          strokeWidth={destinationTreatment?.strokeWidth ?? 1.2}
          strokeDasharray={isInactive && !destinationTreatment ? '3 2' : undefined}
          strokeLinejoin="round"
          style={{ pointerEvents: 'none' }}
        />
      )}
    </g>
  );
}

/** A location code: monospace as a machine identifier, with a halo so it reads on any structure. */
function LocationName({ text, at, size, strong, plain, quiet, secondary, opacity, color }: {
  text: string; at: ScreenPoint; size: number; color?: string; strong?: boolean; plain?: boolean; quiet?: boolean; secondary?: boolean; opacity?: number;
}) {
  return (
    <text x={at.sx} y={at.sy} textAnchor="middle" dominantBaseline="central" fontSize={Number(size.toFixed(1))} fontFamily="monospace"
      fontWeight={strong ? 700 : secondary ? 500 : 600} fill={color ?? (quiet || (secondary && !strong) ? 'var(--ink-2)' : 'var(--ink)')} opacity={opacity}
      stroke={plain ? undefined : quiet ? 'var(--map-floor)' : 'var(--map-top)'} strokeWidth={plain ? undefined : secondary ? 2 : 3} strokeLinejoin="round" paintOrder="stroke"
      style={{ userSelect: 'none' }}>
      {text}
    </text>
  );
}

/** The smallest name, for ordinary locations on a crowded map only. */
const SMALL_NAME = 8.5;

/** How long the pointer rests on a location before its card opens and the rest of the map steps back. */
const HOVER_INTENT_MS = 150;

// ── OperationalBadge ──────────────────────────────────────────────────────────
/**
 * OVERVIEW-LIVE-MAP-01 Slice D — the ONE compact badge a map object may show.
 * Renders the already-resolved `primaryBadge` primitive from the caller (e.g.
 * Overview) — this component decides only pixels (size/placement/colour
 * token), never which fact wins. Reuses the existing pill-badge visual
 * language already established by the problem/stow/dock markers below.
 */
/** The outline of one address that needs something. */
const LEGEND_PREFERENCE = 'lasyncro:map_legend';
/** Shared by the maps that name locations on demand: the merchant chooses once. */
const LABELS_PREFERENCE = 'lasyncro:map_labels';
/** Below this height the explanations would lie on the floor of the map. They start folded there; the layers never fold. */
const LEGEND_ROOM = 560;
const WorkSymbol = ({ state }: { state: MapWorkState }) => <polygon points="9,2 16.5,7 9,12 1.5,7" fill={WORK_HIGHLIGHT[state].color} fillOpacity={WORK_HIGHLIGHT[state].fill} stroke={WORK_HIGHLIGHT[state].color} strokeWidth={WORK_HIGHLIGHT[state].edge} strokeLinejoin="round" />;
/** One shelf as the map draws it, small: with a bin, bare, or hatched. */
function StockSymbol({ state }: { state: keyof typeof STOCK_NAME }) {
  const view: StructureView = { x: 0, y: 0, w: 1, d: 1, zoom: 15 / TILE_W, flipped: false };
  return (
    <g transform="translate(9 4.5)">
      {state === 'below' ? <g transform="translate(-9 -4.5)"><WorkSymbol state="attention" /></g> : <polygon points={surfacePoints(view, 'area', 1, null, 0)} fill="var(--map-top)" stroke="var(--map-edge)" strokeWidth={0.8} strokeLinejoin="round" />}
      {state === 'stocked' && <StockBin code="legend" view={view} x={0.16} y={0.16} z={0} w={0.68} d={0.68} height={0.42} />}
      {(state === 'unknown' || state === 'below') && <UnconfirmedShelf view={view} z={0} />}
    </g>
  );
}
/** Layers a higher plan adds, named once among the layer controls. Without `onOpen` it is text: this reader cannot change the plan. */
export interface MapLegendOffer { label: string; plan: string; note: string; onOpen?: () => void }
/** What the symbols and colours on the map mean, in a corner of the map. It lies over the map, so showing or hiding it moves nothing. */
function MapLegend({ items, height, labels, offer }: { items: readonly MapLegendItem[]; height: number; labels?: { shown: boolean; onToggle: () => void }; offer?: MapLegendOffer }) {
  const [chosen, setShown] = useState(() => { try { const kept = localStorage.getItem(LEGEND_PREFERENCE); return kept === null ? null : kept !== 'off'; } catch { return null; } });
  const shown = chosen ?? (height >= LEGEND_ROOM || !items.some(item => item.onToggle));
  const toggle = () => {
    setShown(!shown);
    try { localStorage.setItem(LEGEND_PREFERENCE, shown ? 'off' : 'on'); } catch { /* the choice lasts for this visit */ }
  };
  // VC20: the layers stand at the bottom, so that they stay in place while the explanations above them come and go.
  const layers = items.filter(item => item.onToggle), explained = items.filter(item => !item.onToggle);
  const symbol = (mark: MapLegendItem['mark'], muted = false) => (
    <svg width={18} height={14} viewBox="0 0 18 14" aria-hidden="true" style={{ flexShrink: 0, opacity: muted ? 0.35 : 1 }}>
      {mark in STOCK_NAME ? <StockSymbol state={mark as keyof typeof STOCK_NAME} /> : <WorkSymbol state={mark as MapWorkState} />}
    </svg>
  );
  return (
    <Box data-map-legend="" sx={{ position: 'absolute', bottom: 12, left: 12, zIndex: 1, maxWidth: 'calc(100% - 80px)', pointerEvents: 'none', px: 1, py: 0.5,
      bgcolor: 'var(--bg)', border: '1px solid var(--rule)', borderRadius: '6px' }}>
      {shown && explained.length > 0 && (
        <Box component="ul" aria-label="Map legend" sx={{ listStyle: 'none', m: 0, p: 0, pt: 0.25, display: 'flex', flexDirection: 'column', gap: '3px' }}>
          {explained.map(({ mark, label }) => (
            <Box component="li" key={label} sx={{ display: 'flex', alignItems: 'center', gap: 0.75, fontSize: 11, lineHeight: '15px', color: 'var(--ink-2)' }}>
              {symbol(mark)}
              {label}
            </Box>
          ))}
        </Box>
      )}
      {layers.length > 0 && (
        <Box role="group" aria-label="Show on map" sx={{ display: 'flex', flexDirection: 'column' }}>
          {layers.map(({ mark, label, shown: on, onToggle }) => (
            <Box key={label} component="button" type="button" aria-pressed={on === true} onClick={onToggle} title={on ? `Hide: ${label}` : `Show: ${label}`}
              sx={{ pointerEvents: 'auto', font: 'inherit', fontSize: 11, fontWeight: 500, lineHeight: '15px', minHeight: 24, display: 'flex', alignItems: 'center', gap: 0.75, p: 0, textAlign: 'left',
                color: on ? 'var(--ink)' : 'var(--ink-3)', bgcolor: 'transparent', border: 0, borderRadius: '4px', cursor: 'pointer',
                '&:hover': { color: 'var(--ink)' }, '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '1px' } }}>
              {symbol(mark, !on)}
              <Box component="span" sx={{ flex: 1 }}>{label}</Box>
              <Box component="span" aria-hidden="true" sx={{ width: 12, height: 12, flexShrink: 0, borderRadius: '3px', border: '1px solid currentColor', fontSize: 9, lineHeight: '10px', textAlign: 'center' }}>{on ? '✓' : ''}</Box>
            </Box>
          ))}
          {offer && (
            <Box {...(offer.onOpen ? { component: 'button' as const, type: 'button' as const, onClick: offer.onOpen } : {})} data-map-offer="" title={offer.note}
              sx={{ pointerEvents: 'auto', font: 'inherit', fontSize: 11, fontWeight: 500, lineHeight: '15px', minHeight: 24, display: 'flex', alignItems: 'center', gap: 0.75, p: 0, textAlign: 'left',
                color: 'var(--ink-2)', bgcolor: 'transparent', border: 0, borderRadius: '4px', ...(offer.onOpen ? { cursor: 'pointer', '&:hover': { color: 'var(--ink)' } } : {}),
                '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '1px' } }}>
              {symbol('progress', true)}
              <Box component="span" sx={{ flex: 1 }}>{offer.label}</Box>
              <Box component="span" sx={{ color: 'var(--accent-text)' }}>{offer.plan}{offer.onOpen && <span aria-hidden="true"> →</span>}</Box>
            </Box>
          )}
        </Box>
      )}
      {labels && (
        <Box component="button" type="button" aria-pressed={labels.shown} onClick={labels.onToggle} title={labels.shown ? 'Names appear only where you point' : 'Show names wherever there is room'}
          sx={{ pointerEvents: 'auto', width: '100%', font: 'inherit', fontSize: 11, fontWeight: 500, lineHeight: '15px', minHeight: 24, display: 'flex', alignItems: 'center', gap: 0.75, p: 0, textAlign: 'left',
            color: labels.shown ? 'var(--ink)' : 'var(--ink-2)', bgcolor: 'transparent', border: 0, borderRadius: '4px', cursor: 'pointer',
            '&:hover': { color: 'var(--ink)' }, '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '1px' } }}>
          <Box component="span" sx={{ flex: 1 }}>Show labels</Box>
          <Box component="span" aria-hidden="true" sx={{ width: 12, height: 12, flexShrink: 0, borderRadius: '3px', border: '1px solid currentColor', fontSize: 9, lineHeight: '10px', textAlign: 'center' }}>{labels.shown ? '✓' : ''}</Box>
        </Box>
      )}
      {items.length > 0 && <Box component="button" type="button" aria-expanded={shown} aria-label={layers.length ? 'Explanations' : 'Legend'} onClick={toggle} title={`${shown ? 'Hide' : 'Show'} ${layers.length ? 'explanations' : 'legend'}`}
        sx={{ pointerEvents: 'auto', font: 'inherit', fontSize: 11, fontWeight: 500, lineHeight: '18px', minHeight: 24, color: 'var(--ink-2)', bgcolor: 'transparent', border: 0, p: 0, cursor: 'pointer',
          ...(layers.length ? { width: '100%', visibility: explained.length ? 'visible' : 'hidden' } : {}),
          '&:hover': { color: 'var(--ink)' }, '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '2px' } }}>
        {layers.length ? null : 'Legend '}<span aria-hidden="true">{shown ? '▾' : '▴'}</span>
      </Box>}
    </Box>
  );
}

/** One row beside the zoom controls, wrapping only where the map is narrow. Only its layer switches take clicks. */
function TopMapLegend({ items }: { items: readonly MapLegendItem[] }) {
  return (
    <Box component="ul" data-map-legend="" aria-label="Map legend" sx={{ position: 'absolute', top: { xs: 52, sm: 12 }, left: 12, zIndex: 1, pointerEvents: 'none',
      maxWidth: { xs: 'calc(100% - 24px)', sm: 'calc(100% - 200px)' }, display: 'flex', flexWrap: 'wrap', columnGap: 1.25, listStyle: 'none', m: 0, px: 1, py: 0.5,
      bgcolor: 'var(--bg)', border: '1px solid var(--rule)', borderRadius: '6px' }}>
      {items.map(({ mark, label, shown, onToggle }) => (
        <Box component="li" key={label} sx={{ fontSize: 11, lineHeight: '18px', color: 'var(--ink-2)', whiteSpace: 'nowrap' }}>
          {/* An entry with a layer switches it. Off it stays, dimmed; an entry without one cannot be turned off. */}
          <Box {...(onToggle ? { component: 'button' as const, type: 'button' as const, onClick: onToggle, 'aria-pressed': shown === true, title: shown ? `Hide: ${label}` : `Show: ${label}` } : {})}
            sx={{ display: 'flex', alignItems: 'center', gap: 0.5, ...(onToggle ? { pointerEvents: 'auto', font: 'inherit', color: 'inherit', bgcolor: 'transparent', border: 0, p: 0,
              minHeight: { xs: 32, sm: 24 }, borderRadius: '4px', cursor: 'pointer', opacity: shown ? 1 : 0.55, '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '1px' } } : {}) }}>
            <svg width={18} height={14} viewBox="0 0 18 14" aria-hidden="true" style={{ flexShrink: 0 }}>
              {mark in STOCK_NAME ? <StockSymbol state={mark as keyof typeof STOCK_NAME} /> : <WorkSymbol state={mark as MapWorkState} />}
            </svg>
            {label}
          </Box>
        </Box>
      ))}
    </Box>
  );
}

function OperationalBadge({
  pt,
  zoom,
  label,
  ariaLabel,
  fill,
  strong,
  symbol,
  compact,
}: {
  pt: ScreenPoint;
  zoom: number;
  label: string;
  ariaLabel: string;
  fill: string;
  symbol?: string;
  /** Slightly stronger visual weight — used for the critical state only. */
  strong?: boolean;
  /** MAP-01: on a crowded floor the symbol alone stays; the full wording remains its name and tooltip. */
  compact?: boolean;
}) {
  // One sizing rule driven by label length and readable screen size — not a
  // per-station-id special case, so "20 ready" stays compact while
  // "8 blocked orders" gets the width it needs. Still one line, still the same
  // semantic fill token, still anchored above the object.
  const { scale, w, h } = operationalBadgeSize(label, symbol, zoom, compact);
  const fontSize = Math.round(BADGE_FONT * scale);
  return (
    <g role="img" aria-label={ariaLabel} data-compact={compact ? 'true' : undefined} style={{ pointerEvents: 'none' }}>
      <title>{ariaLabel}</title>
      <rect
        x={pt.sx - w / 2}
        y={pt.sy - h / 2}
        width={w}
        height={h}
        rx={2.5 * scale}
        fill={fill}
        opacity={strong ? 1 : 0.9}
      />
      {!compact && <text
        x={pt.sx + (symbol ? BADGE_FONT * 0.5 * scale : 0)}
        y={pt.sy}
        textAnchor="middle"
        dominantBaseline="central"
        fontSize={fontSize}
        fontWeight="700"
        fill="var(--bg)"
      >
        {label}
      </text>}
      {symbol && <text aria-hidden="true" x={compact ? pt.sx : pt.sx - w / 2 + BADGE_PAD * scale} y={pt.sy} textAnchor={compact ? 'middle' : 'start'}
        dominantBaseline="central" fontSize={fontSize} fontWeight="700" fill="var(--bg)">{symbol}</text>}
    </g>
  );
}

/** How far the plate of a stage stands above its block, in metres. */
const STAGE_PLATE_LIFT = 1.1;
const BADGE_FONT = 7, BADGE_PAD = 5, BADGE_HEIGHT = 12;
function operationalBadgeSize(label: string, symbol: string | undefined, zoom: number, compact?: boolean) {
  const scale = readableScale(zoom, BADGE_FONT);
  const visible = symbol ? `${symbol} ${label}` : label;
  const w = compact ? BADGE_HEIGHT * 1.25 : Math.max(20, measureLabelPlateWidth(visible, BADGE_FONT) + BADGE_PAD * 2);
  return { scale, w: w * scale, h: BADGE_HEIGHT * scale };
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
  pinnedAction?: { label: string; onClick: () => void; /** Leads to the same full list as `onViewAllProducts`, so only one of them is shown. */ opensDetail?: boolean } | null;
  /** Opens the full stock list of a location when its card has no room for every row. Without it the rows scroll. */
  onViewAllProducts?: (locationCode: string) => void;
  /**
   * What is recorded at each exact address, levels included. An absent address is unknown and drawn closed. Without this
   * prop the map is purely structural: Layout, execution screens and blind counts never say anything about stock.
   */
  stockByLocation?: Readonly<Record<string, MapStockState>>;
  /** What each exact address needs, levels included. It takes the place of the problem count and outline of the location. */
  workStateByLocation?: Readonly<Record<string, MapWorkState>>;
  /** Overview only (P5-15): the edge of waiting work and of problems pulses. Everywhere else work keeps its colours and is still. */
  livePulses?: boolean;
  /** With `livePulses`, addresses whose work has just arisen: their mark pulses briefly. The caller decides what is new, and drops it again. */
  newWorkCodes?: ReadonlySet<string>;
  /** What the colours on this map mean. The reader can hide it; the choice is kept for every map. */
  legend?: readonly MapLegendItem[];
  /** One line among the layer controls naming what a higher plan adds to this map. */
  legendOffer?: MapLegendOffer;
  /** 'top' is a row of explanations at the upper left, clear of the zoom controls. The host then owns the layer controls. */
  legendPlacement?: 'top';
  /** Given, the host decides whether names show and offers that control itself. */
  labelsShown?: boolean;
  /** Leaves recorded stock out of the drawing. Names keep the places they have with it, so hiding stock moves nothing. */
  hideStock?: boolean;
  /** UX-C14/C15 — activate a pinned-card product match (exact variant). */
  onInspectProduct?: (variantId: string) => void;
  /** Optional pinned card width in pixels; hover and default pinned width stay 228. */
  pinnedPulseWidth?: number;
  /** Called when the pinned pulse close control clears selection. */
  onPinnedClose?: () => void;
  /** Notices and the card of a location share the free corner at the lower right instead of lying beside what they are about. */
  detailsInCorner?: boolean;
  /** What a selected notice opens in that corner, in place of a card. */
  noticePanel?: React.ReactNode;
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
   * MAP-02 10.6: no location has a permanent name, at any zoom. Pointing, focus, selection and search name it, and the map
   * offers "Show labels", which is off at first and remembered. For the Overview and Floor Planning maps only.
   */
  contextualNames?: boolean;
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
  /** No effect: the map no longer colours locations by quantity (MAP-05 R5). Accepted until its callers stop passing it. */
  occupancyPresentation?: 'neutral';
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
  /**
   * Stages that can stand beside the floor in any view of this page. They stand along its two far edges, and their place is
   * always kept free, whatever their count, so that none is cut off and another view never moves the map. Replaces `apronReserveRatio`.
   */
  reservedStations?: readonly SyntheticStation[];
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

  /**
   * MAP-02 N1 to N4 (Floor Planning): the fitted view is the smallest one and stays whole; closer in, the middle of the
   * canvas always shows floor. Other maps keep their own framing.
   */
  constrainedNavigation?: boolean;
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
   * Deliberately separate from `showLegend`, which controls the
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
   * (replaces the old static FACES legend). 'stockout'/'empty'
   * show their single focusFill color; 'none' or omitted renders no legend.
   * Colors are pulled from the same rgba(var(--zone-x,...)) strings used
   * in IsometricBox's actual paint logic so this can't drift from the
   * real render.
   */
  overlay?: 'stockout' | 'empty' | 'none';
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
  /**
   * UX-COMPLIANCE-02: where given, the camera controls are drawn there (a host toolbar) instead of over the map.
   * Hosts pass it below `lg`, where 44px buttons would cover bins.
   */
  cameraHost?: HTMLElement | null;
}
export function IsometricCanvas(props: IsometricCanvasProps) {
  const {
    zones: allZones,
    onSelect,
    onZoneClick,
    selectedLocationCode,
    onStationSelect,
    selectedStationId,
    pinnedAction,
    onViewAllProducts,
    stockByLocation: recordedStock,
    hideStock,
    workStateByLocation,
    newWorkCodes,
    livePulses = false,
    legend,
    legendOffer,
    legendPlacement,
    labelsShown: hostLabelsShown,
    onInspectProduct,
    pinnedPulseWidth,
    onPinnedClose,
    detailsInCorner = false,
    noticePanel,
    inspectableLocationCodes,
    filteredCodes, 
    highlightZoneTypes,
    enableHoverFocus = false,
    contextualNames = false,
    locationPulseByCode,
    stationPulseById,
    focusedBins,
    searchMatchCodes,
    focusTone,
    focusDimOpacity = 0.25,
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
    constrainedNavigation = false,
    fitPadding = constrainedNavigation ? 0.92 : 0.68,
    minDestinationWidth,
    fitPhysicalFloorFirst = false,
    apronReserveRatio = 0.22,
    reservedStations,
    showLegend = true,
    showControls = true,
    cameraHost,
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
  } = props;
  // UX-C13 — honour prefers-reduced-motion for the search pulse.
  const [reduceMotion] = useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const svgRef = useRef<SVGSVGElement>(null);
  /** Work without a place in the warehouse, shown in the corner. */
  // `hideStock` removes the stock symbols only: what is recorded still shapes the shelves, their marks and the legend.
  const stockByLocation = recordedStock;
  // A corner notice with words of its own also stands without a count, for a number that is not known.
  const notices = (stations ?? []).filter(s => s.placement === 'corner' ? s.count > 0 || s.notice : s.notice && s.count > 0)
    .map(s => ({ ...s, look: s.quiet ? 'default' : s.tone === 'critical' ? 'critical' : s.notice ? 'progress' : 'default', ink: s.quiet ? 'var(--ink-3)' : s.tone === 'critical' ? 'var(--critical-ink)' : s.notice ? WORK_HIGHLIGHT.progress.color : 'var(--ink-3)' }));
  const [zoom, setZoom]         = useState(initialZoom);
  const [offset, setOffset]     = useState(initialOffset);
  const [selected, setSelected] = useState<string | null>(null);
  const [cornerZone, setCornerZone] = useState<HTMLElement | null>(null);
  const detailZone = detailsInCorner ? cornerZone : undefined;
  const [selectedStation, setSelectedStation] = useState<string | null>(null);
  const [ownLabelsShown, setLabelsShown] = useState(() => { try { return contextualNames && localStorage.getItem(LABELS_PREFERENCE) === 'on'; } catch { return false; } });
  const labelsShown = hostLabelsShown ?? ownLabelsShown;
  const toggleLabels = () => {
    setLabelsShown(!labelsShown);
    try { localStorage.setItem(LABELS_PREFERENCE, labelsShown ? 'off' : 'on'); } catch { /* the choice lasts for this visit */ }
  };
  const [hovered, setHovered]   = useState<string | null>(null);
  const [hoveredLevel, setHoveredLevel] = useState<string | null>(null);
  /** The location or exact level that the keyboard is on. A selection has no outline, so this ring is never taken for one. */
  const [keyboardCode, setKeyboardCode] = useState<string | null>(null);
  const [hoveredStationId, setHoveredStationId] = useState<string | null>(null);
  // OV-HOVER-02: projected anchor of the hovered object in SVG user units.
  // Captured at hover time because the plate is an HTML sibling of the <svg>
  // and cannot reach into the scene graph. offset is added at render.
  const [hoverAnchor, setHoverAnchor] = useState<{ x: number; y: number; leftX: number } | null>(null);
  const hoverKey = hovered != null ? `location:${hovered}` : hoveredStationId != null ? `station:${hoveredStationId}` : null;
  const [settledHoverKey, setSettledHoverKey] = useState<string | null>(null);
  const hoverSettled = hoverKey != null && settledHoverKey === hoverKey;
  useEffect(() => {
    if (hoverKey == null) { setSettledHoverKey(null); return undefined; }
    const timer = setTimeout(() => setSettledHoverKey(hoverKey), HOVER_INTENT_MS);
    return () => clearTimeout(timer);
  }, [hoverKey]);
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
  const zones = useMemo(() => mapObjects(allZones).map(projectWarehouseRoot), [allZones]);
  // MI-D13: addressable levels come only from persisted child locations.
  const levelIndex = useMemo(() => rackLevelIndex(allZones.filter(zone => zone.active !== false)), [allZones]);
  const levelsIn = (zone: WarehouseZone) => levelsOf(zone, (levelIndex.get(zone.location_code)?.length ?? 0) > 0);
  const kindIn = (zone: WarehouseZone) => kindOf(zone, (levelIndex.get(zone.location_code)?.length ?? 0) > 0);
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
  const isFrame = (z: WarehouseZone) => z.type === 'warehouse' || z.type === 'lane' || (z.type === 'shelf' && !levelIndex.has(z.location_code));
  // The whole layout, whatever a filter hides. The camera and the stages beside the floor follow only this (P6-4).
  const placedZones = useMemo(() => zones.filter(z => z.position_x != null && z.position_y != null), [zones]);
  // A layer goes by the type of a location, also for a shelf that stands.
  const positionedZones = useMemo(() => placedZones.filter(z =>
    (filteredCodes == null || filteredCodes.has(z.location_code)) &&
    (z.type === 'shelf' || isFrame(z) ? showFloor : showBins)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ), [placedZones, levelIndex, filteredCodes, showFloor, showBins]);
  // Floor areas first, then everything standing on them, back to front. The same order holds in both views.
  const painted = useMemo(() => {
    const areaOrder = { warehouse: 0, lane: 1, shelf: 2 } as Record<string, number>;
    return [
      ...positionedZones.filter(isFrame).sort((a, b) => areaOrder[a.type] - areaOrder[b.type]),
      ...paintOrder(positionedZones.filter(z => !isFrame(z)), footprintOf),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [positionedZones, levelIndex]);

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

    const candidates = wallsByDistance(z);
    return !candidates || candidates[1].d - candidates[0].d < DOCK_BAY_AMBIGUITY
      ? null
      : candidates[0].side;
  };
  /** Which way goods move where no opening is drawn, also where the merchant chose none: across the nearest wall. A direction only, never a door. */
  const dockFlowFor = (z: WarehouseZone): DockBay | null => kindIn(z) === 'dock' && !dockBayFor(z) ? wallsByDistance(z)?.[0].side ?? null : null;
  function wallsByDistance(z: WarehouseZone) {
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

    return sides.sort((a, b) => a.d - b.d);
  }

  // OV-HOVER-01: rendered bins and explicitly opted-in shelves may own hover focus.
  // This prevents stale hover state from dimming the map after filters/layout change.
  const activeHoveredCode =
    enableHoverFocus &&
    hovered != null &&
    isInspectableLocation(hovered) &&
    positionedZones.some(
      z => (!isFrame(z) || (isAreaZone(z) && inspectableLocationCodes?.has(z.location_code))) && z.location_code === hovered
    )
      ? hovered
      : null;

  // OV-HOVER-02: a physical bin outranks a rail block; only one plate at a time.
  const hoverPulse: LocationPulse | null =
    !hoverSettled
      ? null
      : activeHoveredCode != null
      ? (hoveredLevel != null && rackLevelHostOf(hoveredLevel, levelIndex) === activeHoveredCode && isInspectableLocation(hoveredLevel)
          ? locationPulseByCode?.[hoveredLevel] : undefined) ?? locationPulseByCode?.[activeHoveredCode] ?? null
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

  // FP-LEGEND1: mirrors IsometricBox's focusFill thresholds
  // exactly — same zoneRGBVar keys, same alpha values — so the legend
  // can never show a color that doesn't match what's actually painted.
    const legendItems = (() => {
    if (overlay === 'stockout') {
      return [{ label: 'At risk · ≤3 units', rgba: `rgba(${zoneRGBVar('quarantine')},0.72)` }];
    }
    if (overlay === 'empty') {
      return [{ label: 'Empty', rgba: 'rgba(100,116,139,0.55)' }];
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
    if (placedZones.length === 0) return null;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const z of placedZones) {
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
  }, [placedZones]);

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
  const placeStations = (list: readonly SyntheticStation[] | undefined) => {
    if (!list || !worldBounds) return [];
    const { minX, maxX, minY, maxY } = worldBounds;
    const vMax = maxX - minY;                       // slab's rightmost screen edge
    const vMin = minX - maxY;                       // slab's leftmost screen edge
    const uMid = (minX + minY + maxX + maxY) / 2;   // slab's vertical screen centre

    const GUTTER = 2.0;          // world-diagonal metres of clear space from the slab
    const RANK_GAP = 0.6;        // OV-40: clear space between blocks on one rail
    const DEF_TW = 1.5, DEF_TD = 0.75;
    const MAX_BAR_H = 2.5;

    return list
      // OV-40: a block with nothing in it is not information. Zero-count
      // stages are omitted entirely rather than rendered as an empty volume,
      // so the rail only ever shows stages that have work in them.
      .filter(s => (s.count > 0 || list === reservedStations) && s.placement !== 'corner')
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

        // VC19: with room kept for the stages, they stand along the two far edges of the floor, where the canvas is empty
        // anyway. Beyond its left and right corners they would make the floor smaller, or be cut off.
        const along = (rank - 1) * 4.4;
        const beside = !reservedStations ? null : station.side === 'inbound'
          ? { wx: minX + (maxX - minX) * 0.55 + along, wy: minY - 3 - td }
          : { wx: minX - 2.4 - tw, wy: minY + (maxY - minY) * 0.4 + along };

        // OV-40: one stage, one quantity, one height. The urgent sub-bar and
        // its stackTotal/clampedUrgent arithmetic (OV-13/15/18/39) are gone —
        // they existed only to pack two stages into one volume.
        const totalBarH = Math.min(MAX_BAR_H, 0.4 + station.count * 0.06);

        return {
          station,
          wx: beside?.wx ?? (u0 + v0) / 2,
          wy: beside?.wy ?? (u0 - v0) / 2,
          tw, td, totalBarH: list === reservedStations ? MAX_BAR_H : totalBarH,
        };
      });
  };
  const nothingShown = positionedZones.length === 0;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stationPlacements = useMemo(() => nothingShown ? [] : placeStations(stations), [stations, worldBounds, flipped, nothingShown]);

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
  const zoneSig = placedZones
    .map(z => `${z.location_code}:${z.position_x},${z.position_y},${z.width},${z.depth},${z.rack_levels ?? ''}${isFrame(z) ? '' : ',stands'}`)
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
      const contained = placedZones.filter(z => z.type !== 'warehouse' && z.position_x != null && z.position_y != null
        && Number(z.position_x) >= Number(root.position_x) && Number(z.position_y) >= Number(root.position_y)
        && Number(z.position_x) + Number(z.width ?? DEFAULT_COMPONENT_FOOTPRINT.width) <= Number(root.position_x) + Number(root.width)
        && Number(z.position_y) + Number(z.depth ?? DEFAULT_COMPONENT_FOOTPRINT.depth) <= Number(root.position_y) + Number(root.depth));
      return projectedGeometryBounds([root, ...contained], flipped, isFrame);
    }
    return projectedGeometryBounds(placedZones, flipped, isFrame)
      ?? boundsOfPoints([[0, 0], [20, 0], [20, 15], [0, 15]].map(([x, y]) => project(x, y, 0, 1, flipped)));
    // Signatures deliberately exclude occupancy and other operational overlays.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rootViewportSignature, zoneSig, flipped]);
  const boundsOfStations = (placements: typeof stationPlacements) => {
    const points: { sx: number; sy: number }[] = [];
    for (const p of placements) {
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
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stationViewportBounds = useMemo(() => boundsOfStations(stationPlacements), [stationSig, flipped]);
  const reservedSig = reservedStations?.map(s => `${s.id}:${s.label}:${s.side}:${s.rank}:${s.placement}:${s.footprint?.tw},${s.footprint?.td}`).join('|');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const reservedBounds = useMemo(() => boundsOfStations(placeStations(reservedStations)), [reservedSig, rootViewportSignature, zoneSig, flipped]);
  const navigationBounds = useMemo(() => unionViewportBounds(physicalViewportBounds,
    projectedGeometryBounds(placedZones, flipped, isFrame), stationViewportBounds),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [physicalViewportBounds, zoneSig, flipped, stationViewportBounds]);
  bboxRef.current = navigationBounds;
  const approvedFitBounds = useMemo(() => fitPhysicalFloorFirst ? unionViewportBounds(physicalViewportBounds, reservedBounds)
    : unionViewportBounds(physicalViewportBounds, stationViewportBounds),
    [fitPhysicalFloorFirst, physicalViewportBounds, stationViewportBounds, reservedBounds]);
  const destinationCode = minDestinationWidth ? destinationHighlight?.locationCode : undefined;
  const destinationBounds = useMemo(() => {
    if (!destinationCode) return null;
    const shown = [destinationCode, rackLevelHostOf(destinationCode, levelIndex)];
    return projectedGeometryBounds(placedZones.filter(z => shown.includes(z.location_code)), flipped, isFrame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [destinationCode, levelIndex, zoneSig, flipped]);
  function fittedViewport(canvas: { w: number; h: number }) {
    const floor = fitViewport(approvedFitBounds, canvas, 2.5, fitPadding, fitPhysicalFloorFirst && !reservedStations ? apronReserveRatio : 0);
    if (!floor || !destinationBounds || !minDestinationWidth) return floor;
    const width = destinationBounds.maxX - destinationBounds.minX;
    if (width * floor.zoom >= minDestinationWidth) return floor;
    // Room is kept above the target for its name.
    const near = fitViewport(destinationBounds, { w: canvas.w, h: Math.max(canvas.h / 2, canvas.h - CALLOUT_SPACE) }, Math.min(2.5, minDestinationWidth / width), 1);
    if (!near) return near;
    const centred = canvas.h / 2 - ((destinationBounds.minY + destinationBounds.maxY) * near.zoom) / 2;
    const offset = { x: near.offset.x, y: Math.max(centred, CALLOUT_SPACE - destinationBounds.minY * near.zoom) };
    return { zoom: near.zoom, offset: clampViewportOffset(offset, near.zoom, navigationBounds, canvas, 80) };
  }

  function handleSelect(code: string, anchor?: { x: number; y: number; leftX: number }) {
    onZoneClick?.(code);
    if (!isInspectableLocation(code)) return;
    if (!locationPulseByCode?.[code] && zones.some(z => z.location_code === code && z.type === 'warehouse')) return;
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
    // Nothing stays hovered behind a dismissed card.
    setHovered(null);
    setHoveredLevel(null);
    setHoveredStationId(null);
    setHoverAnchor(null);
    setSelected(null);
    setSelectedStation(null);
    setPinnedAnchor(null);
    onSelect?.(null);
    onStationSelect?.(null);
    onPinnedClose?.();
  }

  const clearPinnedRef = useRef(clearPinnedPulse);
  clearPinnedRef.current = clearPinnedPulse;
  // Also where the page shows the details beside the map instead of in a card.
  const dismissable = enableHoverFocus && (isPinnedPulse || activeSelectedLocation != null);
  useEffect(() => {
    if (!dismissable) return undefined;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // Escape in a field, a menu or a dialog belongs to it.
      if (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable="true"],[role="dialog"],[role="menu"],[role="listbox"]')) return;
      clearPinnedRef.current();
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, [dismissable]);

  const pressRef = useRef<{ x: number; y: number } | null>(null);
  function onCanvasClick(event: React.MouseEvent) {
    const press = pressRef.current;
    if (!dismissable || (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 4)) return;
    const target = event.target as Element;
    const location = target.closest('[data-location-code]');
    if (target.closest('[data-map-labels],[data-station],[data-target-reach]')
      || (location && location.getAttribute('data-structure') !== 'floor')) return;
    clearPinnedPulse();
  }

  function applyViewport(viewport: { zoom: number; offset: { x: number; y: number } }) {
    zoomRef.current = viewport.zoom; offsetRef.current = viewport.offset;
    setZoom(viewport.zoom); setOffset(viewport.offset);
  }
  /** The fitted view when `z` is not closer than it (N2, N3), otherwise null. */
  function firstViewFor(z: number) {
    const first = constrainedNavigation ? fittedViewport(sizeRef.current) : null;
    return first && z <= first.zoom * 1.0001 ? first : null;
  }
  function clampOffset(x: number, y: number, z: number) {
    if (!constrainedNavigation) return clampViewportOffset({ x, y }, z, bboxRef.current, sizeRef.current, 80);
    const first = firstViewFor(z);
    if (first) return first.offset;
    // N2: the point of the floor in the middle of the canvas stays on the floor.
    const middle = { sx: sizeRef.current.w / 2, sy: sizeRef.current.h / 2 };
    const at = unprojectFloor({ sx: middle.sx - x, sy: middle.sy - y }, z, flipped);
    const root = zones.filter(zone => zone.type === 'warehouse');
    const own = root.length === 1 && Number(root[0].width) > 0 && Number(root[0].depth) > 0 ? root[0] : null;
    const area = own ? { minX: Number(own.position_x ?? 0), minY: Number(own.position_y ?? 0), maxX: Number(own.position_x ?? 0) + Number(own.width), maxY: Number(own.position_y ?? 0) + Number(own.depth) }
      : worldBounds ?? { minX: 0, minY: 0, maxX: 20, maxY: 15 };
    const kept = { x: Math.min(area.maxX, Math.max(area.minX, at.x)), y: Math.min(area.maxY, Math.max(area.minY, at.y)) };
    if (kept.x === at.x && kept.y === at.y) return { x, y };
    const point = project(kept.x, kept.y, 0, z, flipped);
    return { x: middle.sx - point.sx, y: middle.sy - point.sy };
  }
  const clampOffsetRef = useRef(clampOffset);
  clampOffsetRef.current = clampOffset;
  const firstViewForRef = useRef(firstViewFor);
  firstViewForRef.current = firstViewFor;
  function resetViewport() {
    automaticViewportRef.current = true; manuallyNavigatedRef.current = false;
    const viewport = fittedViewport(sizeRef.current);
    if (viewport) applyViewport(viewport);
  }
  /** N3: steps of equal feel on every floor, ending exactly at the fitted view. */
  function zoomStep(closer: boolean) {
    if (!constrainedNavigation) { zoomFromCenter(closer ? 0.15 : -0.15); return; }
    const zoom = Math.min(2.5, zoomRef.current * (closer ? 1.25 : 0.8));
    if (firstViewFor(zoom)) { resetViewport(); return; }
    automaticViewportRef.current = false; manuallyNavigatedRef.current = true;
    const ratio = zoom / zoomRef.current, { w, h } = sizeRef.current;
    applyViewport({ zoom, offset: clampOffset(w / 2 - (w / 2 - offsetRef.current.x) * ratio, h / 2 - (h / 2 - offsetRef.current.y) * ratio, zoom) });
  }
  function zoomFromCenter(delta: number) {
    automaticViewportRef.current = false; manuallyNavigatedRef.current = true;
    applyViewport(zoomViewportAtCenter({ zoom: zoomRef.current, offset: offsetRef.current }, delta,
      sizeRef.current, physicalViewportBounds, 0.3, 2.5, 80));
  }

  function onCanvasMouseDown(e: React.MouseEvent) {
    pressRef.current = { x: e.clientX, y: e.clientY };
    if (disablePanRef.current) return;
    panRef.current = { startX: e.clientX, startY: e.clientY, startOX: offset.x, startOY: offset.y };
  }

  useEffect(() => {
    function onMouseMove(e: MouseEvent) {
      if (disablePanRef.current || !panRef.current) return;
      const rawX = panRef.current.startOX + (e.clientX - panRef.current.startX);
      const rawY = panRef.current.startOY + (e.clientY - panRef.current.startY);
      if (rawX === offsetRef.current.x && rawY === offsetRef.current.y) return;
      const next = clampOffsetRef.current(rawX, rawY, zoomRef.current);
      if (next.x !== offsetRef.current.x || next.y !== offsetRef.current.y) {
        automaticViewportRef.current = false; manuallyNavigatedRef.current = true;
        offsetRef.current = next;
        setOffset(next);
      }
    }
    function onMouseUp() { panRef.current = null; }
    function onWheel(e: WheelEvent) {
      if (disablePanRef.current) return;
      if (firstViewForRef.current(zoomRef.current)) return; // N2: nothing to move, so the page may scroll
      e.preventDefault();
      automaticViewportRef.current = false; manuallyNavigatedRef.current = true;
      setOffset(prev => {
        const rawX = prev.x - (e.shiftKey ? e.deltaY : e.deltaX) * 0.8;
        const rawY = prev.y - (e.shiftKey ? 0 : e.deltaY) * 0.8;
        return clampOffsetRef.current(rawX, rawY, zoomRef.current);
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

  // MAP-05 N1/N4: the first painted view is already the fitted one. The observer below reports only after a frame, so
  // without this the canvas first shows an unfitted default that Reset does not return to.
  useLayoutEffect(() => {
    const box = svgRef.current?.parentElement;
    if (box?.clientWidth && box.clientHeight) setSize({ w: Math.round(box.clientWidth), h: Math.round(box.clientHeight) });
  }, []);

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
      const kept = preserveViewport({ zoom: zoomRef.current, offset: offsetRef.current }, previousViewportSize.current, size, navigationBounds, 80);
      if (!constrainedNavigation) applyViewport(kept);
      else if (firstViewFor(kept.zoom)) resetViewport();
      else applyViewport({ zoom: kept.zoom, offset: clampOffset(kept.offset.x, kept.offset.y, kept.zoom) });
    }
    previousViewportSize.current = size;
    // Camera refs are the current state; operational rerenders must not refit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size.w, size.h, approvedFitBounds, destinationBounds, minDestinationWidth, navigationBounds, fitPadding, apronReserveRatio, fitPhysicalFloorFirst, autoFit, disablePan]);

  /** Where a location's name belongs, before anything has to make room. */
  const nameSpot = (zone: WarehouseZone) => {
    const code = zone.location_code, kind = kindIn(zone), { x, y, w, d } = footprintOf(zone);
    const secondary = kind === 'rack' || kind === 'bin', bay = kind === 'dock' ? dockBayFor(zone) : null, side = bay ?? dockFlowFor(zone);
    const point = (u: number, v: number, z: number) => project(x + w * u, y + d * v, z, zoom, flipped);
    // An area is named at its near corner, where nothing stands on its name.
    const corner = point(1, 1, 0);
    const at = kind === 'area' ? { sx: corner.sx, sy: corner.sy - 13 * Math.max(1, zoom * 0.8) }
      : point(kind === 'rack' ? 0.38 : kind === 'bench' ? (zone.zone_type === 'pack' ? 0.34 : 0.5) : side === 'east' ? (bay ? 0.3 : 0.24) : side === 'west' ? (bay ? 0.7 : 0.76) : side ? 0.62 : 0.5,
        side === 'south' ? (bay ? 0.3 : 0.24) : side === 'north' ? (bay ? 0.7 : 0.76) : side ? 0.62 : kind === 'bench' && zone.zone_type === 'pack' ? 0.62 : 0.5, surfaceHeight(kind, levelsIn(zone)));
    const size = secondary ? Math.max(10, Math.min(11, 6.8 * zoom)) : Math.max(10, Math.min(12, 7.6 * zoom)), width = code.length * size * 0.61 + 2;
    // An inspected map shows what is inside a structure, so the name stands in front of it, and that of an aisle past its end.
    if (enableHoverFocus && kind !== 'floor') {
      if (kind === 'area') {
        const alongX = w >= d, end = alongX ? project(x + w + 0.25, y + d / 2 + 0.2, 0, zoom, flipped) : project(x + w / 2 + 0.2, y + d + 0.25, 0, zoom, flipped);
        return { at: { sx: end.sx + (alongX !== flipped ? 1 : -1) * width / 2, sy: end.sy }, size, width, secondary, roomy: true };
      }
      // A rack is named on its own top shelf, the one part of it that the row in front never covers. Stock there keeps its
      // place, and the name hangs just below the shelf.
      if (kind === 'rack') {
        const levels = levelsIn(zone), top = surfaceHeight(kind, levels), taken = levelIndex.get(code)?.some(l => l.level === levels && recordedStock?.[l.code] === 'stocked');
        const middle = point(0.5, 0.5, top);
        return { at: taken ? { sx: middle.sx, sy: point(1, 1, top).sy + size * 0.8 } : middle, size, width, secondary, roomy: ((w + d) * TILE_W * zoom) / 2 >= width * 1.5 };
      }
      const foot = project(x + w / 2, y + d + (secondary ? 0.36 : 0.1), 0, zoom, flipped);
      return { at: { sx: foot.sx, sy: foot.sy + (secondary ? size * 0.3 : size) }, size, width, secondary, roomy: ((w + d) * TILE_W * zoom) / 2 >= width * 1.5 };
    }
    return { at, size, width, secondary, roomy: ((w + d) * TILE_W * zoom) / 2 >= width * 1.5 };
  };
  // Pick locations are many and close together. Where their names have no room they appear only for the location that is pointed
  // at, focused, selected or found. A map that guides a task passes a destination, or null while it has none, and keeps them.
  const namesOnDemand = enableHoverFocus && destinationHighlight === undefined;
  const isNamedOnDemand = (zone: WarehouseZone, spot: { secondary: boolean; roomy: boolean }) => namesOnDemand
    && (contextualNames ? !labelsShown : zone.zone_type === 'pick' && spot.secondary && !spot.roomy);
  // The ground around the standing objects changes with the floor only, and their outlines also with the camera. Pointing,
  // selecting and new work use them again.
  const corner = (x: number, y: number, z: number): [number, number] => { const p = project(x, y, z, zoom, flipped); return [p.sx, p.sy]; };
  const flatOutline = ({ x, y, w, d }: Pick<Solid, 'x' | 'y' | 'w' | 'd'>, z: number) => [corner(x, y, z), corner(x + w, y, z), corner(x + w, y + d, z), corner(x, y + d, z)];
  const outlineOf = ({ x, y, w, d, z1 }: Solid) => [corner(x, y, z1), corner(x + w, y, z1), corner(x + w, y, 0), corner(x + w, y + d, 0), corner(x, y + d, 0), corner(x, y + d, z1)];
  const standing = useMemo(() => {
    const solids = new Map(painted.filter(z => !isFrame(z)).map(z => [z.location_code, { ...footprintOf(z), z1: structureHeight(kindIn(z), levelsIn(z)) } as Solid]));
    const all = [...solids.values()], grounds = new Map<string, ReturnType<typeof groundAround>>();
    return {
      solids,
      groundOf: (code: string) => {
        const known = grounds.get(code) ?? groundAround(solids.get(code)!, all);
        grounds.set(code, known);
        return known;
      },
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [painted, levelIndex]);
  const standingObstacles = useMemo(() => !namesOnDemand ? [] : [...standing.solids].map(([owner, solid], order) => boxObstacle({ owner, order, corners: outlineOf(solid), cover: flatOutline(solid, solid.z1) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [standing, zoom, flipped, namesOnDemand]);
  // Storage names share one density, decided for the floor as a whole, so equal locations are named alike: all of them, all
  // of them smaller, or, only where they cannot all fit, an even selection. Pointing or selecting never changes it.
  const nameDensity = useMemo((): 'full' | 'small' | 'thinned' => {
    const spots = painted.filter(z => z.type !== 'warehouse').map(z => ({ id: z.location_code, zone: z, ...nameSpot(z) })).filter(l => !isNamedOnDemand(l.zone, l)).sort((a, b) => Number(a.secondary) - Number(b.secondary));
    if (!spots.some(l => l.secondary)) return 'full';
    const fits = (small: boolean) => placeMapLabels(spots.map((l): MapLabel => ({ id: l.id, x: l.at.sx, y: l.at.sy, near: l.secondary,
      w: small && l.secondary ? l.id.length * SMALL_NAME * 0.61 + 1 : l.width, h: small && l.secondary ? SMALL_NAME : l.size })), true).size > 0;
    return fits(false) ? 'full' : fits(true) ? 'small' : 'thinned';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [painted, levelIndex, zoom, flipped, recordedStock, namesOnDemand, contextualNames, labelsShown]);

  // The legend explains only what is on the map now.
  const present = new Set<MapLegendItem['mark']>([...Object.values(workStateByLocation ?? {}), ...Object.values(stockByLocation ?? {})]);
  if (stockByLocation && legend?.some(item => item.mark === 'unknown') && painted.some(z => (kindIn(z) === 'rack' || kindIn(z) === 'bin')
    && (levelIndex.get(z.location_code)?.length ? levelIndex.get(z.location_code)!.map(l => l.code) : [z.location_code]).some(code => !stockByLocation[code]))) present.add('unknown');
  const legendHere = legend?.filter(item => item.onToggle || present.has(item.mark));

  // The tag of the inspected location stands above it. Where the map ends there, it moves beside it, and never leaves the map.
  // Null while it fits, so that moving the camera does not draw the scene again.
  const tagSpotKey = (() => {
    if (!enableHoverFocus || activeSelectedLocation == null || size.w <= 0 || size.h <= 0) return '';
    const host = rackLevelHostOf(activeSelectedLocation, levelIndex) ?? activeSelectedLocation, zone = painted.find(z => z.location_code === host);
    if (!zone) return '';
    const { x, y, w, d } = footprintOf(zone), top = structureHeight(kindIn(zone), levelsIn(zone)), at = project(x + w / 2, y + d / 2, top, zoom, flipped);
    const tw = activeSelectedLocation.length * 12 * 0.61 + 16, th = 22, above = at.sy - th / 2 - 13 * Math.max(1, zoom * 0.8);
    const within = (px: number, py: number) => px - tw / 2 + offset.x >= 4 && px + tw / 2 + offset.x <= size.w - 4 && py - th / 2 + offset.y >= 4 && py + th / 2 + offset.y <= size.h - 4;
    const ends = [project(x + w, y, top, zoom, flipped).sx, project(x, y + d, top, zoom, flipped).sx], right = Math.max(...ends), left = Math.min(...ends);
    // Off the screen altogether: the merchant moved the map away from it.
    if (at.sx + offset.x < 0 || at.sx + offset.x > size.w || at.sy + offset.y < -th || at.sy + offset.y > size.h || within(at.sx, above)) return '';
    const spots = [[left - tw / 2 - 8, at.sy], [right + tw / 2 + (levelIndex.get(host)?.length ? 40 : 8), at.sy]];
    const spot = spots.find(([px, py]) => within(px, py)) ?? [Math.max(4 + tw / 2 - offset.x, Math.min(at.sx, size.w - 4 - tw / 2 - offset.x)), Math.max(4 + th / 2 - offset.y, Math.min(above, size.h - 4 - th / 2 - offset.y))];
    return spot.map(n => n.toFixed(1)).join(' ');
  })();

  // P5-4, P5-10: access space lies on the floor, under everything that stands there. Kept apart from the scene, so hovering does not calculate it again.
  const accessScene = useMemo(() => {
    const root = painted.find(z => z.type === 'warehouse' && Number(z.width) > 0 && Number(z.depth) > 0);
    const areas = accessAreas(painted, root ? { x: Number(root.position_x ?? 0), y: Number(root.position_y ?? 0), width: Number(root.width), depth: Number(root.depth) } : null);
    if (areas.length === 0) return { regions: [], codes: new Set<string>(), hidden: new Set<string>() };
    const stateOf = (code: string) => {
      const states = [code, ...(levelIndex.get(code) ?? []).map(l => l.code)].map(at => workStateByLocation?.[at]);
      return (['attention', 'action', 'progress'] as const).find(state => states.includes(state));
    };
    const regions = accessRegions(areas, stateOf);
    const lined = painted.filter(z => isAreaZone(z) || z.type === 'bin').flatMap(z => zoneRect(z) ?? []);
    // P5-14: a line too many does no harm, work nobody sees does.
    const hidden = workStateByLocation
      ? uncertainAccess(areas, painted.filter(z => !isFrame(z)).map(z => ({ rect: footprintOf(z), height: drawnHeight(kindIn(z), levelsIn(z)) })), LEVEL_H / TILE_H, stateOf) : new Set<string>();
    return { regions: regions.map(region => ({ region, line: region.state ? undefined : openBorders(region.loops, lined) })), codes: new Set(areas.map(area => area.code)), hidden };
  }, [painted, levelIndex, workStateByLocation]);

  // The scene does not depend on the camera position, so panning moves it without drawing it again. `props` keeps its
  // identity while only this component's own state changes.
  const scene = useMemo(() => {
    const { regions: access, codes: accessCodes, hidden: hiddenWork } = accessScene;
    const addressesOf = (code: string) => [code, ...(levelIndex.get(code) ?? []).map(l => l.code)];
    const isNewWork = (code: string) => addressesOf(code).some(at => workStateByLocation?.[at] && newWorkCodes?.has(at));
    const onFloor = (x: number, y: number) => { const p = project(x, y, 0, zoom, flipped); return [p.sx, p.sy] as const; };
    const [tagX, tagY] = tagSpotKey.split(' ').map(Number), tagSpot = tagSpotKey ? { x: tagX, y: tagY } : null;
    const chips: ReactNode[] = [];
    const labels: Array<MapLabel & { rank: number; draw: (at: ScreenPoint, compact: boolean) => ReactNode }> = [];
    const outlines: ReactNode[] = [];
    const grounds: ReactNode[] = [];
    const targetFaces: ReactNode[] = [];
    // Only what is drawn can stand out: a selection that has no place on the map leaves every other location as it is.
    const inspectedCode = enableHoverFocus && activeSelectedLocation != null
      && painted.some(z => z.location_code === (rackLevelHostOf(activeSelectedLocation, levelIndex) ?? activeSelectedLocation)) ? activeSelectedLocation : null;
    // P6-A: a destination keeps its own, stronger treatment; every other selection is shown by contrast alone.
    const byContrast = inspectedCode != null && inspectedCode !== destinationHighlight?.locationCode;
    const pulsing = livePulses && !reduceMotion;
    // P5-13: the aisles around what is looked at.
    const parentOf = new Map(allZones.map(z => [z.location_code, z.parent_location_code])), inspectedAreas = new Set<string>();
    for (const start of contextualNames ? [activeSelectedLocation, activeHoveredCode] : []) {
      for (let at = start; at && !inspectedAreas.has(at); at = parentOf.get(at) ?? null) inspectedAreas.add(at);
    }
    // What stands in a selected aisle belongs to the selection.
    const isInsideSelection = (code: string) => {
      for (let at = parentOf.get(code) ?? null, steps = 0; at && steps < 8; at = parentOf.get(at) ?? null, steps++) if (at === inspectedCode) return true;
      return false;
    };
    let hoveredName = null as { id: string; x: number; y: number } | null;
    const k = readableScale(zoom, 6);
    const solidOf = (zone: WarehouseZone): Solid => ({ ...footprintOf(zone), z1: structureHeight(kindIn(zone), levelsIn(zone)) });

    // Active targets: the destination and the inspected location, each a whole object or one exact level of it.
    const targets = [...new Set([destinationHighlight?.locationCode, activeSelectedLocation])].flatMap(code => {
      if (!code) return [];
      const host = rackLevelHostOf(code, levelIndex) ?? code;
      const zone = painted.find(z => z.location_code === host && z.type !== 'warehouse');
      if (!zone) return [];
      const level = levelIndex.get(host)?.find(l => l.code === code)?.level;
      const solid = solidOf(zone);
      const color = destinationHighlight?.locationCode === code
        ? resolveDestinationVisualTreatment(destinationHighlight.tone)?.color ?? 'var(--accent)' : enableHoverFocus ? 'var(--ink)' : 'var(--accent)';
      return [{ code, host, level, color, solid: level ? { ...solid, z0: (level - 1) * LEVEL_HEIGHT, z1: level * LEVEL_HEIGHT } : solid }];
    });
    // A search result is exposed like a target: only what hides it steps back, everything else stays solid.
    const isMatched = (z: WarehouseZone) => searchMatchCodes != null
      && (searchMatchCodes.has(z.location_code) || (levelIndex.get(z.location_code)?.some(l => searchMatchCodes.has(l.code)) ?? false));
    const results = searchMatchCodes?.size ? painted.filter(z => !isFrame(z) && isMatched(z)).map(solidOf) : [];
    const obstructing = new Set(targets.length + results.length === 0 ? [] : painted
      .filter(z => !isFrame(z) && !targets.some(t => t.host === z.location_code) && !isMatched(z)
        && (targets.some(t => obstructs(solidOf(z), t.solid)) || results.some(r => hidesMostOf(solidOf(z), r))))
      .map(z => z.location_code));

    // What a name on an inspection map keeps clear of: every standing object, and the marks of work on the ground.
    const obstacles: BoxedObstacle[] = [];
    if (namesOnDemand) {
      obstacles.push(...standingObstacles);
      for (const { station, wx, wy, tw, td, totalBarH } of stationPlacements) {
        const blocks = (corners: [number, number][]) => obstacles.push(boxObstacle({ owner: '', order: Infinity, corners })), said = operationalPresentationByStation?.[station.id];
        blocks(outlineOf({ x: wx, y: wy, w: tw, d: td, z1: totalBarH }));
        // The plates of a stage are part of it.
        if (said?.primaryBadge) {
          const at = project(wx + tw / 2, wy + td / 2, totalBarH + STAGE_PLATE_LIFT, zoom, flipped), { w, h } = operationalBadgeSize(said.primaryBadge.label, '↻', zoom);
          blocks([[at.sx - w / 2, at.sy - h / 2], [at.sx + w / 2, at.sy - h / 2], [at.sx + w / 2, at.sy + h / 2], [at.sx - w / 2, at.sy + h / 2]]);
        }
        if (said?.showIdentityLabel ?? true) blocks(getEdgeLabelGeometry(station.label, project(wx, wy + td, 0, zoom, flipped), project(wx + tw, wy + td, 0, zoom, flipped), zoom).plateCorners.map(p => [p.sx, p.sy]));
      }
    }
    const structures = painted.map((zone) => {
      const code = zone.location_code;
      const { x: wx, y: wy, w: ww, d: wd } = footprintOf(zone);
      const frame = isFrame(zone);
      const kind = kindIn(zone), levels = levelsIn(zone);
      const view: StructureView = { x: wx, y: wy, w: ww, d: wd, zoom, flipped };
      const wh = structureHeight(kind, levels);
      const surface = surfaceHeight(kind, levels);
      const levelCodes = frame ? [] : levelIndex.get(code) ?? [];
      const matchedLevels = levelCodes.filter((l) => searchMatchCodes?.has(l.code));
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

      // OVERVIEW-LIVE-MAP-01 Slice D: when the caller supplies one
      // already-resolved presentation for this location, it owns the single
      // badge below and the older per-fact stow/problem/dock markers are
      // suppressed for THIS location only — never two competing count badges
      // on the same bin.
      const locationPresentation = operationalPresentationByLocation?.[code];
      const stowUnits = !frame && zone.active ? stowPending?.[code] : undefined;
      // OV-41: the badge counts tasks, not units: one problem-center task = one decision.
      const problemCount = !workStateByLocation && !frame && zone.active ? problemByLocation?.[code] : undefined;
      // OV-131: units physically at the dock.
      const dockUnits = zone.active ? receiveAtDock?.[code] : undefined;
      // A map that outlines work needs no second outline or tinted posts for it.
      const state = workStateByLocation && !frame ? undefined : resolveState((problemCount ?? 0) > 0, operationalStateByLocation?.[code]);
      const treatment = resolveOperationalVisualTreatment(state);

      // VS01–VS04: each address by its own record, and its work as an outline around exactly that address.
      const stocked = stockByLocation && !frame && zone.active ? stockByLocation : undefined;
      const bays: StockBay[] | undefined = !stocked || (kind !== 'rack' && kind !== 'bin') ? undefined
        : levelCodes.length === 0 ? [{ state: stocked[code] ?? 'unknown' }]
        : Array.from({ length: levels }, (_, i) => {
          const own = levelCodes.find(l => l.level === i + 1)?.code;
          // A level without a code is part of the rack: only a rack that is confirmed empty says that it is empty.
          return { state: (own ? stocked[own] : stocked[code] === 'empty' ? 'empty' as const : undefined) ?? 'unknown' as const };
        });
      const hasStock = !hideStock && stocked?.[code] === 'stocked';
      const rackStock = !hasStock || !bays ? undefined : levelCodes.length > 0 ? 'sign' as const : levels > 1 ? 'bin' as const : undefined;
      const bin = { w: Math.min(0.62, ww * 0.34), d: Math.min(0.5, wd * 0.34) };
      const ownBin = !hasStock || bays ? undefined
        // The rear of a packing table holds its cardboard rack, so its carton stands towards the front.
        : { ...bin, x: wx + ww * (zone.zone_type !== 'pack' ? 0.22 : ww >= wd ? 0.33 : 0.72) - bin.w / 2, y: wy + wd * (zone.zone_type !== 'pack' ? 0.24 : ww >= wd ? 0.72 : 0.33) - bin.d / 2, z: kind === 'cage' || kind === 'container' ? surface : wh, height: Math.min(bin.w, bin.d) * 0.62 };
      const work = !workStateByLocation ? undefined : [{ code, level: undefined }, ...levelCodes].flatMap(at => workStateByLocation[at.code] ? [{ code: at.code, level: at.level, state: workStateByLocation[at.code], isNew: pulsing && newWorkCodes?.has(at.code) && !accessCodes.has(code),
        // P5-10: a rack with access space shows its work, and that of its levels, there. Then nothing else of it pulses.
        pulses: pulsing && !accessCodes.has(code) && workPulses(workStateByLocation[at.code]) }] : []);
      /** What a screen reader hears after the name: the task that leads here, what is recorded, and what is needed. */
      const describeAddress = (address: string) => [
        destinationHighlight?.locationCode === address && DESTINATION_DESCRIPTION[destinationHighlight.tone],
        stocked && (!frame || stocked[address]) && STOCK_NAME[stocked[address] ?? 'unknown'],
        workStateByLocation?.[address] && WORK_HIGHLIGHT[workStateByLocation[address]].name,
      ].filter(Boolean).join('. ') || undefined;

      // Keyboard inspection shares the hover-focus eligibility: only an
      // inspectable physical location of an inspection-enabled canvas is a
      // keyboard target. Enter / Space run the same handleSelect toggle as
      // a pointer click; Escape clears through clearPinnedPulse.
      const isInspectionTarget =
        enableHoverFocus && (!frame || (isAreaZone(zone) && inspectableLocationCodes?.has(code))) && isInspectableLocation(code);
      const selectionAnchor = () => {
        const a = project(wx + ww, wy, wh, zoom, flipped), b = project(wx, wy + wd, wh, zoom, flipped);
        const [right, left] = a.sx >= b.sx ? [a, b] : [b, a];
        return { x: right.sx, y: right.sy, leftX: left.sx };
      };
      const showHoverFocus = () => { setHovered(code); setHoverAnchor(selectionAnchor()); };
      const clearHoverFocus = () => {
        setHovered(current => current === code ? null : current);
        setHoverAnchor(null);
      };
      const pointer = {
        onClick: () => handleSelect(code, selectionAnchor()),
        onMouseEnter: isInspectionTarget ? showHoverFocus : undefined,
        onMouseLeave: isInspectionTarget ? clearHoverFocus : undefined,
      };

      const isHovered = activeHoveredCode === code;
      const isInspected = byContrast && (code === inspectedCode || levelCodes.some(l => l.code === inspectedCode));
      const isDimmed = !frame && !isInspected && (
        (highlightZoneTypes != null && highlightZoneTypes.size > 0 && !highlightZoneTypes.has(zone.zone_type ?? '')) ||
        (focusedBins != null && !focusedBins.includes(code) && !levelCodes.some(l => focusedBins.includes(l.code))) ||
        (searchMatchCodes != null && !searchMatchCodes.has(code) && matchedLevels.length === 0)
      );
      const isObstructing = obstructing.has(code);
      // A search mutes the rest of the floor without making it hard to recognize.
      const mutedOpacity = searchMatchCodes != null ? Math.max(focusDimOpacity, 0.5) : focusDimOpacity;
      const needsAttention = (problemCount ?? 0) > 0 || (work?.some(at => at.state === 'attention') ?? false);
      const dimOpacity = byContrast && activeSelectedLocation !== code && !needsAttention ? Math.min(mutedOpacity, UNSELECTED) : mutedOpacity;
      const isHoverDimmed = !frame &&
        ((hoverSettled && (activeHoveredCode != null || hoveredStationId != null)) || inspectedCode != null) &&
        !isHovered &&
        activeSelectedLocation !== code &&
        !levelCodes.some(l => l.code === inspectedCode) &&
        !(byContrast && isInsideSelection(code)) &&
        !needsAttention;
      // P6-4: a group cannot be brighter inside than it is as a whole, so the problems of a faded object are drawn beside it.
      const isFaded = isObstructing || isDimmed || isHoverDimmed || !zone.active;
      const raised = isFaded ? work?.filter(at => at.state === 'attention') ?? [] : [];
      const hiddenState = hiddenWork.has(code) ? workStateByLocation?.[code] : undefined, isFallbackRaised = isFaded && hiddenState === 'attention';
      const ofRack = accessCodes.has(code) ? undefined : kind === 'rack' || bays ? work?.find(w => w.level == null) : undefined;
      const ground = ofRack && standing.groundOf(code), groundPoints = ground && surfacePoints({ ...view, ...ground }, 'area', 1, null, 0);
      if (ground && namesOnDemand) obstacles.push(boxObstacle({ owner: '', order: -1, corners: flatOutline(ground, 0) }));
      if (ofRack && groundPoints) grounds.push(
        <g key={code} opacity={ofRack.state === 'attention' ? 1 : isObstructing ? 0.2 : isDimmed ? dimOpacity : !zone.active ? 0.4 : isHoverDimmed ? (byContrast ? UNSELECTED : 0.55) : 1}>
          <WorkSurface code={code} state={ofRack.state} isNew={ofRack.isNew} pulses={ofRack.pulses} place="ground" points={groundPoints} />
        </g>
      );
      // Every match in this object: the object itself, and each exact level.
      const matches = [
        ...(!frame && searchMatchCodes?.has(code) ? [{ code, z0: 0, z1: kind === 'rack' || bays ? shelfHeight(levels - 1) : wh }] : []),
        ...matchedLevels.map(l => ({ code: l.code, z0: (l.level - 1) * LEVEL_HEIGHT, z1: l.level * LEVEL_HEIGHT })),
      ];

      // ── Names, counts and callouts. Rank decides who keeps its place on a crowded floor; only names may give way. ──
      const point = (u: number, v: number, z: number) => project(wx + ww * u, wy + wd * v, z, zoom, flipped);
      const label = (id: string, rank: number, at: ScreenPoint, w: number, h: number, draw: (at: ScreenPoint, compact: boolean) => ReactNode,
        extra?: Pick<MapLabel, 'compact' | 'required' | 'clearance' | 'anchored' | 'omitted' | 'clearOfNames' | 'isName' | 'spots' | 'near' | 'blocked' | 'sought'>) =>
        labels.push({ id: `${code}:${id}`, rank, x: at.sx, y: at.sy, w, h, required: true, ...extra,
          // A name or count belongs to its location, also where it reaches over a neighbour.
          draw: (placedAt, compact) => (
            <g key={`${code}:${id}`} aria-hidden={isInspectionTarget && /^(name|target|level)\b/.test(id) ? true : undefined}
              style={{ cursor: 'pointer' }} {...pointer}>{draw(placedAt, compact)}</g>
          ) });

      const keyboardLevel = levelCodes.find(l => l.code === keyboardCode)?.level;
      if (keyboardCode != null && (keyboardCode === code || keyboardLevel)) outlines.push(
        <polygon key={`${keyboardCode}:focus`} data-focus-ring={keyboardCode} fill="none" stroke="var(--accent)" strokeWidth={2} strokeLinejoin="round" style={{ pointerEvents: 'none' }}
          points={frame ? surfacePoints(view, kind, levels, null) : keyboardLevel ? silhouette(view, (keyboardLevel - 1) * LEVEL_HEIGHT, keyboardLevel * LEVEL_HEIGHT) : silhouette(view, 0, kind === 'rack' || bays ? shelfHeight(levels - 1) : wh)} />
      );
      for (const target of targets.filter(t => t.host === code)) {
        const top = point(0.5, 0.5, wh), foot = point(0.5, 0.5, surface);
        const w = target.code.length * 12 * 0.61 + 16, h = 22;
        label(`target:${target.code}`, 0, target.code === activeSelectedLocation && tagSpot ? { sx: tagSpot.x, sy: tagSpot.y } : { sx: top.sx, sy: top.sy - h / 2 - 13 * Math.max(1, zoom * 0.8) }, w, h, (at) => (
          <g style={{ pointerEvents: 'none' }}>
            {/* A tag in its place above the location needs no line to it. */}
            {!(enableHoverFocus && target.code === activeSelectedLocation && !tagSpot) && <line x1={at.sx} y1={at.sy} x2={foot.sx} y2={foot.sy - (target.level ? 9 : 0)} stroke={target.color} strokeWidth={1.6} />}
            <rect x={at.sx - w / 2} y={at.sy - h / 2} width={w} height={h} rx={6} fill={target.color === 'var(--ink)' ? target.color : 'var(--bg)'} stroke={target.color} strokeWidth={1.8} />
            <LocationName text={target.code} at={at} size={12} strong plain color={target.color === 'var(--ink)' ? 'var(--bg)' : undefined} />
          </g>
        ));
        // The level number, once a level is tall enough on the screen to hold it. A level chosen for inspection has it in the level list.
        if (target.level && !(isInspectionTarget && activeSelectedLocation === target.code) && LEVEL_HEIGHT * LEVEL_H * zoom >= 14) {
          const mid = point(0.5, 1, (target.level - 0.5) * LEVEL_HEIGHT + 0.04);
          label(`level:${target.code}`, 0, mid, 22, 15, (at) => (
            <g data-target-level={target.level} style={{ pointerEvents: 'none' }}>
              <rect x={at.sx - 11} y={at.sy - 7.5} width={22} height={15} rx={4} fill="var(--bg)" />
              <text x={at.sx} y={at.sy} textAnchor="middle" dominantBaseline="central" fontSize={10.5} fontWeight={700} fill="var(--ink)">{`L${target.level}`}</text>
            </g>
          ));
        }
      }
      const levelsListed = isInspectionTarget && levelCodes.length > 0
        && ((isHovered && hoverSettled) || activeSelectedLocation === code || levelCodes.some(l => l.code === activeSelectedLocation));
      const isWholeTarget = targets.some(t => t.code === code);
      // The callout of a level chosen for inspection already names its rack.
      const isNamedByLevel = isInspectionTarget && levelCodes.some(l => l.code === activeSelectedLocation);
      if (kind !== 'floor' && !isWholeTarget && !isNamedByLevel) {
        const matched = matches.length > 0;
        // Without permanent names, a selected location says which one it is even while its details are elsewhere.
        const chosen = contextualNames && !labelsShown && activeSelectedLocation === code;
        const emphasised = isHovered || matched || chosen;
        // Stations are the landmarks of the floor. Storage names are secondary: they are many, and pointing at one always names it.
        const secondary = kind === 'rack' || kind === 'bin';
        const spot = nameSpot(zone), { at, size, width, roomy } = spot, small = SMALL_NAME, onDemand = isNamedOnDemand(zone, spot);
        // A station is also named beside or behind itself, an aisle also at its other end, where the usual place is taken.
        const beside = (u: number, v: number, z: number, down: number) => { const p = point(u, v, z); return { x: p.sx, y: p.sy + down * size }; };
        const alongX = ww >= wd, far = alongX ? project(wx - 0.25, wy + wd / 2 - 0.2, 0, zoom, flipped) : project(wx + ww / 2 - 0.2, wy - 0.25, 0, zoom, flipped);
        const spots = !namesOnDemand || secondary ? undefined : kind === 'area' ? [{ x: far.sx + (alongX !== flipped ? -1 : 1) * width / 2, y: far.sy }]
          : [beside(1, 0.5, 0, 1.2), beside(0, 0, wh, -1), beside(0.5, 0, wh, -1), beside(0, 0.5, wh, -1)];
        // A name on demand looks for a free place last, so that it never covers another name or moves one.
        label('name', onDemand && (isHovered || chosen) ? 7 : matched ? 1 : secondary ? 6 : kind === 'area' ? 5 : 4, at, secondary && !emphasised && nameDensity === 'small' ? code.length * small * 0.61 + 1 : width, secondary && !emphasised && nameDensity === 'small' ? small : size, (placedAt, compact) => (
          <LocationName text={code} at={placedAt} size={compact || (secondary && !emphasised && nameDensity === 'small') ? small : size} strong={emphasised} secondary={secondary}
            opacity={!emphasised && (isObstructing || isDimmed || isHoverDimmed || !zone.active) ? 0.55 : 1} quiet={kind === 'area'} />
        ), { required: onDemand ? isHovered || chosen : matched, isName: true, compact: { w: code.length * small * 0.61 + 1, h: small }, spots,
          ...(namesOnDemand ? { near: !secondary || undefined, sought: emphasised, blocked: labelBlocker(code, obstacles, secondary ? width + size * 2 : Math.max(ww, wd) * TILE_W * zoom + width * 2) } : {}),
          ...(onDemand ? { near: true, omitted: !emphasised } : !secondary || matched ? {}
            : { omitted: isDimmed && searchMatchCodes != null, ...(nameDensity === 'thinned' ? { anchored: !roomy, clearance: roomy ? undefined : { x: width * 0.4, y: size * 0.8 } } : { near: true }) }) });
        if (isHovered && !onDemand) hoveredName = { id: `${code}:name`, x: at.sx, y: at.sy };
      }

      if (activity?.hasActivePick) label('operators', 3, point(0.5, 0.5, wh + 0.35), 38 * k, 13 * k, (at, compact) => {
        const half = compact ? 14 : 19;
        return (
          <g role="img" aria-label={operatorAriaLabel}>
            <title>{operatorAriaLabel}</title>
            <rect
              x={at.sx - half * k}
              y={at.sy - 6.5 * k}
              width={2 * half * k}
              height={13 * k}
              rx={6.5 * k}
              fill="var(--bg)"
              stroke="var(--rule)"
              strokeWidth={0.8 * k}
              opacity={0.96}
            />
            <circle
              cx={at.sx - (half - 5.5) * k}
              cy={at.sy - 2.2 * k}
              r={1.6 * k}
              fill="var(--ink-2)"
            />
            <rect
              x={at.sx - (half - 3) * k}
              y={at.sy + 0.2 * k}
              width={5 * k}
              height={3.8 * k}
              rx={1.9 * k}
              fill="var(--ink-2)"
            />
            <text
              x={at.sx - (compact ? 0 : 1.5) * k}
              y={at.sy + 0.5 * k}
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={Math.round(6 * k)}
              fontWeight="600"
              fill={allStale ? 'var(--warning-ink)' : 'var(--ink-2)'}
            >
              {compact ? operatorCount : `${operatorCount} ${operatorCount === 1 ? 'op' : 'ops'}`}
            </text>
            {pickingOperatorCount > 0 && (
              <circle
                cx={at.sx + (half - 4.5) * k}
                cy={
                  packingOperatorCount > 0
                    ? at.sy - 2.2 * k
                    : at.sy
                }
                r={1.6 * k}
                fill="var(--space-azure)"
              />
            )}
            {packingOperatorCount > 0 && (
              <circle
                cx={at.sx + (half - 4.5) * k}
                cy={
                  pickingOperatorCount > 0
                    ? at.sy + 2.2 * k
                    : at.sy
                }
                r={1.6 * k}
                fill="#FF6B2B"
              />
            )}
          </g>
        );
      }, { compact: { w: 28 * k, h: 13 * k } });

      // OV-129: pending stow units. Suppressed while an operator is present.
      if ((stowUnits ?? 0) > 0 && !activity?.hasActivePick && !locationPresentation) {
        label('stow', 3, point(0.85, 0.85, surface + 0.05), 20 * k, 10 * k, (at) => (
          <g style={{ pointerEvents: 'none' }}>
            <rect
              x={at.sx - 10 * k} y={at.sy - 5 * k}
              width={20 * k} height={10 * k} rx={2 * k}
              fill="var(--ink)" opacity={0.78}
            />
            {/* Stow glyph: arrow descending into an open tray.
                Silhouette weight only — detail is illegible at ~6px. */}
            <g stroke="var(--bg)" strokeWidth={0.9 * k} fill="none" strokeLinecap="round">
              <line
                x1={at.sx - 6 * k} y1={at.sy - 3 * k}
                x2={at.sx - 6 * k} y2={at.sy + 0.5 * k}
              />
              <polyline
                points={`${at.sx - 7.6 * k},${at.sy - 1 * k} ${at.sx - 6 * k},${at.sy + 0.7 * k} ${at.sx - 4.4 * k},${at.sy - 1 * k}`}
              />
              <polyline
                points={`${at.sx - 8.2 * k},${at.sy + 1.6 * k} ${at.sx - 8.2 * k},${at.sy + 3.2 * k} ${at.sx - 3.8 * k},${at.sy + 3.2 * k} ${at.sx - 3.8 * k},${at.sy + 1.6 * k}`}
              />
            </g>
            <text
              x={at.sx + 3 * k} y={at.sy}
              textAnchor="middle" dominantBaseline="central"
              fontSize={Math.round(6 * k)} fontWeight="600"
              fill="var(--bg)"
            >
              {stowUnits}
            </text>
          </g>
        ));
      }

      if (problemCount && problemCount > 0 && !locationPresentation) {
        label('problems', 2, point(0.18, 0.18, wh + 0.2), 22 * k, 10 * k, (at) => (
          <g
            role="img"
            aria-label={`${problemCount} open ${problemCount === 1 ? 'problem' : 'problems'} at ${zone.location_code}`}
            style={{ pointerEvents: 'none' }}
          >
            <title>
              {`${problemCount} open ${problemCount === 1 ? 'problem' : 'problems'} at ${zone.location_code}`}
            </title>
            <rect
              x={at.sx - 11 * k}
              y={at.sy - 5 * k}
              width={22 * k}
              height={10 * k}
              rx={2 * k}
              fill="var(--critical-ink)"
              opacity={0.92}
            />
            <text
              x={at.sx}
              y={at.sy}
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={Math.round(6 * k)}
              fontWeight="700"
              fill="var(--bg)"
            >
              {`! ${problemCount}`}
            </text>
          </g>
        ));
      }

      // OVERVIEW-LIVE-MAP-01 Slice D: the one already-resolved badge for this
      // location. Colour follows the same treatment tokens as its outline.
      // The corners of the object, for a mark whose first place would cover a name.
      const corners = ([[0.88, 0.12, wh + 0.1], [0.12, 0.88, wh + 0.1], [0.92, 0.5, wh * 0.55], [0.5, 0.95, wh * 0.4], [0.12, 0.12, wh + 0.45]] as const)
        .map(([u, v, z]) => { const p = point(u, v, z); return { x: p.sx, y: p.sy }; });
      const badge = locationPresentation?.primaryBadge;
      if (locationPresentation && badge) {
        const { state: shown } = locationPresentation;
        const symbol = shown === 'critical' ? '!' : shown === 'warning' || shown === 'stale' ? '△' : shown === 'active' ? '↻' : '○';
        const full = operationalBadgeSize(badge.label, symbol, zoom);
        const actionable = shown === 'critical' || shown === 'warning' || shown === 'stale';
        // On an inspected map a quantity stands under the name, on the floor, where it hides no structure.
        const named = enableHoverFocus && !frame ? nameSpot(zone) : undefined;
        // VC21: left and right of the object, on the floor and level with its top, so that the quantity stays readable in full.
        const besideObject = [0, wh].flatMap(z => {
          const [a, b] = [point(0, 1, z), point(1, 0, z)].sort((p, q) => p.sx - q.sx);
          return [{ x: b.sx + full.w / 2 + 3, y: b.sy }, { x: a.sx - full.w / 2 - 3, y: a.sy }];
        });
        label('status', actionable ? 2 : 3, named ? { sx: named.at.sx, sy: named.at.sy + (named.size + full.h) / 2 + 3 } : point(0.18, 0.18, wh + 0.2), full.w, full.h, (at, compact) => (
          <OperationalBadge
            pt={at}
            zoom={zoom}
            label={badge.label}
            symbol={symbol}
            compact={compact}
            ariaLabel={`${badge.label} at ${code}`}
            fill={resolveOperationalVisualTreatment(shown === 'neutral' ? undefined : shown)?.stroke ?? 'var(--ink)'}
            strong={shown === 'critical'}
          />
        ), { compact: operationalBadgeSize(badge.label, symbol, zoom, true), clearOfNames: true, spots: namesOnDemand && !frame ? [...besideObject, ...corners] : corners,
          // VC21: where nothing else stands, as names do.
          ...(namesOnDemand && !frame ? { required: true, blocked: labelBlocker(code, obstacles, Math.max(ww, wd) * TILE_W * zoom + full.w * 2) } : {}) });
      }

      if ((dockUnits ?? 0) > 0 && !activity?.hasActivePick && !locationPresentation) {
        label('dock', 3, point(0.82, 0.82, wh + 0.15), 20 * k, 10 * k, (at) => (
          <g style={{ pointerEvents: 'none' }}>
            <rect
              x={at.sx - 10 * k} y={at.sy - 5 * k}
              width={20 * k} height={10 * k} rx={2 * k}
              fill="var(--ink)" opacity={0.78}
            />
            {/* Receive glyph: box with an arrow entering from above. */}
            <g stroke="var(--bg)" strokeWidth={0.9 * k} fill="none" strokeLinecap="round">
              <rect
                x={at.sx - 8.4 * k} y={at.sy - 0.4 * k}
                width={5 * k} height={3.8 * k} rx={0.5 * k}
              />
              <line
                x1={at.sx - 5.9 * k} y1={at.sy - 4.2 * k}
                x2={at.sx - 5.9 * k} y2={at.sy - 1.4 * k}
              />
              <polyline
                points={`${at.sx - 7.3 * k},${at.sy - 2.6 * k} ${at.sx - 5.9 * k},${at.sy - 1.2 * k} ${at.sx - 4.5 * k},${at.sy - 2.6 * k}`}
              />
            </g>
            <text
              x={at.sx + 3 * k} y={at.sy}
              textAnchor="middle" dominantBaseline="central"
              fontSize={Math.round(6 * k)} fontWeight="600"
              fill="var(--bg)"
            >
              {dockUnits}
            </text>
          </g>
        ));
      }

      // Parcel icon — qty queued to pack, PACK zone only, hidden at 0
      if (!frame && zone.zone_type === 'pack' && (packQueueCount ?? 0) > 0) {
        label('pack', 3, project(wx + ww + 0.3, wy + wd / 2, wh + 0.35, zoom, flipped), 30 * k, 11 * k, (at) => (
          <g>
            <g>
              <rect
                x={at.sx - 5 * k} y={at.sy - 5 * k}
                width={10 * k} height={9 * k} rx={1 * k}
                fill="var(--warning-ink)" stroke="var(--bg)" strokeWidth={0.75} opacity={0.92}
              />
              <line
                x1={at.sx} y1={at.sy - 5 * k}
                x2={at.sx} y2={at.sy + 4 * k}
                stroke="var(--bg)" strokeWidth={0.75} opacity={0.6}
              />
              <animate attributeName="opacity" values="1;0.6;1" dur="2.6s" repeatCount="indefinite" />
            </g>
            <text
              x={at.sx + 9 * k} y={at.sy + 1}
              textAnchor="start" dominantBaseline="central"
              fontSize={Math.round(7 * k)} fontWeight="600"
              fill="var(--ink)" >
              {packQueueCount}
            </text>
          </g>
        ));
      }

      // MI-D11 — search-match marker: the exact extent of each match, marked at its corners above every structure.
      // An exact level has a closed ring of its own height and its number at the edge of the rack; only the object that
      // holds the stock itself is bracketed. Levels of a rack without their own location code never get either.
      for (const match of matches) {
        const exact = matchedLevels.find(l => l.code === match.code);
        outlines.push(
          <g key={`${match.code}:match`} data-search-match={match.code} style={{ pointerEvents: 'none' }}>
            {exact ? <LevelRing code={match.code} view={view} z0={match.z0} z1={match.z1} /> : <FocusCorners view={view} z0={match.z0} z1={match.z1} />}
          </g>
        );
      }
      if (!levelsListed && matchedLevels.length > 0) {
        const edge = selectionAnchor(), pitch = Math.max(15, LEVEL_HEIGHT * LEVEL_H * zoom), middle = edge.y + (wh * LEVEL_H * zoom) / 2;
        for (const l of matchedLevels) {
          if (targets.some(t => t.code === l.code)) continue;
          const at = middle + (levels / 2 - l.level + 0.5) * pitch;
          label(`level:${l.code}`, 1, { sx: edge.x + 8, sy: at }, 22, 14, (placedAt) => (
            <g data-level-number={l.code} style={{ pointerEvents: 'none' }}>
              <rect x={placedAt.sx - 11} y={placedAt.sy - 7} width={22} height={14} rx={4} fill="var(--bg)" stroke="var(--ink)" strokeWidth={1.2} />
              <text x={placedAt.sx} y={placedAt.sy} textAnchor="middle" dominantBaseline="central" fontSize={10} fontWeight={700} fill="var(--ink)">{`L${l.level}`}</text>
            </g>
          ), { anchored: true, clearOfNames: true, spots: [{ x: edge.leftX - 8, y: at }] });
        }
      }

      // A rack in focus lists its addressable levels at its edge: each one a target of the same size at every zoom,
      // also the top level, whose own face is mostly covered by the rack's surface. The level buttons serve the keyboard.
      if (levelsListed) {
        const edge = selectionAnchor(), pitch = Math.max(16, LEVEL_HEIGHT * LEVEL_H * zoom);
        const left = edge.x - 5, middle = edge.y + (wh * LEVEL_H * zoom) / 2, topmost = middle - (levels * pitch) / 2;
        chips.push(
          <g key={`${code}:levels`} aria-hidden="true" style={{ cursor: 'pointer' }} {...pointer}>
            <rect x={left} y={topmost - 1} width={32} height={levels * pitch + 2} fill="transparent" />
            {levelCodes.map(l => {
              const y = topmost + (levels - l.level + 0.5) * pitch;
              const chosen = activeSelectedLocation === l.code, target = targets.find(t => t.code === l.code);
              return (
                <g key={l.code} data-level-chip={l.code} onClick={(event) => { event.stopPropagation(); handleSelect(l.code, edge); }}
                  onMouseEnter={() => setHoveredLevel(l.code)} onMouseLeave={() => setHoveredLevel(null)}>
                  <rect x={left + 4} y={y - 7} width={24} height={14} rx={4} fill={hoveredLevel === l.code ? 'var(--bg-3)' : 'var(--bg)'}
                    stroke={target?.color ?? 'var(--rule-2)'} strokeWidth={chosen || target ? 1.6 : 1} />
                  <text x={left + 16} y={y} textAnchor="middle" dominantBaseline="central" fontSize={10} fontWeight={chosen ? 700 : 600} fill="var(--ink)">{`L${l.level}`}</text>
                </g>
              );
            })}
          </g>
        );
      }

      // A target behind faded structures still answers the pointer: the whole object, or only the exact level that was
      // cleared, so a nearer object that did not fade keeps its own clicks.
      const own = targets.filter(t => t.host === code), whole = own.some(t => !t.level);
      if (obstructing.size > 0 && own.length > 0) {
        const reachable = levelCodes.filter(l => whole || own.some(t => t.level === l.level));
        targetFaces.push(
          <g key={`${code}:reach`} data-target-reach={code} style={{ cursor: 'pointer' }} {...pointer}>
            {whole && <polygon points={silhouette(view, 0, wh)} fill="transparent" />}
            {reachable.flatMap(l => frontFaces(view, (l.level - 1) * LEVEL_HEIGHT, l.level * LEVEL_HEIGHT).map((points, i) => (
              <polygon key={`${l.code}:${i}`} points={points} fill="transparent" onMouseOver={isInspectionTarget ? () => setHoveredLevel(l.code) : undefined}
                onMouseLeave={isInspectionTarget ? () => setHoveredLevel(null) : undefined}
                onClick={(event) => { event.stopPropagation(); handleSelect(l.code, selectionAnchor()); }} />
            )))}
            {kind === 'rack' && (whole || reachable.some(l => l.level === levels)) && <polygon points={surfacePoints(view, kind, levels, null)} fill="transparent" />}
          </g>
        );
      }

      return (
        <g
          key={code}
          role={isInspectionTarget ? 'button' : undefined}
          tabIndex={isInspectionTarget ? 0 : undefined}
          // Focus remains visible through the geometry treatment and pulse.
          style={isInspectionTarget ? { outline: 'none' } : undefined}
          aria-label={isInspectionTarget ? `Inspect location ${code}` : undefined}
          aria-pressed={isInspectionTarget ? activeSelectedLocation === code : undefined}
          aria-description={isInspectionTarget ? describeAddress(code) : undefined}
          onKeyDown={
            isInspectionTarget
              ? (event) => {
                  if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
                    event.preventDefault();
                    handleSelect(code, selectionAnchor());
                  } else if (event.key === 'Escape' && activeSelectedLocation != null) {
                    event.preventDefault();
                    clearPinnedPulse();
                  }
                }
              : undefined
          }
          onFocus={isInspectionTarget ? (event) => {
            const at = event.target as Element;
            setKeyboardCode(at.matches(':focus-visible') ? at.getAttribute('data-rack-level-code') ?? code : null);
            showHoverFocus(); setSettledHoverKey(`location:${code}`);
          } : undefined}
          onBlur={isInspectionTarget ? () => { setKeyboardCode(null); clearHoverFocus(); } : undefined}
          onMouseEnter={pointer.onMouseEnter}
          onMouseLeave={pointer.onMouseLeave}
        >
          {/* A dimmed surface stays solid: what stands behind it must not show through. */}
          {(isHoverDimmed || isDimmed) && !isObstructing && zone.active && (
            kind === 'rack' || bays
              ? <path data-dim-backing="" d={Array.from({ length: levels }, (_, i) => `M${surfacePoints(view, kind, levels, null, shelfHeight(i)).replace(/ /g, 'L')}Z`).join('')} fill="var(--map-floor)" style={{ pointerEvents: 'none' }} />
              : <polygon data-dim-backing="" points={kind === 'bin' ? silhouette(view, 0, wh) : surfacePoints(view, kind, levels, dockBayFor(zone))} fill="var(--map-floor)" style={{ pointerEvents: 'none' }} />
          )}
          <IsometricBox
            code={code}
            kind={kind}
            zoneType={zone.zone_type ?? 'storage'}
            levels={levels}
            view={view}
            dockBay={dockBayFor(zone)}
            dockFlow={dockFlowFor(zone)}
            isSelected={activeSelectedLocation === code}
            isHovered={!frame && isHovered && !(byContrast && activeSelectedLocation === code)}
            isHoverDimmed={isHoverDimmed}
            isUnselected={byContrast}
            isObstructing={isObstructing}
            isDimmed={isDimmed}
            bays={bays}
            symbolsHidden={hideStock}
            ownBin={ownBin}
            rackStock={rackStock}
            work={raised.length > 0 ? work?.filter(at => !raised.includes(at)) : work}
            fallback={isFallbackRaised ? undefined : hiddenState}
            areaLine={contextualNames && kind === 'area' ? inspectedAreas.has(code) ? 'clear' : 'quiet' : undefined}
            inspecting={enableHoverFocus}
            reduceMotion={reduceMotion}
            addressableLevels={levelCodes.length ? levelCodes.map((l) => ({
              code: l.code, level: l.level,
              selected: activeSelectedLocation === l.code,
              matched: searchMatchCodes?.has(l.code) ?? false,
              hovered: isHovered && hoveredLevel === l.code,
              destination: destinationHighlight?.locationCode === l.code ? destinationHighlight.tone : undefined,
              description: describeAddress(l.code),
            })) : undefined}
            levelsFocusable={enableHoverFocus}
            onSelectLevel={(levelCode) => handleSelect(levelCode, selectionAnchor())}
            onHoverLevel={isInspectionTarget ? setHoveredLevel : undefined}
            dimmedOpacity={dimOpacity}
            focusTone={!frame && focusedBins?.includes(code) ? focusTone : undefined}
            isCritical={(problemCount ?? 0) > 0}
            operationalState={workStateByLocation && !frame ? undefined : operationalStateByLocation?.[code]}
            destinationTone={destinationHighlight?.locationCode === code ? destinationHighlight.tone : undefined}
            isInactive={!zone.active}
            onClick={pointer.onClick}
          />
          {raised.filter(at => at.level != null || !(kind === 'rack' || bays)).map(at => (
            <WorkSurface key={at.code} code={at.code} state={at.state} isNew={at.isNew} pulses={at.pulses}
              points={surfacePoints(view, kind, levels, at.level == null ? dockBayFor(zone) : null, at.level == null ? undefined : shelfHeight(at.level - 1))} />
          ))}
          {isFallbackRaised && <polygon data-work-fallback={code} points={surfacePoints(view, kind, levels, dockBayFor(zone), bays ? shelfHeight(levels - 1) : undefined)} fill="none" stroke={WORK_HIGHLIGHT.attention.color} strokeWidth={1.6} strokeLinejoin="round" style={{ pointerEvents: 'none' }} />}
          {isObstructing && !enableHoverFocus && (
            <polygon points={silhouette(view, 0, kind === 'rack' || bays ? shelfHeight(levels - 1) : wh)} fill="none" stroke="var(--map-edge)" strokeWidth={1} strokeDasharray="2 3" style={{ pointerEvents: 'none' }} />
          )}
          {/* Status outlines the whole object, and stays at full strength when the object fades for a target. */}
          {!frame && treatment && (
            <polygon data-status-outline={code} points={silhouette(view, 0, kind === 'rack' || bays ? shelfHeight(levels - 1) : wh)} fill="none" stroke={treatment.stroke} strokeWidth={treatment.strokeWidth}
              strokeLinejoin="round" opacity={isDimmed && !(enableHoverFocus && state === 'critical') ? dimOpacity : 1} style={{ pointerEvents: 'none' }} />
          )}
        </g>
      );
    });

    labels.sort((a, b) => a.rank - b.rank);
    const placed: Map<string, PlacedLabel> = placeMapLabels(labels);
    // A name that had no room appears on hover at its own anchor; names already on the map stay where they are.
    const revealed = hoveredName && !placed.has(hoveredName.id) ? hoveredName : null;
    if (revealed) placed.set(revealed.id, { x: revealed.x, y: revealed.y, compact: false });
    // Least important first, so a required label is never drawn under a name. A revealed name goes above the other names
    // and below everything that reports work or a problem.
    const order = (l: { id: string; rank: number }) => l.id === revealed?.id || l.rank === 7 ? 3.5 : l.rank;
    const drawn = [...labels].reverse().sort((a, b) => order(b) - order(a));
    const firstStanding = painted.findIndex(z => !isFrame(z));
    return (
      <>
        {structures.slice(0, firstStanding < 0 ? undefined : firstStanding)}
        <ContactShadows solids={painted.filter(z => !isFrame(z)).map(z => ({ ...solidOf(z), open: kindIn(z) === 'supplies' || kindIn(z) === 'bench' && z.zone_type === 'pack' }))} zoom={zoom} flipped={flipped} />
        {pulsing && workStateByLocation && <EdgeMotion />}
        {access.length > 0 && (
          <g data-access-space="">
            {access.map(({ region, line }) => (
              <g key={`${region.codes[0]} ${region.state ?? ''}`} opacity={byContrast && region.state !== 'attention' && !region.codes.some(at => at === (rackLevelHostOf(inspectedCode!, levelIndex) ?? inspectedCode) || isInsideSelection(at)) ? UNSELECTED : searchMatchCodes != null && region.state !== 'attention' ? 0.5 : undefined}>
              <AccessRegionShape region={region} project={onFloor} line={line} look={region.state && ACCESS_LOOK[region.state]}
                pulses={pulsing && workPulses(region.state)} isNew={pulsing && region.codes.some(isNewWork)} />
              </g>
            ))}
          </g>
        )}
        {grounds}
        {firstStanding < 0 ? null : structures.slice(firstStanding)}

          {/* ── SYNTHETIC APRON STATIONS ──
              OV-13: geometry, urgency clamp, and screen-space placement all
              resolved in `stationPlacements` above so the renderer and the fit
              bboxes can never disagree about where an apron actually is. */}
            {stationPlacements.map(({ station, wx, wy, tw, td, totalBarH }) => {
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
              totalBarH + STAGE_PLATE_LIFT,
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
              hoverSettled && activeHoveredCode != null && !isCritical ? 0.55 : 1;

            return (
              <g
                key={station.id}
                data-station={station.id}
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
                    fontSize={Math.round(11 * readableScale(zoom, 11))}
                    fontWeight="600" fill={barFill}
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

        {targetFaces}
        <g data-map-labels="">
          {outlines}
          {drawn.map(l => {
            const at = placed.get(l.id);
            return at ? l.draw({ sx: at.x, sy: at.y }, at.compact) : null;
          })}
          {chips}
        </g>
      </>
    );
    // Handlers read the same props and state that are listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props, painted, accessScene, stationPlacements, levelIndex, nameDensity, tagSpotKey, zoom, flipped, selected, selectedStation, hovered, hoveredLevel, keyboardCode, hoveredStationId, hoverSettled, reduceMotion, labelsShown]);

  // What an inspection card may cover, in scene coordinates; weighted when the card is placed.
  const hasCard = activePulse != null;
  const cardBoxes = useMemo(() => !hasCard ? [] : painted.filter(z => !isFrame(z)).map((z): ScreenBox & { code: string; landmark: boolean } => {
    const { x, y, w, d } = footprintOf(z), top = structureHeight(kindIn(z), levelsIn(z));
    const p = [project(x, y, top, zoom, flipped), project(x + w, y, top, zoom, flipped), project(x, y + d, top, zoom, flipped), project(x + w, y + d, 0, zoom, flipped)];
    return { code: z.location_code, landmark: STATION_ZONES.has(z.zone_type ?? ''), left: Math.min(p[1].sx, p[2].sx), right: Math.max(p[1].sx, p[2].sx), top: p[0].sy, bottom: p[3].sy };
  }), [hasCard, painted, zoom, flipped]);
  // Order blocks beside the floor, with their count and name.
  const stationBoxes = useMemo(() => !hasCard ? [] : stationPlacements.map(({ station, wx, wy, tw, td, totalBarH }): ScreenBox & { id: string } => {
    const p = [project(wx + tw, wy, 0, zoom, flipped), project(wx, wy + td, 0, zoom, flipped)];
    return { id: station.id, left: Math.min(p[0].sx, p[1].sx) - 12, right: Math.max(p[0].sx, p[1].sx) + 12,
      top: project(wx, wy, totalBarH, zoom, flipped).sy - 16, bottom: project(wx + tw, wy + td, 0, zoom, flipped).sy + 20 };
  }), [hasCard, stationPlacements, zoom, flipped]);

  const openNotice = noticePanel != null && notices.some(notice => notice.id === activeSelectedStation);
  const noticeButtons = notices.map(notice => (
            <Box key={notice.id} component="button" type="button" data-map-notice={notice.id} data-notice-tone={notice.look} aria-pressed={activeSelectedStation === notice.id}
              onClick={() => handleStationSelect(notice.id, { x: size.w - offset.x, y: 48 - offset.y, leftX: size.w - offset.x })}
              sx={{ font: 'inherit', fontSize: 12, fontWeight: 600, lineHeight: '18px', minHeight: 28, whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 0.75, px: 1, color: 'var(--ink)', bgcolor: 'var(--bg)',
                border: `1.5px solid ${notice.look === 'default' ? 'var(--rule-2)' : notice.ink}`, borderRadius: '6px', cursor: 'pointer', '&:hover, &[aria-pressed="true"]': { bgcolor: 'var(--surface)' },
                '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '2px' } }}>
              <Box component="span" aria-hidden="true" sx={{ width: 9, height: 9, borderRadius: '2px', bgcolor: notice.ink }} />
              {notice.notice ?? operationalPresentationByStation?.[notice.id]?.primaryBadge?.label ?? `${notice.count} ${notice.label}`}
            </Box>
  ));

  // One camera cluster: over the map, or in the host's toolbar where it would cover bins.
  const cameraPosition: Record<string, string | number> = cameraHost ? { flexWrap: 'wrap', alignItems: 'center' }
    : detailsInCorner ? { position: 'absolute', right: 12, top: 12, zIndex: 2, alignItems: 'center' }
    : { position: 'absolute', right: 12, bottom: 12, flexDirection: 'column' };
  const camera = showControls && <Box data-map-camera="" sx={{ display: 'flex', gap: 0.5, ...cameraPosition }}>
        {[{ label: '+', name: 'Zoom in' }, { label: '−', name: 'Zoom out' }].map(({ label, name }) => (
          <Box component="button" type="button" aria-label={name} title={name} key={label} onClick={() => zoomStep(label === '+')}
            sx={{ width: 28, height: 28, p: 0, fontFamily: 'inherit', '@media (pointer: coarse)': { width: 44, height: 44 }, '&:focus-visible': { outline: '2px solid var(--accent-text)', outlineOffset: '1px' }, display: 'flex', alignItems: 'center', justifyContent: 'center',
              border: '1px solid var(--rule)', borderRadius: 1, cursor: 'pointer', fontSize: 16,
              color: 'var(--ink-3)', bgcolor: 'var(--bg)', '&:hover': { borderColor: 'var(--accent)', color: 'var(--accent-text)' } }}>
            {label}
          </Box>
        ))}
       <Box component="button" type="button" aria-label="Reset view" title="Show the whole floor" onClick={resetViewport}
          sx={{ px: 0.5, py: 0, '@media (pointer: coarse)': { minHeight: 44 }, '&:focus-visible': { outline: '2px solid var(--accent-text)', outlineOffset: '1px' }, height: 22, display: 'flex', alignItems: 'center', justifyContent: 'center',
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
      </Box>;

  return (
    <Box sx={{ display: 'flex', width: '100%', height: '100%', position: 'relative', overflow: 'hidden', bgcolor: 'var(--bg-2)' }}>
      <svg ref={svgRef} width="100%" height="100%"
        style={{ cursor: disablePan ? 'default' : 'grab', userSelect: 'none', display: 'block' }}
        onMouseDown={onCanvasMouseDown} onClick={onCanvasClick}>
        <g transform={`translate(${offset.x},${offset.y})`}>
          {scene}
        </g>
      </svg>

      {detailZone === undefined && notices.length > 0 && (
        <Box sx={{ position: 'absolute', top: 12, right: 12, zIndex: 2, display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 0.75 }}>{noticeButtons}</Box>
      )}
      {detailsInCorner && (
        <Box ref={setCornerZone} data-map-zone="" sx={{ position: 'absolute', top: 12, bottom: 12, right: 12, width: 'min(300px, calc(100% - 24px))', zIndex: 3, pointerEvents: 'none', display: 'flex', flexDirection: 'column',
          justifyContent: 'flex-end', alignItems: 'flex-end', gap: 0.75, '& > *': { pointerEvents: 'auto' } }}>
          {openNotice && <Box sx={{ order: 1, width: '100%', minHeight: 0, overflowY: 'auto' }}>{noticePanel}</Box>}
          {notices.length > 0 && <Box sx={{ order: 2, flexShrink: 0, display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, alignItems: 'flex-end', gap: 0.75 }}>{noticeButtons}</Box>}
        </Box>
      )}

      {/* Zoom controls — hidden in embedded contexts via showControls={false} */}
      {cameraHost ? createPortal(camera, cameraHost) : camera}

      {/* OV-HOVER-02: Location Pulse. Read-only, pointer-transparent, outside
          the projection bbox and auto-fit. Flips left near the right edge and
          clamps vertically so it never leaves the map container. */}
      {activePulse && activePulseAnchor && noticePanel == null && (() => {
        const HOVER_PULSE_WIDTH = 228;
        const PW = isPinnedPulse ? activePulse.table ? Math.max(pinnedPulseWidth ?? 0, Math.min(440, Math.max(368, size.w * 0.5))) : pinnedPulseWidth ?? HOVER_PULSE_WIDTH : HOVER_PULSE_WIDTH;
        const GAP = 14;
        const rows = isPinnedPulse
          ? activePulse.rows.filter(row => row.label !== 'State')
          : activePulse.rows;
        const visibleRows = isPinnedPulse && activePulse.table
          ? rows.filter(row => row.besideTable || row.label === 'Condition' || row.label === 'Coverage')
          : rows;
        const totals = isPinnedPulse ? activePulse.table?.rows.find(row => row.summary) : undefined;
        const detailRows = isPinnedPulse ? activePulse.table?.rows.filter(row => row !== totals) ?? [] : [];
        const stateLine = isPinnedPulse
          ? activePulse.rows.find(row => row.label === 'State')?.value ?? activePulse.subtitle
          : activePulse.subtitle;
        const ax = activePulseAnchor.x + offset.x;
        const ay = activePulseAnchor.y + offset.y;
        const alx = activePulseAnchor.leftX + offset.x;
        const flipLeft = ax + GAP + PW > size.w - 8;
        const left = Math.max(8, Math.min(flipLeft ? alx - GAP - PW : ax + GAP, size.w - Math.min(PW, Math.max(0, size.w - 16)) - 8));
        // Every row is shown while the visible map has room for it. Otherwise the card ends after a complete row, says how
        // many there are, and leads to the full list; without one, all rows stay and scroll.
        const tallest = detailZone !== undefined ? Infinity : Math.max(140, Math.min(size.h, visibleCanvasBottom || size.h) - 16);
        // Discrepancies come first, so that the bounded preview can never be the reason one is missed.
        const allMatches = isPinnedPulse ? [...activePulse.matches ?? []].sort((a, b) => Number(!!b.critical) - Number(!!a.critical)) : [];
        const allLocations = detailRows.filter(row => row.isLocation), allProducts = detailRows.filter(row => !row.isLocation).sort((a, b) => Number(b.tone === 'critical') - Number(a.tone === 'critical'));
        const criticalProducts = allProducts.filter(row => row.tone === 'critical').length + allMatches.filter(m => m.critical).length;
        const previewSize = Math.max(3, criticalProducts);
        const lines = (text: string, perLine: number) => Math.min(2, Math.ceil(text.length / perLine));
        const nameChars = Math.floor((Math.min(PW, size.w || PW) - 212) / 6.4), rowH = (row: { label: string }) => 9 + 16 * lines(row.label, nameChars), matchH = (m: { title: string; detail: string | null }) => 24 + 14 * lines([m.title, m.detail].filter(Boolean).join(' · '), 52);
        const fixedH = 44 + (stateLine ? 16 : 0) + (activePulse.qualification ? 16 : 0) + visibleRows.length * 22 + (visibleRows.length && detailRows.length ? 7 : 0) + (isPinnedPulse ? 0 : (activePulse.preview?.length ?? 0) * 21)
          + (totals ? (totals.label === 'Total' ? 62 : 79) : 0) + (allLocations.length ? 24 : 0) + (allProducts.length ? 24 : 0) + (allMatches.length ? 8 : 0);
        const actionH = pinnedAction && isPinnedPulse ? 30 : 0, sum = (heights: number[]) => heights.reduce((a, b) => a + b, 0);
        const wanted = fixedH + actionH + sum(allMatches.map(matchH)) + sum(allLocations.map(rowH)) + sum(allProducts.map(rowH));
        const viewAll = isPinnedPulse && activeSelectedLocation != null && onViewAllProducts && size.h > 0 && (wanted > tallest || allProducts.length + allMatches.length > previewSize) ? () => onViewAllProducts(activeSelectedLocation) : null;
        let room = tallest - fixedH - 36 - (pinnedAction?.opensDetail ? 0 : actionH);
        const take = <T,>(rows: readonly T[], height: (row: T) => number) => {
          if (!viewAll) return rows;
          const count = rows.findIndex(row => (room -= height(row)) < 0);
          if (count >= 0) room = -1;
          return count < 0 ? rows : rows.slice(0, count);
        };
        const pinnedMatches = take(allMatches, (m) => matchH(m)), shownLocations = take(allLocations, (row) => rowH(row)), shownProducts = take(viewAll ? allProducts.slice(0, Math.max(0, previewSize - pinnedMatches.length)) : allProducts, (row) => rowH(row));
        const productCount = allProducts.length + allMatches.length;
        const remainder = viewAll ? [
          ...(shownLocations.length < allLocations.length ? [`${shownLocations.length} of ${allLocations.length} locations`] : []),
          ...(productCount > shownProducts.length + pinnedMatches.length ? [`+ ${productCount - shownProducts.length - pinnedMatches.length} more products`] : []),
        ].join(' · ') : null;
        const sections = [{ heading: 'Locations', rows: shownLocations }, { heading: activePulse.table?.columns[0] ?? '', rows: shownProducts }].filter(section => section.rows.length > 0);
        const cardH = viewAll ? Math.min(tallest, wanted) : wanted, bottomEdge = isPinnedPulse && size.h > 0 ? tallest + 16 : size.h;
        const estH = isPinnedPulse && size.h > 0 ? Math.min(cardH, tallest) : cardH;
        const beside = { left, top: Math.max(8, Math.min(ay - estH / 2, bottomEdge - estH - 8)) };
        // The card stays beside its location unless it would cover a destination, a problem or a search result there.
        const focus = (isPinnedPulse ? activeSelectedLocation : activeHoveredCode) ?? '';
        const subject = rackLevelHostOf(focus, levelIndex) ?? focus;
        const destination = destinationHighlight ? rackLevelHostOf(destinationHighlight.locationCode, levelIndex) ?? destinationHighlight.locationCode : null;
        const importance = (code: string) => code === subject ? 12 : code === destination ? 9
          : (problemByLocation?.[code] ?? 0) > 0 || workStateByLocation?.[code] || levelIndex.get(code)?.some(l => workStateByLocation?.[l.code]) || ['critical', 'warning', 'stale'].includes(operationalStateByLocation?.[code] ?? '') ? 5
          : searchMatchCodes?.has(code) || levelIndex.get(code)?.some(l => searchMatchCodes?.has(l.code)) ? 3 : 0;
        const seen = { left: -offset.x, top: -offset.y, right: size.w - offset.x, bottom: size.h - offset.y };
        const avoid = cardBoxes.filter(b => b.right > seen.left && b.left < seen.right && b.bottom > seen.top && b.top < seen.bottom).map(b => ({
          left: b.left + offset.x, top: b.top + offset.y, bottom: b.bottom + offset.y,
          // Room for the level chooser at the edge of the rack.
          right: b.right + offset.x + (b.code === subject && levelIndex.get(b.code)?.length ? 28 : 0), weight: importance(b.code) || (b.landmark ? 3 : 0.4),
        }));
        const stationId = isPinnedPulse ? activeSelectedStation : hoveredStationId;
        for (const b of stationBoxes) avoid.push({ left: b.left + offset.x, right: b.right + offset.x, top: b.top + offset.y, bottom: b.bottom + offset.y,
          weight: !focus && b.id === stationId ? 12 : ['critical', 'warning', 'stale'].includes(operationalStateByStation?.[b.id] ?? '') ? 5 : 3 });
        if (notices.length) avoid.push({ left: size.w - 220, right: size.w, top: 0, bottom: 12 + notices.length * 36, weight: notices.some(n => n.id === stationId) && !focus ? 12 : 3 });
        const own = avoid.find(b => b.weight === 12);
        const cardWidth = Math.min(PW, Math.max(0, size.w - 16)), fitX = (x: number) => Math.max(8, Math.min(x, size.w - cardWidth - 8)), fitY = (y: number) => Math.max(8, Math.min(y, bottomEdge - estH - 8));
        const rightX = fitX((own?.right ?? ax) + GAP), leftX = fitX(alx - GAP - PW), midX = fitX((ax + alx) / 2 - PW / 2);
        const above = fitY((own?.top ?? ay) - estH - 10), below = fitY((own?.bottom ?? ay) + 10);
        const { left: cardLeft, top } = size.w <= 0 || size.h <= 0 ? beside : placeCard([beside,
          ...[rightX, leftX].flatMap(x => [beside.top, above, below].map(y => ({ left: x, top: y }))),
          { left: midX, top: above }, { left: midX, top: below },
          // A selection may move its card to a free corner; a passing hover keeps it close.
          ...(isPinnedPulse ? [size.w - cardWidth - 8, 8] : []).flatMap(x => [8, size.h - estH - 8].map(y => ({ left: fitX(x), top: fitY(y) }))),
          // Then the nearest open floor. A passing hover looks no further than one card away.
          ...[0, 1, 2, 3, 4, 5, 6].flatMap(i => [0, 1, 2, 3, 4].map(j => ({ left: fitX(8 + (i / 6) * (size.w - cardWidth - 16)), top: fitY(8 + (j / 4) * (size.h - estH - 16)) })))
            .map(at => ({ ...at, far: Math.hypot(at.left - beside.left, at.top - beside.top) }))
            .filter(at => isPinnedPulse || at.far < PW * 1.3).sort((a, b) => a.far - b.far),
        ], { w: cardWidth, h: estH }, avoid);
        // A hover preview never scrolls: it names as many products as the map has room for, always the discrepancies, and counts the rest.
        const preview = isPinnedPulse ? [] : activePulse.preview ?? [];
        const previewRoom = size.h > 0 ? Math.max(1, Math.floor((size.h - 170) / 18)) : 3;
        const previewShown = preview.slice(0, Math.max(previewRoom, preview.filter(row => row.tone === 'critical').length));
        const previewMore = isPinnedPulse ? 0 : (activePulse.previewRemainder ?? 0) + preview.length - previewShown.length;
        const card = (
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
              position: 'absolute', left: cardLeft, top, width: PW, maxWidth: 'calc(100% - 16px)', zIndex: 3,
              pointerEvents: isPinnedPulse ? 'auto' : 'none',
              border: isPinnedPulse ? '1px solid var(--rule-2)' : '1px solid var(--rule)',
              borderRadius: isPinnedPulse ? '10px' : '6px',
              bgcolor: isPinnedPulse ? 'var(--surface)' : 'var(--bg)',
              px: isPinnedPulse ? 1.5 : 1.15,
              py: isPinnedPulse ? 1.25 : 0.9,
              boxShadow: isPinnedPulse ? '0 6px 20px rgba(0,0,0,0.18)' : '0 4px 14px rgba(0,0,0,0.28)',
              // Pinned cards also respect the viewport bottom. Keep the anchor
              // fixed and scroll only the rows below the title / close control.
              maxHeight: isPinnedPulse ? Math.max(0, Math.min(size.h, visibleCanvasBottom) - top - 8) : 'none',
              boxSizing: isPinnedPulse ? 'border-box' : undefined,
              display: 'flex',
              flexDirection: 'column',
              overflow: isPinnedPulse ? 'hidden' : 'visible',
              // Long unbroken identifiers break inside the fixed-width card.
              overflowWrap: 'anywhere',
              wordBreak: 'break-word',
              // In the corner it keeps to the room beside the floor: name and way on first, the rest scrolls.
              ...(detailZone ? { position: 'static', flexShrink: 0, width: '100%', maxWidth: 'none', ...(isPinnedPulse ? { maxHeight: 'clamp(132px, 26%, 216px)', overflowY: 'auto' } : {}),
                '& > *': { flexShrink: 0, order: 2 }, '& > :first-of-type': { order: 0 }, '& > [data-map-action]': { order: 1 }, '& > [data-card-rows]': { overflowY: 'visible' } } : {}),
            }}
          >
            <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, flexShrink: 0 }}>
              <Typography sx={{ flex: 1, minWidth: 0, fontSize: isPinnedPulse ? 14 : 11, lineHeight: 1.35, fontWeight: 600, color: 'var(--ink)', fontFamily: 'monospace' }}>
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
              <Typography sx={{ fontSize: isPinnedPulse ? 11.5 : 10, color: 'var(--ink-2)', flexShrink: 0 }}>
                {activePulse.qualification}
              </Typography>
            )}
            {stateLine && (
              <Typography sx={{ fontSize: isPinnedPulse ? 11.5 : 10, color: 'var(--ink-3)', flexShrink: 0 }}>
                {stateLine}
              </Typography>
            )}
            {totals && (
              <Box role="group" aria-label={totals.label} sx={{ flexShrink: 0, mt: 1, pt: 1, borderTop: '1px solid var(--rule)' }}>
                {totals.label !== 'Total' && <Typography sx={{ fontSize: 11, color: 'var(--ink-3)', mb: 0.25 }}>{totals.label}</Typography>}
                <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 1 }}>
                  {totals.values.map((value, i) => (
                    <Box key={i} sx={{ minWidth: 0 }}>
                      <Typography component="span" sx={{ display: 'block', fontSize: 11, color: 'var(--ink-3)', lineHeight: 1.3 }}>{activePulse.table!.columns[i + 1]}</Typography>
                      <Typography component="span" sx={{ display: 'block', fontSize: value == null ? 13 : 19, fontWeight: 600, lineHeight: '26px', fontVariantNumeric: 'tabular-nums',
                        color: value != null && value < 0 ? 'var(--critical-ink)' : value == null ? 'var(--ink-3)' : 'var(--ink)' }}>{value == null ? totals.missing ?? 'No stock record' : value.toLocaleString()}</Typography>
                    </Box>
                  ))}
                </Box>
              </Box>
            )}
            <Box data-card-rows="" tabIndex={isPinnedPulse && !viewAll && (detailZone || wanted > tallest) ? 0 : undefined} sx={{ borderTop: '1px solid var(--rule)', mt: 0.75, pt: 0.75, minHeight: 0, overflowY: !isPinnedPulse ? 'visible' : 'auto', '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '-2px' },
              ...(totals && !pinnedMatches.length && !visibleRows.length && !detailRows.length ? { display: 'none' } : {}) }}>
              {pinnedMatches.length > 0 && (
                <Box component="ul" aria-label="Matching products" sx={{ listStyle: 'none', m: 0, p: 0, mb: 0.75, display: 'flex', flexDirection: 'column', '& > li + li': { borderTop: '0.5px solid var(--rule)' } }}>
                  {pinnedMatches.map((m) => {
                    const body = (
                      <>
                        <Box sx={{ minWidth: 0, flex: 1, textAlign: 'left' }}>
                          <Typography component="span" sx={{ fontSize: 12, fontWeight: 500, color: 'var(--ink)', lineHeight: 1.3 }}>{m.title}</Typography>
                          {m.detail && <Typography component="span" sx={{ fontSize: 11, color: 'var(--ink-3)', lineHeight: 1.3 }}>{` · ${m.detail}`}</Typography>}
                          <Typography sx={{ fontSize: 11.5, fontVariantNumeric: 'tabular-nums', lineHeight: 1.35, color: m.critical ? 'var(--critical-ink)' : 'var(--ink-2)' }}>{m.quantity}</Typography>
                        </Box>
                      </>
                    );
                    const rowSx = { display: 'flex', alignItems: 'center', gap: 0.75, width: '100%', px: 0, py: 0.5, borderRadius: '5px' } as const;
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
              {!isPinnedPulse && visibleRows.length > 0 && (
                <Box data-card-metrics="" sx={{ display: 'grid', gridTemplateColumns: `repeat(${Math.min(3, visibleRows.length)}, minmax(0, 1fr))`, gap: 1, mb: previewShown.length ? 0.5 : 0 }}>
                  {visibleRows.map((r, i) => (
                    <Box key={i} sx={{ minWidth: 0 }}>
                      <Typography sx={{ fontSize: 10, color: 'var(--ink-3)', lineHeight: 1.3 }}>{r.label}</Typography>
                      <Typography sx={{ fontSize: 12, fontWeight: 600, fontVariantNumeric: 'tabular-nums', lineHeight: 1.4,
                        color: r.tone === 'critical' ? 'var(--critical-ink)' : r.tone === 'warning' ? 'var(--accent)' : r.tone === 'muted' ? 'var(--ink-3)' : 'var(--ink)' }}>{r.value}</Typography>
                    </Box>
                  ))}
                </Box>
              )}
              {[...(isPinnedPulse ? visibleRows : []), ...previewShown].map((r, i) => (
                <Box key={i} sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, py: 0.25 }}>
                  <Typography sx={{ fontSize: isPinnedPulse ? 12 : 10, color: 'var(--ink-3)', minWidth: 0 }}>{r.label}</Typography>
                  <Typography sx={{
                    fontSize: isPinnedPulse ? 12 : 10, fontFamily: isPinnedPulse ? 'inherit' : 'monospace', fontVariantNumeric: 'tabular-nums', textAlign: 'right', minWidth: 0, ...(isPinnedPulse ? { flexShrink: 0, maxWidth: '65%' } : {}),
                    color: r.tone === 'critical' ? 'var(--critical-ink)'
                         : r.tone === 'warning'  ? 'var(--accent)'
                         : r.tone === 'muted'    ? 'var(--ink-3)'
                         : 'var(--ink)',
                  }}>{r.value}</Typography>
                </Box>
              ))}
              {sections.length > 0 && (
                <Box component="table" sx={{ width: '100%', mt: visibleRows.length || pinnedMatches.length ? 0.75 : 0, borderCollapse: 'collapse', tableLayout: 'fixed', fontSize: 12, fontVariantNumeric: 'tabular-nums',
                  '& th, & td': { py: 0.5, lineHeight: '16px', px: 0, verticalAlign: 'top', textAlign: 'right' }, '& th:first-of-type': { textAlign: 'left', pr: 1, overflowWrap: 'anywhere' },
                  '& thead th': { fontSize: 11, fontWeight: 500, color: 'var(--ink-3)', pt: 0 }, '& tbody tr': { borderTop: '0.5px solid var(--rule)' } }}>
                  <colgroup><col /><col style={{ width: 56 }} /><col style={{ width: 60 }} /><col style={{ width: 60 }} /></colgroup>
                  <thead><tr>
                    <th scope="col">{sections[0].heading}</th>
                    {activePulse.table!.columns.slice(1).map(column => <th key={column} scope="col">{column}</th>)}
                  </tr></thead>
                  {sections.map((section, k) => (
                    <tbody key={section.heading}>
                      {k > 0 && <tr><Box component="th" scope="colgroup" colSpan={4} sx={{ fontSize: 11, fontWeight: 500, color: 'var(--ink-3)' }}>{section.heading}</Box></tr>}
                      {section.rows.map((row, i) => (
                        <tr key={`${row.label}-${i}`}>
                          <th scope="row" title={row.label} style={{ fontWeight: 400, color: row.tone === 'critical' ? 'var(--critical-ink)' : 'var(--ink)' }}>
                            <Box component={row.variantId && onInspectProduct ? 'button' : 'span'} {...(row.variantId && onInspectProduct ? { type: 'button', onClick: () => onInspectProduct(row.variantId!) } : {})}
                              sx={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', font: 'inherit', lineHeight: '16px', textAlign: 'left', color: 'inherit', bgcolor: 'transparent', border: 0, p: 0,
                                ...(row.variantId && onInspectProduct ? { cursor: 'pointer', '&:hover': { textDecoration: 'underline' }, '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '1px' } } : {}) }}>{row.label}</Box>
                          </th>
                          {row.values.map((value, j) => <td key={j} style={{ color: row.tone === 'critical' ? 'var(--critical-ink)' : value == null ? 'var(--ink-3)' : 'var(--ink)' }}>{value == null ? row.missing ?? 'No stock record' : value.toLocaleString()}</td>)}
                        </tr>
                      ))}
                    </tbody>
                  ))}
                </Box>
              )}
            </Box>
            {previewMore > 0 && (
              <Typography sx={{ fontSize: 10, color: 'var(--ink-3)' }}>
                +{previewMore} more · select for all SKUs
              </Typography>
            )}
            {viewAll && (
              <Box sx={{ flexShrink: 0, display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1, mt: 0.75, pt: 0.75, borderTop: '1px solid var(--rule)' }}>
                <Typography sx={{ fontSize: 11.5, color: 'var(--ink-3)' }}>{remainder}</Typography>
                <Box component="button" type="button" onClick={viewAll} sx={{ flexShrink: 0, border: 0, bgcolor: 'transparent', color: 'var(--accent-text)', cursor: 'pointer', font: 'inherit', fontSize: 12, fontWeight: 600, p: 0, '&:hover': { opacity: 0.78 } }}>
                  View all products →
                </Box>
              </Box>
            )}
            {isPinnedPulse && pinnedAction && !(viewAll && pinnedAction.opensDetail) && (
              <Box
                component="button"
                type="button"
                data-map-action=""
                onClick={pinnedAction.onClick}
                sx={{
                  flexShrink: 0,
                  alignSelf: 'flex-start',
                  mt: 0.9,
                  border: 'none',
                  bgcolor: 'transparent',
                  color: 'var(--accent-text)',
                  cursor: 'pointer',
                  fontSize: 12,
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
        return detailZone === undefined ? card : detailZone && createPortal(card, detailZone);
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
                    fill="var(--space-azure)"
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

      {legendPlacement === 'top' ? (legendHere && legendHere.length > 0 && <TopMapLegend items={legendHere} />)
        : (contextualNames || (legendHere && legendHere.length > 0)) && <MapLegend items={legendHere ?? []} height={size.h} offer={legendOffer}
        labels={contextualNames && hostLabelsShown === undefined ? { shown: labelsShown, onToggle: toggleLabels } : undefined} />}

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
           <Typography sx={{ fontSize: 12, color: 'var(--ink-4)' }}>{summaryCounts.unknown} without a stock record</Typography>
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
  const kind = kindOf(zone), levels = levelsOf(zone), wh = structureHeight(kind, levels);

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
          code={zone.location_code}
          kind={kind}
          zoneType={zone.zone_type ?? 'storage'}
          levels={levels}
          view={{ x: 0, y: 0, w: ww, d: wd, zoom, flipped: false }}
          isSelected={false}
          isInactive={!zone.active}
          onClick={() => {}}
        />
        <LocationName text={zone.location_code} at={project(ww * (kind === 'rack' ? 0.4 : 0.5), wd * 0.5, surfaceHeight(kind, levels), zoom)} size={9} />
      </g>
    </svg>
  );
}
