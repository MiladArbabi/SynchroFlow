// modules/floor-planning/src/ui/components/warehouseBoundary.ts
//
// GH-1176 — the warehouse root is the physical floor boundary, not an ordinary
// floor component. Pure geometry shared by the Canvas render projection, the
// first-entry guidance state and Floor settings resize containment.

import { DEFAULT_COMPONENT_FOOTPRINT } from '@lasyncro/shared/ui';
export { DEFAULT_COMPONENT_FOOTPRINT, isImplicitWarehouseRoot, projectWarehouseRoot } from '@lasyncro/shared/ui';

import type { WarehouseZone } from '../pages/FloorPlanningModuleFT2.js';

type BoundaryZone = Pick<WarehouseZone, 'type' | 'position_x' | 'position_y' | 'width' | 'depth'>;

// Floating-point tolerance for edge comparisons (dimensions snap to 0.1 m).
const EDGE_EPSILON = 1e-6;

/** Right (width) or bottom (depth) edge of a positioned component's footprint. */
export function componentFootprintEdge(zone: BoundaryZone, axis: 'width' | 'depth'): number {
  const start = Number(axis === 'width' ? zone.position_x : zone.position_y);
  return start + (finite(zone[axis]) ?? DEFAULT_COMPONENT_FOOTPRINT[axis]);
}

function finite(value: unknown): number | null {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Persisted root origin, or the implicit (0,0) origin of a fresh root. */
export function warehouseRootOrigin(root: BoundaryZone): { x: number; y: number } {
  return { x: finite(root.position_x) ?? 0, y: finite(root.position_y) ?? 0 };
}

/** True once at least one non-root component has a position on the floor. */
export function hasPositionedOperationalZone(zones: readonly BoundaryZone[]): boolean {
  return zones.some(
    (zone) => zone.type !== 'warehouse' && zone.position_x != null && zone.position_y != null
  );
}

/**
 * Positioned non-root components that a resized root boundary would newly
 * exclude or worsen on an edge, including existing legacy violations.
 * Growing a dimension can therefore never be rejected.
 *
 * Child edges: right = x + width, bottom = y + depth, with a null size taken
 * as DEFAULT_COMPONENT_FOOTPRINT.
 */
export function componentsExcludedByResize<T extends BoundaryZone>(
  root: BoundaryZone,
  next: { width?: number; depth?: number },
  zones: readonly T[],
): T[] {
  const origin = warehouseRootOrigin(root);
  const width = next.width ?? finite(root.width);
  const depth = next.depth ?? finite(root.depth);
  if (width == null || depth == null || !Number.isFinite(width) || !Number.isFinite(depth) || width <= 0 || depth <= 0) return [];
  const currentBoundary = (finite(root.width) ?? 0) > 0 && (finite(root.depth) ?? 0) > 0;
  return zones.filter(zone => {
    if (zone.type === 'warehouse' || zone.position_x == null || zone.position_y == null) return false;
    // A first usable boundary establishes near edges as well as far edges.
    if (!currentBoundary && (origin.x - Number(zone.position_x) > EDGE_EPSILON
      || origin.y - Number(zone.position_y) > EDGE_EPSILON)) return true;
    return (['width', 'depth'] as const).some(axis => {
      const start = axis === 'width' ? origin.x : origin.y;
      const edge = componentFootprintEdge(zone, axis);
      const before = currentBoundary ? Math.max(0, edge - start - Number(root[axis])) : 0;
      const after = Math.max(0, edge - start - (axis === 'width' ? width : depth));
      return after > before + EDGE_EPSILON;
    });
  });
}

export type GeometryInputField = 'position_x' | 'position_y' | 'width' | 'depth' | 'rack_levels' | 'access_front_m' | 'access_rear_m';
const SIZE_FIELDS: ReadonlySet<GeometryInputField> = new Set(['width', 'depth', 'access_front_m', 'access_rear_m']);

/** Blank means no edit; null is sent only by an explicit Clear action. */
export function parseGeometryInput(raw: string, field: GeometryInputField): { value?: number; error?: string } {
  const text = raw.trim();
  if (!text) return {};
  const levels = field === 'rack_levels';
  const max = levels ? 20 : SIZE_FIELDS.has(field) ? 999.999 : 99999.999;
  const min = levels ? 1 : SIZE_FIELDS.has(field) ? 0.001 : 0;
  const syntax = levels ? /^\d+$/ : /^(?:\d+(?:\.\d{0,3})?|\.\d{1,3})$/;
  const value = Number(text);
  if (!syntax.test(text) || !Number.isFinite(value) || value < min || value > max) {
    return { error: levels ? 'Enter a whole number from 1 to 20.' : `Enter ${min}–${max} m with at most three decimal places.` };
  }
  return { value };
}

const LOCATION_REFUSALS: Record<string, string> = {
  LOCATION_PARENT_INVALID: 'The parent of this location is inactive or no longer exists. Activate the parent first, then try again.',
  LOCATION_PARENT_IN_USE: 'This location still has active locations inside it. Deactivate or move those first.',
  LOCATION_HAS_CHILDREN: 'This location still has other locations inside it. Move or delete those first.',
  LOCATION_HIERARCHY_CYCLE: 'A location cannot be inside itself. Choose another parent.',
  LOCATION_IDENTITY_COLLISION: 'This name or barcode is already used by another location. Choose a different one.',
  LOCATION_ADDRESS_COLLISION: 'Another location already has this address, name or barcode. Choose a different name or parent.',
  LOCATION_ROOT_REQUIRED: 'This location is not connected to your warehouse floor. Refresh the page and try again.',
  LOCATION_LAYOUT_GROUP_INVALID: 'These locations cannot be grouped with this aisle. Refresh the page and try again.',
  LOCATION_LIFECYCLE_BLOCKED: 'This location, or the one it belongs to, is still in use. Finish the stock or open work there first.',
};
const LIFECYCLE_REFUSALS: Record<string, string> = {
  stow: 'Products are being put away at this location, or at the one it belongs to. Finish that work first, then try again.',
  location_history: 'Work is already recorded under this name, so it cannot be used again or removed. Choose a different name, or deactivate the location instead.',
};

/** The locations a refusal names, as a sentence of its own. */
function affected(data: { location_codes?: unknown } | undefined): string {
  const codes = Array.isArray(data?.location_codes) ? data.location_codes.filter((code): code is string => typeof code === 'string') : [];
  return codes.length ? ` Affected locations: ${codes.join(', ')}.` : '';
}

/** A server refusal (409) in the merchant's words. Null when it is not a refusal we know. */
export function refusalMessage(failure: unknown): string | null {
  const response = (failure as { response?: { status?: number; data?: { error?: unknown; location_codes?: unknown } } })?.response;
  if (response?.status !== 409 || typeof response.data?.error !== 'string') return null;
  const [code, dependency] = response.data.error.split(':').map(part => part.trim());
  const known = (code === 'LOCATION_LIFECYCLE_BLOCKED' && LIFECYCLE_REFUSALS[dependency]) || LOCATION_REFUSALS[code];
  if (known) return known + affected(response.data);
  // Already a sentence, for example "Location already exists"; a bare code is not.
  return /[A-Za-z]_[A-Za-z]/.test(response.data.error) ? null : response.data.error;
}

/** Preserve actionable validation details without exposing arbitrary server failures. */
export function geometryErrorMessage(failure: unknown, fallback = 'Could not save geometry. Please try again.'): string {
  const response = (failure as { response?: { status?: number; data?: { message?: unknown; error?: unknown; location_codes?: unknown } } })?.response;
  if (response?.status !== 400 && response?.status !== 422) return refusalMessage(failure) ?? fallback;
  const data = response.data;
  const message = typeof data?.message === 'string' ? data.message : typeof data?.error === 'string' ? data.error : fallback;
  return message + affected(data);
}
