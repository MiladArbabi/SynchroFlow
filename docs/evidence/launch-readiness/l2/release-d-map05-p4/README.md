# Release D: MAP-05 Package 4, the shared map on every plan

Same-session evidence (`SAME_SESSION_VERIFY`), 2026-12-29, `feat/release-d` on `d01d75493`, uncommitted.
**The owner records independent certification at contract v1.29 (2026-12-29).** Signed-in, commercial and visual acceptance stay open.
Rules: map decision contract v1.29, P4-1 to P4-6. Commercial and visual acceptance stay with the owner in Package 6.

## What each plan has today

Read from the canonical policy (`packages/commercial-policy/src/capabilities.ts`) and the route gates. Package 4 changes only the first row.

| Capability | Basic | Core | Growth | Scale | Enforced by |
|---|---|---|---|---|---|
| Overview: real map, search, inspection, recorded stock | **New** | **New** | Yes | Yes | `warehouse.floor_planning` |
| Create, edit, delete one location; labels; bin stock | Yes | Yes | Yes | Yes | `warehouse.floor_planning` |
| Multiply | No | Yes | Yes | Yes | `warehouse.floor_advanced`, server |
| Selecting several locations (marquee) | No | Yes | Yes | Yes | Interface only; it saves nothing itself |
| Group move, align, distribute, gap | No | Yes | Yes | Yes | `warehouse.floor_advanced`, positions route |
| Group delete | No | Yes | Yes | Yes | `warehouse.floor_advanced`, server |
| Persistent spatial grouping | No | Yes | Yes | Yes | `warehouse.floor_advanced`, server |
| Bin history | No | Yes | Yes | Yes | `warehouse.floor_advanced`, server |
| Warehouse analytics | No | Yes | Yes | Yes | `warehouse.analytics`, server |
| Live activity, stations, work layers | No | No | Yes | Yes | `overview.live_map`, server |
| Bin pick and reorder insight | No | No | Yes | Yes | `warehouse.live_map`, server |

Roles are unchanged. Owner and administrator manage the floor. An operator may read the plain grid, is refused the layout, stock occupancy and editing, and is sent from Overview to Warehouse.

## Pricing, billing and upgrade copy

- **Core warehouse analytics: no contradiction.** Pricing, billing, Help, policy, server and navigation all say Core and above.
- "Live maps" at Growth stays true: the map is shared, live activity is not.
- Help said the Overview map needs Growth. Corrected in two Help articles.
- Not changed, internal only: `features.ts` keeps an unused `wms.analytics: growth` key, and a comment in `warehouseModuleTabs.ts` repeats it.

## Results

| File | What it shows |
|---|---|
| `red-ui.txt`, `red-contract.txt` | Before the change: 11 and 2 failures |
| `red-cached-pool.txt` | Defect found in this run's images: after a trial, Operations kept the order count of the higher plan |
| `green-ui.txt` | Final source: Overview suites and four-plan access, 35 suites, 378 passed |
| `green-contract.txt` | Final source: 3 suites, 70 passed |
| `green-page-users.txt` | Final source: every UI suite that names the Overview page or canvas, 79 suites, 980 passed |
| `green-neighbours.txt` | 129 suites, 2,047 passed; run before the last two small corrections (skeleton colour, cached order count) |
| `integration.txt` | Throwaway database, real API: 10 of 10 passed. One floor through Growth, Basic, Core and Scale; map and stock on every plan, live work refused below Growth; operator refused |
| `tsc-web.txt` | Final source: 19 errors, the recorded baseline; none in the Overview page or canvas |
| `browser.txt`, `*.jpg` | Real Overview page and canvas in a browser with a stand-in API |
| `source-fingerprints.txt` | SHA-256 |

Browser, four plans, desktop 1440 and phone 390, light and dark: same 20 racks everywhere, nothing blurred, no sideways scrolling. Basic and Core
send no live request; Growth and Scale send five. While the plan is unknown there is no map, offer or request. Growth, Basic, Core, Growth keeps the floor.

## Limits

- The browser check uses a stand-in API. **No signed-in check:** the acceptance runtime is stale (`l2ctl.sh verify` BLOCKED) and was not refreshed.
- Operations shows 0 ready, 0 batches and "Clear" below Growth, where the live figures are not read. This was already so; Pulse UX is outside Package 4.
- If the plan check fails, the map place shows a message until it succeeds.
- `LiveMapTeaser.tsx`, the blurred preview, is no longer used by the product. One test still uses it, so it was not deleted.

## Owner acceptance checklist (Package 6)

Use one warehouse with stock and some open work, on desktop and phone, in light and dark.

- [ ] **Basic:** the real map opens. A product search highlights its locations. A location shows recorded stock. One small "Live activity, Growth" line; no work markers or stations.
- [ ] **Basic, Floor Planning:** one location can be edited; no Multiply, group selection or bin history.
- [ ] **Core:** the same Overview map as Basic. Floor Planning adds Multiply, group selection, align, distribute, gap, grouping and bin history. Warehouse Analytics opens.
- [ ] **Growth:** the map adds stations, "Action required" and "In progress". No offer line.
- [ ] **Scale:** as Growth.
- [ ] **Growth trial, then Basic, then Core:** the floor, addresses and groups stay the same. Live work disappears at once and no old count remains. Core editing returns on Core.
- [ ] **Upgrade back to Growth:** live work returns without rebuilding the floor.
- [ ] **Roles:** the owner can open the plans from the offer; an administrator only reads it; an operator lands in Warehouse.
- [ ] **Loading:** a slow connection shows a neutral placeholder, never another plan's page.
- [ ] **Commercial:** the offer's words and place, and "live maps" on the pricing page, are acceptable.
