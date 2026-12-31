// modules/floor-planning/src/ui/components/CanvasEditor.tsx
/**
 * CanvasEditor — 2D SVG floor plan editor (Phase 2)
 * ---------------------------------------------------
 * Canvas-first workspace with responsive editing context:
 *   LEFT  — ComponentPalette: compact component rows + anchored placement popover
 *   CENTER — SVG canvas: positioned racks, pan/zoom, drag-to-reposition, metre rulers
 *   RIGHT  — editing context, floating over the plan so the canvas never changes size
 *
 * Coordinate system: metres from top-left origin, rendered at SCALE px/m.
 * Grid spacing and snapping: precision.ts (MAP-02 M03).
 * Collision: warehouse zones are frames (no collision). All other zones clamp
 * to nearest non-overlapping edge during drag and resize.
 *
 * Phase 3: same WarehouseLocation data feeds Three.js renderer unchanged.
 */
import { ZONE_COLORS, ZONE_STROKE, zoneRGBA } from './zoneColors.js';
import { memo, useState, useRef, useCallback, useEffect, useLayoutEffect, useMemo, type ReactNode } from 'react';
import { Alert, Box, Typography, Divider, Chip, IconButton, Paper, TextField, InputAdornment, Button, Popper, ToggleButton, ToggleButtonGroup } from '@mui/material';
import {
  X, Copy, Trash2, Tag, Settings2, MousePointer2, BoxSelect, Hand, MapPinOff, Power, RotateCw,
  PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, ChevronRight, RotateCcw } from 'lucide-react';
import type { WarehouseZone } from '../pages/FloorPlanningModuleFT2.js';
import { RACK_LEVEL_EXCLUDED_ZONE_TYPES, accessAreas, accessRegions, openBorders, accessSpaceOffered, accessWarnings, formatLocationAddress, frontSide, hasAccessSpace, rackLevelAssignmentOffered, rackLevelErrorMessage, rackLevelIndex, suggestChildPositionCode } from '@lasyncro/shared';
import {
  AccessRegionShape,
  DecisionConfirmationModal,
  mapObjects,
  clampViewportOffset, preserveViewport, zoomViewportAt, zoomViewportAtCenter,
  DEFAULT_COMPONENT_FOOTPRINT as componentFootprint,
  SpotlightCoachMark,
  WarehouseLocationType,
  FilterChipGroup,
  CompactSelect,
} from '@lasyncro/shared/ui';
import { IsometricCanvas } from './IsometricCanvas.js';
import {
  componentFootprintEdge,
  parseGeometryInput, geometryErrorMessage, refusalMessage, type GeometryInputField,
  componentsExcludedByResize,
  projectWarehouseRoot,
  warehouseRootOrigin,
} from './warehouseBoundary.js';
import { nearestFreePosition, noRoomMessage, overlappingPairs, toMillimetre, worsenedOverlapCodes, zoneRect, zonesOutsideFloor, type FloorRect } from './floorSpace.js';
import {
  COMPONENT_GUIDANCE,
  FLOOR_PLANNING_COMPONENT_GROUPS,
  FLOOR_PLANNING_COMPONENTS,
  nextFloorPlanningLocationCode,
  type FloorPlanningComponentDefinition,
} from './floorPlanningComponents.js';
import { COACH_CARD_SX, COMPONENT_ICONS, FirstLocationSpotlight, GuidanceFooter } from './ComponentGuidance.js';
import { FloorSummary } from './FloorSummary.js';
import { PLAN_NAME_SIZE, PlanShape, componentInk, componentLabel, nearestSide, drawnZone, planNameSizes, planNames, planNameWidth, zoneChannel, type PlanName } from './PlanShapes.js';
import {
  INSPECTOR_WIDTH, NARROW_WORKSPACE_QUERY, PALETTE_STRIP_WIDTH, PALETTE_WIDTH, PANEL_GAP, PANEL_SX,
} from './workspaceLayout.js';
import { MultiplyPanel } from './MultiplyPanel.js';
import { initialMultiplyForm, planMultiply, type MultiplyForm } from './multiplyPlan.js';
import {
  DEFAULT_PRECISION, aisleOf, boundsOf, freeDelta, gridLineSteps, limitStep, measureGap, planArrange, planGap, rotateQuarter, snapToObjects, snapToStep, withLinked,
  type ArrangeAction, type ArrangePlan, type Moves, type PrecisionSettings,
} from './precision.js';
import { ArrangeButtons, GapFields, PrecisionMenu, type GapState } from './PrecisionControls.js';

// ── Constants ────────────────────────────────────────────────────────────────
const SCALE      = 60;
const SNAP       = 0.1;
const MIN_ZOOM   = 0.3;
const MAX_ZOOM   = 3.0;
const CANVAS_W   = 20;
const CANVAS_H   = 15;
const RULER_SIZE = 24;
const DEFAULT_VIEWPORT = { zoom: 1, offset: { x: 40, y: 40 } };
const VIEWPORT_PADDING_RATIO_PER_SIDE = 0.05;
/** 01.2: a pause this long ends a series of arrow keys and saves it once. */
const NUDGE_PAUSE_MS = 500;
/** A press that moves less is a click: it never moves a location. */
const DRAG_START_PX = 3;
/** Escape belongs to these; no shortcut acts in them. */
const OWN_KEYS = 'input,textarea,select,[contenteditable="true"],[role="dialog"],[role="menu"],[role="listbox"]';
const TOOL_BUTTON_SX = {
  height: 26, display: 'flex', alignItems: 'center', justifyContent: 'center', p: 0, border: '1px solid var(--rule)', borderRadius: 1, cursor: 'pointer',
  font: 'inherit', color: 'var(--ink-3)', bgcolor: 'var(--bg)', '&:hover': { borderColor: 'var(--accent)', color: 'var(--accent-text)' },
  '&:focus-visible': { outline: '2px solid var(--accent-text)', outlineOffset: '1px' },
} as const;
// Field pairs wrap according to the actual panel width, including overlay width.
const FIELD_GRID_SX = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 112px), 1fr))', gap: 1 } as const;
const FIELD_SX = { minWidth: 0, width: '100%', '& .MuiInputLabel-root, & .MuiOutlinedInput-notchedOutline': { fontSize: 13 }, '& .MuiInputBase-root': { minWidth: 0 }, '& .MuiInputBase-input': { minWidth: 0, width: '100%' } } as const;

const SECTION_SX = { fontSize: 12, fontWeight: 600, color: 'var(--ink)' } as const;
const QUIET_BUTTON_SX = { minWidth: 0, minHeight: 28, px: 1.25, py: 0, fontSize: 11, fontWeight: 500, textTransform: 'none', color: 'var(--ink-2)', borderColor: 'var(--rule-2)', '&:hover': { borderColor: 'var(--accent-text)', color: 'var(--accent-text)' } } as const;
/** C4: one look for every action on a location. Only the border answers to hover and press. */
const ACTION_BUTTON_SX = {
  minWidth: 0, minHeight: 32, px: 0.75, py: 0, fontSize: 11, fontWeight: 500, textTransform: 'none', whiteSpace: 'nowrap',
  color: 'var(--ink)', backgroundColor: 'transparent', borderColor: 'var(--rule-2)', transition: 'border-color 140ms ease',
  '& .MuiButton-startIcon': { ml: 0, mr: 0.625 },
  '&:hover': { borderColor: 'var(--ink-3)', backgroundColor: 'transparent' },
  '&:active': { borderColor: 'var(--ink)' },
  '&.Mui-focusVisible': { outline: '2px solid var(--accent-text)', outlineOffset: '1px' },
  '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
} as const;
/** The label stands inside the field, so a pair of fields takes one short row. */
const INLINE_FIELD_SX = { minWidth: 0, width: '100%', '& .MuiOutlinedInput-root': { minWidth: 0, px: 1, bgcolor: 'var(--surface)', borderRadius: '6px' }, '& .MuiFormHelperText-root': { mx: 0, fontSize: 11 } } as const;
const INLINE_INPUT = { fontFamily: 'monospace', fontSize: 12, padding: '6px 0', textAlign: 'right' } as const;

export type FloorPlanningViewport = {
  zoom: number;
  offset: { x: number; y: number };
};

type WarehouseBounds = Pick<WarehouseZone, 'position_x' | 'position_y' | 'width' | 'depth'>;

function hasUsableWarehouseBounds(warehouse: WarehouseBounds | null | undefined): warehouse is WarehouseBounds {
  return !!warehouse
    && warehouse.position_x != null
    && warehouse.position_y != null
    && Number.isFinite(Number(warehouse.position_x))
    && Number.isFinite(Number(warehouse.position_y))
    && Number.isFinite(Number(warehouse.width))
    && Number(warehouse.width) > 0
    && Number.isFinite(Number(warehouse.depth))
    && Number(warehouse.depth) > 0;
}

export function fitWarehouseToViewport(
  warehouse: WarehouseBounds | null | undefined,
  viewportWidth: number,
  viewportHeight: number,
): FloorPlanningViewport | null {
  const x = Number(warehouse?.position_x);
  const y = Number(warehouse?.position_y);
  const width = Number(warehouse?.width);
  const depth = Number(warehouse?.depth);
  if (!hasUsableWarehouseBounds(warehouse)) {
    return DEFAULT_VIEWPORT;
  }

  if (
    !Number.isFinite(viewportWidth) || viewportWidth <= 0
    || !Number.isFinite(viewportHeight) || viewportHeight <= 0
  ) {
    return null;
  }

  const usableWidth = viewportWidth * (1 - VIEWPORT_PADDING_RATIO_PER_SIDE * 2);
  const usableHeight = viewportHeight * (1 - VIEWPORT_PADDING_RATIO_PER_SIDE * 2);
  // GH-1176: auto-fit shows the COMPLETE boundary, so it is not floored at
  // the manual MIN_ZOOM — a large warehouse would otherwise start clipped.
  const zoom = Math.min(
    MAX_ZOOM,
    Math.min(usableWidth / (width * SCALE), usableHeight / (depth * SCALE)),
  );

  return {
    zoom,
    offset: {
      x: (viewportWidth - width * SCALE * zoom) / 2 - x * SCALE * zoom,
      y: (viewportHeight - depth * SCALE * zoom) / 2 - y * SCALE * zoom,
    },
  };
}

// FP-01: exported so FloorPlanningModuleFT2.tsx (Setup > List view) can
// reuse the same zone_type -> colour mapping as the Canvas view, instead
// of duplicating a second colour map that could drift out of sync.

export { ZONE_COLORS, ZONE_STROKE } from './zoneColors.js';

function snapV(v: number): number {
  return Number((Math.round(v / SNAP) * SNAP).toFixed(3));
}

// ── Types ────────────────────────────────────────────────────────────────────
interface DragState {
  locationCode: string;
  startMouseX: number;
  startMouseY: number;
  startPosX: number;
  startPosY: number;
  moved?: boolean;
  /** There is no room where it is held now; a release puts it back. */
  blocked?: boolean;
  /** The camera at the start, so that scrolling or zooming during a drag keeps the grabbed point under the pointer. */
  startOffset: { x: number; y: number };
  startZoom: number;
  groupStartPositions?: Record<string, { x: number; y: number }>;
}

interface PanState {
  startMouseX: number;
  startMouseY: number;
  startOffsetX: number;
  startOffsetY: number;
}

type CanvasMode = 'pointer' | 'marquee' | 'pan';

interface MarqueeState {
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
  shiftKey: boolean;
  /** 01.5: started on empty floor in Pointer mode; nothing is drawn until it moves. */
  fromPointer?: boolean;
  baseSelection: Set<string>;
}

interface ResizeState {
  locationCode: string;
  edge: 'se' | 'e' | 's';
  startMouseX: number;
  startMouseY: number;
  startW: number;
  startD: number;
}

interface CanvasEditorProps {
  /** Remains off until structural-parent Stow protection is certified. */
  allowChildPositionConfiguration?: boolean;
  /** Package 4 — optional addressable rack-level assignment. */
  allowRackLevelAssignment?: boolean;
  minimumMappingReady?: boolean | null;
  /** 09.4: the location selected on the map when the editor opens. */
  initialSelection?: string;
  onSelectionChange?: (locationCodes: string[]) => void;
  /** 11.16: whether this person has dismissed the spotlight on the first stock location, and how to remember it. */
  firstLocationGuidance?: { dismissed: boolean; onDismiss: () => void };
  zones: WarehouseZone[];
  onEditingBlockedChange?: (blocked: boolean) => void;
  onUpdateZone?: (locationCode: string, payload: {
    position_x?: number | null;
    position_y?: number | null;
    width?: number | null;
    depth?: number | null;
    orientation?: number;
    rack_levels?: number | null;
    zone_type?: string | null;
    dock_face?: 'north' | 'south' | 'east' | 'west' | 'none' | null;
    access_front_m?: number | null;
    access_rear_m?: number | null;
    // Location lifecycle — already accepted by useUpdateZone's UpdateZonePayload.
    active?: boolean;
  }) => Promise<void>;
  onUpdateZonePositions?: (positions: Array<{
    location_code: string;
    position_x: number;
    position_y: number;
  }>) => Promise<void>;
  /** MAP-05 S3: what racks and stations move with on the plan. It never changes their identity. */
  onUpdateLayoutGroup?: (locationCodes: string[], state: 'inherited' | 'grouped' | 'independent', aisleCode?: string) => Promise<void>;
  onDeleteZone?: (locationCode: string) => Promise<void>;
  /** With `moveChildrenTo`, what is inside the deleted locations goes there first. */
  onDeleteZones?: (locationCodes: string[], moveChildrenTo?: string) => Promise<{
    success: true;
    deleted: number;
  }>;
  /** Several locations at once, all or none. Without it, one location at a time. */
  onSetZonesActive?: (locationCodes: string[], active: boolean) => Promise<void>;
  /** One offset per copy of the whole selection; `location_code` names a single copy. */
  /** PLAN-ACCESS-01: false edits one location at a time: no Marquee, group selection or Multiply. */
  advancedEditing?: boolean;
  onDuplicateZones?: (payload: {
    location_codes: string[];
    offset?: { x: number; y: number };
    offsets?: Array<{ x: number; y: number }>;
    location_code?: string;
  }) => Promise<{
    success: true;
    created: Array<{
      source_location_code: string;
      location_code: string;
    }>;
  }>;
  // FP-16 follow-up: mirrors the FloorPlanningModuleFT2 interface fix —
  // usePrintBarcode's mutationFn resolves the fetched label Blob
  // (responseType: 'blob'), not void. Usage at line 472 is fire-and-forget
  // (no await/.then chain), so widening this return type is safe.
  onPrintBarcode?: (locationCode: string) => Promise<Blob>;
  onCreateZone?: (payload: { 
    location_code: string; 
    type: WarehouseLocationType; 
    zone_type?: string; 
    position_x?: number; 
    position_y?: number; 
    width?: number; 
    depth?: number;
    rack_levels?: number;
    parent_location_code?: string;
    barcode?: string;
    rack_level?: number;
  }) => Promise<void>;
  // FP-04: Canvas no longer embeds its own 3D preview — IsometricCanvas
  // already renders full-featured (with occupancy/stock-out overlays) on
  // the Map tab. This callback lets Canvas hand off to that existing view
  // instead of duplicating a stripped-down copy of it.
  onViewIn3D?: () => void;
}

function isSelectableZone(zone: WarehouseZone | undefined): zone is WarehouseZone {
  return !!zone && zone.type !== 'warehouse';
}

/** Every location with these codes and everything inside them, each parent before what it holds. */
function withInside(codes: readonly string[], zones: readonly WarehouseZone[]): WarehouseZone[] {
  const children = new Map<string, WarehouseZone[]>();
  for (const zone of zones) if (zone.parent_location_code) children.set(zone.parent_location_code, [...(children.get(zone.parent_location_code) ?? []), zone]);
  const found = new Map<string, WarehouseZone>();
  const visit = (zone: WarehouseZone) => {
    if (found.has(zone.location_code)) return;
    found.set(zone.location_code, zone);
    (children.get(zone.location_code) ?? []).sort((a, b) => a.location_code.localeCompare(b.location_code)).forEach(visit);
  };
  zones.filter(zone => codes.includes(zone.location_code)).forEach(visit);
  return [...found.values()];
}

const nameSome = (codes: readonly string[]) => codes.length > 12 ? `${codes.slice(0, 12).join(', ')} and ${codes.length - 12} more` : codes.join(', ');

/** A refusal in the merchant's words, raised before anything is sent. */
class EditorNotice extends Error {}

const ERROR_MS = 8000;
/**
 * 13.1 to 13.4: why an action was refused. It leaves after 8 seconds or when dismissed, and waits while it is
 * pointed at or has focus. Warnings about the layout and about a field have their own place and stay.
 */
function TransientError({ message, id, onDismiss }: { message: string; id: number; onDismiss: (hadFocus: boolean) => void }) {
  const [hovered, setHovered] = useState(false), [focused, setFocused] = useState(false);
  const area = useRef<HTMLDivElement>(null), left = useRef({ id, ms: ERROR_MS }), dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  const paused = hovered || focused;
  useEffect(() => {
    if (left.current.id !== id) left.current = { id, ms: ERROR_MS };
    if (paused) return;
    const from = Date.now(), timer = window.setTimeout(() => dismiss.current(false), left.current.ms);
    return () => { window.clearTimeout(timer); left.current.ms = Math.max(0, left.current.ms - (Date.now() - from)); };
  }, [id, paused]);
  return (
    <Alert ref={area} severity="error" variant="outlined" icon={false} closeText="Dismiss message" onClose={() => dismiss.current(!!area.current?.contains(document.activeElement))}
      onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      sx={{ position: 'absolute', top: 12, left: 12, zIndex: 11, maxWidth: 'min(420px, calc(100% - 24px))', px: 1.25, py: 0.25, alignItems: 'center', borderRadius: '8px', borderColor: 'var(--critical-text)',
        bgcolor: 'var(--surface)', color: 'var(--critical-text)', fontSize: 12, lineHeight: 1.4, '& .MuiAlert-message': { py: 0.5 }, '& .MuiAlert-action': { pt: 0, pl: 1, mr: -0.5 } }}>
      <span key={id}>{message}</span>
    </Alert>
  );
}

const ARRANGE_ACTIONS: readonly ArrangeAction[] = ['left', 'right', 'top', 'bottom', 'horizontal', 'vertical'];
const isPlacedSelectable = (zone: WarehouseZone, floor: readonly WarehouseZone[]) =>
  isSelectableZone(zone) && zone.position_x != null && zone.position_y != null && floor.some(item => item.location_code === zone.location_code);

function selectableCodes(codes: Iterable<string>, zones: readonly WarehouseZone[]): Set<string> {
  const zoneByCode = new Map(zones.map((zone) => [zone.location_code, zone]));
  return new Set([...codes].filter((code) => isSelectableZone(zoneByCode.get(code))));
}
/** A component as the plan draws it, small: the same shape in the legend and in lists. */
function ComponentMark({ zone }: { zone: Pick<WarehouseZone, 'type' | 'zone_type'> }) {
  const square = zone.type === 'bin' && (zone.zone_type === 'problem' || zone.zone_type === 'quarantine'), w = square ? 13 : 22;
  return (
    <svg width={w + 2} height={15} viewBox={`-1 -1 ${w + 2} 15`} aria-hidden style={{ flexShrink: 0 }}>
      <PlanShape zone={{ ...zone, rack_levels: zone.type === 'bin' && (zone.zone_type === 'pick' || zone.zone_type === 'storage' || !zone.zone_type) ? 2 : null, dock_face: null }} w={w} h={13} />
    </svg>
  );
}

// ── ComponentPalette ─────────────────────────────────────────────────────────
function ComponentPalette({ stockSpotlightOpen, codeSourceZones, unpositionedZones, inactiveZones, onActivate, onActivateAll, activating, onPlace, onCreateComponent, openItemRequest, onStockLocationAnchor, onCreateOpenChange, workspaceRef }: {
  /** The setup spotlight already explains Stock location; one explanation at a time. */
  stockSpotlightOpen: boolean;
  codeSourceZones: readonly Pick<WarehouseZone, 'location_code'>[];
  unpositionedZones: WarehouseZone[];
  /** Off the plan, each parent before what it holds. */
  inactiveZones: WarehouseZone[];
  onActivate?: (code: string) => void;
  onActivateAll?: () => void;
  activating: boolean;
  onPlace: (zone: WarehouseZone) => void;
  onCreateComponent: (item: FloorPlanningComponentDefinition, locationCode: string) => Promise<void>;
  openItemRequest: { id: string; nonce: number } | null;
  onStockLocationAnchor: (node: HTMLDivElement | null) => void;
  /** GH-1341 UX-14: lets the canvas hide coach marks while the create popover is open. */
  onCreateOpenChange?: (open: boolean) => void;
  workspaceRef: { current: HTMLDivElement | null };
}) {
  const [collapsed, setCollapsed] = useState(() => typeof window.matchMedia === 'function' && !!window.matchMedia(NARROW_WORKSPACE_QUERY)?.matches);
  const [activeItem, setActiveItem] = useState<string | null>(null);
  const [locationCode, setLocationCode] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeComponent = FLOOR_PLANNING_COMPONENTS.find(item => item.id === activeItem);
  const handledOpenRequestNonceRef = useRef(0);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const placementAnchor = activeItem ? rowRefs.current.get(activeItem) : null;
  // 11.11: the explanation of the row under the pointer or with keyboard focus.
  const [hint, setHint] = useState<string | null>(null);
  const hintTimer = useRef<number | undefined>(undefined);
  const returningFocus = useRef(false);
  /** Back to the row after the Add panel, without explaining it a second time. */
  const returnFocus = () => { returningFocus.current = true; placementAnchor?.focus(); returningFocus.current = false; };
  const showHint = (id: string) => { if (returningFocus.current) return; window.clearTimeout(hintTimer.current); setHint(id); };
  // The short wait lets the pointer travel to the Help link.
  const hideHint = () => { window.clearTimeout(hintTimer.current); hintTimer.current = window.setTimeout(() => setHint(null), 150); };
  useEffect(() => () => window.clearTimeout(hintTimer.current), []);
  const hintItem = activeItem || hint === 'pick' && stockSpotlightOpen ? undefined : FLOOR_PLANNING_COMPONENTS.find(item => item.id === hint);
  const hintAnchor = hintItem ? rowRefs.current.get(hintItem.id) : null;
  const explaining = activeItem !== null || hintItem != null;
  useEffect(() => { onCreateOpenChange?.(explaining); }, [explaining, onCreateOpenChange]);

  function cancelCreate() {
    if (creating) return;
    returnFocus();
    setActiveItem(null);
    setError(null);
  }

  function openCreate(item: FloorPlanningComponentDefinition) {
    if (creating) return;
    setHint(null);
    setActiveItem(item.id);
    setLocationCode(nextFloorPlanningLocationCode(item.codePrefix, codeSourceZones));
    setError(null);
  }

  useEffect(() => {
    if (!openItemRequest) return;
    if (openItemRequest.nonce <= handledOpenRequestNonceRef.current) return;
    if (creating) return;

    const item = FLOOR_PLANNING_COMPONENTS.find(
      (candidate) => candidate.id === openItemRequest.id
    );

    if (!item) return;

    handledOpenRequestNonceRef.current = openItemRequest.nonce;
    openCreate(item);
  }, [openItemRequest, creating, codeSourceZones]);

  async function handleCreate(item: FloorPlanningComponentDefinition) {
    const normalizedCode = locationCode.trim().toUpperCase();
    if (!normalizedCode || creating) return;
    setCreating(true);
    setError(null);
    try {
      await onCreateComponent(item, normalizedCode);
      returnFocus();
      setActiveItem(null);
      setLocationCode('');
    } catch (createError: any) {
      setError(createError instanceof EditorNotice ? createError.message
        : createError?.response?.status === 422 ? geometryErrorMessage(createError, 'Failed to create')
        : createError?.response?.status === 409 ? refusalMessage(createError) ?? 'Failed to create'
        : createError?.response?.data?.error ?? 'Failed to create');
    } finally {
      setCreating(false);
    }
  }

  return (
    <Box role="region" aria-label="Component palette" sx={{
      width: collapsed ? PALETTE_STRIP_WIDTH : PALETTE_WIDTH, boxSizing: 'border-box', minHeight: 0, flexShrink: 0, borderRight: '1px solid var(--rule)',
      bgcolor: 'var(--bg)', display: 'flex', flexDirection: 'column',
    }}>
      <Box sx={{ pl: collapsed ? 0 : 1.25, pr: collapsed ? 0 : 0.5, height: 33, flexShrink: 0, borderBottom: '1px solid var(--rule)', display: 'flex', alignItems: 'center', justifyContent: collapsed ? 'center' : 'space-between' }}>
        {!collapsed && <Typography sx={{ fontSize: 11, fontWeight: 600, color: 'var(--ink)' }}>
          Click to add
        </Typography>}
        <IconButton size="small" aria-label={collapsed ? 'Expand palette' : 'Collapse palette'} title={collapsed ? 'Expand palette' : 'Collapse palette'} aria-expanded={!collapsed}
          disabled={activeItem !== null} onClick={() => { setHint(null); setCollapsed(value => !value); }} sx={{ color: 'var(--ink-3)' }}>
          {collapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
        </IconButton>
      </Box>
      <Box sx={{ p: 1, flex: 1, minHeight: 0, overflowY: 'auto' }}>
        {FLOOR_PLANNING_COMPONENT_GROUPS.map((group) => (
          <Box key={group} sx={{ mb: 0.5 }}>
            {!collapsed && <Typography sx={{ px: 0.75, mt: 0.75, mb: 0.25, fontSize: 11, fontWeight: 600, color: 'var(--ink-3)' }}>
              {group[0] + group.slice(1).toLowerCase()}
            </Typography>}
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.25 }}>
              {FLOOR_PLANNING_COMPONENTS.filter((item) => item.group === group).map((item) => {
                const isActive = activeItem === item.id;
                const Icon = COMPONENT_ICONS[item.id];
                return (
                  <Box key={item.id}
                    ref={(node: HTMLDivElement | null) => {
                      if (node) rowRefs.current.set(item.id, node);
                      else rowRefs.current.delete(item.id);
                      if (item.id === 'pick') onStockLocationAnchor(node);
                    }}
                    role="button"
                    tabIndex={0}
                    aria-label={`Add ${item.label}`}
                    aria-disabled={creating}
                    aria-pressed={isActive}
                    aria-controls={isActive ? `component-placement-${item.id}` : undefined}
                    aria-describedby={hintItem?.id === item.id ? `component-hint-${item.id}` : undefined}
                    onFocus={() => showHint(item.id)} onBlur={hideHint}
                    onMouseEnter={() => showHint(item.id)} onMouseLeave={hideHint}
                    onClick={() => openCreate(item)}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') setHint(null);
                      if (event.key === 'Enter' || event.key === ' ') openCreate(item);
                    }}
                    sx={{ px: 0.75, py: 0.5, minHeight: 40, boxSizing: 'border-box', flexShrink: 0, minWidth: 0, borderRadius: 1, border: '1px solid transparent',
                      bgcolor: 'transparent', ...(isActive ? { borderColor: 'var(--accent-text)', background: 'var(--accent-ghost)' } : {}), cursor: creating ? 'wait' : 'pointer',
                      display: 'flex', alignItems: 'center', justifyContent: collapsed ? 'center' : 'flex-start', gap: 0.75, userSelect: 'none',
                      '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '1px' },
                      '&:hover': creating ? {} : { bgcolor: 'var(--bg-2)', borderColor: 'var(--rule-2)' }, transition: 'background-color 0.12s' }}>
                    <Box sx={{ display: 'flex', flexShrink: 0, color: componentInk(zoneChannel(item)) }}><Icon size={17} strokeWidth={1.75} aria-hidden /></Box>
                    {!collapsed && <Box sx={{ minWidth: 0 }}>
                      <Typography sx={{ fontSize: 12, fontWeight: 600, color: 'var(--ink)', lineHeight: 1.3 }}>
                        {item.label}
                      </Typography>
                      {item.description && (
                        <Typography sx={{ fontSize: 11, color: 'var(--ink-3)', lineHeight: 1.35 }}>
                          {item.description}
                        </Typography>
                      )}
                    </Box>}
                  </Box>
                );
              })}
            </Box>
          </Box>
        ))}

        {/* Unpositioned zones — click to place at canvas centre */}
        {collapsed && unpositionedZones.length > 0 && (
          <Button size="small" onClick={() => setCollapsed(false)} title={`${unpositionedZones.length} not on the floor. Open the palette to place them.`}
            aria-label={`Show ${unpositionedZones.length} locations that are not on the floor`} sx={{ minWidth: 0, width: '100%', p: 0.5, gap: 0.5, fontSize: 11, color: 'var(--ink-3)' }}>
            <MapPinOff size={12} aria-hidden />{unpositionedZones.length}
          </Button>
        )}
        {!collapsed && unpositionedZones.length > 0 && (
          <>
            <Divider />
            <Box sx={{ p: 1.5, borderBottom: '1px solid var(--rule)' }}>
              <Typography sx={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--ink-4)', mb: 1 }}>
                Unpositioned · {unpositionedZones.length}
              </Typography>
              {unpositionedZones.map((zone) => {
                return (
                  <Box key={zone.location_code} onClick={() => onPlace(zone)} title="Click to place on canvas"
                    sx={{ display: 'flex', alignItems: 'center', gap: 0.75, py: 0.6, px: 1, mb: 0.5, borderRadius: 1,
                      border: '1px solid var(--rule-2)', cursor: 'pointer', userSelect: 'none', '&:hover': { bgcolor: 'var(--bg-2)' } }}>
                    <ComponentMark zone={zone} />
                    <Typography sx={{ fontSize: 11, fontFamily: 'monospace', fontWeight: 600, color: 'var(--ink-2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {zone.location_code}
                    </Typography>
                  </Box>
                );
              })}
            </Box>
          </>
        )}

        {/* CA-12: on no map, so this is where an inactive location is found again. */}
        {collapsed && inactiveZones.length > 0 && (
          <Button size="small" onClick={() => setCollapsed(false)} title={`${inactiveZones.length} inactive. Open the palette to activate them.`}
            aria-label={`Show ${inactiveZones.length} inactive locations`} sx={{ minWidth: 0, width: '100%', p: 0.5, gap: 0.5, fontSize: 11, color: 'var(--ink-3)' }}>
            <Power size={12} aria-hidden />{inactiveZones.length}
          </Button>
        )}
        {!collapsed && inactiveZones.length > 0 && (
          <Box role="region" aria-label="Inactive locations" sx={{ p: 1.5, borderTop: '1px solid var(--rule)' }}>
            <Typography sx={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--ink-4)', mb: 1 }}>
              Inactive · {inactiveZones.length}
            </Typography>
            {inactiveZones.map((zone) => {
              const waitsFor = inactiveZones.some(other => other.location_code === zone.parent_location_code) ? zone.parent_location_code : null;
              return (
                <Box key={zone.location_code} sx={{ display: 'flex', alignItems: 'center', gap: 0.75, py: 0.25, pl: 1, pr: 0.25, mb: 0.5, borderRadius: 1, border: '1px solid var(--rule-2)' }}>
                  <ComponentMark zone={zone} />
                  <Typography title={zone.location_code} sx={{ flex: 1, minWidth: 0, fontSize: 11, fontFamily: 'monospace', fontWeight: 600, color: 'var(--ink-3)', overflowWrap: 'anywhere' }}>
                    {zone.location_code}
                  </Typography>
                  <Button size="small" disableRipple aria-label={`Activate ${zone.location_code}`} disabled={!onActivate || activating || waitsFor !== null}
                    title={waitsFor ? `Activate ${waitsFor} first` : undefined} onClick={() => onActivate?.(zone.location_code)}
                    sx={{ minWidth: 0, px: 0.75, py: 0.25, fontSize: 11, textTransform: 'none', color: 'var(--accent-text)' }}>Activate</Button>
                </Box>
              );
            })}
            {onActivateAll && inactiveZones.length > 1 && (
              <Button size="small" fullWidth variant="outlined" disabled={activating} onClick={onActivateAll} sx={{ mt: 0.5, textTransform: 'none', fontSize: 11 }}>Activate all</Button>
            )}
          </Box>
        )}

      </Box>

      {hintItem && hintAnchor && (
        <Popper open anchorEl={hintAnchor} placement="right-start" container={() => workspaceRef.current}
          modifiers={[{ name: 'offset', options: { offset: [0, 8] } }, { name: 'preventOverflow', options: { boundary: workspaceRef.current, padding: 8 } }]}
          sx={{ zIndex: 20 }}>
          <Box id={`component-hint-${hintItem.id}`} onMouseEnter={() => showHint(hintItem.id)} onMouseLeave={hideHint}
            sx={{ ...PANEL_SX, width: 224, boxSizing: 'border-box', p: '10px 12px', bgcolor: 'var(--surface)' }}>
            <Typography sx={{ fontSize: 12, fontWeight: 600, color: 'var(--ink)' }}>{hintItem.label}</Typography>
            <Typography sx={{ mt: 0.25, fontSize: 11, lineHeight: 1.45, color: 'var(--ink-3)' }}>{COMPONENT_GUIDANCE[hintItem.id].definition}</Typography>
            <GuidanceFooter {...COMPONENT_GUIDANCE[hintItem.id]} label={hintItem.label} />
          </Box>
        </Popper>
      )}

      {activeComponent && placementAnchor && (
        <Popper
          open anchorEl={placementAnchor} placement="right-start"
          container={() => workspaceRef.current}
          modifiers={[
            { name: 'offset', options: { offset: [0, 8] } },
            { name: 'flip', options: { boundary: workspaceRef.current, padding: 8, fallbackPlacements: ['left-start', 'bottom-start', 'top-start'] } },
            { name: 'preventOverflow', options: { boundary: workspaceRef.current, padding: 8, altAxis: true } },
          ]}
          sx={{ zIndex: 20, maxWidth: 'calc(100% - 16px)' }}
        >
        <Box
          id={`component-placement-${activeComponent.id}`}
          role="region" aria-label="Component placement"
          onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); cancelCreate(); } }}
          sx={{ width: 224, maxWidth: '100%', boxSizing: 'border-box', p: '10px 12px', border: '1px solid var(--accent-border)', borderRadius: '8px', background: 'linear-gradient(var(--accent-ghost), var(--accent-ghost)), var(--surface)', boxShadow: '0 4px 16px rgba(0,0,0,0.12)' }}
        >
          <Typography sx={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)', lineHeight: 1.35 }}>{activeComponent.label}</Typography>
          <Typography sx={{ mt: 0.25, fontSize: 11, lineHeight: 1.45, color: 'var(--ink-3)' }}>{COMPONENT_GUIDANCE[activeComponent.id].definition}</Typography>
          <Box sx={{ mb: 1 }}><GuidanceFooter {...COMPONENT_GUIDANCE[activeComponent.id]} label={activeComponent.label} /></Box>
          <Typography component="label" htmlFor={`location-code-${activeComponent.id}`} sx={{ display: 'block', fontSize: 11, color: 'var(--ink-3)', mb: 0.5 }}>Location code</Typography>
            <input
              key={activeComponent.id}
              id={`location-code-${activeComponent.id}`}
              autoFocus required disabled={creating}
              value={locationCode}
              placeholder={`${activeComponent.codePrefix}-02`}
              onChange={(event) => setLocationCode(event.target.value.toUpperCase())}
              onKeyDown={(event) => { if (event.key === 'Enter') void handleCreate(activeComponent); }}
              style={{ minWidth: 0, width: '100%', fontSize: 11, fontFamily: 'monospace', padding: '7px 8px', borderRadius: 6, border: '1px solid var(--rule)', background: 'var(--bg)', color: 'var(--ink)', boxSizing: 'border-box' }}
            />
          {error && <Typography role="alert" sx={{ fontSize: 11, color: 'var(--critical-ink)', mt: 0.5 }}>{error}</Typography>}
          <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 0.75, mt: 1 }}>
            <Button size="small" variant="outlined" disabled={creating} onClick={cancelCreate} sx={{ minWidth: 0, px: 1, py: 0.25, fontSize: 11, textTransform: 'none', color: 'var(--accent-text)', borderColor: 'var(--accent-border)', borderRadius: '6px' }}>Cancel</Button>
            <Button size="small" variant="contained" disabled={creating || !locationCode.trim()} onClick={() => void handleCreate(activeComponent)} sx={{ flexShrink: 0, minWidth: 0, px: 1, py: 0.25, fontSize: 11, whiteSpace: 'nowrap' }}>{creating ? 'Adding…' : 'Add'}</Button>
          </Box>
        </Box>
        </Popper>
      )}

    </Box>
  );
}

// ── FloorSettingsPanel ────────────────────────────────────────────────────────
const FLOOR_DIMENSION_ERROR_ID = 'floor-settings-dimension-error';

function FloorSettingsPanel({ root, components, onClose, onUpdateZone, onDraftBlockedChange }: {
  root: WarehouseZone;
  onDraftBlockedChange: (blocked: boolean) => void;
  /** Positioned floor components the boundary must keep containing (GH-1176). */
  components: readonly WarehouseZone[];
  onClose: () => void;
  onUpdateZone?: CanvasEditorProps['onUpdateZone'];
}) {
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [width, setWidth] = useState(String(root.width ?? ''));
  const [depth, setDepth] = useState(String(root.depth ?? ''));
  const [saveError, setSaveError] = useState<string | null>(null);

  // The size of the last successful save, until the saved floor itself arrives.
  const [acceptedSize, setAcceptedSize] = useState<{ width: number; depth: number } | null>(null);

  const dirty = useRef(false);
  useEffect(() => {
    setAcceptedSize(null);
    if (dirty.current || savingRef.current) return;
    setWidth(String(root.width ?? ''));
    setDepth(String(root.depth ?? ''));
  }, [root.location_code, root.width, root.depth]);
  const widthInput = parseGeometryInput(width, 'width');
  const depthInput = parseGeometryInput(depth, 'depth');
  const candidate = { width: widthInput.value ?? (root.width == null ? undefined : Number(root.width)), depth: depthInput.value ?? (root.depth == null ? undefined : Number(root.depth)) };
  const validDimensions = !widthInput.error && !depthInput.error
    && candidate.width != null && candidate.depth != null;
  // GH-1176: validate the complete draft boundary against the existing component
  // footprints, including the rendered fallback for null-sized components.
  const excluded = validDimensions
    ? componentsExcludedByResize(root, candidate, components)
    : [];
  const origin = warehouseRootOrigin(root);
  const dimensionError = excluded.length > 0
    ? `${excluded.length === 1 ? excluded[0].location_code : `${excluded.length} mapped components`} would fall outside the warehouse. Minimum width: ${Number((Math.max(...excluded.map((zone) => componentFootprintEdge(zone, 'width'))) - origin.x).toFixed(2))} m. Minimum depth: ${Number((Math.max(...excluded.map((zone) => componentFootprintEdge(zone, 'depth'))) - origin.y).toFixed(2))} m.`
    : null;
  const savedSize = acceptedSize ?? {
    width: root.width == null ? null : Number(root.width), depth: root.depth == null ? null : Number(root.depth),
  };
  const hasSavedSize = Number(savedSize.width) > 0 && Number(savedSize.depth) > 0;
  const sizeChanged = validDimensions && (candidate.width !== savedSize.width || candidate.depth !== savedSize.depth);
  // Anything typed that differs from the saved floor: 20 and 20.0 are equal.
  const unsaved = ([[width, savedSize.width], [depth, savedSize.depth]] as const)
    .some(([draft, saved]) => draft.trim() === '' ? saved != null : Number(draft) !== saved);
  const blocked = unsaved || !!saveError;
  useEffect(() => { onDraftBlockedChange(blocked); }, [blocked, onDraftBlockedChange]);
  useEffect(() => () => onDraftBlockedChange(false), [onDraftBlockedChange]);
  const canSave = sizeChanged && !dimensionError && !!onUpdateZone && !saving;

  async function saveDimensions() {
    if (!canSave || !candidate || !onUpdateZone || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      const next = { width: Number(candidate.width), depth: Number(candidate.depth) };
      await onUpdateZone(root.location_code, next);
      dirty.current = false;
      setAcceptedSize(next);
      setWidth(String(next.width));
      setDepth(String(next.depth));
    } catch (failure) {
      setSaveError(geometryErrorMessage(failure, 'Could not save floor settings. Please try again.'));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <Box data-testid="floor-settings-panel" sx={{ width: '100%', minWidth: 0, bgcolor: 'var(--bg)', display: 'flex', flexDirection: 'column' }}>
      <Box sx={{ position: 'sticky', top: 0, zIndex: 1, bgcolor: 'var(--bg)', px: 1.5, py: 1.25, borderBottom: '1px solid var(--rule)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <Box>
          <Typography sx={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--ink-4)' }}>Floor settings</Typography>
          <Typography sx={{ mt: 0.25, fontFamily: 'monospace', fontSize: 12, fontWeight: 700, color: 'var(--ink)' }}>{root.location_code}</Typography>
        </Box>
        <IconButton size="small" title="Close floor settings" disabled={saving || blocked} onClick={onClose} sx={{ width: 26, height: 26, color: 'var(--ink-3)' }}><X size={13} /></IconButton>
      </Box>
      <Box sx={{ p: 1.5, display: 'flex', flexDirection: 'column', gap: 1.25 }}>
        <TextField
          size="small"
          label="Code"
          value={root.location_code}
          inputProps={{ readOnly: true, 'aria-label': 'Floor code', style: { fontFamily: 'monospace', fontSize: 11 } }}
        />
        <Box sx={FIELD_GRID_SX}>
          {([
            { label: 'Width', short: 'Width', field: 'width' as const, value: width, set: setWidth },
            { label: 'Depth', short: 'Depth', field: 'depth' as const, value: depth, set: setDepth },
          ]).map((dimension) => (
            <TextField
              key={dimension.field}
              size="small"
              label={dimension.label}
              value={dimension.value}
              disabled={saving}
              error={dimensionError != null || !!(dimension.field === 'width' ? widthInput.error : depthInput.error)}
              helperText={dimension.field === 'width' ? widthInput.error : depthInput.error}
              sx={FIELD_SX}
              InputLabelProps={{ shrink: true }}
              onChange={(event) => {
                dirty.current = true;
                dimension.set(event.target.value);
                setSaveError(null);
              }}
              onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault(); }}
              inputProps={{
                autoComplete: 'off',
                'aria-label': `Floor ${dimension.label.toLowerCase()}`,
                'aria-describedby': dimensionError ? FLOOR_DIMENSION_ERROR_ID : undefined,
                style: { fontFamily: 'monospace', fontSize: 11, padding: '8px 8px 4px', textAlign: 'center' },
              }}
              InputProps={{ endAdornment: <InputAdornment position="end"><Typography sx={{ fontSize: 11, color: 'var(--ink-4)' }}>m</Typography></InputAdornment> }}
            />
          ))}
        </Box>
        {dimensionError && (
          <Typography id={FLOOR_DIMENSION_ERROR_ID} role="alert" sx={{ fontSize: 11, lineHeight: 1.4, color: 'rgba(239,68,68,0.9)' }}>
            {dimensionError}
          </Typography>
        )}
        {saveError && (
          <Typography role="alert" sx={{ fontSize: 11, lineHeight: 1.4, color: 'rgba(239,68,68,0.9)' }}>
            {saveError}
          </Typography>
        )}
        <Button
          size="small"
          variant="contained"
          type="button"
          disabled={!canSave}
          onClick={() => void saveDimensions()}
          sx={{
            textTransform: 'none', fontSize: 11, fontWeight: 600, borderRadius: '6px',
            bgcolor: 'var(--accent)', color: 'var(--accent-ink)', boxShadow: 'none',
            transition: 'transform 150ms ease, opacity 150ms ease, background-color 150ms ease',
            '&:hover': { bgcolor: 'var(--accent)', opacity: 0.88, boxShadow: 'none' },
            '&:active': { transform: 'scale(0.97)' },
            '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '2px' },
            '&.Mui-disabled': {
              bgcolor: 'var(--bg-2)', color: 'var(--ink-3)',
              boxShadow: 'none',
              // Saving is work in progress, and an incomplete size cannot be saved yet; "Saved" is at rest.
              ...(saving && { bgcolor: 'var(--accent)', color: 'var(--accent-ink)' }),
              ...((saving || unsaved || !hasSavedSize) && { opacity: 0.5 }),
            },
          }}
        >
          {saving ? 'Saving…' : !hasSavedSize ? 'Save & continue' : unsaved ? 'Save' : 'Saved'}
        </Button>
        {blocked && !saving && (<>
          <Button size="small" sx={{ textTransform: 'none' }} onClick={() => { dirty.current = false; setWidth(String(savedSize.width ?? '')); setDepth(String(savedSize.depth ?? '')); setSaveError(null); }}>Revert changes</Button>
          <Typography role="status" sx={{ fontSize: 11, lineHeight: 1.4, color: 'var(--ink-3)' }}>
            Unsaved changes. Save or revert them to continue.
          </Typography>
        </>)}
      </Box>
    </Box>
  );
}

function BulkSelectionPanel({
  zones,
  onClear,
  onDuplicate,
  onDeactivate,
  onDelete,
  onArrange,
  arrangeReasons,
  gaps,
  onPreviewGap,
  onCommitGap,
  onCancelGap,
  showSummary,
  groupControl,
  pending,
  collapseButton,
}: {
  onArrange?: (action: ArrangeAction) => void;
  arrangeReasons: Partial<Record<ArrangeAction, string>>;
  gaps: Record<'x' | 'y', GapState>;
  onPreviewGap: (axis: 'x' | 'y', gap: number) => ArrangePlan;
  onCommitGap: () => void;
  onCancelGap: () => void;
  /** The filter above already lists the types. */
  showSummary: boolean;
  groupControl: ReactNode;
  zones: WarehouseZone[];
  collapseButton: ReactNode;
  onClear: () => void;
  onDuplicate: () => void;
  onDeactivate?: () => void;
  onDelete: () => void;
  pending: boolean;
}) {
  const summary = [...zones.reduce((counts, zone) => {
    const role = componentLabel(zone);
    counts.set(role, (counts.get(role) ?? 0) + 1);
    return counts;
  }, new Map<string, number>())]
    .sort(([left], [right]) => left.localeCompare(right));

  return (
    <Box data-testid="bulk-selection-panel" sx={{ width: '100%', minWidth: 0, bgcolor: 'var(--bg)', display: 'flex', flexDirection: 'column' }}>
      <Box sx={{ position: 'sticky', top: 0, zIndex: 1, bgcolor: 'var(--bg)', px: 1.5, py: 1.25, borderBottom: '1px solid var(--rule)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <Box>
          <Typography sx={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--ink-4)' }}>Selection</Typography>
          <Typography sx={{ mt: 0.25, fontSize: 13, fontWeight: 700, color: 'var(--ink)' }}>{zones.length} selected</Typography>
        </Box>
        <Box sx={{ display: 'flex', flexShrink: 0 }}>
          {collapseButton}
          <IconButton size="small" title="Deselect all" onClick={onClear} sx={{ color: 'var(--ink-4)' }}><X size={13} /></IconButton>
        </Box>
      </Box>
      <Box sx={{ p: 1.5, display: 'flex', flexDirection: 'column', gap: 0.75 }}>
        {showSummary && summary.map(([role, count]) => (
          <Box key={role} sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
            <Typography sx={{ fontSize: 11, color: 'var(--ink-3)' }}>{role}</Typography>
            <Typography sx={{ fontSize: 11, fontFamily: 'monospace', fontWeight: 700, color: 'var(--ink-2)' }}>{count}</Typography>
          </Box>
        ))}
        {onArrange && <ArrangeButtons count={zones.length} disabled={pending} reasons={arrangeReasons} onArrange={onArrange} />}
        {onArrange && <GapFields key={zones.map(zone => zone.location_code).join('|')} gaps={gaps} disabled={pending} onPreview={onPreviewGap} onCommit={onCommitGap} onCancel={onCancelGap} />}
        {groupControl && <Box sx={{ mt: 0.5 }}>{groupControl}</Box>}
        <Button
          size="small"
          variant="outlined"
          onClick={onClear}
          disabled={pending}
          sx={{ mt: 0.75, textTransform: 'none', fontSize: 11 }}
        >
          Deselect all
        </Button>
        <Button
          size="small"
          variant="outlined"
          startIcon={<Copy size={12} />}
          onClick={onDuplicate}
          disabled={pending}
          sx={{ textTransform: 'none', fontSize: 11 }}
        >
          Multiply selected
        </Button>
        {onDeactivate && <Button size="small" variant="outlined" startIcon={<Power size={12} />} onClick={onDeactivate} disabled={pending} sx={{ textTransform: 'none', fontSize: 11 }}>
          Deactivate selected
        </Button>}
        <Button
          size="small"
          variant="outlined"
          color="error"
          startIcon={<Trash2 size={12} />}
          onClick={onDelete}
          disabled={pending}
          sx={{ textTransform: 'none', fontSize: 11 }}
        >
          Delete selected
        </Button>
      </Box>
    </Box>
  );
}

// ── RackLevelPositions ───────────────────────────────────────────────────────
/** SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 4 — optional addressable levels.
 * A level is a storage position only when a location claims it (rack_level).
 * Assignment reuses location creation, the shared code suggestion and labels;
 * the persisted layout is authoritative (no optimistic rows). */
function RackLevelPositions({ rack, allZones, enabled, countField, listed, onCreateZone, onPrintBarcode }: {
  rack: WarehouseZone;
  /** The number of shelves, next to what it controls. */
  countField: ReactNode;
  /** Whether the shelves themselves are listed: a place without recorded shelves only has the number. */
  listed: boolean;
  allZones: WarehouseZone[];
  enabled: boolean;
  onCreateZone?: CanvasEditorProps['onCreateZone'];
  onPrintBarcode?: CanvasEditorProps['onPrintBarcode'];
}) {
  const total = Number(rack.rack_levels ?? 0);
  const byLevel = new Map((rackLevelIndex(allZones).get(rack.location_code) ?? []).map(l => [l.level, l.code]));
  const [assigning, setAssigning] = useState<number | null>(null);
  const [code, setCode] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const levels = Array.from({ length: total }, (_, i) => total - i);

  async function create() {
    if (assigning == null || !onCreateZone || !code.trim() || pending) return;
    setPending(true); setError(null);
    try {
      await onCreateZone({ location_code: code.trim().toUpperCase(), type: 'bin',
        zone_type: rack.zone_type ?? 'storage', parent_location_code: rack.location_code, rack_level: assigning });
      setAssigning(null); setCode('');
    } catch (failure: unknown) {
      const serverError = (failure as { response?: { data?: { error?: unknown } } })?.response?.data?.error;
      setError(rackLevelErrorMessage(failure)
        ?? (typeof serverError === 'string' ? serverError : 'Could not track the shelf. Try again.'));
    } finally { setPending(false); }
  }

  return (
    <Box component="section" aria-label={listed ? 'Shelves' : undefined} sx={{ display: 'flex', flexDirection: 'column' }}>
      <Box data-testid="geometry-levels-row" sx={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 1 }}>
        <Typography sx={{ ...SECTION_SX, lineHeight: '30px' }}>Shelves</Typography>
        {countField}
      </Box>
      {listed && <Typography sx={{ mt: 0.25, mb: 0.75, fontSize: 11, color: 'var(--ink-3)' }}>
        {byLevel.size === 0 ? 'Stock is tracked for the whole rack.' : `${byLevel.size} of ${total} shelves tracked. Other stock stays with the rack.`}
      </Typography>}
      {listed && levels.map(level => {
        const levelCode = byLevel.get(level);
        return (
          <Box key={level} data-rack-level-row={level} data-state={levelCode ? 'addressable' : 'unassigned'}
            sx={{ display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr) auto', alignItems: 'center', gap: 1, minHeight: 36, borderTop: '1px solid var(--rule)' }}>
            <Typography sx={{ minWidth: 44, fontSize: 12, fontWeight: 500, color: 'var(--ink)' }}>Shelf {level}</Typography>
            {levelCode
              ? <Typography sx={{ fontSize: 11, fontFamily: 'monospace', overflowWrap: 'anywhere' }}>{levelCode}</Typography>
              : <Typography sx={{ fontSize: 11, color: 'var(--ink-3)' }}>Not tracked</Typography>}
            {levelCode ? (
              <Button size="small" variant="outlined" sx={QUIET_BUTTON_SX} disabled={!onPrintBarcode || pending} aria-label={`Print label for ${levelCode}`}
                onClick={async () => {
                  setPending(true); setError(null);
                  try { await onPrintBarcode?.(levelCode); }
                  catch { setError('Could not print the shelf label. Try again.'); }
                  finally { setPending(false); }
                }}>Print label</Button>
            ) : enabled && onCreateZone && assigning == null ? (
              <Button size="small" variant="outlined" sx={QUIET_BUTTON_SX} aria-label={`Track shelf ${level}`}
                onClick={() => { setError(null); setCode(suggestChildPositionCode(rack.location_code, allZones)); setAssigning(level); }}>Track shelf</Button>
            ) : <span />}
          </Box>
        );
      })}
      {assigning != null && (
        <Box component="form" onSubmit={event => { event.preventDefault(); void create(); }} sx={{ mt: 1, display: 'flex', flexDirection: 'column', gap: 0.75 }}>
          <TextField label={`Shelf ${assigning} location code`} value={code} onChange={event => setCode(event.target.value)}
            disabled={pending} required size="small" helperText="Suggested code — edit or enter your own." />
          <Typography sx={{ fontSize: 11 }}>Creates one location for shelf {assigning} of {rack.location_code}. Existing rack stock stays at the rack.</Typography>
          <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 0.75 }}>
            <Button disabled={pending} onClick={() => { setAssigning(null); setCode(''); setError(null); }}>Cancel</Button>
            <Button type="submit" variant="contained" disabled={pending || !code.trim()}>Create shelf location</Button>
          </Box>
        </Box>
      )}
      {error && <Typography role="alert" sx={{ fontSize: 11, color: 'error.main' }}>{error}</Typography>}
    </Box>
  );
}

// ── RackInspector ─────────────────────────────────────────────────────────────
/** Configuration only: no lifecycle, transfer, reparent or geometry actions. */
function ChildPositions({ parent, children, allZones, enabled, onCreateZone, onPrintBarcode }: {
  parent: WarehouseZone;
  allZones: WarehouseZone[];
  children: WarehouseZone[];
  enabled: boolean;
  onCreateZone?: CanvasEditorProps['onCreateZone'];
  onPrintBarcode?: CanvasEditorProps['onPrintBarcode'];
}) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [barcode, setBarcode] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // MI-D22 — the shared canonical formatter (aisle-shelf-B-NN): explicit
  // parent links only, no repeated prefixes, collisions skipped. Editable.
  function suggestPositionCode() {
    return suggestChildPositionCode(parent.location_code, allZones);
  }

  async function createPosition() {
    if (!enabled || !onCreateZone || !code.trim() || pending) return;
    setPending(true);
    setError(null);
    try {
      await onCreateZone({ location_code: code.trim().toUpperCase(), type: 'bin',
        zone_type: 'pick', parent_location_code: parent.location_code,
        ...(barcode.trim() ? { barcode: barcode.trim() } : {}),
      });
      // Persisted layout is authoritative: never append an optimistic child.
      setOpen(false);
      setCode('');
      setBarcode('');
    } catch (failure: unknown) {
      const serverError = (failure as { response?: { data?: { error?: unknown } } })?.response?.data?.error;
      setError(typeof serverError === 'string' ? serverError : 'Could not create position. Check the code and barcode and try again.');
    } finally { setPending(false); }
  }

  return (
    <Box component="section" aria-label="Shelf and bin positions" sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
      <Typography sx={{ fontSize: 11, fontWeight: 600 }}>Shelf / bin positions</Typography>
      <Typography sx={{ fontSize: 11, color: 'var(--ink-3)' }}>
        {children.length === 0 ? 'Track this rack as one location, or explicitly add positions.' : 'Positions have their own location codes. Existing rack stock stays at the rack.'}
      </Typography>
      {children.map(child => (
        <Box key={child.location_code} sx={{ border: '1px solid var(--rule)', p: 0.75 }}>
          <Typography sx={{ fontSize: 11, fontFamily: 'monospace' }}>{child.location_code}</Typography>
          <Typography sx={{ fontSize: 11 }}>{child.active ? 'Active' : 'Inactive'} · Address: {formatLocationAddress(child.location_code, allZones)}</Typography>
          <Button size="small" disabled={!child.active || !onPrintBarcode || pending}
            onClick={async () => {
              setPending(true); setError(null);
              try { await onPrintBarcode?.(child.location_code); }
              catch { setError('Could not print position label. Try again.'); }
              finally { setPending(false); }
            }} aria-label={`Print label for ${child.location_code}`}>Print label</Button>
        </Box>
      ))}
      {enabled && onCreateZone && !open && (
        <Button size="small" onClick={() => { setError(null); setCode(suggestPositionCode()); setOpen(true); }}>Add position</Button>
      )}
      {enabled && open && (
        <Box component="form" onSubmit={event => { event.preventDefault(); void createPosition(); }} sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          <TextField label="Position code" value={code} onChange={event => setCode(event.target.value)} disabled={pending} required size="small" helperText="Suggested code — edit or enter your own." />
          <TextField label="Barcode override (optional)" value={barcode} onChange={event => setBarcode(event.target.value)} disabled={pending} size="small" />
          <Typography sx={{ fontSize: 11 }}>Creates one pick bin inside {parent.location_code}. Shelves and existing stock stay unchanged.</Typography>
          <Button type="submit" disabled={pending || !code.trim()}>Create position</Button>
          <Button disabled={pending} onClick={() => { setOpen(false); setCode(''); setBarcode(''); setError(null); }}>Cancel</Button>
        </Box>
      )}
      {error && <Typography role="alert" sx={{ fontSize: 11, color: 'error.main' }}>{error}</Typography>}
    </Box>
  );
}

/** A saved size as text; empty when it is not set. */
const metresText = (value: number | string | null | undefined) => value == null ? '' : String(Number(value));

function RackInspector({ onLateFailure, zone, floorZones, floor, onDuplicate, childPositions, allZones, allowChildPositionConfiguration, allowRackLevelAssignment = false, onClose, onUpdateZone, onDeactivate, onRotate, onRequestDelete, onPrintBarcode, onCreateZone, collapseButton, guidance, groupControl }: {
  /** A save that fails after the inspector has gone is still reported. */
  onLateFailure?: (message: string) => void;

  /** S3-5: what this location moves with. */
  groupControl: ReactNode;
  childPositions: WarehouseZone[];
  allZones: WarehouseZone[];
  allowChildPositionConfiguration: boolean;
  allowRackLevelAssignment?: boolean;
  /** Everything placed on the floor, as the canvas shows it. */
  floorZones: readonly WarehouseZone[];
  /** The floor, when its size is known. */
  floor: { x: number; y: number; width: number; depth: number } | null;
  onDuplicate?: () => void;
  zone: WarehouseZone;
  onClose: () => void;
  onUpdateZone?: CanvasEditorProps['onUpdateZone'];
  /** 03.5: a quarter turn around the centre. */
  onRotate?: () => void;
  /** The editor owns the confirmation, so that the Delete key opens the same one. */
  onDeactivate?: () => Promise<void>;
  onRequestDelete?: () => void;
  onPrintBarcode?: CanvasEditorProps['onPrintBarcode'];
  /** Creates child positions and rack levels. */
  onCreateZone?: CanvasEditorProps['onCreateZone'];
  collapseButton: ReactNode;
  /** 11.14: explains the shop's first stock location. Inside the panel, so it covers neither the plan nor a field. */
  guidance?: ReactNode;
}) {
  // C3: shelves belong to storage. A station shows them only while it has tracked ones from before; a saved number alone stays saved, unseen.
  const hasTrackedShelves = (rackLevelIndex(allZones).get(zone.location_code)?.length ?? 0) > 0;
  const showLevels = zone.type !== 'lane' && zone.type !== 'warehouse' && (hasTrackedShelves || !RACK_LEVEL_EXCLUDED_ZONE_TYPES.has(zone.zone_type ?? ''));
  const roleLabel = componentLabel(zone);
  const Icon = COMPONENT_ICONS[FLOOR_PLANNING_COMPONENTS.find(item => item.label === roleLabel)?.id ?? 'pick'];
  const parent = zone.parent_location_code ? allZones.find(item => item.location_code === zone.parent_location_code) : undefined;
  /** Shelves are listed for racks and shelf areas; older ones on a station stay listed while any is tracked. */
  const shelvesListed = (zone.type === 'shelf' || zone.type === 'bin') && zone.rack_levels != null
    && (rackLevelAssignmentOffered(zone) || hasTrackedShelves);
  const [saving, setSaving]           = useState(false);
  // Package 4: levels are listed under Rack levels, not again as generic positions.
  const levelCodes = new Set((rackLevelIndex(allZones).get(zone.location_code) ?? []).map(l => l.code));
  const unlevelledChildren = childPositions.filter(child => !levelCodes.has(child.location_code));
  const [drafts, setDrafts] = useState<Record<GeometryInputField, string>>(() => ({
    width: String(zone.width ?? ''), depth: String(zone.depth ?? ''),
    position_x: String(zone.position_x ?? ''), position_y: String(zone.position_y ?? ''), rack_levels: String(zone.rack_levels ?? ''),
    access_front_m: metresText(zone.access_front_m), access_rear_m: metresText(zone.access_rear_m),
  }));
  const dirtyFields = useRef(new Set<GeometryInputField>());
  const busy = useRef(false);
  const accepted = useRef<Partial<Record<GeometryInputField, number | null>>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [overlapError, setOverlapError] = useState<{ field: GeometryInputField; message: string } | null>(null);
  const draftGeneration = useRef(0);
  // Props can temporarily contain the optimistic payload. Retain accepted
  // geometry separately so rejection and Reset never read that preview.
  const resetGeometry = useRef(drafts);
  const previousProps = useRef(drafts);
  const mounted = useRef(true);
  const [shelvesSaved, setShelvesSaved] = useState(false);
  const commitOnLeave = useRef<() => void>(() => {});
  // Selecting elsewhere, closing the inspector or finishing editing removes the field without a blur, so the typed number is
  // saved on the way out, by the same save as Enter and leaving the field.
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; commitOnLeave.current(); }; }, []);
  const inFlight = useRef<{ payload: Partial<Record<GeometryInputField, number | null>>; before: Record<GeometryInputField, string>; superseded: Set<GeometryInputField> } | null>(null);
  function resetDraft() {
    draftGeneration.current += 1;
    dirtyFields.current.clear();
    accepted.current = {};
    setDrafts({ ...resetGeometry.current });
    setSaveError(null);
    setOverlapError(null);
  }
  const errors = Object.fromEntries(Object.entries(drafts).map(([field, raw]) => [field,
    parseGeometryInput(raw, field as GeometryInputField).error ?? (overlapError?.field === field ? overlapError.message : undefined)]));
  useEffect(() => {
    const incoming = { width: String(zone.width ?? ''), depth: String(zone.depth ?? ''), position_x: String(zone.position_x ?? ''), position_y: String(zone.position_y ?? ''), rack_levels: String(zone.rack_levels ?? ''),
      access_front_m: metresText(zone.access_front_m), access_rear_m: metresText(zone.access_rear_m) };
    const request = inFlight.current;
    const submittedFields = request ? Object.keys(request.payload) as GeometryInputField[] : [];
    const newerGeometry = request && submittedFields.some(field =>
      incoming[field] !== previousProps.current[field]
      && incoming[field] !== String(request.payload[field] ?? '')
      && incoming[field] !== request.before[field]);
    if (request && newerGeometry) {
      // A newer authoritative record supersedes the whole submitted patch,
      // including a paired coordinate that happens to equal its prior value.
      for (const field of submittedFields) {
        request.superseded.add(field);
        resetGeometry.current[field] = incoming[field];
        accepted.current[field] = incoming[field] === '' ? null : Number(incoming[field]);
        dirtyFields.current.delete(field);
      }
    }
    if (!busy.current) {
      for (const field of Object.keys(incoming) as GeometryInputField[]) {
        resetGeometry.current[field] = incoming[field];
        if (!dirtyFields.current.has(field)) delete accepted.current[field];
      }
    }
    previousProps.current = incoming;
    setDrafts(current => Object.fromEntries(Object.keys(current).map(key => {
      const field = key as GeometryInputField;
      return [field, dirtyFields.current.has(field) ? current[field] : String(accepted.current[field] !== undefined ? accepted.current[field] ?? '' : incoming[field])];
    })) as Record<GeometryInputField, string>);
  }, [zone.width, zone.depth, zone.position_x, zone.position_y, zone.rack_levels, zone.access_front_m, zone.access_rear_m]);
  function changeDraft(field: GeometryInputField, raw: string) {
    dirtyFields.current.add(field);
    setOverlapError(null);
    setDrafts(current => ({ ...current, [field]: raw }));
  }
  /** 05.4: a typed value may not create or enlarge an overlap. Nothing is sent; the field says what is in the way. */
  function refusesOverlap(field: GeometryInputField, payload: Partial<Record<GeometryInputField, number>>): boolean {
    const saved = Object.fromEntries((['position_x', 'position_y', 'width', 'depth'] as const)
      .map(key => [key, accepted.current[key] !== undefined ? accepted.current[key] : zone[key]]));
    const codes = worsenedOverlapCodes({ ...zone, ...saved }, { ...zone, ...saved, ...payload }, floorZones);
    setOverlapError(codes.length ? { field, message: `Overlaps ${codes.slice(0, 3).join(', ')}${codes.length > 3 ? ` and ${codes.length - 3} more` : ''}. Choose a free space.` } : null);
    return codes.length > 0;
  }
  async function submit(payload: Partial<Record<GeometryInputField, number | null>>) {
    if (!onUpdateZone || busy.current) return;
    const changed = Object.entries(payload).some(([key, value]) => {
      const field = key as GeometryInputField;
      const previous = accepted.current[field] !== undefined ? accepted.current[field] : zone[field];
      return value !== (previous == null ? null : Number(previous));
    });
    const fields = Object.keys(payload) as GeometryInputField[];
    if (!changed) {
      fields.forEach(field => dirtyFields.current.delete(field));
      return;
    }
    const generation = draftGeneration.current;
    const before = { ...resetGeometry.current };
    const request = { payload, before, superseded: new Set<GeometryInputField>() };
    inFlight.current = request;
    busy.current = true; setSaving(true); setSaveError(null);
    try {
      await onUpdateZone(zone.location_code, payload);
      if (generation !== draftGeneration.current) return;
      const currentFields = fields.filter(field => !request.superseded.has(field));
      const saved = Object.fromEntries(currentFields.map(field => [field, String(payload[field] ?? '')]));
      resetGeometry.current = { ...resetGeometry.current, ...saved };
      currentFields.forEach(field => { accepted.current[field] = payload[field]; dirtyFields.current.delete(field); });
      setDrafts(current => ({ ...current, ...saved }));
      if (currentFields.includes('rack_levels')) setShelvesSaved(true);
    } catch (failure) {
      if (!mounted.current) onLateFailure?.(`${zone.location_code}: ${rackLevelErrorMessage(failure) ?? geometryErrorMessage(failure)} The change was not saved.`);
      if (generation === draftGeneration.current) {
        const currentFields = fields.filter(field => !request.superseded.has(field));
        const restored = Object.fromEntries(currentFields.map(field => [field, before[field]]));
        currentFields.forEach(field => {
          dirtyFields.current.delete(field);
          accepted.current[field] = before[field] === '' ? null : Number(before[field]);
        });
        setDrafts(current => ({ ...current, ...restored }));
        if (currentFields.length) setSaveError(`${rackLevelErrorMessage(failure) ?? geometryErrorMessage(failure)} Previous values restored. Adjust and try again.`);
      }
    } finally { inFlight.current = null; busy.current = false; setSaving(false); }
  }
  commitOnLeave.current = () => {
    if (!dirtyFields.current.has('rack_levels')) return;
    const invalid = parseGeometryInput(drafts.rack_levels, 'rack_levels').error;
    if (invalid) onLateFailure?.(`${zone.location_code}: the shelf count was not saved. ${invalid}`);
    else void commitField('rack_levels', drafts.rack_levels);
  };
  const shelvesBefore = String((accepted.current.rack_levels !== undefined ? accepted.current.rack_levels : zone.rack_levels) ?? '');
  const shelvesModified = dirtyFields.current.has('rack_levels') && drafts.rack_levels !== shelvesBefore;
  function revertShelves() {
    dirtyFields.current.delete('rack_levels');
    setDrafts(current => ({ ...current, rack_levels: shelvesBefore }));
  }
  function blurField(field: GeometryInputField, raw: string) {
    void commitField(field, raw);
  }
  async function commitField(field: GeometryInputField, raw: string) {
    const parsed = parseGeometryInput(raw, field);
    if (parsed.error || busy.current) return;
    // P5-1: an emptied field means "Not set". Access space is never refused for what stands in it (P5-6).
    if (field === 'access_front_m' || field === 'access_rear_m') { await submit({ [field]: parsed.value ?? null }); return; }
    if (parsed.value === undefined) {
      dirtyFields.current.delete(field);
      setDrafts(current => ({ ...current, [field]: String(accepted.current[field] !== undefined ? accepted.current[field] ?? '' : zone[field] ?? '') }));
      return;
    }
    if (field === 'position_x' || field === 'position_y') {
      const x = parseGeometryInput(drafts.position_x, 'position_x');
      const y = parseGeometryInput(drafts.position_y, 'position_y');
      if (x.error || y.error) return;
      const px = x.value ?? (accepted.current.position_x !== undefined ? accepted.current.position_x : zone.position_x);
      const py = y.value ?? (accepted.current.position_y !== undefined ? accepted.current.position_y : zone.position_y);
      if (px == null || py == null) { setSaveError('Set both X and Y, or use Remove from floor.'); return; }
      const position = { position_x: Number(px), position_y: Number(py) };
      if (!refusesOverlap(field, position)) await submit(position);
    } else if (field === 'rack_levels' || !refusesOverlap(field, { [field]: parsed.value })) await submit({ [field]: parsed.value });
  }
  // Location lifecycle — owned by the Edit layout Inspector (the retired
  // Setup list toggled directly, without confirmation). Same patch contract.
  // Only an active location is on the plan, so the inspector only deactivates; the palette lists what is inactive.
  const isActive = zone.active !== false;
  const blockedAccess = useMemo(() => hasAccessSpace(zone)
    ? accessWarnings(floorZones.find(item => item.location_code === zone.location_code) ?? zone, floorZones, floor) : [], [zone, floorZones, floor]);
  async function saveFront(side: string) {
    setSaving(true); setSaveError(null);
    try { await onUpdateZone?.(zone.location_code, { orientation: ['north', 'east', 'south', 'west'].indexOf(side) * 90 }); }
    catch (failure) { setSaveError(`${geometryErrorMessage(failure)} The front was not changed.`); }
    finally { setSaving(false); }
  }
  async function deactivate() {
    if (!onDeactivate || saving) return;
    setSaving(true);
    try { await onDeactivate(); }
    finally { setSaving(false); }
  }

  return (
    <Box sx={{ width: '100%', minWidth: 0, bgcolor: 'var(--bg)', display: 'flex', flexDirection: 'column' }}>
      <Box sx={{ position: 'sticky', top: 0, zIndex: 1, bgcolor: 'var(--bg)', px: 1.5, py: 1, flexShrink: 0, borderBottom: '1px solid var(--rule)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <Box sx={{ minWidth: 0, flex: 1, display: 'flex', alignItems: 'center', gap: 1.25 }}>
          <Box sx={{ display: 'flex', flexShrink: 0, color: componentInk(zoneChannel(zone)) }}><Icon size={18} strokeWidth={1.75} aria-hidden /></Box>
          <Box sx={{ minWidth: 0 }}>
            <Typography sx={{ fontFamily: 'monospace', fontSize: 14, fontWeight: 700, lineHeight: 1.3, color: 'var(--ink)', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {zone.location_code}
            </Typography>
            <Typography sx={{ fontSize: 11, color: 'var(--ink-3)' }}>
              {roleLabel}{zone.parent_location_code && parent?.type !== 'warehouse' && <> · <span>In {zone.parent_location_code}</span></>}
            </Typography>
          </Box>
        </Box>
        <Box sx={{ display: 'flex', flexShrink: 0 }}>
          {collapseButton}
          <IconButton size="small" title="Close inspector" disabled={saving} onClick={onClose} sx={{ width: 26, height: 26, color: 'var(--ink-3)' }}>
            <X size={13} />
          </IconButton>
        </Box>
      </Box>
      {guidance}
      <Box data-testid="zone-inspector-content" sx={{ p: 1.5, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {/* The warehouse root is passive — never a lifecycle target. */}
        {zone.type !== 'warehouse' && (
          <Box data-testid="zone-lifecycle-row" sx={{ display: 'flex', alignItems: 'center', gap: 0.875 }}>
            <Box sx={{ width: 8, height: 8, boxSizing: 'border-box', borderRadius: '50%', flexShrink: 0, bgcolor: isActive ? 'var(--good-ink)' : 'transparent', border: isActive ? 'none' : '1.5px solid var(--ink-3)' }} />
            <Typography sx={{ fontSize: 12, fontWeight: 600, color: isActive ? 'var(--ink)' : 'var(--ink-3)' }}>
              {isActive ? 'Active' : 'Inactive'}
            </Typography>
          </Box>
        )}
        <Box>
          <Box sx={{ mb: 0.75, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <Typography sx={SECTION_SX}>Size &amp; position</Typography>
            {onRotate && zone.type !== 'warehouse' && zone.position_x != null && (
              <Button size="small" variant="outlined" disableRipple startIcon={<RotateCw size={12} />} title="Turn a quarter around the centre" onClick={() => { if (!saving) onRotate(); }}
                sx={{ ...ACTION_BUTTON_SX, minHeight: 26 }}>Rotate 90°</Button>
            )}
          </Box>
          {([
            { testId: 'geometry-size-row', fields: [
              { label: 'Width', short: 'Width', field: 'width' as const, value: drafts.width },
              { label: 'Depth', short: 'Depth', field: 'depth' as const, value: drafts.depth },
            ] },
            { testId: 'geometry-position-row', fields: [
              { label: 'Position X', short: 'X', field: 'position_x' as const, value: drafts.position_x },
              { label: 'Position Y', short: 'Y', field: 'position_y' as const, value: drafts.position_y },
            ] },
          ]).map((row) => (
            <Box key={row.testId} data-testid={row.testId} sx={{ ...FIELD_GRID_SX, gap: 0.75, '& + &': { mt: 0.75 } }}>
              {row.fields.map(({ label, short, field, value }) => (
                <TextField key={field} size="small" value={value} onChange={(e) => changeDraft(field, e.target.value)}
                  error={!!errors[field]} helperText={errors[field]}
                  onBlur={() => blurField(field, value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') { e.preventDefault(); void commitField(field, value); }
                    if (e.key === 'Escape') { e.stopPropagation(); resetDraft(); }
                  }}
                  disabled={saving}
                  sx={INLINE_FIELD_SX}
                  inputProps={{ 'aria-label': label, style: INLINE_INPUT }}
                  InputProps={{ startAdornment: <Box component="span" aria-hidden sx={{ mr: 0.75, fontSize: 11, color: 'var(--ink-3)' }}>{short}</Box>,
                    endAdornment: <Box component="span" aria-hidden sx={{ ml: 0.5, fontSize: 11, color: 'var(--ink-3)' }}>m</Box> }} />
              ))}
            </Box>
          ))}
        </Box>

        {/* P5-16: beside the dimensions, also with the Tab key: Width, Depth, X, Y, Front, Rear, Shelves, Moves with, actions. */}
        {onUpdateZone && accessSpaceOffered(zone, parent?.type) && (
          <Box data-testid="access-space" sx={{ pt: 1.5, borderTop: '1px solid var(--rule)' }}>
            <Typography sx={{ ...SECTION_SX, mb: 0.75 }}>Access space</Typography>
            <Box sx={{ ...FIELD_GRID_SX, gap: 0.75 }}>
              {([['access_front_m', 'Front', 'Access space in front'], ['access_rear_m', 'Rear', 'Access space behind']] as const).map(([field, short, label]) => (
                <TextField key={field} size="small" value={drafts[field]} placeholder="Not set" onChange={(e) => changeDraft(field, e.target.value)}
                  error={!!errors[field]} helperText={errors[field]}
                  onBlur={() => blurField(field, drafts[field])}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') { e.preventDefault(); void commitField(field, drafts[field]); }
                    if (e.key === 'Escape') { e.stopPropagation(); resetDraft(); }
                  }}
                  disabled={saving} sx={INLINE_FIELD_SX}
                  inputProps={{ 'aria-label': label, style: INLINE_INPUT }}
                  InputProps={{ startAdornment: <Box component="span" aria-hidden sx={{ mr: 0.75, fontSize: 11, color: 'var(--ink-3)' }}>{short}</Box>,
                    endAdornment: drafts[field] ? <Box component="span" aria-hidden sx={{ ml: 0.5, fontSize: 11, color: 'var(--ink-3)' }}>m</Box> : undefined }} />
              ))}
            </Box>
            {hasAccessSpace(zone) && (
              <TextField select size="small" value={frontSide(zone)} SelectProps={{ native: true }} disabled={saving}
                onChange={(e) => { if (!saving) void saveFront(e.target.value); }}
                inputProps={{ 'aria-label': 'Front of the rack' }}
                InputProps={{ startAdornment: <Box component="span" aria-hidden sx={{ mr: 0.75, fontSize: 11, color: 'var(--ink-3)', whiteSpace: 'nowrap' }}>Front faces</Box> }}
                sx={{ mt: 0.75, width: '100%', '& .MuiInputBase-input': { py: 0.75, fontSize: 11, lineHeight: 1.4, minHeight: 0, height: 'auto' } }}>
                <option value="north">North</option>
                <option value="east">East</option>
                <option value="south">South</option>
                <option value="west">West</option>
              </TextField>
            )}
            <Box role="status">
              {blockedAccess.map(({ side, wanted, free, blockedBy, edge }) => (
                <Typography key={side} data-access-warning={side} sx={{ mt: 0.75, fontSize: 11, color: 'var(--warning-text)' }}>
                  {side === 'front' ? 'In front' : 'Behind'}: {free} m free of {wanted} m. {edge ? 'The floor ends there.'
                    : `${blockedBy.slice(0, 3).join(', ')}${blockedBy.length > 3 ? ` and ${blockedBy.length - 3} more` : ''} ${blockedBy.length > 1 ? 'are' : 'is'} in the way.`}
                </Typography>
              ))}
            </Box>
          </Box>
        )}
        {saveError && <Typography role="alert" sx={{ fontSize: 11, color: 'error.main' }}>{saveError}</Typography>}
        {(zone.zone_type === 'ship' || zone.zone_type === 'receive') && (
          <Box>
            <Typography sx={{ ...SECTION_SX, mb: 0.75 }}>Dock opening</Typography>

            <TextField
              select
              size="small"
              value={zone.dock_face ?? ''}
              onChange={(e) => {
                const value = e.target.value;
                if (saving) return;
                void onUpdateZone?.(zone.location_code, {
                  dock_face: value === ''
                    ? null
                    : value as 'north' | 'south' | 'east' | 'west' | 'none',
                });
              }}
              SelectProps={{ native: true }}
              disabled={saving}
              inputProps={{ 'aria-label': 'Dock opening' }}
              sx={{ width: '100%', '& .MuiInputBase-input': { py: 0.75, fontSize: 11 } }}
            >
              <option value="">Auto</option>
              <option value="north">North</option>
              <option value="south">South</option>
              <option value="east">East</option>
              <option value="west">West</option>
              <option value="none">None</option>
            </TextField>
          </Box>
        )}
        {/* Final acceptance B: offered for storage only; existing shelves on a
            station stay visible (preserved), without a new one. */}
        {(showLevels || shelvesListed) && (
          <RackLevelPositions key={`levels-${zone.location_code}`} rack={zone} allZones={allZones} listed={shelvesListed}
            countField={showLevels && <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.5 }}>
              {/* The space is kept, so that the field does not move when the buttons appear. */}
              <Box sx={{ width: 92, height: 30, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 0.5, flexShrink: 0 }}>
                {shelvesModified ? (<>
                  <Button size="small" variant="outlined" data-shelf-action="" sx={QUIET_BUTTON_SX} disabled={saving || !!errors.rack_levels}
                    onMouseDown={event => event.preventDefault()} onClick={() => void commitField('rack_levels', drafts.rack_levels)}>Save</Button>
                  <IconButton size="small" data-shelf-action="" aria-label="Revert shelves" title="Revert" disabled={saving}
                    onMouseDown={event => event.preventDefault()} onClick={revertShelves}><RotateCcw size={13} /></IconButton>
                </>) : <Typography role="status" sx={{ fontSize: 11, color: 'var(--confirm-ink)' }}>{shelvesSaved && !saving ? 'Saved' : ''}</Typography>}
              </Box>
              <TextField size="small" type="number" value={drafts.rack_levels}
              disabled={saving} error={!!errors.rack_levels} helperText={errors.rack_levels}
              sx={{ ...INLINE_FIELD_SX, width: errors.rack_levels ? 150 : 72, flexShrink: 0 }}
              onChange={event => { setShelvesSaved(false); changeDraft('rack_levels', event.target.value); }}
              onBlur={event => { if (!(event.relatedTarget as HTMLElement | null)?.closest('[data-shelf-action]')) blurField('rack_levels', drafts.rack_levels); }}
              onKeyDown={event => {
                if (event.key === 'Enter') { event.preventDefault(); void commitField('rack_levels', drafts.rack_levels); }
                if (event.key === 'Escape') { event.stopPropagation(); resetDraft(); }
              }}
              inputProps={{ 'aria-label': 'Number of shelves', min: 1, max: 20, style: { ...INLINE_INPUT, textAlign: 'left' } }} />
            </Box>}
            enabled={allowRackLevelAssignment && rackLevelAssignmentOffered(zone) && zone.active && !saving}
            onCreateZone={onCreateZone} onPrintBarcode={saving ? undefined : onPrintBarcode} />
        )}
        {(zone.type === 'shelf' || (zone.type === 'bin' && zone.zone_type === 'pick')) && (unlevelledChildren.length > 0 || allowChildPositionConfiguration) && (
          <ChildPositions key={zone.location_code} parent={zone} children={unlevelledChildren} allZones={allZones}
            enabled={allowChildPositionConfiguration && zone.active && !saving}
            onCreateZone={onCreateZone} onPrintBarcode={saving ? undefined : onPrintBarcode} />
        )}
        {groupControl}
        {zone.barcode && <Typography sx={{ fontSize: 11, color: 'var(--ink-3)', overflowWrap: 'anywhere' }}>Barcode: {zone.barcode}</Typography>}

        <Box role="group" aria-label="Location actions" sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 0.75, pt: 1.5, borderTop: '1px solid var(--rule)' }}>
          {onDuplicate && <Button size="small" variant="outlined" disableRipple title="Multiply location" startIcon={<Copy size={13} />} onClick={() => { if (!saving) onDuplicate(); }} sx={ACTION_BUTTON_SX}>Multiply</Button>}
          {zone.type !== 'warehouse' && <>
            <Button size="small" variant="outlined" disableRipple startIcon={<Tag size={13} />} disabled={!onPrintBarcode} onClick={() => { if (!saving) onPrintBarcode?.(zone.location_code); }} sx={ACTION_BUTTON_SX}>Print label</Button>
            <Button size="small" variant="outlined" disableRipple startIcon={<Power size={13} />} disabled={saving || !onDeactivate} onClick={() => void deactivate()} sx={ACTION_BUTTON_SX}>Deactivate</Button>
          </>}
          {onUpdateZone && zone.type !== 'warehouse' && zone.position_x != null && (
            <Button size="small" variant="outlined" disableRipple startIcon={<MapPinOff size={13} />} disabled={saving} onClick={() => void submit({ position_x: null, position_y: null })}
              title="The location itself stays. You can place it again from the palette." sx={ACTION_BUTTON_SX}>Remove from floor</Button>
          )}
        </Box>
        <Box sx={{ pt: 1, borderTop: '1px solid var(--rule)' }}>
          <Button size="small" fullWidth disableRipple startIcon={<Trash2 size={13} />} onClick={() => { if (!saving) onRequestDelete?.(); }}
            sx={{ ...ACTION_BUTTON_SX, color: 'var(--critical-text)', border: '1px solid transparent', '&:hover': { borderColor: 'var(--critical-text)', bgcolor: 'transparent' } }}>Delete location</Button>
        </Box>
      </Box>
    </Box>
  );
}

// ── Metre ruler ───────────────────────────────────────────────────────────────
function Ruler({ length, horizontal, scale, offset: off, zoom }: {
  /** Physical extent in metres from the floor origin (0). */
  length: number; horizontal: boolean; scale: number; offset: number; zoom: number;
}) {
  const step   = zoom < 0.6 ? 2 : 1;
  const ticks  = Math.ceil(length / step) + 1;
  const tickPx = step * scale * zoom;
  return (
    <svg data-testid={horizontal ? 'floor-ruler-x' : 'floor-ruler-y'} width={horizontal ? '100%' : RULER_SIZE} height={horizontal ? RULER_SIZE : '100%'} style={{ display: 'block', flexShrink: 0 }}>
      <rect width="100%" height="100%" fill="var(--bg-2)" />
      {Array.from({ length: ticks }, (_, i) => {
        const pos = off + i * tickPx;
        if (pos < 0) return null;
        const label = `${i * step}m`;
        return horizontal ? (
          <g key={i} transform={`translate(${pos},0)`}>
            <line x1="0" y1={RULER_SIZE - 6} x2="0" y2={RULER_SIZE} stroke="var(--rule)" strokeWidth="1" />
            <text x="3" y={RULER_SIZE - 9} fontSize="11" fill="var(--ink-3)">{label}</text>
          </g>
        ) : (
          <g key={i} transform={`translate(0,${pos})`}>
            <line x1={RULER_SIZE - 6} y1="0" x2={RULER_SIZE} y2="0" stroke="var(--rule)" strokeWidth="1" />
            <text x="2" y="13" fontSize="11" fill="var(--ink-3)">{label}</text>
          </g>
        );
      })}
      <line x1={horizontal ? 0 : RULER_SIZE} y1={horizontal ? RULER_SIZE : 0}
        x2={horizontal ? '100%' : RULER_SIZE} y2={horizontal ? RULER_SIZE : '100%'}
        stroke="var(--rule)" strokeWidth="1" />
    </svg>
  );
}

// ── CanvasEditor ──────────────────────────────────────────────────────────────
type PlanLocationActions = {
  press: (e: React.MouseEvent, zone: WarehouseZone) => void;
  point: (code: string | null) => void;
  leave: () => void;
  key: (e: React.KeyboardEvent, zone: WarehouseZone) => void;
  resize: (e: React.MouseEvent, zone: WarehouseZone, edge: ResizeState['edge']) => void;
};
type PlanLocationProps = {
  zone: WarehouseZone;
  /** The rectangle as drawn, in pixels of the plan. */
  px: number; py: number; pw: number; ph: number;
  flow: ReturnType<typeof nearestSide>;
  place: PlanName | undefined;
  coded: boolean; issue: boolean; saving: boolean; isSelected: boolean; resizable: boolean; isDragging: boolean;
  mode: CanvasMode;
  actions: { readonly current: PlanLocationActions | null };
};
const samePlace = (a: PlanName | undefined, b: PlanName | undefined) => a === b || !!a && !!b
  && a.x === b.x && a.y === b.y && a.anchor === b.anchor && a.inside === b.inside && a.turned === b.turned && a.size === b.size;
const HANDLE = 8;

/** One location on the 2D plan. MAP-PERF-03: drawn again only when something about it changes, not on every step of a gesture elsewhere. */
const PlanLocation = memo(function PlanLocation({ zone, px, py, pw, ph, flow, place, coded, issue, saving, isSelected, resizable, isDragging, mode, actions }: PlanLocationProps) {
  const isWarehouse = zone.type === 'warehouse';
  const [focused, setFocused] = useState(false);
  const nameWidth = zone.type !== 'bin' && place?.inside ? planNameWidth(zone.location_code, place.size) + 8 : 0;
  // Names share one size, so moving one location can move many names; their shapes stay as they are.
  const shape = useMemo(() => <PlanShape zone={drawnZone(zone, coded)} w={pw} h={ph} flow={flow} nameWidth={nameWidth} />, [zone, coded, pw, ph, flow, nameWidth]);
  const isDock = zone.zone_type === 'ship' || zone.zone_type === 'receive';
  // 09.3: like the map, a station speaks of shelves only when they have codes.
  const shelfCount = zone.rack_levels != null && (!RACK_LEVEL_EXCLUDED_ZONE_TYPES.has(zone.zone_type ?? '') || coded) ? Number(zone.rack_levels) : 0;
  const described = [zone.location_code, componentLabel(zone), shelfCount > 0 && `${shelfCount} ${shelfCount === 1 ? 'shelf' : 'shelves'}`,
    isDock && zone.dock_face == null && 'Opening: Auto', zone.active === false && 'Inactive', issue && 'Check its place on the floor'].filter(Boolean).join(', ');
  return (
    <g transform={`translate(${px},${py})`}
      data-zone-code={zone.location_code}
      data-zone-type={zone.type}
      onMouseDown={isWarehouse ? undefined : (e) => actions.current?.press(e, zone)}
      {...(isWarehouse ? {} : {
        role: 'button', tabIndex: 0, 'aria-label': described, 'aria-pressed': isSelected,
        onMouseEnter: () => actions.current?.point(zone.location_code), onMouseLeave: () => actions.current?.point(null),
        onFocus: () => { setFocused(true); actions.current?.point(zone.location_code); }, onBlur: () => { setFocused(false); actions.current?.leave(); },
        onKeyDown: (e: React.KeyboardEvent) => actions.current?.key(e, zone),
      })}
      style={{ outline: 'none', cursor: isWarehouse ? 'default' : mode === 'pan' ? 'grab' : mode === 'marquee' ? 'default' : isDragging ? 'grabbing' : 'grab', pointerEvents: isWarehouse ? 'none' : undefined }}>
      <rect x="0" y="0" width={pw} height={ph} fill="transparent" stroke={isWarehouse ? 'var(--plan-area)' : 'none'} strokeWidth={isWarehouse ? 1.2 : 0} />
      {!isWarehouse && <title>{described}</title>}
      {/* FP-214: saving and inactive stay apart: inactive is fainter and has a dashed outline. */}
      <g style={{ pointerEvents: 'none' }} opacity={saving ? 0.6 : zone.active === false ? 0.45 : 1}>
        {shape}
      </g>
      {isSelected && !isWarehouse && (
        <>
        <rect x="-1.25" y="-1.25" width={pw + 2.5} height={ph + 2.5} rx="2" fill="none" stroke="var(--accent)" strokeWidth="1.5" style={{ pointerEvents: 'none' }} />
        <rect x="-3" y="-3" width={pw + 6} height={ph + 6} rx="3" fill="none" stroke="var(--accent-text)" strokeWidth="2" style={{ pointerEvents: 'none' }} />
        </>
      )}
      {/* Only a focused location can show its ring, so only that one has it; the stylesheet still decides whether the focus is visible. */}
      {focused && !isWarehouse && <rect data-focus-ring="" x="-7" y="-7" width={pw + 14} height={ph + 14} rx="5" fill="none" stroke="var(--ink)" strokeWidth="1.5" strokeDasharray="4 3" style={{ pointerEvents: 'none' }} />}
      {place && (
        <text x={place.x} y={place.y} textAnchor={place.anchor} dominantBaseline="central" transform={place.turned ? `rotate(-90 ${place.x} ${place.y})` : undefined}
          fontSize={place.size} fontFamily="monospace" fontWeight={isSelected ? 700 : 600} fill="var(--ink)"
          stroke={zone.type === 'bin' && place.inside ? 'var(--plan-top)' : 'var(--map-floor)'} strokeWidth="3" strokeLinejoin="round"
          style={{ paintOrder: 'stroke', pointerEvents: 'none', userSelect: 'none' }}>
          {zone.location_code}
        </text>
      )}
      {/* Resize handles — selected zone only */}
      {resizable && !isWarehouse && ([['e', pw + 3, ph / 2, 'ew-resize'], ['s', pw / 2, ph + 3, 'ns-resize'], ['se', pw + 3, ph + 3, 'nwse-resize']] as const).map(([edge, x, y, cursor]) => (
        <rect key={edge} x={x - HANDLE / 2} y={y - HANDLE / 2} width={HANDLE} height={HANDLE} rx="2"
          fill="var(--surface)" stroke="var(--accent-text)" strokeWidth="1.5" style={{ cursor }}
          onMouseDown={(e) => actions.current?.resize(e, zone, edge)} />
      ))}
    </g>
  );
}, (before, after) => samePlace(before.place, after.place)
  && (Object.keys(after) as Array<keyof PlanLocationProps>).every(key => key === 'place' || Object.is(before[key], after[key])));

export function CanvasEditor({ 
  zones: allZones,
  allowChildPositionConfiguration = false,
  allowRackLevelAssignment = false,
  minimumMappingReady,
  onUpdateZone: persistZone,
  onEditingBlockedChange,
  onUpdateZonePositions,
  onUpdateLayoutGroup,
  onDeleteZone,
  onDeleteZones,
  onSetZonesActive,
  onDuplicateZones,
  advancedEditing = true,
  onCreateZone,
  onPrintBarcode,
  onViewIn3D,
  initialSelection,
  onSelectionChange,
  firstLocationGuidance,
}: CanvasEditorProps) {
  // Bins beneath stock racks/shelf frames are identities within the parent,
  // never independent floor objects or candidates for floor placement. An inactive location is off the plan and takes no space.
  const zones = useMemo(() => mapObjects(allZones), [allZones]);
  const svgRef = useRef<SVGSVGElement>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom]         = useState(1);
  const [offset, setOffset]     = useState({ x: 40, y: 40 });
  // 09.4: a level or position on the map is part of its rack on the floor.
  const [selected, setSelection] = useState<Set<string>>(() => {
    let zone = allZones.find(item => item.location_code === initialSelection);
    for (let hops = 0; zone && hops < allZones.length && !isPlacedSelectable(zone, zones); hops++) {
      const parent: string | null = zone.parent_location_code;
      zone = allZones.find(item => item.location_code === parent);
    }
    return new Set(zone && isPlacedSelectable(zone, zones) ? [zone.location_code] : []);
  });
  // The one way to change the selection, so no gesture can build a group where groups cannot be edited.
  const setSelected = useCallback((change: Set<string> | ((current: Set<string>) => Set<string>)) => setSelection(current => {
    const next = typeof change === 'function' ? change(current) : change;
    return advancedEditing || next.size <= 1 ? next : new Set([...next].slice(-1));
  }), [advancedEditing]);
  const reportedSelection = useRef(selected);
  useEffect(() => {
    if (reportedSelection.current === selected) return;
    reportedSelection.current = selected;
    onSelectionChange?.([...selected]);
  }, [selected, onSelectionChange]);
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false);
  const [firstLocationCode, setFirstLocationCode] = useState<string | null>(null);
  const [firstLocationSeen, setFirstLocationSeen] = useState(false);
  const [mode, setMode] = useState<CanvasMode>('pointer');
  const [marquee, setMarquee] = useState<MarqueeState | null>(null);
  /** P2-1: what the last marquee caught, while the selection is all of it or one type of it. */
  const [captured, setCaptured] = useState<string[] | null>(null);
  const [dropBlocked, setDropBlocked] = useState<readonly string[]>([]);
  const contextRef = useRef<HTMLDivElement>(null);
  const panelSideFor = useRef<{ captured: string[] | null; selection: string }>({ captured: null, selection: '' });
  const panelSize = useRef<{ panel: DOMRect; view: DOMRect } | null>(null);
  const [panelSide, setPanelSide] = useState<'left' | 'right'>('right');
  const [panelOnTop, setPanelOnTop] = useState(false);
  const [floorSettingsOpen, setFloorSettingsOpen] = useState(false);
  const [optimisticCreatedZones, setOptimisticCreatedZones] = useState<WarehouseZone[]>([]);
  // MAP-02 M02: Multiply belongs to the selection it was opened for; a new selection ends it.
  const [multiply, setMultiply] = useState<{ selection: string; form: MultiplyForm; saveError: string | null } | null>(null);
  const multiplySubmitting = useRef(false);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [bulkActionPending, setBulkActionPending] = useState(false);
  const [flipped, setFlipped]   = useState(false); // angle preset: standard vs mirrored
  const [localPositions, setLocalPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [localSizes, setLocalSizes]         = useState<Record<string, { w: number; h: number }>>({});
  // Optimistic placement: zones placed this session before props re-render with new coordinates
  const [placedCoords, setPlacedCoords] = useState<Record<string, { x: number; y: number }>>({});
  const [pendingWrites, setPendingWrites] = useState(0);
  const [draftBlocked, setDraftBlocked] = useState(false);
  const [gestureError, setGestureErrorState] = useState<{ text: string; id: number } | null>(null);
  /** Every refusal is a new message, also with the same words (13.4). */
  const setGestureError = (text: string | null) => setGestureErrorState(last => text ? { text, id: (last?.id ?? 0) + 1 } : null);
  const [precision, setPrecision] = useState<PrecisionSettings>(DEFAULT_PRECISION);
  const precisionRef = useRef(precision);
  precisionRef.current = precision;
  // 01.2: arrow keys that are not saved yet, with the positions they started from.
  // A gap that is being typed waits here too, without a timer: Enter, leaving the field or any press saves it.
  const nudgeRef = useRef<{ starts: Moves; timer?: number; gap?: boolean } | null>(null);
  const [nudging, setNudging] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const deleteOpener = useRef<Element | null>(null);
  useEffect(() => { onEditingBlockedChange?.(pendingWrites > 0 || draftBlocked || nudging); }, [pendingWrites, draftBlocked, nudging, onEditingBlockedChange]);
  const [lastSaved, setLastSaved] = useState<Date | null>(null);
  const dragRef   = useRef<DragState | null>(null);
  const panRef    = useRef<PanState | null>(null);
  const resizeRef = useRef<ResizeState | null>(null);
  const marqueeRef = useRef<MarqueeState | null>(null);
  const automaticViewportRef = useRef(true);
  const measuredViewportRef = useRef({ w: 0, h: 0 });
  const savingRef = useRef<Set<string>>(new Set());
  const locationActions = useRef<PlanLocationActions | null>(null);
  const latestZones = useRef(allZones);
  latestZones.current = allZones;
  const onUpdateZone = useMemo(() => persistZone ? async (code: string, payload: Parameters<NonNullable<CanvasEditorProps['onUpdateZone']>>[1]) => {
    setPendingWrites(value => value + 1);
    const original = allZones.find(zone => zone.location_code === code);
    const superseded = () => {
      const latest = latestZones.current.find(zone => zone.location_code === code);
      return (['width', 'depth', 'position_x', 'position_y', 'rack_levels'] as const).some(field =>
        payload[field] !== undefined && String(latest?.[field] ?? '') !== String(original?.[field] ?? '')
        && String(latest?.[field] ?? '') !== String(payload[field] ?? ''));
    };
    const clearPreview = () => {
      setLocalSizes(current => { const next = { ...current }; delete next[code]; return next; });
      setLocalPositions(current => { const next = { ...current }; delete next[code]; return next; });
    };
    try {
      await persistZone(code, payload);
      if (superseded()) { clearPreview(); return; }
      if (payload.position_x !== undefined || payload.position_y !== undefined) {
        if (payload.position_x === null || payload.position_y === null) setPlacedCoords(current => {
          const next = { ...current }; delete next[code]; return next;
        });
        setLocalPositions(current => {
          const next = { ...current };
          if (payload.position_x === null || payload.position_y === null) delete next[code];
          else next[code] = { x: payload.position_x ?? Number(original?.position_x ?? 0), y: payload.position_y ?? Number(original?.position_y ?? 0) };
          return next;
        });
      }
      if (payload.width !== undefined || payload.depth !== undefined) {
        setLocalSizes(current => ({ ...current, [code]: {
          w: payload.width === null ? componentFootprint.width : payload.width ?? Number(original?.width ?? componentFootprint.width),
          h: payload.depth === null ? componentFootprint.depth : payload.depth ?? Number(original?.depth ?? componentFootprint.depth),
        } }));
      }
    } catch (failure) {
      if (superseded()) clearPreview();
      throw failure;
    } finally { setPendingWrites(value => value - 1); }
  } : undefined, [persistZone, allZones]);
  const previousGeometry = useRef(allZones);
  useEffect(() => {
    const changed = allZones.filter(zone => {
      const before = previousGeometry.current.find(item => item.location_code === zone.location_code);
      return before && ['position_x', 'position_y', 'width', 'depth'].some(field => before[field as keyof WarehouseZone] !== zone[field as keyof WarehouseZone]);
    }).map(zone => zone.location_code);
    previousGeometry.current = allZones;
    if (changed.length && pendingWrites === 0) {
      setLocalPositions(current => Object.fromEntries(Object.entries(current).filter(([code]) => !changed.includes(code))));
      setLocalSizes(current => Object.fromEntries(Object.entries(current).filter(([code]) => !changed.includes(code))));
    }
  }, [allZones, pendingWrites]);
  // FP-11: alignment guide lines, shown while dragging a frame zone
  // (warehouse/lane/shelf) if it lines up with a sibling frame zone's
  // left/center/right or top/center/bottom edge. Scoped to frame zones
  // only — they currently get zero positioning assistance (freeDelta
  // skips them entirely), unlike bins which already have collision-snap.
  // x/y are in SVG canvas coordinates (post-toSvg), null when no snap active.
  const [alignGuides, setAlignGuides] = useState<{ x: number | null; y: number | null }>({ x: null, y: null });
  // Merge prop-positioned zones with optimistically placed zones
  // GH-1176: a fresh root (null x/y, valid size) renders as the boundary at the
  // implicit origin. Render projection only — nothing here is persisted, and
  // the root stays non-selectable/non-draggable via isSelectableZone.
  const positionedZones = useMemo(() => [
    ...zones.map(projectWarehouseRoot).filter(z => z.position_x != null && z.position_y != null),
    ...zones.filter(z => z.position_x == null && placedCoords[z.location_code] != null).map(z => ({
      ...z,
      position_x: placedCoords[z.location_code].x,
      position_y: placedCoords[z.location_code].y,
    })),
    ...optimisticCreatedZones.filter(
      (optimisticZone) => !zones.some((zone) => zone.location_code === optimisticZone.location_code),
    ),
  ], [zones, placedCoords, optimisticCreatedZones]);
  useEffect(() => {
    setOptimisticCreatedZones((current) => current.filter(
      (optimisticZone) => !zones.some((zone) => zone.location_code === optimisticZone.location_code),
    ));
  }, [zones]);
  useEffect(() => {
    setSelected((current) => {
      const next = selectableCodes(current, zones);
      return next.size === current.size && [...next].every((code) => current.has(code)) ? current : next;
    });
  }, [zones]);
  // Refs for latest values — avoids stale closure captures inside useEffect mousemove handler
  const positionedZonesRef = useRef(positionedZones);
  const localSizesRef      = useRef(localSizes);
  const localPositionsRef  = useRef(localPositions);
  const zoomRef             = useRef(zoom);
  const offsetRef          = useRef(offset);
  const selectedRef        = useRef(selected);
  // Sync refs synchronously on every render — avoids stale closure in mousemove handler
  positionedZonesRef.current = positionedZones;
  localSizesRef.current      = localSizes;
  localPositionsRef.current  = localPositions;
  zoomRef.current            = zoom;
  offsetRef.current          = offset;
  selectedRef.current        = selected;
  /** Locations as drawn: saved geometry plus moves and sizes still being saved. */
  const floorZones = useMemo(() => positionedZones.map(zone => {
    const position = localPositions[zone.location_code];
    const size = localSizes[zone.location_code];
    return !position && !size ? zone : { ...zone,
      position_x: position?.x ?? zone.position_x, position_y: position?.y ?? zone.position_y,
      width: size?.w ?? zone.width, depth: size?.h ?? zone.depth };
  }), [positionedZones, localPositions, localSizes]);
  /** The location under the pointer or with keyboard focus: its name shows even where it does not fit. */
  const [pointed, setPointed] = useState<string | null>(null);
  const unpositionedCount = zones.filter(z => z.type !== 'warehouse' && z.position_x == null && !placedCoords[z.location_code]).length;
  const selectedZones = positionedZones.filter((zone) => selected.has(zone.location_code) && isSelectableZone(zone));
  const selectedZone = selectedZones.length === 1 ? selectedZones[0] : null;
  const locationByCode = useMemo(() => new Map([...zones, ...positionedZones].map(zone => [zone.location_code, zone])), [zones, positionedZones]);
  const selectionKey = JSON.stringify([...selected].sort());
  const multiplying = multiply?.selection === selectionKey ? multiply : null;
  const capturedZones = captured ? positionedZones.filter(zone => captured.includes(zone.location_code) && isSelectableZone(zone)) : [];
  const capturedTypes = [...new Set(capturedZones.map(componentLabel))].sort((a, b) => a.localeCompare(b));
  const capturedOf = (type: string) => type === 'all' ? capturedZones : capturedZones.filter(zone => componentLabel(zone) === type);
  const activeFilter = capturedTypes.length < 2 ? undefined
    : ['all', ...capturedTypes].find(type => JSON.stringify(capturedOf(type).map(zone => zone.location_code).sort()) === selectionKey);
  useEffect(() => { if (captured && !activeFilter) setCaptured(null); }, [captured, activeFilter]);
  useEffect(() => { setMultiply(current => current?.selection === selectionKey ? current : null); }, [selectionKey]);

  const warehouseRoots = zones.filter((zone) => zone.type === 'warehouse');
  const warehouseRoot = warehouseRoots.length === 1 ? warehouseRoots[0] : null;
  const viewportRoot = useMemo(
    () => (warehouseRoot ? projectWarehouseRoot(warehouseRoot) : null),
    [warehouseRoot],
  );
  // GH-1176: once a usable warehouse root exists, its projected bounds ARE the
  // floor (pan limits, rulers, grid, area). CANVAS_W x CANVAS_H is only the
  // fallback when there is no usable boundary. Rulers and grid measure from the
  // world origin, so their extent is the root's far edge.
  const floorBounds = useMemo(() => (hasUsableWarehouseBounds(viewportRoot)
    ? {
        x: Number(viewportRoot.position_x),
        y: Number(viewportRoot.position_y),
        width: Number(viewportRoot.width),
        depth: Number(viewportRoot.depth),
      }
    : { x: 0, y: 0, width: CANVAS_W, depth: CANVAS_H }), [viewportRoot]);
  const floorBoundsRef = useRef(floorBounds);
  floorBoundsRef.current = floorBounds;
  const floorExtentW = floorBounds.x + floorBounds.width;
  const floorExtentH = floorBounds.y + floorBounds.depth;
  const floorArea = Number((floorBounds.width * floorBounds.depth).toFixed(2));

  // GH-1176: boundary guidance while the root has no usable Width/Depth yet —
  // a boundary concern only, independent of operational-floor readiness.
  // Anchored to Floor settings; opening the panel (either way) fulfils it.
  // Per-instance only — a refresh before bounds are set may show it again.
  const [dismissedGuidancePhase, setDismissedGuidancePhase] = useState<'boundary' | 'stock' | null>(null);
  const [floorSettingsAnchorEl, setFloorSettingsAnchorEl] = useState<HTMLButtonElement | null>(null);
  const [stockLocationAnchorEl, setAttachedStockLocation] = useState<HTMLDivElement | null>(null);
  // MAP-PERF-03: the row reports itself as gone and back on every render of the palette. It lives as long as the editor,
  // so only a different row counts; passing on every report would render the whole editor twice.
  const attachedStockLocation = useRef<HTMLDivElement | null>(null);
  const setStockLocationAnchorEl = useCallback((node: HTMLDivElement | null) => {
    if (!node || node === attachedStockLocation.current) return;
    attachedStockLocation.current = node;
    setAttachedStockLocation(node);
  }, []);

  const showBoundaryGuidance =
    warehouseRoot != null &&
    !hasUsableWarehouseBounds(viewportRoot);

  const hasStockLocation = [...zones, ...optimisticCreatedZones].some(
    (zone) =>
      zone.active &&
      zone.type === 'bin' &&
      (zone.zone_type === 'pick' || zone.zone_type === 'storage'),
  );

  const [paletteCreateOpen, setPaletteCreateOpen] = useState(false);
  const showStockGuidance =
    warehouseRoot != null &&
    hasUsableWarehouseBounds(viewportRoot) &&
    // The app supplies canonical readiness; unknown must not become local truth.
    // Standalone canvas consumers retain their existing layout-only guidance.
    (minimumMappingReady === undefined ? !hasStockLocation : minimumMappingReady === false);

  // 11.4: setup moves on only when a save is settled, not on its optimistic preview.
  const settledGuidancePhase = useRef<'boundary' | 'stock' | null>(null);
  const guidancePhase: 'boundary' | 'stock' | null =
    pendingWrites > 0
      ? settledGuidancePhase.current
      : showBoundaryGuidance
        ? 'boundary'
        : showStockGuidance
          ? 'stock'
          : null;
  settledGuidancePhase.current = guidancePhase;
  const stockSpotlightOpen = guidancePhase === 'stock' && dismissedGuidancePhase !== 'stock';

  // GH-1341 UX-14: a coach mark must never cover the create popover it points to.
  const guidanceAnchorEl =
    paletteCreateOpen
      ? null
      : guidancePhase === 'boundary'
      ? floorSettingsAnchorEl
      : guidancePhase === 'stock'
        ? stockLocationAnchorEl
        : null;

  const openFloorSettings = () => {
    if (draftBlocked || pendingWrites > 0) return;
    setSelected(new Set());
    setFloorSettingsOpen(true);
  };

  const fitCurrentWarehouse = useCallback(() => {
    automaticViewportRef.current = true;
    const rect = svgRef.current?.getBoundingClientRect();
    const viewport = fitWarehouseToViewport(
      viewportRoot,
      rect?.width ?? 0,
      rect?.height ?? 0,
    );
    if (!viewport) return false;
    zoomRef.current = viewport.zoom; offsetRef.current = viewport.offset;
    setZoom(viewport.zoom);
    setOffset(viewport.offset);
    return true;
  }, [viewportRoot]);

  useEffect(() => {
    const element = svgRef.current;
    if (!element) return;
    let animationFrame: number | undefined;
    const update = () => {
      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const next = { w: rect.width, h: rect.height };
      const floor = floorBoundsRef.current;
      const bounds = { minX: floor.x * SCALE, maxX: (floor.x + floor.width) * SCALE,
        minY: floor.y * SCALE, maxY: (floor.y + floor.depth) * SCALE };
      if (automaticViewportRef.current && hasUsableWarehouseBounds(viewportRoot)) {
        fitCurrentWarehouse();
      } else {
        const viewport = preserveViewport({ zoom: zoomRef.current, offset: offsetRef.current },
          measuredViewportRef.current, next, bounds, 100);
        offsetRef.current = viewport.offset; setOffset(viewport.offset);
      }
      measuredViewportRef.current = next;
      return true;
    };
    const whenMeasurable = () => {
      if (!update()) animationFrame = window.requestAnimationFrame(whenMeasurable);
    };
    whenMeasurable();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : undefined;
    observer?.observe(element);
    window.addEventListener('resize', update);
    return () => {
      if (animationFrame !== undefined) window.cancelAnimationFrame(animationFrame);
      observer?.disconnect(); window.removeEventListener('resize', update);
    };
  }, [fitCurrentWarehouse, viewportRoot]);

  function zoomFromCenter(delta: number) {
    automaticViewportRef.current = false;
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    const floor = floorBoundsRef.current;
    const viewport = zoomViewportAtCenter({ zoom: zoomRef.current, offset: offsetRef.current }, delta,
      { w: rect.width, h: rect.height }, { minX: floor.x * SCALE, maxX: (floor.x + floor.width) * SCALE,
        minY: floor.y * SCALE, maxY: (floor.y + floor.depth) * SCALE }, MIN_ZOOM, MAX_ZOOM, 100);
    zoomRef.current = viewport.zoom; offsetRef.current = viewport.offset;
    setZoom(viewport.zoom); setOffset(viewport.offset);
  }

  /** 01.6: the point under the pointer stays where it is. */
  function zoomAtPointer(event: WheelEvent) {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    automaticViewportRef.current = false;
    const floor = floorBoundsRef.current, from = zoomRef.current;
    const factor = Math.min(1.25, Math.max(0.8, Math.exp(-(event.deltaY || event.deltaX) * 0.01)));
    const viewport = zoomViewportAt({ zoom: from, offset: offsetRef.current }, Math.min(MAX_ZOOM, Math.max(Math.min(MIN_ZOOM, from), from * factor)),
      { x: event.clientX - rect.left, y: event.clientY - rect.top }, { w: rect.width, h: rect.height },
      { minX: floor.x * SCALE, maxX: (floor.x + floor.width) * SCALE, minY: floor.y * SCALE, maxY: (floor.y + floor.depth) * SCALE }, 100);
    zoomRef.current = viewport.zoom; offsetRef.current = viewport.offset;
    setZoom(viewport.zoom); setOffset(viewport.offset);
  }

  const toSvg = useCallback((metres: number) => metres * SCALE * zoom, [zoom]);

  // 05.2: Add and Place keep the wanted position when it is free and
  // otherwise use the nearest free space inside the floor.
  function findFreePosition(item: { type: WarehouseLocationType; w: number; d: number }, wanted: { x: number; y: number }, code?: string) {
    return nearestFreePosition(item, wanted, floorZones.filter(zone => zone.location_code !== code), hasUsableWarehouseBounds(viewportRoot) ? floorBounds : null);
  }
  const defaultPosition = () => ({
    x: snapV(Math.max(0, (-offset.x + 200) / (SCALE * zoom))),
    y: snapV(Math.max(0, (-offset.y + 150) / (SCALE * zoom))),
  });

  async function placeZone(zone: WarehouseZone) {
    if (draftBlocked || pendingWrites > 0) return;
    const code = zone.location_code;
    const position = findFreePosition({ type: zone.type, w: Number(zone.width ?? componentFootprint.width), d: Number(zone.depth ?? componentFootprint.depth) }, defaultPosition(), code);
    setGestureError(position ? null : noRoomMessage(code));
    if (!position) return;
    setPlacedCoords(prev => ({ ...prev, [code]: position }));
    try { await onUpdateZone?.(code, { position_x: position.x, position_y: position.y }); }
    catch (failure) {
      setPlacedCoords(prev => { const next = { ...prev }; delete next[code]; return next; });
      setGestureError(geometryErrorMessage(failure));
    }
  }

  async function createPaletteComponent(item: FloorPlanningComponentDefinition, locationCode: string) {
    if (floorSettingsOpen && draftBlocked) throw new EditorNotice('Save or revert the floor size first.');
    if (!onCreateZone || draftBlocked || pendingWrites > 0) return;
    const position = findFreePosition({ type: item.type, w: item.defaultW, d: item.defaultD }, defaultPosition());
    if (!position) throw new EditorNotice(noRoomMessage(item.label));
    const { x, y } = position;
    await onCreateZone({
      location_code: locationCode,
      type: item.type,
      zone_type: item.zone_type,
      position_x: x,
      position_y: y,
      width: item.defaultW,
      depth: item.defaultD,
      rack_levels: item.defaultRackLevels ?? undefined,
    });
    const createdZone: WarehouseZone = {
      location_code: locationCode,
      type: item.type,
      parent_location_code: null,
      barcode: null,
      active: true,
      children_count: 0,
      position_x: x,
      position_y: y,
      width: item.defaultW,
      depth: item.defaultD,
      orientation: 0,
      rack_levels: item.defaultRackLevels,
      zone_type: item.zone_type,
      last_printed_at: null,
      warehouse_name: null,
    };
    setOptimisticCreatedZones((current) => [...current, createdZone]);
    setFloorSettingsOpen(false);
    // 11.14, 11.15: only the shop's very first stock location; an inactive one counts as well.
    if (item.id === 'pick' && ![...allZones, ...optimisticCreatedZones].some(zone => zone.type === 'bin' && (zone.zone_type === 'pick' || zone.zone_type === 'storage'))) {
      setFirstLocationCode(locationCode);
      setInspectorCollapsed(false);
    }
    setSelected(selectableCodes([locationCode], [...positionedZones, createdZone]));
  }

  const multiplySources = multiplying ? floorZones.filter(zone => selected.has(zone.location_code) && isSelectableZone(zone)) : [];
  // The preview, the messages and the request all come from this one plan.
  const multiplyPlan = multiplying ? planMultiply({
    form: multiplying.form, sources: multiplySources, floorZones, locations: [...allZones, ...optimisticCreatedZones],
    existingCodes: [...allZones, ...optimisticCreatedZones].map(zone => zone.location_code),
    floor: hasUsableWarehouseBounds(viewportRoot) ? floorBounds : null,
  }) : null;
  const codedPositions = multiplySources.filter(zone => zone.type === 'bin' || zone.type === 'shelf')
    .reduce((count, zone) => count + allZones.filter(child => child.type === 'bin' && child.parent_location_code === zone.location_code).length, 0);

  const selectedPlaced = () => floorZones.filter(zone => selected.has(zone.location_code) && isSelectableZone(zone));
  // Only worked out again when the selection or the plan changes, not on every movement of the pointer.
  // Not worked out again on every movement of a drag: the buttons wait for the release.
  const arrangeKeyRef = useRef('');
  const arrangeKey = dragRef.current?.moved ? arrangeKeyRef.current : selected.size > 1 ? JSON.stringify([[...selected].sort(), floorZones.map(zone => [zone.location_code, zone.parent_location_code, zone.layout_group_code ?? null, zone.type, zone.position_x, zone.position_y, zone.width, zone.depth])]) : '';
  arrangeKeyRef.current = arrangeKey;
  const arrangeReasons = useMemo(() => Object.fromEntries(arrangeKey ? ARRANGE_ACTIONS.flatMap(action => {
    const plan = planArrange(selectedPlaced(), floorZones, action);
    return 'reason' in plan ? [[action, plan.reason]] : [];
  }) : []) as Partial<Record<ArrangeAction, string>>, [arrangeKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const gaps = useMemo(() => ({ x: measureGap(selectedPlaced(), floorZones, 'x'), y: measureGap(selectedPlaced(), floorZones, 'y') }), [arrangeKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const canEditSelection = () => canSelect() && !bulkActionPending && savingRef.current.size === 0;
  const preview = (moves: Moves) => {
    const next = { ...localPositionsRef.current, ...Object.fromEntries(moves) };
    localPositionsRef.current = next; // the next key can come before the next render
    setLocalPositions(next);
  };
  const focusZone = (code: string | undefined) => {
    if (code) window.setTimeout(() => svgRef.current?.querySelector<SVGGElement>(`[data-zone-code="${CSS.escape(code)}"]`)?.focus(), 0);
  };

  /** Shows and saves new positions in one request: one location through its own route, several in one transaction. */
  async function savePositions(moves: Moves, starts: Moves) {
    const codes = [...moves.keys()];
    if (codes.length === 0 || (codes.length === 1 ? !onUpdateZone : !onUpdateZonePositions)) { preview(starts); return; }
    preview(moves);
    setGestureError(null);
    codes.forEach(code => savingRef.current.add(code));
    setPendingWrites(value => value + 1);
    try {
      const positions = codes.map(code => ({ location_code: code, position_x: toMillimetre(moves.get(code)!.x), position_y: toMillimetre(moves.get(code)!.y) }));
      if (positions.length === 1) await onUpdateZone!(codes[0], { position_x: positions[0].position_x, position_y: positions[0].position_y });
      else await onUpdateZonePositions!(positions);
      setLastSaved(new Date());
    } catch (failure) {
      preview(starts);
      setGestureError(geometryErrorMessage(failure));
    } finally {
      setPendingWrites(value => value - 1);
      codes.forEach(code => savingRef.current.delete(code));
    }
  }

  /** Ends a series of arrow keys and saves it once. */
  function flushNudge() {
    const nudge = nudgeRef.current;
    if (!nudge) return;
    window.clearTimeout(nudge.timer);
    nudgeRef.current = null;
    setNudging(false);
    const moves: Moves = new Map([...nudge.starts.keys()].flatMap(code => { const at = localPositionsRef.current[code]; return at ? [[code, at] as const] : []; }));
    // A location that changed elsewhere in the meantime has lost its preview: nothing is saved over it.
    if (moves.size !== nudge.starts.size) { preview(new Map([...moves.keys()].map(code => [code, nudge.starts.get(code)!]))); return; }
    if ([...moves].some(([code, at]) => at.x !== nudge.starts.get(code)!.x || at.y !== nudge.starts.get(code)!.y)) void savePositions(moves, nudge.starts);
  }

  /** P2-2b: what moves when these do. Saving several locations at once needs group editing; without it a location moves alone. */
  const movingWith = (codes: Iterable<string>) => onUpdateZonePositions ? withLinked(codes, positionedZonesRef.current) : [...codes];

  /** S3-5: racks and stations can be grouped; a shelf position moves with its rack. */
  const groupable = selectedZones.filter(zone => {
    const parent = zone.parent_location_code ? locationByCode.get(zone.parent_location_code) : undefined;
    return (zone.type === 'bin' || zone.type === 'shelf') && zone.rack_level == null && parent?.type !== 'bin';
  });
  async function changeGroup(aisle: string) {
    if (!onUpdateLayoutGroup || !canEditSelection()) return;
    const inherited = !!aisle && groupable.every(zone => aisleOf(zone, locationByCode, true) === aisle);
    setPendingWrites(value => value + 1);
    setGestureError(null);
    try {
      await onUpdateLayoutGroup(groupable.map(zone => zone.location_code), !aisle ? 'independent' : inherited ? 'inherited' : 'grouped', aisle && !inherited ? aisle : undefined);
    } catch (error) {
      setGestureError(refusalMessage(error) ?? 'Could not change the group. Please try again.');
    } finally { setPendingWrites(value => value - 1); }
  }
  const aisles = positionedZones.filter(zone => zone.type === 'lane').map(zone => zone.location_code).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const currentGroups = new Set(groupable.map(zone => aisleOf(zone, locationByCode) ?? ''));
  const currentGroup = currentGroups.size === 1 ? [...currentGroups][0] : 'mixed';
  /** Not selected, but part of what is selected: they move too, so the plan marks them. */
  const movesAlong = useMemo(() => onUpdateZonePositions && selected.size > 0 ? withLinked(selected, positionedZones).filter(code => !selected.has(code)) : [], [selected, positionedZones, !!onUpdateZonePositions]); // eslint-disable-line react-hooks/exhaustive-deps
  const groupControl = !onUpdateLayoutGroup ? null
    : selectedZone?.type === 'lane' ? (
      <Typography data-testid="group-size" sx={{ fontSize: 11, lineHeight: 1.4, color: 'var(--ink-3)' }}>
        {movesAlong.length ? `${movesAlong.length} ${movesAlong.length === 1 ? 'location moves' : 'locations move'} with this aisle.` : 'To move racks with this aisle, select them and choose it under “Moves with”.'}
      </Typography>
    ) : groupable.length > 0 && aisles.length > 0 ? (
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, '& select': { minHeight: { xs: 44, sm: 32 }, fontSize: 12 } }}>
        <Typography aria-hidden sx={{ flexShrink: 0, fontSize: 11, color: 'var(--ink-3)' }}>Moves with</Typography>
        <CompactSelect label="Moves with" active={currentGroup} onSelect={aisle => { if (aisle !== 'mixed') void changeGroup(aisle); }}
          options={[...(currentGroup === 'mixed' ? [{ key: 'mixed', label: 'Mixed' }] : []), { key: '', label: 'On its own' }, ...aisles.map(code => ({ key: code, label: code }))]} />
      </Box>
    ) : null;

  /** P2-4: shows the plan for a gap without saving it; always worked out from where the locations stood. */
  function previewGap(axis: 'x' | 'y', gap: number): ArrangePlan {
    if (nudgeRef.current && !nudgeRef.current.gap) flushNudge();
    if (!canEditSelection()) return { reason: 'Wait until the last change is saved.' };
    const before = nudgeRef.current?.starts;
    const base = before ? floorZones.map(zone => { const at = before.get(zone.location_code); return at ? { ...zone, position_x: at.x, position_y: at.y } : zone; }) : floorZones;
    const plan = planGap(base.filter(zone => selected.has(zone.location_code) && isSelectableZone(zone)), base, axis, gap, hasUsableWarehouseBounds(viewportRoot) ? floorBounds : null);
    if ('reason' in plan) { cancelGap(); return plan; }
    nudgeRef.current = { gap: true, starts: before ?? new Map(base.filter(zone => plan.moves.has(zone.location_code)).map(zone => [zone.location_code, { x: Number(zone.position_x), y: Number(zone.position_y) }])) };
    preview(plan.moves);
    setNudging(true);
    setGestureError(null);
    return plan;
  }
  function cancelGap() {
    if (!nudgeRef.current?.gap) return;
    preview(nudgeRef.current.starts);
    nudgeRef.current = null;
    setNudging(false);
  }

  function nudgeSelection(axis: 'x' | 'y', distance: number) {
    const drawn = positionedZonesRef.current.map(zone => {
      const at = localPositionsRef.current[zone.location_code], size = localSizesRef.current[zone.location_code];
      return { ...zone, position_x: at?.x ?? zone.position_x, position_y: at?.y ?? zone.position_y, width: size?.w ?? zone.width, depth: size?.h ?? zone.depth };
    });
    const codes = new Set(movingWith(selected));
    const moving = drawn.filter(zone => codes.has(zone.location_code) && isSelectableZone(zone));
    const step = limitStep(moving, drawn, axis, distance, hasUsableWarehouseBounds(viewportRoot) ? floorBounds : null);
    if (step === 0) return;
    const at = (zone: WarehouseZone) => ({ x: Number(zone.position_x), y: Number(zone.position_y) });
    const starts = nudgeRef.current?.starts ?? new Map(moving.map(zone => [zone.location_code, at(zone)]));
    window.clearTimeout(nudgeRef.current?.timer);
    preview(new Map(moving.map(zone => { const from = at(zone); return [zone.location_code, { ...from, [axis]: toMillimetre(from[axis] + step) }]; })));
    nudgeRef.current = { starts, timer: window.setTimeout(() => flushNudgeRef.current(), NUDGE_PAUSE_MS) };
    setNudging(true);
    setGestureError(null);
  }

  /** 03.4: all or nothing, refused before it is sent when locations would overlap. */
  function arrange(action: ArrangeAction) {
    if (!canEditSelection()) return;
    const plan = planArrange(selectedPlaced(), floorZones, action);
    if ('reason' in plan) { setGestureError(plan.reason); return; }
    const { moves } = plan;
    const starts: Moves = new Map(floorZones.filter(zone => moves.has(zone.location_code)).map(zone => [zone.location_code, { x: Number(zone.position_x), y: Number(zone.position_y) }]));
    setGestureError(null);
    if ([...moves].some(([code, at]) => at.x !== starts.get(code)!.x || at.y !== starts.get(code)!.y)) void savePositions(moves, starts);
  }

  async function rotateSelected() {
    const zone = selectedPlaced()[0];
    if (!zone || !onUpdateZone || !canEditSelection()) return;
    const turned = rotateQuarter(zone);
    if (!turned) return;
    const after = { ...zone, ...turned }, code = zone.location_code;
    const codes = worsenedOverlapCodes(zone, after, floorZones);
    if (codes.length) { setGestureError(`${code} would overlap ${codes.slice(0, 3).join(', ')}${codes.length > 3 ? ` and ${codes.length - 3} more` : ''}. It was not rotated.`); return; }
    if (hasUsableWarehouseBounds(viewportRoot) && zonesOutsideFloor([after], floorBounds).length && !zonesOutsideFloor([zone], floorBounds).length) {
      setGestureError(`${code} would stand outside the floor. It was not rotated.`); return;
    }
    setGestureError(null);
    savingRef.current.add(code);
    try { await onUpdateZone(code, turned); setLastSaved(new Date()); }
    catch (failure) { setGestureError(geometryErrorMessage(failure)); }
    finally { savingRef.current.delete(code); }
  }

  // CA-12, M6, M7: what is inside a location is shown before anything happens to it, and never changes unasked.
  const inactiveZones = useMemo(() => {
    const off = allZones.filter(zone => zone.type !== 'warehouse' && zone.active === false).sort((a, b) => a.location_code.localeCompare(b.location_code));
    const codes = new Set(off.map(zone => zone.location_code));
    const tops = off.filter(zone => !codes.has(zone.parent_location_code ?? ''));
    return withInside(tops.map(zone => zone.location_code), off);
  }, [allZones]);
  const [deactivating, setDeactivating] = useState<{ codes: string[]; inside: string[] } | null>(null);
  const [childChoice, setChildChoice] = useState('');

  async function saveActive(codes: string[], active: boolean) {
    if (draftBlocked || bulkActionPending || pendingWrites > 0) return;
    setBulkActionPending(true);
    setGestureError(null);
    try {
      if (codes.length === 1 && onUpdateZone) await onUpdateZone(codes[0], { active });
      else if (onSetZonesActive) await onSetZonesActive(codes, active);
      setDeactivating(null);
      if (!active) { setSelected(new Set()); focusCanvas(); }
    } catch (failure) {
      setDeactivating(null);
      setGestureError(geometryErrorMessage(failure, `Could not ${active ? 'activate' : 'deactivate'} ${nameSome(codes)}. Nothing was changed.`));
    } finally { setBulkActionPending(false); }
  }
  async function requestDeactivate() {
    if (!canSelect() || selectedZones.length === 0) return;
    const codes = selectedZones.map(zone => zone.location_code);
    const inside = withInside(codes, allZones).filter(zone => zone.active !== false && !selected.has(zone.location_code)).map(zone => zone.location_code);
    if (inside.length > 0) { deleteOpener.current = document.activeElement; setDeactivating({ codes, inside }); return; }
    await saveActive(codes, false);
  }
  const deletingInside = deleteOpen || bulkDeleteOpen
    ? withInside(selectedZones.map(zone => zone.location_code), allZones).map(zone => zone.location_code).filter(code => !selected.has(code)) : [];
  // Where the locations inside may go: a location of the same kind, or the one around the deleted one.
  const childTargets = deletingInside.length === 0 ? [] : allZones.filter(zone => zone.active !== false && !selected.has(zone.location_code) && !deletingInside.includes(zone.location_code)
    && selectedZones.some(from => from.type === zone.type || from.parent_location_code === zone.location_code)).map(zone => zone.location_code);
  const canDeleteInside = deletingInside.length === 0 || (childChoice !== '' && !!onDeleteZones);
  const insideChoice = deletingInside.length > 0 && (
    <Box sx={{ mt: 1.5, display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Typography sx={{ fontSize: 13, color: 'var(--ink-2)', overflowWrap: 'anywhere' }}>
        {deletingInside.length === 1 ? '1 location is' : `${deletingInside.length} locations are`} inside: {nameSome(deletingInside)}.
        {!onDeleteZones && ' Delete those first, one at a time.'}
      </Typography>
      {onDeleteZones && <CompactSelect label="Locations inside" active={childChoice} onSelect={setChildChoice}
        options={[{ key: '', label: 'Choose what happens to them' }, ...childTargets.map(code => ({ key: `move:${code}`, label: `Move them to ${code}` })), { key: 'remove', label: 'Delete them too' }]} />}
    </Box>
  );
  /** The codes to delete and where the rest goes, as chosen in the dialog. */
  const deletion = (): [string[], string | undefined] => {
    const codes = selectedZones.map(zone => zone.location_code);
    return childChoice === 'remove' ? [[...codes, ...deletingInside], undefined] : [codes, childChoice.startsWith('move:') ? childChoice.slice(5) : undefined];
  };

  /** 01.4: opens the confirmation and nothing else. */
  function requestDelete() {
    if (!canSelect() || bulkActionPending || selectedZones.length === 0) return;
    if (selectedZones.length > 1) openBulkDelete();
    else if (onDeleteZone) { deleteOpener.current = document.activeElement; setChildChoice(''); setDeleteOpen(true); }
  }
  /** 01.12: Cancel has focus from the start, so the dialog itself does not know what had it before. */
  function cancelDelete() {
    const opener = deleteOpener.current;
    setDeleteOpen(false);
    setBulkDeleteOpen(false);
    setDeactivating(null);
    window.setTimeout(() => { if (opener instanceof HTMLElement || opener instanceof SVGElement) opener.focus(); }, 0);
  }
  // 01.12: what had focus is gone after a deletion.
  const focusCanvas = () => window.setTimeout(() => svgRef.current?.focus(), 0);

  async function confirmDelete() {
    if (!onDeleteZone || !selectedZone || bulkActionPending || !canDeleteInside) return;
    const [codes, moveTo] = deletion();
    const withOthers = deletingInside.length > 0;
    setDeleteOpen(false);
    setBulkActionPending(true);
    try {
      if (withOthers) await onDeleteZones!(codes, moveTo);
      else await onDeleteZone(selectedZone.location_code);
      setSelected(new Set());
      focusCanvas();
    } catch (failure) {
      setGestureError(geometryErrorMessage(failure, `Could not delete ${selectedZone.location_code}. Nothing was changed.`));
    } finally { setBulkActionPending(false); }
  }

  /** 01.1, 01.13: Escape ends only what is on top. True when there was something to end. */
  function escapeTopLayer(): boolean {
    const drag = dragRef.current, resize = resizeRef.current, area = marqueeRef.current;
    if (drag) {
      dragRef.current = null;
      setAlignGuides({ x: null, y: null });
      setDropBlocked([]);
      if (drag.moved) preview(new Map(drag.groupStartPositions ? Object.entries(drag.groupStartPositions) : [[drag.locationCode, { x: drag.startPosX, y: drag.startPosY }]]));
      return true;
    }
    if (resize) {
      resizeRef.current = null;
      setAlignGuides({ x: null, y: null });
      setLocalSizes(current => ({ ...current, [resize.locationCode]: { w: resize.startW, h: resize.startD } }));
      return true;
    }
    if (area) {
      marqueeRef.current = null;
      setMarquee(null);
      setSelected(selectableCodes(area.baseSelection, positionedZonesRef.current));
      return true;
    }
    if (panRef.current) { panRef.current = null; return true; }
    if (multiplying) {
      if (!multiplySubmitting.current) closeMultiply();
      return true;
    }
    // A save in progress locks the editor; its result must still find the location selected.
    if (selected.size === 0 || draftBlocked || pendingWrites > 0) return false;
    flushNudge();
    setGestureError(null);
    focusZone([...selected][0]);
    setSelected(new Set());
    return true;
  }

  function onShortcut(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || deleteOpen || bulkDeleteOpen || deactivating) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest(OWN_KEYS)) return;
    if (event.key === 'Escape') {
      if ((!target || target === document.body || workspaceRef.current?.contains(target)) && escapeTopLayer()) event.preventDefault();
      return;
    }
    // 01.3: only with focus on the plan, or nowhere.
    if (target && target !== document.body && !svgRef.current?.contains(target)) return;
    if (dragRef.current || resizeRef.current || marqueeRef.current || selected.size === 0) return;
    const command = event.ctrlKey || event.metaKey;
    const arrow = { ArrowLeft: ['x', -1], ArrowRight: ['x', 1], ArrowUp: ['y', -1], ArrowDown: ['y', 1] }[event.key] as ['x' | 'y', number] | undefined;
    if (arrow && !command && !event.altKey) {
      event.preventDefault();
      if (canEditSelection()) nudgeSelection(arrow[0], arrow[1] * (event.shiftKey ? 1 : precision.gridSpacing));
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && !command && !event.altKey) {
      event.preventDefault();
      if (event.repeat) return;
      flushNudge();
      requestDelete();
    } else if (command && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'd') {
      event.preventDefault(); // the browser would add a bookmark
      if (event.repeat || !canEditSelection() || !onDuplicateZones) return;
      flushNudge();
      openMultiply();
    }
  }
  const flushNudgeRef = useRef(flushNudge), onShortcutRef = useRef(onShortcut);
  flushNudgeRef.current = flushNudge;
  onShortcutRef.current = onShortcut;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => onShortcutRef.current(event);
    // Any press ends a series, before what is pressed can read the old position.
    const onPress = () => flushNudgeRef.current();
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onPress, true);
    window.addEventListener('pagehide', onPress);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onPress, true);
      window.removeEventListener('pagehide', onPress);
      flushNudgeRef.current();
    };
  }, []);

  function closeMultiply() {
    setMultiply(null);
    focusZone([...selected][0]);
  }

  /** 01.8: Enter on a selected location goes on to its details. */
  function focusInspector() {
    flushNudge();
    setInspectorCollapsed(false);
    window.setTimeout(() => {
      const region = workspaceRef.current?.querySelector('[role="region"][aria-label="Edit context"]');
      (region?.querySelector<HTMLElement>('input:not(:disabled)') ?? region?.querySelector<HTMLElement>('button:not(:disabled)'))?.focus();
    }, 0);
  }

  function openMultiply() {
    if (!advancedEditing || draftBlocked || pendingWrites > 0 || bulkActionPending || selectedZones.length === 0) return;
    setMultiply({ selection: selectionKey, form: initialMultiplyForm(selectedZones), saveError: null });
    fitCurrentWarehouse(); // copies can land anywhere on the floor, so show all of it
  }

  async function confirmMultiply() {
    if (!onDuplicateZones || !multiplyPlan?.ready || multiplySubmitting.current) return;
    const { copies, offsets, named } = multiplyPlan;
    multiplySubmitting.current = true;
    setBulkActionPending(true);
    try {
      const result = await onDuplicateZones({
        location_codes: multiplySources.map(zone => zone.location_code),
        ...(offsets.length === 1 ? { offset: offsets[0] } : { offsets }),
        ...(named ? { location_code: copies[0].code } : {}),
      });
      // Codes come back in the order of the plan; the server has the last word on them.
      const createdZones = result.created.flatMap(({ location_code }, index): WarehouseZone[] => {
        const copy = copies[index];
        // A rack copied with its aisle belongs to the new aisle of the same copy, as on the server.
        const copyOf = (code: string | null | undefined) => {
          const at = code == null ? -1 : multiplySources.findIndex(zone => zone.location_code === code);
          return at < 0 ? undefined : result.created[index - index % multiplySources.length + at]?.location_code;
        };
        return copy ? [{
          ...copy.source, location_code,
          parent_location_code: copyOf(copy.source.parent_location_code) ?? copy.source.parent_location_code,
          layout_group_code: copyOf(copy.source.layout_group_code) ?? copy.source.layout_group_code,
          barcode: null, children_count: 0, last_printed_at: null,
          position_x: copy.rect.x, position_y: copy.rect.y,
          rack_levels: copy.source.type === 'bin' && RACK_LEVEL_EXCLUDED_ZONE_TYPES.has(copy.source.zone_type ?? '') ? null : copy.source.rack_levels,
        }] : [];
      });
      setOptimisticCreatedZones(current => [...current, ...createdZones]);
      setFloorSettingsOpen(false);
      setMultiply(null);
      if (createdZones.length > 0) setSelected(new Set(createdZones.map(zone => zone.location_code)));
    } catch (failure) {
      // All or nothing: no copy was created. Keep the values so they can be adjusted.
      const saveError = geometryErrorMessage(failure, 'Could not create the locations. Nothing was changed. Try again.');
      setMultiply(current => current && { ...current, saveError });
    } finally {
      multiplySubmitting.current = false;
      setBulkActionPending(false);
    }
  }

  function openBulkDelete() {
    if (!onDeleteZones || selectedZones.length < 2 || bulkActionPending) return;
    deleteOpener.current = document.activeElement;
    setChildChoice('');
    setBulkDeleteOpen(true);
  }

  async function confirmBulkDelete() {
    if (!onDeleteZones || selectedZones.length < 2 || !canDeleteInside) return;

    const [codes, moveTo] = deletion();

    setBulkActionPending(true);

    try {
      await (moveTo ? onDeleteZones(codes, moveTo) : onDeleteZones(codes));
      setSelected(new Set());
      setBulkDeleteOpen(false);
      focusCanvas();
    } catch {
      // Atomic server failure means nothing was deleted.
      // Preserve selection so the merchant can resolve the blocker.
    } finally {
      setBulkActionPending(false);
    }
  }

  /** The edge of the floor stops a move. What already stands outside may stay there or come back. */
  function keepOnFloor(axis: 'x' | 'y', rect: { x: number; y: number; w: number; d: number }, at: number): number {
    const floor = floorBoundsRef.current, size = axis === 'x' ? rect.w : rect.d;
    const from = axis === 'x' ? floor.x : floor.y, to = from + (axis === 'x' ? floor.width : floor.depth) - size;
    const inside = hasUsableWarehouseBounds(viewportRoot) && toMillimetre(rect[axis] - from) >= 0 && toMillimetre(to - rect[axis]) >= 0;
    return toMillimetre(inside ? Math.max(from, Math.min(at, to)) : Math.max(0, at));
  }

  const SNAP_PX = 6;
  /**
   * 03.2c: an edge or centre of another location of the same kind (frames with
   * frames, bins with bins) wins over the grid. Several locations snap as one.
   * freeDelta still decides about overlaps afterwards.
   */
  function snapMove(codes: readonly string[], rect: { x: number; y: number; w: number; d: number }): { x: number; y: number } {
    const settings = precisionRef.current;
    const isFrame = (zone: WarehouseZone) => zone.type === 'warehouse' || zone.type === 'lane' || zone.type === 'shelf';
    const moving = positionedZonesRef.current.filter(zone => codes.includes(zone.location_code));
    const frames = moving.length > 0 && moving.every(isFrame);
    const near = settings.snapToObjects ? snapToObjects(rect, positionedZonesRef.current
      .filter(zone => !codes.includes(zone.location_code) && isFrame(zone) === frames)
      .map(zone => {
        const at = localPositionsRef.current[zone.location_code], size = localSizesRef.current[zone.location_code];
        return { x: at?.x ?? Number(zone.position_x ?? 0), y: at?.y ?? Number(zone.position_y ?? 0), w: size?.w ?? Number(zone.width ?? componentFootprint.width), d: size?.h ?? Number(zone.depth ?? componentFootprint.depth) };
      }), SNAP_PX / (SCALE * zoomRef.current)) : { x: null, y: null };
    setAlignGuides({ x: near.x ? toSvg(near.x.guide) : null, y: near.y ? toSvg(near.y.guide) : null });
    return { x: near.x?.at ?? snapToStep(rect.x, settings), y: near.y?.at ?? snapToStep(rect.y, settings) };
  }

  // FP-12: alignment snap for resizing frame zones — extends FP-11's drag
  // snap to the resize handles. Only the far edge being dragged moves
  // (near edge/position is fixed), so this checks a single edge per axis
  // against sibling frame zones, rather than the multi-candidate set
  // getFrameAlignmentSnap uses for whole-shape dragging.
  function getFrameResizeSnap(
    code: string, curX: number, curY: number, rawW: number, rawH: number, edge: 'se' | 'e' | 's'
  ): { w: number; h: number; guideX: number | null; guideY: number | null } {
    const tol = SNAP_PX / (SCALE * zoomRef.current);
    let snappedW = rawW;
    let snappedH = rawH;
    let guideX: number | null = null;
    let guideY: number | null = null;
    let bestDx = tol;
    let bestDy = tol;

    const checkX = edge === 'e' || edge === 'se';
    const checkY = edge === 's' || edge === 'se';
    if (!checkX && !checkY) return { w: snappedW, h: snappedH, guideX, guideY };

    const farX = curX + rawW;
    const farY = curY + rawH;

    for (const z of positionedZonesRef.current) {
      if (z.location_code === code) continue;
      if (z.type !== 'warehouse' && z.type !== 'lane' && z.type !== 'shelf') continue;
      const zx = localPositionsRef.current[z.location_code]?.x ?? parseFloat(String(z.position_x ?? 0));
      const zy = localPositionsRef.current[z.location_code]?.y ?? parseFloat(String(z.position_y ?? 0));
      const zw = localSizesRef.current[z.location_code]?.w ?? parseFloat(String(z.width ?? componentFootprint.width));
      const zh = localSizesRef.current[z.location_code]?.h ?? parseFloat(String(z.depth ?? componentFootprint.depth));

      if (checkX) {
        // FP-12b: curX + zw is a *dimension* match (same width as this
        // sibling, regardless of its position) — distinct from zx/zx+zw
        // which are positional edge matches. Same candidate mechanism,
        // just one more target to check.
        for (const targetEdge of [zx, zx + zw, curX + zw]) {
          const d = Math.abs(farX - targetEdge);
          if (d < bestDx) {
            bestDx = d;
            snappedW = targetEdge - curX;
            guideX = toSvg(targetEdge);
          }
        }
      }
      if (checkY) {
        // FP-12b: curY + zh is a depth-match candidate (same depth as
        // this sibling lane), independent of that sibling's own position.
        for (const targetEdge of [zy, zy + zh, curY + zh]) {
          const d = Math.abs(farY - targetEdge);
          if (d < bestDy) {
            bestDy = d;
            snappedH = targetEdge - curY;
            guideY = toSvg(targetEdge);
          }
        }
      }
    }

    return { w: Math.max(0.5, snappedW), h: Math.max(0.5, snappedH), guideX, guideY };
  }

  // ── Drag handlers ──────────────────────────────────────────────────────────
  function onRackMouseDown(e: React.MouseEvent, zone: WarehouseZone) {
    if (draftBlocked || pendingWrites > 0 || (multiplying && mode !== 'pan')) { e.stopPropagation(); return; }
    if (!isSelectableZone(zone) || mode === 'pan') return;
    e.stopPropagation();
    if (mode === 'marquee') return;
    // The press that ends a series of arrow keys selects; dragging starts after the save.
    flushNudge();
    const saving = savingRef.current.size > 0;
    setFloorSettingsOpen(false);
    if (e.shiftKey) {
      setSelected((current) => {
        const next = selectableCodes(current, positionedZonesRef.current);
        if (next.has(zone.location_code)) next.delete(zone.location_code);
        else next.add(zone.location_code);
        return next;
      });
      return;
    }

    const currentSelection = selectableCodes(
      selectedRef.current,
      positionedZonesRef.current,
    );
    const draggingExistingGroupMember =
      currentSelection.size > 1 && currentSelection.has(zone.location_code);

    if (!draggingExistingGroupMember) {
      setSelected(selectableCodes([zone.location_code], positionedZonesRef.current));
    }
    if (saving) return;

    // P2-2b: linked locations move along once, and are not selected by it.
    const movingCodes = movingWith(draggingExistingGroupMember ? currentSelection : [zone.location_code]);
    const groupStartPositions = movingCodes.length > 1
      ? Object.fromEntries(
          movingCodes.map((code) => {
            const selectedZone = positionedZonesRef.current.find(
              (candidate) => candidate.location_code === code,
            );
            const position = localPositionsRef.current[code];
            return [
              code,
              {
                x: position?.x
                  ?? parseFloat(String(selectedZone?.position_x ?? placedCoords[code]?.x ?? 0)),
                y: position?.y
                  ?? parseFloat(String(selectedZone?.position_y ?? placedCoords[code]?.y ?? 0)),
              },
            ];
          }),
        )
      : undefined;

    dragRef.current = {
      locationCode: zone.location_code,
      startMouseX: e.clientX,
      startMouseY: e.clientY,
      startPosX:
        localPositionsRef.current[zone.location_code]?.x
        ?? parseFloat(String(zone.position_x ?? placedCoords[zone.location_code]?.x ?? 0)),
      startPosY:
        localPositionsRef.current[zone.location_code]?.y
        ?? parseFloat(String(zone.position_y ?? placedCoords[zone.location_code]?.y ?? 0)),
      startOffset: offsetRef.current,
      startZoom: zoomRef.current,
      groupStartPositions,
    };
  }

  function onCanvasMouseDown(e: React.MouseEvent) {
    if ((draftBlocked || pendingWrites > 0 || multiplying) && mode !== 'pan') return;
    if (dragRef.current) return;
    flushNudge();
    if (mode !== 'pan') {
      const rect = svgRef.current?.getBoundingClientRect();
      if (!rect) return;
      const next: MarqueeState = {
        startX: e.clientX - rect.left,
        startY: e.clientY - rect.top,
        currentX: e.clientX - rect.left,
        currentY: e.clientY - rect.top,
        shiftKey: e.shiftKey,
        fromPointer: mode === 'pointer',
        baseSelection: selectableCodes(selectedRef.current, positionedZonesRef.current),
      };
      marqueeRef.current = next;
      // 01.5: a click on empty floor clears; a drag from there selects.
      if (mode === 'marquee') setMarquee(next);
      else if (!e.shiftKey) setSelected(new Set());
      return;
    }
    panRef.current = {
      startMouseX:  e.clientX,
      startMouseY:  e.clientY,
      startOffsetX: offset.x,
      startOffsetY: offset.y,
    };
  }

  // FP-05: keeps at least MARGIN px of canvas content visible on every side,
  // regardless of pan direction or zoom level, so the user can never scroll
  // the floor plan fully off-screen and lose track of where it went.
  const PAN_MARGIN = 100;
  function clampOffset(x: number, y: number, currentZoom: number) {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return { x, y };
    // GH-1176: bounds follow the real floor (root origin + size), read through a
    // ref so native listeners never clamp against stale geometry.
    const floor = floorBoundsRef.current;
    return clampViewportOffset({ x, y }, currentZoom,
      { minX: floor.x * SCALE, maxX: (floor.x + floor.width) * SCALE,
        minY: floor.y * SCALE, maxY: (floor.y + floor.depth) * SCALE },
      { w: rect.width, h: rect.height }, PAN_MARGIN);
  }

  useEffect(() => {
    function onMouseMove(e: MouseEvent) {
      // Resize — clamp to nearest blocker edge
      if (resizeRef.current) {
        const r    = resizeRef.current;
        const dxM  = (e.clientX - r.startMouseX) / (SCALE * zoom);
        const dyM  = (e.clientY - r.startMouseY) / (SCALE * zoom);
        const freeW = Math.max(0.5, r.startW + (r.edge !== 's' ? dxM : 0));
        const freeH = Math.max(0.5, r.startD + (r.edge !== 'e' ? dyM : 0));
        // An edge that is not dragged keeps its exact size.
        const rawW = r.edge === 's' ? r.startW : Math.max(0.5, snapToStep(freeW, precisionRef.current));
        const rawH = r.edge === 'e' ? r.startD : Math.max(0.5, snapToStep(freeH, precisionRef.current));
        const zone = positionedZonesRef.current.find(z => z.location_code === r.locationCode);
        const curX = localPositionsRef.current[r.locationCode]?.x ?? parseFloat(String(zone?.position_x ?? 0));
        const curY = localPositionsRef.current[r.locationCode]?.y ?? parseFloat(String(zone?.position_y ?? 0));
        // Frame zones resize freely — no collision clamping.
        // FP-12: alignment snap applied here, mirroring FP-11's drag snap.
        if (zone && (zone.type === 'warehouse' || zone.type === 'lane' || zone.type === 'shelf')) {
          const snap = getFrameResizeSnap(r.locationCode, curX, curY, freeW, freeH, r.edge);
          const byObject = precisionRef.current.snapToObjects;
          const guideX = byObject ? snap.guideX : null, guideY = byObject ? snap.guideY : null;
          setAlignGuides({ x: guideX, y: guideY });
          setLocalSizes(prev => ({ ...prev, [r.locationCode]: { w: guideX != null ? snap.w : rawW, h: guideY != null ? snap.h : rawH } }));
          return;
        }
        let clampedW = rawW;
        let clampedH = rawH;
        for (const z of positionedZonesRef.current) {
          // warehouse/lane/shelf are container frames — bins sit inside them, no collision
          if (z.location_code === r.locationCode || z.type === 'warehouse' || z.type === 'lane' || z.type === 'shelf') continue;
          const zx = localPositionsRef.current[z.location_code]?.x ?? parseFloat(String(z.position_x ?? 0));
          const zy = localPositionsRef.current[z.location_code]?.y ?? parseFloat(String(z.position_y ?? 0));
          const zw = localSizesRef.current[z.location_code]?.w    ?? parseFloat(String(z.width  ?? componentFootprint.width));
          const zh = localSizesRef.current[z.location_code]?.h    ?? parseFloat(String(z.depth  ?? componentFootprint.depth));
          if (zx > curX + 0.05 && curY < zy + zh - 0.05 && curY + clampedH - 0.05 > zy)
            clampedW = Math.min(clampedW, toMillimetre(zx - curX));
          if (zy > curY + 0.05 && curX < zx + zw - 0.05 && curX + rawW - 0.05 > zx)
            clampedH = Math.min(clampedH, toMillimetre(zy - curY));
        }
        setLocalSizes(prev => ({ ...prev, [r.locationCode]: { w: Math.max(0.5, clampedW), h: Math.max(0.5, clampedH) } }));
        return;
      }
      // Drag — clamped to nearest non-overlapping position
      if (dragRef.current) {
        const d    = dragRef.current;
        const world = (client: number, from: number, at: number) => (client - from) / (SCALE * at);
        const dxM  = world(e.clientX, offsetRef.current.x, zoomRef.current) - world(d.startMouseX, d.startOffset.x, d.startZoom);
        const dyM  = world(e.clientY, offsetRef.current.y, zoomRef.current) - world(d.startMouseY, d.startOffset.y, d.startZoom);
        if (!d.moved && Math.hypot(e.clientX - d.startMouseX, e.clientY - d.startMouseY) < DRAG_START_PX) return;
        d.moved = true;

        // One shared move for everything that is held (03.1): rounding each location would change their distances.
        const starts = d.groupStartPositions ?? { [d.locationCode]: { x: d.startPosX, y: d.startPosY } }, codes = Object.keys(starts);
        const sizeOf = (code: string) => {
          const zone = positionedZonesRef.current.find(item => item.location_code === code), size = localSizesRef.current[code];
          return { w: size?.w ?? Number(zone?.width ?? componentFootprint.width), d: size?.h ?? Number(zone?.depth ?? componentFootprint.depth) };
        };
        const bounds = boundsOf(codes.map(code => ({ ...starts[code], ...sizeOf(code) })));
        // 03.2e: the group snaps by its outer edges.
        const snapped = snapMove(codes, { ...bounds, x: bounds.x + dxM, y: bounds.y + dyM });
        const on = (axis: 'x' | 'y', at: number) => toMillimetre(keepOnFloor(axis, bounds, at) - bounds[axis]);
        const target = { dx: on('x', snapped.x), dy: on('y', snapped.y) };
        const drawnAs = (code: string) => {
          const zone = positionedZonesRef.current.find(item => item.location_code === code)!, start = starts[code] ?? localPositionsRef.current[code];
          return { type: zone.type, rect: { x: start?.x ?? Number(zone.position_x), y: start?.y ?? Number(zone.position_y), ...sizeOf(code) } };
        };
        // S2-3: it is never moved further than snapping reaches. Without room it stays under the pointer, marked, and goes back on release.
        const free = freeDelta(codes.map(drawnAs), positionedZonesRef.current.filter(zone => !starts[zone.location_code] && zone.type === 'bin').map(zone => drawnAs(zone.location_code)),
          { dx: on('x', bounds.x + dxM), dy: on('y', bounds.y + dyM) }, target, SNAP_PX / (SCALE * zoomRef.current),
          delta => on('x', bounds.x + delta.dx) === toMillimetre(delta.dx) && on('y', bounds.y + delta.dy) === toMillimetre(delta.dy));
        d.blocked = !free;
        const move = free ?? target;
        setDropBlocked(current => d.blocked ? codes : current.length ? [] : current);
        setLocalPositions(current => ({ ...current,
          ...Object.fromEntries(codes.map(code => [code, { x: toMillimetre(starts[code].x + move.dx), y: toMillimetre(starts[code].y + move.dy) }])) }));
        return;
      }
      if (marqueeRef.current) {
        const rect = svgRef.current?.getBoundingClientRect();
        if (!rect) return;
        const next = {
          ...marqueeRef.current,
          currentX: e.clientX - rect.left,
          currentY: e.clientY - rect.top,
        };
        marqueeRef.current = next;
        if (!next.fromPointer || Math.hypot(next.currentX - next.startX, next.currentY - next.startY) >= DRAG_START_PX) setMarquee(next);
        return;
      }
      // Pan — FP-05: clamped so the floor plan can't be dragged fully off-screen
      if (panRef.current) {
        const p = panRef.current;
        const rawX = p.startOffsetX + (e.clientX - p.startMouseX);
        const rawY = p.startOffsetY + (e.clientY - p.startMouseY);
        if (rawX === offsetRef.current.x && rawY === offsetRef.current.y) return;
        const next = clampOffset(rawX, rawY, zoomRef.current);
        if (next.x !== offsetRef.current.x || next.y !== offsetRef.current.y) {
          automaticViewportRef.current = false;
          offsetRef.current = next;
          setOffset(next);
        }
      }
    }

    async function onMouseUp() {
      if (resizeRef.current) {
        const r     = resizeRef.current;
        const preview = localSizesRef.current[r.locationCode];
        const local = preview ? { w: Number(preview.w.toFixed(3)), h: Number(preview.h.toFixed(3)) } : undefined;
        resizeRef.current = null;
        setAlignGuides({ x: null, y: null });
        setGestureError(null);
        if (local && onUpdateZone && !savingRef.current.has(r.locationCode)) {
          savingRef.current.add(r.locationCode);
          try { await onUpdateZone(r.locationCode, { width: local.w, depth: local.h }); setLastSaved(new Date()); }
          catch (failure) {
            setLocalSizes(current => ({ ...current, [r.locationCode]: { w: r.startW, h: r.startD } }));
            setGestureError(geometryErrorMessage(failure));
          }
          finally { savingRef.current.delete(r.locationCode); }
        }
        resizeRef.current = null;
        // FP-12: clear alignment guides on resize-end — resize returns
        // early above drag's guide-clear, so it needs its own.
        setAlignGuides({ x: null, y: null });
        return;
      }
      if (dragRef.current) {
        const d = dragRef.current;
        dragRef.current = null;
        setAlignGuides({ x: null, y: null });
        setGestureError(null);
        setDropBlocked([]);
        if (!d.moved) return;
        if (d.blocked) {
          const starts = d.groupStartPositions ?? { [d.locationCode]: { x: d.startPosX, y: d.startPosY } }, count = Object.keys(starts).length;
          preview(new Map(Object.entries(starts)));
          setGestureError(count > 1 ? `There is no room there. All ${count} went back.` : `There is no room there. ${d.locationCode} went back.`);
          return;
        }

        // C2b — persist the complete transform through one transactional
        // backend operation. Never degrade to N independent zone PATCHes.
        if (d.groupStartPositions && Object.keys(d.groupStartPositions).length > 1) {
          const starts = d.groupStartPositions;

          const positions = Object.entries(starts).map(([code, start]) => {
            const local = localPositionsRef.current[code] ?? start;

            return {
              location_code: code,
              position_x: local.x,
              position_y: local.y,
            };
          });

          // Clear the gesture before awaiting so a second mouse-up cannot
          // submit the same transform while the network request is pending.
          dragRef.current = null;
          setAlignGuides({ x: null, y: null });

          if (!onUpdateZonePositions) {
            // The module may be embedded without a persistence callback.
            // In that case preserve the previous safe C2a behavior.
            setLocalPositions((current) => {
              const next = { ...current };
              for (const [code, start] of Object.entries(starts)) {
                next[code] = { ...start };
              }
              return next;
            });
            return;
          }

          const codes = Object.keys(starts);
          for (const code of codes) savingRef.current.add(code);

          setPendingWrites(value => value + 1);
          try {
            await onUpdateZonePositions(positions.map(item => ({ ...item, position_x: Number(item.position_x.toFixed(3)), position_y: Number(item.position_y.toFixed(3)) })));
            setLastSaved(new Date());
          } catch (failure) {
            setGestureError(geometryErrorMessage(failure));
            // HTTP/cache rollback happens in the page mutation; Canvas owns
            // its own local drag geometry and must roll that back as well.
            setLocalPositions((current) => {
              const next = { ...current };
              for (const [code, start] of Object.entries(starts)) {
                next[code] = { ...start };
              }
              return next;
            });
          } finally {
            setPendingWrites(value => value - 1);
            for (const code of codes) savingRef.current.delete(code);
          }

          // Selection intentionally stays active after success or failure.
          return;
        }

        const local = localPositionsRef.current[d.locationCode];
        if (local && onUpdateZone && !savingRef.current.has(d.locationCode)) {
          savingRef.current.add(d.locationCode);
          try { await onUpdateZone(d.locationCode, { position_x: Number(local.x.toFixed(3)), position_y: Number(local.y.toFixed(3)) }); setLastSaved(new Date()); }
          catch (failure) {
            setLocalPositions(current => ({ ...current, [d.locationCode]: { x: d.startPosX, y: d.startPosY } }));
            setGestureError(geometryErrorMessage(failure));
          }
          finally { savingRef.current.delete(d.locationCode); }
        }
        dragRef.current = null;
      }
      // FP-11: clear alignment guides on drag-end regardless of which
      // branch fired above — avoids a stale guide line lingering after
      // the drag stops.
      setAlignGuides({ x: null, y: null });
      if (marqueeRef.current) {
        const selectionRect = marqueeRef.current;
        const left = Math.min(selectionRect.startX, selectionRect.currentX);
        const right = Math.max(selectionRect.startX, selectionRect.currentX);
        const top = Math.min(selectionRect.startY, selectionRect.currentY);
        const bottom = Math.max(selectionRect.startY, selectionRect.currentY);
        const hits = positionedZonesRef.current.filter((zone) => {
          if (!isSelectableZone(zone) || zone.position_x == null || zone.position_y == null) return false;
          const localPosition = localPositionsRef.current[zone.location_code];
          const localSize = localSizesRef.current[zone.location_code];
          const zoneLeft = offsetRef.current.x + (localPosition?.x ?? Number(zone.position_x)) * SCALE * zoomRef.current;
          const zoneTop = offsetRef.current.y + (localPosition?.y ?? Number(zone.position_y)) * SCALE * zoomRef.current;
          const zoneRight = zoneLeft + (localSize?.w ?? Number(zone.width ?? componentFootprint.width)) * SCALE * zoomRef.current;
          const zoneBottom = zoneTop + (localSize?.h ?? Number(zone.depth ?? componentFootprint.depth)) * SCALE * zoomRef.current;
          return left <= zoneRight && right >= zoneLeft && top <= zoneBottom && bottom >= zoneTop;
        });
        const next = selectionRect.shiftKey
          ? selectableCodes(selectionRect.baseSelection, positionedZonesRef.current)
          : new Set<string>();
        for (const zone of hits) {
          if (selectionRect.shiftKey && next.has(zone.location_code)) next.delete(zone.location_code);
          else next.add(zone.location_code);
        }
        const caught = selectableCodes(next, positionedZonesRef.current);
        setSelected(caught);
        setCaptured([...caught]);
        marqueeRef.current = null;
        setMarquee(null);

        // Marquee is a transient selection gesture. Once selection finishes,
        // return to Pointer so the user can immediately drag the group.
        setMode('pointer');
      }
      panRef.current = null;
    }
    // Native wheel listener on SVG — { passive: false } required to call preventDefault()
    // React synthetic onWheel cannot reliably prevent page scroll in all browsers
    // FP-05: clamped so wheel-panning can't scroll the floor plan fully off-screen
    function onWheel(e: WheelEvent) {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) { zoomAtPointer(e); return; }
      automaticViewportRef.current = false;
      setOffset(prev => clampOffset(
        prev.x - (e.shiftKey ? e.deltaY : e.deltaX) * 0.8,
        prev.y - (e.shiftKey ? 0 : e.deltaY) * 0.8,
        zoomRef.current
      ));
    }
    const svgEl = svgRef.current;
    if (svgEl) svgEl.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup',   onMouseUp);
    return () => {
      if (svgEl) svgEl.removeEventListener('wheel', onWheel);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup',   onMouseUp);
      };
  }, [zoom, localPositions, localSizes, onUpdateZone, onUpdateZonePositions]);

  // onWheel is registered as a native listener in useEffect (passive: false required)
  const canvasW = toSvg(floorExtentW);
  const canvasH = toSvg(floorExtentH);
  const gridLines = gridLineSteps(precision, toSvg(1));

  // MAP-PERF-03: what depends on the floor alone is worked out when the floor changes, not on every step of a gesture.
  const codedShelves = useMemo(() => rackLevelIndex(allZones), [allZones]);
  const { overlaps, outsideCodes, issueCodes, placedRect } = useMemo(() => {
    const overlaps = overlappingPairs(floorZones);
    const outsideCodes = hasUsableWarehouseBounds(viewportRoot) ? zonesOutsideFloor(floorZones, floorBounds) : [];
    return { overlaps, outsideCodes, issueCodes: new Set([...overlaps.flat(), ...outsideCodes]),
      placedRect: new Map(floorZones.map(zone => [zone.location_code, {
        x: Number(zone.position_x), y: Number(zone.position_y), w: Number(zone.width ?? componentFootprint.width), d: Number(zone.depth ?? componentFootprint.depth) }])) };
  }, [floorZones, viewportRoot, floorBounds]);
  const knownFloor = hasUsableWarehouseBounds(viewportRoot) ? floorBounds : null;
  // P5-13: a rack or an aisle has its own line; access space does not draw a second one there.
  const access = useMemo(() => {
    const lined = floorZones.filter(zone => zone.type !== 'warehouse').flatMap(zone => zoneRect(zone) ?? []);
    return accessRegions(accessAreas(floorZones, knownFloor)).map(region => ({ region, line: openBorders(region.loops, lined) }));
  }, [floorZones, knownFloor]);
  // Listed under "Layout health", which shows while nothing is selected.
  const summaryShown = selected.size === 0;
  const blockedAccess = useMemo(() => summaryShown
    ? floorZones.filter(zone => hasAccessSpace(zone) && accessWarnings(zone, floorZones, knownFloor).length > 0).map(zone => zone.location_code) : [], [summaryShown, floorZones, knownFloor]);
  const onPlan = useCallback((x: number, y: number) => [x * SCALE * zoom, y * SCALE * zoom] as const, [zoom]);
  // Render order: warehouse first (back), then lanes, then bins — SVG painters model
  const paintedZones = useMemo(() => {
    const order = { warehouse: 0, lane: 1, shelf: 2, bin: 3 };
    return [...positionedZones].sort((a, b) => (order[a.type] ?? 3) - (order[b.type] ?? 3));
  }, [positionedZones]);
  // C1: where each name has room, on the positions as drawn, also while something is moved.
  const drawnRect = (zone: WarehouseZone) => {
    const at = localPositions[zone.location_code], size = localSizes[zone.location_code], saved = placedRect.get(zone.location_code)!;
    return { x: toSvg(at?.x ?? saved.x), y: toSvg(at?.y ?? saved.y), w: toSvg(size?.w ?? saved.w), h: toSvg(size?.h ?? saved.d) };
  };
  const tagAbove = (rect: { y: number }) => rect.y + offset.y > 26;
  const planFloor = { x: toSvg(floorBounds.x), y: toSvg(floorBounds.y), w: toSvg(floorBounds.width), h: toSvg(floorBounds.depth) };
  const flowOf = (rect: { x: number; y: number; w: number; h: number }) => nearestSide({ x: rect.x, y: rect.y, w: rect.w, d: rect.h }, { x: planFloor.x, y: planFloor.y, width: planFloor.w, depth: planFloor.h });
  // The camera moves names only by turning the tag of a selected location over, at the top of the view.
  const tagsBelow = floorZones.filter(zone => selected.has(zone.location_code) && zone.type !== 'warehouse' && !tagAbove(drawnRect(zone))).map(zone => zone.location_code).join('\n');
  const multiplyCopies = multiplyPlan?.copies;
  /** P5-3: the copies have the access space of what they are copied from. */
  const ghostAccess = accessRegions(accessAreas((multiplyCopies ?? []).map(({ source, rect }, index) => ({
    ...source, location_code: `copy-${index}`, position_x: rect.x, position_y: rect.y })), knownFloor));
  const copiesKey = multiplyCopies ? JSON.stringify(multiplyCopies.map(({ rect }) => [rect.x, rect.y, rect.w, rect.d])) : '';
  const names = useMemo(() => planNames({
    items: floorZones.filter(zone => zone.type !== 'warehouse').map(zone => { const rect = drawnRect(zone); return { zone: drawnZone(zone, codedShelves.has(zone.location_code)), rect, flow: flowOf(rect) }; }),
    floor: planFloor, metre: toSvg(1), selected, tagAbove,
    blocked: multiplyCopies?.map(({ rect }) => ({ x: toSvg(rect.x), y: toSvg(rect.y), w: toSvg(rect.w), h: toSvg(rect.d) })),
  }),
  // The rest follows from these: placedRect from floorZones, the drawing scale from toSvg, tagAbove from tagsBelow, the copies from copiesKey.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [floorZones, localPositions, localSizes, floorBounds, codedShelves, selected, toSvg, tagsBelow, copiesKey]);
  // The legend names what is on the plan, in the order of the palette.
  const legend = [...new Map(positionedZones.filter(zone => zone.type !== 'warehouse').map(zone => [componentLabel(zone), zone])).entries()]
    .sort(([a], [b]) => { const at = (label: string) => { const index = FLOOR_PLANNING_COMPONENTS.findIndex(item => item.label === label); return index < 0 ? 99 : index; }; return at(a) - at(b); });
  // The selection's place in the warehouse, from the warehouse down; a broken or circular chain ends where it breaks.
  const path: WarehouseZone[] = [];
  for (let at: WarehouseZone | undefined = selectedZone ?? undefined; at && !path.includes(at); at = allZones.find(zone => zone.location_code === at!.parent_location_code)) path.unshift(at);
  const canSelect = () => !draftBlocked && pendingWrites === 0 && !multiplying;
  // What a location on the plan does always runs with the values of the last render, also where the location itself was not drawn again.
  locationActions.current = {
    press: onRackMouseDown,
    point: setPointed,
    leave: () => { setPointed(null); flushNudge(); },
    key: (e, zone) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      if (!canSelect()) return;
      if (e.key === 'Enter' && !e.shiftKey && selected.has(zone.location_code)) { if (!e.repeat) focusInspector(); return; }
      flushNudge();
      setFloorSettingsOpen(false);
      const next = e.shiftKey ? selectableCodes(selected, positionedZones) : new Set<string>();
      if (e.shiftKey && next.has(zone.location_code)) next.delete(zone.location_code); else next.add(zone.location_code);
      setSelected(selectableCodes(next, positionedZones));
    },
    resize: (e, zone, edge) => {
      e.stopPropagation();
      if (draftBlocked || pendingWrites > 0) return;
      const size = localSizes[zone.location_code];
      resizeRef.current = { locationCode: zone.location_code, edge, startMouseX: e.clientX, startMouseY: e.clientY,
        startW: size?.w ?? parseFloat(String(zone.width ?? componentFootprint.width)), startD: size?.h ?? parseFloat(String(zone.depth ?? componentFootprint.depth)) };
    },
  };

  const contextOpen = floorSettingsOpen && !!warehouseRoot || selectedZones.length > 0;
  // Floor settings keep their own Close; Multiply is always shown in full.
  // P2-6b: when the panel would cover what is selected and the other side is free, it stands there. The camera never moves,
  // and choosing in the filter never moves the panel. It follows what is drawn, so also a drag and the preview of a gap; it only
  // leaves its side when it is in the way there and the other side is free, so it cannot flicker between the two.
  useLayoutEffect(() => {
    const last = panelSideFor.current, chosen = last.selection !== selectionKey || last.captured !== captured;
    panelSideFor.current = { captured, selection: selectionKey };
    if (chosen && captured && last.captured === captured) return;
    const rects = selectedPlaced().flatMap(zone => zoneRect(zone) ?? []);
    // Measuring makes the browser lay out the whole plan. Neither size changes during a drag.
    if (chosen || !dragRef.current?.moved) {
      const panel = rects.length ? contextRef.current?.getBoundingClientRect() : undefined, view = panel && svgRef.current?.getBoundingClientRect();
      panelSize.current = panel && view ? { panel, view } : null;
    }
    const { panel, view } = panelSize.current ?? {};
    if (!panel || !view) { setPanelSide('right'); setPanelOnTop(false); return; }
    const k = SCALE * zoomRef.current, width = panel.width + PANEL_GAP * 2, height = panel.height + PANEL_GAP * 2;
    const along = new Set(movesAlong), screen = (rect: FloorRect) => ({ left: offsetRef.current.x + rect.x * k, right: offsetRef.current.x + (rect.x + rect.w) * k,
      top: offsetRef.current.y + rect.y * k, bottom: offsetRef.current.y + (rect.y + rect.d) * k });
    const own = rects.map(screen), all = along.size ? [...own, ...floorZones.flatMap(zone => { const rect = along.has(zone.location_code) ? zoneRect(zone) : null; return rect ? [screen(rect)] : []; })] : own;
    type Place = (at: ReturnType<typeof screen>) => boolean;
    /** The present place, unless it covers something and the other covers nothing. What moves along counts when there is room for all of it. */
    const place = (now: Place, other: Place) => {
      for (const drawn of all === own ? [own] : [all, own]) {
        if (!drawn.some(now)) return true;
        if (!drawn.some(other)) return false;
      }
      return true;
    };
    const covers: Record<'left' | 'right' | 'above' | 'below', Place> = {
      left: at => at.left < width && at.top < height, right: at => at.right > view.width - width && at.top < height,
      above: at => at.top < height, below: at => at.bottom > view.height - height,
    };
    const onLeft = !chosen && panelSide === 'left', above = !chosen && panelOnTop;
    const side = place(covers[onLeft ? 'left' : 'right'], covers[onLeft ? 'right' : 'left']) === onLeft ? 'left' : 'right';
    const onTop = place(covers[above ? 'above' : 'below'], covers[above ? 'below' : 'above']) === above;
    // Even an unchanged value can cost one more drawing of the plan.
    if (side !== panelSide) setPanelSide(side);
    if (onTop !== panelOnTop) setPanelOnTop(onTop);
  }, [selectionKey, captured, floorZones, movesAlong, inspectorCollapsed]); // eslint-disable-line react-hooks/exhaustive-deps
  const contextCollapsed = inspectorCollapsed && !floorSettingsOpen && !multiplying;
  const collapseButton = (
    <IconButton size="small" aria-label={contextCollapsed ? 'Expand inspector' : 'Collapse inspector'} title={contextCollapsed ? 'Expand inspector' : 'Collapse inspector'}
      aria-expanded={!contextCollapsed} disabled={pendingWrites > 0} onClick={() => setInspectorCollapsed(value => !value)} sx={{ width: 26, height: 26, color: 'var(--ink-3)' }}>
      {contextCollapsed ? <PanelRightOpen size={13} /> : <PanelRightClose size={13} />}
    </IconButton>
  );

  return (
    // Fills the Edit layout workspace (no document scroll); accent border
    // marks the authoring state. Selected editing context uses natural height.
    <Box ref={workspaceRef} sx={{ position: 'relative', display: 'flex', width: '100%', height: '100%', minHeight: 0, boxSizing: 'border-box', borderTop: '1px solid var(--accent-border)', overflow: 'hidden', bgcolor: 'var(--bg)' }}>

      {/* LEFT — palette */}
      <ComponentPalette
        stockSpotlightOpen={stockSpotlightOpen}
        codeSourceZones={[...allZones, ...optimisticCreatedZones]}
        unpositionedZones={zones.filter(z => z.type !== 'warehouse' && z.position_x == null)}
        inactiveZones={inactiveZones}
        onActivate={onUpdateZone ? code => void saveActive([code], true) : undefined}
        onActivateAll={onSetZonesActive ? () => void saveActive(inactiveZones.map(zone => zone.location_code), true) : undefined}
        activating={bulkActionPending || pendingWrites > 0}
        onPlace={(zone) => void placeZone(zone)}
        onCreateComponent={createPaletteComponent}
        openItemRequest={null}
        onStockLocationAnchor={setStockLocationAnchorEl}
        onCreateOpenChange={setPaletteCreateOpen}
        workspaceRef={workspaceRef}
      />

      {/* CENTER — canvas */}
      <Box sx={{ flex: 1, minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', bgcolor: 'var(--bg-2)' }}>

        {/* Toolbar */}
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, px: 1.5, py: 0.5, borderBottom: '1px solid var(--rule)', bgcolor: 'var(--bg)', flexShrink: 0 }}>
          <Typography sx={{ display: { xs: 'none', xl: 'block' }, whiteSpace: 'nowrap', flexShrink: 0, fontSize: 11, fontWeight: 500, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--ink-4)' }}>
            Floor 1 · {floorArea}m² · Top-down
          </Typography>
          <Typography sx={{ display: { xs: 'none', xl: 'block' }, fontSize: 11, color: 'var(--ink-4)' }}>·</Typography>
          {lastSaved && (
            <Typography sx={{ display: { xs: 'none', xl: 'block' }, whiteSpace: 'nowrap', fontSize: 11, color: 'var(--ink-4)', fontStyle: 'italic' }}>
              Saved {Math.floor((Date.now() - lastSaved.getTime()) / 60000) < 1 ? 'just now' : `${Math.floor((Date.now() - lastSaved.getTime()) / 60000)}m ago`}
            </Typography>
          )}
          <Typography sx={{ display: { xs: 'none', xl: 'block' }, whiteSpace: 'nowrap', fontSize: 11, color: 'var(--ink-3)' }}>
            {positionedZones.length} components
            {unpositionedCount > 0 && <span style={{ color: 'var(--ink-4)' }}> · {unpositionedCount} unpositioned</span>}
          </Typography>
          {/* FP-04: View in 3D — links out to Map instead of re-rendering
              a props-stripped IsometricCanvas inline. Only shown when the
              parent wires a handler; degrades gracefully if not. */}
          {onViewIn3D && (
            <Box component="button" type="button" onClick={onViewIn3D} title="View this layout in 3D on the Map tab"
              sx={{ ...TOOL_BUTTON_SX, whiteSpace: 'nowrap', flexShrink: 0, px: 1.25, mr: 1, borderRadius: 1.5, fontSize: 11, fontWeight: 600, letterSpacing: '0.04em' }}>
              View in 3D
            </Box>
          )}
          <Box sx={{ ml: 'auto', minWidth: 0, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.5, '& > *': { flexShrink: 0, whiteSpace: 'nowrap' } }}>
            <ToggleButtonGroup
              exclusive
              size="small"
              value={mode}
              aria-label="Canvas interaction mode"
              onChange={(_, nextMode: CanvasMode | null) => {
                if (!nextMode) return;
                dragRef.current = null;
                panRef.current = null;
                resizeRef.current = null;
                marqueeRef.current = null;
                setMarquee(null);
                setAlignGuides({ x: null, y: null });
                setMode(nextMode);
              }}
              sx={{ height: 26, mr: 0.5, flexShrink: 0, '& .MuiToggleButton-root': { flexShrink: 0, whiteSpace: 'nowrap', px: 0.75, py: 0, gap: 0.4, fontSize: 11, lineHeight: 1, textTransform: 'none' } }}
            >
              <ToggleButton value="pointer" aria-label="Pointer mode" title="Pointer mode"><MousePointer2 size={11} /><Box component="span" sx={{ display: { xs: 'none', md: 'inline' } }}>Pointer</Box></ToggleButton>
              {advancedEditing && <ToggleButton value="marquee" aria-label="Marquee mode" title="Marquee mode"><BoxSelect size={11} /><Box component="span" sx={{ display: { xs: 'none', md: 'inline' } }}>Marquee</Box></ToggleButton>}
              <ToggleButton value="pan" aria-label="Pan mode" title="Pan mode"><Hand size={11} /><Box component="span" sx={{ display: { xs: 'none', md: 'inline' } }}>Pan</Box></ToggleButton>
            </ToggleButtonGroup>
            <Box sx={{ position: 'relative', display: 'inline-flex' }}>
              <Button
                ref={setFloorSettingsAnchorEl}
                aria-label="Floor settings"
                title="Floor settings"
                size="small"
                variant={floorSettingsOpen ? 'contained' : 'outlined'}
                disabled={!warehouseRoot}
                onClick={openFloorSettings}
                sx={{ height: 26, minWidth: 26, flexShrink: 0, whiteSpace: 'nowrap', gap: 0.5, px: 0.75, fontSize: 11, textTransform: 'none' }}
              >
                <Settings2 size={12} />
                <Box component="span" sx={{ display: { xs: 'none', lg: 'inline' } }}>Floor settings</Box>
              </Button>
              <Popper
                open={guidancePhase != null && guidanceAnchorEl != null}
                anchorEl={guidanceAnchorEl}
                placement={guidancePhase === 'stock' ? 'right-start' : 'bottom'}
                modifiers={[
                  { name: 'offset', options: { offset: [0, 10] } },
                  { name: 'preventOverflow', options: { padding: 8 } },
                ]}
                sx={{ zIndex: 1300 }}
              >
                <Box
                  data-testid={
                    guidancePhase === 'stock'
                      ? 'floor-stock-guidance'
                      : 'floor-boundary-guidance'
                  }
                  sx={stockSpotlightOpen ? {
                    ...COACH_CARD_SX, width: 320, boxSizing: 'border-box',
                    // The card starts level with its row, so the arrow belongs at the row and not halfway down.
                    '& > div:first-of-type > div:first-of-type': { top: 20 },
                  } : { width: 320 }}
                >
                  <SpotlightCoachMark
                    title={
                      guidancePhase === 'boundary'
                        ? 'Set your warehouse size'
                        : 'Where do you keep your products?'
                    }
                    body={
                      guidancePhase === 'boundary'
                        ? 'Enter the width and depth of your warehouse.'
                        : 'Add a stock location. You can add aisles and other work areas later.'
                    }
                    isDismissed={
                      guidancePhase == null ||
                      dismissedGuidancePhase === guidancePhase
                    }
                    onDismiss={() => {
                      if (guidancePhase) setDismissedGuidancePhase(guidancePhase);
                    }}
                    direction={
                      guidancePhase === 'boundary'
                        ? 'up'
                        : guidancePhase === 'stock'
                          ? 'left'
                          : undefined
                    }
                    floating
                  />
                  {stockSpotlightOpen && <GuidanceFooter {...COMPONENT_GUIDANCE.pick} label="Stock location" />}
                </Box>
              </Popper>
            </Box>
            <PrecisionMenu settings={precision} onChange={change => setPrecision(current => ({ ...current, ...change }))} />
            {[{ label: '−', name: 'Zoom out', delta: -0.15 }, { label: '+', name: 'Zoom in', delta: 0.15 }].map(({ label, name, delta }) => (
              <Box component="button" type="button" aria-label={name} title={name} key={label} onClick={() => zoomFromCenter(delta)}
                sx={{ ...TOOL_BUTTON_SX, width: 26, fontSize: 13 }}>
                {label}
              </Box>
            ))}
            <Box sx={{ px: 1, height: 26, display: 'flex', alignItems: 'center', border: '1px solid var(--rule)', borderRadius: 1, fontSize: 11, color: 'var(--ink-3)', bgcolor: 'var(--bg)', fontFamily: 'monospace', minWidth: 40, justifyContent: 'center' }}>
              {Math.round(zoom * 100)}%
            </Box>
            <Box component="button" type="button" aria-label="Reset view" title="Show the whole floor" onClick={fitCurrentWarehouse}
              sx={{ ...TOOL_BUTTON_SX, px: 1, fontSize: 11 }}>
              Reset
            </Box>
          </Box>
        </Box>

        <Box sx={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <Box sx={{ display: 'flex', flexShrink: 0 }}>
            <Box sx={{ width: RULER_SIZE, height: RULER_SIZE, bgcolor: 'var(--bg-2)', borderRight: '1px solid var(--rule)', borderBottom: '1px solid var(--rule)', flexShrink: 0 }} />
            <Box sx={{ flex: 1, overflow: 'hidden' }}>
              <Ruler length={floorExtentW} horizontal={true} scale={SCALE} offset={offset.x} zoom={zoom} />
            </Box>
          </Box>
          <Box sx={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden', position: 'relative' }}>
            <Box sx={{ width: RULER_SIZE, flexShrink: 0, overflow: 'hidden' }}>
              <Ruler length={floorExtentH} horizontal={false} scale={SCALE} offset={offset.y} zoom={zoom} />
            </Box>
            <Box sx={{ flex: 1, overflow: 'hidden', position: 'relative' }}>
              <svg ref={svgRef} width="100%" height="100%"
                data-testid="floor-planning-canvas" tabIndex={-1} aria-label="Floor plan" className="floor-plan-canvas"
                style={{ outline: 'none', cursor: mode === 'pan' ? 'grab' : mode === 'marquee' ? 'crosshair' : 'default', userSelect: 'none', display: 'block' }}
                onMouseDown={onCanvasMouseDown}>
                <g data-testid="floor-plan-viewport" transform={`translate(${offset.x},${offset.y})`}>
                  {/* 03.3: a line per metre, and finer ones once the chosen spacing leaves at least 8 px between them. */}
                  <defs>
                    {gridLines && ([['plan-grid-fine', gridLines.fine, 0.5], ['plan-grid', gridLines.strong, 1]] as const).map(([id, step, weight]) => step && (
                      <pattern key={id} id={id} data-plan-grid="" x="0" y="0" width={toSvg(step)} height={toSvg(step)} patternUnits="userSpaceOnUse">
                        <path d={`M${toSvg(step)} 0H0V${toSvg(step)}`} fill="none" stroke="var(--plan-grid)" strokeWidth={weight} opacity={weight < 1 ? 0.7 : undefined} />
                      </pattern>
                    ))}
                  </defs>
                  <style>{'.floor-plan-canvas [data-focus-ring]{visibility:hidden}.floor-plan-canvas [data-zone-code]:focus-visible>[data-focus-ring]{visibility:visible}'}</style>
                  <g transform={`translate(${toSvg(floorBounds.x)},${toSvg(floorBounds.y)})`}>
                    <rect x="0" y="0" width={toSvg(floorBounds.width)} height={toSvg(floorBounds.depth)} fill="var(--map-floor)" />
                  </g>
                  {gridLines?.fine && <rect x="0" y="0" width={canvasW} height={canvasH} fill="url(#plan-grid-fine)" style={{ pointerEvents: 'none' }} />}
                  {gridLines && <rect x="0" y="0" width={canvasW} height={canvasH} fill="url(#plan-grid)" />}

                  {/* P5-4: access space lies under everything that stands on the plan. */}
                  {access.map(({ region, line }) => <AccessRegionShape key={region.codes[0]} region={region} line={line} project={onPlan} />)}
                  {ghostAccess.length > 0 && <g data-multiply-access="" opacity={0.7}>{ghostAccess.map(region => <AccessRegionShape key={region.codes[0]} region={region} project={onPlan} />)}</g>}

                  {paintedZones.map((zone) => {
                    const lp  = localPositions[zone.location_code];
                    const ls  = localSizes[zone.location_code];
                    const px  = toSvg(lp?.x ?? parseFloat(String(zone.position_x!)));
                    const py  = toSvg(lp?.y ?? parseFloat(String(zone.position_y!)));
                    const pw  = toSvg(ls?.w ?? parseFloat(String(zone.width  ?? componentFootprint.width)));
                    const ph  = toSvg(ls?.h ?? parseFloat(String(zone.depth  ?? componentFootprint.depth)));
                    const isSelected = selected.has(zone.location_code);
                    return (
                      <PlanLocation key={zone.location_code} zone={zone} px={px} py={py} pw={pw} ph={ph}
                        flow={flowOf({ x: px, y: py, w: pw, h: ph })} place={names.get(zone.location_code)}
                        coded={codedShelves.has(zone.location_code)} issue={issueCodes.has(zone.location_code)} saving={savingRef.current.has(zone.location_code)}
                        isSelected={isSelected} resizable={isSelected && selected.size === 1 && !multiplying}
                        isDragging={dragRef.current?.locationCode === zone.location_code} mode={mode} actions={locationActions} />
                    );
                  })}
                  {/* P4: what "Layout health" lists, on the plan: a square outline, and stripes where two locations share floor.
                      Work alerts are filled diamonds on the maps; nothing here uses them. */}
                  {issueCodes.size > 0 && (
                    <g style={{ pointerEvents: 'none' }}>
                      <defs>
                        <pattern id="layout-overlap" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                          <path d="M0 0V6" stroke="var(--warning-text)" strokeWidth="2" />
                        </pattern>
                      </defs>
                      {overlaps.map(([first, second]) => {
                        const a = placedRect.get(first), b = placedRect.get(second);
                        if (!a || !b) return null;
                        const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
                        return <rect key={`${first}|${second}`} data-layout-overlap="" x={toSvg(x)} y={toSvg(y)} width={toSvg(Math.min(a.x + a.w, b.x + b.w) - x)} height={toSvg(Math.min(a.y + a.d, b.y + b.d) - y)} fill="url(#layout-overlap)" opacity="0.75" />;
                      })}
                      {[...issueCodes].map(code => {
                        const at = placedRect.get(code);
                        return at && <rect key={code} data-layout-issue={code} x={toSvg(at.x) - 1} y={toSvg(at.y) - 1} width={toSvg(at.w) + 2} height={toSvg(at.d) + 2} fill="none" stroke="var(--warning-text)" strokeWidth="2" />;
                      })}
                    </g>
                  )}
                  {/* Names that have no room, for the location that is pointed at, focused or selected. Above everything, and over nothing that answers the pointer. */}
                  {floorZones.filter(zone => zone.type !== 'warehouse' && (zone.location_code === pointed || selected.has(zone.location_code))).map(zone => {
                    const rect = drawnRect(zone), { x, y, w: pw, h: ph } = rect, size = planNameSizes(zone)[0], width = planNameWidth(zone.location_code, size) + 12;
                    const fits = names.has(zone.location_code), above = tagAbove(rect);
                    return (
                      <g key={zone.location_code} transform={`translate(${x},${y})`} style={{ pointerEvents: 'none' }}>
                        {!selected.has(zone.location_code) && <rect x="-2" y="-2" width={pw + 4} height={ph + 4} rx="2" fill="none" stroke="var(--ink-3)" strokeWidth="2" />}
                        {!fits && (
                          <g transform={`translate(${pw / 2},${above ? -16 : ph + 18})`}>
                            <rect x={-width / 2} y="-10" width={width} height="20" rx="4" fill="var(--surface)" stroke="var(--plan-line)" />
                            <text textAnchor="middle" x="0" y="0" dominantBaseline="central" fontSize={size} fontFamily="monospace" fontWeight={600} fill="var(--ink)" style={{ userSelect: 'none' }}>{zone.location_code}</text>
                          </g>
                        )}
                      </g>
                    );
                  })}
                  {movesAlong.map(code => {
                    const at = placedRect.get(code);
                    return at && <rect key={code} data-moves-along={code} x={toSvg(at.x) - 2} y={toSvg(at.y) - 2} width={toSvg(at.w) + 4} height={toSvg(at.d) + 4} rx="3"
                      fill="none" stroke="var(--accent)" strokeWidth="1.5" strokeDasharray="4 3" style={{ pointerEvents: 'none' }} />;
                  })}
                  {dropBlocked.map(code => {
                    const at = placedRect.get(code), [w, h] = at ? [toSvg(at.w), toSvg(at.d)] : [0, 0];
                    return at && (
                      <g key={code} data-drop-blocked={code} transform={`translate(${toSvg(at.x)},${toSvg(at.y)})`} style={{ pointerEvents: 'none' }}>
                        <rect x="-1" y="-1" width={w + 2} height={h + 2} rx="3" fill="var(--critical-text)" fillOpacity="0.16" stroke="var(--critical-text)" strokeWidth="2" />
                        <path d={`M0 0L${w} ${h}M${w} 0L0 ${h}`} stroke="var(--critical-text)" strokeWidth="1" />
                      </g>
                    );
                  })}
                  {multiplyPlan?.copies.map(({ code, rect, conflict }, index) => {
                    const [pw, ph] = [toSvg(rect.w), toSvg(rect.d)];
                    const color = conflict ? 'rgba(239,68,68,0.9)' : 'var(--accent)';
                    return (
                      <g key={index} data-multiply-ghost={code} data-conflict={conflict} transform={`translate(${toSvg(rect.x)},${toSvg(rect.y)})`}
                        style={{ pointerEvents: 'none' }}>
                        <rect x="0" y="0" width={pw} height={ph} rx="3" fill={conflict ? 'rgba(239,68,68,0.12)' : 'var(--accent-ghost)'}
                          stroke={color} strokeWidth="1.5" strokeDasharray="4 2" />
                        {conflict && <path d={`M0 0L${pw} ${ph}M${pw} 0L0 ${ph}`} stroke={color} strokeWidth="1" />}
                        {planNameWidth(code) <= pw && ph > 12 && (
                          <text x={pw / 2} y={ph / 2} textAnchor="middle" dominantBaseline="middle" fontSize={PLAN_NAME_SIZE}
                            fontFamily="monospace" fill="var(--ink-2)" style={{ userSelect: 'none' }}>{code}</text>
                        )}
                      </g>
                    );
                  })}
                </g>
                {marquee && (
                  <rect
                    data-testid="selection-marquee"
                    x={Math.min(marquee.startX, marquee.currentX)}
                    y={Math.min(marquee.startY, marquee.currentY)}
                    width={Math.abs(marquee.currentX - marquee.startX)}
                    height={Math.abs(marquee.currentY - marquee.startY)}
                    fill="var(--accent-ghost)"
                    stroke="var(--accent)"
                    strokeWidth="1.5"
                    strokeDasharray="5 3"
                    style={{ pointerEvents: 'none' }}
                  />
                )}
              {/* FP-11: alignment guide lines render outside the transformed
                  group, so offset must be added to their local coordinates. */}
                {alignGuides.x !== null && (
                  <line
                    x1={alignGuides.x + offset.x} y1={0}
                    x2={alignGuides.x + offset.x} y2={canvasH + offset.y}
                    stroke="var(--accent)" strokeWidth="1" strokeDasharray="4 3"
                    style={{ pointerEvents: 'none' }}
                  />
                )}
                {alignGuides.y !== null && (
                  <line
                    x1={0} y1={alignGuides.y + offset.y}
                    x2={canvasW + offset.x} y2={alignGuides.y + offset.y}
                    stroke="var(--accent)" strokeWidth="1" strokeDasharray="4 3"
                    style={{ pointerEvents: 'none' }}
                  />
                )}
              </svg>
              {/* Over the plan, so that a message never moves the canvas. */}
              {gestureError && <TransientError message={gestureError.text} id={gestureError.id}
                onDismiss={hadFocus => { setGestureError(null); if (hadFocus) svgRef.current?.focus(); }} />}
            </Box>
            {/* 08.2b: floats over the plan, so opening it never changes the canvas or the camera.
                Only Multiply stands beside the plan from md up: its preview must stay in view. */}
            {contextOpen ? (
              <Box ref={contextRef} role="region" aria-label="Edit context" data-side={panelSide} sx={{
                ...PANEL_SX,
                position: { xs: 'absolute', md: multiplying ? 'static' : 'absolute' },
                // P2-6: beside the selection where there is room for both; on a phone below it, or above it when it stands low.
                top: { xs: multiplying || floorSettingsOpen || panelOnTop ? PANEL_GAP : 'auto', sm: PANEL_GAP }, bottom: { xs: multiplying || floorSettingsOpen || panelOnTop ? 'auto' : PANEL_GAP, sm: 'auto' },
                right: panelSide === 'left' && !multiplying ? 'auto' : PANEL_GAP, left: panelSide === 'left' && !multiplying ? PANEL_GAP : 'auto', zIndex: 10,
                width: contextCollapsed ? 'auto' : { xs: multiplying ? INSPECTOR_WIDTH : `calc(100% - ${PANEL_GAP * 2}px)`, sm: INSPECTOR_WIDTH }, maxWidth: `calc(100% - ${PANEL_GAP * 2}px)`,
                maxHeight: multiplying ? '100%' : { xs: floorSettingsOpen ? `calc(100% - ${PANEL_GAP * 2}px)` : '45%', sm: `calc(100% - ${PANEL_GAP * 2}px)` }, overflowY: 'auto', overscrollBehavior: 'contain',
                boxSizing: 'border-box', minWidth: 0, minHeight: 0, flexShrink: 0, alignSelf: 'flex-start',
              }}>
          {multiplying && multiplyPlan && (
            <MultiplyPanel key={multiplying.selection}
              title={`Multiply ${selectedZone ? selectedZone.location_code : `${selectedZones.length} components`}`}
              form={multiplying.form} plan={multiplyPlan} codedPositions={codedPositions}
              saveError={multiplying.saveError} pending={bulkActionPending} canSave={!!onDuplicateZones}
              onChange={change => setMultiply(current => current && { ...current, form: { ...current.form, ...change }, saveError: null })}
              onConfirm={() => void confirmMultiply()} onCancel={closeMultiply} />
          )}
          {activeFilter && !multiplying && !contextCollapsed && (
            <Box data-testid="selection-filter" sx={{ px: 1.5, pt: 1.25, '& [role="group"]': { flexWrap: 'wrap', gap: 0.5 }, '& button': { px: 1, py: 0.375, fontSize: 11 } }}>
              <FilterChipGroup label="Filter selection" active={activeFilter} onSelect={type => { if (canSelect()) setSelected(new Set(capturedOf(type).map(zone => zone.location_code))); }}
                options={['all', ...capturedTypes].map(type => ({ key: type, label: `${type === 'all' ? 'All' : type} ${capturedOf(type).length}` }))} />
            </Box>
          )}
          {/* Hidden, not removed: an unfinished edit in the inspector survives Cancel. */}
          <Box sx={{ display: multiplying ? 'none' : 'block' }}>
          {contextCollapsed ? (
            <Box sx={{ pl: 1.25, pr: 0.5, height: 36, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
              <Typography sx={{ minWidth: 0, fontSize: 12, fontWeight: 600, color: 'var(--ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {selectedZone ? selectedZone.location_code : `${selectedZones.length} selected`}
              </Typography>
              {collapseButton}
            </Box>
          ) : floorSettingsOpen && warehouseRoot ? (
            <FloorSettingsPanel onDraftBlockedChange={setDraftBlocked} root={warehouseRoot} components={positionedZones} onClose={() => setFloorSettingsOpen(false)} onUpdateZone={onUpdateZone} />
          ) : selectedZones.length > 1 ? (
            <BulkSelectionPanel
              zones={selectedZones}
              onClear={() => setSelected(new Set())}
              onDuplicate={openMultiply}
              onDeactivate={onSetZonesActive ? () => void requestDeactivate() : undefined}
              onDelete={openBulkDelete}
              onArrange={onUpdateZonePositions ? arrange : undefined}
              arrangeReasons={arrangeReasons}
              gaps={gaps}
              onPreviewGap={previewGap}
              onCommitGap={flushNudge}
              onCancelGap={cancelGap}
              showSummary={!activeFilter}
              groupControl={groupControl}
              pending={bulkActionPending || pendingWrites > 0}
              collapseButton={collapseButton}
            />
          ) : selectedZone ? (
            <RackInspector key={selectedZone.location_code} zone={selectedZone} allZones={allZones} floorZones={floorZones} floor={knownFloor} onDuplicate={advancedEditing ? openMultiply : undefined}
              childPositions={allZones.filter(zone => zone.parent_location_code === selectedZone.location_code)}
              allowChildPositionConfiguration={allowChildPositionConfiguration}
              allowRackLevelAssignment={allowRackLevelAssignment}
              onClose={() => setSelected(new Set())}
              onUpdateZone={onUpdateZone}
              onLateFailure={setGestureError}
              onRotate={onUpdateZone ? () => void rotateSelected() : undefined}
              onDeactivate={onUpdateZone ? requestDeactivate : undefined}
              onRequestDelete={requestDelete}
              onPrintBarcode={onPrintBarcode}
              onCreateZone={onCreateZone}
              collapseButton={collapseButton}
              groupControl={groupControl}
              guidance={!stockSpotlightOpen && selectedZone.location_code === firstLocationCode && !firstLocationSeen && !firstLocationGuidance?.dismissed
                ? <FirstLocationSpotlight onDismiss={() => { setFirstLocationSeen(true); firstLocationGuidance?.onDismiss(); }} /> : null} />
          ) : null}
          </Box>
              </Box>
            ) : (
              <FloorSummary
                size={hasUsableWarehouseBounds(viewportRoot) ? `${floorBounds.width} × ${floorBounds.depth} m` : null}
                unplaced={zones.filter(zone => zone.type !== 'warehouse' && zone.position_x == null).length}
                overlaps={overlaps}
                outsideCodes={outsideCodes}
                blockedAccess={blockedAccess}
                onSelectOverlap={(codes) => {
                  if (draftBlocked || pendingWrites > 0) return;
                  setFloorSettingsOpen(false);
                  setSelected(selectableCodes(codes, positionedZones));
                }}
              />
            )}
          </Box>
        </Box>

        {/* P2: one bar of fixed height, so that selecting never resizes the canvas. The legend, or the path of the one selected location. */}
        <Box data-testid="plan-bar" sx={{ display: 'flex', alignItems: 'center', px: 1.75, height: 34, boxSizing: 'border-box', flexShrink: 0, borderTop: '1px solid var(--rule)', bgcolor: 'var(--bg)', overflowX: 'auto', whiteSpace: 'nowrap' }}>
          {selectedZone ? (
            <Box component="nav" aria-label="Location path">
              <Box component="ol" sx={{ display: 'flex', alignItems: 'center', gap: 0.5, m: 0, p: 0, listStyle: 'none', fontSize: 11, fontFamily: 'monospace' }}>
                {path.map((zone, index) => {
                  const last = index === path.length - 1;
                  return (
                    <Box component="li" key={zone.location_code} aria-current={last ? 'location' : undefined} sx={{ display: 'flex', alignItems: 'center', gap: 0.5, color: last ? 'var(--ink)' : 'var(--ink-3)', fontWeight: last ? 700 : 400 }}>
                      {index > 0 && <ChevronRight size={12} aria-hidden />}
                      {last || !isPlacedSelectable(zone, positionedZones) ? zone.location_code : (
                        <Box component="button" type="button" onClick={() => { if (!canSelect()) return; setFloorSettingsOpen(false); setSelected(selectableCodes([zone.location_code], positionedZones)); }}
                          sx={{ font: 'inherit', color: 'inherit', bgcolor: 'transparent', border: 0, borderRadius: '4px', px: 0.5, minHeight: 24, cursor: 'pointer',
                            '&:hover': { color: 'var(--accent-text)', textDecoration: 'underline' }, '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '1px' } }}>
                          {zone.location_code}
                        </Box>
                      )}
                    </Box>
                  );
                })}
              </Box>
            </Box>
          ) : (
            <Box component="ul" aria-label="Plan legend" sx={{ display: 'flex', alignItems: 'center', gap: { xs: 1.25, lg: 2.5 }, m: 0, p: 0, listStyle: 'none' }}>
              {legend.map(([label, zone]) => (
                <Box component="li" key={label} sx={{ display: 'flex', alignItems: 'center', gap: 0.75, fontSize: 11, color: 'var(--ink-2)' }}><ComponentMark zone={zone} />{label}</Box>
              ))}
            </Box>
          )}
        </Box>
      </Box>

      <DecisionConfirmationModal
        open={deleteOpen && !!selectedZone}
        onClose={cancelDelete}
        onConfirm={confirmDelete}
        title={<>Delete <strong>{selectedZone?.location_code}</strong>?</>}
        description="This component will be removed. This action cannot be undone."
        confirmLabel={deletingInside.length > 0 && !onDeleteZones ? undefined : 'Delete'}
        confirmDisabled={!canDeleteInside}
        tone="destructive"
      >{insideChoice}</DecisionConfirmationModal>
      <DecisionConfirmationModal
        open={bulkDeleteOpen}
        onClose={cancelDelete}
        onConfirm={confirmBulkDelete}
        title={`Delete ${selectedZones.length} components?`}
        description="The selected components will be removed. Locations with stock or dependent components outside this selection cannot be deleted."
        confirmLabel="Delete"
        confirmDisabled={!canDeleteInside}
        tone="destructive"
        isPending={bulkActionPending}
      >{insideChoice}</DecisionConfirmationModal>
      <DecisionConfirmationModal
        open={deactivating !== null}
        onClose={cancelDelete}
        onConfirm={() => deactivating ? saveActive([...deactivating.codes, ...deactivating.inside], false) : undefined}
        title={deactivating?.codes.length === 1 ? <>Deactivate <strong>{deactivating.codes[0]}</strong>?</> : `Deactivate ${deactivating?.codes.length ?? 0} locations?`}
        description={deactivating && `${deactivating.inside.length === 1 ? '1 active location is' : `${deactivating.inside.length} active locations are`} inside: ${nameSome(deactivating.inside)}. ${onSetZonesActive
          ? 'They become inactive too. All of them keep their place, stock history and label.' : 'Deactivate those first, one at a time.'}`}
        confirmLabel={onSetZonesActive && deactivating ? `Deactivate all ${deactivating.codes.length + deactivating.inside.length}` : undefined}
        isPending={bulkActionPending}
      />
    </Box>
  );
}
