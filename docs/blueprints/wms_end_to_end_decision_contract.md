# WMS End-to-End Architecture and Workflow Reference

## Owner-ratified Ship operations contract — 2026-12-07

[Ship Operations Decision Contract](ship_operations_decision_contract.md)
is the authoritative forward product contract for parcel-aware Pack
and automated shipping (SF-SHIP-OPERATIONS-001, D01–D09).
Existing implementation evidence and certified contracts remain valid
within their original scope. Implementation begins with S1.


## Owner-ratified amendment boundary — 2026-12-07

- Before physical Pick: block outdated picking and release surplus reservations.
- After Pick and before the first successfully committed Pack item scan: block the attempted scan and route cancelled items through Problem Bin and Problem Center; recover them through Stow. Valid remaining items continue to Pack.
- An opened Pack session is not the physical cutoff. If every item is cancelled before the first scan, recover all picked items without Pack completion or metering.
- After the first successfully committed Pack item scan: preserve established physical packing requirements and continue Pack normally. Commercial Shopify cancellation remains recorded separately.
- After Pack completion or shipment: preserve parcel custody, warehouse history and metering; later physical recovery belongs to Returns.
- Never invalidate a valid Pack scan, credit inventory twice, meter twice or reopen a completed parcel.

Implementation and verification remain in progress under
SF-SMB-MERCHANT-STRESS-001.

## Current implementation reference — 2026-12-04

- **Documentation run:** `SF-WMS-E2E-DOCUMENTATION-001`, ATTEMPT 1; documentation revision r10.
- **Source baseline:** `45d1555ecb54553e3e36633b1dda1b74cc4ee380`, branch `feat/ship-operations-01`. This describes that tree, not the current production runtime.
- **Authority:** This is the consolidated source-backed WMS implementation reference. The engineering workflow and agent guidelines govern execution; owner-ratified decisions retain their original scope. This update neither ratifies a new product contract nor grants implementation, migration, provider or release authority.
- **Reading order:** use the current sections below for implementation/status; use specialist documents for their named contracts; use the preserved r0–r9 material at the end for dated decisions and provenance. Historical line numbers, WIP/RED labels and topology are not current status.
- **Method:** repository source, routes, migration definitions, existing tests and retained evidence inspected. No new tests, database inspection, runtime, production access or provider calls. No complete-WMS runtime guarantee is inferred from source.
- **Self-service help coverage:** [completed help audit and 16-workflow coverage matrix](wms_help_coverage_audit.md) (`SF-SELF-SERVICE-HELP-AUDIT-001`, audit ATTEMPT 1; persistence ATTEMPT 2). It records existing coverage, source-backed discrepancies, priorities and evidence limits; recommendations do not authorize implementation or reopen certified modules.

### Evidence vocabulary and release boundary

| Classification | Meaning in this reference |
|---|---|
| **Certified and released** | Requires a named accepted scope, attributable certification and release identity. A directory name, passing test, merged SHA or source file alone is insufficient. Existing owner-accepted Pack/Scan & Act certifications are preserved within their original boundaries; this document does not broaden or revoke them. |
| **Implemented but not certified** | Present in this baseline; this documentation run does not establish certification of that workflow. Existing narrower evidence may be linked separately. |
| **Partially implemented** | Present boundaries do not complete the described merchant journey; the missing boundary is stated. |
| **Planned or missing** | No execution path established in the inspected source, or a separately recorded future direction. Not drawn as an implemented path. |
| **Unverified external behavior** | Source calls a provider, but account/service acceptance, live configuration, printer output or external convergence was not established here. |

Unless explicitly qualified by an evidence record, workflow descriptions below mean **implemented but not certified by this documentation run**. Flags are source conditions, not claims about deployment settings. Tests listed are existing contracts, not results from this run. Migration files describe schema intent, not proof that any database applied them; use full filenames because numeric suffixes are reused across families and some filenames have dates later than this documentation date.

### Documentation ownership and discrepancies

| Existing document | Retained role | Accuracy/duplication at this baseline |
|---|---|---|
| This E2E reference | Cross-module implementation map, state/custody boundaries, evidence index | r0–r9 was an identity/Pack decision history from an older dirty worktree, not a complete current lifecycle. Current map below supersedes its implementation-status claims only. |
| [WMS process blueprint](WMS_process_blueprint.md) | Historical April process/schema account | Old LIVE claims and straight-line PO/Pack/Ship flow are dated, not release proof. |
| [Webapp workflow playbook](../playbooks/wms_webapp_workflow_playbook.md) | Operational UX/session conventions and dated acceptance records | Current Operations layout coexists with historical Pack inspect/summary and LSO-to-Ship descriptions. Current Pack auto-closure and Ship separation are described here. |
| [Mobile workflow playbook](../playbooks/wms_mobile_workflow_playbook.md) | Mobile-specific historical decisions | Native behavior is not established by web acceptance; old Pack/Ship parity statements are not current native certification. |
| [Barcode identity playbook](../playbooks/wms_barcode_identity_resolution_playbook.md) | Identity namespaces and exact versus inferred evidence | Read alongside current shared scan identification and quantity/cohort contracts; never promote resolver candidates to physical scans. |
| [Inventory movement trail](inventory_movement_audit_trail.md) | Ledger/projection and reservation ownership | Physical Pick is `pick_removal`, not new economic `sale`; legacy Pick-sale compatibility remains in replay. |
| [Inventory blueprint](InventoryModule.md), [Orders architecture](../modules/orders-module-architecture.md) | Dated specialist architecture and evolution | Historical navigation, plan gates and fulfillment-queue presentation are not current authority. |
| [Problem Center](ProblemCenter.md), [Returns grouping](ReturnsResolutionModule.md) | Incident concepts and historical navigation grouping | Current transactional authority includes designated solvers. Returns is the intended post-shipment owner, but legacy Returns writers still create Problem Center tasks. Old Starter intake claims conflict with current Core capability requirements. |
| [Carrier blueprint](carrier-integration.md) | Provider/tracking history | Old Sendcloud v2/new-purchase and LIVE claims do not override the v3 purchase adapter, fail-closed purchase switch, or missing provider acceptance. |
| [Sourcing playbook](../playbooks/sourcing-recommendation-playbook.md), [inventory observation contract](../playbooks/shopify_inventory_observation_contract_2026_08_13.md) | Focused purchasing and Shopify observation contracts | Reuse instead of duplicating commercial algorithms or treating Shopify availability as a physical correction. |

## A. Architecture and authority

The web page owns navigation and API calls; module components own operator interaction. Express routers register authentication, lifecycle, capability and action checks; services own transactional decisions. `apps/backend/src/bootstrap/express.ts` mounts WMS, Suppliers, Floor Planning, Orders, Returns and webhooks. Domain events and projection handlers own ingested economic/fulfillment state. Operational services also write their own transactionally guarded inventory/custody state; this is not an exclusively asynchronous architecture.

| Concern | Authoritative entities / code |
|---|---|
| Shopify identity and connection | `products`, `variants`, `external_product_identity_map`, `external_order_identity_map`, `shopify_app_installations`; credential consumers in `apps/backend/src/services/shopify/` |
| Physical quantities | Append-only `inventory_movements`; `inventory_truth` is the location-grained current projection. `apps/backend/src/services/inventory/rebuildInventoryProjection.ts` defines replay semantics. |
| Unit identity/custody | `inventory_units`, Receive provenance, Pick lineage/settlement, Problem Bin registration/custody and replacement acquisition evidence. A variant quantity is not an exact LSU. |
| Allocation and work | `pick_reservation_allocations`, `pick_batches`, `pick_batch_orders`, `receive_jobs`, `receive_job_lines`, `stow_tasks`, Pack order sessions and scan evidence |
| Warehouse versus commercial completion | `order_warehouse_status`, `order_line_item_warehouse_status` versus `order_fulfillment_status`, `order_line_shopify_fulfillments`, revenue quantities and fulfillment history |
| External shipment and recovery | `order_shipment_tracking`, `parcel_tracking_events`, carrier purchase attempts, `shopify_fulfillment_writebacks`, alerts and Return Jobs |
| Access | `packages/commercial-policy/src/capabilities.ts`, `apps/backend/src/middleware/require-entitlement.middleware.ts`, `apps/backend/src/services/permissions/permissionPolicy.ts`, service-level membership/claim/grant fences |

Capability floors at this tree: Inventory core, `warehouse.free_scan` and Floor Planning management have no minimum paid tier; `warehouse.operations`, Orders core, Returns intake/core and the Floor Planning group tools and bin history (`warehouse.floor_advanced`) require Core; purchasing core/sourcing, live work on the floor map and discretionary `warehouse.problem_center` require Growth. Capability allowance is not role authority or a guarantee that every child mode is available. Floor `/grid` carries geometry only and is readable on every plan (`warehouse.floor_map`) with `wms:read`; it is not Floor Planning management. Some same-actor outcome/recovery routes intentionally have different gates from new writes; see the actual router and service instead of imposing one global tier rule.

### A1. Complete lifecycle — implemented connections and explicit gaps

```mermaid
flowchart TD
  Shopify["Shopify catalog and order ingress"] --> Catalog["Catalog and order identities"]
  Catalog --> Demand["Replenishment from stock and order demand"]
  Truth["Updated inventory_truth by variant and location"] --> Demand
  Demand --> Source["Sourcing and reorder queue"]
  Source --> PO["Draft and managed purchase orders"]
  PO --> Receive["Explicit delivery-scoped Receive job"]
  Receive --> Root["Accepted stock credited at warehouse ROOT"]
  Receive --> Held["Held units and Receive recovery"]
  Held --> PC["Problem Center / custody-backed resolution"]
  PC --> Recovery["Authorized recovery or loss disposition"]
  Recovery --> Stow["Assigned Put away"]
  Root --> Stow
  Root --> Release["Eligible order release and location reservation"]
  Stow --> Stock["Physical location stock"]
  Root --> Truth
  Stock --> Truth
  Pick --> Truth
  Stock --> Release
  Release --> Pick["Claimed Pick with location and identity evidence"]
  Pick --> Pack["Order-scoped Pack verification"]
  Pick --> PC
  Pack --> PC
  Pack --> Packed["Packed order; not shipped"]
  Packed --> Labels["Implemented label reuse / recovery; new purchase flag-gated"]
  Packed -.-> ExternalLabels["External carrier-tool fallback; general registration missing"]
  Packed --> Ship["Manual API or mapped carrier handoff"]
  Labels --> CarrierMovement["Mapped physical carrier movement"]
  CarrierMovement --> Ship
  Ship --> Outbound["Shipped-order ledger"]
  Ship --> Writeback["Full-shipment Shopify intent after commit"]
  Writeback --> ShopifyEvidence["Shopify fulfillment evidence"]
  ShopifyEvidence --> Commercial["Commercial fulfillment projection"]
  Outbound --> Returns["Returns intake and delivery recovery"]
  Returns --> Stow
  Returns --> PC
  Ship -.-> Gap["Partial quantities and replacement custody gaps; no Ship execution UI"]
```

**Continuous operating loop:** inventory truth → replenishment → sourcing → purchasing → warehouse operations → updated inventory truth. Committed Receive, placement, Pick, Return restock and authorized correction effects update location-grained truth; replenishment/sourcing reads that updated evidence on subsequent evaluation. Purchasing intent is not a stock credit, and Pack/Ship custody transitions do not add another Pick debit. This is a recurring evidence-and-action loop, not a one-time procurement pipeline or automatic purchasing.

Arrows indicate existing calls/data handoffs, not universal automatic transitions. Returns → Problem Center is legacy coupling, not a new ownership decision. ROOT can be eligible without completed Stow; source eligibility, reservations and execution readiness still govern release. Implemented label reuse, guarded purchase and purchase-free recovery are distinct from the external-tool fallback: a general workflow to register an arbitrary externally created label/tracking record is missing. The fallback node is not an implemented registration-to-carrier-handoff integration.

### A2. Module dependency map

```mermaid
flowchart LR
  Sync["Shopify ingestion"] --> Identity["Catalog and order identity"]
  Identity --> Inventory["Inventory truth / demand"]
  Inventory --> Replenishment["Replenishment"]
  Replenishment --> Sourcing["Sourcing"]
  Sourcing --> Purchasing["Purchasing / PO"]
  Purchasing --> Receive["Receive"]
  Floor["Locations / operational geometry"] --> Receive
  Floor --> Stow["Put away and free placement"]
  Floor --> Pick["Pick and reservations"]
  Receive --> Stow
  Receive --> Inventory
  Stow --> Inventory
  Pick --> Inventory
  Inventory --> Pick
  Pick --> Pack["Pack"]
  Pack --> Ship["Ship service"]
  Ship --> Outbound["Outbound read model"]
  Carrier["Carrier adapters / tracking"] --> Ship
  Ship --> Fulfill["Shopify fulfillment writeback / projection"]
  Carrier --> Returns["Returns"]
  Returns --> Stow
  PC["Problem Center / Problem Bin"] --> Receive
  PC --> Stow
  PC --> Pack
  Scan["Scan and Act"] --> Stow
  Scan --> PC
  Scan --> Count["Count and review / commit"]
  Count --> Inventory
  Scan --> Identity
  Access["Tenant / capability / role authority"] --> Scan
  Access --> Purchasing
  Access --> Ship
```

Access applies across modules; its three illustrative edges do not imply that other modules are unguarded. Dependencies do not authorize a competing stock writer.

## B. Workflow contracts at the baseline

### B1. Shopify product and order synchronization

- **Entry/operator:** connected installation; initial/resync orchestration and authenticated webhook ingestion. Catalog/Orders screens consume the resulting local model. Product changes use the shared catalog writer; order sync records domain events and resolves external identities.
- **Boundaries/data:** `apps/backend/src/services/shopify/shopifyProducts.core.ts` (`syncProducts`), `apps/backend/src/services/shopify/shopifyOrderSync.service.ts`, `apps/backend/src/api/shopify/handlers/handleProductUpdated.ts`, `apps/backend/src/api/shopify/handlers/handleOrderCreated.ts`, `apps/backend/src/projection/handlers/catalog.product_sync_received.ts`, `apps/backend/src/projection/projection.registry.ts`. Products/variants and external identity maps are not interchangeable with physical units. `domain_events` feeds `apps/backend/src/projection/handlers/orders.create.ts` for both orders/create and orders/sync, producing `orders`, `order_line_items` and downstream revenue/constraint state; economic ingestion is separate from physical quantity removal.
- **Effects/recovery:** catalog sync preserves mapped identities and has freshness/claim fences. Order events feed canonical projections, constraints and demand; these do not constitute a physical Receive or LSU scan. Tenant-scoped ingress and credential resolution precede provider use; failed-event/reconciliation paths are separate from physical work.
- **Limit:** provider scopes, initial-sync completeness and external freshness are **unverified external behavior** here. `inventory_levels/update` is observation-only; it must not manufacture warehouse ledger corrections. Source: `apps/backend/src/api/shopify/handlers/handleInventoryLevelUpdate.ts` and `docs/playbooks/shopify_inventory_observation_contract_2026_08_13.md`.

### B2. Inventory truth and LSU identity

- **Entry/operator:** Inventory screens, Receive acceptance/held capture, opening-inventory reconciliation, Stow/Pick/exception services. `apps/frontend/src/pages/ft2-pages/ProductsFT2Page.tsx` consumes inventory views; it is not the physical writer.
- **Data/effects:** `inventory_movements` records physical/reservation evidence; `inventory_truth` is keyed by shop, variant and location. `inventory_units` records unit identity, current status/location and provenance. `apps/backend/src/services/wms/inventoryUnit.service.ts` mints units from Receive and supported recount issuance; minting/printing does not prove a physical LSU scan.
- **Authority/recovery:** app tenant/RLS and canonical service transaction guards apply; reserved/committed/held quantities constrain operations. Use `apps/backend/src/services/inventory/releaseCapacity.service.ts`, `apps/backend/src/services/inventory/pickableLocation.ts` and the replay service, not a shop-wide availability sum. Opening inventory is a separately approved baseline/cutover, not every Shopify inventory observation.
- **Limit:** exact lineage, inferred quantity settlement and a product barcode identify different evidence grains. No aggregate row proves an individual unit's location or custody. Partial and replacement Ship handling remain limited as in B10.

### B3. Replenishment and sourcing

- **Entry/operator:** continuous updated inventory truth → replenishment → sourcing → purchasing → warehouse operations → updated inventory truth. Within that loop, Inventory/demand shortage context → Purchasing sourcing worklist or targeted variant → select supplier, queue requested quantity, review pooled MOQ and convert. Relevant UI: `apps/frontend/src/pages/ft2-pages/SuppliersPortalPage.tsx`.
- **API/service/data:** `/api/v1/suppliers/sourcing-recommendations/:variantId`, `/reorder-requests`, `/reorder-requests/convert`; `apps/backend/src/api/suppliers/sourcingRecommendations.controller.ts`, `apps/backend/src/api/suppliers/reorderRequests.controller.ts`, `apps/backend/src/services/purchasing/purchasingEvidence.ts`, `apps/backend/src/services/demand/demandIntelligence.service.ts`. Uses live release capacity, open demand, supplier history/preferences, pending queue and committed inbound evidence.
- **States/effects:** `reorder_requests` pending → converted or dismissed; conversion creates a draft PO. Requeue raises a requested level rather than blindly adding another order. MOQ override and hard readiness gates are explicit. No physical stock, pickability or inventory constraint is cleared merely by queueing or creating a PO.
- **Access/recovery/limit:** `purchasing.sourcing` plus supplier read/write authority, tenant-scoped transactions and readiness refusals. Supplier selection is retained on conversion. This is purchasing intent, not autonomous supplier execution or a guaranteed supply date.

### B4. Purchase orders

- **Entry/operator:** Purchasing → create/review a PO, select eligible catalog variants and supplier, advance permitted statuses, explicitly dispatch a Receive job. UI: `apps/frontend/src/pages/ft2-pages/SuppliersPortalPage.tsx` and `modules/suppliers-portal/src/ui/pages/SuppliersPortalModuleFT2.tsx`.
- **Boundary/data:** `apps/backend/src/api/suppliers/suppliers.routes.ts`, `apps/backend/src/api/suppliers/suppliers.controller.ts`, `apps/backend/src/services/purchasing/purchaseOrderCreation.service.ts`; `purchase_orders`, `purchase_order_line_items`, supplier records and PO idempotency keys. Create returns draft with payload-fingerprint replay checks.
- **States/dependencies:** procurement statuses include draft, ordered, confirmed, in_production, shipped, partially_received, received and cancelled; they are guarded operations, not a mandatory straight line through all states. A PO's shipped status is supplier inbound progress, unrelated to outbound order shipment. Receive close updates delivery-accounted quantities and the PO's partial/full receiving status.
- **Authority/effects/recovery:** `purchasing.core` and PO management actions; separate Receive dispatch authority. No inventory credit on PO creation or a supplier status alone. Catalog eligibility and readiness refusals are real boundaries; supplier transmission/account acceptance is not established by the PO record.

### B5. Receive

- **Entry/operator:** explicitly create a delivery-scoped job for an open PO; assignment reserves work, claim starts it. Count the delivery, inspect/reconcile lines, acknowledge required labels, resolve required held-custody/finalization steps, then close. UI: `modules/wms/src/ui/pages/ReceiveSessionPage.tsx` through WMS or Purchasing hosts.
- **Boundary/data:** `apps/backend/src/api/suppliers/suppliers.routes.ts`, `apps/backend/src/api/suppliers/receiveJob.controller.ts`, `apps/backend/src/services/wms/receiveJob.service.ts`, `apps/backend/src/services/wms/receiveReconciliation.service.ts`; jobs/lines, count/reconciliation evidence, PO delivery accounting, receive exceptions and `inventory_units`.
- **States/custody:** pending → in_progress → readiness-derived completion states → closed. Count is not stock credit. Accepted sellable units and held units are distinguished; held capture creates held-unit provenance and Problem Center custody work. Physical placement of a held Receive LSU records its bin and held_placed_at while keeping status held; it writes no sellable truth credit or inventory movement. `closeReceiveJob` writes the accepted `inbound_purchase` receipt at warehouse ROOT and creates Receive-line-linked `inbound_stock` Stow tasks, while updating PO receipt accounting.
- **Authority/recovery/external:** route-specific purchasing or Operations access, Receive actions and claimant/assignment checks; do not infer one shared gate for every surface. `apps/backend/src/services/wms/receiveHeldCustody.service.ts`, `apps/backend/src/services/wms/receiveHeldResolution.service.ts` and `apps/backend/src/services/wms/receiveHeldRecoveryStow.service.ts` own held recovery. Internal close is not proof of Shopify publication or supplier delivery outside the recorded evidence.

### B6. Problem Center and Problem Bin

- **Entry/operator:** workflow exceptions create incidents; authorized solvers inspect source evidence and perform only eligible resolution. Physical Problem Bin registration is a separate custody transaction, not incident creation by itself. UI: `apps/frontend/src/pages/ft2-pages/ProblemCenterPage.tsx`, `modules/problem-center/src/ui/pages/ProblemCenterModuleFT2.tsx`.
- **Boundary/data:** `/api/v1/wms/problem-center`, task resolution and Pack order resolution routes in `apps/backend/src/api/wms/wms.routes.ts`; `apps/backend/src/services/wms/problemCenterTask.service.ts`, `apps/backend/src/services/wms/problemCenterResolutionPolicy.ts`, `apps/backend/src/services/inventory/problemBinRegistration.service.ts`, `apps/backend/src/services/inventory/problemBinRegistrationResolution.service.ts`. Incidents, exact/aggregate registrations, custody events and operation receipts have distinct identities.
- **Authority/effects:** ordinary incident resolution checks current management/designated-solver authority inside its transaction; loss decisions remain management-only. Pack reduced shipment/missing-stock accounting has its own management boundary. Generic task resolution does not authorize every source/action combination. Physical registration moves only proved custody and associated inventory effects; resolution may release, recover or write off under its specific contract. A Problem Bin is a physical custodian, not an approval role.
- **Recovery/limit:** outcome receipts, payload identity, terminal noncommitment and physical-presence checks exist for supported registration families. Flags and source-specific restrictions remain. Receive held recovery, Pack atomic resolution and generic legacy incidents are not one interchangeable resolver. Returns still emits legacy `return_shortfall`/`repackaging_required` incidents even though intended post-shipment ownership is Returns.

### B7. Assigned Stow / Put away

- **Entry/operator:** pending task from Receive, Return restock or supported recovery; claim, choose/scan eligible destination, scan unit/product, confirm placement and continue remaining quantity. UI: `modules/wms/src/ui/pages/StowSessionPage.tsx`.
- **Boundary/data:** `/api/v1/wms/stow-tasks/:taskId/claim`, `/location`, `/confirm`, `/placements`; `apps/backend/src/services/wms/stow.service.ts`, `apps/backend/src/services/wms/stowDestinationEligibility.service.ts`, `apps/backend/src/services/wms/stowLocationCapacity.service.ts`; `stow_tasks`, units, locations, receipts and truth.
- **States/effects:** pending → in_progress → completed or finished_with_exceptions. Inbound tasks require Receive-line lineage; normal inbound placement debits ROOT and credits the destination with `location_transfer`, updating units to stowed. Return restock credit uses `refund_return`; outside-truth recovery is source-specific, not an unconditional paired transfer.
- **Authority/recovery/external:** Operations/action/claim fences plus hierarchy/capacity checks; partial placements persist and placement reads expose committed progress. Generic Stow Shopify publication is restricted to committed `inbound_stock` placement quantity; Problem Center restow, Return restock and cancelled-Pick recovery do not use that generic additive push. `apps/backend/src/api/wms/wms.controller.ts` calls `apps/backend/src/services/wms/shopifyInventorySync.service.ts` after commit; its failure does not roll back internal placement. Native or generic Stow identity provenance is not inferred to be an exact LSU scan.

### B8. Pick

- **Entry/operator:** eligible Order Pool release creates batch membership/reservations; assigned or claimable Pick work → location and identity verification → confirm quantities/shortages → complete Pick. UI: `apps/frontend/src/pages/ft2-pages/OrderFlowPage.tsx`, `modules/wms/src/ui/pages/PickSessionPage.tsx`.
- **Boundary/data:** WMS batch release/claim, `/pick/scan`, batch completion and exception routes; `apps/backend/src/services/wms/pickBatch.service.ts`, `apps/backend/src/services/wms/batchReservation.service.ts`, `apps/backend/src/services/wms/pickAssignment.service.ts`, `apps/backend/src/services/wms/pickScan.service.ts`, `apps/backend/src/services/wms/pickLocationTruth.service.ts`. Membership, allocations, claim generation, scan logs, exact lineage and quantity settlement own different concerns.
- **Order limit (PLAN-ACCESS-01 B2):** release is where an order starts. It records `orders.admitted_plan` and `admitted_at`, and enforces Basic's 50 orders per UTC month under the release lock (`apps/backend/src/services/wms/orderAdmission.service.ts`). Pick, Pack and Ship never check it. Rules: [billing playbook](../playbooks/monetization_billing_playbook.md), "The 50 orders (B2)".
- **States/effects:** batch pending → picking → pick_complete; accepted quantity consumes the specific allocation/location with `pick_removal` and `reservation_release`, updates truth and picked custody. Quantity settlement does not become an exact physical scan. A shortfall records an exception rather than inventing picked stock.
- **Authority/recovery/limit:** Operations + Pick actions, current claimant/generation, location/custody and tenant checks. `apps/backend/src/services/wms/pickRecovery.service.ts`, `apps/backend/src/services/wms/batchCancellation.service.ts` and `apps/backend/src/services/wms/pickResidualSettlement.service.ts` own their compensation/residual paths. Reservations, cancellation and Problem Center must preserve original physical evidence. Pick completion is not fulfillment in Shopify.

### B9. Pack

- **Entry/operator:** eligible picked order opened explicitly or resolved through the permitted LSU Pack entry. One order-scoped exclusive session; verify all required exact units and generic allowance. Last authoritative verified contents scan closes Pack. Invoice/label status is distinct from contents verification. UI: `modules/wms/src/ui/pages/PackSessionPage.tsx`.
- **Boundary/data:** `/batch/:batchId/pack/orders/:orderId/open`, `/pack/scan`, `/pack/free-scan`; `apps/backend/src/services/wms/packScan.service.ts`, `apps/backend/src/services/wms/packEligibility.service.ts`, order-session services, `pack_order_sessions`, `pack_scan_log`, resolution events and verification epochs. Locate concrete session implementation through the source index in C.
- **States/effects:** packing → packed for the order; session closes; batch becomes pack_complete only when its required member work is closed. Pack meters the order under its commercial contract, but does not ship, write Shopify fulfillment or debit physical stock again. Pick custody units become packed. Exact LSU verification and generic counting have different ceilings.
- **Authority/recovery:** current session/generation and custody acknowledgement; supervisor authorize → named operator takeover, or eligible idle takeover, retains existing fencing. Exceptions use `apps/backend/src/services/wms/packExceptionCycle.service.ts`, `apps/backend/src/services/wms/packReplacement.service.ts`, `apps/backend/src/services/wms/packAtomicResolution.service.ts` and `apps/backend/src/services/wms/packOutboundDisposition.service.ts`; resolved targets require fresh verification. Flags constrain newer cycles. Reduced authorization never fabricates units. Packed Orders provides explicit invoice reprint/label recovery without reopening Pack.

### B10. Ship — partial implementation, not proposed design

- **Existing entry:** `/api/v1/wms/batch/:batchId/ship` or mapped physical carrier movement; `apps/backend/src/services/wms/shipConfirmation.service.ts`. Manual route checks batch membership, authentication, Operations capability and `wms:ship:confirm`. Owner/admin/operator are default allowed roles. Ship is session-free under the retained Pack contract.
- **Effects/data:** order anchor and warehouse status locked; packed or partially_shipped can transition; shipped retries are no-ops. Full confirmation updates order/all line physical statuses and qualifying packed units; no new Pick debit. It writes a durable full-shipment Shopify intent, where eligible, in the same transaction. Manual actor is logged; the inspected service does not persist a dedicated contents-bearing manual handoff receipt.
- **Known gaps from `SF-SHIP-OPERATIONS-AUDIT-001`:** Operations Ship column is a placeholder (`count: null`, `items: []`); the passed frontend `onConfirmShipment` callback has no module caller. Full writeback uses ordered minus Shopify-fulfilled quantity rather than approved packed quantities. Unit selection uses original Pick lineage/settlement and omits replacement-acquired custody that Pack supports. These are Ship consumer gaps, not authorization to redo Pack.
- **Partial limitation:** `partial_shipment=true` marks all lines partially_shipped, changes no unit and suppresses writeback; there is no per-line/unit dispatch selection. Such orders are excluded from both the packed-only handoff queue and shipped-only Outbound. Carrier handoff always uses the full flag. This is not a complete split-shipment contract. No proposed Ship screen, parcel model or new writer is represented as implemented here.

### B11. Carrier integration and labels

- **Entry/operator:** Settings → Carriers manages credentials; Pack completion/Packed Orders can request or reuse a label; external carrier tools are the documented fallback when purchases are disabled, but a general registration workflow for arbitrary externally created labels/tracking is missing. That fallback must not be presented as an implemented end-to-end label pathway. `modules/wms/src/ui/components/PackedOrdersAccess.tsx` separates automatic status reads from explicit purchase/reconciliation.
- **Boundary/data:** label/status/reconcile/resolve routes in `apps/backend/src/api/wms/wms.routes.ts`; `apps/backend/src/services/wms/carrierLabel.service.ts`, `apps/backend/src/services/wms/carriers/shippo.carrier.service.ts`, `apps/backend/src/services/wms/carriers/sendcloudV3.carrier.service.ts`. Attempts track financial uncertainty separately from `order_shipment_tracking` and carrier events. New Sendcloud purchasing uses v3; the legacy Sendcloud service remains for other supported operations.
- **Safety/access:** only exact `CARRIER_LABEL_PURCHASE_ENABLED=true` permits new purchase. Reuse, lookup-only reconciliation and audited management resolution are separate. New purchase requires packed eligibility, address/provider prerequisites and serialized durable intent; unknown outcome never means permission to repurchase. Setup and management resolution have stricter actions than operator packing.
- **Tracking/limits:** authenticated webhooks and `apps/backend/src/services/wms/carrierTrackingReconciliation.service.ts` feed `apps/backend/src/api/webhooks/ingestCarrierTrackingObservation.ts`. Unknown/stale/terminal handling is centralized. Provider origin/account coverage, rates, sandbox acceptance and printer output are **unverified external behavior** here. Fixed/fallback parcel inputs remain in the adapters; no general multi-parcel purchasing or arbitrary external-tracking-entry workflow was established. Ship's latest tracking read does not apply the voided-label exclusion used by the handoff queue; ingestion matches shop + tracking number without explicit provider/shipment-row identity. Adverse outcomes from those association limits were not reproduced.

### B12. Shopify fulfillment

- **Entry/boundaries:** full physical Ship plans a writeback; Shopify fulfillment webhooks and backfill enter the commercial ledger/projection. `apps/backend/src/services/wms/shopifyFulfillmentWriteback.service.ts`, `apps/backend/src/workers/shopify-writeback-recovery.worker.ts`, `apps/backend/src/api/shopify/handlers/handleOrderFulfillment.ts`, `apps/backend/src/services/fulfillment/shopifyFulfillmentLedger.service.ts`, `apps/backend/src/projection/handlers/orders.fulfilled.ts`.
- **Data/states:** durable queued → pending → succeeded / failed / uncertain / skipped; uncertain can be evidence-reconciled, explicitly acknowledged or authorized for a fresh evidence-checked resend. `shopify_fulfillment_writebacks` and stored Shopify IDs support recovery and echo recognition. Commercial line evidence drives pending/partial/full fulfillment and justified regression after cancellation.
- **Inventory boundary:** `apps/backend/src/services/wms/fulfillmentPhysicalRemoval.service.ts` nets external fulfillment evidence against already-accounted Pick/removal, preserves temporal opening-baseline semantics and surfaces ambiguity rather than treating commercial cancellation as automatic physical restock. Shopify fulfillment never proves local physical line shipment; Ship is its own writer.
- **Limits:** exact open fulfillment-order scope is checked; incomplete/blocked scope fails closed. Partial shipments suppress writeback, and cancelled/unmapped identities can suppress it. Physical/commercial mismatch alerts remain separate from shipment success. No merchant-facing writeback-resolution UI was found; management API and sweep exist. Actual Shopify acceptance and current worker operation are unverified here.

### B13. Outbound

- **Entry/operator:** Orders → Outbound, inspect/filter shipped-order ledger and tracking context. `apps/frontend/src/pages/ft2-pages/OrdersOutboundPage.tsx`, GET `/api/v1/orders/outbound`, `apps/backend/src/api/orders/orders.outbound.controller.ts`.
- **Authority/data:** authenticated tenant-scoped read; physical `order_warehouse_status.status=shipped` with shipped_at determines membership, not commercial fulfillment. Server owns period/search/filter/pagination and period-scoped summary. Latest tracking is attached per order; physical carrier identity and provider identity are different fields. Orders UI access follows its capability/role boundary; do not infer per-route middleware absent from the source.
- **Effects/dependencies:** no handoff, label purchase or inventory mutation in this screen; it consumes Ship/tracking state. Returns owns delivery recovery actions, not a new Outbound resolver.
- **Limits:** partial-shipment and shipped-then-cancelled historical membership are explicitly deferred by the read model; one latest tracking row is not a multi-shipment parcel ledger. Existing issue #1120 predates parts of this newer implementation and is not a current full-source specification.

### B14. Returns

- **Entry/operator:** refund-linked or scan-created customer Return Job, or carrier-reported undelivered job; inspect/record condition and quantity, complete eligible intake or await management decision. UI: `apps/frontend/src/pages/ft2-pages/ReturnsItemsPage.tsx`, `modules/wms/src/ui/pages/ReturnSessionPage.tsx`, `apps/frontend/src/pages/returns/useReturnScan.ts`.
- **Boundary/data:** `/api/v1/modules/returns/jobs`, lines, complete and items/decision routes in `apps/backend/src/api/returns/returns.routes.ts`; `apps/backend/src/services/returns/returnJobs.service.ts`. Uses `return_jobs`, `refund_executions`, `refund_execution_line_items`, carrier event linkage and operator audit. Physical intake can precede a Shopify refund; these identities are not synonymous.
- **States/effects:** pending/in_progress, awaiting_decision, complete as route/job conditions allow. Resellable inspection creates a `return_restock` Stow task; sellable credit occurs through Stow's `refund_return` path, not because a carrier says returned. Repackable and refund-linked shortfall branches still create legacy Problem Center tasks; damaged/unsellable work waits for a decision. Write-off paths have their own movement/accounting behavior.
- **Authority/limits:** current `returns.intake`/core are Core; analysis is Growth, with processing versus decision actions separated. Carrier return observation is not physical warehouse possession. Recorded owner decisions named reship/refund are not proof that provider automation ran. Returns/Problem Center coupling and native-client acceptance remain visible limitations, not silently documented as a completed redesign.

### B15. Scan & Act / Free Scan

- **Entry/operator:** WMS Free Scan launcher → Place & Move Stock, Count & Reconcile, Report a Problem or Scan Info. Host: `apps/frontend/src/pages/ft2-pages/WmsOperationsPage.tsx`; module `modules/wms/src/ui/pages/WmsModuleFT2.tsx`; inspect `FreeScanHub`/mode component imports there. Explicit mode ownership prevents unrelated scanner consumers from silently taking over.
- **Placement:** `/free-stow/preview`, `/free-stow/placements` and actor-scoped operation outcomes; `apps/backend/src/services/wms/freeStow.service.ts`. Exact and quantity/cohort paths revalidate source, destination, stock, reservations and custody, write conserved transfer legs and a receipt. Commercial eligibility, FT2, action permission and those operational proofs govern execution (FS-D50); the rollout switch is retired. Active inbound task custody must use assigned Put away. Preview is not commit authority. No additive Shopify inventory push for a net-zero internal move.
- **Count:** `apps/backend/src/services/wms/inventoryRecount.service.ts` separates claimed/blind counting and findings from management review/commit. Count alone writes no correction; commit appends `reconciliation_correction` and publication intent. Multi-location/opening scope, contested windows, protected custody and recoverable operation identity remain distinct. API family `/recount-tasks`; current inventory + Operations capability/action checks apply.
- **Report/inspect:** `apps/backend/src/services/inventory/problemBinRegistration.service.ts` records supported exact/cohort custody; `modules/wms/src/ui/components/ProblemBinScanFlow.tsx` drives its recovery. `apps/backend/src/services/inventory/scanActTerminalNoncommitment.service.ts` fences terminal noncommitment. GET `/scan-info` uses `apps/backend/src/services/wms/scanIdentification.service.ts` for read-only identity/stock inspection; Quick Scan can offer a separately authorized workflow entry, not execute a hidden write as inspection. Alias ambiguity/unknown identity fails closed. Outcome reads and current role/tier changes must follow their actual service contract; an HTTP error or not-found is not automatically proof of noncommitment.

### B16. Floor planning and warehouse locations

- **Entry/operator:** Floor Planning management configures warehouse layout/locations and labels; operational screens consume eligible location identity/geometry. UI: `apps/frontend/src/pages/ft2-pages/FloorPlanningPage.tsx`, `modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2.tsx`.
- **Boundary/data:** `apps/backend/src/api/floor-planning/floor-planning.routes.ts`, `apps/backend/src/api/floor-planning/floor-planning.controller.ts`, `apps/backend/src/services/inventory/locationHierarchy.service.ts`, `apps/backend/src/services/inventory/locationLifecycleEligibility.service.ts`, `apps/backend/src/services/wms/locationIdentity.service.ts`. `warehouses`, `warehouse_locations` and parent/child identity are physical configuration, not display-only rack geometry.
- **Effects/authority:** management uses the `warehouse.floor_planning` capability, on every plan, and floor read/write roles; Multiply, group changes and bin history use the Core `warehouse.floor_advanced` capability; `/grid` is geometry only, on every plan, with `wms:read` (PLAN-ACCESS-01). Hierarchy eligibility, active leaves, barcode ambiguity, dependent stock/reservations/work and capacity constrain edits and placements. Logical shelf/bin positions and visual rack levels are not interchangeable inventory positions. Structure changes do not silently redistribute stock.
- **Recovery/limit:** invalid/inactive/ambiguous or dependency-bearing changes are refused; physical movement uses a stock service. Actual deployment configuration, floor geometry completeness and universal multi-warehouse journey coverage are not established by the existence of warehouse IDs.

## C. Source, schema, tests and retained evidence

### C1. Source locators and inherited invariants

Route manifests: `apps/backend/src/api/wms/wms.routes.ts`, `apps/backend/src/api/suppliers/suppliers.routes.ts`, `apps/backend/src/api/returns/returns.routes.ts`, `apps/backend/src/api/floor-planning/floor-planning.routes.ts`, `apps/backend/src/api/orders/orders.routes.ts`. Use registered handler and service symbols; historical line numbers drift. Pack session implementation is `apps/backend/src/services/wms/packOrderSession.service.ts`. Stock protection/demand services remain advisory until their explicit purchasing, recount or release action commits.

Inherited boundaries: tenant/RLS; append-only ledger; exact versus inferred identity; claim/generation and Pack custody fences; authoritative current quantities; atomic source-specific exception resolution; physical versus commercial completion; no blind resend/repurchase after uncertainty; external publication after committed local truth. Diagrams are summaries, not a waiver of these checks.

### C2. Migration index — definitions, not applied-schema claims

| Family | Representative exact migration paths |
|---|---|
| Locations / warehouse statuses | `apps/backend/migrations/20260218120212_0048_create_warehouse_locations.ts`; `apps/backend/migrations/20260408191308_0088_create_warehouse_status_tables.ts`; `apps/backend/migrations/20261108120000_0229_harden_location_hierarchy.ts` |
| Procurement / Receive | `apps/backend/migrations/20260416184503_0095_create_purchase_orders.ts`; `apps/backend/migrations/20260416184604_0096_create_purchase_order_line_items.ts`; `apps/backend/migrations/20260417165201_0097_create_receive_jobs.ts`; `apps/backend/migrations/20261011120000_0208_receive_delivery_accounting.ts`; `apps/backend/migrations/20261029150000_0227_receive_held_recovery_foundation.ts` |
| Identity / reservations / removal | `apps/backend/migrations/20260603204702_0115_create_inventory_units.ts`; `apps/backend/migrations/20260809160500_0142_create_pick_reservation_allocations.ts`; `apps/backend/migrations/20260814130000_0147_add_pick_removal_movement_type.ts`; `apps/backend/migrations/20260814144000_0148_add_fulfillment_removal_movement_type.ts`; `apps/backend/migrations/20261119120000_0234_pick_quantity_custody.ts` |
| Free placement / Problem Bin | `apps/backend/migrations/20261125190000_0235_free_stow_operations.ts`; `apps/backend/migrations/20261126190000_0236_problem_bin_registration.ts`; `apps/backend/migrations/20261129120000_0240_problem_bin_registration_sql_guards.ts`; `apps/backend/migrations/20261206130000_0247_problem_bin_terminal_noncommitment.ts` |
| Recount / presence | `apps/backend/migrations/20260820170000_0153_create_inventory_recount_tasks.ts`; `apps/backend/migrations/20261207130000_0248_recount_operation_recovery.ts`; `apps/backend/migrations/20261207140000_0249_problem_bin_physical_presence.ts` |
| Pack exception integration | `apps/backend/migrations/20261203120000_0243_pack_outbound_custody.ts`; `apps/backend/migrations/20261203130000_0244_pack_exception_cycle_foundation.ts`; `apps/backend/migrations/20261205130000_0246_pack_atomic_resolution.ts`; `apps/backend/migrations/20261208120000_0250_problem_center_loss_authority.ts` |
| Carrier / Shopify fulfillment | `apps/backend/migrations/20260603141001_0113_carrier_integration.ts`; `apps/backend/migrations/20261126120000_0236_carrier_label_purchase_attempts.ts`; `apps/backend/migrations/20261128120000_0238_order_line_shopify_fulfillments.ts`; `apps/backend/migrations/20261130120000_0240_shopify_fulfillment_writebacks.ts`; `apps/backend/migrations/20261201120000_0241_shopify_writeback_recovery.ts`; `apps/backend/migrations/20261202120000_0242_shopify_writeback_locator_paging.ts`; `apps/backend/migrations/20270109120000_0285_shopify_fulfillment_link_recovery.ts` |
| Returns | `apps/backend/migrations/20260702213502_0118a_return_jobs_carrier_event_fk.ts`; `apps/backend/migrations/20260704155601_0122_return_jobs_carrier_linkage.ts` |

### C3. Existing regression locators — not executed here

| Boundary | Representative existing tests |
|---|---|
| Catalog / initial sync | `tests/integration/shopify/catalog-lifecycle-gh1262.test.ts`; `tests/integration/lifecycle/zero-product-initial-sync.test.ts`; `tests/contract/shopify-sync-no-first-edge-index.contract.test.ts` |
| Purchasing | `tests/integration/suppliers/po-create-gh1262-s1.test.ts`; `tests/integration/suppliers/sourcing-targeted-contract.test.ts`; `tests/integration/suppliers/sourcing-worklist-contract.test.ts` |
| Receive and held recovery | `tests/integration/wms/receive-close-safe-gh1243.test.ts`; `tests/integration/wms/receive-outstanding-gh1245.test.ts`; `tests/integration/wms/receive-held-resolution-s4-5-i2.test.ts` |
| Stow / publication | `tests/integration/wms/stow-receive-lineage-contract.test.ts`; `tests/integration/wms/stow-shopify-push-trigger-contract.test.ts`; `tests/integration/wms/stow-location-capacity-s1.test.ts` |
| Pick / custody / Pack | `tests/integration/wms/pick-unit-lineage.test.ts`; `tests/integration/wms/pack-order-session-b2-1.test.ts`; `tests/integration/wms/pack-lock-order-p1-dl.test.ts`; `tests/integration/wms/pack-auto-complete-sf-pack-ux-01.test.ts` |
| Ship / Shopify / Outbound | `tests/integration/wms/shipment-integrity-hardening-035.test.ts`; `tests/integration/wms/commercial-physical-integrity-034.test.ts`; `tests/integration/wms/shopify-fulfillment-line-integrity-033.test.ts`; `tests/integration/orders/outbound-read-model.contract.test.ts` |
| Carriers | `tests/integration/wms/label-purchase-safety-b.test.ts`; `tests/integration/webhooks/carrier-tracking-recovery-1114.test.ts`; `tests/integration/workers/carrier-tracking-reconciliation-1114.test.ts` |
| Scan & Act / recount | `tests/integration/wms/free-stow.rc02.test.ts`; `tests/integration/wms/free-stow-concurrency.rc02.test.ts`; `tests/integration/wms/problem-bin-registration.test.ts`; `tests/integration/wms/recount-integrity-rc04.test.ts`; `tests/integration/wms/scan-info.rc05.test.ts`; `tests/integration/wms/recount-operation-recovery-rc1330.test.ts` |
| Floor hierarchy | `tests/integration/floor-planning/location-hierarchy-1305.test.ts`; `tests/integration/floor-planning/location-hierarchy-migration-1305.test.ts` |
| Returns | `tests/integration/returns/returned-undelivered-contract.test.ts`; `tests/integration/wms/return-restock-release-capacity-1145a.test.ts`; `tests/contract/returns-commercial-access.contract.test.ts` |

Select further tests from the changed source contract before future verification. This is a representative index, not an exhaustive coverage or certification matrix.

### C4. Retained evidence and certification limits

Local evidence references are retained paths, not repository files or publicly accessible certificates:

| Evidence | What it establishes / limitation |
|---|---|
| `/Users/miladarbabi/Codes/evidence/SF-PACK-B2-1-INDEPENDENT-REVIEW-FINDINGS-CLOSURE-001/attempt-01/console-fc2.txt` and `source-manifest-fc2.sha256` | Prior disposable integration run: 17 suites; 213 passed, 15 skipped. In the preceding Ship audit, current Ship confirmation, writeback, shipment-integrity test, handoff controller and packed-fulfillment test hashes matched; related ledger/physical-removal files differed. Not a blanket integrated-base result or proof of new replacement/partial Ship behavior. |
| `/Users/miladarbabi/Codes/SF-PACK-POSTGRESQL-CERTIFICATION-001-A01-evidence/` | Retained Pack PostgreSQL execution artifacts, including isolation/source/migration records. A final RUNNER_DONE marker is not itself an accepted certification or release decision. Preserve existing accepted scope; do not infer entire WMS coverage. |
| `/Users/miladarbabi/Codes/evidence/SF-PACK-B2-1-S3-LIVE-CERTIFICATION-001/attempt-01/s3-result.json` | Named live attempt is present, but its report status is STOPPED and role verification is limited. Do not equate its directory name with a complete final certificate. This does not revoke later owner acceptance recorded elsewhere. |
| `/Users/miladarbabi/Codes/preservation/SF-INTEGRATION-FINAL-BROWSER-ACCEPTANCE-001/README.md` | Environment-readiness record for checkpoint `14f96617287ae4ae55c0809e5a0e0bf597b1b8fe`, restricted sf_app and disposable topology. Readiness is not completed scenario acceptance and is not the final baseline SHA. |
| `/Users/miladarbabi/Codes/preservation/SF-PACK-SCANACT-RELEASE-HOUSEKEEPING-001/preservation-manifest.json`, `remote-main.json`, `release-and-primary.bundle` | Preserved WIP/evidence and recorded release-lineage checkpoint at `45d1555e`. Prior housekeeping reconciliation verified all 18 manifest files. The remote-main snapshot is historical integration evidence, not current production state or certification of every component. |
| `SF-SHIP-OPERATIONS-AUDIT-001`, prior owner conversation | Read-only Ship source findings used in B10–B13. Report persisted in conversation; no standalone evidence artifact was written. It is not a Ship certification. |

**Certified and released classification:** existing owner-accepted Pack and Scan & Act scope is inherited from the owner context; a fresh complete-WMS certificate and exact accepted-scope-to-release artifact were not established in this documentation run. No workflow is newly promoted to that classification here. **Implemented but not certified** is the conservative status for source-only coverage; Ship, split dispatch and Returns ownership consolidation are **partially implemented** as described; net-new Ship execution UI and future carrier expansion are **planned or missing**; provider/printer/current production behavior is **unverified external behavior**.

## D. Detailed lifecycle diagrams

All diagrams depict this baseline. Dashed edges identify limited, uncertain or incomplete paths. No diagram asserts newly proven runtime atomicity, concurrency or provider acceptance.

### D1. LSU physical custody lifecycle

```mermaid
flowchart LR
  Mint["Receive unit record"] --> Received["received at ROOT / inbound lineage"]
  Mint --> Held["held Receive unit"]
  Held --> HeldBin["held at Problem Bin; held_placed_at; outside sellable truth"]
  HeldBin --> Recover["source-specific authorized recovery"]
  Bin["quarantined stock / outbound Problem Bin custody"] --> Recover
  Recover --> Stowed["stowed location custody"]
  Received --> Stowed
  Received --> Picked["picked: exact lineage or inferred settlement"]
  Stowed --> Picked
  Recover --> Picked
  Replacement["replacement acquisition evidence"] --> Picked
  Picked --> Packed["packed after required verification"]
  Packed --> Shipped["shipped via order Pick custody selection"]
  Packed -.-> ReplacementGap["replacement-only units omitted by Ship selector"]
  Picked --> Bin
  Stowed --> Bin
  Packed --> Bin
  Bin --> Lost["discarded or written_off; source-specific authority"]
  HeldBin --> Lost
```

Not every unit follows every edge. Held Receive placement retains held status; its recovered Stow writes an inbound_purchase credit directly at the destination before marking the unit stowed. Held recovery, outbound custody and generic stock registration have separate eligibility. Returns' generic restock path is not drawn as an exact same-LSU shipped-to-stowed transition because that guarantee was not established.

### D2. Order fulfillment lifecycle — separate state machines

```mermaid
flowchart TD
  Order["Local order identity"] --> Release["Warehouse release / reservation"]
  Release --> Picking["picking"]
  Picking --> Picked["picked / batch pick_complete"]
  Picked --> Packing["order packing session"]
  Packing --> Packed["packed"]
  Packed --> Physical["shipped after physical confirmation"]
  Packed -.-> Partial["partially_shipped: boolean-only limited path"]
  Physical --> Intent["eligible full-shipment writeback intent"]
  Intent --> Provider["Shopify request after commit"]
  Provider --> Evidence["Shopify fulfillment evidence / echo"]
  External["External Shopify fulfillment"] --> Evidence
  Evidence --> Ledger["line fulfillment ledger"]
  Ledger --> Commercial["pending / partially_fulfilled / fulfilled"]
  Cancel["Shopify fulfillment cancellation"] --> Ledger
  Ledger --> Mismatch["reconciliation / mismatch attention when needed"]
```

Commercial fulfillment may occur before local shipment. Cancellation can change commercial truth without restocking or undoing physical departure. There is deliberately no commercial-fulfilled → physical-shipped arrow.

**External fulfillment and stock (D6, GH-1391; owner-approved 2026-12-22).** Shopify's status and demand are always applied. Stock is deducted only when nothing suggests the units already left the ledger. If a bin was counted after they could have left, or units of the product went missing while the order was open, nothing is deducted: the order's reservation ends and one review is raised per order line. Shopify's times alone never decide this. The units under review are withheld from availability by a ledger reservation the review owns, as far as its bins have free stock. A committed count of every bin the review concerns, taken after it was raised, settles it and releases them. Other incidents and reservations keep blocking corrections. A stock reduction found by a count is not published to Shopify while it may repeat one Shopify made when an order was placed. What happens to unit records is ratified but not built: [recount playbook](../playbooks/inventory_recount_playbook.md), "Unit records after a direct Shopify fulfilment".

### D3. Inventory movement lifecycle

```mermaid
flowchart TD
  Receipt["Receive close: inbound_purchase +"] --> Ledger["append-only inventory_movements"]
  Opening["approved opening_inventory_reconcile / opening_balance"] --> Ledger
  Reserve["release: reservation_hold +"] --> Ledger
  Transfer["Stow / free placement: location_transfer debit and credit"] --> Ledger
  Pick["Pick: pick_removal minus; reservation_release minus"] --> Ledger
  External["eligible external fulfillment: net fulfillment_removal minus"] --> Ledger
  Return["Return restock Stow: refund_return +"] --> Ledger
  Correct["reviewed recount: reconciliation_correction"] --> Ledger
  Loss["authorized loss / custody-specific compensators"] --> Ledger
  Ledger --> Replay["movement-type-aware physical and reservation replay"]
  Replay --> Truth["inventory_truth by shop / variant / location"]
  Truth --> Capacity["eligible release capacity"]
  Observation["Shopify inventory observation"] --> Events["domain event audit only"]
  Economic["economic sale"] --> EconomicOnly["not a new physical Pick debit"]
```

Historical `sale` with `triggered_by=pick_scan` is replay-compatible physical evidence; ordinary economic sale is excluded from on-hand reconstruction. Pack/Ship do not add another Pick debit. Not every emitted legacy movement type is necessarily included in replay: inspect the replay CASE expression before interpreting it as physical stock.

### D4. Problem Center and exception recovery pathways

```mermaid
flowchart TD
  Receive["Receive held capture"] --> Held["held-unit incident and custody"]
  Pick["Pick shortage / execution exception"] --> Incident["Problem Center incident"]
  Stow["Stow exception"] --> Incident
  Report["Scan and Act Report a Problem"] --> Registration["verified exact / cohort physical registration"]
  Pack["Pack exception cycle"] --> Outbound["outbound custody / replacement / loss evidence"]
  Held --> Review["current authorized solver; management for loss"]
  Incident --> Review
  Registration --> Review
  Outbound --> Atomic["authorized atomic order resolution"]
  Review --> Recovery["eligible release / recovery / re-stow"]
  Review --> Loss["authorized write-off / discard"]
  Atomic --> Verify["fresh Pack verification epoch"]
  Recovery --> Work["source workflow or stock"]
  Returns["Returns repackable / shortfall branches"] -.-> Incident
```

Incident creation alone is not stock removal, physical receipt, recovery success or permission to write off. The Returns edge documents existing legacy coupling, not a proposed ownership change.

### D5. Shopify and carrier integration boundaries

```mermaid
flowchart LR
  Shopify["Shopify"] --> Ingress["verified webhook / sync ingress"]
  Ingress --> Catalog["catalog identity writer"]
  Ingress --> Events["domain events and projection"]
  Events --> Commercial["commercial line fulfillment"]
  Ingress --> Observe["inventory observation; no physical correction"]
  Stow["committed eligible inbound Stow"] --> InventoryPush["Shopify inventory publication"]
  Recount["committed recount / recovery intent"] --> OtherPush["dedicated publication services"]
  InventoryPush --> Shopify
  OtherPush --> Shopify
  Ship["committed physical shipment"] --> Queue["durable Shopify writeback intent"]
  Queue --> Shopify
  Label["explicit label request"] --> Guard["purchase flag + durable attempt + prerequisites"]
  Guard --> Carrier["Shippo / Sendcloud"]
  Carrier --> Stored["Persisted purchased label / tracking evidence"]
  Stored --> Reuse["Implemented existing-label reuse and status reads"]
  ExternalTool["External carrier-tool fallback"] -.-> MissingRegistration["General external-label registration missing"]
  Carrier --> Tracking["authenticated observation / reconciliation read"]
  Tracking --> Handoff["mapped physical movement can confirm Ship"]
  Tracking --> Returns["delivery recovery / Return Job evidence"]
```

Provider acceptance, delivery and physical printer output are external evidence classes. A label announcement is not carrier possession; provider calls in this diagram were not executed by the documentation run.

### D6. Pack → Ship → Outbound sequence

```mermaid
sequenceDiagram
  participant P as Pack operator and UI
  participant API as WMS API and services
  participant DB as Tenant database
  participant H as Manual API caller or mapped carrier event
  participant S as Shopify
  participant W as Recovery worker
  participant O as Outbound reader
  P->>API: Final required contents verification
  API->>DB: Close order Pack and session; status packed
  Note over API,DB: No shipment or Shopify fulfillment at Pack close
  H->>API: Confirm physical handoff
  API->>DB: Lock order and warehouse status
  alt Already shipped
    DB-->>API: Idempotent no-op
  else Full eligible shipment
    API->>DB: Set physical statuses and eligible Pick-custody units
    API->>DB: Commit durable writeback intent with shipment
    API->>S: Post-commit exact-scope fulfillment request
    alt Confirmed response
      API->>DB: Record succeeded attempt and echo identity
    else Unknown response
      API->>DB: Record uncertain; do not blindly resend
      W->>S: Read evidence for reconciliation
      W->>DB: Record supported outcome or keep unresolved
    end
  else Partial boolean path
    API->>DB: Order and lines partially_shipped; no unit selection or writeback
  end
  S-->>API: Fulfillment webhook / ingested evidence
  API->>DB: Commercial projection separate from physical shipment
  O->>DB: Shipped-only read model with latest tracking
  Note over P,O: Ship execution UI is missing; partial/replacement gaps remain
```

The diagram abstracts internal service calls; Outbound accesses the database through its authenticated API, not directly from the browser. The manual caller is an existing API capability, not a claimed current Ship UI.

### D7. Scan & Act cross-module pathways

```mermaid
flowchart TD
  Hub["Free Scan / Scan and Act launcher"] --> Access["child role / tier / flag checks"]
  Access --> Place["Place and Move Stock"]
  Access --> Count["Count and Reconcile"]
  Access --> Problem["Report a Problem"]
  Access --> Info["Scan Info"]
  Place --> Preview["source / destination / exact or quantity proof"]
  Preview --> Move["locked conserved transfer and receipt"]
  Count --> Findings["blind count and findings"]
  Findings --> Review["authorized review and correction commit"]
  Problem --> Custody["exact or eligible cohort Problem Bin registration"]
  Custody --> PC["authorized Problem Center resolution"]
  Info --> Identify["read-only shared identity / stock result"]
  Move --> Outcome["same-operation outcome and recovery"]
  Custody --> Outcome
  Findings --> Outcome
  Outcome --> Fence["unknown stays fenced; supported terminal proof only"]
  Quick["Quick Scan read-only identification"] --> Identify
  Quick --> Action["separate permitted task entry"]
```

Replacement Finder as a fifth independent launcher tile and global automatic LSU dispatch are separately deferred directions (#1336/#1338), not implied by the four implemented modes or Quick Scan's explicit action affordance.

## E. Unresolved uncertainties and boundaries

1. Exact certified-and-released scope mapping must come from the accepted evidence/release record; this source snapshot and retained readiness records alone cannot fill that gap. Do not restart unchanged certification merely because this document was updated.
2. Ship execution UI, quantity-bearing partial dispatch, replacement-unit shipping and approved reduced-order writeback remain incomplete. No Ship design is ratified by these findings.
3. Current deployed flags, schema, provider permissions/account origin support, external publication convergence and physical printer/scanner behavior were not inspected.
4. Returns owns post-shipment recovery as a product boundary, but repackable/shortfall writers retain legacy Problem Center coupling; automatic reship/refund is not established by a decision name.
5. Source route comments and older blueprints contain stale Starter/Core language. The current capability registry, route chain and service authority together describe implementation; changing the commercial policy is outside this documentation update.
6. Existing issue bodies (#1114, #1120, #1332, #1336, #1338 and #1340) can be historical, incomplete or deferred. They are provenance/follow-up references, not authority to duplicate integrated implementation or claim native acceptance.
7. Exact versus inferred Stow identity and native-client compatibility retain their existing evidence limits. No generic barcode, minted LSU or label acknowledgement is promoted to an exact physical scan by this map.

---

## Historical decision record — r0–r9

The original text below is preserved as dated decision/provenance material. Its DRAFT, PLANNED, RED, WIP, release claims and line numbers refer to the original audited worktree. They are not current baseline status. Current source descriptions above do not silently alter owner-ratified invariants recorded below.

<details>
<summary>Expand original identity and Pack decision contract (r0–r9)</summary>

# WMS End-to-End Decision Contract — Receive → Stow → Pick → Pack → Ship

- **Issue:** SF-WMS-E2E-DECISION-MAP-01
- **Status:** 🟡 DRAFT — awaiting owner review. Not ratified. Nothing in this document authorizes implementation.
- **Revision:** r9 (2026-11-24). Lead-approved contract alignment (SF-PACK-B2-1-R9-CONTRACT-ALIGNMENT-001), accepting SF-PACK-B2-1-PLO2-RECONCILIATION-001: PLO-2 retains the mandatory sorted tenant order anchors → batch → current-session fence prefix and withdraws only universal downstream status-before-unit ordering in favor of established transaction-specific inventory/custody lock contracts. Formal owner ratification and separate independent CERT-01 delta certification remain pending. No production-source correction or roadmap change is authorized; all other r3–r8 decisions are preserved.
- **Previous revision:** r8 (2026-11-24). Adds to §L2.11 the owner/lead-approved Pack lock-order rule **PACK-LOCK-ORDER-1** (PLO-1 to PLO-10) that resolves the confirmed release-blocking defect **P1-DL** (Pack holds `pick_batches` while its foreign-key checks wait on `orders`; cancellation and Pick take `orders → pick_batches`) (SF-PACK-B2-1-P1-DL-CONTRACT-RED-001). Withdraws only the r5/IMPL-B lock-order statement that Pack "never locks `orders`". All r3 to r7 decisions are unchanged.
- **Earlier revision:** r7 (2026-11-24). Adds to §L2.11 the decision-only order sessions and Pack-work activation rules DO-1 to DO-10 (SF-PACK-B2-1-DECISION-ACCESS-INTEGRATION-001), recording the approved SF-PACK-B2-1-DECISION-ACCESS-CORRECTION-001 decision and the backend integration rules that remain open. All r3 to r6 content is unchanged.
- **Earlier revision:** r6 (2026-11-23). Corrects §L2.11 **B2-S7 and OD-4** to the owner/lead-ratified **authorize → takeover only** model (SF-PACK-B2-1-ORDER-SESSION-CONTRACT-CORRECTION-001): there is no direct supervisor takeover before expiry. Records IMPL-C acceptance requirements, including the invoice-on-open issue (D-C), as acceptance criteria rather than new product decisions. All other r3 to r5 content is unchanged.
- **Earlier revision:** r5 (2026-11-23). Added §L2.11: owner-ratified **order-scoped** Pack sessions B2-S1 to B2-S13 and decisions OD-1 to OD-6 (SF-PACK-B2-1-ORDER-SESSION). In §L2.10 the batch-level rows B2-D1, B2-D3, WMS-E2E-PAK-31, PAK-32 and PAK-34 are **SUPERSEDED**; B2-D2, B2-D4 to B2-D8 and PAK-30, 33, 35, 36 are retained (PAK-30, 33, 36 re-scoped to the order). r3/r4 content is otherwise unchanged: WMS-E2E-PAK-20, UQ-01 (Option D), UQ-07 and B1 per-order commercial metering remain as recorded. The rest of the document remains DRAFT.
- **Audited tree:** branch `audit/sf-pack-ux-01-red-20261119`, HEAD `9e94100cc49b6779e1b2fc46188c6283f0ebfcec`, **plus uncommitted Pack WIP** (SF-PACK-UX-01). Line numbers below refer to the working tree at audit time.
- **Return point:** **SF-PACK-LSU-ENFORCEMENT-01** (see §L2.7 and §L3.4).
- **Scope:** identity provenance foundation only. This is not a WMS redesign. Carton tracking is recorded as PLANNED and is not designed here.

### Status vocabulary

| Tag | Meaning |
|---|---|
| `IMPLEMENTED` | Behaviour confirmed in source at the audited tree. |
| `TESTED` | A named regression test exists. **Not re-executed in this audit** (no DB provisioning was authorized). |
| `RED` | A contract test exists that is expected to fail until implementation. |
| `WIP` | Uncommitted change in the audited worktree. Not released. |
| `PLANNED` | Owner-approved direction. **Not implemented.** |
| `GAP` | Source behaviour contradicts a ratified rule or this contract's provenance principle. |
| `UNRESOLVED` | Needs an owner decision. |

---

## 0. The identity question this contract answers

> How does LaSyncro distinguish an LSU that was **physically scanned** from an LSU that was **internally assigned** behind a generic product barcode?

**Short answer (source-confirmed):**

1. The **only** runtime signal that a unit identity came from a physical LSU scan is the resolver's `resolution_method === 'unit_barcode'` (`apps/backend/src/services/wms/barcodeResolution.service.ts:36`, `:63`). Every generic namespace (EAN/UPC `barcode`, `sku`, `external_variant_id`, LSP `product_barcode`) **also** returns a `lasyncro_unit_id`: a candidate chosen by `resolveAvailableUnitForVariant` (`barcodeResolution.service.ts:85`), with `received` units first and then the lowest `receive_sequence`.
2. That signal is **not persisted** and **not sent** to Stow or Pick. `POST /stow-tasks/:id/confirm` and `POST /pick/scan` accept only unit IDs (`wms.controller.ts:3245`, `:4041`). Provenance therefore depends on the **calling client**:
   - **Pick (web and mobile)** forwards a unit ID only when `resolution_method === 'unit_barcode'` (`modules/wms/src/ui/pages/PickSessionPage.tsx:848`, `apps/mobile/src/screens/PickBriefScreen.tsx:118`). The result is persisted as `pick_scan_unit_lineage`, which is *client-asserted exact, server-validated for eligibility*.
   - **Stow (web)** forwards the resolver candidate **regardless of method** (`StowSessionPage.tsx:1064`; behaviour pinned by `tests/unit/ui/wms/StowSessionPage.expected-units-lsu-visibility-01.test.tsx:141`). Inbound Stow placement identity is therefore **inferred** when the operator scanned a product barcode.
   - **Pack free-scan** is the only surface where the **server sees the raw scanned value** (`wms.controller.ts:1765`). It accepts only `LSU-` and `LSO-` prefixes and rejects everything else (`:2212`).
3. Persisted evidence that keeps the distinction **today**:
   - `pick_scan_unit_lineage`: exact LSU evidence at Pick (migration `0204`).
   - `pick_scan_unit_settlement`: units consumed **by quantity**, explicitly *not individually verified* (migration `0234`).
   - `inventory_units.identity_unverified`: siblings whose identity is no longer trusted after a quantity settlement (migration `0234`).
   - `inventory_units.label_printed_at`: an **operator acknowledgement** that a label was printed and attached. It is not a scan.
   - Nothing at Receive or Stow records scan provenance.

---

## L0 — Master Receive → Ship workflow

```mermaid
flowchart LR
  subgraph R["RECEIVE"]
    R1["Inspect line<br/>mint 1 LSU record per accepted unit<br/>(E1 RECORD)"]
    R2{"Usable external<br/>variants.barcode?"}
    R3["Operator acknowledges labels<br/>printed + attached<br/>(E2 LABEL-ACK)"]
    R4["Close job<br/>inbound_purchase → WH-ROOT<br/>inbound_stock Stow task"]
    R1 --> R2
    R2 -- "yes: no label required" --> R4
    R2 -- "no" --> R3 --> R4
  end
  subgraph S["STOW"]
    S1["Scan bin, then scan item"]
    S2{"Raw scan<br/>is LSU-?"}
    S3["Exact unit moved<br/>(E5 EXACT, client-asserted)"]
    S4["Resolver candidate moved<br/>(E4 INFERRED) ⚠ GAP-STOW-01"]
    S1 --> S2
    S2 -- yes --> S3
    S2 -- "no: EAN/LSP/SKU" --> S4
  end
  subgraph P["PICK"]
    P0{"Eligible LSU records<br/>at allocation location?"}
    P1["≥1 raw LSU scan required<br/>→ pick_scan_unit_lineage (E5)"]
    P2["Remainder settled by count<br/>→ pick_scan_unit_settlement (E4)"]
    P3["Product-only pick<br/>(E3 VARIANT)"]
    P0 -- yes --> P1 --> P2
    P0 -- no --> P3
  end
  subgraph K["PACK"]
    K0{"Line carries labelled<br/>Pick evidence?"}
    K1["Per-LSU verification<br/>(SF-PACK-LSU-ENFORCEMENT-01, RED)"]
    K2["Generic quantity count"]
    K3["Final verified scan closes Pack<br/>(SF-PACK-UX-01, WIP)"]
    K0 -- yes --> K1 --> K3
    K0 -- no --> K2 --> K3
  end
  subgraph H["SHIP"]
    H1["Carrier label / ship confirmation<br/>(out of scope here)"]
  end
  R4 --> S1
  R4 -. "root stock may be picked<br/>without Stow (A18)" .-> P0
  S3 --> P0
  S4 --> P0
  P1 --> K0
  P3 --> K0
  K3 --> H1
```

### Evidence classes (used throughout)

| Class | Name | Proves | Never proves | Persisted as |
|---|---|---|---|---|
| E0 | NONE | — | anything | — |
| E1 | RECORD | An LSU identity was minted for an accepted unit | That a label exists on any box | `inventory_units` row |
| E2 | LABEL-ACK | Operator states labels were printed **and** attached for a line | Which physical box carries which LSU | `inventory_units.label_printed_at` |
| E3 | VARIANT | The scanned object is this variant | Which unit | not persisted as provenance |
| E4 | INFERRED-UNIT | A unit **record** was consumed (FIFO, resolver candidate, quantity settlement) | That this specific unit was handled | `pick_scan_unit_settlement` (Pick only); **nothing** at Stow |
| E5 | EXACT-SCAN | An `LSU-` label was scanned | Server-side, only at Pack free-scan; elsewhere client-asserted | `pick_scan_unit_lineage`; `pack_scan_log.lasyncro_unit_id` |

**WMS-E2E-ID-00 (principle, this contract):** An E4 identity must never be recorded, displayed or consumed as E5. An E1 or E2 record must never be treated as a physical scan.

---

## L1 — Workflow decision diagrams

### L1.1 Receive

```mermaid
flowchart TD
  A["inspectReceiveJobLine<br/>receiveJob.service.ts:555"] --> B["batchConfirmUnits: N accepted → N LSU rows<br/>status=received, location NULL, label_printed_at NULL<br/>receiveJob.service.ts:669 / inventoryUnit.service.ts:91"]
  A --> Bh["held units → mintHeldUnits (status=held)<br/>outside truth/Stow until recovery"]
  B --> C{"evaluateReceiveJobBarcodeReadiness<br/>receiveBarcodeReadiness.service.ts:185"}
  C -- "trim(variants.barcode) non-empty" --> D["ready: external_barcode<br/>(no LSU label required)"]
  C -- "all accepted units label_printed_at NOT NULL" --> E["ready: labels_acknowledged"]
  C -- "otherwise" --> F["barcode_assignment<br/>(blocks close)"]
  F --> G["POST …/unit-labels/printed<br/>httpAcknowledgeUnitLabelsPrinted wms.controller.ts:6510<br/>→ markLabelsPrinted inventoryUnit.service.ts:435"]
  G --> C
  D --> H["closeReceiveJob receiveJob.service.ts:868<br/>inbound_purchase +qty @ WH-ROOT (:1032)<br/>barcode_print_jobs row (:1097, non-authoritative)<br/>inbound_stock Stow task (:1126)"]
  E --> H
```

### L1.2 Barcode resolution

```mermaid
flowchart TD
  S["scanned value"] --> L{"prefix"}
  L -- "LSU-" --> U["inventory_units exact lookup<br/>method=unit_barcode (E5)"]
  L -- "LSO-" --> X["null (invoice; handled by Pack free-scan)"]
  L -- "LSP-" --> P["variants.lasyncro_barcode<br/>method=product_barcode (E3)<br/>+ candidate unit (E4)"]
  L -- "other" --> G{"legacy_barcode_fallback_enabled?"}
  G -- false --> N["null"]
  G -- true --> E["identity map / variants.barcode → barcode<br/>→ external_sku → sku<br/>→ external_variant_id<br/>(E3) + candidate unit (E4)"]
  P --> C["resolveAvailableUnitForVariant :85<br/>status IN (received, stowed)<br/>ORDER BY received first, receive_sequence ASC<br/>no location, line, label or identity_unverified filter"]
  E --> C
```

### L1.3 Stow (inbound_stock)

```mermaid
flowchart TD
  A["Operator scans item"] --> B["/barcode/resolve"]
  B --> C{"requiresExactUnit(task)?<br/>(recovery triggers only)"}
  C -- yes --> D["candidate must be in task.unit_ids"]
  C -- "no (inbound_stock)" --> E["forward resolved.lasyncro_unit_id<br/>whatever resolution_method was<br/>StowSessionPage.tsx:1064"]
  E --> F["POST /stow-tasks/:id/confirm<br/>body: quantity_placed, lasyncro_unit_id only<br/>wms.controller.ts:3245"]
  D --> F
  F --> G["confirmStow: unit must match shop + variant + task line<br/>+ status=received + location NULL<br/>else INBOUND_LSU_MISMATCH stow.service.ts:421"]
  G --> H["−1 ROOT / +1 bin location_transfer, reference=inventory_units.id<br/>unit → stowed @ bin"]
  H --> I["identity_unverified cleared for that unit<br/>stow.service.ts:852 ⚠ GAP-STOW-01"]
```

### L1.4 Pick

```mermaid
flowchart TD
  A["Allocation (batch, line, location, qty)"] --> B["unit_scan_required = LEAST(1, qty, eligible LSU rows)<br/>wms.controller.ts:567 (no label_printed_at filter)"]
  B --> C{"eligible LSU rows > 0?"}
  C -- no --> D["product scan (E3) + count<br/>no unit lineage"]
  C -- yes --> E["≥1 LSU forwarded only if resolution_method=unit_barcode<br/>PickSessionPage.tsx:848"]
  E --> F["resolvePickUnits pickLocationTruth.service.ts:239<br/>provided LSUs must be eligible at location"]
  F --> G["scanned → pick_scan_unit_lineage (E5) :566"]
  F --> H["min(qty, eligible) − scanned → pick_scan_unit_settlement (E4) :571"]
  F --> I["remaining siblings → identity_unverified=true"]
  G & H & D --> J["pick_removal −qty @ location; reservation_release<br/>pickScan.service.ts:451<br/>pick_scan_log.lasyncro_unit_id = first scanned LSU only (:601)"]
```

### L1.5 Pack (audited tree incl. WIP)

```mermaid
flowchart TD
  A["Pack line"] --> B{"has_tracked_unit<br/>= pick_scan_log.lasyncro_unit_id IS NOT NULL<br/>wms.controller.ts:1541 / :2144"}
  B -- yes --> C["UI scan mode: free-scan raw LSU-"]
  B -- no --> D["UI count mode: POST /pack/scan qty<br/>PackSessionPage.tsx:147"]
  C --> E{"LSU in pick_scan_unit_lineage<br/>for this batch/line?"}
  E -- yes --> F["pack_scan_log(unit) ; unit → packed"]
  E -- "no (e.g. settled unit)" --> G["409 no_pick_record :1974<br/>→ RED test C"]
  D --> H["/pack/scan carries no unit identity<br/>server does not check whether line is labelled<br/>→ RED test A"]
  H --> I["ALL picked units of the variant shop-wide → packed<br/>packScan.service.ts:318-321 ⚠ GAP-PACK-02"]
  F & I --> J["closeOrderPackIfComplete (WIP) packScan.service.ts:95"]
```

---

## L2 — Numbered behavioural and inventory contracts

Each row: **ID — rule — authority — status — evidence.**

### L2.1 Namespaces (ratified)

| ID | Rule | Authority | Status |
|---|---|---|---|
| WMS-E2E-ID-01 | `LSU-` = exact physical unit; `LSP-` = catalog variant; EAN/UPC/SKU = merchant/platform identity; `LSO-` = order/parcel. Never collapsed. | BARCODE-LIFECYCLE-01 §10.1 (GH-1085), `docs/playbooks/wms_barcode_identity_resolution_playbook.md` | IMPLEMENTED |
| WMS-E2E-ID-02 | Generic identifier (incl. LSP) = **variant evidence**; raw `LSU-` scan = **physical-unit evidence**; `reservation_allocation_id` = reservation ownership evidence. A resolver candidate behind a generic scan must not be promoted to exact-unit evidence. | INV-RES-01 §9 and §10.6 of the same playbook | IMPLEMENTED at Pick; **GAP at Stow** (GAP-STOW-01) |

### L2.2 Receive

| ID | Rule | Status | Evidence |
|---|---|---|---|
| WMS-E2E-RCV-01 | One LSU **record** is minted per accepted unit at line inspection, deterministically: `SHA256(shop:line:seq)[0:8]`. A record is E1 only. | IMPLEMENTED | `inventoryUnit.service.ts:91`, `receiveJob.service.ts:669` |
| WMS-E2E-RCV-02 | Label generation (GET unit-labels PDF) never mutates `label_printed_at`. | IMPLEMENTED | `wms.controller.ts:6497-6508` (doc-comment) |
| WMS-E2E-RCV-03 | `label_printed_at` is a **line-level operator acknowledgement** (E2). It is **not a scan**. All units of the line are stamped together; there is no per-unit attachment verification. | IMPLEMENTED | `wms.controller.ts:6510`, `inventoryUnit.service.ts:435` |
| WMS-E2E-RCV-04 | A line is Stow-ready if it has a usable external `variants.barcode`, **or** every accepted unit carries `label_printed_at`, **or** (GH-1396) an operator confirmed that the line's `LSP-` product code is in place (`receive_job_lines.product_code_confirmed_at` / `_by`). Printing or minting the code, LSU-row existence and `barcode_print_jobs` do not count. Held units always need their own label. | IMPLEMENTED | `receiveBarcodeReadiness.service.ts`, migration 0290 |
| WMS-E2E-RCV-05 | **Products can be received without any physical LSU label** when a usable external barcode exists (Class A), or when the product code is confirmed for barcode-less stock (GH-1396). Their LSU records exist (E1) with `label_printed_at = NULL`; neither route sets it. | IMPLEMENTED (by design) | as RCV-04 |
| WMS-E2E-RCV-06 | Inventory effect: at close, one `inbound_purchase` per (job, variant) at `WH-{shop}-ROOT`; units stay `received` with `current_location_code = NULL` ("not on a shelf"). | IMPLEMENTED | `receiveJob.service.ts:1032`; `docs/playbooks/stow_lsu_01_received_unit_source_fallback_2026_08_11.md` |

### L2.3 Barcode resolution

| ID | Rule | Status | Evidence |
|---|---|---|---|
| WMS-E2E-RES-01 | Precedence: LSU → LSO (null) → LSP (before the legacy gate; a miss never falls through) → legacy barcode → SKU → external variant ID, gated by `legacy_barcode_fallback_enabled`. | IMPLEMENTED | `barcodeResolution.service.ts:42-253` |
| WMS-E2E-RES-02 | Non-LSU resolutions attach an **auto-selected candidate** unit (E4) from `received` first, then `stowed`, by `receive_sequence`. There is no location, Receive line, label or `identity_unverified` filter. | IMPLEMENTED | `barcodeResolution.service.ts:85-94` |
| WMS-E2E-RES-03 | `resolution_method` is the only provenance discriminator. It is returned by `/barcode/resolve` and **not persisted** by any downstream writer. | IMPLEMENTED | `wms.controller.ts:4009` |

### L2.4 Stow

| ID | Rule | Status | Evidence |
|---|---|---|---|
| WMS-E2E-STW-01 | `inbound_stock`: one confirmation = one unit ID, quantity 1. The unit must match shop + variant + task Receive line + `received` + location NULL, and is locked before mutation. | IMPLEMENTED | `stow.service.ts:384-422`; BARCODE-LIFECYCLE-01 §10.4 |
| WMS-E2E-STW-02 | Inventory effect per unit: `location_transfer` −1 ROOT / +1 bin, `reference_type = inventory_unit`, `reference_id = inventory_units.id`; the unit becomes `stowed` at the bin. Quantity and location are conserved per unit. | IMPLEMENTED | `stow.service.ts:740-845` |
| WMS-E2E-STW-03 | **Scan provenance does not survive Stow.** The HTTP body has no scanned value or method, and neither movements nor units record whether the unit ID was scanned or inferred. | IMPLEMENTED (fact) | `wms.controller.ts:3245-3271` |
| WMS-E2E-STW-04 | **Counted Stow (GH-1396).** Exception to STW-01 for a line with a confirmed product code and no external barcode: scan the `LSP-`, count, confirm. It moves only received units of that line that have no label and were never held or quarantined; the server picks the unit records. Evidence is recorded as `operator_count` with no scanned unit IDs, and `label_printed_at` and `identity_unverified` keep their values. One operation ID has one effect: the receipt in `free_stow_operations` is bound to shop, task, operator and exact request, and a repeat returns the recorded result, also after the task completes. | IMPLEMENTED (web; mobile Stow stays per unit) | `stow.service.ts` `confirmStow`, `stowQuantityPendingRecovery.ts` |
| **GAP-STOW-01** | For `inbound_stock` the web UI forwards the resolver's candidate after an EAN/LSP/SKU scan. The server then (a) records **that specific unit** as being in the bin, and (b) **clears `identity_unverified`** on it ("physically verified here"). An E4 identity is therefore promoted to trusted. This contradicts WMS-E2E-ID-00 and the "explicit LSU" wording of BARCODE-LIFECYCLE-01 §10.4. Quantity and location are still correct by count. **Which** unit record sits in which bin is not physically proven. Counted Stow (STW-04) does not have this gap: it leaves `identity_unverified` unchanged. | GAP | `StowSessionPage.tsx:1064`, `stow.service.ts:850-854`, pinned by `StowSessionPage.expected-units-lsu-visibility-01.test.tsx:141` |

### L2.5 Pick

| ID | Rule | Status | Evidence |
|---|---|---|---|
| WMS-E2E-PCK-01 | Release does **not** require unit labels: barcode-less stock is released, and picked by product code and count. Corrected 2026-12-23 (GH-1396): `assertPickAllocationsScanReady` still exists but has no caller. | IMPLEMENTED (fact) | `pickExecutionReadiness.service.ts` (uncalled); playbook §10.5 |
| WMS-E2E-PCK-02 | When eligible LSU **rows** exist at the allocation location, ≥1 LSU must be forwarded; the remainder of the quantity is settled by count (owner decision B, revised by SF-PICK-UX-ADAPTIVE-01-QUANTITY-CUSTODY-001). With no eligible rows, product-only picking is allowed. | IMPLEMENTED | `pickLocationTruth.service.ts:239-370`, `:7-31` |
| WMS-E2E-PCK-03 | Clients forward a unit ID only for `resolution_method === 'unit_barcode'`. | IMPLEMENTED (client-enforced) | `PickSessionPage.tsx:848`, `PickBriefScreen.tsx:118` |
| WMS-E2E-PCK-04 | Scanned LSUs → `pick_scan_unit_lineage`. Count-settled records → `pick_scan_unit_settlement`, **never lineage**. Remaining siblings → `identity_unverified`. Quantity settlement does not invent verified lineage. | IMPLEMENTED | `pickLocationTruth.service.ts:537-585`; audit log `quantity_settled_unit_ids` `pickScan.service.ts:722` |
| WMS-E2E-PCK-05 | Evidence ownership: lineage and settlement rows hang off `scan_id` → `pick_scan_log(pick_batch_id, lasyncro_line_item_id, reservation_allocation_id)`. That is the order/batch binding. | IMPLEMENTED | `pickScan.service.ts:590-605` |
| WMS-E2E-PCK-06 | Inventory effect: one `pick_removal` −qty and one `reservation_release` per allocation; `inventory_truth` is decremented under lock. | IMPLEMENTED | `pickScan.service.ts:451-560` |
| GAP-PICK-01 | `pick_scan_log.lasyncro_unit_id` holds only the **first** scanned LSU. Downstream readers that use it as "the unit" (Pack `has_tracked_unit`; the shipped-unit return lookup `wms.controller.ts:1936`) see only that one. | GAP (minor; outside Pack scope except as noted in L2.7) | `pickScan.service.ts:601` |
| GAP-PICK-02 | Pick unit requirement counts eligible LSU **rows**, not `label_printed_at`. For Class A stock (RCV-05), a Pick may demand an LSU scan for units that never received a physical label. Runtime impact is **unverified**. | GAP (source-confirmed divergence from RCV-04 / PCK-01) | `wms.controller.ts:561-568`; `pickLocationTruth.service.ts:76`, `:178` |
| WMS-E2E-PCK-07 | Server-side, lineage is *client-asserted exact*: the server validates eligibility but cannot prove the client obtained the ID from a raw LSU scan. | IMPLEMENTED (boundary) | `wms.controller.ts:4041-4064` |

### L2.6 Pack

| ID | Rule | Status | Evidence |
|---|---|---|---|
| WMS-E2E-PAK-01 | Pack writes no inventory movement (deduction happened at Pick). | IMPLEMENTED | `packScan.service.ts:15-18` |
| WMS-E2E-PAK-02 | An exact-unit Pack scan must have `pick_scan_unit_lineage` for the same batch, line and variant. | IMPLEMENTED | `packScan.service.ts:204-221`; free-scan `wms.controller.ts:1963-1975` |
| WMS-E2E-PAK-03 | Pack quantity is bounded by Pick evidence and commercial authorization (GH-1086). Every short line needs its own approved partial-shipment decision; approval of another line, short or healthy, authorizes nothing (GH-1234). | IMPLEMENTED; the GH-1234 line rule is in the worktree (uncommitted, independent review outstanding) | `packScan.service.ts:236`; `packEligibility.service.ts` `classifyDecisions`; `pack-line-authorization-1234`; `docs/playbooks/wms_pack_decision_playbook.md` §11 |
| WMS-E2E-PAK-04 | UI mode selection: LSU scan mode iff `pick_scan_log.lasyncro_unit_id IS NOT NULL` for the line. | IMPLEMENTED | `wms.controller.ts:1535-1541`, `PackSessionPage.tsx:147` |
| WMS-E2E-PAK-05 | The final evidence-complete scan closes Pack (no separate LSO scan); LSO uses the same closure path. | **WIP** (SF-PACK-UX-01, uncommitted) | `packScan.service.ts:95-153` (working tree) |
| GAP-PACK-01 | `POST /pack/scan` accepts a quantity for a labelled line with no unit identity. The server does not enforce LSU-required lines. | GAP → **RED** → CLOSED in r2 (worktree, unreleased) | `wms.controller.ts:1668-1705`; RED test A |
| GAP-PACK-02 | The generic Pack path marks **every** `picked` unit of the variant **shop-wide** as `packed`, including units belonging to other orders and batches. This fabricates Pack state. Present at HEAD (`HEAD:packScan.service.ts:208`), not introduced by the WIP. | GAP → covered by RED test A's shop-wide unit assertion → CLOSED in r2 (worktree, unreleased) | `packScan.service.ts:318-321` |
| GAP-PACK-03 | A count-settled LSU (E4 at Pick) that is physically presented at Pack is refused (`no_pick_record`). Pack cannot verify it, so a quantity-custody line cannot complete by LSU scans. | GAP → **RED** → CLOSED in r2 (worktree, unreleased) | `wms.controller.ts:1963-1975`; RED test C |
| WMS-E2E-PAK-20 | **SF-PACK-GENERIC-ENTRY-01 (owner-ratified):** a generic-only Pack job opens without an LSU. The operator selects an eligible order of the Pack batch, and the server establishes and verifies the context via `POST /batch/:batchId/pack/orders/:orderId/open`: tenant → batch membership → GH-1086 eligibility → not already packed → shared claim, or a read-only resume for the same packer. Opening writes no Pack evidence and moves no stock. Product verification then uses UQ-07 `/pack/scan`. A product barcode alone never selects an order. `packOrderId` in the URL persists the context for refresh. | IMPLEMENTED (worktree, uncommitted; not released) | GREEN: `pack-generic-entry-01` 1–6, `pack-generic-entry-01.ui`; browser desktop and mobile |

### L2.7 Pack identity contract — SF-PACK-LSU-ENFORCEMENT-01 (ratified, not implemented)

Ratified text, from the RED test header (`tests/integration/wms/pack-lsu-enforcement-01.test.ts:1-20`):

> Every individually labelled LSU must be physically scanned during Pack, one by one. A quantity-only Pack request never substitutes for individual LSU verification. Unlabelled (generic) stock keeps quantity confirmation. … Pack verifies the LSUs physically presented without inventing individual Pick lineage.

#### Decision UQ-01 — **OWNER-RATIFIED: Option D** (2026-11-20)

Pack verification is determined by **physical identity evidence**, not by the existence of an `inventory_units` record. This supersedes the agent recommendation (b) in the r0 draft.

For each unit record that Pick consumed for a (batch, line) — `pick_scan_unit_lineage ∪ pick_scan_unit_settlement` (WMS-E2E-PCK-05):

| Pick evidence of the unit | `label_printed_at` | Pack requirement |
|---|---|---|
| Lineage (scanned at Pick, E5) | any | **Individual LSU scan** (rule 2) |
| Settlement (count, E4) | NOT NULL (E2) | **Individual LSU scan** (rule 1) |
| Settlement (count, E4) | NULL | Generic: verified product identity + physical quantity (rule 3); an individual LSU scan is also accepted (rule 4) |
| none (product-only Pick) | n/a | Generic (rule 3) |

| ID | Rule (owner-ratified Option D) | Implementation | Verification |
|---|---|---|---|
| WMS-E2E-PAK-10 | LSU-required units of a line = its lineage units ∪ its settled units with `label_printed_at` NOT NULL. Generic-eligible quantity = settled units with `label_printed_at` NULL, plus the quantity of a product-only Pick. Physical labels are never inferred from an LSU row existing. | IMPLEMENTED (worktree, uncommitted; not released) — `packEligibility.service.ts` | GREEN: A, OD-A1, OD-A2, OD-B |
| WMS-E2E-PAK-11 | A quantity-only Pack request that would cover any LSU-required unit is refused **before any mutation**. | IMPLEMENTED (worktree, uncommitted; not released) — `confirmPackScan` identity ceiling | GREEN: A, OD-A1, OD-A2, OD-B, UQ7-D |
| WMS-E2E-PAK-12 | Pack accepts a raw LSU scan for a unit in the line's lineage **or** settlement set while that unit remains eligible (`picked`, same batch/line/variant). A Pack scan of a settled unit is Pack-time E5 evidence in `pack_scan_log`. | IMPLEMENTED (worktree, uncommitted; not released) — custody check (lineage ∪ active settlement) | GREEN: C, OD-B, OD-F |
| WMS-E2E-PAK-13 | Pack never writes, backfills or rewrites `pick_scan_unit_lineage` or `pick_scan_unit_settlement`. | IMPLEMENTED (Pack has no lineage/settlement writer) | GREEN: C, OD-B, OD-F |
| WMS-E2E-PAK-14 | Generic Pack transitions only units of its own (batch, line) custody, never units of other lines, orders or batches. | IMPLEMENTED (worktree, uncommitted; not released) — generic transitions limited to the line's unlabelled settled units | GREEN: OD-D, OD-F, UQ7-F |
| WMS-E2E-PAK-15 | Pack writes no inventory movement; Pick already deducted. | IMPLEMENTED (no movement writer in Pack) | GREEN: OD-B, OD-D, UQ7-C (movements and truth unchanged) |
| WMS-E2E-PAK-16 | Duplicate scans, wrong products and quantities above the eligible amount fail without mutation. | IMPLEMENTED (worktree, uncommitted; not released) | GREEN: OD-E, UQ7-B, UQ7-C, UQ7-E |
| WMS-E2E-PAK-17 | The order closes only when every LSU-required unit is individually verified **and** the generic-eligible remainder is confirmed. Fulfillment stays `pending`. | IMPLEMENTED (worktree, uncommitted; not released) — `packEvidenceComplete` requires `lsuOutstanding = 0` | GREEN: OD-B, OD-F, UQ7-C |
| GAP-PACK-04 | ~~Generic `/pack/scan` had no trustworthy product-scan evidence.~~ **Closed by UQ-07 (owner-approved 2026-11-20):** generic Pack requires `scanned_value`, resolved server-side by `resolveBarcode` inside the Pack transaction and verified against the order line (the client variant can never override it). An `LSU-` value is refused on this channel. Manual fallback is owner/admin-only, needs a reason, and has the same ceilings. Provenance is a `pack_scan_log` row with no unit plus a fail-closed, same-transaction `operator_audit_log` `pack_scan` row (method, scanned value, resolver method, operator, quantity, reason/roles, `client_event_id`). No migration. | IMPLEMENTED (worktree, uncommitted; not released) | GREEN: UQ7-A to UQ7-F, OD-B (provenance) |

The RED contract tests use the existing `/pack/scan` as the generic channel and **do not** claim it proves product identity.

**RED result (SF-PACK-LSU-ENFORCEMENT-01-RED-001 ATTEMPT 2, 2026-11-20, disposable harness):** 7 tests, 6 RED, 1 PASS.
- A, C, OD-A, OD-B, OD-D and OD-F are RED for the expected reasons (GAP-PACK-01, GAP-PACK-02, GAP-PACK-03).
- OD-E passes pre-implementation through the existing guards. It protects existing behaviour.

Evidence: `synchroflow-evidence/SF-PACK-LSU-ENFORCEMENT-01-RED-001/`.

**IMPLEMENT/VERIFY result (SF-PACK-LSU-ENFORCEMENT-01-IMPLEMENT-001, 2026-11-20, disposable harness):**
- RED on the reconstructed pre-implementation backend: 14 tests, 12 RED for the expected reasons, 2 protective PASS (OD-E, UQ7-F).
- GREEN on the implementation:
  - `pack-lsu-enforcement-01`: 14/14.
  - Pack neighbours: `pack-gate-1086` 8/8 (after a contract-driven correction), `pack-quantity-identity`, `pack-auto-complete-sf-pack-ux-01`, `pack-context-safety`.
  - Pick custody: `pick-unit-lineage`, `pick-quantity-custody-001`.
  - Integration total: 58 tests, 56 pass in the first run; the 2 failures were in `pack-gate-1086` and were corrected and re-run at 8/8.
  - Pack UI unit tests: 12/12 across 3 suites.
- Typecheck errors: backend 0, WMS module 0, frontend 0 on touched lines.
- Evidence: `synchroflow-evidence/SF-PACK-LSU-ENFORCEMENT-01-IMPLEMENT-001/`.

Status: implemented in the worktree, not committed, not released, and no independent review yet.

### L2.8 Ship

| ID | Rule | Status |
|---|---|---|
| WMS-E2E-SHP-01 | Pack completion is not shipment. Closure leaves fulfillment and Shopify untouched. | WIP (asserted by RED test C: `fulfillment: 'pending'`, `shipments: []`) |
| — | Ship decision mapping is out of scope for this revision. | UNRESOLVED (later revision) |

### L2.9 Carton tracking — PLANNED

| ID | Rule | Status |
|---|---|---|
| WMS-E2E-CTN-01 | Optional homogeneous-carton model (a carton holds units of one variant), approved by the owner as a direction. | **PLANNED — not implemented. No schema, API, UI or test exists.** Not designed in this task. |
| WMS-E2E-CTN-02 | Until CTN-01 is designed and ratified, no carton identity may be treated as E5 evidence for any unit, and no carton scan may substitute for an LSU-required Pack scan. | DRAFT guard |

### L2.10 Pack ownership and recovery — SF-PACK-OPERATIONAL-B2-1 (owner-ratified, not implemented)

Recorded 2026-11-23 at the start of SF-PACK-OPERATIONAL-B2-1-RED-001 ATTEMPT 2. The owner explicitly approved and ratified decisions B2-D1 to B2-D8 in that brief. The decision text is recorded as given. Status for every row: **PLANNED — not implemented**. B2-1 covers B2-D1 to B2-D3 and B2-D8 plus the invariants below. B2-D4 to B2-D7 are recorded here but are not implemented in B2-1.

| ID | Owner-ratified decision | B2-1 scope |
|---|---|---|
| ~~B2-D1~~ | ~~Owner/admin may release or reassign an **idle** Pack batch. The current packer may self-release at any time. No unauthorized peer takeover.~~ **SUPERSEDED in r5** by B2-S1 to B2-S13 (order-scoped sessions, §L2.11). | — |
| B2-D2 | Idle uses the existing warehouse `pick_recovery_threshold_minutes` (default 30 minutes), measured from **server-recorded** Pack activity. *r5: measured per order session (B2-S5).* | In scope |
| ~~B2-D3~~ | ~~Ownership uses `packed_by`, conditional transactional locks and audit records. **No generation/custody migration in B2-1.**~~ **SUPERSEDED in r5** by B2-S3 and B2-S9: generation-fenced order sessions and custody acknowledgement, persisted by additive migration 0235. | — |
| B2-D4 | Owner/admin and explicitly designated **Pack Problem Solvers** may resolve permitted Pack decisions. Restricted cancellation authority remains unchanged. | Later |
| B2-D5 | Pack short and hold are **requests** that need authorization. A packer cannot approve their own request. | Later |
| B2-D6 | Pack-stage shortage recovery is required before complete Pack certification. It uses quantity-aware shortfall evidence, preserves Pick truth and explicitly authorizes damaged-unit custody and recovery. Schema and migration need a separate bounded workshop and approval. | Later (separate workshop) |
| B2-D7 | Order and line Pack issues use Pack decision requests. The generic Problem Center remains for unrelated incidents. | Later |
| B2-D8 | A dedicated `wms:pack:assign` permission, independent of Pick assignment. | In scope |

Operational invariants (owner-ratified with B2-D1 to B2-D8):

| ID | Invariant | Status |
|---|---|---|
| WMS-E2E-PAK-30 | Release and reassignment never reset verified Pack evidence, order statuses, unit custody or commercial accounting. *r5: applies to order-session release and takeover.* | PLANNED |
| ~~WMS-E2E-PAK-31~~ | ~~An unowned Pack batch stays in `packing` status.~~ **SUPERSEDED in r5** by B2-S10 (a released **order** stays `packing`). | — |
| ~~WMS-E2E-PAK-32~~ | ~~Eligible operators may reclaim an unowned batch by explicit claim, by opening an order, or by a first LSU scan.~~ **SUPERSEDED in r5** by B2-S1 and OD-3 (order start; start-by-scan only for a free order). | — |
| WMS-E2E-PAK-33 | Resume uses server-persisted evidence. *r5: per order session.* | PLANNED |
| ~~WMS-E2E-PAK-34~~ | ~~Consequential Pack writes require current batch ownership.~~ **SUPERSEDED in r5** by B2-S11 (current **order** session). | — |
| WMS-E2E-PAK-35 | Completed orders are never reopened or metered again (preserves B1 exactly-once commercial accounting). | PLANNED |
| WMS-E2E-PAK-36 | Release, reassignment and reclaim are audited. *r5: session start, takeover, authorization, custody acknowledgement, release, close and legacy conversion are audited.* | PLANNED |

The batch-assignment RED contract `tests/integration/wms/pack-operational-b2-1.test.ts` (SF-PACK-OPERATIONAL-B2-1-RED-001, 16/16 RED) is **SUPERSEDED in r5** and retained as evidence only. Its retained intents (R3b, R5, R8 to R12, D8) are re-targeted in the r5 RED contract (§L2.11).

### L2.11 Order-scoped Pack sessions — SF-PACK-B2-1-ORDER-SESSION (owner-ratified r5, corrected r6, not implemented)

Recorded 2026-11-23 from the owner approval in SF-PACK-B2-1-ORDER-SESSION-RED-001, which ratifies the order-session contract and OD-1 to OD-6 as reconciled in SF-PACK-OPERATIONAL-B2-1-ORDER-SESSION-WORKSHOP-001. Status for every row: **PLANNED — not implemented**.

*r6 correction (2026-11-23, SF-PACK-B2-1-ORDER-SESSION-CONTRACT-CORRECTION-001):* the owner/lead accepted the IMPL-B correction and ratified OD-4 as **authorize → takeover only**. B2-S7 and OD-4 below are restated accordingly. The r5 wording ("Owner/admin may also take over directly before expiry with a mandatory reason, as one audited action") is **withdrawn**; it is kept verbatim in the revision history for traceability. No other row changes.

Normal workflow: batch release → Pick claim → Pick completion → individual orders available to Pack → the operator starts an order → exclusive order session → verified Pack completion → Ready to Ship. Batch release and the Pick workflow are unchanged.

| ID | Owner-ratified rule |
|---|---|
| B2-S1 | Pack ownership is per **order**. Starting an order atomically acquires its exclusive session. There is no prominent manual Pack claim and no batch-level Pack release or reassignment in normal execution. Different operators may pack different orders of one batch concurrently. |
| B2-S2 | At most one active session per order. A start by another operator is refused as held by another operator. |
| B2-S3 | Each acquisition or takeover creates a new session generation. Every consequential write presents the current session id. All earlier generations, including A → B → A, are fenced. |
| B2-S4 | The current holder resumes the same session without rotation (refresh, second tab). |
| B2-S5 | Idle threshold = the warehouse `pick_recovery_threshold_minutes` (default 30), measured from server-recorded session activity. There is no background heartbeat. Refused requests and reads do not count as activity. |
| B2-S6 | Expiry makes takeover eligible. It never transfers ownership by itself; the holder may continue, and an accepted write refreshes activity. |
| B2-S7 | *(r6)* Before expiry, owner/admin (`wms:pack:assign`) may **authorize** a **named** eligible operator, with a reason, against the current session generation (OD-2). Authorization alone never transfers ownership: the holder keeps the session and may keep writing. The named operator must then **explicitly initiate** the takeover. Owner/admin who want to take over themselves must first authorize **themselves** through the same authorization operation; there is **no direct supervisor takeover before expiry** (OD-4). After expiry (B2-S6) any eligible operator may take over with no supervisor approval. Every takeover, whatever its basis (idle or authorization), rotates the session generation (B2-S3) and requires custody acknowledgement before any consequential write (B2-S9, OD-5). |
| B2-S8 | A takeover or release never resets scans, quantities, LSU identity, unit custody, order status or commercial accounting. |
| B2-S9 | After any change of operator, the new operator must confirm physical custody before any consequential write (OD-5). |
| B2-S10 | The holder may release at any time. The order stays `packing` and its evidence is kept. |
| B2-S11 | Generic scan, LSU scan, LSO closure, Pack exceptions, Pack decision requests and Pack closure require the current authoritative session. There is **no tokenless legacy mutation bypass** (OD-6). |
| B2-S12 | Closure ends the session in the same transaction. B1 exactly-once per-order metering is unchanged. Ship confirmation stays separate and session-free. |
| B2-S13 | Batches already in `packing` under `packed_by` convert lazily to per-order sessions for the existing packer, without any evidence change. |

Owner decisions (ratified as recommended in the workshop):

| ID | Decision |
|---|---|
| OD-1 | Labels stay in Pack **after** successful closure. Label purchase requires the order to be `packed`, has its own authorization (not the order session), and keeps the existing per-order serialization and label reuse. A label is never purchased for in-progress work. |
| OD-2 | Supervisor reassignment before expiry is an **authorization** for a named operator. Ownership moves only when that operator takes over and confirms custody. |
| OD-3 | An LSU scan without a session starts a session only for a **free** order (atomic start plus scan). It never takes over and never acts on an order held by someone else. |
| OD-4 | *(r6, owner/lead-ratified)* **Authorize → takeover only.** Owner/admin never take over directly before expiry. An owner/admin who wants to take over authorizes themselves (one audited authorization), then initiates the takeover (one audited takeover); a direct early takeover is refused as `PACK_SESSION_NOT_IDLE`, with or without a reason. Idle takeover needs no supervisor approval. Every takeover rotates the generation and requires custody acknowledgement. |
| OD-5 | Custody acknowledgement is required whenever a different operator starts or takes over an order after a session that did not close. |
| OD-6 | Strict fence: every consequential Pack mutation needs the current session. Existing Pack suites adapt their **setup only**; certified B1 commercial assertions stay byte-identical. |

Further locked rules: no offline mutation queue; Pick and batch release unchanged; all existing verification evidence and B1 accounting are preserved.

**UX distinctions (owner-ratified, critical):**

| Server state | Operator-facing meaning |
|---|---|
| Order closed (`packed` or later) | "Order already packed." |
| Active session held by another operator, not takeover-eligible | "Another operator is currently packing this order." |
| Active session held by another operator, idle or authorized | The same message, plus an explicit takeover offer. |

In-progress work is never represented as already packed.

RED contract: `tests/integration/wms/pack-order-session-b2-1.test.ts` (SF-PACK-B2-1-ORDER-SESSION-RED-001, scenarios S01 to S24). *r6:* S12b is re-targeted to authorize → takeover only (a direct early admin takeover fails `PACK_SESSION_NOT_IDLE`; self-authorization, then takeover, succeeds; stale generations are refused; custody acknowledgement stays mandatory). It remains RED until IMPL-C wires the routes.

#### IMPL-C acceptance requirements (r6; acceptance criteria, not new product decisions)

These record what IMPL-C (route, scan-fence and UI wiring) must prove before it can be accepted. They apply existing decisions (B2-S1, B2-S11, OD-1, OD-6, WMS-E2E-PAK-20) and add no product behaviour.

**D-C — invoice printed on order open (assigned to IMPL-C).** With generic order-selection entry (WMS-E2E-PAK-20), opening a Pack order mounts `PackSessionPage`, whose mount effect calls `ensureInvoice()` unconditionally (`modules/wms/src/ui/pages/PackSessionPage.tsx`, "The first valid scan opened this session" effect). That mount-time assumption predates generic entry, so the invoice can print before any item is scanned. The governing behaviour is unchanged: the invoice prints once, on the first **server-accepted** Pack scan.

Mandatory IMPL-C acceptance tests:

| # | Requirement |
|---|---|
| IC-1 | Opening a generic Pack order does **not** print the invoice. |
| IC-2 | The first server-accepted Pack item scan prints the invoice exactly once. |
| IC-3 | The first accepted LSU start-by-scan (OD-3) prints the invoice exactly once. |
| IC-4 | Invalid or refused scans (any 4xx, including session-fence refusals) do not print. |
| IC-5 | Resume, rerender and retry never print a duplicate invoice. |
| IC-6 | The label-gate defect D-1 (a label is printable or purchasable for an order that is not `packed`) is corrected on **both** the single and the bulk label request (RED S24a). |
| IC-7 | Session fences (B2-S11, OD-6) are enforced on **every** consequential Pack write: generic scan, LSU scan, LSO closure, Pack exceptions, Pack decision requests and Pack closure. |

#### r7 — Decision-only order sessions and Pack-work activation (SF-PACK-B2-1-DECISION-ACCESS-INTEGRATION-001)

*Recorded 2026-11-24.* Records the engineering decision already approved in SF-PACK-B2-1-DECISION-ACCESS-CORRECTION-001 (Option b, narrow; independently reviewed in SF-PACK-B2-1-DECISION-ACCESS-REVIEW-001, CERTIFY DELTA, component scope). It also records the backend integration rules that the review left open. These rules apply B2-S1 to B2-S13 and OD-1 to OD-6 to Pick-deficit orders and do not replace them.

*Background.* A Pick-deficit order (eligibility `authorization_required`) needs an owner decision. A decision request is session-fenced (B2-S11), but r6 sessions could only start on Pack-authorized orders. Such an order therefore could never be decided.

| ID | Rule | Status |
|---|---|---|
| DO-1 | An order whose Pack eligibility is `authorization_required` or `held` may open and resume an exclusive **decision-only** order session. Every other non-packable state is refused as before: not a member, cancelled, detached, packed or later, or a batch or order outside the startable states. | IMPLEMENTED (CORRECTION-001) |
| DO-2 | A decision-only session is **never** Pack authorization. Generic scan, LSU scan, LSO closure, Pack closure, metering and label purchase each keep their own eligibility gate. Opening decision-only moves no order or batch status and creates no invoice job. An LSU scan never starts a decision-only session (OD-3 starts only for authorized, free orders). | IMPLEMENTED (CORRECTION-001) |
| DO-3 | Decision-only sessions follow every r6 ownership rule without exception: one active session per order (B2-S2), generation fencing (B2-S3), resume (B2-S4), idle threshold (B2-S5/S6), authorize → takeover (B2-S7, OD-4), custody acknowledgement (B2-S9, OD-5), release (B2-S10). A Pack decision request presents the current session; there is **no** tokenless path (B2-S11, OD-6). | IMPLEMENTED (CORRECTION-001) |
| DO-4 | After an owner/admin decision, the **same** session continues; it is never rotated by the decision. Earlier generations stay fenced. | IMPLEMENTED (CORRECTION-001) |
| DO-5 | **Pack-work activation.** When an order is not yet active, the first **accepted** consequential Pack contents write activates its Pack work in that write's own transaction, under the batch lock, before the Pack evidence is persisted. This applies to a generic scan or an LSU scan by the current holder of a Pack-authorized order. Activation writes three things, exactly once, idempotently: <br>• the order: `picked → packing`; <br>• the batch: `pick_complete → packing`; <br>• the order's WM-34 invoice print job (pending; insert-or-ignore). <br>It applies whether the session began decision-only, was taken over, or was resumed. Opening or resuming an authorized order performs the same activation (CORRECTION-001). The batch must be `pick_complete` or `packing`. | PLANNED |
| DO-6 | A refused write leaves **no** activation side effect. This covers every refusal: eligibility, quantity ceiling, product mismatch, fence, metering or any rollback. Activation, evidence and any closure commit or roll back together. | PLANNED |
| DO-7 | The Pack queue (`GET /pack/queue`) lists `authorization_required` and `held` member orders. Each row carries an explicit non-packable state: `pack_state` = `decision_required` or `held`, and `packable: false`. Authorized orders carry `pack_state: ready` and `packable: true`. A decision state is never presented as ready-to-pack. Session projection is unchanged: the holder sees its own session and custody flag; peers see the holder, idle and threshold, plus a takeover offer when eligible. Cancelled and detached orders are absent even when an orphaned active session remains (r6 P2-1 decision). | PLANNED |
| DO-8 | Queue retrieval is **read-only**. It never converts legacy batches and never inserts sessions or audit rows. A legacy `packed_by` batch without sessions is projected as held by its existing packer, with activity taken from `pack_last_activity_at`. Conversion (B2-S13) happens only on an ownership operation. | PLANNED |
| DO-9 | A Pack decision request names a line that belongs to the fenced order in the fenced batch of this tenant. It is refused otherwise: another order's line, an unknown or malformed id, or another tenant's line. The refusal is `409 PACK_DECISION_LINE_NOT_IN_ORDER`, before any decision row, alert or notification. Valid requests keep GH-1086 semantics unchanged: one request per line (deduplicated), hold outranks approval, an approved partial is capped by physical Pick evidence, and a resolved decision is never re-resolved. | PLANNED |
| DO-10 | Cancellation refusal, tenant isolation (RLS), resolver authority (owner/admin) and B1 exactly-once per-order metering are unchanged. Activation never meters; metering stays at closure only. | UNCHANGED |

RED contract: `tests/integration/wms/pack-decision-integration-r7.test.ts` (SF-PACK-B2-1-DECISION-ACCESS-INTEGRATION-001, matrix Q1 to Q5, A1 to A7, D1 to D3).

#### r8 — PACK-LOCK-ORDER-1: order anchors before batch locks (SF-PACK-B2-1-P1-DL-CONTRACT-RED-001)

*Recorded 2026-11-24.* Owner/lead ruling: the r7 technical delta is approved. **P1-DL is confirmed and blocks certification and release.** PACK-LOCK-ORDER-1 is the approved design basis. The final independent review must run in a separate reviewer session outside the implementing parent. This revision authorizes no production implementation.

*Defect P1-DL.* Pick (`lockPickBatch`), Pick exceptions, release and cancellation (`unwindCancelledOrder`, `batchCancellation`, the `orders/cancelled` projection worker) lock `orders` (sorted) `FOR UPDATE` and then `pick_batches FOR UPDATE`. Every Pack ownership operation and Pack write locks `pick_batches FOR UPDATE` first. While it still holds the batch, it inserts rows whose foreign keys reference `orders`: `pack_order_sessions` (start, takeover, legacy conversion), `pack_scan_log` (generic and LSU scans) and `barcode_print_jobs` (Pack-work activation). Each of these inserts takes `FOR KEY SHARE` on the order row. Pack therefore waits on the order while it holds the batch. If an order holder then asks for that batch, PostgreSQL detects a deadlock (`40P01`). The independent review's V14P oracle reproduces this cycle: a takeover receives `40P01`. The route currently answers `500` and leaks the PostgreSQL message. The r5/IMPL-B statement ("`pick_batches → pack_order_sessions …`; this service NEVER locks `orders` … no cycle exists") is **withdrawn**. Foreign-key checks are order locks.

| ID | Rule | Status |
|---|---|---|
| PLO-1 | **Scope.** A Pack operation that may touch an `orders` row through a foreign-key check must acquire its order anchors (`orders … FOR UPDATE`, read in the caller's tenant) **before** any `pick_batches` lock. This covers any insert into `pack_order_sessions`, `pack_scan_log`, `barcode_print_jobs` or any later table that references `orders`. In scope: start/resume (including approval resume and activation), takeover, authorize, custody acknowledgement and release (all reach `lockOrderScope` and its legacy conversion), standalone legacy conversion (`convertLegacyPackBatch`, also before pack-complete), the generic scan, the LSU free scan (with or without a session) and `closeOrderPackIfComplete` through those scans. | PLANNED |
| PLO-2 | **Canonical lifecycle prefix and downstream contracts.** A Pack operation covered by PLO-1 acquires all required tenant-visible `orders` anchors, sorted by `lasyncro_order_id`, before `pick_batches`, then locks/fences its current `pack_order_sessions` row, including custody. No nested caller adds an unanchored order lock under the batch; locked membership revalidation remains mandatory. Downstream order-status, line-status and unit/custody work follows the established transaction-specific contracts clarified in r9 below; the universal status-before-unit ordering is withdrawn. Commercial locking remains at closure: nonlocking `order_fulfillment_status` read → existing shop advisory lock → `shop_usage_metrics`. The existing Pick/cancellation order `orders → pick_batches → pick_batch_orders → order_line_item_warehouse_status → allocations → inventory_truth` is preserved. | PLANNED |
| PLO-3 | **Single-order paths** lock exactly the order they act on. | PLANNED |
| PLO-4 | **Multi-order paths.** Legacy conversion (B2-S13), in its standalone form and inside the order scope, locks **all** member orders of the batch in sorted order before the batch. The same rule applies to any later Pack path that writes for more than one order. | PLANNED |
| PLO-5 | **Locked revalidation.** Membership is read without locks to choose the anchors, then read again under the batch lock. That second read decides. A member that left the batch or stopped being startable (for example, it was cancelled while Pack waited) is skipped and receives no session, write or audit row. A single-order path whose order is no longer a member answers `PACK_ORDER_NOT_IN_BATCH` as before. If the locked read finds a member that was **not** anchored, the operation writes nothing, rolls back and answers PLO-9. It never takes a late order lock while it holds the batch. | PLANNED |
| PLO-6 | **LSU free scan.** The scan resolves unit → Pick custody → line → order with plain reads **before** any batch lock, anchors that order, locks the batch, and then re-verifies the whole mapping under the lock. A changed mapping is refused with the existing answers and writes nothing. An LSU scan without a session (OD-3) starts that order's session in the same transaction, after the anchor. | PLANNED |
| PLO-7 | **Nested callers.** A path that already holds a batch lock must never call an operation that needs an order anchor it does not hold. Anchors are taken once, at the outermost entry of the transaction. Inner operations (start inside the LSU route, `confirmPackScan`, `closeOrderPackIfComplete`, in-scope conversion) reuse those anchors and never add new ones. | PLANNED |
| PLO-8 | **Preserved.** Pick claim, assignment, scan, exceptions and completion; Pack exceptions (`stage = pack`), which already lock `orders → pick_batches`; release; cancellation and its projection worker; B2-S1 to B2-S13; OD-1 to OD-6; DO-1 to DO-10. Tenant isolation (RLS): anchors are read under the caller's tenant, so another tenant's rows are invisible and are never locked or waited on. Session fences still run under the batch lock, after the anchor. B1 per-order metering still runs exactly once, at closure only. Rollback stays atomic: one transaction per operation, and a refusal leaves no anchor, lock or row behind. | UNCHANGED |
| PLO-9 | **Sanitized retryable lock errors.** `40P01` (deadlock), `40001` (serialization failure) and `55P03` (lock not available) on any Pack route roll back the whole transaction. The answer is `409 { error: "PACK_RETRYABLE_CONFLICT", retryable: true, message }`. The body contains no SQLSTATE, PostgreSQL message, SQL, relation name, process id or transaction id. The SQLSTATE is logged on the server only. *Wire shape is agent-proposed; the lead must confirm it.* | PLANNED |
| PLO-10 | **Oracle.** While another transaction holds order O `FOR UPDATE`, a Pack operation on O waits on O **before** it obtains batch B: a third transaction can take `B FOR UPDATE NOWAIT` while Pack waits. When the O holder then continues in canonical order (O → B, including real cancellation), no transaction receives `40P01`. | PLANNED |

*Open for lead decision (not decided here):*
- **OQ-L1:** The Pack decision request and the LSO closure scan write nothing that references `orders` (by catalog: `pack_decision_requests`, `alerts`, `operator_audit_log` and `domain_events` have no foreign key to `orders`). PLO-1 therefore does not require them to take an anchor. Should they still anchor, so that one rule covers every Pack write? The agent recommends yes.
- **OQ-L2:** Confirm the PLO-9 wire shape (status, error code, `retryable` flag, message).
- **OQ-L3:** A member added between the unlocked read and the locked read is not a supported batch transition today. PLO-5 fails closed for it. Confirm that no automatic in-transaction retry is wanted.

RED contract: `tests/integration/wms/pack-lock-order-p1-dl.test.ts` (SF-PACK-B2-1-P1-DL-CONTRACT-RED-001, L1 to L14 plus catalog premise E0).

#### r9 — PLO-2 downstream lock-contract clarification (SF-PACK-B2-1-R9-CONTRACT-ALIGNMENT-001)

*Recorded 2026-11-24.* The lead accepts the focused findings of SF-PACK-B2-1-PLO2-RECONCILIATION-001 and approves this contract alignment. r8 PLO-2 was overbroad beyond the demonstrated order-before-batch deadlock boundary: the inspected production paths provide no feasible opposing order-status/unit lock cycle under their established lifecycle and custody contracts. This is a scoped finding, not a global deadlock-freedom guarantee. **Formal owner ratification and separate independent CERT-01 delta certification remain pending.** The final reviewer must run in a genuinely separate session outside the implementation and reconciliation parent sessions. This amendment authorizes no production-source correction, release or roadmap transition.

**Mandatory lifecycle prefix.** PLO-1 and PLO-3 through PLO-10 remain unchanged: all required tenant-scoped order anchors are acquired first, multiple orders in deterministic sorted order; the batch follows those anchors, then current-session and custody fencing. Membership is revalidated under the batch lock. Newly discovered unanchored membership fails closed and rolls back. The LSU path resolves unit → Pick custody → line → order before the batch, then revalidates the mapping under lock; nested calls reuse outer anchors and never acquire a late unanchored order lock.

**Downstream transaction contracts.** The universal requirement that every order-status or line-status lock precede every unit lock is withdrawn. After the mandatory prefix, order-status, line-status and unit/custody operations retain their established transaction-specific order. Exact LSU verification locks and validates the unit before activation/evidence; generic settlement locks eligible units in `inventory_units.id` order. Activation stays after all refusal checks; this amendment does not authorize moving it earlier. Accepted activation, evidence, unit transitions, line/order closure, session closure and B1 metering remain atomic in the caller's transaction, with unchanged status/quantity/custody checks, conditional transitions and rollback behavior.

**Preserved boundaries.** Pick, cancellation and related exceptions retain their order/batch anchors and allocation/truth/custody contracts. Stow, Receive recovery, quarantine/resolution and recount retain their task/location/custody contracts. Closure-only and decision paths retain the approved OQ-L1 scope; no order anchor is added solely for uniformity. Commercial locking stays at closure: a nonlocking fulfillment-status read, then the existing shop advisory/usage locks. The implementation authority's OQ-L1/L2/L3 rulings remain applicable: no uniformity-only anchors, sanitized `409 PACK_RETRYABLE_CONFLICT` with `retryable: true` for `40P01`/`40001`/`55P03`, and fail-closed newly added unanchored membership without automatic replay. Earlier r8 open-question text is retained as historical revision content, not reopened by r9.

**Future changes and safeguards.** New conflicting paths must be analyzed for feasible opposing cycles before implementation, including implicit FK locks; any new status/unit cross-domain write requires a source-bound competing-path analysis. Existing Pack, Pick, Stow, cancellation, session generation/custody, RLS, inventory evidence and B1 exactly-once commercial safeguards remain. DO-1 through DO-10 and all other r3–r8 decisions are unchanged except the explicit PLO-2 clarification above. Sanitized retryable responses contain no SQL/driver details, and non-idempotent writes are never automatically replayed.

---

## L3 — Source, regression and review evidence

### L3.1 Source map

| Surface | File | Key lines |
|---|---|---|
| Resolver | `apps/backend/src/services/wms/barcodeResolution.service.ts` | 36, 49-68, 85-94, 106-132, 135-248 |
| Unit minting / label acknowledgement | `apps/backend/src/services/wms/inventoryUnit.service.ts` | 70-79, 91-130, 163-200, 435-457 |
| Receive | `apps/backend/src/services/wms/receiveJob.service.ts` | 555, 669, 686, 868, 1032, 1097, 1126 |
| Receive readiness | `apps/backend/src/services/wms/receiveBarcodeReadiness.service.ts` | 1-51, 185, 296 |
| Stow | `apps/backend/src/services/wms/stow.service.ts` | 384-422, 652-700, 740-855 |
| Pick gate | `apps/backend/src/services/wms/pickLocationTruth.service.ts` | 7-31, 76-85, 178, 239-370, 537-585 |
| Pick write | `apps/backend/src/services/wms/pickScan.service.ts` | 451, 590-605, 712-724 |
| Release readiness | `apps/backend/src/services/wms/pickExecutionReadiness.service.ts` | 55-95 |
| Pack (WIP) | `apps/backend/src/services/wms/packScan.service.ts` | 95-153, 204-221, 236, 318-321 |
| HTTP | `apps/backend/src/api/wms/wms.controller.ts` | 561-568, 1535-1541, 1668, 1765-2215, 3245-3271, 4009-4034, 4041, 6510 |
| Web UI | `modules/wms/src/ui/pages/{PickSessionPage.tsx:848, StowSessionPage.tsx:1005-1067, PackSessionPage.tsx:147}` | — |
| Mobile UI | `apps/mobile/src/screens/PickBriefScreen.tsx` | 118 |
| Migrations | `apps/backend/migrations/` `0115_create_inventory_units`, `0204_create_pick_scan_unit_lineage`, `0234_pick_quantity_custody` | — |

### L3.2 Governing documents

- `docs/blueprints/unit_barcode_architecture.md`: WM-46 model. Its §4 schema and §12 movement table are partly historical (for example `received → stowed` is written by `stow.service.ts` as `location_transfer`, and Pick writes `pick_removal`, not `sale`).
- `docs/playbooks/wms_barcode_identity_resolution_playbook.md`: INV-RES-01 (§9) and BARCODE-LIFECYCLE-01 (§10).
- `docs/playbooks/stow_lsu_01_received_unit_source_fallback_2026_08_11.md`.
- `docs/playbooks/wms_pack_decision_playbook.md`: GH-1086.

### L3.3 Regression evidence (existing; not executed in this audit)

| Contract | Test |
|---|---|
| Pick lineage vs product-only | `tests/integration/wms/pick-unit-lineage.test.ts` |
| Quantity custody | `tests/integration/wms/pick-quantity-custody-001.test.ts`, `pick-quantity-custody-cert-01.test.ts` |
| Pick location truth / LSU required | `tests/integration/wms/pick-location-truth-01.test.ts` |
| Stow Receive lineage | `tests/integration/wms/stow-receive-lineage-contract.test.ts` |
| Stow EAN → resolver candidate (pins GAP-STOW-01 behaviour) | `tests/unit/ui/wms/StowSessionPage.expected-units-lsu-visibility-01.test.tsx:141` |
| Pack authorization | `tests/integration/wms/pack-gate-1086.test.ts` |
| Pack unit identity | `tests/integration/wms/pack-quantity-identity.test.ts` |
| Pack auto-complete (WIP) | `tests/integration/wms/pack-auto-complete-sf-pack-ux-01.test.ts`, `tests/unit/ui/wms/pack-auto-complete-sf-pack-ux-01.test.tsx` (untracked) |

### L3.4 RED evidence preserved — SF-PACK-LSU-ENFORCEMENT-01

- File: `tests/integration/wms/pack-lsu-enforcement-01.test.ts` (untracked; SHA-256 prefix `02b26cd922a4b74b` at audit start and end).
- Test A: quantity-only Pack of an individually labelled line must be 409 with zero durable mutation. Covers GAP-PACK-01 and GAP-PACK-02.
- Test C: after a quantity-custody Pick, the verified LSU and the settled LSU are each Pack-scanned; the order closes; lineage and settlement are unchanged. Covers GAP-PACK-03.
- The RED outcome was **not re-executed** in this audit (no DB provisioning authorized). Its RED status is as recorded by the preceding SF-PACK-LSU-ENFORCEMENT-01 run.

### L3.5 Review status

- Independent review: none. This is an agent-authored draft.
- Owner ratification: pending.

---

## Unresolved questions

| ID | Priority | Question | Recommendation (agent; not a decision) |
|---|---|---|---|
| ~~UQ-01~~ | RESOLVED 2026-11-20 | What makes a Pack line "individually labelled"? | **OWNER-RATIFIED Option D**: physical identity evidence (Pick lineage, or settled + `label_printed_at`). See L2.7. |
| ~~UQ-07~~ | RESOLVED 2026-11-20 (owner-approved; implemented, see GAP-PACK-04) | GAP-PACK-04: how should generic Pack prove product identity (for example, send the raw scanned value to the server for resolution)? | Owner decision needed before the generic channel counts as "verified". |
| UQ-02 | P1, separate issue | GAP-STOW-01: should inbound Stow (i) keep fungible EAN placement but stop clearing `identity_unverified` and record E4 provenance, or (ii) require a raw LSU scan when the unit is label-acknowledged? | Route to its own issue. It does not block Pack: Pack relies on Pick lineage, which needs a raw LSU scan at Pick regardless of how Stow placed the record. |
| UQ-03 | P1, separate issue | GAP-PICK-02: should the Pick unit requirement count only units with a practical scan path (`label_printed_at`), matching release readiness? | Route separately and verify at runtime first. |
| UQ-04 | P2 | Should scan provenance (`resolution_method`, or raw value class) be persisted at Stow and Pick so the server can prove E5 instead of trusting the client (PCK-07)? | Later revision. |
| UQ-05 | P2 | GAP-PICK-01: the return-intake lookup uses `pick_scan_log.lasyncro_unit_id` (first LSU only). | Separate follow-up. |
| UQ-06 | — | Carton model details (CTN-01). | Out of scope until it is scheduled. |

---

## Revision history

| Rev | Date | Author | Change |
|---|---|---|---|
| r0 | 2026-11-20 | Agent (SF-WMS-E2E-DECISION-MAP-01 AUDIT) | Initial draft from a read-only source audit. Not ratified. |
| r1 | 2026-11-20 | Agent (SF-PACK-LSU-ENFORCEMENT-01 RED) | UQ-01 recorded as OWNER-RATIFIED Option D (L2.7). Added GAP-PACK-04 / UQ-07. Other decisions unchanged. |
| r2 | 2026-11-20 | Agent (SF-PACK-LSU-ENFORCEMENT-01 IMPLEMENT/VERIFY) | Implementation and verification status of PAK-10 to PAK-17 updated. GAP-PACK-01 to 04 closed in the worktree (unreleased). UQ-07 resolved. Other decisions unchanged. |
| r3 | 2026-11-20 | Agent (SF-PACK-GENERIC-ENTRY-01 IMPLEMENT/VERIFY) | Added WMS-E2E-PAK-20: generic-only Pack entry by order selection. Other decisions unchanged. |
| r4 | 2026-11-23 | Agent (SF-PACK-OPERATIONAL-B2-1-RED-001 ATTEMPT 2) | Added §L2.10: owner-ratified Pack ownership and recovery decisions B2-D1 to B2-D8 and invariants WMS-E2E-PAK-30 to 36 (PLANNED). r3 decisions unchanged. |
| r5 | 2026-11-23 | Agent (SF-PACK-B2-1-ORDER-SESSION-RED-001) | Added §L2.11: owner-ratified order-scoped Pack sessions B2-S1 to B2-S13, OD-1 to OD-6 and the UX distinctions. Superseded B2-D1, B2-D3, PAK-31, PAK-32, PAK-34 and the batch-assignment RED file. Other decisions unchanged. |
| r6 | 2026-11-23 | Agent (SF-PACK-B2-1-ORDER-SESSION-CONTRACT-CORRECTION-001) | Owner/lead accepted the IMPL-B correction. B2-S7 and OD-4 corrected to authorize → takeover only. Withdrawn r5 wording: B2-S7 "Owner/admin may also take over directly before expiry with a mandatory reason, as one audited action (OD-4)."; OD-4 "Owner/admin may take over before expiry with a mandatory reason, as one audited action." RED S12b re-targeted. Added IMPL-C acceptance requirements IC-1 to IC-7, including D-C invoice-on-open (assigned to IMPL-C). GH-1242 locked-action test count corrections (15 → 16, 18 → 20 for `wms:pack:assign`) accepted. Other decisions unchanged. |
| r7 | 2026-11-24 | Agent (SF-PACK-B2-1-DECISION-ACCESS-INTEGRATION-001) | Added to §L2.11 the decision-only order sessions and Pack-work activation rules DO-1 to DO-10. DO-1 to DO-4 record the approved, independently reviewed DECISION-ACCESS-CORRECTION-001 behaviour (IMPLEMENTED). DO-5 to DO-9 are PLANNED: activation on the first accepted write, rollback on refusal, the queue decision state, a read-only queue and decision line validation. DO-10 is unchanged. RED contract `pack-decision-integration-r7.test.ts`. r3 to r6 content unchanged. |
| r8 | 2026-11-24 | Agent (SF-PACK-B2-1-P1-DL-CONTRACT-RED-001) | Owner/lead ruling recorded: r7 delta approved; P1-DL confirmed and release-blocking; PACK-LOCK-ORDER-1 is the approved basis; final independent review in a separate session. Added PLO-1 to PLO-10 to §L2.11. Withdrawn r5/IMPL-B lock-order statement: "pick_batches FOR UPDATE → pack_order_sessions … This service NEVER locks `orders` … no cycle exists." Open questions OQ-L1 to OQ-L3. RED contract `pack-lock-order-p1-dl.test.ts`. r3 to r7 decisions unchanged. |
| r9 | 2026-11-24 | Agent (SF-PACK-B2-1-R9-CONTRACT-ALIGNMENT-001) | Lead-approved alignment accepts PLO2-RECONCILIATION-001: retains sorted tenant order anchors → batch → current-session/custody fencing; withdraws only PLO-2’s universal downstream status-before-unit requirement in favor of established transaction-specific inventory/custody contracts. No production-source correction or roadmap change. All other r3–r8 decisions and prior revision-history rows preserved. Formal owner ratification and separate independent CERT-01 delta certification remain pending. |
| r10 | 2026-12-23 | Agent (GH-1234 bounded correction, owner brief) | WMS-E2E-PAK-03 states that partial-shipment approval is per short line. DO-9 and all other decisions unchanged. Independent review outstanding. |
| r11 | 2026-12-23 | Agent (GH-1396, owner brief) | RCV-04 and RCV-05 add the confirmed product code. New WMS-E2E-STW-04 (counted Stow). GAP-STOW-01 excludes counted Stow. PCK-01 corrected: Release does not require unit labels. |

</details>
