> **L1 release status — 2026-12-16:** CERT-01 and CERT-02 complete.
> PR #1368 merged and production SHA `112fa890c9c264627d28e9ae706dee8cf003ae2e`
> deployed successfully. Earlier pending-release statements are historical.
> See the authoritative certification record at
> `docs/evidence/launch-readiness/l1/certification.md`.
> Deferred verification obligations remain binding.

# Global Search Playbook

**Status:** IMPLEMENTED / AUTOMATED VERIFIED / LIVE VERIFIED — 2026-09-12
**Amended:** 2026-12-15 — SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 1
(MI-D20 TopNav placement, MI-D21 destinations/ownership, MI-D27 category
pills and Location). Automated verified; owner browser acceptance pending.

## Purpose

Global Search is a read-only discovery layer for merchants who already know
the entity they want to inspect. It lives in the persistent TopNav (MI-D20);
Ops Console no longer hosts a search instance.

It complements the Ops Console attention surface:

```text
Ops Console attention surface = What needs action?
Global Search                 = Take me to this entity.
```

Search is discovery-only. A result may help choose an entity, but it is never
the detail authority.

## Searchable Types

- Order
- Variant/Product
- Active Pick Batch
- Location (MI-D27; permission-aware, see below)

Not searchable:

- PO
- Supplier
- Operator
- Alert
- Inventory movement

## Backend Contract

Endpoint:

```http
GET /api/v1/search?q=&type=order|variant|batch|location
```

`type` is the single category contract (it extended the earlier
`type=variant`). Omitted or unrecognised means All. A category narrows the
backend **source** fan-out, so the six-result cap applies only after the
category is chosen — never to a merged list truncated beforehand.

Permanent contracts:

- authenticated;
- tenant scoped;
- read-only SELECT behavior;
- trimmed query;
- query shorter than two characters produces no remote result;
- max six merged results;
- one backend fan-out; no frontend domain fan-out;
- exact IDs, SKU, and barcode rank above prefix matches, which rank above
  general text;
- external merchant order identity maps to canonical `lasyncro_order_id`;
- active batches only; `pack_complete` and `cancelled` are excluded;
- variant search covers product title, variant title, SKU, `variants.barcode`,
  and `variants.lasyncro_barcode`;
- location search covers existing location identities only —
  `warehouse_locations.location_code` and its `barcode` override, exactly as
  stored (no address parsing or normalisation); warehouse roots are excluded;
  inactive locations are discoverable and labelled `inactive`;
- a location result is **named by its full hierarchical address** (shared
  `formatLocationAddress`, MI-D26) and keeps `id = location_code`; when the
  address is not itself one of the location's identities, `meta` reads
  `SCAN <barcode override or location_code>` (MI-D25) — the address is never
  presented as scannable;
- location discovery uses the same gates as its destination (Floor Planning
  inspection): FT2 lifecycle, `warehouse.floor_planning` capability and
  `floor-planning:read`. Without them All silently omits locations and
  `type=location` returns `403 LOCATION_SEARCH_FORBIDDEN`.

Result shape:

```ts
{
  type: 'order' | 'variant' | 'batch' | 'location';
  id: string;
  label: string;
  secondary: string | null;
  meta: string | null;
  match: 'exact' | 'prefix' | 'text';
}
```

The result payload is discovery metadata only. It must not become canonical
detail truth.

## Frontend Contract

Global Search is one instance in the persistent TopNav (`GlobalSearch`,
rendered by `OpsConsoleButton`, which keeps Cmd/Ctrl+K ownership). Ops Console
renders no search input.

Interaction contract:

- compact category pills — All, Products, Orders, Locations, Batches — shown
  while searching; All is the default; Locations is shown only with Floor
  Planning inspection access (owner/admin + `warehouse.floor_planning`), and
  the backend re-checks;
- the React Query identity is
  `['global-search', shop, user, sessionGeneration, category, query]`, so no
  result is served across a category, tenant or session change;
- Cmd/Ctrl+K focuses TopNav search without opening Ops Console;
- search is suspended (disabled, cleared, no request, Cmd/Ctrl+K ignored)
  while any Free Scan surface or execution owns the scanner, while Warehouse
  execution scanner ownership is active, and Cmd/Ctrl+K is ignored while a
  modal (`aria-modal="true"`) is open;
- 175ms debounce;
- one-character `Keep typing...` state;
- max six rendered results;
- ArrowUp / ArrowDown / Enter / Escape keyboard behavior;
- no autofocus when Ops Console opens;
- idle custom `_` caret only while the input is empty and unfocused;
- focused input uses only the native accent caret;
- Escape clears search; an empty focused Escape leaves search.

## Destinations

Order, Batch and Variant share one inspection grammar, `useEntityInspection`,
which Ops Console HISTORY order actions also use.

### Location

Selecting a location result opens the existing authorized spatial inspection
destination: Floor Planning inspection, `/warehouse/floor-planning?location=<code>`,
which selects that exact location exactly as a canvas click does. The page
consumes and removes the parameter, so each search re-selects. This is the
only result type that changes route.

### Order

Selecting an order result opens the canonical `EntityDetailModal` with
`OrderDetailModalBody` in place.

The current route is preserved.

### Batch

Selecting a batch result opens the canonical `EntityDetailModal` with
`BatchDetailModalBody` in place.

The current route is preserved.

### Variant / Product

Selecting a variant result opens canonical `VariantDetailModalHost` in place.

The current route is preserved.
`VariantDetailModalHost` resolves detail from canonical `useProductsCatalog`
data. Search payload fields such as label, SKU, meta, or status must not become
detail truth.

### Catalog Deep Link

The catalog deep link remains supported:

```text
/inventory/catalog?variant=<id>
```

It opens the same `VariantDetailModalHost`. Closing from Catalog removes only
`variant=` and preserves unrelated query params.

## Test / Verify Contracts

Permanent contract names:

- `TENANT-SEARCH-01`
- `SEARCH-SCOPE-01`
- `SEARCH-LIMIT-01`
- `SEARCH-IDENTITY-01`
- `SEARCH-RANK-01`
- `SEARCH-VARIANT-01`
- `SEARCH-READONLY-01`
- `SEARCH-DESTINATION-01`
- `OPS-CONSOLE-01`
- `SEARCH-KEYBOARD-01`
- `SEARCH-SPATIAL-01`
- `MI-D20` TopNav placement (`ops-console-global-search`, `ops-console-surface`)
- `MI-D21` destinations / scanner ownership (`ops-console-global-search`,
  `ops-console-surface`, `FloorPlanningModuleFT2.search-location-mi-d21`)
- `MI-D27` categories / Location (`global-search-categories-mi-d27`,
  `useGlobalSearch.mi-d27`)

Final automated evidence recorded for this slice:

- test ownership clean;
- ranking unit 3/3;
- API integration 3/3 against real Postgres/RLS;
- Ops Console 100/100;
- Variant + Batch entity surface 16/16;
- commercial map contracts 54/54;
- target TypeScript errors 0;
- diff check clean.

Final live verification recorded for this slice:

- Order result opens in-place canonical Order modal;
- Variant result opens in-place canonical Variant modal;
- Catalog deep link still works;
- single-caret behavior;
- Batch result opens in-place canonical Batch modal;
- Batch to Order transition;
- Batch modal is scroll-free in dark and light themes.

Package 1 automated evidence (2026-12-15, SF-UX-ISOMETRIC-MAP-INTEGRITY-001):

- API integration 8/8 (categories 4 + existing 4) on the disposable
  PostgreSQL/RLS runner, zero orphans;
- targeted UI 199/199; neighbouring shell/Free Scan/Floor Planning suites
  270/270 and 220/220;
- owner browser acceptance pending.

## SF-UX-ISOMETRIC-MAP-INTEGRITY-001 final closure (2026-12-15)

- **No stale results (UX-C01–C02):** while the debounced query differs from the typed text, the hook reports loading and withholds the previous result, so the results never belong to another category or query.
- **Check runtime freshness first:** the shared and floor-planning packages run from `dist`. Rebuild them before treating a browser observation as a source defect.
- **Cmd/Ctrl+K (UX-C03):** the shortcut toggles search. A second press closes it, clears it and gives focus back. Scanner ownership and modal guards are unchanged.

## Shared product inspection — final contract (2026-12-15)

Global Search, Overview and Floor Planning reuse the canonical variant inspection modal.
Placement includes the capability-gated shared isometric map and authoritative location quantities.
Closing inspection preserves the originating search and selection.
Existing permissions, scanner ownership and read-only inspection restrictions remain binding.
