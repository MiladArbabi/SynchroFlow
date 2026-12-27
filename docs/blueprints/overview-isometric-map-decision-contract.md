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
| 10.15 | An active location has a green mark, an inactive one a hollow mark. The word stays |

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

## MAP-05: rack access space (concept ratified by the owner, 2026-12-25)

Concept only. **Nothing is implemented, and an audit comes before any implementation.**

- **Configurable access.** A rack can have access space at its front, its rear or both.
- **Inherited through Multiply.** Copies take over the access setting of their source.
- **Shared corridors.** Facing racks can share one access space instead of each needing its own.
- **Contextual pulsing.** The access space pulses only when it matters to what the person is doing.

Sizes, defaults, storage, validation and the exact moments of pulsing are not decided. The certified geometry and Multiply rules of MAP-02 stay as they are.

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
