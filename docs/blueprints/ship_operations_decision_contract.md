# SF-SHIP-OPERATIONS-001 — Parcel-aware Pack and automated shipping lifecycle

- **Status:** product/design workshop closed; D01–D09 (including D03A/B/C) owner-approved and ratified on 2026-12-07. S1–S8 implementation not started. No implementation certification, live provider acceptance, migration or release authorization is implied.
- **Repository:** SynchroFlow (LaSyncro); workshop source baseline `a74b4d04b516d7c42dd0f521e553d86b2d4244d1`. This is source attribution, not an assertion of the current deployment configuration.
- **Authority:** this is the forward product decision contract for parcel-aware Pack and post-Pack shipping. The [WMS E2E reference](wms_end_to_end_decision_contract.md) remains the source-backed implementation map and preserves prior certified decisions and the 2026-12-07 order-amendment boundary. The [engineering workflow](../agent_directives/engineering_workflow.md) and [product design principles](../agent_directives/product_design_principles.md) govern execution. This contract supersedes earlier proposals for a dedicated Ship workflow, order-equals-parcel assumptions, and conflicting historical design proposals only within this scope; it does not rewrite current implementation evidence or reopen certified modules.
- **Canonical UX reference:** [owner-supplied Pack Session Proposal, C4 — Multiple products and packages](references/pack_session_proposal_c4.html#c4). Original HTML preserved as a reference, not executable production code. Only the packaging concept and agreed UX rules are ratified; other historical proposals in the HTML are not. The original export references `support.js` (not supplied), remote fonts, and contains malformed markup in C4; it is not guaranteed to render identically standalone. The operative C4 contract is restated below so it is usable without the export runtime.

## 1. Product intent and boundary

LaSyncro is the warehouse operating layer between Shopify-native fulfillment and heavyweight WMS/ERP, targeting Shopify-first SMBs operating their own warehouse or stockroom (initial working ICP approximately 20–200 orders/day, 2–10 regular operators, $0.5–10M revenue; not a hard eligibility gate). Its value is reliable inventory and fulfillment, rapid adoption, fewer decisions and reduced daily firefighting, without forcing a new shipping provider.

Shipping is an automated lifecycle, not another mandatory operator session. Pack is the final routine physical verification workspace; the merchant's provider manages transportation, Shopify owns commercial fulfillment, and LaSyncro owns physical custody, reconciliation and operational exceptions. The complete operating loop remains Shopify catalog/order truth → inventory → replenishment/sourcing/PO → Receive → Stow → Pick → parcel-aware Pack → automated shipping/monitoring → Returns/recovery where needed → inventory truth.

Targets (not validated commercial claims): higher correctly packed parcels per operator-hour, zero routine shipping-service selections, minimal packaging interactions, fewer duplicate labels and fulfillment discrepancies, less manual shipment chasing and reliable exception resolution. Validate throughput and accuracy with representative merchant scenarios; do not claim unique competitive differentiation or measured improvement without evidence.

## 2. Ratified decisions (binding)

### D01 — Automated shipping cascade
- Preserve existing Pack, Outbound, Returns and carrier foundations. No new primary workspace or compulsory separate Ship session. Carrier-independent operation and automatic normal progression wherever reliable evidence exists; human intervention only for necessary physical confirmation or correction.
- Distinguish item verification, physical parcel closure/readiness, label purchase/printing, dispatch, carrier transit/delivery and commercial fulfillment. None substitutes automatically for another. Outbound owns shipment visibility; Ops Console owns operational priorities; one canonical resolution path per issue.

### D02 — Pack completion and dispatch readiness
- Pack completion automatically initiates the shipping cascade. Evaluate readiness from authoritative packed contents/custody, applicable address and delivery requirements, label/tracking where required, outstanding constraints and collection evidence. Missing tracking alone does not block untracked/local delivery or other appropriate methods.
- Preserve automatic contents verification completion; do not require a separate routine Pack completion click, reopen completed Pack, repeat item verification, debit inventory again or meter again. A verified final scan alone does not prove a physically closed parcel or carrier handoff. Derive dispatch readiness separately; paid label purchase requires merchant authorization and deployment safety gates.

### D03A — Dynamic packaging and parcel identity
- Open Package 1 implicitly. Keep single-parcel work effortless; no mandatory upfront box-choice screen. One active package at any moment. Scans in any order, each accepted scan or authorized count assigned to the active parcel. Persistent parcel-level contents and custody (exact LSU when applicable, otherwise authorized generic quantities; never convert counts to fictitious exact scans). Same SKU may span packages: display quantity allocation per package, not just a misleading line-level single tag.
- C4 desktop: retain Pick/Stow shell and equal-weight two-panel Pack workspace. Header shows order, optional tote/batch and authoritative progress. Left: persistent contents ledger with packed/picked quantities, active orange and completed green, P1/P2 tags or allocations; compact package cards below. Right: one active prompt, scanner always ready, explicitly names active package. Example: sweater + scarf sealed in P1, one of two beanies scanned into open P2; progress 3/4. **New package** closes the current nonempty package and opens the next in one operation (collect needed packaging data contextually); no redundant per-item package selection. Closed package contents remain inspectable. Resume restores exact active package and committed contents. Mobile: preserve existing responsive behavior, contextual ledger/sheet rather than separate workflow. Additional packages as operationally required, subject to reasonable system limits, not an arbitrary one-box restriction.
- Merchant-configured reusable packaging profiles (type, dimensions, tare, applicable capacity/load constraints, optional cost). Recommend using reliable available data; select/override at seal/readiness when necessary. Permit custom packaging. Do not require complete SKU measurements at onboarding. Never invent weight/dimensions or force every operator to select a package every time. Capture required actual measurements or reliable calculation, with correction when appropriate.
- Controlled reopening of a closed parcel is a pre-dispatch, pre-final-completion correction within the active Pack context only; respect purchase/void/reconciliation and custody protections. Never silently reopen a completed Pack parcel or invalidate committed scans. Existing owner-ratified post-Pack recovery boundary governs; any materially different reopening behavior would require an explicit amendment. Preserve no-double-allocation, no-loss and no-double-meter invariants.
- **Unresolved engineering detail:** final item verification is automatic; separately establish truthful final closure/readiness and when contextual confirmation is physically necessary. Preserve original auto-verification/one-time metering contract. Do not silently equate "verified" with "sealed" or replace auto-completion with an unconditional button. Resolve this boundary in S1/S2's focused contract, not another product workshop.
- Historical HTML conflicts explicitly excluded: mandatory Complete button, separate Ship label/weight workflow, offline scan queue, generic pack-short authority and any time-only duplicate-scan rule that conflicts with certified scan semantics. Preserve existing pause/reconnect, replacement, exception, manual-count and exact-unit safeguards. No wholesale UI replacement.

### D03B — Intelligent shipping-label selection
- Zero routine shipping-service selections per order. Merchant sets preferences once (onboarding/settings, reusing provider-side rules where appropriate). Respect customer-selected delivery commitment → merchant authorized service/routing rules → actual parcel characteristics/destination/restrictions → eligible services → optimize within merchant preferences (cost/delivery time). Cheapest is not sufficient if it violates service commitment. Pickup/nonshipping methods may need no label.
- Automatically generate/prepare and print correct parcel labels under authorization wherever supported. Prefer existing authorized external labels, do not repurchase. Operator intervenes only when packaging reality or missing/ambiguous data requires it; authorized decisions remain role-gated. Association must reflect the actual parcel, including provider-supported multi-piece shipment relationships. Don't presume every parcel requires a separate carrier purchase.
- Label purchase, durable label availability, printer output and physical dispatch are separate evidence. Preserve duplicate-purchase protection, uncertain-outcome reconciliation, explicit authorized resolution, safe reprint of existing label and feature-switch safety. No blind retry or fallback purchase. Do not fabricate measurement defaults for a paid label. Do not require label success to undo verified contents or cause double metering.

### D03C — Carrier-independent interoperability
- Shopify-first for shared fulfillment/tracking data, not a universal label-generation/printing API. Keep Sendcloud and Shippo direct adapters; consume external provider information via Shopify or direct integration where available. Minimal external label association or untracked dispatch for merchants without integration when appropriate. No forced migration or carrier-specific Pack layouts. One designated label-purchasing authority per shipment; coordinate fulfillment ownership to avoid competing writers.
- Add direct provider integrations only for demonstrated demand or missing material capability. External providers' tracking/service rules, multi-piece APIs, account permissions and printer coverage require verification. Shopify tracking information may not expose complete carrier events, cost or labels. Do not promise uniform automation across all providers.

### D04 — Evidence-driven dispatch
- Recognize actual departure per parcel from verified, correctly associated physical carrier collection/movement (or later reliable evidence of departure) or authorized operator physical handoff confirmation. Minimal individual/bulk fallback for merchants lacking automated evidence. Label creation, scheduled pickup, Pack complete or Shopify fulfilled alone are not physical dispatch proof.
- Derive order-level dispatch status from exact required parcels. Some departed = partially dispatched; all required departed = fully dispatched. Multiple parcels for one order do not imply authorized partial commercial fulfillment. Preserve idempotency, exact custody and append-only history; no new Pick debit or metering. Detect overdue collection when justified.

### D05 — Shopify fulfillment reconciliation
- Independently preserve physical warehouse truth, carrier observations and Shopify commercial state. Derive eligible fulfillment quantities from verified dispatched parcel contents, including authorized replacement custody. Respect exact Shopify fulfillment-order/location/line scope and outstanding quantities; do not infer quantities merely from ordered-minus-fulfilled. Partial dispatch may synchronize only commercially authorized quantities; no unauthorized partial fulfillment.
- Reconcile already-created external fulfillment and tracking instead of duplicating, with coordinated writer ownership and customer notification behavior. Durable recovery on API failure/uncertain result; never blind resend. Preserve physical shipment/custody/history on commercial cancellation, refund or fulfillment reversal; no automatic restock. Surface unresolved actionable discrepancies only. Preserve existing cancellation/amendment cutoff (first successfully committed Pack item scan) and one-time metering.

### D06 — Proactive shipment intelligence
- Monitor where coverage permits: overdue collection; label without movement; stalled transit; missed delivery commitment; failed delivery; loss/damage; return-to-sender; missing tracking where expected; Shopify mismatches. Reuse existing tracking ingestion/reconciliation and alert foundations. Distinguish unknown/no coverage from healthy; never fabricate movement, delivery promises or evidence.
- Contextual thresholds (carrier/service, operating hours, delivery commitment); prioritize urgency/impact; deduplicate issues and automatically clear resolved conditions. Plain language: what happened, why it matters, what action is needed. Normal parcels require no routine monitoring by merchants. Thresholds, coverage and carrier status mapping to be verified in S5/S6.

### D07 — Returns and recovery cascade
- Reuse existing Returns Overview, Items, Supplier Ratings, Scan a return, inspection, authorized disposition and Stow recovery. Link parcel contents and original shipment where evidence permits. Reliable return-to-sender evidence may prepare an expected return, deduplicated against existing return/refund/return job evidence. Failed delivery is not automatically return-to-sender. Loss/damage is an investigation; not proof of receipt.
- Physical receipt and inspection remain necessary before inventory recovery; no automated refund, reship, inventory credit or loss disposition solely from carrier events. Returned resellable stock follows existing Stow path; unsellable follows authorized disposition. No redesign of Returns. Supplier rating anomaly observed in review (166.7% in dev-store screenshot) remains separate, uninvestigated and out of scope.

### D08 — Unified existing workspaces
| Surface | Canonical responsibility |
|---|---|
| Pack | Contents verification, dynamic packaging, label preparation |
| Order Flow | Overall order lifecycle |
| Outbound | Dispatch readiness, parcel tracking/history, carrier performance and shipment visibility |
| Ops Console | Prioritized actionable operational exceptions |
| Problem Center | Existing designated operational resolution where applicable |
| Returns | Intake, recovery and return/financial intelligence |

- No new primary workspace, duplicate resolution actions or separate Ship session. Shared authoritative state, contextual links, entity modals/progressive disclosure, scroll-free where practical, established visual identity, one active prompt and automatic cross-surface resolution updates. Final layout belongs to broader ratified UX design process; mockups are reference, not separate product requirements. Preserve global Free Scan and existing scanner safety; no additional mode implied.

### D09 — Locked implementation roadmap
| Milestone | Scope and outcome |
|---|---|
| S1 — Parcel infrastructure | Durable parcel identity, exact contents/custody, packaging profiles, lifecycle and readiness boundary; reconcile legacy order-level shipment identity safely. |
| S2 — Dynamic Pack UX | C4-based integration, one default package, additional packages, contextual selection and recovery; preserve existing verification contracts. |
| S3 — Label intelligence | Merchant rules, reliable parcel measurements, service selection, authorized label purchase/reuse and supported printing. |
| S4 — Carrier interoperability | Shopify-first import/association, existing provider adapters and external labels, coordinated authority. |
| S5 — Dispatch & reconciliation | Reliable parcel handoff and derived order status, authorized exact-quantity Shopify fulfillment and recovery. |
| S6 — Shipment intelligence | Monitoring, context-aware exception detection and automatic resolution where safe. |
| S7 — Returns cascade | Parcel-linked expected returns and existing physical recovery. |
| S8 — Unified UX | Outbound and Ops Console integration, contextual navigation and coherent existing workspaces. |

All milestones are pending. Sequence is dependency-driven; keep intermediate releases safe and compatible, and do not activate incomplete paid-purchase/dispatch paths. Confirm concrete dependencies and proportionate acceptance evidence at each milestone. No new scope, standalone transport platform, mandatory Ship session, indiscriminate provider expansion, redesign of certified modules, advanced 3D carton optimization or AI carrier optimization. Packaging recommendations may use reliable existing data; advanced optimization is excluded. No new merchant-facing scope implied by this record.

## 3. Source baseline and reusable evidence

Source-backed workshop findings at the named SHA (not new tests or runtime certification):

| Area | Existing foundation / material gap |
|---|---|
| Pack | `modules/wms/src/ui/pages/PackSessionPage.tsx` and `components/PackedOrdersAccess.tsx`: auto completion after verified contents, order-level invoice/label request, recovery without reopening. No complete parcel allocation, dimensions or packaging profiles in inspected Pack path. |
| Label | `apps/backend/src/services/wms/carrierLabel.service.ts` and `carriers/ICarrierProvider.ts`: durable order-level attempt/reuse/reconciliation; exact purchase enablement guard. Shippo adapter sends hardcoded 10×10×10 cm, 1 kg fallback, cheapest rate. Sendcloud V3 uses provider-side rules, one parcel and first returned parcel, 1 kg fallback. No verified physical printer output or customer-selected service enforcement in inspected purchase path. |
| Dispatch | `apps/backend/src/services/wms/shipConfirmation.service.ts`, `apps/backend/src/api/wms/wms.handoff.controller.ts`: existing order-level confirmation, idempotency and packed-only queue. Partial flag does not allocate exact parcel contents; full unit selection follows Pick lineage and omits replacement acquisition path. Current carrier handoff is order-wide. |
| Tracking | `apps/backend/src/api/webhooks/ingestCarrierTrackingObservation.ts`: normalized events, deduplication, monotonicity and mapped physical carrier events; current matching shop + tracking number and latest-row reads are not a complete parcel/provider identity contract. |
| Shopify | `apps/backend/src/services/wms/shopifyFulfillmentWriteback.service.ts`, `apps/backend/src/projection/handlers/orders.fulfilled.ts`, `apps/backend/src/services/fulfillment/shopifyFulfillmentLedger.service.ts`, `apps/backend/src/services/shopify/shopifyWebhooks.core.ts`: existing fulfillment create/update ingress and durable recovery; full writeback currently derives expected remaining from ordered minus fulfilled, not verified parcel contents; inspected fulfillment projection lacks tracking import. |
| Outbound/Returns | Existing shipped-only Outbound read model and tracking visibility; Returns jobs/intake/inspection and supplier analysis. Need parcel granularity, partial dispatch visibility and evidence linkage, not duplicate workspaces. |

Read WMS E2E B9–B13 and C3 for authoritative implementation details and existing test inventory; [carrier integration blueprint](carrier-integration.md) for historical provider contracts and evidence limits. Keep previously accepted Receive, Stow, Pick, Pack, Scan & Act and order-amendment/recovery evidence within original certified scope; no blanket re-audit or re-certification. Do not use dated LIVE labels as current proof. Live provider account configuration, API service mapping, printing and end-to-end merchant acceptance remain unverified. No real merchant throughput or competitive superiority is established by this workshop.

## 4. Cross-milestone invariants and focused acceptance scenarios

These are traceability/verification anchors derived from approved decisions, not a second roadmap or a blanket test mandate. Select affected cases proportionally; reuse valid evidence under the engineering workflow.

- Single parcel, simple order: no extra routine service selection; existing valid scan behavior and automatic contents verification remain intact; truthful physical readiness; next order can proceed without unnecessary navigation.
- Multiple parcels including same SKU split across parcels, generic and exact units, replacements and interrupted/resumed session: exact allocation, no duplicate contents, one active parcel, stable identity, no double inventory or metering; recovery cannot bypass existing custody/cancellation fences.
- Packaging correction before allowed boundary; label reuse/failed print/uncertain purchase; missing dimensions/weight/service; externally created label and provider with limited tracking: no fabricated data or duplicate paid purchase, no false shipment; correct authorized action.
- One of several parcels dispatched, duplicate/stale carrier event, missing coverage, manual bulk handoff: only proven parcel contents move, correct derived order state, no unauthorized partial Shopify fulfillment, no double stock or metering.
- Already externally fulfilled, Shopify timeout/ambiguous result, cancelled or changed orders: exact authorized quantities and durable reconciliation; no false physical movement or duplicate customer notification. Preserve the 2026-12-07 amendment boundary.
- Stalled/damaged/lost/returning parcel: deduplicated actionable issue, resolved state propagated, expected return where justified, no stock credit before physical receipt/authorized disposition.

## 5. Next executable engineering action

Start **S1 — Parcel infrastructure** with a focused read-only AUDIT against the actual clean worktree/main baseline. Confirm current schema, Pack scan/settlement/exception/replacement ownership, order-amendment boundary, label purchase identity, dispatch and Shopify fulfillment dependencies; identify the minimal additive/reusable parcel contract and migration compatibility. Produce S1 scope, risk classification, regression/acceptance contract and exact implementation boundary under the engineering workflow. No S2–S8 implementation, provider charges, migrations or releases until their applicable authorization and gates. Previously ratified product decisions do not need to be reopened unless a concrete material contradiction is found.
