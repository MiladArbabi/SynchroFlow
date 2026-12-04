# WMS Self-Service Help Coverage Audit

- **RUN_ID:** `SF-SELF-SERVICE-HELP-AUDIT-001`
- **Audit:** ATTEMPT 1; completed findings reported in the owner conversation.
- **Persistence:** ATTEMPT 2; 2026-12-04. This attempt persists the completed audit without additional investigation or reprioritization.
- **Worktree:** `/Users/miladarbabi/Codes/projects/SynchroFlow-ship-20261204`
- **Source baseline:** `45d1555ecb54553e3e36633b1dda1b74cc4ee380`, branch `feat/ship-operations-01`, with the existing documentation WIP preserved.
- **Implementation reference:** [WMS E2E architecture and workflow reference](wms_end_to_end_decision_contract.md), B1–B16.
- **Governing documents:** [Engineering workflow](../agent_directives/engineering_workflow.md), [agent operation guidelines](../agent_directives/agent_operation_guidelines.md), and [Product Design Principles](../agent_directives/product_design_principles.md).
- **Status:** Completed source-only help audit; recommendations are not implementation, issue-creation, certification or release authorization. No Shopify App Review blocker was demonstrated.

## 1. Ratified directive amendment — completed in ATTEMPT 1

Modified only `docs/agent_directives/product_design_principles.md` in the audit attempt.

Added Self-Service by Design as principle 12 and workshop criterion 8:

- Contextual in-app guidance.
- Searchable `/help` knowledge base.
- Operational guidelines and best practices.

Intuitive UX comes first, documentation second, human support when necessary. Help must describe implemented behavior. Missing content alone does not justify new articles or application work.

## 2. Existing help infrastructure

- **Corpus:** 54 MDX articles across 16 registered categories.
- **Routes:** `/help`, `/help/[category]`, `/help/[category]/[slug]`.
- **Categories, ordering and content loading:** `apps/marketing/lib/help.ts`.
- **Search:** `apps/marketing/components/help/HelpSearch.tsx`. Client-side, case-insensitive substring matching across titles, descriptions, categories, keywords and aliases. Article bodies are not searched; no fuzzy matching or relevance ranking is implemented.
- **Navigation:** category cards, breadcrumbs and related-article links.
- **Maintenance:** repository-managed MDX with audience, keywords, aliases, ordering, `lastReviewed` and `relatedArticles` metadata. Category drift and related-target checks exist; they do not establish factual content accuracy.
- **Sitemap/hosting:** sitemap derives help URLs from the corpus. Public landing-page rewrites exist in `packages/landing-page/vercel.json`.
- **Support escalation:** `mailto:contact@lasyncro.com` on help pages.
- **Existing app entry points:** `apps/frontend/src/layouts/AppLayout/SidenavContent.tsx` → Help Center; `apps/frontend/src/components/ConnectionErrorModal.tsx` → Shopify connection help.
- **Contextual guidance:** workflow components already provide prompts and errors; a general workflow-to-article contextual linking mechanism was not established.
- **Static integrity:** no missing related-article targets or referenced help images were found. No identical article bodies were found. Some overlapping explanations are useful complementary coverage, not necessarily duplication.
- **Review age:** 52 articles have August 2026 review dates. Age alone is not proof of error; the specific implementation conflicts below establish the material drift.

Retained architecture source references:

- `apps/marketing/app/help/page.tsx`
- `apps/marketing/app/help/[category]/page.tsx`
- `apps/marketing/app/help/[category]/[slug]/page.tsx`
- `apps/marketing/app/help/layout.tsx`
- `apps/marketing/lib/help.ts`
- `apps/marketing/components/help/HelpSearch.tsx`
- `apps/marketing/app/sitemap.ts`
- `apps/marketing/components/navigation/MarketingNav.tsx`
- `packages/landing-page/vercel.json`
- `docs/blueprints/marketing-content-ux-system.md`

The existing content system uses shared article/prose components and MDX rendering. Category and related-target validation checks structural consistency, not implementation freshness. These are retained source observations, not live routing, search-usability or publishing verification.

### Corpus by category — retained inventory

| Category | Articles |
|---|---:|
| Billing | 1 |
| Getting Started | 6 |
| Inventory | 4 |
| Orders | 2 |
| Packing | 3 |
| Picking | 2 |
| Problem Center | 1 |
| Products | 6 |
| Receiving | 3 |
| Returns | 3 |
| Shopify | 2 |
| Stowing | 3 |
| Suppliers | 5 |
| Troubleshooting | 5 |
| Users & Permissions | 2 |
| Warehouse | 6 |
| **Total** | **54** |

## 3. Coverage matrix

Implementation reference: `docs/blueprints/wms_end_to_end_decision_contract.md`, B1–B16.

Article paths below are relative to `apps/marketing/content/help/`. Every listed article has the `.mdx` extension; the paths are source locators, not claims about current public availability.

### Priority definitions

- **M — Merchant operational blocker in self-service guidance:** instructions can prevent or misdirect safe task completion. This is not a new release-gate decision.
- **V — Valuable non-blocking improvement.**
- **Shopify App Review blocker:** none demonstrated by this source-only audit. Live reviewer reachability and acceptance were not examined.

**Entry** identifies a recommended contextual help location. **BP** identifies an operational best-practice opportunity. Prefer extending existing articles over creating parallel guides.

| Workflow | Existing coverage | Gap / likely confusion | Proposed content | Priority |
|---|---|---|---|---|
| 1. Shopify product/order sync | `shopify/understand-shopify-sync-and-resync.mdx` | Old Live/Syncing navigation; opening inventory wording can blur import and physical baseline. | Update status/reconnect troubleshooting and baseline distinction. BP: verify sync before purchasing. Entry: connection/status panel. | V |
| 2. Inventory truth / LSU | `inventory/understand-inventory-quantities.mdx`; `products/understand-product-barcodes.mdx` | Product labels, exact LSU evidence and custody are insufficiently connected; Data Quality navigation is outdated. | Extend identity/quantity explanations and unknown-versus-zero troubleshooting. BP: use location evidence. Entry: item/stock detail. | V |
| 3. Replenishment / sourcing | `suppliers/use-sourcing-and-reorder-signals.mdx` | Continuous replenishment loop and changed inbound/queue quantities are not clearly explained. | Extend current guide with “why still short?” troubleshooting. BP: review inbound and queued purchases before ordering. Entry: sourcing worklist. | V |
| 4. Purchase orders | `suppliers/create-a-purchase-order.mdx`; `suppliers/understand-purchase-order-statuses.mdx` | Good existing dispatch/assignment coverage; readiness, partial deliveries and blocked actions need clearer connections. | Extend prerequisites and blocked-action explanations. BP: preserve delivery-specific receiving. Entry: PO create/dispatch. | V |
| 5. Receive | `receiving/receive-a-purchase-order.mdx`; `receiving/handle-shortages-and-receiving-exceptions.mdx` | Simplified count/accept/close instructions omit current held-custody and finalization requirements. | Correct existing sequence; explain close refusals and held-unit recovery. BP: separate accepted, held and missing quantities. Entry: Receive Brief/blocked Close. | M |
| 6. Problem Center | `problem-center/resolve-warehouse-exceptions.mdx` | Management review is described as “recommended”; current authority and source-specific resolution are stricter. | Correct authority, custody and eligible actions; troubleshoot refused resolution. BP: verify physical evidence before loss decisions. Entry: task detail/Resolve. | M |
| 7. Stow | `stowing/complete-a-stow-task.mdx`; `stowing/handle-partial-stows-and-exceptions.mdx` | Guide says no exception action; current inbound quarantine is conditional. Completion-with-exceptions is not explained. | Correct supported exception/completion behavior and recovery. BP: confirm destination before placement. Entry: Put away exception control. | M |
| 8. Pick | `picking/pick-a-released-batch.mdx`; `picking/handle-pick-exceptions.mdx` | Claim generation, custody takeover and interruption recovery are underexplained. | Extend recovery guidance without encouraging blind rescans. BP: retain allocation/location context. Entry: ownership-loss/recovery screen. | V |
| 9. Pack | `packing/pack-orders-with-scans.mdx` | Describes LSO-required closure, combined initial printing and rescan-on-exit; current order sessions and auto-closure differ. | Rewrite affected sections in existing article; explain resume/takeover and separate print/label outcomes. BP: trust authoritative completion. Entry: Pack start/recovery/Packed Orders. | M |
| 10. Ship | `packing/confirm-carrier-handoff-and-track-orders.mdx` | Directs users to an Outbound pickup button absent from current implementation. | Correct availability and supported boundaries; distinguish physical shipment from Shopify status. BP: confirm actual departure. Entry: future authorized Ship surface, not a fictional current button. | M |
| 11. Carrier integration | `packing/set-up-carriers-and-shipping-labels.mdx` | Purchase switch, uncertainty recovery and missing general external-label registration are not clearly represented. | Correct existing label/reconciliation instructions; explain unavailable purchasing. BP: never blindly repurchase. Entry: label status/Settings → Carriers. | M |
| 12. Shopify fulfillment | `shopify/understand-shopify-sync-and-resync.mdx`; `packing/confirm-carrier-handoff-and-track-orders.mdx` | Physical success versus queued/uncertain/suppressed writeback is insufficiently explained. | Extend sync/handoff troubleshooting with supported management escalation. BP: do not resend uncertain fulfillment. Entry: mismatch/writeback status. | M |
| 13. Outbound | `packing/confirm-carrier-handoff-and-track-orders.mdx` | Mixes historical handoff/backfill execution with current shipped-only monitoring. | Correct existing article to current filters, missing tracking and Returns ownership. BP: distinguish monitoring from dispatch. Entry: Outbound empty/missing-tracking state. | M |
| 14. Returns | `returns/process-returns-in-warehouse.mdx`; `returns/monitor-returns-and-aging.mdx` | Useful condition/restock coverage; old Pack-mode entry naming and carrier-return versus receipt distinction need reconciliation. | Update entry wording; extend blocked completion and physical receipt guidance. BP: keep unassessed stock unavailable. Entry: return intake/decision. | V |
| 15. Scan & Act | Partial support through barcode articles and `getting-started/getting-started-with-lasyncro.mdx` | No dedicated four-mode guide or complete count/review/commit and uncertain-operation guidance. | First assess inline UX; then extend/link mode-specific guidance where needed. BP: retain unresolved operation identity. Entry: launcher and recovery states. | V |
| 16. Floor planning / locations | `warehouse/create-and-manage-locations.mdx`; `warehouse/understand-warehouse-locations.mdx` | Granular rack/shelf/bin identity, structural parents and dependent-stock refusals need clearer explanation. | Extend existing setup/troubleshooting. BP: start with minimum usable locations. Entry: location Inspector/refused edit. | V |

## 4. Source-backed discrepancies and maintenance priorities

Current implementation contrasts were checked during ATTEMPT 1 against:

- `modules/wms/src/ui/pages/PackSessionPage.tsx`: authoritative auto-completion and separate invoice/label outcomes.
- `modules/wms/src/ui/pages/WmsModuleFT2.tsx`: structural Ship column; no module call to `onConfirmShipment`.
- `apps/frontend/src/pages/ft2-pages/OrdersOutboundPage.tsx`: shipped-order monitoring rather than handoff execution.
- `modules/wms/src/ui/pages/StowSessionPage.tsx`: conditional inbound Problem Bin interaction.
- `apps/backend/src/services/permissions/permissionPolicy.ts` and the E2E authority map: management boundaries are requirements, not recommendations.
- `apps/frontend/src/pages/ft2-pages/ProductsFT2Page.tsx`: legacy Data Quality/Catalog navigation differs from current Items routing.
- `apps/frontend/src/layouts/AppLayout/TopnavbarContent.tsx`: `ShopifyConnectionBadge` replaces the older sync-pill description.

Recommended order, unchanged from ATTEMPT 1:

1. Correct materially misleading existing Pack, Ship/Outbound, carrier, Receive and authority instructions.
2. Connect existing troubleshooting to consequential failure states.
3. Add missing explanations or best practices only where inline UX and existing content do not adequately serve the user.

Do not document an absent Ship capability as available, reopen certified modules for cosmetic consistency, or turn this matrix into an article quota. The source-backed implementation reference remains the authority for what exists; this audit identifies content coverage and recommendations, not proposed Ship architecture or permission changes.

## 5. Evidence limitations and unresolved questions

- Static inspection only: no runtime tests or live-site verification. Live help availability, search usability and reviewer acceptance remain unverified.
- No Shopify App Review blocker was demonstrated; this is not an App Review compliance certification or proof that no blocker can exist.
- Source implementation, article existence, review dates and structural link checks do not prove merchant acceptance or current deployment behavior.
- The matrix distinguishes materially misleading instructions from optional improvements. Missing articles alone are not merchant or release blockers.
- Existing certified modules remain closed within their accepted scopes. These recommendations neither broaden certification nor authorize new investigation, application work or release gates.
- ATTEMPT 1 changed only the ratified principles directive and reported the audit in conversation. It created no articles, application changes, GitHub issues, commits or deployments.
- ATTEMPT 2 persists those findings and adds an E2E reference only. The counts, source contrasts, priorities and limitations are retained audit findings, not new audit results.

## 6. Retained ATTEMPT 1 verification record

These markers belong to the completed audit attempt, not the later consolidated file count:

```text
ONLY_PRODUCT_DESIGN_PRINCIPLES_CHANGED_THIS_RUN=YES
OTHER_12_EXISTING_WIP_FILES_BYTE_IDENTICAL=YES
PREVIOUS_PRINCIPLES_TEXT_PRESERVED=YES
MANDATORY_PRINCIPLES=12
WORKSHOP_CRITERIA=8
SELF_SERVICE_LAYERS=3
REFERENCE_AND_WHITESPACE_CHECKS=PASS
git diff --check: PASS
STAGED_FILES=0
```

ATTEMPT 1 reported DEVIATIONS: NONE; BLOCKED: NONE for completing the audit; NOT COMPLETED: NONE within the authorized scope. Coverage was originally reported in the owner conversation without a separate audit file. No runtime tests, staging, commit, push or deployment were performed.
