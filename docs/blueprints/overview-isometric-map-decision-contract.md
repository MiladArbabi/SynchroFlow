> **L1 release status — 2026-12-16:** CERT-01 and CERT-02 complete.
> PR #1368 merged and production SHA `112fa890c9c264627d28e9ae706dee8cf003ae2e`
> deployed successfully. Earlier pending-release statements are historical.
> See the authoritative certification record at
> `docs/evidence/launch-readiness/l1/certification.md`.
> Deferred verification obligations remain binding.

# Overview Isometric Map — Governing Decision Contract

- Initiative: `SF-UX-MAP-CONSOLIDATION-001` (L1.1 — Shopify launch readiness)
- Version: 1.0; product decisions W1–W6 owner-ratified in the launch workshop on 2026-12-14 (64 resolutions).
- Status: ratified product direction; implementation attempt 1 is partial, with regression failures outstanding; certification and release pending. This file is a repository-ready record, not evidence that it has been committed or deployed.
- Audit baseline: `origin/main` at `a727f02d662f4adac5387de0cb51cdf99b8e7295`, read-only audit Attempt 3.
- Governing companions: `docs/agent_directives/engineering_workflow.md`, `docs/agent_directives/agent_operation_guidelines.md`, `docs/agent_directives/product_design_principles.md`.
- Related existing documentation: `docs/playbooks/overview-live-map-playbook.md`, `docs/playbooks/modules-ux-playbook.md`.

## Authority and change control

This contract records the approved product behavior for the consolidated dashboard map. On adoption into the repository, subsequent design, implementation, review and documentation must reference it. Earlier map-specific design decisions are superseded only where they conflict with the ratified resolutions below; independent safety invariants, authoritative data contracts, permissions and unaffected operational map behavior remain binding. The engineering workflow governs execution and release authority.

Existing behavior is not automatically approved. Reconcile each audited behavior (OV-01–04, OR-01–03, IN-01–03 and associated dependencies) against this contract before implementation. Preserve approved value and safety; remove overlapping or unratified Overview-specific presentation behavior. Any material change to an approved resolution requires explicit owner ratification and a recorded amendment to this document. Do not reopen unchanged decisions or recertify unaffected contracts without a material reason. Record non-blocking improvements in GitHub; prioritize Shopify review readiness and safe merchant functionality.

## Product objective and boundaries

LaSyncro is the warehouse operating layer between Shopify-native fulfillment and heavyweight WMS/ERP. It supports gradual adoption by Shopify-first SMB merchants with their own warehouses or stockrooms, without replacing existing shipping providers. Initial focus: approximately $500K–$10M annual revenue, 2–10 regular warehouse operators, 20–200 orders/day and hundreds to several thousand SKUs. The broader target includes merchants with 1–10 operators and $100K–$20M annual revenue.

The map supports the continuous operating loop: Shopify Products → Inventory Truth → Replenishment → Sourcing → Purchase Order → Receive → Stow → Fulfillment → Updated Inventory Truth → Replenishment. Its purpose is to reduce fragmented intelligence and daily firefighting by answering what is happening, where a problem exists, why it matters and how to reach the appropriate resolution workflow. The map is an intelligence and inspection surface, not a second execution module. No new Orders/Inbound tab is in scope. Purchasing owns supplier orders; Operations owns physical receiving and stow.

## W1 — Map ownership and consolidation boundaries

- **W1.1:** Overview owns the sole dashboard-level isometric intelligence map.
- **W1.2:** Orders and Inventory no longer contain dashboard maps.
- **W1.3:** Floor Planning and operational task-specific maps remain unaffected.
- **W1.4:** Overview must not become another operational execution module. It provides intelligence, inspection and contextual access to existing workflows.
- **W1.5:** Every existing map behavior requires an explicit disposition before inclusion in the final product.
- **W1.6:** Remove obsolete page-specific wiring only after resolving functionality and entitlement dependencies.

## W2 — Inventory truth and stock intelligence

- **W2.1:** Use canonical signed inventory truth.
- **W2.2:** Show on-hand, available and reserved quantities for location inspection.
- **W2.3:** Show which products and variants occupy the selected location.
- **W2.4:** Aggregate descendant locations without double-counting.
- **W2.5:** Distinguish verified discrepancies from ordinary stock conditions.
- **W2.6:** Never represent unknown, unavailable or stale quantities as confirmed zero.
- **W2.7:** Distinguish confirmed empty locations from locations lacking inventory evidence.
- **W2.8:** Treat fully reserved stock as a normal operational condition, not automatically a problem.
- **W2.9:** Remove misleading positive-only occupancy presentation from Overview.
- **W2.10:** No speculative utilization percentages or capacity assumptions.
- **W2.11:** Surface existing actionable replenishment intelligence without introducing new forecasting logic or falsely attributing shortages to individual bins.

Stock quantity, stock availability, inventory accuracy and physical capacity are distinct concepts; do not conflate them.

## W3 — Receiving, stow and fulfillment intelligence

- **W3.1:** Show physically received goods at their verified locations.
- **W3.2:** Show pending stow quantities and their recorded locations, distinguishing current custody from intended destinations.
- **W3.3:** Show actionable picking workload and verified operational progress.
- **W3.4:** Remove individual picker-position tracking from Overview. Last confirmed scans do not establish current operator positions.
- **W3.5:** Remove map-specific idle picker highlighting. Retain legitimate existing alerts in their appropriate operational surfaces.
- **W3.6:** Show awaiting-pack workload and packing progress without inventing physical positions.
- **W3.7:** Distinguish packed, awaiting dispatch and shipped orders.
- **W3.8:** Only associate goods and activities with locations when authoritative evidence exists.
- **W3.9:** Explicitly distinguish units, orders, batches and tasks.
- **W3.10:** Provide contextual access to existing workflows without duplicating execution functionality.
- **W3.11:** Reuse existing authoritative services and projections. No speculative tracking or predictive analytics.

Prioritize the flow of goods and operational work rather than the movement of people.

## W4 — Exceptions, bottlenecks and daily firefighting

- **W4.1:** Surface existing, actionable operational problems using authoritative data.
- **W4.2:** Highlight affected warehouse locations only when their association is verified.
- **W4.3:** Direct merchants to Ops Console for non-spatial exceptions rather than inventing physical associations.
- **W4.4:** Distinguish normal pending workload from genuinely blocked or overdue work.
- **W4.5:** Reuse existing severity and urgency contracts. No new scoring algorithms.
- **W4.6:** Explain what is affected and why intervention is necessary, where known.
- **W4.7:** Provide contextual access to the relevant existing resolution workflow.
- **W4.8:** Do not present the same underlying problem as multiple independent exceptions.
- **W4.9:** Remove resolved indicators following authoritative state updates.
- **W4.10:** Do not highlight normal operational conditions as problems.
- **W4.11:** Overview communicates problems; existing operational modules own their resolution.

The map answers where problems occur; Ops Console provides prioritized actionable exceptions, including non-spatial issues. No new exception engine, predictive analytics, automated escalation or forecasting before Shopify submission.

## W5 — Visual storytelling and interactions

- **W5.1:** Reuse canonical `IsometricCanvas`.
- **W5.2:** Provide one map with three layers that are shown or hidden independently: Stock recorded, Action required and In progress (VC20; before: three exclusive perspectives).
- **W5.3:** Show every layer by default (VC20; before: Needs attention).
- **W5.4:** Use consistent semantic colors; never rely on color alone.
- **W5.5:** Keep unaffected locations visually subdued.
- **W5.6:** Hover presents lightweight, contextual information only.
- **W5.7:** Selection provides persistent, detailed inspection relevant to the selected layer.
- **W5.8:** Provide contextual navigation to existing operational workflows.
- **W5.9:** Remove decorative pulses and animations without operational value.
- **W5.10:** Keep layout compact, responsive and scroll-free where practical.
- **W5.11:** Use a contextual legend for the selected layer; no ambiguous indicators.
- **W5.12:** Support keyboard inspection, readable labels and accessible touch interactions.
- **W5.13:** Remove unratified and overlapping Overview-specific presentation behavior while preserving shared component contracts.

Layer semantics (VC20):

| Layer | On the map |
|---|---|
| Stock recorded | Recorded stock, confirmed empty, unconfirmed stock, stock discrepancies |
| Action required | Counts that are due or wait for review, open problems, the notice of blocked orders |
| In progress | Counts under way, received and waiting quantities, Order Pool, Awaiting pickup, Shipped |

One canvas, three layers. The workshop wireframe was conceptual, not authorization for invented facts, arbitrary numeric thresholds, or specific new color tokens. Every indicator must be backed by existing authoritative data. Unsupported intelligence is deferred rather than expanding the backend before launch.

## W6 — Access, onboarding and recovery

- **W6.1:** Consolidate dashboard map access under `overview.live_map`, without unintentionally removing purchased capabilities or bypassing entitlements.
- **W6.2:** Preserve backend permissions, tenant isolation and role-based access independently of frontend visibility.
- **W6.3:** Provide a self-explanatory empty state with contextual setup guidance for first-time merchants.
- **W6.4:** Retain access to non-spatial operational intelligence without a floor plan. Floor planning must not become a mandatory adoption prerequisite.
- **W6.5:** Present configured locations and verified facts for partial warehouse setups without implying complete warehouse coverage.
- **W6.6:** Preserve stable layout and avoid unnecessary flickering during refreshes.
- **W6.7:** Clearly distinguish last-known information from current verified facts.
- **W6.8:** Keep unaffected intelligence available when an individual data source fails.
- **W6.9:** Provide contextual retry or corrective guidance without losing valid user context.
- **W6.10:** Reuse existing polling and invalidation mechanisms. Avoid redundant requests.
- **W6.11:** Make prerequisites, indicators and recovery pathways understandable without founder assistance.
- **W6.12:** Remove obsolete map-specific wiring, requests and presentation logic only after verifying remaining consumers.

## MAP-VISUAL-01 — Premium operational digital twin

Owner-ratified 2026-12-24. Applies to every consumer of the shared map, not only Overview.

| ID | Requirement | Applied as |
|---|---|---|
| V01 | One shared renderer across desktop and smartphone. | `IsometricCanvas`, SVG. No WebGL, Three.js or separate smartphone renderer. |
| V02 | Recognizable structures with restrained realism. | Open shelving, storage bins, packing and returns benches, docks, a quarantine cage and a wheeled problem container. No photorealistic textures. |
| V03 | Never imply unverified stock, occupancy or physical capacity. | Open shelving does not mean zero stock. No decorative stock. |
| V04 | Operational information takes precedence over decoration. | Status, targets and names are drawn above every structure. |
| V05 | Every genuine addressable level remains accessible and identifiable. | The exact level is filled, outlined and named, and answers the pointer, and the keyboard where the map can be inspected. |
| V06 | Contextual zoom and fading preserve spatial orientation. | Only structures that hide the active target fade, and they keep their outline. A smartphone fits the target with its surroundings. |
| V07 | Visual detail adapts to viewport, zoom and warehouse complexity. | Secondary names give way on a crowded floor. An actionable problem never does. |
| V08 | Canonical typography, theme tokens and semantic colours. | Structural shades are derived from tokens ([colour documentation](../color-pallet/index.md#warehouse-map-structures)). |
| V09 | Smooth interaction without material performance regression. | Measured on production builds at 20, 120 and 500 racks. |
| V10 | Visual enhancements never alter inventory truth, location identity or operational authority. | Geometry, footprints and addressable levels are unchanged. Paint order and hit testing agree in the normal and the mirrored view. |

Owner dispositions, 2026-12-24:

- Text on the map is at least 10 px. Only ordinary location names may fall back to 8.5 px on a crowded map; badges and targets may not.
- Order details show one small structure for the order's stage, on purpose. It is not a warehouse map.
- A status badge is tested by behaviour: readable text, text contained in the badge, and visibility. Never by a fixed width.

## MAP-01 hover and selection (ratified 2026-12-25)

- **H01:** By default the map is uncluttered: contextual names and operational signals only.
- **H02:** Hover gives subtle structural emphasis and compact, context-specific information, after an intentional delay, with no layout movement.
- **H03:** Selection persists, adds meaningful information and relevant existing actions, and may gently dim unrelated structures while critical warnings stay.
- **H04:** Empty space, Escape or close dismisses. No unexpected zoom, repositioning or layout shift. On a phone, tap replaces hover.
- **H05:** One shared interaction foundation for every map consumer. Count never shows recorded quantities. Unknown is never shown as zero.

## MAP-01 final refinement (ratified 2026-12-25)

- **Structures.** Packing is an open table with a small screen. Returns is a plain workstation without an arrow. A dock has a port and an arrow, inward for Receive and
  outward for Ship, taken from the recorded opening and, without one, the nearest wall.
- **Names.** Priority: active destination, selected or hovered, search match or warning, the rest. Every location stays reachable when its name gives way.
- **Search matches.** Marked by corner brackets and a wash on the structure itself, never by a floating pin. The exact level is marked where the stock record names one,
  otherwise the whole parent. Selection, warnings and confirmed destinations keep their own marks.
- **Levels.** A rack in focus lists its levels beside it, each with the same target size at every zoom.
- **Card.** It goes where it covers least: first the selected location, then destinations, then warnings.
- **Layout.** Search results and summaries use a strip of fixed height. They never move or resize the map.
- **Open for MAP-02.** The data has one `problem` type. It cannot tell a movable bin from a permanent problem workstation, so both are drawn as the container.

## MAP-01 owner acceptance corrections (ratified 2026-12-25)

These follow the owner's signed-in inspection of Overview and Floor Planning. Where they differ from a section above, they win.

- **C1 Packing.** A station is drawn by its purpose, not by its number of configured levels. Levels that have their own location code stay visible and selectable.
  The configuration is never changed by the drawing.
- **C2 Receive and Ship.** A port is drawn only for a recorded opening or a clearly nearest wall. Otherwise the platform carries an arrow for the direction of goods, inward
  for Receive and outward for Ship, and no port. A dock recorded as having no opening gets neither.
- **C3 Composition.** Unrelated structures are muted but solid. Only a structure that hides a target, or most of a search result, becomes see-through.
- **C4 Names.** Storage names share one size for the whole floor. A name first moves a little to make room, then all storage names become smaller, and only then are some
  left out. Selected, hovered and matching locations are always named.
- **C5 Eligibility.** Every placed location can be inspected in every map mode, aisles included. Unknown stock and absence of work are stated, never hidden and never shown as
  zero. Totals of a whole stage are labelled as the whole warehouse, not as one station. Execution screens and blind Count are unchanged.
- **C6 Cards.** Location and stock state first, then large totals, then locations and products as separate rows. A long list scrolls inside a bounded card. Floor Planning
  uses its side panel and no card.
- **C7 Hover and selection.** Hover is a short preview. Selection adds the full breakdown and existing actions. Blocked orders show the order count only: the value and
  deadline totals come from a different snapshot, so they are not combined.
- **C8 Card position.** The card avoids the selection, destinations, warnings, order blocks and stations. The camera does not move.
- **C9 Levels and search.** Stock recorded on a parent marks the parent; stock recorded on a level marks that level. Clearing the search restores the map.
- **C10 Performance.** Judged by absolute time at 20, 120 and 500 racks.

**Deferred to MAP-02, exploration only, nothing implemented:** several warehouse floors and mezzanines; a layout per floor; several bins per shelf level; search and task
navigation that know the floor; movement between floors; component configuration by context; and the Problem Area, Quarantine and Materials taxonomy.

## MAP-01 final owner refinement (ratified 2026-12-25)

F01 to F06 follow the owner's second signed-in inspection. Where they differ from a section above, they win.

- **F01 Direction.** Receive always carries an inward arrow and Ship an outward one, also when the dock is recorded as having no opening. This replaces the last sentence
  of C2. The arrow says which way goods move. Only a port is a physical opening, and a port still needs a recorded opening or a clearly nearest wall.
- **F02 Inventory states.** A location has at most one mark. When several apply, the first in this order wins:

  | State | Needs this record |
  |---|---|
  | Needs attention | An open problem at the location, or stock below zero |
  | Action required | A count at the location that is due, or that waits for a review |
  | In progress | A count at the location that somebody has started |
  | Recorded | A stock record above zero |
  | Empty | A stock record of exactly zero |

  A location with none of these has no mark: it is unknown, and unknown is never shown as empty. Counts come from the existing recount tasks, their lines, and the opening
  inventory progress. A count that names no location marks no location. Marks lead to the existing count and Problem Center screens and create nothing.
- **F02 Legend.** Overview and Floor Planning share one legend inside the map. It is shown by default, explains only what the current view marks, and can be hidden. The
  choice is remembered in the browser. Showing or hiding it does not move the map. Every state differs in shape as well as colour. Stock colours in Floor Planning are
  relative amounts, not a share of capacity.
- **F03 Stock card.** Every product is listed when the map has room. Otherwise the card ends after a complete row, says how many products there are, and offers **View all
  products**, which opens the location in Floor Planning. The card has no images; search and the product inspection keep theirs. This replaces "a long list scrolls" in C6.
- **F04 Selection.** A selection leads to the work at the location. Without work, it leads to the location in Floor Planning. The Floor Planning panel names the work,
  opens it, and lists the products inside an aisle or a rack with levels. Execution screens show no marks, legend or inspection.
- **F05 Levels.** A matching level gets its own ring and number. A rack that holds the stock itself gets corner brackets. Levels without a location code show neither.
- **F06 Names.** The tag of the selected location stays inside the map and beside its rack. A mark or badge looks for a place that leaves names readable before it covers one.

**Deferred to MAP-02, nothing implemented:** several floors; the hierarchy floor, aisle, rack, level, several bins, and its configuration; the edit-mode inspector; zone
placement, collisions and default sizes; Multiply and other advanced editing; a problem bin as distinct from a permanent problem workstation; and the assessment of
Quarantine, Materials and a possible Stow station. Transferred by the owner on 2026-12-25: a distinct appearance of the Materials station, and parametric mapping.

## MAP-01 visual semantics, VISUAL-SEMANTICS-01 (requirements ratified, design approved and implementation authorized 2026-12-25)

Objective: maximum operational clarity with minimum visual complexity. The owner ratified these requirements, approved the prototype and authorized the implementation. Where
this section differs from a section above, it wins. The functional guarantees of F01 to F06 stay.

- **VS01** Recognizable physical geometry over redundant icons.
- **VS02** One representative parcel per stocked addressable location, never per inventory unit or SKU.
- **VS03** Clearly distinguish confirmed empty from unknown stock.
- **VS04** Reserve semantic colors for genuine operational obligations, active execution and confirmed problems.
- **VS05** Minimal toggleable operational legend, visible by default.
- **VS06** Remove redundant stock-volume shading and floating indicators without losing operational information.
- **VS07** Preserve exact location identity, inventory truth and task authority.
- **VS08** Visual vocabulary must accommodate future floors, mezzanines, racks, levels and multiple placements.
- **VS09** Preserve accessibility, responsive behavior and rendering efficiency.
- **VS10** Layout mode remains purely structural.

**One rule: the picking bin is what is recorded; the colour on the ground, or on the exact level, is what the location needs.** Implementation, `SAME_SESSION_VERIFY`:

| Inside | Meaning |
|---|---|
| One open-front picking bin | Stock is recorded. It never shows how much, how full, or which container is really there |
| No bin | A confirmed zero |
| Hatched shelf | No record, or a record below zero. What is really there is not known |

| Ground around a rack, or shelf of an exact level | Meaning |
|---|---|
| Amber, medium fill | Action required: a count that is due or waits for review |
| Blue, light fill, thin edge | In progress: a count that somebody has started |
| Red, strong fill, thick edge | Needs attention: an open problem, or a stock discrepancy (recorded below zero) |

- **Replaced.** The five marks of F02, the goods-in and goods-out legend lines, the stock colours of Floor Planning with their assumed 10 units per level, the amber wash on search
  results, and the count badges and status rings of locations in Needs attention and Stock. The numbers stay in the card and the side panel. In Operations, received and waiting
  quantities keep their label, because no other part of the map shows them. When several kinds of work apply, the order of F02 decides the colour.
- **Exact address.** A level with its own code is drawn and coloured by its own record only. A level without a code never shows stock of its own; in a rack with coded levels it is hatched
  unless the rack itself is confirmed empty.
- **Stock recorded on a rack and not on a level** stands symbolically in the bottom compartment, or is a sign on the frame when the levels have codes (VC14). This also holds for a rack whose levels have no code. It is
  never placed on a level.
- **Stations.** Stock on a station is one bin on it. An empty and an unknown station look the same; the card and the screen-reader description state the difference.
- **Dense layouts.** Racks have no walls, so work on a rack behind another one shows through. Nothing is drawn above the structure in front.
- **Search and selection.** Results are bracketed or ringed in ink, and work elsewhere steps back without disappearing. A selection is the ink edge of the selected
  shelf, or of the top surface of the whole location, with an ink tag. Execution screens keep their own selection and destination marks.
- **Blocked orders.** No record says where a blocked order is, so it is a notice in the corner of the map, not an object beside the floor. It follows Action required and opens a
  short list (VC20).
- **Unknown locations.** A rack whose levels have codes is only their frame. Without a record of its own it is no longer counted as one more unknown location, in Overview as in Floor Planning.
- **Layout** (Floor Planning only)**.** The building alone: no stock, work, legend or notice. Execution screens and blind counts receive no stock at all.

### Decluttering corrections VC01 to VC06 (owner-ratified 2026-12-25)

The tables and rules above include these corrections. `SAME_SESSION_VERIFY`.

- **VC01** Rack and shelf geometry stays open in every state. No solid panel hides it, and unknown stays distinct from confirmed empty. *A rack is drawn exactly as in Layout; an unconfirmed shelf
  gets a few thin lines.*
- **VC02** Emphasis sits on the authoritative address and hides neither its levels nor the racks around it. *Outlines have no fill.*
- **VC03** The parcel is representative and never claims a shelf that is not recorded. *PICK-01 to PICK-04 were checked in the development data: up to three levels, none with a code, so the rack is the
  only address and its parcel stands beside it.*
- **VC04** (views superseded by VC20) Overview has no Layout view, and each of its views shows one layer:

| View | On the map | Not on the map |
|---|---|---|
| Needs attention | Counts that are due or wait for review, open problems, stock below zero, blocked orders | Stock, work under way |
| Stock | Recorded stock, confirmed empty, unknown, stock below zero | Counts and problems |
| Operations | Counts under way, received and waiting quantities, order stations | Stock, counts that nobody has started, problems |

  The card of a location still names its work in every view and leads to it. Floor Planning keeps stock and work together, because it has no separate views for them.
- **VC05** Labels hide as little as possible. *On inspected maps a quantity stands under the name of its location, and a name makes room for a parcel in front of its rack.*
- **VC06** One explanation at most, a legend of the current view only, and a summary that names only what is there. *Batches are named in the footer and shipped orders on their station.*

### Visual corrections VC07 to VC12 (owner-ratified 2026-12-25)

The tables and rules above include these corrections; where they differ from VC01 to VC06, these apply. `SAME_SESSION_VERIFY`. The text in italics is how it is implemented.

- **VC07** Correct anchoring and alignment of PICK labels. *Every rack is named at the centre of its own top shelf, with or without stock and in both views. Stock on a coded top level keeps its place;
  the name then hangs just below that shelf.*
- **VC08** A parcel is visibly part of its recorded address, and shelf-level inventory is never fabricated. *Stock recorded on a rack stands on top of its uprights, above every shelf and inside its own
  footprint. It no longer stands on the floor, where it seemed to belong to a neighbour.*
- **VC09** A rack is three visible uprights (two at the front, one at the open side) and thin horizontal shelves. The hidden rear upright and all back and side panels are left out, also in the mirrored
  view. Physical geometry and addressability are unchanged. *This includes single bins and applies wherever the shared map draws racks.*
- **VC10** No redundant selection geometry, bounding outlines or dashed lines; selection stays clear. *Ink edge on the selected shelf, ink tag, and the rest of the map steps back. Execution screens keep
  their own marks.*
- **VC11** Work colours the horizontal shelf at the authoritative address instead of the border of the rack. *A coded level colours its own shelf; a rack that is one address colours all its shelves. The
  states also differ in strength and edge, not in colour alone.*
- **VC12** "Below zero" is called "Stock discrepancy", with the precise details kept in context, and the legend leaves out what is not on the map. *The card in Needs attention and the
  screen-reader text say "recorded below zero"; the card in Stock shows the negative quantities. Without any work on the map there is no legend.*

### Corrections VC13 to VC21 (owner-ratified 2026-12-25)

The tables and rules above include these corrections; where they differ from earlier ones, such as the parcel of VS02, VC03 and VC08 or the shelves of VC11, these apply. `SAME_SESSION_VERIFY`. The text
in italics is how it is implemented.

- **VC13** An obligation of the rack colours only its uppermost surface, one of a level only that level, and several affected addresses each their own surface. *When a rack and its top level both need
  something they share one surface; it shows the first in the order of F02. The card and the screen-reader text keep both.*
- **VC14** One open-front picking bin per address with recorded positive stock replaces the closed parcel. It rests on a shelf, never above the rack, in proportion to the footprint and apart from its
  neighbours, in neutral colours and without contents or labels. It stands for recorded stock, never for quantity, fullness or a real container. *60% of the width, 62% of the depth and 60% of the free
  height. Stock of a rack that is one address stands in the bottom compartment, as a symbol.*
  - **Exception (owner-ratified 2026-12-25)** Stock of a rack is never shown on a level that has its own address without a stock record for that level. A minimal sign of the rack keeps that stock visible
    without naming a shelf. *A small sign with a bin on the front of the rack frame, inside its footprint. It replaces the bin on the lowest level without a record.*
- **VC15 (owner-ratified 2026-12-25)** Names of PICK locations appear when they help: on hover, on selection, for a relevant search result, and where zoom and spacing leave room. Labels do not overlap. All
  other names, execution guidance, keyboard and touch use stay as they were, in Overview and Floor Planning alike, without a new setting. *A name has room when the rack is drawn 1.5 times as wide as its
  name. Keyboard focus shows it like hover, a tap like selection. Every PICK location keeps its accessible name. If a result has no free place for its name, its brackets still mark it.*

- **VC16 (owner-ratified 2026-12-25)** Work of a rack is a minimal highlight on the ground instead of a coloured surface: amber for action required, blue for in progress, red for needs attention. Work of an
  exact level keeps its shelf. A newly arising obligation pulses briefly and calmly and is then static; reduced motion is respected and nothing moves continuously. This replaces the uppermost surface of
  VC13. *A narrow border around the footprint, under every standing object and never over the ground of a neighbour. A rack and its top level now show both. Single bins follow the rack; stations and
  aisles, which are surfaces themselves, keep theirs. New means that action required or needs attention appeared, or became more urgent, since the last successful read of the same source: loading,
  changing the view and recovering from a failed read do not pulse, and neither does a count that somebody starts. Two pulses of 1.4 seconds.*
- **VC17 (owner-ratified 2026-12-25)** On inspection maps a name stands in the nearest suitable free space, clear of neighbouring objects, their bins, marks of work and other labels, and still at its own location.
  Without such a space it is left out and appears on pointing, focus or selection. Selected, focused and searched locations go first. VC15 and execution guidance are unchanged. *The existing label
  placement also asks whether something else lies under a place. A station may be named beside or behind itself, an aisle at its other end. A name that is asked for is drawn over an object rather than left
  out. Quantities and notices of work keep their own placement.*
- **VC18 (owner-ratified 2026-12-25)** The sentence that explained stock is gone. The legend that can be hidden explains it with the symbols of the map: "Stock recorded", "Confirmed empty", "Stock unconfirmed" and,
  where it applies, "Stock discrepancy". *As before, it lists only what is on the map. The number of locations without a stock record stays in the summary above the map and in the details of a location.*
- **VC19 (owner-ratified 2026-12-25)** Closure correction. Keeping names clear costs little on a large floor, with the same result. On Overview the row below the tabs is gone and its summary stands in the
  toolbar. The first view shows the whole floor as large as the canvas allows, centred, with nothing cut off, and the camera is the same in every view. *Chosen in implementation, for the owner to confirm: on
  Overview the stages without a place on the floor (Order Pool, Shipped, Awaiting pickup) stand along its two far edges instead of beyond its left and right corners. Their place is always kept free, whatever
  their count. Other maps keep their fit.*
- **VC20 (owner-ratified 2026-12-25)** One Overview map. The three views are gone; the legend shows and hides three layers, all shown at first, in any combination. With none, the map is the plain layout. A layer
  changes only what is drawn: never the camera, the floor, the selection, a search, what a card says, where it leads, the side panel or any request. Unknown stock is never shown as empty. *The most urgent
  visible mark of a location wins, and the next one appears when that layer is off. A discrepancy belongs to Stock recorded. A location has one card: its stock, then all its work. A search no longer switches
  anything. The choice of layers lasts until the page is left. The line above the map names what the visible layers hold.*
- **VC21 (owner-ratified 2026-12-25)** The map and the Operations panel fill the height the window has left, equally high, without scrolling from 640 pixels upward; below 1200 pixels of width they are stacked as
  before. Quantities look for free space as names do, and nothing lies on the plate of a stage. *Where a quantity has no room it shows its symbol only, and the card and the panel hold the number. On a low map
  the explanations of the legend start folded; the three layers never fold.*
- **Owner refinements to VC20 and VC21 (2026-12-25)** On Overview the legend has no title and no entry "Stock unconfirmed"; such a location still looks different from an empty one, its details say so and the line
  above the map counts it. Blocked orders, the Order Pool and the details of a selected location share the lower right corner of the canvas, and nothing stands below the map. Each of the two notices is there only
  while it has orders and opens a short list with the way to Order Flow; the Order Pool lists the orders that are ready to be released. Orders go by their synced Shopify number, else their Shopify id, never by a
  laSyncro id. *Blocked orders are red and follow Action required; the Order Pool has the blue of its stage and of work in progress and follows In progress, and its stage beside the floor stays and opens the same
  list. A list holds at most five orders. Blocked orders come from the request Order Flow already uses, for the number and the list alike (B3 below); the pool is already loaded. A pointed-at location is described in the
  same corner. In low or narrow windows an open card covers part of the front of the floor.*
- **Certification corrections B2 and B3 (owner-ratified 2026-12-25)**
  - **B2** A Receive location shows "Received here" only for units recorded there. Received units have no location until they are put away (WMS-E2E-RCV-06), so without such a record the card claims no quantity,
    never zero. Dock tracking is not added.
  - **B3** The number of blocked orders and the list it opens are one population: every order with an active blocker, in a batch or not, except orders that only a returned parcel holds, which Returns owns. This is
    the definition of the blocked list in Order Flow. `blocked_count` of the order pool is another population (unbatched only, returned parcels included) and is not used on the map. An order counts once, by its
    order_id, however many rows the request returns for it. The request returns at most 100 rows. When it is full, orders may be missing, so the known number is a minimum ("63+ blocked orders"), never a total;
    without a single order to count, the notice says "Blocked orders: total unavailable", never zero and never nothing. *The list shows at most five orders, in the order received. Whoever may not read the order
    pool sees no blocked orders.*

Evidence, prototype and screenshots (outside the repository): `map01-visual-semantics-20261225/`. Nothing from MAP-02 is implemented.

## MAP-02 acceptance: MAP-PERF-02 (owner, 2026-12-25)

Part of MAP-02's existing verification and final acceptance, not a separate milestone. It compares the Floor Planning editor before MAP-02 with the completed MAP-02.

- **Baseline first.** Measured on 2026-12-25, before Package 2 (results: milestone ledger, "MAP-PERF-02: baseline before MAP-02"), on the source from before MAP-02: commit `b446b9870` plus the uncommitted files of that moment, kept in `map02-package1-20261225/pre-map02-source-on-b446b9870.tar.gz` (outside the repository).
- **Same conditions.** Same machine, browser version, window (1280 x 800), production build, data set, steps and input pace. Before and after run alternately, at least twice each, in one session. If the machine or browser changes, the baseline is measured again.
- **Method.** MAP-01's: its generated layouts of 20, 120 and 500 racks, its steps, medians and 95th percentile. MAP-01 measured the shared map; MAP-02 mounts the editor. Save latency needs the real server, on the disposable test database. No real shop data and no new dependency.

| Measure | How |
|---|---|
| Mapping completion time | Scripted: the same floor mapped from empty, at a fixed input pace. This is not how long a person takes; that needs timed people and is reported separately if done |
| Action count | Clicks, key presses and drags of the same mapping task |
| Preview and save latency | Input to the visible preview; input to the confirmed save, for one location and for a group |
| Interaction responsiveness | Select, drag, resize, pan and zoom |
| Scalability | Each measure at 20, 120 and 500 racks |
| Memory | Browser memory after a forced clean-up, at the start and after repeated edits |

- **Correctness comes first.** A run counts only if the saved layout is exactly the expected one, with no overlap, no lost or duplicated location and no partial group save.
- **Report** measured improvements and regressions with the raw values, never estimates. A step that only one version has is listed as such, not as a gain.
- **One heavy workload at a time.** No benchmark beside a build, test shard or another benchmark.
- **Open, for the owner:** no pass limits are set. A regression is reported for a decision; it does not pass or fail by itself.

## MAP-02 Package 4: premium plan, names and inspector (M10, ratified by the owner 2026-12-25)

**Certified locally by the owner on 2026-12-25, corrections C1 to C6 included; integrated Release C CI is still required.** It joins M10 with the owner's refinements of 2026-12-25; where they differ, the refinements apply (10.5, 10.6).

| Rule | Contract |
|---|---|
| 10.1 | In the 2D plan a name that does not fit is hidden. It appears on hover, keyboard focus and selection, and is always available to assistive technology |
| 10.2 | Controls use at least 11 px text and 24x24 px targets. Names on the plan are at least 10 px |
| 10.3 | Text contrast is at least 4.5:1 and outlines 3:1, in light and dark |
| 10.4 | Only canonical colour tokens. Every component type has its own silhouette in the 2D plan, recognizable without colour or name. The saved footprint never changes. The grid stays in the background |
| 10.5 | The legend lists only what is on the plan, in the words of the palette. The "Tree" row becomes the path of the selection, for example ROOT, AISLE-01, PICK-01. It is there only while something is selected, and its aisle can be selected. *Replaces: legend and Tree row are gone* |
| 10.6 | On the Overview and Floor Planning maps no location has a permanent name. Hover, keyboard focus, selection and a search result name it. Every location keeps its accessible name. *Replaces: stations always named, and VC15 on these two maps* |
| 10.7 | All other maps keep their names: Pick, Stow, Count, display, phone, problem and the replacement finder |
| 10.8 | The owner judges the final look |
| 10.9 | Palette rows share one neutral surface. The icon and its colour identify the component |
| 10.10 | "Geometry" is "Size & position" |
| 10.11 | The inspector says the type once. The Role row, the second type badge and the technical explanation of levels are gone |
| 10.12 | "Rack levels" is "Shelves". Without a tracked shelf it says "Stock is tracked for the whole rack.", with some "1 of 3 shelves tracked. Other stock stays with the rack." A shelf without its own code is "Not tracked" |
| 10.13 | "Assign" is an outlined "Track shelf" button. It starts the same form and sends the same request. A station keeps the tracked shelves it has and is offered no new one |
| 10.14 | The parent reads "In AISLE-01". The warehouse is not named as a parent, because the path shows it |
| 10.15 | (Superseded for inactive locations by CA-12: they are not on the plan.) An active location has a green mark, an inactive one a hollow mark. The word stays |

Decisions A to D, ratified by the owner on 2026-12-25:

- **A. Silhouettes.** Every 2D component is the top view of the object the isometric map draws. The shape is recognizable from above and fills the saved footprint exactly.
- **B. Names.** The two isometric maps have no permanent name at any zoom, unlike VC15. Hover, keyboard focus, selection and search name a location. An optional "Show labels" control may show all names; the choice is remembered, and it is off until the merchant turns it on.
- **C. Words.** Merchants read "shelf" and "shelves" everywhere, including the number field, its hints and refusal messages. Internal names (`rack_levels`, `rack_level`), saved data, requests and inventory rules keep their terms.
- **D. Older tests.** Tests that expect the replaced wording may be updated during implementation. Each keeps the guarantee it protects; none is deleted or weakened.

**Prototype and P1 to P5 approved by the owner (2026-12-25).** The prototype is the visual reference. Screenshots in light and dark are outside the repository, in `map02-package4-prototype-20261225/`.

| Object | From above |
|---|---|
| Stock location, several shelves | Shelf with a beam along both long sides and four uprights |
| Stock location, one shelf | Lidded bin with its handle |
| Aisle | Floor area, open at both ends, with a dashed centre line |
| Pack | Table with its screen |
| Receive, Ship | Platform with the dock opening and an arrow in or out. With an automatic opening only the arrow shows |
| Problem Bin | Open tub with four wheels |
| Quarantine | Cage |
| Returns, Materials | The same table, with a return arrow or a row of compartments |

- **P1.** The isometric map draws Returns and Materials as the same table. The arrow and the compartments exist only in the 2D plan, because 10.4 asks for a shape of its own.
- **P2.** Legend and path share one bar of fixed height: the legend while nothing is selected, the path while one location is. The canvas therefore keeps its size.
- **P3.** The number of shelves moves from "Size & position" to "Shelves", next to what it controls.
- **P4.** The plan itself marks what "Layout health" lists: an outline in the warning colour, and stripes where two locations overlap. The list stays.
- **P5.** The visible grid has one line per metre instead of a dot every 0.1 m. Snapping stays at 0.1 m.

**Final corrections C1 to C6, ratified by the owner on 2026-12-25.** Where they differ from the rules above, the corrections apply.

| Rule | Contract |
|---|---|
| C1 Names in the 2D plan | Names are visible by default for every type, also aisles and racks, wherever there is room. An aisle is named above its group (the aisle and what stands in it), a rack inside its footprint, turned along a narrow one. A name that has no room inside may stand directly beside its location on free floor. No name covers another name or another location. The selected location gets its place first and is always named. *Refines 10.1. The isometric maps keep 10.6 and "Show labels"* |
| C2 Materials | A shelving unit with packing supplies, in the 2D plan and on every isometric map. The supplies are part of the drawing and never a sign of stock. The saved footprint stays. *Replaces Materials in the table above and in P1; Returns stays a table* |
| C3 Inspector | Receive, Ship, Pack, Returns, Problem Bin and aisles show no shelf controls. A station with tracked shelves from before keeps them, with their number and labels. A saved number without tracked shelves stays saved but is not shown. "Track shelf" is a neutral outlined button. *Refines 10.13 and 11.7* |
| C4 Actions | Four neutral buttons of one size, two by two: Multiply, Print label, Deactivate (or Activate), Remove from floor. Borders change softly on hover and press, without motion where the person prefers less. "Delete location" stands apart and looks destructive. When each action is offered and what it asks first are unchanged |
| C5 Multiply | "Duplicate" is "Multiply" everywhere a merchant reads it. Rows stands beside "Gap between rows (m)", Columns beside "Gap between columns (m)". The preview stays on the plan. The last button is "Create N copies", where N is the number of new locations. Limits, naming, placement and requests are unchanged |
| C6 Accents | Uprights, beams, handles and arrows in the 2D plan are quieter. Outlines and marks keep at least 3:1 |

**Corrections implemented and certified locally with Package 4 on 2026-12-25.** Quarantine and Materials can hold tracked shelves under the certified storage rule, so they keep their shelf controls. The owner may still decide to hide these.

- **Unchanged:** which stock is recorded where, how a shelf becomes trackable, saved types and codes, the certified geometry and Multiply rules, and the marks of stock and work of MAP-01. Stages beside the Overview floor, such as Order Pool, are not locations and keep their names.
- **Naming switch.** The Replacement Finder uses the same hover switch as the two maps (`enableHoverFocus`). The new rule therefore has its own, `contextualNames`, which only Overview and Floor Planning set. "Show labels" is one choice for both maps, kept in the browser (`lasyncro:map_labels`). It shows a name wherever there is room.
- **Words on the shared map.** The isometric map still marks shelves as L1, L2 and calls them "level" for screen readers, because every map shares that code (10.7).
- **Constraint.** The path appears with a selection, so it must not change the height of the canvas: selecting moves the camera by exactly 0 (04.2).
- **Not in this package:** MAP-05 access space. MAP-PERF-02 is measured once, after the last MAP-02 package.

## MAP-02 Package 5: precision, input and constrained map navigation (2026-12-25)

**Ratified by the owner on 2026-12-26 (M01, M03 and the limits N1 to N5) and implemented. Certified locally by the owner on 2026-12-26, together with MAP-02 as a whole; integrated Release C CI is still required.** MEDIUM risk: editor and map only. No schema, server or permission change is needed, because the existing routes already save position, size and dock direction together, and groups in one transaction.

**M03 Precision (2D editor).** M01 and M03 were accepted by the owner on 2026-12-25 with the MAP-02 regression contract. That contract existed only in the working session, so its rules are recorded here.

| Rule | Contract |
|---|---|
| 03.1 | A group move keeps every distance to 0.001 m. *Done in Package 1* |
| 03.2 | Four independent settings: Show grid (on), Grid spacing 0.1, 0.25, 0.5 or 1 m (0.1), Snap to grid (on), Snap to objects (on) |
| 03.2a | Changing one never changes another, moves a location or saves the layout |
| 03.2b | Grid snapping works with the grid hidden. A visible grid does not snap when snapping is off |
| 03.2c | Within 6 px, object snapping wins over grid snapping |
| 03.2d | With both off, movement is free to 0.01 m. Overlap and floor limits still apply |
| 03.2e | A group snaps as one unit |
| 03.2f | Arrow keys move by the grid spacing, also when snapping is off |
| 03.3 | Drawn lines are at least 8 px apart, with a stronger line every metre. The chosen spacing itself does not change |
| 03.4 | Align for two or more, distribute for three or more; gaps differ by at most 0.002 m. One save. Refused with a reason if it causes an overlap |
| 03.4a | One row or one column: every piece goes to the outer edge of the selection |
| 03.4b | Several rows and columns: each column (left, right) or row (top, bottom) gets its own outer edge, so the arrangement stays. Two pieces are in the same column when they share more than half of the narrower one's width; rows use depth. The order of selection has no effect |
| 03.4c | A selected aisle or rack moves with every location saved as part of it, selected or not; distances inside stay. A location that only stands inside an aisle is never treated as part of it |
| 03.4d | Distribute makes the space between real edges equal. With several rows it works row by row, and every row needs a piece in every column, three or more |
| 03.4e | An impossible or unclear action is shown as unavailable, gives its reason on hover, focus and press, and changes nothing: side by side, one above the other, rows and columns not clear, not linked to an aisle, one group, no room, or the names of what would overlap |
| 03.4f | One save for all of it. Size, direction, codes and links are never sent or changed. Pieces stay within the outer edges of the selection, so none leaves the floor |
| 03.5 | Rotate turns one location by 90 degrees around its centre in one save and turns a set dock direction with it. "Auto", "None" and the stored rotation value stay |
| 03.6 | Four rotations restore position to 0.001 m, size and direction |

**M01 Input (2D editor).**

| Rule | Contract |
|---|---|
| 01.1 | Escape during a drag restores the start and saves nothing. The next Escape clears the selection |
| 01.2 | An arrow key moves one step, with Shift 1 m. A quick series makes one save |
| 01.3 | No shortcut acts in a field, list or dialog, or while composing text |
| 01.4 | Delete only opens the existing confirmation |
| 01.5 | In Pointer mode a click on empty floor clears and a drag there selects. Pan and Marquee keep working |
| 01.6 | Ctrl or Cmd with the wheel keeps the point under the pointer within 1 px |
| 01.7 | Every location and toolbar control works by keyboard, with visible focus |
| 01.8 | Enter confirms only the active context: a field saves once, a location in focus is selected, a selected one leads to the inspector |
| 01.9 | Enter never confirms a deletion unless Delete has focus. The dialog opens on Cancel |
| 01.10 | Holding or repeating Enter during a save creates nothing extra |
| 01.11 | Ctrl or Cmd with D opens Multiply for the selection. Nothing is saved before confirmation |
| 01.12 | Dialogs keep focus inside and return it. After a deletion focus goes to the canvas |
| 01.13 | Escape closes only the top layer. A refresh never moves focus or discards a draft |

**N Navigation (isometric).** Goals and limits are the owner's; the limits were ratified on 2026-12-26.

| Rule | Goal | Limit |
|---|---|---|
| N1 | Optimal fit: as large as the space allows | The first view is whole, centred and fills at least 88% of the width or the height, up to the largest zoom |
| N2 | Bounded panning: never out of sight | In the first view the floor stays whole. Closer in, the middle of the map always shows floor area |
| N3 | Meaningful zoom | Zooming out ends at the first view. One step is at most 1.5 times closer. The largest zoom stays as it is, because a two-metre rack is then readable on every floor size |
| N4 | Reset | One action returns exactly to the first view. Zoom and Reset work by keyboard and have names |
| N5 | Which maps | Floor Planning only. Overview keeps its fixed, fitted view (VC19 to VC21), and task, phone and display maps keep theirs |

- **Also ratified on 2026-12-26:** align uses the real outer edges of the selection, distribute makes the space between real edges equal, and rotation is a button of its own.
- **Correction ratified on 2026-12-26, after owner acceptance:** align keeps an arrangement of several rows and columns, linked aisles and racks move as one, and links are never guessed from position (03.4a to 03.4f). *Implementation choices, not owner decisions: the half-width limit in 03.4b, complete rows in 03.4d, and taking unselected linked locations along in 03.4c.*
- **Implementation choices of the agent, for owner acceptance:** when lines of the chosen spacing would be closer than 8 px, only metre lines are drawn, so the first view keeps the look of P5; rotation has no letter shortcut; a turn that would leave the floor is refused; Backspace opens the delete confirmation as Delete does, because Mac keyboards send it; arrow keys also stop at the edge of the floor; a press that moves less than 3 px is a click and moves nothing; a location that is dragged against a neighbour stops on that side instead of being sent around it; the four settings apply until the editor is closed and are not remembered; resizing follows the same settings.
- **Unchanged:** certified geometry and overlap rules, Multiply, inventory authority, names, hover, selection without camera movement (04.2), and the wheel on the isometric map, which moves it.
- **Excluded:** undo and redo, rotating a group, MAP-05 access space.

#### Final corrections, ratified by the owner on 2026-12-26

| Rule | Contract |
|---|---|
| 13.1 | A message about a refused or failed action on the plan leaves after 8 seconds |
| 13.2 | It can be dismissed with a named button. Focus then goes to the plan; the selection stays |
| 13.3 | The time stands still while the message is pointed at or has focus, and goes on with what was left |
| 13.4 | A new message starts a new 8 seconds, also with the same words |
| 13.5 | Layout health and messages at a field stay until their cause is gone |
| 13.6 | Name sizes in the 2D plan: aisles 13 or 12 px; racks, storage and Problem Bins 12 to 10 px; other stations 14 to 12 px. The largest that has room |
| 13.7 | An aisle is named horizontally beside its group |
| 13.8 | Racks and stations are named inside where the name fits, otherwise beside. Racks in an aisle are named outside its edge, on one line. Names of racks and Problem Bins that stand beside them share one size: the one that names the most of them, then the one that keeps each row in one line, then the largest |
| 13.9 | Vertical names beside racks only where the smallest horizontal ones have no room in the row |
| 13.10 | No name covers another name or location, the edge of an aisle or the edge of the floor, at any zoom. A name without room is hidden, never shortened |
| 13.11 | The selected location gets its place first. A selected, pointed at or focused location is always named, on a small plate when it has no room |
| 13.12 | Every location keeps its complete code for assistive technology. Saved data, hierarchy and the isometric maps do not change |

*Refines C1 of Package 4. Implementation choices, not owner decisions: the shared size and the line outside the aisle in 13.8, and hiding a name instead of going below its range.*

## MAP-05 Package 2, slice 2: spatial grouping and drag refinement (ratified by the owner, 2026-12-29)

| Rule | Decision |
|---|---|
| S2-1a | Grouping on the floor is separate from a location's operational identity and parent |
| S2-1b | It works for stocked and empty racks and never changes addresses, barcodes, stock, reservations or open work |
| S2-1c | A migration needs the owner's approval of the smallest storage contract before it is implemented |
| S2-2a | Racks can be added to and removed from an aisle group in the Selection panel; no permanent toolbar, no blocking dialog |
| S2-2b | Moving an aisle moves its group once and keeps the distances. A rack can still be edited and moved on its own |
| S2-2c | Plan and permission limits stay as they are |
| S2-3a | When a gap changes, the first component keeps its place |
| S2-3b | A drop without room goes back to where it started |
| S2-3c | A location is moved by the small snap distance (6 px) at most, or as far as the chosen grid pulls it. Narrows 03.2d: a location that is dropped clearly on top of another is no longer placed beside it |
| S2-3d | A group may pass over other locations; only the place where it is released has to be valid |

### Storage for S2-1 (ratified by the owner, 2026-12-29; built in slice 3, migration 0298)

**Why a migration.** `warehouse_locations` has no free or general-purpose column, and its only link between locations, `parent_location_code`,
is the operational parent: it sets the readable address and is refused for a location in use. The JSON settings columns belong to alerts,
notifications and other features, and could not keep a group correct when a location is deleted.

**One nullable column, `warehouse_locations.layout_group_code varchar(255)`:**

| State | Value | Meaning |
|---|---|---|
| Inherited | empty | Moves with its operational aisle, if it has one. Every existing location stays so; nothing is backfilled |
| Grouped | code of an aisle | Moves with that aisle, whatever its operational parent is |
| Independent | its own code | On its own, even when its operational parent is an aisle |

| Rule | Decision |
|---|---|
| S3-1 | Grouping writes only this column and `updated_at`. Addresses, barcodes, parents, stock, reservations and work do not read it, so a location in use is not refused |
| S3-2 | A group never crosses shops or warehouses. Only racks and stations are grouped, and only with an aisle. A request is saved completely or not at all |
| S3-3a | **Stable identifier.** `location_code` is part of the key and the database refuses to change it (0229), so an aisle cannot be renamed under a group. The readable address is display only and may change freely. There is no other permanent identifier to refer to |
| S3-3b | **Deletion.** When an aisle is deleted, the racks explicitly grouped with it stand on their own. They do not fall back to another aisle, and an aisle created later with the same code does not get them |
| S3-3c | An aisle with grouped racks cannot become another type. A location that becomes a shelf position follows its rack, so its own group is cleared |
| S3-3d | **Copies.** A copied rack joins the copied aisle when both were copied; otherwise it keeps the group of the original. One on its own stays so |
| S3-4 | The down migration restores the earlier table and refuses while any group is in use, like 0268. It locks the table before it looks, so a group that is being saved at that moment counts too |
| S3-5 | "Moves with" in the Selection panel shows the aisle of the selected racks and changes it. "On its own" removes them. Choosing the operational aisle again restores the inherited state. A selected aisle says how many locations move with it, and the plan outlines them |
| S3-6 | A changed group is used at once by alignment, gaps and the number of moving locations; nothing has to be selected again |
| S3-7 | The panel also makes room during a drag and the preview of a gap. It changes side only when it covers something there and the other side is free. What moves along counts when there is room for all of it. The map never moves for it (extends P2-6b) |

**Changed from the proposal in version 1.23. The owner ratified the deletion rule and the three named states on 2026-12-29:**

- **Deletion (S3-3b).** The proposal emptied the column, so a rack grouped with a deleted aisle would silently start moving with its operational aisle.
- **PostgreSQL.** The proposal needed `ON DELETE SET NULL (column)`, PostgreSQL 15 or later. A foreign key and a trigger that runs before it is checked do the same work without that syntax.
- **Interface.** `PATCH /floor-planning/zones/layout-group` takes `location_codes`, `state` (`inherited`, `grouped` or `independent`) and, for `grouped`, `aisle_code`. "An aisle or none" could not tell inherited from independent. Same plan and permission checks as moving several locations.

## MAP-05 Package 2: certification (owner, 2026-12-29)

The owner records that Package 2 passed independent certification at contract version 1.25. Its implementation is frozen.
Release gates that remain: the production PostgreSQL version, a signed-in check and owner visual acceptance.

## MAP-05 Package 3: station destinations (ratified by the owner, 2026-12-29)

| ID | Rule |
|---|---|
| P3-1 | Blocked orders open Order Flow on the blocked orders (`/orders/flow?lane=blocked`) |
| P3-2 | Order Pool opens Order Flow on the ready-to-release list (`/orders/flow?lane=pool`) |
| P3-3 | Awaiting pickup opens Outbound, Awaiting handover, all time (`/orders/outbound?state=ready_to_dispatch&period=all`) |
| P3-4 | Shipped from floor opens Outbound on the orders that departed today (`/orders/outbound?state=all&period=today`) |
| P3-5 | A destination holds the orders its station counts. A default date filter never hides one. Status definitions and map counts are unchanged |
| P3-6 | Links respect role permissions and plan entitlements. No new navigation entry, workflow or intermediate screen; Receive, Pick, Pack and Ship actions unchanged |

**Final corrections, ratified by the owner on 2026-12-29:**

| ID | Rule |
|---|---|
| P3-7 | A station and its destination are one order population. A commercial cancellation does not erase a shipment that physically happened, and does not silently discard an outstanding physical obligation. No new cancellation or parcel-adjustment workflow |
| P3-8 | "Shipped today" and Outbound's Today are the merchant-local business day (`shops.timezone`), across midnight and clock changes |

Implementation choices, not owner decisions: both sides read one definition (`services/wms/outboundPopulations.ts`). Departed is `shipped_at`,
whatever the status became, and a cancelled one reads "Dispatched · Order cancelled". Awaiting handover is warehouse status `packed`, which a
commercial cancellation leaves in place; once the floor work has unwound an order (`cancelled`), Problem Center owns it and the station no longer
counts it. Order Flow asks for 100 blocked rows like the map, and shows one card per order.

**Certification:** the owner records that Package 3 passed independent certification at version 1.27. Signed-in acceptance and visual
acceptance stay open. The independent review showed a gap in cancellation warnings; its correction is ruled in the shipping contract,
amendment A3, and replaces the label choice above: "Order cancelled" now follows the commercial status, whatever the parcel has done.

**For Package 4:** agent verification of entitlements, then human acceptance, on all four plans.

**Package 6:** signed-in visual acceptance of Package 3, outstanding.

Cancellation handling before carrier handover is tracked in GH-1403 (Intelligent Dispatch Protection); it is not part of this package. Its map
enhancement is limited to the Ship zone.

**Cancellation warnings:** the owner records that the bounded correction (shipping contract A3) passed independent certification. Package 3 and
its corrections are frozen.

## MAP-05 Package 4: shared map access (ratified by the owner, 2026-12-29)

| ID | Rule |
|---|---|
| P4-1 | Every plan gets the real isometric map on Overview, with product search, location highlighting, location inspection and recorded stock |
| P4-2 | Growth and Scale also get live operational activity and the existing operational map intelligence. No new premium feature or restriction |
| P4-3 | Overview uses the distinction Floor Planning already makes. Subscriptions, prices, limits, roles and Basic against Core editing are unchanged |
| P4-4 | Below Growth no live activity is requested, and an answer left over from a higher plan is never shown |
| P4-5 | A map stays as it is through a trial expiry, a downgrade and an upgrade |
| P4-6 | No blurred map, invented live information or flash of another plan's layout. One discreet offer among the layer controls |

Implementation choices, not owner decisions: the map follows `warehouse.floor_planning` and everything live follows `overview.live_map`; the
server gates are unchanged. Order Pool, blocked orders, counts and problems on the map count as operational intelligence, as on Floor Planning.
The offer reads "Live activity · Growth": the owner can open the plans from it, an administrator only reads it, others do not see it.

**Package 6:** the owner's commercial and visual acceptance on all four plans is outstanding.

## UNIFIED-MAP-01: Overview is the warehouse map (ratified by the owner, 2026-12-29)

**P4 certification:** the owner records that Package 4 passed independent certification at version 1.29. Its acceptance in Package 6 stays open.

| ID | Rule |
|---|---|
| U-1 | One warehouse, one map, one editing experience. Overview is the merchant-facing map; hover informs, selection inspects |
| U-2 | The Operations Pulse area holds one context at a time: Pulse, or the selected location. Ops Console suppresses both; closing it brings the previous one back |
| U-3 | A selected location has no detail card on the map. Its facts, work, history (Core and above) and print action stand in the inspector |
| U-4 | One filter control holds stock focus, zone types and floor layers |
| U-5 | Labels are printed from their own window (owner addendum, 2026-12-29): configuration, one sheet at a time, one Print action. Full screen on a phone. It replaces the inline print panel |
| U-6 | "Edit floor map" opens the certified editor directly, and Done returns to Overview |
| U-7 | Pulse says "Included from Growth", "Not available" or "Last loaded, may be out of date" instead of zero or Clear when it does not know |
| U-8 | The Floor Planning menu entry is hidden for now. Its page, route, links and entitlement stay, and nothing is retired |

This amends the pinned location card of MAP-01 (F02 to F04), its "Open in Floor Planning" action and UX-C14. Stations keep their card on the map.

Implementation choices, not owner decisions: the inspector opens as a sheet from the bottom below 1200 px; the selected location prints as the
existing single label by default (every label path records since canonical address slice 2); an aisle or shelf with stock of its own
shows it together with the stock inside it, also on Floor Planning.

**Awaiting:** independent review and the owner's visual and hands-on acceptance. Evidence and rollback:
[release-d-unified-map-01](../evidence/launch-readiness/l2/release-d-unified-map-01/README.md).

## Canonical warehouse address (ratified by the owner, 2026-12-29)

One address names a location everywhere: on the map, on the label, in the barcode and when typed.

| ID | Rule | Slice |
|---|---|---|
| CA-1 | Printed text = encoded barcode = manual entry = preview, in every label format | 2 |
| CA-2 | The address is the full operational hierarchy, without the warehouse root. A location without a parent uses its own code. There is no separate SCAN line | 2 |
| CA-3 | Pick, Pack, Stow, Receive, Count, Free Stow, Problem Bin and Free Scan accept the address, also on phones | 1 |
| CA-4 | A wrong location is refused. A value that names two locations is refused, never guessed | 1 |
| CA-5 | Creating, copying, a new operational parent and an override change refuse an address collision, also for locations beneath and for simultaneous writers | 1 |
| CA-6 | Only the operational parent changes an address. Grouping, position and size never do | 1 |
| CA-7 | Internal codes never change. Stock, movements, tasks and Problem Bin records keep the code, and retries stay exact | 1 |
| CA-8 | Nothing crosses shops | 1 |
| CA-9 | Migration 0299 `location_label_address` is authorized for slice 2: one nullable text column `warehouse_locations.label_address`, no backfill; rollback refuses while an address is stored; needs 0295 to 0298 first. Written, not applied to any shared database | 2 |
| CA-10 | An address stays reserved while it stands on another location's last generated label. No permanent history of old labels | 2 |
| CA-11 | A format is refused when its bars would be narrower than 0.25 mm. Provisional, until a printed label has been scanned | 2 |
| CA-12 | A reactivated location goes to the closest valid place, else it stays unplaced | 3 |

CA-3 supersedes MI-D25, "a generated address never resolves". CA-1 and CA-2 supersede the SCAN line and the encoded override of MI-D24 and UX-C04.
A label's state is calculated, never stored: **Not generated**, **Current** (its address is the location's address) or **Reprint** (it differs, or the
label is from before 0299). It says that a label was generated, not that it was printed. Generation records the whole selection or nothing.
Evidence: [release-d-canonical-address-s2](../evidence/launch-readiness/l2/release-d-canonical-address-s2/README.md).

**Lifecycle (CA-12, M1 to M8).** One calculation, shared by the editor and the server, decides where a location fits.

| | Rule |
|---|---|
| M1 | Deactivation keeps code, place, size, orientation, parent, group, address and label |
| M2 | An inactive location is on neither map, takes no space and accepts no new work. The palette lists it |
| M3 | It returns to its saved place, else the closest free place, else unplaced. Same layout, same result. The result is reported |
| M4 | Tracked shelves follow their rack and never get a floor place |
| M5 | Stock, reservations, custody, counts and open work still refuse the change |
| M6 | A parent with active locations inside names them. Several locations change together or not at all |
| M7 | Removing a parent needs a choice: move what is inside, or name it for removal too |
| M8 | Resizing the floor ignores inactive locations. They are checked against the new floor when they return |

**Locations & labels (W1 to W4).** One window, opened from the map with nothing selected or from a location with that location ready to print.

| ID | Rule |
|---|---|
| W1 | Every location except the warehouse itself is listed under the one it is inside, with its full address. A search or filter keeps the parents around a match, but they are not part of the result. Selecting all takes only the matching rows on screen; what is selected but not shown is counted, and a bulk change that includes it asks first. Active, placed and label state never depend on each other |
| W2 | One location at a time on every plan, several together on Core and above. The server decides; the window only leaves out what it would refuse |
| W3 | 390, 1280 and 1440 px, keyboard and 200% zoom, without sideways scroll |
| W4 | Map labels, GH-1396 and the certified map behaviour stay as they are |

Only another parent changes an address. The window shows every old and new address before saving, and afterwards offers the labels that no longer match.
A rack level stays with its rack; a location on the floor can move to another aisle or to no parent, a position to another rack or shelf.

One location at a time is on every plan; several at once is Core and above. Evidence: [release-d-canonical-address-s3](../evidence/launch-readiness/l2/release-d-canonical-address-s3/README.md).
Settlement scans stored as proof hold a code or override only: the screen turns an address into the code before the operation exists, and the
database guards stay as they are. Evidence: [release-d-canonical-address-s1](../evidence/launch-readiness/l2/release-d-canonical-address-s1/README.md).

## MAP-05: rack access space (concept ratified by the owner, 2026-12-25)

Concept only. **Nothing is implemented, and an audit comes before any implementation.**

- **Configurable access.** A rack can have access space at its front, its rear or both.
- **Inherited through Multiply.** Copies take over the access setting of their source.
- **Shared corridors.** Facing racks can share one access space instead of each needing its own.
- **Contextual pulsing.** The access space pulses only when it matters to what the person is doing.

Sizes, defaults, storage, validation and the exact moments of pulsing were not decided then; see Package 5 below. The certified geometry and Multiply rules of MAP-02 stay as they are.

### MAP-05 Package 5: rack access space and operational visualization (ratified by the owner, 2026-12-29)

**Storage (migration 0300).** `access_front_m` and `access_rear_m`, `numeric(6,3)`, 0.001 to 999.999 or empty. Nothing is backfilled and there is no default. The existing
`orientation` says which side is the front: 0 north, 90 east, 180 south, 270 west. Going back locks the table first, looks at every shop, and refuses while any rack has access space.

| Rule | Decision |
|---|---|
| P5-1 | A storage rack has access space in front, behind, both or none, in metres the merchant enters. Existing racks are "Not set". Stations, aisles and shelf positions cannot have it; a rack that becomes one loses it |
| P5-2 | Rotate turns the front with the rack, only when access space is set. *Amends 03.5: without it the stored rotation value stays* |
| P5-3 | Multiply keeps both depths and the front |
| P5-4 | Overlapping access space is drawn once, as one area. This is calculated, never stored |
| P5-5 | Access space of an inactive rack is not drawn. It returns with the rack |
| P5-6 | A warning says when set access space is blocked by a location or cut off by the edge of the floor, and how much is free. It never prevents saving. Only set access space is checked. Everything that reaches into it counts, from 1 mm; the 50 mm that placement tolerates does not apply. *Amends R8 of the audit, which had no warning* |
| P5-7 | Access space never counts for overlap, floor limits, snapping, alignment, selection, reactivation or stock |
| P5-8 | Work is shown by a vivid edge that fades inward to an almost clear middle. Racks and stations keep their neutral colours |
| P5-9 | The edge pulses gently in opacity; surfaces never flash. Yellow is what waits for somebody ("Action required"), red is an open problem ("Needs attention"). Red goes before yellow, yellow before blue. Work in progress keeps its blue and does not pulse. *Supersedes "nothing moves continuously" in VC16* |
| P5-10 | A rack with access space shows its work there; otherwise on the ground around it as before. One location never has two pulses |
| P5-11 | Without work, or where nothing is known, access space is neutral and still. Reduced motion stops every pulse |
| P5-12 | Plans, roles and signals stay as they are: the physical map on every plan, live work on Growth and above, Multiply on Core and above |
| P5-13 | One line where outlines meet. On the Overview and Floor Planning maps an aisle has a quiet boundary; it is clear while the aisle, or a location in it, is hovered, focused or selected. Neutral access space draws no line along a rack or an aisle, on both maps. The 2D editor and all other maps keep their aisle boundaries |
| P5-14 | Work of a rack also has a thin, still line on the top edge of the rack whenever its access space may not be fully visible: something on the map may be drawn over a part of it, or more urgent work has a part of the same floor. There is no numerical limit; in doubt the line is there, and a line too many is accepted. Never for neutral racks, and not when only a level of the rack has the work, because the level shows it. *Ratified by the owner 2026-12-29; replaces the limit of one third in v1.36* |
| P5-15 | Pulses, also of new work, are on the Overview map only. Floor Planning keeps the colours without movement. Pick, Stow, Count and Problem Center keep their own guidance. *Narrows P5-9* |
| P5-16 | The fields of access space are right after Size & position. Tab order: Width, Depth, X, Y, Front, Rear, side of the front when a size is set, Shelves, Moves with, actions. *Replaces the MAP-02 C4 order, in which Shelves came right after Y* |

**Regression contract (audit R1 to R17, amended).** R1 no access space: looks and saves as before. R2 values round-trip to 0.001 m, bad ones are refused. R3 no size is filled in.
R4 the right side for all four fronts, on both maps, also mirrored. R5 Rotate. R6 Multiply. R7 shared areas are one. **R8 a blocked or cut-off access space warns and is still saved; placing
something in it is never refused.** R9 placement tools give the same result with and without it. R10 it can be set on a rack in use and changes nothing else. R11 inactive. R12 stations and
shelves. R13 plans, roles, shops. **R14 colours, priority, one pulse, reduced motion (P5-8 to P5-11).** R15 no stock figure reads it. R16 migration. R17 500 racks.
**R18 aisle lines and shared outlines (P5-13). R19 work behind racks (P5-14). R20 movement on Overview only (P5-15). R21 place and Tab order of the fields (P5-16).**

## MAP-05 Package 5 (P5-A): certification (owner, 2026-12-29)

The owner records P5-A, rack access space and operational visualization, as certified at contract version 1.37. Its scope (P5-1 to P5-16, regression contract R1 to R21) is frozen.
Still open as release gates: a signed-in check on a paired runtime and owner visual acceptance. Migration 0300 has run on disposable databases only.

## MAP-05 P5-B: unified warehouse intelligence, regression contract (owner, 2026-12-29)

The owner ratified the scope S1 to S4 and the plan boundary, and ordered B1 to B10 locked. Basis: a same-session code audit on `feat/release-d` at `d01d75493`.
**Status (v1.42): the owner records independent certification of P5-B S1 to S3 and the dispatch groupings with C1 (28 fingerprints matched), and S4 with its own C1 (40 matched). P5-A and P5-B are frozen.** See "Implementation record" below.
Risk tier HIGH: inventory truth and plan access. No new engine, table or migration.

### Scope

| Slice | Content |
|---|---|
| S1 | Map figures: stow population and unlocated stow, dock against stow, awaiting pack |
| S2 | Contextual actions from location figures to existing pages |
| S3 | Ops Console: one row for stow, one for return decisions |
| S4 | On blocked orders: matching units held in Problem Center, as information only |
| S5 | Affected dispatch groupings in the Awaiting pickup panel (CV-1 to CV-6, added v1.39) |

### Authoritative populations

| Figure | Population | Unit counted |
|---|---|---|
| Stow obligation (map and Console) | What `GET /wms/stow-tasks` offers: `pending` and `in_progress`, without `inbound_stock` tasks that have no receipt line | tasks and their units |
| Unlocated stow | The same tasks with no location; shown for the whole warehouse, never at a location | tasks and units |
| Received here | `inventory_units` `received` at that location. A physical fact, not a second obligation; never added to stow | units |
| Awaiting pack | Units actually picked in `pick_complete` batches. Short-picked units are not included | units |
| Packed, awaiting carrier / shipped today | `outboundPopulations.ts` (P3-7, P3-8), unchanged | orders |
| Return decisions | The groups of `GET /modules/returns/items` (`awaiting_decision`, damaged or unsellable lines) | returns |
| Recoverable in Problem Center | Open cases for which the server would accept `re_stow` (ProblemCenter.md). After `re_stow` the units are a stow obligation and leave this figure | units per variant |

Two current differences S1 must close: the per-location map read counts `pending` only and does not exclude the legacy inbound tasks; awaiting pack sums `pick_batches.total_units`, which is set when the batch is built.
Both are proven by a failing test before any change.

### Plan and permission boundaries

| Capability of P5-B | Basic, Core | Growth, Scale |
|---|---|---|
| Stock, physical map, stow, pick, pack, ship, receiving, return intake and decisions, their pages | unchanged | unchanged |
| Cancelled-order warning and bulk warning (shipping contract A3), problems of an order, existing alerts, account rows and notifications | unchanged | unchanged |
| S1, S2 live figures and their actions on the map (P4-2, P4-4) | not requested, not shown | yes |
| S3 consolidated Ops Console rows | no | yes |
| S4 cross-workflow information (Problem Center tools are Growth+, PLAN-ACCESS-01) | no | yes |

New P5-B surfaces need `overview.live_map` **and** the workflow's own capability and permission (stow: `warehouse.operations`, `wms:read`; returns: `returns.intake`, `returns:read`; S4: Problem Center access).
No prices, limits or roles change, and no new teaser is added.

### Contextual actions

| From | Action | Destination |
|---|---|---|
| Received here, Awaiting stow, unlocated stow | Open stow | `/warehouse/operations`; with exactly one task, `?warehouseFocus=stow&stowTaskId=` |
| Awaiting pack, units in packing | Open packing | `/warehouse/operations` |
| Packed, awaiting carrier | Open outbound | `/orders/outbound?state=ready_to_dispatch&period=all` |
| Cancelled orders awaiting pickup (C1) | Open outbound; with both kinds present, Awaiting handover and Partially dispatched | Whole orders: `state=ready_to_dispatch`; partly departed orders: `state=partially_dispatched`; both `period=all` |
| Console return row | Review returns | `/returns/items` |
| S4 line | Open Problem Center | `/warehouse/problem-center` |

An action is shown only to somebody who may open its destination. It navigates; it never claims, releases, reserves or decides.

### Cancellation visualization

- A cancelled order stays counted while a physical obligation is open (P3-7). No P5-B figure drops or hides it.
- The A3 warnings on Outbound stay on every plan and recording a departure is never blocked.
- **Amended by the owner 2026-12-29 (v1.39):** pulse only affected pallets or verified batch and parcel groupings; never the whole Ship zone for a localized cancellation; no invented physical assignment or new tracking; what is not supported goes to GH-1403. The rules below apply that order and replace the earlier "no cancellation mark".

| Rule | Decision |
|---|---|
| CV-1 | Affected means: packed and not departed (`AWAITING_HANDOVER_SQL`) **and** commercially cancelled (`ORDER_CANCELLED_SQL`, shipping contract A3). Warehouse or shipment status alone never decides cancellation |
| CV-2 | Membership: order to batch from `pick_batch_orders`; parcels from `pack_parcels` with `pack_parcel_departures`. A departed or discarded parcel is not affected. An order without parcel records is shown as an order in its batch; no parcel is made up |
| CV-3 | Where it shows: the "Awaiting pickup" panel lists the affected groupings (batch, order, parcels where recorded). Only those entries pulse; reduced motion stops the pulse (P5-11) |
| CV-4 | No Ship zone, station, aisle or location pulses or changes colour because of it. No Ops Console guidance |
| CV-5 | No pallet is drawn on the map: no record says where a packed parcel or batch stands. Map pallets are GH-1403 |
| CV-6 | The panel entries are Growth and Scale. The A3 warnings on Outbound stay on every plan. The only action opens Outbound; nothing is held, removed or adjusted |

Partial cancellations, removed or reduced lines and affected quantities are GH-1403: CV-1 covers whole cancelled orders only.

### Regression contract

| ID | Guarantee | Exact cases (setup, then expected) |
|---|---|---|
| B1 | Unlocated stow is counted once, at no location | a) one unlocated task of 5: whole-warehouse line 1 task, 5 units, no location figure. b) it gets a location: moves there, line gone, total still 5 |
| B2 | Same goods, one obligation | a) 5 received at a dock with a stow task of 5 there: stow 5, "received here" 5, no total of 10, Console counts 1 task. b) received without a task: "received here" only, no Console row |
| B3 | A figure equals its list | a) one `pending`, one `in_progress`, one `completed`, one legacy `inbound_stock` task without receipt line: figure and list both 2. b) batch of 10 with 8 picked: awaiting pack 8. c) 3 return groups, one with 2 lines: row says 3 |
| B4 | Unknown is never zero | a) stow read fails: no "0", map says unknown, Console shows no all-clear for it. b) returns read fails: same. c) one source fails: the others still show |
| B5 | Held stock is never available | a) blocked order short 2, eligible case holds 2: "2 units in Problem Center, not yet available"; order stays blocked; available, reserved and movements unchanged. b) ordinary quarantine case: nothing shown. c) after `re_stow`: line gone, one stow obligation. d) two orders short the same variant: the figure is per variant and not promised to each |
| B6 | One obligation, one row | a) several tasks: one stow row. b) last task done: row clears on refresh. c) no second Problem Center row and no new pack or ship row |
| B7 | Cancellation unchanged | a) packed cancelled order: still in awaiting pickup, Outbound warning and bulk warning as certified. b) departure after cancellation is recorded. c) CV: batch of 3 packed orders, 1 cancelled, 2 parcels: only that grouping is listed and pulses; no zone or station pulses; counts unchanged. d) one of its parcels departed: only the other is listed. e) no parcel records: order and batch, no parcel. f) reduced motion: still. g) Basic, Core: no entry, Outbound warning present. h) second shop sees nothing |
| B8 | Plan, role, tenant | a) Basic, Core: no new row, figure or request; workflow pages and A3 warnings work. b) Growth, Scale: shown. c) Growth to Core: gone on refresh, cached answers not shown. d) operator without permission or Problem Center access: no row, no line, no action. e) second shop sees none of the first |
| B9 | Source of truth unchanged | a) a decision made on the items page clears the row; no other write path. b) below-zero marks, count tasks and reconciliation alerts behave as before |
| B10 | Certified behaviour unchanged | P5-A (R1 to R21), Packages 1 to 4, UNIFIED-MAP-01: reuse evidence where source is unchanged, rerun only touched files; 500 racks not slower than accepted |

Layers: B1, B3, B5, B8 need disposable-database API tests through `createApp()`; B2, B4, B6, B7 need UI tests; B8 and the actions need a signed-in check on a paired runtime.

### Implementation sequence

1. S1: failing tests for both differences, correct the reads, then the figures (B1 to B4).
2. S2: actions (B8d). 3. S3: Console rows from the existing list reads (B4, B6, B8, B9).
4. S4: bounded read addition on the server (B5, B8). 5. S5: bounded read of the groupings, then the panel (B7, B8). 6. B10, Help and playbooks, owner acceptance.

### Implementation record (v1.40, S1 to S3 and dispatch groupings)

These are the implementer's readings of the rules above, for the certification reviewer. They are not owner decisions.

- **Slices.** The owner's implementation order (2026-12-29) puts the localized dispatch signals in S2, "only where existing data supports verified pallet, batch or parcel groupings". That is the S5 of v1.39, built with S2; CV-1 to CV-6 are unchanged. No pallet data exists, so no pallet signal is shown (GH-1403).
- **CV-1 and B7d.** When one parcel leaves, the order gets a departure time and falls outside `AWAITING_HANDOVER_SQL`, while B7d wants the other parcel listed. Reading: a cancelled order is listed while it is awaiting handover, or while it is partially shipped and a packed parcel of it has not left. The station's number does not change.
  **Corrected by C1 (v1.41); the earlier limit no longer applies.** The signal does not depend on the station's number: at 0 the map still draws no station, and the notice and its panel stand alone in the corner. The map does not move (V12).
  `cancelledPartlyDeparted` says how many affected orders have partly left. Outbound lists those under Partially dispatched and never under Awaiting handover, so the panel opens the list that holds them. Outbound's own filters and populations do not change (P3-3, P3-7).
- **Stow units** are what is still to place: quantity less placed and excepted. The count and the total include tasks without a location.
- **Awaiting pack and in packing** count per order line what was picked, at most what was ordered, less what was packed, and only for orders still in the batch.
- **Received here** carries "Open stow" only when that location has no "Awaiting stow" row, so one location never shows the action twice.
- **One stow list (C1, B3, B6).** Inbound, Warehouse Operations and the Ops Console read `GET /wms/stow-tasks` through one function in one shape (`pages/wms/stowTasks.ts`). Before, Inbound and Warehouse Operations kept different shapes under one query key, so each could read the other's answer wrongly: Inbound showed 0.
  Inbound's "Awaiting stow" now counts the units still to place, like the map and the Console; it counted whole tasks, with units already placed or excepted.
- **Ops Console.** Two rows from the lists the pages use. A failed read is named and no all-clear is shown; a refusal for the role shows nothing.
- **Map summary.** The unlocated line stands before the pipeline figures. On a phone the summary has a fixed height of 62 instead of 32, because the line was not visible at 32; it still never moves the map (V12).
- **Selection refinement: assigned to P6.** The owner's order names it without content, and no ratified text for it exists in this repository. Its content is the owner's to supply before P6 starts. Nothing in P5-B changes selection.

### Implementation record (v1.42, S4)

The implementer's readings, for the certification reviewer. They are not owner decisions.

- **One eligibility.** The figure asks the same code that decides `re_stow`: `evaluateProblemResolutionEligibility` for cases of cancelled and amended orders and returns, and the rules of `receiveHeldResolution.service.ts` for held Receive units, including whether Shopify can receive the credit. No second list of rules exists. `GET /wms/recoverable-shortages` runs in a database transaction that refuses writes and row locks.
- **Population.** Items for which an order has an active stock blocker, that are still short, and that have at least one eligible case. "Short" is what all waiting orders miss after available stock, as on the order. It is never reduced by the units in Problem Center.
- **Shared shortage (B5d).** One line per item in its own box under the blocked orders, never on an order. With several blocked orders it says that they share it.
- **Unknown.** An item the opening count has not reached: "Shortage unknown, not counted yet". A failed read: "Units in Problem Center: unknown". One answer checks at most 100 cases, oldest first; with more, the units are "At least" that number.
- **Access (B8).** `overview.live_map`, `wms:read` and Problem Center access, checked by the server. The read starts only when the blocked orders are open and one of them waits for stock. A refusal shows nothing, also when an earlier answer is in memory.
  **Correction C1 of S4 (2026-12-30), no rule changed:** a refusal lasts until a read succeeds; a failed read or a reopened panel does not end it. Figures count only when read since the panel opened, and the action needs such a read.
  When the first read fails, an owner or admin sees "unknown" without the action, and an operator sees nothing, because their access is not known.
- **Not the Problem Bin line of the order.** "In Problem Bin, may be usable" on an order (INV-01, every plan) counts units recorded in a Problem Bin, eligible or not. It is a different question and is unchanged; the two are never added.

### Deferred and GH-1403

Deferred: open receiving jobs on Overview; automatic recovery or re-promise from Problem Center stock; short-pick or recovery prediction; any change to the `warehouse.problem_center` registry entry or to lower-plan workflows.
GH-1403 keeps, unimplemented: the order-change lifecycle, full and partial cancellation before handover, affected parcels and quantities, dispatch reconciliation, grouped Ops Console dispatch guidance, the parcel pallet and cancellation warnings on the map (Growth and Scale), essential dispatch safety on every plan, and its upgrade teaser.

## MAP-05 P6-A: bench, selection and search destination (ratified by the owner, 2026-12-30)

The owner's P6-A order and the owner's refinements of the bench, the racks and the cardboard colour the same day. Where this differs from a section above, it wins. **Certified with C1 to C3 as recorded by the owner on 2026-12-30 (60 fingerprints matched) and frozen (v1.47).**

| ID | Rule | Replaces |
|---|---|---|
| P6-1 | Pack is an open ecommerce bench. Unfolded cartons stand on their long side in a holder on the rear edge, thin edges towards the packer, without gaps, in a few sizes; the holder reaches a little over that edge. A small label printer and a compact screen on a slim, adjustable post stand at the two ends of the front edge. The middle stays free | The table with only a screen (MAP-01 final refinement, C1) |
| P6-2 | The bench is a drawing: no quantity, activity, consumption or location. The recorded footprint is unchanged. Other stations keep their shape | |
| P6-3 | On inspection maps a selection is shown by contrast: it keeps its colours, marks, pulse and name, and the rest steps back. No outline | Ink edge of VC10; "may gently dim" of H03 |
| P6-4 | Problems elsewhere stay at full strength. **C1:** also the red mark of a rack that is made see-through for the selection, of one level of it, and of a rack that a search or filter dims; only its geometry steps back. Deselecting restores everything. The camera never moves; **C3:** also not when a search shows what a filter or layer hid, in the fitted view or in one chosen by hand. Zoom, pan and Reset work as before | |
| P6-5 | Keyboard focus has its own ring, also on the selected location. A press draws none | |
| P6-6 | A location found by Global Search opens Overview with exactly that location selected. **C1:** a level is shown on its rack, and what draws them is shown again where a filter or layer hides it; other filters stay. A location without a place on the map opens its details, which state the placement; nothing is drawn or dimmed for it, and no other page opens by itself. **C2:** the same holds for an inactive location, and such a link changes no layer or filter. **C3:** a level is shown on a shelf as on a rack, with the layer of that parent. Plan and role requirements are unchanged. Links to Floor Planning keep working | Floor Planning as the destination (MI-D21) |
| P6-7 | The top level of a rack is a flat surface. The uprights end at that shelf; nothing reaches above it. The number of levels, their addresses and where they answer a press are unchanged | Uprights that rose above the top shelf; "never above the rack" of VC14 for a bin on the top level, which now stands on that surface |
| P6-8 | Cartons and the bins of recorded stock have the brown of real cardboard, the same in light and dark, wherever the map draws them, also at Receive and Ship. The colour carries no meaning, and a bin still says only that stock is recorded | The theme colours of the bin (VC14) |
| P6-9 | **C1:** blue, work in progress, reaches at least 3:1 against the map floor and shelves in both themes. It stays still (P5-9) | The light value of `--space-azure` |

Readings of the implementer, for the reviewer. They are not owner decisions.

- **Which maps.** The rule sits in the shared inspection mode (H05), so Floor Planning's read-only map follows it. Screens that guide a task, and a destination in the Replacement Finder, keep their marks.
- **Exact level and aisle.** The other levels of the rack step back. A selected aisle has a stronger floor, and what stands in it stays bright.
- **Stages beside the floor** (Order Pool, Awaiting pickup, Shipped) are not locations: they neither dim for a selected location nor lose their own selection mark.
- **No new boxes at Receive and Ship.** They show a bin only for recorded stock. The blocks of the stages beside the floor keep their status colours; whether they become brown too is the owner's to decide.
- **Carton holder.** It overhangs the recorded footprint by at most 18 cm in the drawing only. Spacing, warnings and clicks use the footprint.
- **Placement wording (C1).** "Not placed on the map", "Inactive, not placed on the map", and "Inactive, not shown on the map" for a location with a saved place and for a level. **C2:** an inactive location is never drawn, not even faded (M2). A level has the place of its rack; nothing else inherits one. An active location on the map says nothing.
- **Shelves with levels (C3).** A shelf whose levels are active locations of their own is drawn standing, with the existing rack drawing, on every isometric map. It stays in the "Floor & grid" layer. Any other shelf is floor space as before.
- **Fitted view (C3).** It is measured on the whole layout, not on what the filters leave, so changing a filter by hand does not move the camera either.
- **Unknown code (C1).** A link to a code that the layout does not hold still selects nothing: there are no details to show.

## MAP-05 P6-B: carrier cutoff, UPH and Operations Pulse (ordered by the owner, 2026-12-30)

The owner's P6-B order, with the owner's clarification the same day that Warehouse Analytics and the Floor Display belong to the same audit. Where this differs from a section above, it wins. **Independently certified and frozen through C4 under v1.51, as recorded by the owner.**

**Frozen:** P5-A, P5-B, P6-A with C1 to C3, and Canonical Address S1 to S4. The owner records P6-A with C1 to C3 as independently certified, 60 fingerprints matched.

| ID | Rule |
|---|---|
| PB-1 | One daily carrier cutoff per shop, in the shop's own time (`shop_operational_settings.daily_cpt_local`). It is set only in Settings, Carriers. An owner or admin sets it, from Core. The server checks plan and role separately |
| PB-2 | The cutoff is upcoming, passed, not set, or unknown. Unknown covers a missing or invalid timezone; no other timezone is assumed. All surfaces take the state from one reader (`readCarrierCutoff`) |
| PB-3 | The Ship zone shows the countdown, the units still to pack and the packed orders awaiting the carrier as separate facts, each for the whole warehouse. Nothing says that an order belongs to a pickup. From Core, an owner or admin can open Carrier Settings there; the live countdown on Overview is Growth and above |
| PB-4 | No required UPH and no on-track, at-risk or behind judgement is shown anywhere. The fields stay in the API as null. Measured UPH stays |
| PB-5 | Pick progress compares units picked with units to pick, of batches being picked only |
| PB-6 | The Pulse uses one tile form with the unit in each label. Zero is shown only when known. A figure that is unavailable, not in the plan, not permitted or out of date is named as such, and its group is then not "Clear" |
| PB-7 | Shipped today counts departures in the shop's day, from the same population on Overview, Warehouse Analytics and the Floor Display. The display's progress bar counts orders packed in LaSyncro only |
| PB-8 | Carrier Settings has two equal columns on desktop, dispatch and carrier connections, and the page itself does not scroll. On a phone they stack with one scroll |

### Correction C1 (owner decisions, 2026-12-30, v1.48)

Where this differs from the table above, it wins. **Implemented locally, not independently certified.**

| ID | Rule |
|---|---|
| PB-2 | Overview, Warehouse Analytics, the Floor Display and Order Detail take the cutoff from one calculation. A cutoff in the hour that repeats in autumn passes at its first occurrence and stays passed. A cutoff in the hour that is skipped in spring falls on the first valid moment after it. The shop day is 23, 24 or 25 hours accordingly. With a missing or invalid timezone, and for a fixed offset such as "+02:00", the cutoff and today's figures are unknown; nothing uses the UTC day in their place |
| PB-6 | A confirmed zero, outstanding work, figures from before a failed refresh, unknown, not in the plan and refused by the server are told apart. A figure that an answer leaves out is unknown, never zero. After a refusal, figures stay hidden until a read succeeds, also when a read in between fails |
| PB-7 | The display's progress counts packed orders only: departed today, against departed today plus awaiting handover. Orders being picked or packed are in neither. A partly departed order counts once, as departed. Warehouse Analytics shows orders fulfilled today for all sales channels and, beside it in the Pace card, orders departed today from LaSyncro. This replaces the U-rule of GH-1231 that kept LaSyncro departures off that page; the derived remainder stays off it |

### Correction C2 (owner brief, 2026-12-30, v1.49): one shop timezone

Where this differs from C1, it wins. **Independently certified and frozen through C4 under v1.51, as recorded by the owner.** The owner ratified on 2026-12-30 that 0301 may remove NOT NULL and the UTC default from `shops.timezone`, and nothing else.

| ID | Rule |
|---|---|
| TZ-1 | `shops.timezone` is empty until a timezone is known; nothing puts UTC there on its own. UTC that Shopify's setting may or may not have supplied is emptied by migration 0301 and the merchant is asked. A merchant's own choice, UTC included, is kept, also at reconnect and reinstall |
| TZ-2 | `resolveShopTimezone` in `shopClock.service.ts` decides what is a timezone, for Shopify and for Settings: a place such as Europe/Stockholm, or UTC. Older names become their current names. Abbreviations and offsets are refused |
| TZ-3 | Days, weeks and months are moments worked out by the Shop Clock. SQL compares moments and never works out the shop's day |
| TZ-4 | Without a timezone, the cutoff, today's figures, today's revenue and the week and month of Outbound are unknown, never zero. "All time" and all warehouse work continue. An export of a period is refused with its reason; other exports carry UTC times in columns that end in `_utc` |
| TZ-5 | Overview adds up the sales themselves between moments of the Shop Clock, so its revenue is right at once after any change of timezone (install, reconnect, reinstall, Settings), without a recalculation (C3, v1.50). The stored daily rows use the same moments; a change in Settings moves them in the same step, another change moves them with the next projection. Without a timezone they are kept by UTC day and Overview says unknown. A day is rounded to two decimals after it is added up, and the difference is that of the two rounded amounts; a sale counts once, and is at risk by its current risk snapshot only (C4, v1.51) |
| TZ-6 | To do has one row, "Set your shop timezone", for owners and admins on all four plans. It opens Settings, Localization, and goes when a timezone is saved. It is read once, not polled |

**Why PB-4.** The old figure multiplied open orders by units per order line, counted work already picked or packed, divided by everyone on the schedule rather than pickers, and was compared with a rate of picking only. A correct figure needs decisions on which work and which people count; that is not in this package.

## Implementation and verification boundaries

Risk tier: HIGH — inventory truth presentation and commercial authorization. This section records the lead's proposed verification approach, not completed tests or additional owner-ratified product decisions. For this contract stage, the owner-authorized isolated worktree is verified at the audit baseline. Before implementation, recheck branch/HEAD, reconcile any later source delta, and persist this contract in the repository. Do not modify the historical WIP worktrees to accomplish this.

Required regression coverage must trace to the W1–W6 IDs and include:

- Sole dashboard map in Overview; Orders/Inventory map UI and obsolete requests removed without loss of required navigation or unrelated page functionality.
- Signed positive, zero, negative and missing inventory facts; correct available/reserved and variant detail; parent aggregation without duplication; distinct confirmed empty, unknown, stale and discrepancy states. Normal fully reserved stock is not automatically an exception.
- Accurate spatial attribution, unit/order/batch/task semantics, no individual picker tracking or idle picker map highlighting; truthful operational and exception states; non-spatial exceptions accessible without fabricated positions; resolved indicators clear on authoritative refresh.
- One map with three independent layers, all shown by default (VC20; before: four mutually exclusive perspectives); neutral unaffected locations, meaningful indicators, hover, persistent inspection, contextual actions, keyboard/touch access and no unapproved legacy presentation.
- Consolidated commercial access with existing purchased rights preserved; server-side permissions and tenant boundaries; denied, new, partial/no-layout, loading, stale, partial failure and recovery states; no redundant polling.
- Preserve Floor Planning, Pick, Stow, Free Scan, Replacement Finder, warehouse display, batch detail and other shared consumers of the canonical map. Reuse accepted unchanged evidence; target affected neighbours rather than recertifying all operational maps.

Use targeted UI/contract regression tests and relevant existing backend integration evidence; add or extend real backend/authorization tests where the changed boundary requires them. Use the disposable test DB harness when required. Real browser acceptance across the combinations of the three layers (VC20), including no-layout and failure/recovery behavior, is required; exact acceptance environment and test selection must be grounded in the implementation contract. No production mutations or deployment without owner authorization.

## Open engineering questions (not open product workshops)

- Exact migration of `orders.live_map` and `inventory.live_map` entitlement ownership and route/permission compatibility; verify current tiers and preserve legitimately purchased capabilities. No automatic broadening or narrowing of access.
- Map removal effects on non-map Orders/Inventory screen content, routing and commercial behavior. Do not delete unrelated content simply because it shares a route with a map.
- Exact source-to-resolution disposition matrix, data availability for the approved layers, and reusable evidence attribution. Where a desired indicator lacks authoritative data, report the gap; do not invent facts or silently expand scope.
- The historical local-main sync blocker (58 WIP paths, 981 incoming paths, 22 overlaps) remains historical context. For this issue the owner authorized the isolated `SynchroFlow-launch-readiness` worktree on `feat/launch-readiness`; its verified HEAD and `origin/main` both resolve to `a727f02d662f4adac5387de0cb51cdf99b8e7295`. This resolves the audit/contract baseline in this worktree only. It grants no sync, cleanup or release authority in the historical WIP worktrees.

## Documentation maintenance

At adoption, link this contract from the existing Overview live-map and module UX playbooks, marking conflicting historical dashboard-map instructions as superseded without rewriting unrelated operational contracts. Use this contract as the source of truth for map-specific behavior in future work. Maintain stable resolution IDs and a concise amendment record with owner approval, rationale, changed IDs and affected regression evidence.
## MAP-05 P6-C: final frontend corrections (ratified by the owner, 2026-12-30)

Recorded from the owner's P6-C regression contract brief. P6-B stays certified and frozen. Frontend only: no backend change, migration or new dependency; no change to inventory or operational authority. GH-1396 and unrelated work stay untouched. Regression rules: P6C-* in the [regression contract](overview-isometric-map-regression-contract.md). Independently certified through correction C1. MAP-05 P1–P6 is frozen for implementation. Consolidated acceptance remains open in the milestone ledger.

| ID | Owner decision |
|---|---|
| C1 | A link that carries only a valid constraint opens Order Flow's Blocked workspace. The destination is kept while data loads and the matching group is shown when it is there. Empty results and URL changes on the same page are handled, and the merchant can still switch workspace by hand. 375 px, 1211 px and desktop |
| C2 | No coach appears before saved preferences are known, a dismissed one never returns, and only one eligible coach shows after reload or progression. Order Flow, Warehouse Operations and Suppliers, reusing the existing Overview loading guard |
| C3 | The logo matches the theme in light, dark and system modes, on first paint, reload and theme change, on desktop and mobile, from the existing theme authority and brand assets |
| C4 | Cmd+Shift+O (macOS) or Ctrl+Shift+O (Windows, Linux) opens and closes the Ops Console; Cmd/Ctrl+Shift+B does the same for the Sidenav, through the existing handlers. Cmd/Ctrl+K stays Global Search. Focus restoration and responsive behaviour stay. No action while typing, scanning, in an active modal or on key repeat. Existing keyboard code, tooltips and tokens; hints name the platform's keys, none on touch-only devices, no permanent label in the header. A browser that keeps a chord is reported as a limit; no other chord is chosen without the owner |
| C5 | Order Flow has one metric grid and no repeated totals. Stock uses view tabs, search and sortable headings for Item, Stock and Next step. Linked filters remain removable chips. URL state, page reset, plan gates, responsive behaviour and the difference between counted zero and unverified stock stay. The 2026-12-31 owner decision retires the earlier Filter and Sort menus. See the modules UX playbook |



| Version | Date | Decision |
|---|---|---|
| 1.0 | 2026-12-14 | W1–W6 product decisions ratified; 64 resolutions recorded. Implementation and release pending. |
| 1.1 | 2026-12-24 | MAP-VISUAL-01 ratified, V01–V10 in the owner's original wording. Evidence and open findings: [milestone ledger](../evidence/launch-readiness/l2/milestone-ledger.md), "Release C: MAP-01 warehouse map". |
| 1.2 | 2026-12-25 | MAP-01 hover and selection, and the final refinement, ratified. |
| 1.3 | 2026-12-25 | MAP-01 owner acceptance corrections C1–C10 ratified. |
| 1.4 | 2026-12-25 | MAP-01 final owner refinement F01–F06 ratified, with the shared legend. F01 replaces the last sentence of C2; F03 replaces the scrolling list of C6. |
| 1.5 | 2026-12-25 | VISUAL-SEMANTICS-01 requirements VS01–VS10 ratified, prototype only. A design and its production implementation await the owner. |
| 1.6 | 2026-12-25 | The owner approved the prototype and authorized the implementation. It replaces the marks of F02, the stock colours and the wash on search results. |
| 1.7 | 2026-12-25 | Decluttering corrections VC01–VC06. Racks stay open in every state, outlines have no fill, and Overview has three views with one layer each. |
| 1.8 | 2026-12-25 | Visual corrections VC07–VC12. Racks are three uprights and thin shelves, work colours the shelf instead of outlining the rack, and rack stock stands on top of its rack. |
| 1.9 | 2026-12-25 | Corrections VC13 and VC14. One coloured surface per address, and an open-front picking bin on a shelf instead of the parcel. |
| 1.10 | 2026-12-25 | VC15, contextual names of PICK locations, and the exception to VC14: stock of a rack with coded levels is a sign on its frame. |
| 1.11 | 2026-12-25 | VC16–VC18. Work of a rack is a highlight on the ground, with a brief pulse for new obligations; names stand in free space; the legend explains stock. |
| 1.12 | 2026-12-25 | VC19. Faster name placement, no summary row on Overview, and a larger, centred first view with the stages along the far edges of the floor. |
| 1.13 | 2026-12-25 | VC20 and VC21 with the owner's refinements. One Overview map with three layers in the legend instead of three views; the map fills the window; blocked orders, the Order Pool and details share one corner. |
| 1.14 | 2026-12-25 | Certification corrections B2 and B3: no received quantity without a recorded location, and one population for the number and the list of blocked orders. Obsolete wording about exclusive perspectives removed. |
| 1.15 | 2026-12-25 | B3: blocked orders are counted once each, a full answer gives a minimum, and an unknown total is said to be unavailable. |
| 1.16 | 2026-12-25 | MAP-05 rack access space ratified as a concept. Audit first; nothing implemented. |
| 1.17 | 2026-12-25 | MAP-02 Package 4 corrections C1 to C6. Constrained isometric navigation recorded for Package 5; nothing of it implemented. |
| 1.18 | 2026-12-25 | MAP-02 Package 4 certified locally by the owner. Package 5: the accepted rules M01 and M03 recorded here for the first time, and limits N1 to N5 proposed. Tests only; nothing implemented. |
| 1.19 | 2026-12-26 | MAP-02 Package 5: M01, M03 and the limits N1 to N5 ratified by the owner and implemented. Owner acceptance open. |
| 1.20 | 2026-12-26 | MAP-02 Package 5 correction: align and distribute on rows, columns and linked groups (03.4a to 03.4f). Owner acceptance open. |
| 1.21 | 2026-12-26 | MAP-02 Package 5 final corrections: messages that leave by themselves and adaptive names in the 2D plan (13.1 to 13.12). Owner accepted the smart alignment. |
| 1.22 | 2026-12-29 | MAP-05 Package 2, ratified by the owner: filter after a marquee, linked racks move with their aisle, exact gaps, staggered rows (extends 03.4b), and drops without room go back instead of elsewhere (extends 03.2d). Requirements P2-1 to P2-6 and their state are in the milestone ledger. Aisle linking (P2-2a) is open. |
| 1.23 | 2026-12-29 | MAP-05 Package 2, slice 2: spatial grouping separate from location identity ratified (option B); drops are moved by the small snap distance at most. The storage for grouping is a proposal awaiting approval. |
| 1.24 | 2026-12-29 | MAP-05 Package 2, slice 3: the owner ratified the storage for spatial grouping. S3-1 to S3-5 added. Deleting an aisle leaves its grouped racks on their own, and no PostgreSQL 15 syntax is needed. |
| 1.25 | 2026-12-29 | Deletion rule and three named states ratified by the owner. After independent review: rollback locks before it checks (S3-4), S3-6 and S3-7 added. |
| 1.26 | 2026-12-29 | MAP-05 Package 2 recorded as independently certified at 1.25 and frozen. Package 3, station destinations P3-1 to P3-6, ratified by the owner. |
| 1.27 | 2026-12-29 | Package 3 corrections P3-7 (one population, physical against commercial truth) and P3-8 (merchant-local day). Package 4 acceptance and Package 6 deferral recorded; dispatch protection consolidated into GH-1403. |
| 1.28 | 2026-12-29 | Package 3 recorded as independently certified at 1.27; signed-in and visual acceptance open. Cancellation warning correction per shipping contract A3. |
| 1.29 | 2026-12-29 | Cancellation warning correction recorded as independently certified; Package 3 and its corrections frozen. Package 4, shared map access P4-1 to P4-6, ratified by the owner. |
| 1.30 | 2026-12-29 | Package 4 recorded as independently certified. UNIFIED-MAP-01, Overview as the one warehouse map (U-1 to U-8), ratified by the owner with the label printing addendum; reversible prototype awaiting acceptance. |
| 1.31 | 2026-12-29 | Canonical warehouse address (CA-1 to CA-12) ratified by the owner. Slice 1, resolution and scanning, implemented; supersedes MI-D25. Migration 0299 authorized for the later label slice only. |
| 1.32 | 2026-12-29 | Slice 1 recorded as independently certified by the owner and frozen. Slice 2, label generation and label state (CA-1, CA-2, CA-9 to CA-11), implemented; not certified. Supersedes the SCAN line and encoded override of MI-D24 and UX-C04. |
| 1.33 | 2026-12-29 | Slice 2 recorded as independently certified by the owner and frozen. Slice 3, location lifecycle and maps (CA-12), implemented; not certified. An inactive location is on no map and takes no space, which supersedes the hollow mark of 10.15, the faded drawing on the isometric map, and "inactive takes space" in MAP-02 05.8. |
| 1.34 | 2026-12-29 | Slice 3 with correction C1 recorded as independently certified by the owner and frozen. Slice 4, the Locations & labels window (W1 to W4), implemented; not certified. Extends the print window of U-5; supersedes the "Scan <code>" line of MI-D23 and MI-D25 and the inline label panel of Floor Planning. |
| 1.35 | 2026-12-29 | Slice 4 with correction C1 recorded as independently certified by the owner and frozen. MAP-05 Package 5, rack access space and operational visualization (P5-1 to P5-12), ratified by the owner. Amends 03.5 and, for pulses, VC16. |
| 1.36 | 2026-12-29 | MAP-05 Package 5, visual refinement ratified by the owner (P5-13 to P5-16): quiet aisle lines, one line where outlines meet, a still line for work hidden behind racks, movement on Overview only, access space beside the dimensions. Correction C2 after independent review clarifies P5-6, P5-14 and P5-16; no rule changed. |
| 1.37 | 2026-12-29 | MAP-05 Package 5, R19 simplified, ratified by the owner: P5-14 has no numerical visibility limit any more. The still line is there whenever visibility of the access space is uncertain. |
| 1.38 | 2026-12-29 | P5-A certification recorded. MAP-05 P5-B regression contract: S1 to S4 and the Growth/Scale boundary for new consolidated obligations and cross-workflow information ratified by the owner; B1 to B10 locked. Nothing implemented. |
| 1.39 | 2026-12-29 | P5-B dispatch visualization amended by the owner: only affected pallets or verified batch and parcel groupings pulse, never the Ship zone; unsupported capabilities go to GH-1403. Recorded as S5 and CV-1 to CV-6, which show panel entries and no map pallet. Nothing implemented. |
| 1.40 | 2026-12-29 | P5-B S1 to S3 and the dispatch groupings implemented locally, not independently certified; readings recorded for CV-1 with B7d. Selection refinement assigned to P6, content open. S4 not started. |
| 1.41 | 2026-12-30 | P5-B correction C1: signals of a partly departed cancelled order stand without the station's number and open the Outbound list that holds them; one stow list in one shape for Inbound, Warehouse Operations and the Ops Console. Not independently certified. |
| 1.42 | 2026-12-30 | P5-B S1 to S3 and dispatch groupings with C1 certified. S4 adds recoverable units beside unchanged shortages for Growth and Scale. The owner records S4 with C1 as independently certified, 40 fingerprints matched. P5-A and P5-B frozen. |
| 1.43 | 2026-12-30 | MAP-05 P6-A ratified by the owner: ecommerce packing bench, flat rack tops, cardboard brown in both themes, selection by contrast without an outline, Global Search opens locations on Overview. Implemented locally, not independently certified. |
| 1.44 | 2026-12-30 | MAP-05 P6-A correction C1: red marks keep full strength on faded racks and levels; search shows the exact level with its rack, and states the placement of a location that is not on the map instead of opening Floor Planning; blue is darker in the light theme. Not independently certified. |
| 1.45 | 2026-12-30 | MAP-05 P6-A correction C2, against CA-12: the placement text no longer says that an inactive location is on the map, and a link to a location that is not drawn leaves layers and filters as they were set. No rule of CA-12 changed. Not independently certified. |
| 1.46 | 2026-12-30 | MAP-05 P6-A correction C3: an exact level is drawn on a shelf as on a rack, with the layer it needs, and showing hidden geometry never moves the camera. Not independently certified. |
| 1.47 | 2026-12-30 | The owner records P6-A with C1 to C3 as independently certified, 60 fingerprints matched, and freezes it. MAP-05 P6-B: PB-1 to PB-8, carrier cutoff, UPH, Pulse and Carrier Settings. Implemented locally, not independently certified. |
| 1.48 | 2026-12-30 | MAP-05 P6-B correction C1: PB-2, PB-6 and PB-7 made exact by owner decision (clock changes, invalid timezone, refusals, packed orders only, LaSyncro departures in Pace). Implemented locally, not independently certified. |
| 1.49 | 2026-12-30 | MAP-05 P6-B correction C2: TZ-1 to TZ-6, one shop timezone. Migration 0301 with an exception pinned to `shops.timezone` in the reconnect security guard. Implemented locally, not independently certified. |
| 1.50 | 2026-12-30 | MAP-05 P6-B correction C3, TZ-5: Overview's revenue comes from the sales, and the Shop Clock alone decides the day of a sale. No migration. Implemented locally, not independently certified. |
| 1.51 | 2026-12-30 | MAP-05 P6-B correction C4, TZ-5: rounding by day, and each sale counted once whatever its number of risk snapshots. No migration. The owner records independent certification of P6-B through C4 and freezes implementation. |
| 1.52 | 2026-12-30 | MAP-05 P6-C: C1 to C5 ratified by the owner (constraint links, saved-state coaches, theme logo, keyboard shortcuts, shared controls). Independently certified through correction C1. Implementation frozen |

## Ratified amendment — 2026-12-14

- **W1.7:** Retire Orders Overview. Make Order Flow the
  default FT2 Orders landing page. Retain only Order Flow
  and Outbound as visible Orders tabs. Preserve essential
  non-map functionality in existing appropriate surfaces,
  legacy route compatibility and FT1 lifecycle behavior.

Owner-approved. This supplements the original 64 resolutions.

## Locked L1 follow-up — Global Reports access

Owner directive, 2026-12-14.

Provide a persistent TopNav Reports launcher, accessible
across authenticated application screens, analogous to
the global Free Scan launcher.

Reuse the canonical report registry, export components,
commercial entitlements and authorization boundaries.

Execute during TopNav consolidation. Outside the active
isometric map implementation scope.

## Ratified dispositions at certification — 2026-12-14

Owner-ratified at Attempt 2N. These record decisions; they grant no release or enablement authority (CERT-01).

1. **W1.8 — DEFERRED.** Inventory Intelligence and the existing Inventory landing behavior are retained unchanged.
2. **Billing and upgrade navigation reloads — DEFERRED to L2** authentication and lifecycle verification. Affected: `UpgradePrompt` (×6) and `PostTrialInterstitial` (×2) `window.location.href` → `/settings/billing`; `AddSeatsModal` anchor → `/settings/billing`; `BillingSettings` "Connect Shopify" anchors (×2) → `/settings/connections`. Unchanged in this initiative.
3. **`ProblemCenterPage.shortage-entry-1337` intermittent failure** — accepted as documented unresolved flakiness; reopen if reproduced.
4. **17 frontend TypeScript diagnostics** — accepted baseline; no new diagnostic permitted.
5. **Disabled modules and unmounted pages** — excluded from this initiative: CashFlow and Finances (FT2 routes disabled); `FulfillmentQueuePage`, `ReleaseQueuePage` and `BlockedOrdersPage` (no importers).

## MAP-05 final owner acceptance correction (2026-12-31)

Ratified by the owner. Supersedes the earlier setup banner, map footer idle text and floating warehouse chip on Overview. Owner visual acceptance is pending.

- **Setup toolbar:** three equal steps on one line (Shopify location, Warehouse map, Opening stock), no descriptions or repeated heading. The first incomplete step is one orange button with an arrow, using the existing destination; with no destination for this person it is not a button. Completed steps have a green border and check; pending steps are neutral. Completion comes from readiness in any order. The toolbar is absent once all three are complete. The spotlight coach is unchanged. The empty-floor card is unchanged.
- **Footer:** one bordered container with "Locations & labels" (neutral) and "Edit floor map" (orange outline), same permissions and routes. "No active batches" is not shown; active-batch progress still is.
- **Header and map:** the header reads "Warehouse"; the floating warehouse chip is not shown; the search placeholder is "Find product or SKU" (barcode search unchanged); the legend is tighter with the same behaviour and 24px rows. The Operations panel is unchanged.
- **Deferred:** showing the Shopify location's name. Only its ID is stored; the name comes from a live Shopify call restricted to `wms:settings:write`. It needs stored data or a new read path, so it is not part of Release D.

## MAP-05 acceptance correction C2 (2026-12-31)

Owner decisions; visual acceptance pending. Supersedes the setup toolbar and footer-adjacent step guidance in the correction above, and any earlier orange setup CTA.

- Overview shows no setup toolbar or step list. The empty-floor card keeps one title and action. The Ops Console is the only step list.
- Ops Console rows are the control: whole row, hover, trailing chevron. First-entry rows read "Choose Shopify location", "Map warehouse", "Count opening stock" with no description; a count still shows permission or progress. Pending and completed rows have no action. No "Setup complete" line. Outside first entry, later setup rows stay actionable.
- Map legend: upper left, for what is drawn; layer entries are also toggles (see below). "Show labels" and the plan offer are in Filter; "Clear filters" restores hidden layers.
- Persistent map chips, "Shipped today" and the chip state rules: see below.

## MAP-05 chips and legend toggles (2026-12-31)

Implemented; acceptance pending. "Blocked orders", "Order Pool · X ready" and "Shipped today · X orders" stay at zero with neutral styling. A failed read says Unavailable or "· last loaded"; a refused read withholds the chip; a missing shop timezone says "Shipped today · Unavailable" and links nowhere; the Pulse row "Set shop timezone" is the one setup action (UX-COMPLIANCE-02, 2026-12-31; replaces the chip's "Set timezone" shortcut). Departure definition unchanged. Cancelled pickups stay conditional. Legend entries with a layer are toggles sharing the Filter menu's state; problem entries are not.

## Station geometry refinements

Approved 2026-12-31; implemented in Release D the same day on the owner's instruction:

- Returns: two supply bins aligned along one short side.
- Packing: full-width rear carton holder with thin assorted cartons and a restrained rear overhang.
- Pick: proportionate brown cardboard stock symbols, independent of physical storage geometry.

## Shelf count editing (2026-12-31)

The shelf count shows Save and Revert beside the input only while modified, in a reserved space. "Saved" appears only after the save succeeds. Leaving the field, the inspector, the selection or the editor saves a valid modified number through the existing save; an invalid number is not saved and the person is told so. A save that fails after the inspector has closed is reported on the canvas.

Stock marks are closed cardboard cartons (replacing the open plastic bin); they still show no quantity. Supply bins and sheets are equipment, never stock or activity.

## Stock layer independence (2026-12-31)

"Stock recorded" shows or hides the cardboard symbols only. Shelves of every count, their unconfirmed and discrepancy marks, the discrepancy legend entry, the unknown-stock count, chips and camera do not follow it. A stock discrepancy is a problem: no layer hides it. This supersedes earlier statements that a discrepancy belongs to the stock layer.

## Map hover card (2026-12-31)

The pinned card lists discrepancies first and, where the full inspector is available, shows at most three products (more only when more are discrepancies and there is room), then "+ X more products" and "View all products". The hover preview (owner blocker, 2026-12-31) never scrolls: the three totals sit in one row, discrepancy products are always listed, other products fill the room the map has, the rest is "+ X more", and the card moves up to stay on the map. Clicking opens the inspector. The corner card and pinned cards on canvases without the inspector are unchanged.

## Inventory state words (MAP-05)

Owner-ratified semantic register, 2026-12-31. Applies to every map surface and supersedes "Unknown", "Stock unconfirmed", "Confirmed empty", "Physically empty" and "Phantom stock" on them.

| State the data proves | Words |
|---|---|
| The opening count lists the location as not counted | Not counted |
| No stock record, not proven uncounted | No stock record |
| Recorded zero | 0 units |
| Recorded below zero, also when a total nets it out | Stock discrepancy |
| Request still running | Loading… |
| Request failed, or the value is not available to this person | Unavailable |
| Read succeeded but did not check every case | Not all cases checked; known quantities stay, as "At least N" |
| Earlier answer shown after a failed refresh | last loaded |

- "Not counted" is shown only when the person may read the opening count; otherwise "No stock record".
- Offer a count only through an existing task or route this person may use. No per-location start action.
- A missing timezone reads "Unavailable" for every role; owners and admins set it from the Pulse row (UX-COMPLIANCE-02).
- No explanatory sentence repeats what a label, chip or action already says. The location panel shows the warehouse name, not its code.
- "Action required" and "Needs attention" are unchanged.
- Activity: "None recorded" or "No estimate" when the data answers none; "Unavailable" when it cannot be read; a restricted fact is not shown.
- Every map card and inspector shows quantities with units. A sum that leaves out locations without a record says "recorded", so it is never read as zero stock.
- "No recent activity" only when a read confirms it; the Overview map has no such read today.
- Full location addresses are kept; only the warehouse code above the panel title became the warehouse name.

## Map footer chips (2026-12-31)

Owner direction; supersedes the chips' place on the map canvas. The three operational chips, and the cancelled-pickup chip when it applies, stand left in the map footer; "Locations & labels" and "Edit floor map" stand right. Counts, colours, permissions, wording and destinations are unchanged. An open chip shows its list or action above itself. The footer keeps one row where there is room and wraps without clipping or sideways scroll otherwise. The shared renderer and camera are unchanged.

## Order Pool is a footer chip only (2026-12-31)

Owner direction; supersedes every earlier rule that draws the Order Pool as an object on the map, with a label or a count badge. The Order Pool is a queue, not a place in the warehouse: its footer chip and the list the chip opens are all there is of it, and no floor space is held for it. Its count, colour, layer switch, permissions and destination are unchanged.

The space once held for the other stages is released too: see the next section.

## No stage of the order work is on the map (2026-12-31)

Owner decision; supersedes V12 and every earlier rule that draws Blocked, Order Pool, Awaiting pickup or Shipped today on or beside the floor, holds floor space for them, or gives them a card on the map.

| Rule | |
|---|---|
| Camera | The first view fits the physical warehouse alone: the floor when it has dimensions, else what stands on it. |
| Stability | A count changing, from or to zero, does not move or resize the map. No space is held, so there is nothing to appear. |
| Footer | Each stage is a chip with its words; its list or its way on opens above it. |
| Awaiting pickup | "N awaiting pickup" when some are; "M cancelled awaiting pickup" when only cancelled ones are; both as "N awaiting pickup · M cancelled". No chip when neither is. |

Counts, permissions, plan gates, the "In progress" and "Action required" switches and the destinations are unchanged. Location work marks, location cards and the inspector are unchanged.

## Certification findings corrected (2026-12-31)

- **One pickup chip, overlap stated** (owner-approved, 2026-12-31). `packedNotShipped` counts whole packed orders, cancelled ones included (B7a). The cancelled total adds partly dispatched orders, and `cancelledPartlyDeparted` counts those. Words: "N awaiting pickup · M of them cancelled · K more cancelled, partly dispatched", `M = total − K`; without whole orders, "K cancelled, partly dispatched". Where the server does not give `K`, or `M > N`, the chip says "check cancelled orders" without an overlap count. It opens the list of affected orders. Supersedes "N awaiting pickup · M cancelled".
- **A zero that could not be refreshed stays**, with "last loaded".
- **Last loaded in the inspector.** After a failed stock refresh the location inspector says "Stock · last loaded".
- **Never read is not zero.** When live activity has not been read and the request failed, the chip says "Awaiting pickup · Unavailable".
- **Keyboard.** A chip that opens a list states `aria-expanded`; one that leads elsewhere does not; an unavailable chip is neither (UX-COMPLIANCE-02). Its list follows it in tab order and is not modal: the map and legend stay usable. Escape closes it; focus that was in the list returns to the chip.
- **Last loaded.** After a failed stock refresh, a location without a record says "Last loaded" like the locations with one.
