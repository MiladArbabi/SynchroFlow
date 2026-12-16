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
- **W5.2:** Provide four mutually exclusive perspectives: Needs attention, Stock, Operations and Layout.
- **W5.3:** Default to Needs attention.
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

Perspective semantics:

| Perspective | Purpose |
|---|---|
| Needs attention (default) | Discrepancies, exceptions and actionable bottlenecks. |
| Stock | Inventory truth, availability, location and variant inspection. |
| Operations | Receiving, stow, picking, packing and shipping progress. |
| Layout | Neutral physical warehouse representation. |

One canvas, four perspectives. The workshop wireframe was conceptual, not authorization for invented facts, arbitrary numeric thresholds, or specific new color tokens. Every indicator must be backed by existing authoritative data. Unsupported intelligence is deferred rather than expanding the backend before launch.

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

## Implementation and verification boundaries

Risk tier: HIGH — inventory truth presentation and commercial authorization. This section records the lead's proposed verification approach, not completed tests or additional owner-ratified product decisions. For this contract stage, the owner-authorized isolated worktree is verified at the audit baseline. Before implementation, recheck branch/HEAD, reconcile any later source delta, and persist this contract in the repository. Do not modify the historical WIP worktrees to accomplish this.

Required regression coverage must trace to the W1–W6 IDs and include:

- Sole dashboard map in Overview; Orders/Inventory map UI and obsolete requests removed without loss of required navigation or unrelated page functionality.
- Signed positive, zero, negative and missing inventory facts; correct available/reserved and variant detail; parent aggregation without duplication; distinct confirmed empty, unknown, stale and discrepancy states. Normal fully reserved stock is not automatically an exception.
- Accurate spatial attribution, unit/order/batch/task semantics, no individual picker tracking or idle picker map highlighting; truthful operational and exception states; non-spatial exceptions accessible without fabricated positions; resolved indicators clear on authoritative refresh.
- Four mutually exclusive perspectives with Needs attention default; neutral unaffected locations, meaningful indicators, hover, persistent inspection, contextual actions, keyboard/touch access and no unapproved legacy presentation.
- Consolidated commercial access with existing purchased rights preserved; server-side permissions and tenant boundaries; denied, new, partial/no-layout, loading, stale, partial failure and recovery states; no redundant polling.
- Preserve Floor Planning, Pick, Stow, Free Scan, Replacement Finder, warehouse display, batch detail and other shared consumers of the canonical map. Reuse accepted unchanged evidence; target affected neighbours rather than recertifying all operational maps.

Use targeted UI/contract regression tests and relevant existing backend integration evidence; add or extend real backend/authorization tests where the changed boundary requires them. Use the disposable test DB harness when required. Real browser acceptance across the four perspectives, including no-layout and failure/recovery behavior, is required; exact acceptance environment and test selection must be grounded in the implementation contract. No production mutations or deployment without owner authorization.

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
