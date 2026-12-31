import type { LocationLabelState } from '../contracts/location-address.js';

// Shared warehouse zone type — used by IsometricCanvas, FloorPlanning, Demand, and future modules.
export type LocationType = 'warehouse' | 'lane' | 'shelf' | 'bin';
export type DockFace = 'north' | 'south' | 'east' | 'west' | 'none';

/**
 * OVERVIEW-LIVE-MAP-01 Slice C — explicit, caller-resolved operational state
 * for a rendered map object. Structurally identical to Overview's own
 * OverviewOperationalState (apps/frontend/src/pages/overview/
 * overviewOperationalState.ts) but defined independently here so the shared
 * renderer layer never imports page-owned business logic. The renderer only
 * paints this value — it never infers it.
 */
export type OperationalMapState =
  | 'neutral'
  | 'active'
  | 'healthy'
  | 'stale'
  | 'warning'
  | 'critical';

/**
 * SF-STOW-UX-REFINEMENT-01 — caller-resolved emphasis for one destination.
 * 'confirmed' paints the whole geometry green with an open-bin top;
 * 'suggested' is a restrained orange tint before the bin is scanned. Rack
 * levels stay visual geometry: the whole rack is lit, never a single level.
 */
/** 'active' (L2.8 UX-04): the location being worked now — pulsing amber, never a completion signal. */
export type DestinationHighlightTone = 'confirmed' | 'suggested' | 'active';

export interface DestinationHighlight {
  locationCode: string;
  tone: DestinationHighlightTone;
}

/**
 * OVERVIEW-LIVE-MAP-01 Slice D — the single merchant-facing badge a rendered
 * map object may show. Primitive only: a pre-worded label and an optional
 * count for sizing/testing. Which fact wins and how it reads is entirely
 * Overview's decision — this type carries no reasoning or domain meaning.
 */
export interface OperationalMapBadge {
  label: string;
  count?: number;
}

/**
 * Slice D — minimal presentation primitive the shared renderer consumes to
 * paint at most one badge per object. `state` mirrors OperationalMapState so
 * the renderer can colour the badge consistently with the Slice C treatment
 * from a single caller-supplied value, with no second state computation in
 * the renderer. Overview is the only writer of this value.
 */
export interface OperationalMapPresentation {
  state: OperationalMapState;
  primaryBadge?: OperationalMapBadge | null;
  /**
   * OVERVIEW-LIVE-MAP-01 Slice D.1 — whether the object's separate identity
   * label (e.g. a synthetic station's name plate) should also render.
   * A pure rendering instruction, carrying no business meaning: Overview
   * decides identity is redundant with `primaryBadge` (e.g. "8 blocked
   * orders" already says everything "Blocked" would) and sets this to
   * false; the renderer never infers that from the station id itself.
   * Undefined preserves the pre-Slice-D.1 default (identity always shown).
   */
  showIdentityLabel?: boolean;
}

export type WarehouseZone = {
  location_code: string;
  type: LocationType;
  parent_location_code: string | null;
  /** What it moves with on the floor plan: null with its operational aisle, an aisle, or its own code for on its own. */
  layout_group_code?: string | null;
  barcode: string | null;
  active: boolean;
  children_count: number;
  position_x: number | null;
  position_y: number | null;
  width: number | null;
  depth: number | null;
  orientation: number;
  rack_levels: number | null;
  /** Package 4: addressable level of the parent rack (0268); null = not a level. */
  rack_level?: number | null;
  zone_type: string | null;
  /** NULL/undefined = Auto; `none` deliberately suppresses the opening. */
  dock_face?: DockFace | null;
  /** Space the merchant wants free in front of and behind a rack, in metres. Null or absent = not set. The front is the side `orientation` names. */
  access_front_m?: number | null;
  access_rear_m?: number | null;
  /** When a label was last generated. Nobody confirms the printing. */
  last_printed_at: string | null;
  /** The address on that label, and whether it still names the location. */
  label_address?: string | null;
  label_state?: LocationLabelState;
  /** Editable warehouse display name — non-null only on type='warehouse' rows (§10.5) */
  warehouse_name: string | null;
};

/**
 * LiveBinActivity — keyed by location_code.
 * OV-132: derived from active pick_batches. Position comes from the last
 * confirmed scan (pickers) or the pack zone (packers); presence does not.
 * See overview-live-map-playbook.md §6.4.
 */
export interface LiveBinActivity {
  operatorCount: number;
  hasActivePick: boolean;
  /**
   * OV-132: operators at this bin whose freshness exceeds the shop's
   * idle_alert_threshold_minutes. Rendered amber rather than hidden — an
   * operator who stopped moving is the case a merchant most needs to see.
   * Optional so older WarehouseGrid callers remain compatible.
   */
  staleCount?: number;
  /**
   * OV-136: preserve phase counts when multiple operators share a bin.
   * A single status cannot represent one picker and one packer together.
   * Optional so older WarehouseGrid callers remain compatible.
   */
  pickingCount?: number;
  packingCount?: number;
  /**
   * Homogeneous phase when every operator at the bin shares one status.
   * Undefined for mixed picking/packing activity.
   */
  status?: 'picking' | 'packing';
  /**
   * OV-HOVER-02: epoch ms of the latest legitimate operator activity at this
   * bin — max(last_scan_at, batch_activity_at). The reducer already computed
   * this for staleness grading and discarded it; Location Pulse needs the same
   * value to answer "is anyone still working here?" without a second fetch.
   * Absent when no operator row produced this bin — never synthesise "never".
   */
  lastActivityAt?: number;
}
/** What is recorded at one exact address. An address that is absent has no record: it is unknown, never empty. */
export type MapStockState = 'stocked' | 'empty' | 'below';
/** What one exact address needs. Independent of its stock. */
export type MapWorkState = 'action' | 'progress' | 'attention';
/** One line of the map legend. */
export type MapLegendItem = {
  mark: MapWorkState | MapStockState | 'unknown'; label: string;
  /** With both, the entry is a control that shows or hides its layer of the map. It is always listed, whatever is on the map. */
  shown?: boolean; onToggle?: () => void;
};

/**
 * SyntheticStation — virtual apron projected in isometric space,
 * not backed by a warehouse_locations row. Used by Overview live map
 * for order pool (inbound) and shipped-today (outbound) aprons.
 * See overview-live-map-playbook.md §5.
 */
export interface SyntheticStation {
  id: string;
  label: string;
  /**
   * Screen rail the apron docks to, resolved in isometric screen space by
   * IsometricCanvas (OV-13): 'inbound' → right of the slab, 'outbound' → left.
   * NOT a world-axis hint — see the stationPlacements comment for why.
   */
  side: 'inbound' | 'outbound';
  /**
   * OV-40: single quantity. Each block represents exactly one pipeline stage,
   * so there is no sub-stack. The dual count/urgentCount contract was removed
   * because it forced two meanings into one volume distinguishable only by
   * colour — and Overview renders with showLegend={false}, so nothing on the
   * surface explained what the colour meant.
   */
  count: number;
  /**
   * OV-40: rail ordering, ascending = nearer the floor slab. Blocked (2) sits
   * outside Order Pool (1) because it is further from being worked. Blocks on
   * the same side must not share a rank or they render on top of each other.
   */
  rank: number;
  /**
   * OV-40: colour is REINFORCEMENT ONLY — never the sole carrier of meaning
   * (WCAG 1.4.1). The label and count must be sufficient on their own for an
   * operator who cannot distinguish these hues.
   */
  tone?: 'accent' | 'critical';
  /**
   * OV-40: footprint in metres. Ive/consortium — form carries state: a settled,
   * inert stage reads lower and wider; an imminent one taller and narrower.
   * Defaults to 1.5 x 0.75 when omitted.
   */
  footprint?: { tw: number; td: number };
  /** 'corner': this work has no place in the warehouse, so it is a notice in the corner of the map and not an object beside the floor. */
  placement?: 'corner';
  /** A stage beside the floor that is also named in that corner, with these words and in the colour of work in progress. For a 'corner' notice: its words, shown even when the count is not known. */
  /** A zero or unknown entry: stated, without the colour of work. */
  quiet?: boolean;
  notice?: string;
  /** Optional route hint retained for legacy callers; Overview keeps routing outside the renderer. */
  deepLink?: string;
}

/**
 * OV-HOVER-02: generic hover plate payload. Deliberately carries NO warehouse
 * vocabulary — the page/domain layer decides which facts are true and how they
 * are worded; IsometricCanvas only anchors, clamps and renders two columns.
 * This keeps WMS semantics out of a renderer shared with floor-planning.
 */
export interface LocationPulse {
  title: string;
  subtitle?: string;
  /** Caller-qualified facts, independent of semantic severity. No renderer inference. */
  qualification?: string;
  /** Bounded hover preview; pinned rows retain the full signed breakdown. */
  preview?: { label: string; value: string; tone?: 'critical' | 'muted' }[];
  previewRemainder?: number;
  /** Optional caller-supplied detail table shown only in pinned inspection. */
  table?: {
    columns: readonly [string, string, string, string];
    rows: readonly {
      label: string;
      values: readonly [number | null, number | null, number | null];
      tone?: 'critical' | 'muted';
      /** What an empty value means here, such as "Not counted". */
      missing?: string;
      /** The totals of the location: shown large above the table, not as a row of it. */
      summary?: boolean;
      /** A location inside the selected one, listed apart from the products. */
      isLocation?: boolean;
      /** The product of this row, so that it can open its own inspection. */
      variantId?: string;
    }[];
  };
  rows: {
    label: string;
    value: string;
    tone?: 'default' | 'muted' | 'warning' | 'critical';
    /** Shown beside a detail table too. */
    besideTable?: boolean;
  }[];
  /**
   * UX-C14 — product search matches recorded at THIS location (local
   * quantities). Rendered once, stacked, on the pinned card only.
   */
  matches?: {
    variantId: string;
    title: string;
    detail: string | null;
    quantity: string;
    critical: boolean;
  }[];
}
