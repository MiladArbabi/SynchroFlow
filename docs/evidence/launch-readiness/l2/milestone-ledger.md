# L2 — Shopify lifecycle launch-readiness ledger

Date: 2026-12-16
Branch: feat/launch-readiness-l2
Status: Engineering certified 2026-12-19; consolidated release and production acceptance outstanding.

## 2026-12-17 owner release waiver

Owner MiladArbabi explicitly authorized proceeding with the L2 release despite
unexecuted L2.8 browser acceptance and role journeys. The waiver is not browser
acceptance evidence and does not mark any checklist item PASS. Recount and
Opening Count desktop/mobile behavior, role journeys, Shopify OAuth callback,
password recovery, invitations, revocation and individual Problem Center grants
remain residual runtime risk until separately exercised.

The isolated ngrok public origin was blocked by its HTTP request quota. A
Cloudflare quick Tunnel was attempted twice, but neither generated hostname
resolved in the environment. No role or Shopify identity safeguard was
bypassed, no production inventory test was performed, and no production
Shopify configuration or fixture was changed.

## Governing priority

Shopify App Store submission takes precedence over product expansion
until explicitly superseded by the owner.

## Milestone state

| Milestone | Status |
|---|---|
| L2.1 Lifecycle audit | Complete |
| L2.2 Founder identity | Released 2026-12-17; automated verification passed; Help reconciled 2026-12-19; production acceptance outstanding |
| L2.3 Secure session handoff | Released 2026-12-17; automated verification passed; Help reconciled 2026-12-19; production acceptance outstanding |
| L2.4 Webhook reliability | Released 2026-12-17; automated verification passed; no Help change needed (no merchant-facing control); production webhook delivery reconciliation outstanding |
| L2.5 OAuth error recovery | Released 2026-12-17; owner approved; Help reconciled 2026-12-19; production acceptance outstanding |
| L2.6 Team consolidation | Automated verification passed; non-blocking UX refinements deferred |
| L2.7 Environment isolation | Complete — runtime verified ready for merchant acceptance (2026-12-16) |
| L2.8 Real merchant journeys | Issues A/B/C and consolidated automated lifecycle assurance certified (owner, 2026-12-19); browser and live journeys deferred to production, not passed |
| L2.9 Billing and compliance | Pending — no verification recorded here; billing and CR-4 verification on production outstanding |
| L2.10 Integrated certification and release | In progress — commit, exact-SHA certification, migrations, deployment and production verification outstanding |
| L2.11 Housekeeping, documentation and Help pages | In progress — see administrative closure 2026-12-19; Help publication, issue closure, off-machine evidence backup and worktree retirement outstanding |

## L2.6 — SF-L2-TEAM-ACCESS-CONSOLIDATION-001

TM-01 through TM-11 approved and ratified.

Automated evidence: 60/60 passing across seven targeted suites,
including retained unchanged neighboring evidence.

- Team and member query isolation: 21 tests.
- Problem Center and routing: 18 tests.
- Membership integration: 14 tests.
- Permission authority: 7 tests.

Backend TypeScript passed.
Frontend static verification identified the same 17 previously accepted
errors before the final member-cache correction. No claim of a globally
clean frontend typecheck.

Settings → Team consolidates role permissions and individual Problem
Center access. Exactly three roles remain: Owner, Admin and Operator.
Ordinary membership mutations cannot demote or revoke an Owner.

Preserve commercial limits, backend authorization, tenant/session
isolation, truthful mutation feedback and settlement safeguards.

## Deferred UX refinements

Owner approved deferral until after Shopify submission:

- GH-1257: permission relevance and presentation, refresh icon.
- GH-1258: symmetrical member details and expandable Recent activity.

No waiver for security defects or misleading permission representations.

## Help reconciliation

Updated Team membership, role permissions, Problem Center access and
permission troubleshooting articles in the launch worktree.

Reviewed matching references in billing, returns, receiving, picking,
alerts and Help category metadata. No L2.6-specific changes required
to those references.

Help changes must publish in coordination with the corresponding
application release, not advertise unreleased behavior.

Earlier L2.2–L2.5 Shopify/authentication Help reconciliation remains
to be confirmed before integrated release.

## L2.7 — SF-L2-ENVIRONMENT-ISOLATION-001

Isolated, Shopify-connected acceptance runtime for the original LaSyncro
app (no new app), stopped before merchant installation.

### Configuration

All runtime material lives outside the repository in
`~/.lasyncro/l2-acceptance/` (directory 700, env files 600). No secret is
stored in tracked files, logs or this ledger (14 secret values scanned
across logs, preview config, worktree diff and ledger: 0 occurrences).

| Item | Value |
|---|---|
| Public origin | `https://peaky-manlily-deangelo.ngrok-free.dev` (pinned ngrok dev domain) |
| Tunnel | ngrok → `localhost:5174`; policy `ngrok-policy.yml` |
| Frontend | Vite dev server `127.0.0.1:5174`, `/api` → `127.0.0.1:3002` |
| Backend | `node apps/backend/.l2-acceptance-dist/server.js` on `127.0.0.1:3002` (production topology: one process, in-process workers) |
| PostgreSQL | `127.0.0.1:55432/synchroflow_l2_acceptance`, runtime role `sf_app` |
| Reconnect executor | `sf_shopify_reconnect_executor` via dedicated `SHOPIFY_RECONNECT_DATABASE_URL` |
| RabbitMQ / Redis | `127.0.0.1:55672` (mgmt `15673`) / `127.0.0.1:56379` |
| Shopify app | LaSyncro, client ID from authoritative `shopify.app.toml`; org Mabanu AB |
| Preview store | `ACCEPTANCE_STORE_1.myshopify.com` |

Files in `~/.lasyncro/l2-acceptance/`:

- `runtime.env`: backend environment. Generated; the dedicated JWT,
  refresh, encryption, admin-webhook and Stripe-webhook secrets are new.
  Only `SHOPIFY_API_KEY` and `SHOPIFY_API_SECRET` are reused, and the key
  was asserted equal to the toml `client_id` before writing.
- `frontend.env`: `VITE_API_URL` and the opt-in `LASYNCRO_VITE_*` settings.
- `l2ctl.sh`: start/stop/status control. Every process starts under
  `env -i` with only these files, so no shell variable, repository `.env`
  or QA setting is inherited.
- `shopify-app/`: external CLI app directory for the store-specific
  preview. It holds a copy of the authoritative toml, identical except for
  an added `[build]` block, plus `shopify.web.toml` with
  `auth_callback_path = /api/v1/integrations/oauth/callback/shopify`.
  The repository `shopify.app.toml` is unchanged.

Side-effect boundaries:

| Channel | Control |
|---|---|
| Shopify charges | `NODE_ENV=development`. `shopify.billing.controller` creates test charges only outside production |
| Billing reconciliation | `LOCAL_DISABLE_BILLING_RECONCILIATION=true`. Partner API credentials not inherited |
| Email | `RESEND_BASE_URL=http://127.0.0.1:9` and an inert key. Sends fail locally and nothing leaves the host |
| Stripe | Inert `sk_test_…` key (the SDK requires a non-empty key at import). No valid key exists in the runtime |
| Analytics | Backend PostHog requires production mode, so it is disabled. Frontend analytics is hostname/mode-gated, so it is disabled |
| Push / app events / Partner API | `VAPID_*`, `SHOPIFY_APP_EVENTS_*`, `SHOPIFY_PARTNER_*` absent |
| Carriers | No carrier credentials in the database. `NSHIFT_TEST_SHIPMENTS=true` |
| Dev webhook bypass | `x-dev-bypass-signature` is honoured in development, so ngrok denies any request carrying it (403 at the edge) |
| Admin webhook secret | Dedicated random value. Only app-signed webhooks verify |

Repository change (backward compatible): `apps/frontend/vite.config.ts`
reads the optional `LASYNCRO_VITE_PORT`, `LASYNCRO_VITE_API_PROXY_TARGET`,
`LASYNCRO_VITE_ALLOWED_HOSTS` and `LASYNCRO_VITE_SHOPIFY_INSTALL_PROXY`.
When unset, it resolves exactly as before (5173, `/api` →
`localhost:3000`). The install proxy forwards `/?shop=…&hmac=…` to the
backend, which matches the production routing of `handleShopifyInstall`.

Build isolation: the backend is compiled with
`tsc --outDir apps/backend/.l2-acceptance-dist --incremental false`.
This leaves the QA `apps/backend/dist` and `tsconfig.tsbuildinfo`
untouched. The output directory is excluded locally via
`.git/info/exclude`, not `.gitignore`. Workspace package builds were
already current, so no rebuild was needed. The build contains all
uncommitted L2.2–L2.6 sources (0 TypeScript errors).

### Commands (historical preview; local workflow supersedes these for daily development)

See `local-development-runtime.md` for the current local commands and acceptance evidence.

```sh
~/.lasyncro/l2-acceptance/l2ctl.sh start      # ngrok, backend, frontend, Shopify preview
~/.lasyncro/l2-acceptance/l2ctl.sh status
~/.lasyncro/l2-acceptance/l2ctl.sh stop       # reverse order; preview gets SIGINT for CLI cleanup
~/.lasyncro/l2-acceptance/l2ctl.sh build      # recompile after source changes, then restart backend
```

Logs: `~/.lasyncro/l2-acceptance/logs/{backend,frontend,ngrok,shopify-dev}.log`.

Do not start `worker-entry` for this environment. In development it runs
`docker exec synchroflow_mq rabbitmqctl purge_queue events` against the
QA broker, and production does not run it.

### Verification evidence (2026-12-16)

| Boundary | Result | Evidence |
|---|---|---|
| Migration parity | PASS | `dev-migration-parity` 270/270, newest 0271 (read-only, `sf_app`) |
| Runtime DB identity | PASS | `sf_app`, `rolsuper=false`, `rolbypassrls=false`; no `DATABASE_URL`/migration credentials in runtime |
| Reconnect executor | PASS | App `assertShopifyReconnectExecutorReady()` attestation |
| Tenant guard | PASS | Unscoped diagnostic query blocked with `TENANT_CONTEXT_MISSING` |
| RLS | PASS | 194 public tables with RLS enabled and forced |
| Infrastructure connections | PASS | Backend sockets only to 55432 (×3), 55672, 56379; none to QA 5432/5672/6379 |
| Queue topology / workers | PASS | App `declareTopology()` on the fresh broker; consumers on `sync_jobs`, `product_ingestion`, `execution.jobs.v1`; 43 worker start lines, 0 boot errors. `events` has no consumer by design (`QUEUE_CONSUMER_DISABLED`); `webhook.dispatch.v1` idle in default `sync` mode |
| Frontend API routing | PASS | `POST /api/v1/auth/refresh_token` → 401 from L2 backend directly, via 5174 and via the tunnel |
| Install routing | PASS | Tunnel `/?shop=<synthetic>&hmac=<invalid>` → backend 401 + L2 `shopify_install_hmac_invalid` audit; SPA served otherwise |
| Webhook ingress | PASS | Tunnel `POST /api/v1/shopify/webhooks` with an invalid HMAC → 401; with the bypass header → 403 at the edge, never reaching the backend |
| OAuth callback routing | PASS | Tunnel callback with malformed signature → backend 400 |
| Shopify preview | PASS | CLI session refreshed without owner login; preview applied to the acceptance store only, using the tunnel URL; active released version unchanged (`smb-a74b4d04-orders-updated`, 2026-12-07); no deploy |
| No installation | PASS | No Shopify install, OAuth or webhook traffic in tunnel inspector or backend log |
| QA preservation | PASS | QA API :3000 and Vite :5173 (same worktree) and worker unchanged (same PIDs/start times); :5173 still proxies to :3000 |
| Secret hygiene | PASS | 0 secret occurrences in logs, preview config, diff, ledger |

Two first-boot defects were found and resolved inside this environment.
Neither required a product change:

- Missing Stripe key: the SDK throws at import, so an inert key was set.
- On an empty broker, a consumer attached before `sync_jobs` existed. The
  404 closed the shared channel and cascaded every topology declaration.
  The fix was a single topology pass on the dedicated broker. Production
  brokers already hold the topology. The fresh-broker race is worth a
  later hardening issue.

### Limitations for L2.8

- ngrok free plan shows a one-time browser interstitial on each new
  browser. Before L2.8, open the public origin once in the acceptance
  browser and choose *Visit Site*. Shopify server-to-server webhooks are
  unaffected.
- Outbound email is blackholed. Invitation and password-recovery journeys
  need an owner decision: a real test mailbox and provider, or proof via
  logs and the database.
- Billing reconciliation and the Partner API are disabled until L2.9.
- The first `app dev` start in a fresh CLI state sends a signed synthetic
  `APP_UNINSTALLED` to `localhost:<CLI-assigned port>/l2-cli-synthetic-webhooks-disabled`.
  It cannot reach :3002 or the tunnel. Keep the web `port` unset.

### Restoration

1. `~/.lasyncro/l2-acceptance/l2ctl.sh stop`
2. If the preview remains on the store:
   `shopify app dev clean --path ~/.lasyncro/l2-acceptance/shopify-app --store ACCEPTANCE_STORE_1.myshopify.com`
3. Optional local cleanup: remove `apps/backend/.l2-acceptance-dist/` and
   its `.git/info/exclude` entry.
4. Infrastructure (only when retiring L2): `docker compose -p lasyncro-l2-acceptance -f ~/.lasyncro/l2-acceptance/compose.yml stop`.
   Volumes are kept unless the owner decides otherwise.

The released app configuration, production and QA stores are untouched.
Nothing needs restoring there.

## L2.8 — SF-L2-MERCHANT-ACCEPTANCE-001

### Attempt 1 — AUDIT (2026-12-16, read-only)

Live install on `ACCEPTANCE_STORE_1.myshopify.com` (shop 1).
Summary of verified evidence:

- Install: shop, owner membership, a 14-day Growth trial (`trialing`,
  `billing_provider=shopify`, ends 2026-12-30) and integration 1 were
  committed. The first OAuth callback then failed closed in
  `applyShopifyBillingState`. Cause: the L2.7 runtime omitted
  `SHOPIFY_PARTNER_*` and `SHOPIFY_APP_GID`. This was an environment
  defect, not a product defect. The owner relaunched, the founder was
  claimed via `online_launch` (`claim_source=legacy_claim`), and the
  handoff was consumed once. The first-install journey must be re-run.
- Orders: 6 paid SEK orders (4 unfulfilled, 2 fulfilled). Draft orders are
  excluded by construction (GraphQL `orders` connection).
- Webhooks: 13 topics registered; 0 deliveries recorded.
- Catalogue: 17 products, 26 variants. 23 variants have no SKU, 0 have a
  barcode, 25 have an image. Product types: 4 gift-card variants, 1
  archived product, 1 draft product.
- Physical truth: 0 on-hand everywhere. Economic `sale` movements are
  excluded from the physical projection
  (`rebuildInventoryProjection.ts`).
- The 7 stock-protection reorder alerts are not authoritative: they are
  derived from unverified zero physical stock.
- Billing: Shopify Managed App Pricing. Merchant Stripe routes are refused.
  Gap: direct `/register` defaults to `billing_provider='stripe'`.

Decisions: the owner ratified D1–D9 on 2026-12-16. The text of D1
(Partner read credentials for the isolated runtime and a re-run of the
fresh install) and D2 (direct-signup billing correction) is in the
Attempt 1 report. The text of D3–D9 has not been given to the agent and
is not reproduced here.

### Attempt 2 — Opening count regression contract and RED

Ratified contract: OC-01 … OC-10, as briefed. Test IDs use the
`L28-OC-nn` prefix because the earlier `OC01`–`OC04` suites
(`CountingSessionPage.oc0*.test.tsx`) belong to a prior contract.

Investigated authoritative rules:

1. Location-level expectation semantics. The authoritative comparison is
   the complete snapshot's `on_hand` at the mapped Shopify Location (555
   total). `shopify_opening_inventory_expectations` (667) is immutable
   sellable provenance across locations and is never cutover arithmetic
   (`inventoryRecount.service.ts` shop progress;
   `openingInventoryPhysicalTarget.service.ts` header). Any merchant-facing
   expectation must come from the snapshot and must never be shown during
   blind counting.
2. Eligibility (`openingInventoryPhysicalTarget.service.ts`). The cutover
   target is the sum of W-owned `inventory_truth`.
   - A variant is excluded only when its mapped-location level is absent,
     or untracked/inactive with a confirmed Shopify `on_hand` of 0, *and*
     all of its local truth is 0.
   - A non-physical variant (for example a gift card) is excluded only
     when it is zero on both sides.
   - Any nonzero physical count on such a variant keeps the key, so
     generation and the comparison (`openingInventoryComparison.service.ts`)
     reject the whole shop's cutover.
   - Product status (archived or draft) is not part of the rule.
   - Shopify zero or negative stock on a tracked variant with a present
     level is fully eligible.
3. Server opening-line creation (`addOpeningInventoryRecountLine`) accepts
   any variant of the shop and performs no eligibility check. Rediscovery
   is idempotent: it resolves to the effective, latest corrected line.
4. Generic search (`search.service.ts`) needs at least 2 characters, on
   both frontend and backend. It matches title, variant, SKU, barcode and
   LaSyncro barcode, returns no image, and applies no status or type
   filter.
5. Orchestration:
   - Each opening task is one frozen bin (#1164), hence "Bin 1 of 1".
   - Opening start created 4 tasks (PICK-01..04).
   - `GET /opening-inventory/progress` already returns authoritative
     shop-wide progress (`total_bins`, `complete_bins`, `bins[]` with
     `location_code`, `status`, `claimed_by`). The counting session does
     not receive it.
   - After `opening-complete` the session exits (`onComplete` →
     `exitSession`). There is no continuation to the next location.
6. Retained, unchanged guarantees that are not re-run:
   - explicit empty-bin confirmation (`CONTRACT-1164-UI-05`);
   - opening-line path versus the recount `unexpected_item` path
     (`-UI-03`/`-UI-04`);
   - selection, correction, interruption and receipt recovery
     (`oc01`–`oc04`);
   - quantity entry (`quantity-rc04`);
   - claim-generation recovery (`rc04-recovery`).

RED evidence (2026-12-16): suite
`tests/unit/ui/wms/CountingSessionPage.opening-acceptance-l28.test.tsx`,
7 tests, 5 RED and 2 guards passing.

| Contract | Result | Missing guarantee |
|---|---|---|
| L28-OC-01 | RED | No results on open; query below 2 characters is ignored |
| L28-OC-02 (open list) | RED | Depends on OC-01 |
| L28-OC-02 guard (typed) | PASS | No-SKU product selectable by name via the opening-line path |
| L28-OC-10 | RED | Search results render no thumbnail (`img` absent) |
| L28-OC-06 | RED | No "Location 1 of 4" or warehouse-wide progress in the session |
| L28-OC-05 | RED | No "Continue to PICK-02" after confirmation; PICK-03 (other claimant) correctly not offered |
| L28-OC-05 guard (last location) | PASS | No continuation control when none remain |

Retained guard run: 8 suites, 107/109 passing. Two tests failed under
parallel load: `oc03` "interrupted manual entry…" and `rc04-recovery`
"explicit quantity correction…". Both suites pass in isolation (6/6 and
25/25). No `modules/wms` source change exists, so these are pre-existing
timing instability, recorded and not altered (SAFE-09).

Backend contracts are specified, but their RED is deferred to IMPLEMENT
on the disposable integration harness (TEST-10). This attempt allowed
no additional infrastructure.

### Attempt 3 — RED → IMPLEMENT → VERIFY (2026-12-16)

Ratified contract (owner, 2026-12-16):

- OC-01 Immediate product search and catalogue browsing.
- OC-02 Selection by title, variant, SKU or barcode, including products with
  no identifiers.
- OC-03 Direct quantity entry, increment/decrement and barcode scanning.
- OC-04 Multiple products and quantities per location.
- OC-05 Confirm a location and continue directly to the next eligible
  pending location.
- OC-06 Authoritative warehouse-wide progress.
- OC-07 Explicit empty-location confirmation.
- OC-08 Confirmed counts, interruption recovery and idempotency preserved.
- OC-09 Blind counting, tenant isolation, assignment authority and explicit
  Shopify writeback approval preserved.
- OC-10 Minimal, modern, responsive UX on existing components, with product
  thumbnails where available.
- U1.1 Genuinely non-physical products (gift cards) are excluded from
  countable discovery. Existing inconsistent records surface as exceptions.
- U1.2 Physical variants without a compatible Shopify inventory
  configuration stay discoverable, with contextual warnings.
- U1.3 Actual counts are preserved. Incompatible records must be resolved
  before writeback approval. No false zero; no discarded observation.
- U2 Archived and draft products are retained with status labels. Status
  alone never decides physical eligibility.
- U3 The proposed progress and continuation interfaces are accepted, within
  existing conventions.
- U4 Targeted backend RED on the disposable harness is authorized.
- U1.3 copy (owner-ratified): **Inventory setup needs attention** — "Some
  counted products are not configured for inventory tracking at this
  Shopify location. Review the affected products before syncing your
  stock." Configuration incompatibility is classified apart from Shopify
  connectivity and names each affected product and its issue.
- Binding UX: keep the Recount workflow and appearance. Product search is
  integrated below the scanner, using the shared map/global suggestion
  design (thumbnail, name, variant, SKU). There is no separate selection
  dialog.

Backend RED (rc1 disposable runner): new suite
`tests/integration/wms/opening-count-catalogue-l28.test.ts`, 8 tests.
7 failed as expected (catalogue route absent → 404; a gift-card line was
accepted → 200). The archived-variant guard passed.
`TEST_DB_CLEANUP_OK=zero_orphans_baseline_preserved`.

Implementation:

- `GET /wms/recount-tasks/:taskId/opening-catalogue`
  (`listOpeningInventoryCountCatalogue`).
  - Access: count RBAC, opening task only, countable status, claimant only.
    Tenant-scoped.
  - Lists physical products only. Accepts an empty query or any query
    length.
  - Returns image, product status and a snapshot-derived warning
    (`not_stocked_at_location`, `not_tracked`, `inactive_at_location`).
  - Returns non-physical-with-stock or counted exceptions.
  - Returns no quantities.
- `addOpeningInventoryRecountLine` refuses a new non-physical line with
  409 `OPENING_VARIANT_NOT_COUNTABLE`. An existing line is still returned
  first, so observations are kept and replay is idempotent.
- Setup classification:
  - The comparison and generation paths collect every target configuration
    incompatibility. They throw `OpeningInventorySetupError`
    (`OPENING_CUTOVER_INVENTORY_SETUP`, 409, fixed public message, `affected`).
  - Unknown flags, duplicate evidence and unusable quantities remain
    `OPENING_CUTOVER_SHOPIFY`.
  - The progress read and the approval response name the affected products
    (identity only).
  - The cutover card shows the ratified title and copy, plus the product list.
  - Resolution reuses the existing path: fix in Shopify, then refresh.
- Session:
  - Integrated `ProductSearchField`. Additive props: thumbnail, badge,
    warning, full width, disabled. The quantity line renders only when
    on-hand is supplied, so the map search is unchanged.
  - Header: "Location N of M · X of M locations complete" from authoritative
    progress.
  - After confirmation, "Continue to <location>" appears only when an
    eligible location is waiting. Eligibility mirrors the claim rule.
    Otherwise the session exits as before (GH-1191).
- Module:
  - Per-task remount and stable catalogue callback.
  - Progress is re-read after completion.
  - Continuation goes through the existing `findUsableCountTask` /
    `onCountSessionEnter`. The session's Brief keeps the claim step.

OC-05 hang classification: RUNTIME DEFECT, not a harness artifact.

- Continuation switched sessions while the URL still named the completed
  task. During the refresh, the task list still showed that task as claimed
  by the user.
- The resolution effect re-opened it. The two sessions then rewrote
  `countTaskId` alternately and indefinitely. The instrumented trace
  alternated RESOLVE/FOCUS between the two task ids.
- Fixed by applying the existing GH-1191 exit fence (`exitedCountTaskIdRef`)
  before handing off. The refresh is retained.

Verification:

| Selection | Result |
|---|---|
| Backend integration: catalogue L28 + #1164 HTTP | 31/31 |
| Backend integration: cutover generation | 51/51 |
| Backend unit: cutover controller + comparison oc05 | 58/58 |
| Frontend: L28 session (8), OC01–OC03, card, page opening/continuation/GH-1191, shared field, map searches | all pass (see note) |
| Earlier frontend selection (before the integrated search) | 19 suites, 236/236 |
| Typecheck | backend clean; frontend/modules checked against source: no error on any changed line |

Note: under parallel load, the first L28 test and `oc03` "interrupted
manual entry" can exceed 5 s. Both pass serially. This matches the
Attempt 2 baseline instability.

Coverage changes (relevance standard):

- Retargeted, invariant kept:
  - OC01 page wiring: `/search` → opening catalogue; identity only, no
    quantities.
  - OC01–OC03 and L28: dialog interactions → integrated combobox.
  - OC02: dropped the obsolete dialog Cancel step.
- Reclassified: oc05 inactive/untracked/absent, generation D10C/D10H and the
  absent-preview case now expect the setup code and name the affected
  product. Duplicate evidence, unknown flags, unusable quantity and every
  provider/connectivity case still assert `OPENING_CUTOVER_SHOPIFY`.
- New: L28-U1/U2 session contract, L28-U1.3 comparison, controller and card
  contracts, and the L28-OC-05 real-page continuation.

Help: `getting-started-with-lasyncro.mdx` documents the integrated search,
labels and warnings, progress, continuation, and the setup guidance.

Not done: browser acceptance against the isolated fixture; final
certification.

## Mandatory outstanding acceptance

L2.7 must establish isolated app identity, database, queue and disposable
merchant fixtures before consequential provider or browser testing.

L2.8 must verify actual Owner/Admin/Operator authority, invitations
and password recovery, role changes, revocation, individual Problem
Center grants, session transitions and real Shopify lifecycle journeys.

Retain migration compatibility, webhook recovery and founder-authentication
cutover obligations for integrated release.

No production certification, deployment or connected QA-shop mutation
is claimed by this record.

Reconcile existing defect issues against release evidence before closure.

### L2.8 — Recount UX parity contract

Owner-ratified OC-D01–D22. Existing OC-01–OC-10 remain binding.

- UX-01: Unified scanner/search input with existing barcode authority.
- UX-02: Viewport-bounded suggestions without page overflow.
- UX-03: Canonical execution shell, left-hand map and responsive parity.
- UX-04: Active amber, server-confirmed green, remaining neutral.
- UX-05: Authoritative progress and eligible-location continuation.
- UX-06: Canonical Exit CTA, confirmation and focus restoration.
- UX-07: Suppress Online badge; preserve offline recovery.
- UX-08: Preserve blind counting, assignment, recovery and inventory integrity.

Status: IMPLEMENTED (jsdom GREEN). Owner browser acceptance pending.
No new architecture or speculative backend changes. Frontend only.

#### RED (2026-12-16, before product changes)

Suites: `CountingSessionPage.opening-acceptance-l28` (extended) and
`CountingSessionPage.oc03` (UX-07 expectation superseded). 13 failed / 12 passed.

| Contract | RED evidence |
| --- | --- |
| UX-01 | OC-01: separate `Scan product barcode` input present; typed Enter shows no unified field; selection does not refocus a unified input |
| UX-02 | `ProductSearchField` has no `data-placement`; list always below at 280px |
| UX-03 | no `counting-session-shell`; no map region; no Show map |
| UX-04 | no canvas rendered |
| UX-05 | no segmented header progress |
| UX-06 | Exit not in canonical shell; Keep counting does not restore focus |
| UX-07 | `Online` rendered while connected (oc03) |
| Guards passing at RED | OC-01 browse, OC-02 no-SKU selection, OC-05 continuation/no-next, OC-06 progress text, OC-10 thumbnails, U1/U2, OC03 recovery cases |

Browser-only (not provable in jsdom): real viewport flip/clipping, internal
list scroll without page scroll, touch interaction, amber pulse rendering,
reduced-motion, md breakpoint layout.

#### Decisions

- UX-01: unified input applies to opening counts (the only surface with
  competing inputs). Ordinary recount keeps its scanner; its semantics are unchanged.
- Barcode authority: Enter with no highlighted suggestion resolves through
  `onResolveBarcode`. `useScanSourceDetector` (WMS-USB-01) classifies the
  submission; a scanner-speed miss shows `Barcode not recognised`, a hand-typed
  miss stays silent search. Highlighted suggestion + Enter selects it.
- When every discovered line is saved, the unified input stays available under
  `Count recorded` (previously search stayed available there while the scanner
  hid). Saved-product refusal (OC-02) is unchanged.
- UX-02: placement chosen per open from the anchor rect; bounded by the
  established 280px cap and by the available side. Recomputed on resize/scroll.
  Applies to all consumers; default (room below) is unchanged.
- UX-04: new opt-in `active` destination tone (amber, same pulse and
  reduced-motion rule as UX-C13 search highlight). Completed = committed
  opening locations (or fully server-recorded ordinary bins). No quantities,
  no selection/navigation handlers.
- UX-05: in-card position caption and single-bin bar removed; the shell header
  is the one progress surface (completion screen included).

#### Modified files

- `modules/wms/src/ui/pages/CountingSessionPage.tsx` — shell, map, unified input, exit focus, offline-only badge.
- `modules/shared/src/ui/ProductSearchField.tsx` — `onSubmit`, `leading`, `frameSx`, `inputStyle`, `inputRef`, viewport placement.
- `modules/wms/src/ui/components/ScannerField.tsx` — exported `scannerFrameSx`, `ScannerIconTile`, `ScannerStatusPill` (ScannerField itself unchanged visually).
- `modules/wms/src/ui/pages/StowSessionPage.tsx` — `StowFloorMap` optional `completedLocationCodes`, `destinationTone`.
- `modules/shared/src/ui/IsometricCanvas.tsx`, `IsometricCanvas.types.ts` — `active` tone with pulse.
- Tests: L28 suite extended (UX-01..06); oc01/oc02/oc03/countCompletionExit
  placeholder selector updated to the unified field (superseded, same guarantees);
  oc03 Online expectation inverted per UX-07 (Offline guard retained).
- Help: `getting-started-with-lasyncro.mdx` (unified field, header progress, map, Exit).

#### GREEN (serial, `--runInBand`)

- Target: L28 + oc01/oc02 + OpeningInventoryCountingSession — 64/64.
- Recount neighbours (oc03, oc04, quantity-rc04, rc04-recovery, Recount*,
  countCompletionExit, countFocus, recountCreateEntry) — 143/143.
- Shared consumers (ProductSearchField.c12, IsometricCanvas destination and
  rack-level, Stow map, ExecutionSessionShell, Overview map inspection, Floor
  Planning workspace) — 83/83.
- Free Stow canonical shell, reconcile review — 16/16.
- `tsc --noEmit` (wms) clean after one incremental `modules/shared` build.

#### Outstanding — owner browser acceptance

1. Desktop ≥ md: map left, execution right; Exit top-right.
2. Mobile: scanner first; Show/Hide map; a hardware scan never lands on the toggle.
3. Field near bottom of a short viewport: list opens upward, scrolls internally, page does not scroll.
4. Hardware scanner: known barcode counts; unknown barcode errors. Typed name + Enter: no error.
5. Current location pulses amber; reduced-motion: steady amber; completed green after Complete bin only.
6. Exit → Keep counting returns focus; Back to Warehouse leaves the count open.
7. Offline: Offline badge and pause shown; no Online badge when connected.
8. Autofocus opens the catalogue list on bin confirm — confirm it does not obstruct counting rows on a phone.

### L2.8 — Opening count quantity and interaction simplification

Owner-ratified OC-D23–D31 (SF-L2.8 brief, 2026-12-16). Opening counts only;
ordinary Reconcile Inventory unchanged. OC-01–OC-10, UX-01–08 remain binding.

- QTY-01: Inline numeric field and +/− on each unsaved row; no Enter quantity
  modal, None here or Can't count in normal opening interaction.
- QTY-02: Empty field until counted; selection is not a count; a scan adds one;
  invalid input refused; Save Bin Count never defaults an unresolved quantity to 0.
- QTY-03: Compact removal of an unsaved selection through a narrow server authority.
- QTY-04: Inline edit before save; saved correction via existing immutable lineage.
- QTY-05: Settled bins refuse quantity and removal changes.
- QTY-06: Empty-bin confirmation, Save Bin Count / review / completion,
  recovery, blind counting and Shopify approval preserved.

Status: IMPLEMENTED and VERIFIED (jsdom + disposable backend integration
GREEN; backend and WMS typecheck clean). Owner browser acceptance pending.

#### Removal authority (bounded inspection)

No removal path existed (only add, count, skip, complete). Added
`DELETE /recount-tasks/:taskId/opening-lines/:lineId` (count RBAC, same
gates as opening-lines) → `removeOpeningInventoryRecountLine`: hierarchy
lock → task `FOR UPDATE`; opening purpose, `claimed|counting`, caller is
claimant; line must have no count, no skip, no `recount_of_line_id`, no
successor, no finding, expected 0. Otherwise 409 `OPENING_LINE_NOT_REMOVABLE`
(or existing not-countable/ownership codes). An absent line on a locked
countable task returns `removed: true` (idempotent replay). Committed tasks
are not countable, so settlement is protected (QTY-05). Opening tasks are
created without lines, so every removable row is an operator selection.

Correction semantics unchanged: saved counts are corrected only through
`recordCount` with `correction: true` (replacement line, receipt replay);
the on-screen value changes only after a verified replacement.

#### RED (2026-12-16, frontend, before product changes)

New `CountingSessionPage.opening-quantity-l28` + superseded `oc01`:
22 failed / 7 passed. All QTY-01/02 cases, QTY-03 remove/refused-remove,
QTY-04 inline edit and the OC01 manual-total cases failed (no inline field,
no Remove). Passing guards: saved lines offer no removal, saved correction
lineage, committed task shows no controls, OC01 selection/scan guards.
Backend RED not captured: tests written after the service change, and the
disposable harness refused the host context (`DISPOSABLE_TEST_CONTEXT_REJECTED`);
existing `sf-rc1-*` containers belong to other runs and were not reused.

#### Modified files

- `modules/wms/src/ui/pages/CountingSessionPage.tsx` — inline row controls, explicit-zero tally, save validation, removal, `onRemoveOpeningLine` prop; ordinary undo keeps exact prior behaviour.
- `modules/wms/src/ui/pages/WmsModuleFT2.tsx`, `apps/frontend/src/pages/ft2-pages/WmsOperationsPage.tsx` — removal wiring.
- `apps/backend/src/services/wms/inventoryRecount.service.ts`, `apps/backend/src/api/wms/inventoryRecount.controller.ts`, `apps/backend/src/api/wms/wms.routes.ts` — removal authority.
- Tests: new `CountingSessionPage.opening-quantity-l28.test.tsx`; superseded
  modal/None-here steps in `oc01`, `oc03`, `oc04`, `WmsOperationsPage.countCompletionExit`
  (same guarantees; opening explicit 0 now saves as `bin_quantity`);
  `opening-inventory-http-1164` + QTY-03-REMOVE-01..04, QTY-05-REMOVE.
- Help: `getting-started-with-lasyncro.mdx`.

#### GREEN (serial, `--runInBand`)

- QTY + oc01/oc03/oc04 — 49/49.
- L28 + oc02 + OpeningInventoryCountingSession — 52/52.
- Ordinary/neighbours (quantity-rc04, rc04-recovery, Recount*, countCompletionExit,
  countFocus, recountCreateEntry, reconcile-review-rc04, WmsCtaTierConsistency) — 188/188.
- `tsc --noEmit` backend clean. wms: only pre-existing `openOnFocus` error
  (stale `modules/shared` dist from UX-01-CORRECTION; not rebuilt).

#### Closure pass (2026-12-16, owner-approved)

Harness diagnosis: `DISPOSABLE_TEST_CONTEXT_REJECTED` is by design when
`scripts/with-test-db.js` runs on the host. It accepts only a verified
container topology. Ran through `scripts/ci/local-integration.sh`, which
reuses this worktree's own labelled `sf-rc1-c6b17d4f7974-*` resources (the
script replaced its stopped containers). No safeguard bypassed. The L2
acceptance DB, Shopify fixture, QA and production were untouched.

Backend RED (pre-change comparison): this worktree with only the new DELETE
route path renamed for one run, then byte-restored (`cmp` verified). No other
worktree change was reverted. `opening-inventory-http-1164`: 5 failed (all
QTY removal contracts, route absent) / 23 passed. Limitation: this proves
route absence, not a pre-change service; the service function had no prior
version.

Added contracts: QTY-03-REMOVE-TENANT (foreign tenant → 404, line kept) and
QTY-03-REMOVE-RACE (a concurrent count and removal either keep a recorded count
or remove an uncounted line; never both).

Backend GREEN (serial): `opening-inventory-http-1164` (30) +
`recount-operation-recovery-rc1330` (opening correction lineage, receipts,
claim generation, recovery guard) — 78/78. Per-run `synchroflow_test_*` DB
dropped (0 remain). This worktree's runner containers stopped as found.

Manual quantity provenance: typed totals are recorded under
`<task+claim-generation tally key>-manual` in sessionStorage. They are
restored with the tally on load and on recovery readback, filtered to
unresolved lines, and cleared with the tally (save, finish, empty tally).
Claimant and generation isolation are inherited from the existing key.
RED (restore disabled for one run, then byte-restored): "reload keeps the
typed total and saves it as bin_quantity" failed (`unit_scan` received).
Scan-only reload and generation isolation passed. GREEN: QTY suite 19/19.

Shared build: `npm run build -w modules/shared` (incremental `tsc --build`,
gitignored dist only). WMS `tsc --noEmit` is now clean.

Frontend guards after provenance: QTY, oc01, oc03, oc04, rc04-recovery,
quantity-rc04, countCompletionExit — 97/97. Earlier 289 passing frontend
tests reused as evidence for unchanged contracts.

#### Outstanding

1. Owner browser acceptance (checklist in the SF-L2.8 report).

### L2.8 — UX-09 scroll-free execution, UX-10 browser autocomplete

Owner-ratified corrections. Opening count only; no backend change.

- UX-09: Map, scanner and Save Bin Count stay visible; only the product list
  scrolls. Responsive behaviour and touch targets preserved.
- UX-10: Native history/autofill suppressed on opening scan and quantity
  inputs; LaSyncro suggestions, scanner input, keyboard navigation and focus
  recovery preserved.

Audit: Stow confines overflow to its activity list (`maxHeight` +
`overflowY: auto`) inside the canonical `ExecutionSessionShell`; reused that
pattern. Opening count lost height to a 100px step track and nested padding.
`ScannerField` and `ProductSearchField` already set `autocomplete="off"`; the
inline quantity field did not, and none disabled autocorrect, autocapitalize or
spellcheck.

RED (`CountingSessionPage.opening-quantity-l28`, UX-09/UX-10): 3 failed (no
`opening-count-lines` region; no step-track boundary; `autocorrect` absent).
1 passed (suggestion keyboard selection guard).

Implementation:
- `CountingSessionPage.tsx`: for opening, the step track renders only for the
  location scan; the product list is the single scroll region
  (`maxHeight` xs 38vh, md min(42vh, 360px), contained overscroll); title and
  card padding tightened; quantity field `autocomplete/autocorrect/autocapitalize`
  off, `spellcheck=false`. Ordinary counting layout unchanged.
- `ScannerField.tsx` and `ProductSearchField.tsx`: add autocorrect/autocapitalize
  off and `spellcheck=false` beside the existing `autocomplete="off"`. These are
  shared, so Stow and other consumers inherit the same input hardening.
  No behavioural change.

GREEN (serial): QTY/UX + L28 + oc01–oc04 — 87/87. ProductSearchField, Stow,
quantity-rc04, rc04-recovery, countCompletionExit — 204/204. Shared incremental
build; WMS `tsc --noEmit` clean. Help: no change (no user-facing step changed).

jsdom cannot prove actual viewport fit or a browser's own autofill heuristics;
both are left to owner browser acceptance.

### L2.8 — UX-11 two-click opening bin transition

Owner-ratified. Opening count only; ordinary Reconcile Inventory unchanged;
no backend change. Existing APIs and claim authority reused.

Audit (before): Save Bin Count → Complete bin → modal Complete bin →
Continue to <next> → Brief Claim & Start Count (5 clicks). Pick/Stow
continue in-session. Count orchestration already had `onCompleteOpening`
(settlement), `continueOpeningLocation` (task handoff + URL fence) and the
Brief's `handleStart` (claim + claimant/generation verification).

Contract (`CountingSessionPage.opening-transition-ux11`, UX11-01..07):
- UX11-01 Review & Complete Bin validates quantities and opens the
  confirmation listing products and quantities; nothing is saved yet; Go back
  keeps them editable.
- UX11-02 Confirm & Continue: save outstanding lines (exact-operation path),
  then complete, then continue to the next eligible location.
- UX11-03 A failed save never completes; a failed completion never advances.
- UX11-04 The final bin exits normally (no Shopify approval).
- UX11-05 A continuous entry claims through the existing verified claim path
  without the Brief; a failed claim falls back to the Brief with its error and
  Claim & Start Count, once (no automatic retry).
- UX11-06 A normal entry still shows the Brief and does not claim.
- UX11-07 Explicit empty-bin confirmation keeps its wording and continues.

RED: 10 failed / 1 passed (UX11-06 guard).

Implementation:
- `CountingSessionPage.tsx`: one opening CTA (Review & Complete Bin, or Confirm
  bin is empty); quantity validation and save loop factored from
  `handleFinishBin` (ordinary path unchanged); confirmation lists quantities and
  is labelled Confirm & Continue / Confirm & Complete; completion continues
  directly; the intermediate "Continue to" screen is removed; `autoClaimOnEntry`
  runs `handleStart` once and shows "Starting <location>…" instead of the Brief.
- `WmsModuleFT2.tsx`: continuation marks the next session `autoClaim`; the
  completion wrapper awaits the opening-progress refresh before continuing, so
  the completed bin is green and the next is current (amber) on entry.
- `WmsOperationsPage.tsx`: entering a count session clears the previous
  "counted and submitted for review" notice.

Superseded tests (same guarantees): Save Bin Count clicks in QTY, oc01, oc03,
oc04, countCompletionExit replaced by a Review → Confirm helper; oc01 now
expects completion after the verified save; L28-OC-05 and countCompletionExit
continuation assert direct continuation and one server claim (fixture without
claimed readback → safe Brief retry).

GREEN (serial): UX-11 11/11. QTY/UX + L28 + oc01/oc03/oc04 + countCompletionExit
and UX-11 — all passing. oc02, quantity-rc04, rc04-recovery,
OpeningInventoryCountingSession, countFocus, recountCreateEntry,
reconcile-review-rc04, Recount* — 195/195. WMS `tsc --noEmit` clean.

Not proven in jsdom: map colour timing on a real refresh, stale-notice clearing
(no dedicated test), real claim readback success through WmsOperationsPage.
These are covered by owner browser acceptance.

### L2.8 — GH-1372 opening-inventory recovery: audit and ratified contract

Owner-ratified 2026-12-16 (contract and D1–D6 as proposed). Audit was
read-only; no code, DB or fixture changes. Status: CONTRACT RATIFIED; RED not started.

Audit findings (source-backed):
- F1 Cohort frozen once (`createOpeningInventoryCohort`, `lockOpeningInventoryStart`); later-mapped bins cannot join.
- F2 Committed opening tasks are not countable; no supplemental path.
- F3 Cutover target = current W-owned truth; readiness never proves every active stock bin was counted, so an uncounted bin is implicitly published as 0 (unsafe).
- F4 Execution re-fingerprints the target (`PHYSICAL_TARGET_CHANGED` → `requires_regeneration`); a frozen, unexecuted generation replays a stale approval.
- F5 After sync: known-variant correction (recount → `reconciliation_correction` → publication intent) and Free Stow exist; unrecorded variant / empty or new bin has no path (recount lines only from non-zero truth; `unexpected_item` is evidence only; receive requires a PO).
- F6 `opening_inventory_shopify_synced_at` is the before/after boundary; pre-sync recount corrections are held (`NO_CONVERGED_CUTOVER`) — possible double publication after convergence is unproven.
- F7 Hierarchy lock → cutover advisory lock, claim generations, tenant transactions, recount RBAC and operation receipts are reused.

Ratified contract:
- C1 Pre-sync supplemental opening task linked to the settled original (originals immutable). Per variant: delta = counted physical total − current bin truth; +delta movement + LSU issue, −delta LSU retirement; explicit 0 is measured, uncounted variants unchanged; line-derived idempotent ids via operation receipts.
- C2 Authorized scope extension for later-mapped/uncounted bins; progress and denominator refresh.
- C3 Approval/generation refuse `UNCOUNTED_STOCK_LOCATION` while any active stock bin lacks a settled opening task.
- C4 Supplements refused while a generation is executing/verifying/blocked; a frozen unexecuted generation is invalidated and requires fresh comparison and explicit approval.
- C5 Post-sync: no opening replay; bounded recount line for a variant at a bin with zero truth through existing commit and publication.

Decisions: D1 owner/admin initiate, operators count assigned tasks. D2 negative
corrections require exact-unit identification and custody/representation proof; oldest-first or arbitrary LSU retirement is prohibited. D3 a bin pending supplement shows not
settled. D4 extend Reconcile Inventory (not finding conversion). D5 F6 fix in
scope if the RED probe confirms double publication. D6 RED via
`scripts/ci/local-integration.sh` on this worktree's containers; acceptance
fixture untouched.

RED contract: unaffected bins/variants unchanged; totals not increments
(replay-safe); no implicit zero; in-flight refusal; stale-approval
invalidation; uncounted-bin approval block; post-sync known/new-variant/empty-bin
recovery published exactly once; F6 probe; tenant, RBAC and concurrent
count/supplement races.

#### GH-1372 RED (2026-12-16, before any product change)

Suite: `tests/integration/inventory/gh1372-opening-recovery.red.test.ts`, via
`scripts/ci/local-integration.sh` (this worktree's own `sf-rc1-c6b17d4f7974-*`
containers; per-run DB cleaned, zero orphans). 11 failed / 11.

Named authorities: `createOpeningInventorySupplement(trx, { shopId,
locationCode, requestedBy, assignedTo })` → `{ recount_task_id,
supplements_task_id }`; refusal codes `OPENING_SUPPLEMENT_FORBIDDEN`,
`OPENING_SUPPLEMENT_LOCATION`, `OPENING_SUPPLEMENT_AFTER_SYNC`; progress exposes
`uncounted_locations`; `createRecountTask({ discoveredVariantIds })`.

- C3-01 behavioural RED: baseline `ready_for_cutover` passed; after mapping
  B-NEW, `all_bins_settled` stayed `true` (implicit zero proven).
- C2-01/02, C1-01..04, D1-01, T-01, C5-00: supplement authority absent.
- C5-01 behavioural RED: `[RECOUNT_CREATE] No lines match scope=location`
  for a zero-truth variant at an empty bin.

Not yet in RED (second pass): C4 in-flight refusal and stale frozen-generation
invalidation, F6 held-correction double-publication probe, concurrent
count/supplement race, post-sync publish-exactly-once.

#### GH-1372 RED second pass (2026-12-16)

Same runner and isolation; per-run DB cleaned, zero orphans. Both suites:
18 failed / 14 passed / 32. The 14 passes are the existing E05 regeneration
contracts, unchanged.

- C4-01 (executing / verifying / blocked) → expects `OPENING_SUPPLEMENT_SYNC_IN_PROGRESS`,
  no task, generation N byte-identical. C4-02 converged → `OPENING_SUPPLEMENT_AFTER_SYNC`.
  C4-03 frozen N without execution: a settled supplement (delta 0) must force
  a fresh provider read and N+1, never replay N. Appended to
  `opening-inventory-cutover-regeneration.service.test.ts`.
- R-01 concurrent supplements on one bin → exactly one task. R-02 supplement
  settlement concurrent with an original-bin replay → truth and LSUs = 5.
- All fail only because the supplement authority is absent.

Withdrawn by source evidence (no RED):
- F6 / D5: held pre-sync corrections are never dispatched or released
  (`shopifyRecountCorrectionSync.service.ts:16-23`, dispatch selects only
  pending/blocked/ambiguous at `:224`; protected by
  `shopify-recount-correction-dispatch-rc04` "held_no_baseline cannot be
  released … never dispatched"). No double publication.
- C5 publish-exactly-once: once C5 creates the line, commit, movement and
  intent are the existing idempotent `commitRecount` path (rc04 suites). It will
  be verified in GREEN, not manufactured as RED (SAFE-09 / TEST-03).

RED complete for C1–C5, D1, tenancy and concurrency. Next: IMPLEMENT.

#### GH-1372 IMPLEMENT checkpoint (2026-12-16, paused on owner instruction)

Worktree `SynchroFlow-launch-readiness`, branch `feat/launch-readiness-l2`,
HEAD `53654fced` (uncommitted). Stage: IMPLEMENT, partial; no GREEN run yet.

Status: C1 PARTIAL (authority done, settlement not written) · C2 PARTIAL
(authority done, unverified) · C3 PARTIAL (progress done, unverified) · C4
PARTIAL (refusals in authority; frozen-generation invalidation not wired) · C5
PENDING · D1 PARTIAL (owner/admin check) · D2 REVISED — exact-unit authority required · D3 PARTIAL (chain-tip
progress) · D4 PENDING (with C5) · D5 CLOSED (F6 withdrawn) · D6 applied.

Changed in IMPLEMENT (all uncommitted, untested):
- Migration `20261228120000_0272_opening_inventory_supplements.ts`:
  `inventory_recount_tasks.supplements_task_id` (tenant FK, opening-only check,
  supplemented-once index); replaces `inventory_recount_tasks_opening_bin_unique`
  with one-original-per-bin and one-open-per-bin indexes;
  `shop_wms_settings.opening_inventory_scope_revised_at`. Never applied.
- `inventoryRecount.service.ts`: `getShopOpeningInventoryProgress` collapses
  supplement chains to the tip, adds `uncounted_locations`, and keeps
  `all_bins_settled` false while one exists; new
  `createOpeningInventorySupplement` + `OpeningSupplementRefusal` and codes.
  This file already held uncommitted L2.8 changes before GH-1372.
- `operatorAudit.service.ts`: audit action `opening_inventory_supplement`.

Interrupted safely: the settlement edit (`settleOpeningSupplementLines`, the
supplement branch in `completeOpeningInventoryBin`) aborted on a failed text
assertion before writing; the file does not contain it (verified: 0 matches).

Not verified: typecheck, migration up/down, all GH-1372 suites, existing
neighbours (opening-recount-bootstrap-progress, opening-inventory-http-1164,
E05 regeneration, rc1330, rc04). The written_off status and the reconciliation_correction
movement for negative supplements are assumptions against unread unit triggers.

Runner: no test process running; `sf-rc1-c6b17d4f7974-{pg,runner,inspection}`
left running by the last run (owned by this worktree). Acceptance DB, Shopify
fixture, QA and production untouched.

Next action: re-apply the settlement edit (see Remaining), then
`npx tsc --noEmit -p apps/backend`, then
`scripts/ci/local-integration.sh` on both GH-1372 suites plus the neighbours above.
Remaining: C1 settlement; C4 invalidation in
`readLatestGenerationDecision` (no execution, created_at < scope_revised_at →
regenerate) and an execution guard; C5 `discoveredVariantIds` in
`createRecountTask`; HTTP route plus merchant "Correct opening count" entry; Help;
browser acceptance.

#### GH-1372 resumed safety correction (2026-12-16)

D2 is corrected: no oldest-first or arbitrary LSU retirement. A negative supplemental total cannot select an LSU by age or table order. Settlement must identify the exact physical units and prove custody and representation before any unit transition or movement. Until that authority exists and is verified, negative supplements must fail closed. Existing positive opening issuance is line-derived and replay-safe; it does not supply negative retirement authority.

F6 remains a runtime-evidence gate: source and existing dispatch tests show `held_no_baseline` is excluded from selection, but a targeted integration probe must establish the before/after sync behavior before D5 is closed. Prior source-only withdrawal is not sufficient.

Targeted runtime evidence: `scripts/ci/local-integration.sh tests/integration/wms/shopify-recount-correction-dispatch-rc04.test.ts` passed 23/23 on the disposable runner; migration 0272 applied in that per-run DB and the DB was dropped (`zero_orphans_baseline_preserved`). The held-baseline test proves `sf_app` cannot release the row and dispatch remains idle. This does not yet prove the full pre-sync correction → convergence → no second publication sequence; F6 is therefore not closed. No product implementation or GREEN claim for C1–C5 is made.

#### GH-1372 REPORT-03 safety-contract checkpoint (2026-12-16)

Coordination comment: https://github.com/MiladArbabi/SynchroFlow/issues/1372#issuecomment-7784050539. The issue is the owner-decision channel; this ledger remains the engineering checkpoint. Earlier statements that F6/D5 were closed by source inspection are superseded by the pending full-sequence runtime probe.

Source-backed contract gap D2: `issueReconciledUnits` issues exact line-derived LSUs, but no general negative retirement authority exists. The database's held, quarantined, Problem Bin and pack unit guards require their own custody evidence. `classifyRepresentation` refuses exact-labelled recount correction, and `commitRecount` re-proves representation and custody under locks. A total-only negative supplemental line cannot identify which physical LSU disappeared. Oldest-first/arbitrary selection is prohibited. Pending owner choice: exact LSU scan/select with immutable per-unit retirement evidence and canonical fences, or defer downward supplements and keep the affected bin unapproved. No negative settlement before ratification.

Source-backed contract gap C5: `readAggregateCountProof` requires a clean prior committed cycle-count anchor. A discovered variant with zero truth and no anchor cannot satisfy it merely by adding a line. Pending owner choice: bounded, supervised measured count with a new aggregate proof and rechecked custody/representation, or canonical no-PO intake authority. Both must preserve the exact-unit refusal for labelled or uncertain stock, competing-correction fences and one durable publication intent. No C5 zero-baseline correction before ratification.

F6 targeted runner: 23/23 `shopify-recount-correction-dispatch-rc04` passed; `held_no_baseline` is unreleaseable by `sf_app` and dispatch stays idle. The pre-sync correction → convergence → no second publication sequence is not yet demonstrated. Migration 0272 applied in that disposable test DB and cleanup reported zero orphans; this does not certify migration down or product C1–C5. Status: CONTRACT DECISIONS PENDING; IMPLEMENT paused at safety boundary. Uncommitted L2.8/UX-11 preserved. No browser acceptance, certification, commit, push, deployment or acceptance fixture reset.

#### GH-1372 owner ratification and bounded continuation (2026-12-16)

Owner ratification: https://github.com/MiladArbabi/SynchroFlow/issues/1372#issuecomment-7784129909. D2 now requires exact missing-unit identity established from scanning remaining labelled stock or authorized investigation, with immutable per-unit retirement and movement under canonical custody/reservation/representation/window locks. C5 authorizes a bounded assigned zero-baseline quantity-managed count, with verified zero, clean window, no labelled footprint or competing custody, and new honest aggregate proof. Labelled or uncertain stock uses exact-unit investigation/Problem Center. These decisions supersede the pending-decision paragraph above.

C3/C4 implementation started: generation progress now refuses `UNCOUNTED_STOCK_LOCATION` explicitly; a frozen generation with no execution and a `created_at` older than `opening_inventory_scope_revised_at` enters regeneration instead of replay. Existing executing/verifying/blocked states retain their operation state. Backend TypeScript passed with `--noEmit --incremental false`; the initial no-emit command attempted to write its existing build-info file and was refused by the filesystem sandbox (not a code error). C4 targeted integration verification is in progress. C1 settlement and C5 writer remain pending; no GREEN claim for GH-1372 yet.

C4 targeted disposable runner result: `opening-inventory-cutover-regeneration.service.test.ts` 18 passed / 1 failed. C4-01 in-flight refusals, C4-02 converged refusal and retained E05 neighbors passed. C4-03 still fails after the supplemental count because C1 supplemental settlement has not been implemented; no N+1 is frozen. The per-run DB was dropped with zero orphan databases. This is a partial checkpoint, not GREEN.

#### GH-1372 exact-unit evidence gap (2026-12-16)

Further source audit before C1 settlement: opening `recordCount` stores `count_method` and a numeric `scan_count`, not the set of scanned LSU identities. The opening UI likewise tallies unit scans by number. `reviewLine(..., decision='escalate')` creates a Problem Center task but no missing-LSU resolution or retirement; `lost` is a unit status, not an authorized transition evidenced by this flow. Consequently, the current count cannot prove which exact LSU is absent, whether all remaining labelled units were scanned, or whether an unscanned unit was simply missed. No negative supplemental movement or unit transition has been written. The owner-ratified D2 requires a new exhaustive identity-capture and verification boundary before negative settlement; this is a genuine missing authority, not a basis for arbitrary retirement. C1 positive/zero settlement and C5 remain unimplemented. C3/C4 partial changes remain uncommitted; target runner 18/19, with the C4-03 dependency failure noted above.

#### GH-1372 engineering-lead bounded identity audit (2026-12-17)

Engineering-lead direction: https://github.com/MiladArbabi/SynchroFlow/issues/1372#issuecomment-7784305753. This is an AUDIT and contract proposal, not authority to write a negative supplement.

Opening `issueReconciledUnits` creates deterministic LSU rows for a numeric count with `status=stowed` and a recount-line anchor. It does not print, export, attach or acknowledge a physical LSU label. The Receive-line PDF/ack route is scoped to `receive_job_line_id`; an opening unit has none. The generic bulk-label route may select an opening unit, create an immutable `unit_label_issuances` claim, render a PDF, then separately acknowledge physical attachment (`acknowledged_at` and `label_printed_at`). A rendered but unacknowledged label can exist. Thus `label_printed_at IS NULL` alone cannot establish unbound identity.

Existing Free Stow and Problem Bin cohort authorities provide fail-closed precedent: whole unit-set fingerprint, exact source and lineage, clean count/physical movement history, no label/reprint/held/quarantine evidence, no individual inventory movement or pick/Problem Bin/Free Stow history, no active stow/Problem Center owner, no reservation/commitment, and ordered row locks with a variant insertion fence. They support a *candidate system-unbound opening cohort* when all current units for one variant/bin are opening-issued, their origin lines and counts match the physical ledger/truth, no `unit_label_issuances` row exists for any member, and every individual/custody/history predicate remains clean. This is narrower than `label_printed_at IS NULL`; it does not assert what an operator did outside LaSyncro.

Proposed owner decision: for a fully proven system-unbound cohort, allow append-only whole-cohort issuance supersession, never choosing `Q−count` unit IDs by order. Preserve all original units and opening lines; record one immutable receipt listing/fingerprinting the entire original cohort; transition every member to a new terminal superseded state with no location under a DB trigger requiring that receipt; write a cohort debit of `−Q`, then issue the corrected `count` from the supplemental line with its positive movement. A counted zero issues none. Transactionally recheck origin, label issuance/acknowledgement, history, truth, custody, reservations, window and exact cohort membership under canonical locks; deterministic operation IDs and replay verification. Any labelled, issued, mixed or uncertain cohort is refused and routed to exact-unit identity capture/investigation. This contract requires explicit owner ratification before implementing negative settlement and DB transitions. It does not create a universal LSU-labelling requirement. Physically labelled units need a separate exhaustive scan of remaining identities against an authoritative frozen set; unusable labels need a bounded investigation that resolves identity without invented scans. The present Problem Center recount escalation does not yet resolve missing LSU custody.

C3/C4 partial implementation and 18/19 regeneration test result remain as recorded above. F6 full sequence and C5 representation proof remain mandatory. No negative settlement, migration for cohort supersession, fixture reset or broad test was run in this audit.

Owner decision request for the proposed cohort contract: https://github.com/MiladArbabi/SynchroFlow/issues/1372#issuecomment-7800431069. The issue has no ratification of this new contract as of this checkpoint.

#### GH-1372 owner-approved cohort contract: targeted RED and safe continuation (2026-12-17)

Owner approval: https://github.com/MiladArbabi/SynchroFlow/issues/1372#issuecomment-7800712949. The whole-cohort supersession and investigation fallback are ratified as written in comment 7800431069. No negative settlement has yet been implemented.

Added the targeted `GH1372-D2-ISSUED` contract: a unit-label issuance claim, even with no attachment acknowledgement, prevents supersession and leaves movement, units and truth unchanged. The existing GH-1372 RED suite now reports 6 failed / 8 passed / 14; the issued-label guard passed while C1 settlement, C5 zero-baseline and other missing authorities remain RED. Disposable migration and RLS checks passed; the per-run DB was dropped with zero orphans.

Implemented the independent C1 zero-delta slice: supplemental settlement takes hierarchy then cutover locks; rechecks the sync marker/execution, physical totals, count-window contest, representation and custody; commits only when every measured total equals current truth, with no movement or LSU transition. Backend TypeScript (`npx tsc --noEmit --incremental false -p apps/backend`) passed. The focused C4 regeneration suite passed 19/19 serially, including C4-03 fresh provider read and N+1 after a zero-delta supplement. Disposable DB cleanup reported zero orphans. This is C4 targeted GREEN, not GH-1372 integrated GREEN.

Reusable terminal commands, expected outputs and failure handling: `docs/evidence/launch-readiness/l2/gh1372-verification-runbook.md`. Still pending: positive C1 settlement; whole-cohort negative receipt, DB transition and movement; labelled-unit identity capture/investigation; C5 durable aggregate proof and merchant entry; full F6 sequence; migration down safety; affected Help; serial integrated GREEN. No commit, push, deployment, Shopify approval, acceptance fixture reset, browser acceptance or certification.

Final zero-delta refinement: the settlement representation check now refuses unverified *positive* aggregate stock; a zero aggregate with no units or labelled footprint remains an unchanged no-op. `count_method` and `scan_count` are read for the canonical representation check. Backend TypeScript passed again. The exact C4 regeneration suite was rerun serially after this refinement: 19/19 GREEN; migration/RLS checks passed and `TEST_DB_CLEANUP_OK=zero_orphans_baseline_preserved`. `git diff --check` passed. This does not change the remaining C1/C5/F6 and migration-down obligations.

#### GH-1372 C1 settlement, C5, F6 and migration rollback (2026-12-17)

Inherited owner approval https://github.com/MiladArbabi/SynchroFlow/issues/1372#issuecomment-7800712949
and checkpoint 7800842078. Worktree `SynchroFlow-launch-readiness`, branch
`feat/launch-readiness-l2`, HEAD `53654fced`, all work uncommitted. No commit,
push, deployment, Shopify approval, acceptance fixture reset, browser acceptance
or certification.

**C1 settlement — complete (positive, zero and negative).** `completeOpeningInventoryBin`
now routes every supplemental task through `settleOpeningSupplement`. A measured
line is a TOTAL: `delta = counted − current truth at the bin`.
- `delta = 0` no inventory leg; the count still supersedes the pending approval.
- `delta > 0` one `+delta` `opening_inventory_reconcile` movement and `delta`
  newly issued opening LSUs, keyed by the supplemental line.
- `delta < 0` the owner-ratified whole-cohort supersession only.
Proof runs before any write: a single unprovable line leaves the whole bin
unchanged and under manual review. Uncounted variants are untouched; original
tasks, lines, movements and LSUs stay immutable; replay is exact.

**Whole-cohort supersession (D2).** New migration
`20261229120000_0273_opening_cohort_supersession.ts`:
`opening_cohort_supersession_receipts` (one receipt per supplemental line,
cardinality = original quantity, downward-only, append-only by grant *and* by
`opening_cohort_receipt_immutable_trg`, RLS + FORCE RLS + tenant policy + the
0266 `privacy_erased_shop_write_fence`), the terminal
`inventory_unit_lifecycle_status` value `opening_superseded`, and
`opening_cohort_supersession_guard_trg` on `inventory_units`. The guard re-proves
every predicate in the database: prior state `stowed` at a location, opening
provenance, identity verified, no label print or reprint, no held/quarantine
custody, no location after the transition, no `unit_label_issuances` row, a
receipt naming the unit, matching origin line, and terminality. No application
path can retire an opening unit by age or table order.
`proveSystemUnboundOpeningCohort` establishes the service-side cohort proof under
ordered `FOR UPDATE` row locks: whole current unit set for the (variant, bin),
size equal to truth, every member opening-issued and clean, no label issuance of
any kind, every origin line a committed opening line of this bin and variant, no
individual `inventory_unit` movement or `pick_scan_unit_lineage` history, and the
bin's physical ledger equal to the cohort. The negative leg is a
`reconciliation_correction` of `−Q` (`opening_inventory_reconcile` is constrained
positive), then re-issuance of the measured total; both stay inside the canonical
physical on-hand class.

**Labelled-unit path.** Any refusal from the cohort proof
(`OPENING_SUPPLEMENT_COHORT_INCOMPLETE | _MIXED | _LABEL_ISSUED | _ORIGIN_UNKNOWN
| _ORIGIN_FOREIGN | _UNIT_HISTORY | _LEDGER_MISMATCH`) fails closed to
`manual_review` with the reason in the operator audit log and
`[OPENING_SUPPLEMENT_EXACT_UNIT_INVESTIGATION_REQUIRED]`. Nothing physical moves.
OUTSTANDING: automatic Problem Center routing and exhaustive scan-identity
capture for a labelled cohort are NOT implemented; the reason is durable but not
merchant-facing.

**C5.** `createRecountTask` accepts `discoveredVariantIds` for `scope=location`:
each becomes one `expected_quantity = 0` line, so the existing commit path proves
the correction instead of inventing a no-PO intake. Refused unless the variant
belongs to the shop, truth at the bin is exactly zero, nothing is reserved or
committed, no labelled unit is recorded there and `custodyBlocker` is clean.
OUTSTANDING: the merchant "Correct opening count" entry point, the HTTP route for
supplements and the affected Help pages.

**Representation fix.** `readLabelledFootprint` / `readRepresentationEvidence`
accept `excludeRecountLineIds`. Without it a measured line counted its own
positive quantity as prior labelled history and refused the settlement it
belonged to (this surfaced as C1-04 `OPENING_SUPPLEMENT_REPRESENTATION_UNCERTAIN`).

**F6 / D5 — CLOSED by runtime evidence.** Previous checkpoints closed F6 on source
inspection, then reopened it. Two probes were added to
`shopify-recount-correction-dispatch-rc04.test.ts`:
- `GH1372-F6-01` a correction committed while the before/after marker is absent,
  against a REAL converged generation, is classified `held_no_baseline` /
  `NO_CONVERGED_CUTOVER`; the marker is then restored exactly as convergence sets
  it, `readCorrectionPublicationBaseline` reports `valid`, and dispatch is still
  `IDLE`: provider never called, `attempt_count` 0, `baseline_generation_id` null,
  every published fact byte-identical, `sf_app` still refused `TRANSITION_INVALID`,
  and no `pending|dispatching|applied|succeeded` row exists.
- `GH1372-F6-02` a post-boundary correction publishes exactly once (`SUCCEEDED`)
  and a second dispatch is `IDLE`.
No double publication across the boundary. D5 needs no product fix.

**Migration rollback — VERIFIED, and a real defect fixed.** New
`tests/integration/inventory/gh1372-opening-supplement.migration.test.ts` runs
`down()` through a genuine PGMIGRATION_USER connection (the runtime role cannot
lift FORCE RLS) inside a transaction it then rolls back. It found that BOTH down
guards were blind: `inventory_recount_tasks` and the receipt table FORCE
row-level security, which binds the owning migration role too, so a guard running
with no `app.current_tenant` saw an empty table and would have dropped supplement
lineage and immutable custody evidence. 0272 now lifts FORCE for its guard and
restores it; 0273 lifts FORCE and disables RLS before its guard, and a refusal
rolls both back untouched. The suite also proves the applied 0272 indexes
(including removal of `inventory_recount_tasks_opening_bin_unique`), the receipt
table's RLS/FORCE/grants/triggers, that a unit cannot reach `opening_superseded`
without a receipt (`OPENING_COHORT_RECEIPT_REQUIRED`, row unchanged), receipt
UPDATE/DELETE refusal by grant and by trigger, and the cardinality and
downward-only shape constraints.

Serial verification (`scripts/ci/local-integration.sh`, this worktree's own
`sf-rc1-c6b17d4f7974-*` containers, `--runInBand`):
- `gh1372-opening-recovery.red.test.ts` 14/14 GREEN (was 6 failed / 8 passed)
- `gh1372-opening-supplement.migration.test.ts` 7/7 GREEN
- `opening-inventory-cutover-regeneration.service.test.ts` 19/19 GREEN
- `shopify-recount-correction-dispatch-rc04.test.ts` 25/25 GREEN (23 + 2 F6)
- `opening-inventory-http-1164`, `opening-count-catalogue-l28`,
  `recount-operation-recovery-rc1330` GREEN
- Eight suites in one serial run: 170 passed / 1 failed / 171.
`npx tsc --noEmit --incremental false -p apps/backend` exit 0. `git diff --check`
passed. `RLS CHECK PASSED` and
`TEST_DB_CLEANUP_OK=zero_orphans_baseline_preserved` on every completed run.

PRE-EXISTING FAILURE, not GH-1372: `opening-recount-bootstrap-progress.test.ts`
"freezes only active countable bins of the one participating warehouse…" fails in
its own fixture with `LOCATION_WAREHOUSE_INVALID` inserting a second warehouse's
bin. That trigger is committed migration 0251 (rooted operational locations); the
test file is committed and unmodified, and nothing in GH-1372 touches
`warehouse_locations`. The suite's other 19 tests pass. GH-1179 made Opening
Inventory single-warehouse, so this cross-warehouse fixture is a test-relevance
question outside the ratified GH-1372 scope.

Runner housekeeping, recorded as a deviation: the first run of this session
failed during migration (the new receipt table initially lacked the 0266 privacy
write fence) and left one orphan database
`synchroflow_test_2ui_8o7i76k71_ef430893c099` inside this worktree's own labelled
disposable `sf-rc1-c6b17d4f7974-pg` tmpfs container, which then failed the next
run's zero-orphan check. It was dropped in that container only; no foreign
container, acceptance database or Shopify fixture was touched.

Remaining GH-1372 obligations: merchant "Correct opening count" entry and the
supplement HTTP route; Problem Center routing and exhaustive scan-identity
capture for a labelled cohort; affected Help; owner browser acceptance.

#### GH-1372 bootstrap-progress fixture, merchant entry, route, investigation and Help (2026-12-17)

Same worktree, branch and HEAD `53654fced`; all work uncommitted. No commit,
push, deployment, Shopify approval, acceptance fixture reset or certification.

**Pre-existing `opening-recount-bootstrap-progress` failure — diagnosed, stale
fixture, no product defect.** Confirmed against the unchanged baseline: both the
test file and migration 0251 are committed and unmodified (`git status` clean for
each). The test landed 2026-12-04 in #1341; migration 0251 (rooted operational
locations) landed three days later, 2026-12-07 in #1346, and was never reconciled
with it. Exact cause: `addOpeningTestWarehouse` created the warehouse with
`active: false` and then inserted its root location, but
`guard_rooted_location_0251` → `resolve_location_parent_0251` resolves the parent
only `WHERE w.active IS TRUE`, so the first location insert raises
`LOCATION_WAREHOUSE_INVALID`.

The two 0251 guards are a coherent, deliberate pair, not a defect:
`resolve_location_parent_0251` refuses a location insert under an inactive
warehouse, and `guard_warehouse_root_0251` refuses deactivating a warehouse that
still owns an active location (`LOCATION_PARENT_IN_USE`), while
`guard_rooted_location_0251` refuses deactivating a parent with active children.
Together they state one invariant: an inactive warehouse may not own active
operational geography. An inactive warehouse with bins therefore has exactly one
supported construction order — create it active, build the hierarchy, then stand
it down bottom-up (bins, root, warehouse).

Fixture updated to that order and nothing else; the end state is identical to what
the fixture always meant. Under Mandatory Test Relevance the behavioural coverage
remains authoritative (GH-1179 single participating warehouse: an inactive
warehouse's bin must not join the frozen cohort), so the test was corrected, not
retired. No production code was changed for it.
`opening-recount-bootstrap-progress.test.ts` 20/20 GREEN.

**Supplement HTTP route.** `POST /api/v1/wms/opening-inventory/supplements`
(`httpCreateOpeningInventorySupplement`), wired with the same ladder as the start
bridge: `authenticateToken`, `requireFt2`, `inventory.core`,
`warehouse.operations`, `wms:recount:create`. Thin by design — the only client
inputs are `location_code` and `assigned_to`; shop and requester identity come
from `req.user`, and the supplemented original, lineage and quantities are never
client input. `OpeningSupplementRefusal` maps to its own status with merchant
copy per code; raw service text never reaches the body.

**Labelled-unit investigation — now routed, not just logged.** A refused downward
settlement opens ONE Problem Center task keyed by the supplemental line
(`source='count'`, `exception_type='opening_cohort_identity'`, quantity = the
unaccounted shortfall, notes naming the bin, the shortfall and the refusal
reason). Keyed lookup first, so a retry reuses it. A shop with no Problem Bin
configured still fails closed: the refusal never depends on the routing
succeeding. `source='count'` with this line's id means the task does not block
this task's own replay but does block competing custody elsewhere, matching the
existing `readCustodyEvidence` contract. New RED-to-GREEN case
`GH1372-D2-INVESTIGATION` proves the single open task, the untouched movements,
units and truth, and that a `manual_review` task is not re-completable so no
second investigation can be opened and nothing settles behind the refusal.

**Merchant "Correct opening count" entry.** `OpeningInventoryCutoverCard` gained
an owner/admin, pre-sync-only entry (withdrawn once `shopify_synced_at` is set or
the cutover is complete/executing) with its own dialog, separate from the sync
consent state. It lists every frozen cohort bin plus any `uncounted_locations`,
labelling the latter "never counted", and warns that an uncounted bin blocks the
sync so its stock is not published as empty (C3). The wire type now carries
`uncounted_locations`. `WmsModuleFT2` passes `onCorrectOpeningInventoryBin`
through; `WmsOperationsPage.handleCorrectOpeningInventoryBin` POSTs the new route
and surfaces the server's own refusal text.
LIMITATION, deliberate: the correction is dispatched to the operator the opening
cohort was already assigned to, read from the progress bins. Choosing a different
operator is not offered; with no assigned operator the card reports that instead
of guessing.

**Help.** `getting-started-with-lasyncro.mdx` gained "Correct an opening count
before you sync": totals not differences, uncounted variants unchanged, explicit
0, originals kept, other bins untouched, the bin showing as not settled, the
post-sync boundary routing to Reconcile Inventory, and a subsection on why a
downward correction can need investigation and what resolves it. Search keywords
and aliases extended for "correct opening count".

Targeted verification (no broad reruns):
- `npx tsc --noEmit --incremental false -p apps/backend` exit 0;
  `npx tsc --noEmit -p modules/wms` exit 0; `apps/frontend` typecheck reports
  only its pre-existing unrelated errors, none in the three files touched here.
- Serial disposable runner, 5 suites: `gh1372-opening-recovery` 15/15,
  `gh1372-opening-supplement.migration` 7/7, `opening-recount-bootstrap-progress`
  20/20, `opening-inventory-cutover-regeneration` 19/19,
  `opening-inventory-http-1164` — 91 passed / 91, `RC1_RESULT exit=0`,
  `RLS CHECK PASSED`, `TEST_DB_CLEANUP_OK=zero_orphans_baseline_preserved`.
- Frontend unit: `OpeningInventoryCutoverCard` (+ new
  `OpeningInventoryCutoverCard.correction-gh1372`) and
  `WmsOperationsPage.openingInventoryCutover` — 66 passed / 66.
- `shopify-recount-correction-dispatch-rc04` 25/25 is INHERITED from the earlier
  checkpoint this session; nothing since touches it, so it was not rerun.
- `git diff --check` passed.

Remaining GH-1372 obligations: choosing a different operator for a correction
count; exhaustive scan-identity capture for a labelled cohort (the investigation
is routed, but resolving identity by scanning remaining units is still manual);
owner browser acceptance.

#### GH-1372 owner decision — correction count assignee (2026-12-17)

Owner decision: the correction count KEEPS the inherited assignee. No operator
picker is added to the "Correct opening count" entry. This closes the limitation
flagged in the previous checkpoint; it is a ratified decision, not an outstanding
gap, and does not need revisiting.

Rationale recorded: the opening cohort is already dispatched to one concrete
operator, so asking again would impose a second choice for no gain. Reassignment
remains the existing recount reassignment path
(`recount_reassign`, RECOUNT-CLAIM-ABANDONED-131), which already carries its own
owner/admin authority and audit.

Refinement applied with the decision: the handler now prefers the CORRECTED BIN's
own `assigned_to`, so the operator who counted a bin recounts it, and falls back
to the cohort's assignee only for a bin that never had a task (an uncounted
location). Previously it took the first non-null assignee in bin order, which was
arbitrary whenever those differed. With no assignee anywhere the card still
reports that instead of guessing. The card itself names only the bin; the
operator is never client-chosen there.

Verification: `npx tsc --noEmit -p modules/wms` exit 0; `apps/frontend` typecheck
reports only its pre-existing unrelated errors, none in the touched files;
`OpeningInventoryCutoverCard` (incl. `.correction-gh1372`) and
`WmsOperationsPage.openingInventoryCutover` 66 passed / 66; `git diff --check`
passed. No backend, migration or integration surface changed, so the inherited
91/91 serial evidence from this session's previous checkpoint stands unaltered
and was not rerun. All work remains uncommitted; no commit, push, deployment,
Shopify approval, acceptance fixture reset or certification.

Remaining GH-1372 obligations: exhaustive scan-identity capture for a labelled
cohort (the Problem Center investigation is routed, but resolving identity by
scanning remaining units is still manual); owner browser acceptance.

#### GH-1372 labelled-cohort scan capture — RED authored, paused on owner instruction (2026-12-17)

Worktree `SynchroFlow-launch-readiness`, branch `feat/launch-readiness-l2`,
HEAD `53654fced`, 96 uncommitted entries, `git diff --check` passed. Stage: RED
complete, IMPLEMENT NOT STARTED. Stopped at a clean boundary on owner
instruction: no migration, service or UI change was begun for this slice, so
nothing is half-written and no partial authority exists.

**Completed in this slice.** Targeted RED only, appended to
`tests/integration/inventory/gh1372-opening-recovery.red.test.ts` (8 new cases,
no existing case touched). It names the two missing authorities:
- `recordOpeningSupplementUnitScan(trx, { shopId, recountLineId, scannedValue, scannedBy })`
  — appends one resolved LSU identity to the line's capture, reusing the
  canonical `resolveBarcode` LSU- path; idempotent per (line, unit).
- `sealOpeningSupplementIdentityCapture(trx, { shopId, recountLineId, declaredBy })`
  — the operator's explicit, attributable declaration that the scan is complete;
  immutable, with no scan permitted after it.
Plus the table `opening_supplement_identity_scans` and the terminal unit state
`opening_scan_retired`, both asserted by the suite and neither yet created.

**RED contracts (what the implementation must satisfy):**
- SCAN-01 scanning every remaining labelled unit, then sealing, settles a
  downward count and retires EXACTLY the unscanned identity: truth and stowed
  fall to the counted total, the scanned units are untouched, and the absent
  unit ends with no location and a non-stowed status.
- SCAN-02 an UNSEALED capture never authorizes settlement — manual review, with
  movements, units and truth unchanged.
- SCAN-03 refusals that never capture anything: a unit not at this bin
  (`OPENING_SCAN_UNIT_NOT_AT_BIN`), an unknown LSU (`OPENING_SCAN_UNRESOLVED`),
  and a product barcode rather than an identity (`OPENING_SCAN_NOT_A_UNIT`).
- SCAN-04 the same unit scanned twice is captured once.
- SCAN-05 after sealing, a further scan is refused
  (`OPENING_SCAN_CAPTURE_SEALED`); re-sealing is idempotent, never a second
  declaration.
- SCAN-06 a declared-present set that contradicts the counted total is refused:
  manual review, nothing written.
- SCAN-07 the DATABASE refuses retiring a unit that was declared present, so no
  application path can retire a scanned unit.
- SCAN-08 another tenant can neither extend nor read the capture.

**Test result (disposable runner, exact suite, serial).**
`scripts/ci/local-integration.sh tests/integration/inventory/gh1372-opening-recovery.red.test.ts`
→ `Tests: 8 failed, 15 passed, 23 total`, `RC1_RESULT exit=1`,
`TEST_DB_CLEANUP_OK=zero_orphans_baseline_preserved`, RLS check passed. This is
the EXPECTED RED, not a regression: the 15 passes are the previously GREEN
GH-1372 contracts, unchanged, and every one of the 8 failures has the same first
causal error, `GH1372_RED: recordOpeningSupplementUnitScan is not implemented`.

**Remaining work for this slice, in order — exact next action first.**
1. Migration `0274_opening_supplement_identity_capture`, modelled on 0273:
   `opening_supplement_identity_captures` (one row per recount line, with
   `sealed_at`, `declared_by` and the frozen-set fingerprint) and append-only
   `opening_supplement_identity_scans` (line, unit, scanned_at, scanned_by);
   enum value `opening_scan_retired`; an immutability trigger on both tables; a
   guard on `inventory_units` admitting that state ONLY for a unit absent from a
   SEALED capture whose line resolves to this unit's (variant, bin), with the
   same clean-custody predicates as 0273; RLS + FORCE RLS + tenant policy +
   the 0266 `privacy_erased_shop_write_fence`; grants SELECT/INSERT to sf_app
   only. The `down()` guard MUST lift FORCE RLS before its check — see the
   0272/0273 defect recorded earlier in this ledger.
2. The two service authorities above in `inventoryRecount.service.ts`, under the
   existing hierarchy and cutover locks, tenant-scoped, with ordered row locks.
3. A settlement branch in `settleOpeningSupplement`: when the cohort proof
   refuses with `OPENING_SUPPLEMENT_COHORT_LABEL_ISSUED` and a SEALED capture
   exists for the line, compute missing = frozen set − scanned set, require
   |scanned| to equal the counted total, re-prove custody and representation
   under locks, write one immutable receipt listing present and absent
   identities, retire only the absent units individually, and write the signed
   correction. Any mismatch keeps the existing Problem Center investigation
   fallback.
4. Rerun the exact suite to GREEN, then `opening-inventory-cutover-regeneration`
   and `gh1372-opening-supplement.migration` (extend the latter for 0274's
   rollback guard). Backend typecheck. Then HTTP route, merchant scan surface
   and Help.

Inherited and unaffected by this slice (not rerun): recovery 15/15 before these
additions, migration 7/7, regeneration 19/19, bootstrap-progress 20/20,
http-1164, correction dispatch 25/25, frontend card and page 66/66.

No commit, push, deployment, Shopify approval, acceptance fixture reset, browser
acceptance or certification. Next action is item 1 above.

#### GH-1372 migration 0274 identity capture — IMPLEMENTED and verified (2026-12-17)

Scope as instructed: the migration ONLY. No service, controller, UI or Help
change was made in this slice. HEAD `53654fced`, branch
`feat/launch-readiness-l2`, 97 uncommitted entries, `git diff --check` passed.

**`20261230120000_0274_opening_supplement_identity_capture.ts`** — the schema
authority for the ratified labelled-cohort path.

`opening_supplement_identity_captures` — one capture per supplemental recount
line (PK `shop_id, recount_line_id`). OPEN while scanning, then SEALED by an
explicit, attributable operator declaration that the scan is exhaustive.
Sealing, and only sealing, freezes the authoritative set at the bin
(`frozen_unit_ids`, `frozen_fingerprint`, `origin_line_ids`) — the declaration
is the evidence that absence means absence rather than an unfinished scan.
CHECK `opening_identity_capture_seal_complete` makes the seal all-or-nothing, so
no capture can be half-sealed.

`opening_supplement_identity_scans` — append-only, PK
`shop_id, recount_line_id, unit_id`, so rescanning the same identity captures it
once by the key rather than by application care. FK to the capture with
ON DELETE RESTRICT.

Guards, all in the database:
- `opening_identity_capture_seal_only_trg` — the capture travels one way only,
  OPEN → SEALED, once. A second declaration, any other column edit and any
  DELETE are refused (`OPENING_SCAN_CAPTURE_SEALED`,
  `OPENING_SCAN_CAPTURE_IMMUTABLE`). It also refuses a frozen set that omits an
  already-scanned identity (`OPENING_SCAN_FROZEN_SET_MISMATCH`), which would
  make the later set difference meaningless.
- `opening_identity_scan_append_only_trg` — INSERT only, only while the capture
  is OPEN (`OPENING_SCAN_CAPTURE_SEALED`), only for a capture that exists
  (`OPENING_SCAN_CAPTURE_REQUIRED`), and only for a unit actually at that
  capture's (variant, bin) (`OPENING_SCAN_UNIT_NOT_AT_BIN`). UPDATE and DELETE
  raise `OPENING_SCAN_IMMUTABLE`.
- `opening_scan_retirement_guard_trg` on `inventory_units` — admits the new
  terminal state `opening_scan_retired` ONLY when a SEALED capture's frozen set
  contains the unit and that capture's scans do NOT. A unit the operator
  declared PRESENT raises `OPENING_SCAN_UNIT_PRESENT`; no capture or an unsealed
  one raises `OPENING_SCAN_CAPTURE_REQUIRED`; the state cannot be left
  (`OPENING_SCAN_RETIREMENT_TERMINAL`); shape and origin are re-proved
  (`OPENING_SCAN_RETIREMENT_SHAPE`, `OPENING_SCAN_ORIGIN_MISMATCH`).

RLS + FORCE RLS + tenant policy on both tables, the 0266
`privacy_erased_shop_write_fence` BEFORE INSERT trigger on both, and
`REVOKE ALL ... FROM PUBLIC, sf_app` followed by SELECT/INSERT to sf_app on
scans and SELECT/INSERT/UPDATE on captures — UPDATE exists for the seal alone,
and the trigger permits no other.

DELIBERATE DIFFERENCE from 0273's guard, stated because it loosens a predicate:
`label_printed_at` and `reprint_count` are NOT required to be clean here. This
path exists precisely because the cohort is labelled, so refusing a labelled
unit would make the path unreachable. The label is what made exhaustive identity
capture necessary; the sealed capture is what replaces the system-unbound proof.
Custody predicates (held, quarantined, unverified identity) stay mandatory — a
unit in someone's custody is not merely unscanned.

`down()` lifts FORCE RLS on both tables before its check, per the 0272/0273
defect recorded earlier in this ledger, then refuses with
`[MIGRATION_0274_DOWN_BLOCKED]` while any capture, scan or scan-retired unit
exists. The `opening_scan_retired` enum label is intentionally retained on
rollback: PostgreSQL cannot drop an enum value, and no row can carry it past the
guard.

**Verification — the migration only, as instructed.** Disposable runner, exact
suite, serial:
`scripts/ci/local-integration.sh tests/integration/inventory/gh1372-opening-supplement.migration.test.ts`
→ `Tests: 19 passed, 19 total`, `RC1_RESULT exit=0`, RLS check passed,
`TEST_DB_CLEANUP_OK=zero_orphans_baseline_preserved`. That is the prior 7 cases
plus 12 new 0274 cases (M0274-01 … M0274-12) covering the applied schema,
isolation and grants; retirement of exactly the unscanned identity; refusal for a
scanned-present unit; refusal with no capture and with an unsealed one; refusal
for a unit outside the frozen set; the terminal state; seal-once; append-only
scans; the frozen-set/scan contradiction; tenant isolation; and rollback refusal
with the evidence still visible to the guard.
`npx tsc --noEmit --incremental false -p apps/backend` exit 0.

**Deviation to report (REPORT-03).** M0274-06 was authored to prove that a HELD
unit cannot be retired. It could not be written that way: setting
`held_placed_at` raises `RECEIVE_HELD_CUSTODY_EVENT_REQUIRED`, and setting the
quarantine columns raises `PROBLEM_BIN_CUSTODY_EVENT_REQUIRED`, unless a real
custody event accompanies them. That is a pre-existing invariant working as
intended — custody state cannot be fabricated — so the case now exercises
`identity_unverified`, the settable predicate of the SAME guard clause, and the
held and quarantined predicates are left to the end-to-end service contracts.
The guard itself still enforces all three; only the test's reach is narrower.

**Not done in this slice, by instruction:** the two service authorities, the
settlement branch, the HTTP route, the merchant scan surface and Help. The 8 RED
cases in `gh1372-opening-recovery.red.test.ts` therefore still fail by design;
that suite was NOT rerun here. Also not covered: a clean-database rollback of
0274 (the per-run database carries this suite's own evidence by the time the
rollback probe runs, as for 0272 and 0273).

Next action when resumed: the two service authorities
(`recordOpeningSupplementUnitScan`, `sealOpeningSupplementIdentityCapture`)
against this schema, then the settlement branch computing
missing = frozen set − scanned set with the Problem Center fallback intact.

No commit, push, deployment, Shopify approval, acceptance fixture reset, browser
acceptance or certification. Stopping for browser acceptance.

#### GH-1372 owner decision — independent concurrent counting DEFERRED until after Shopify App Store launch (2026-12-18)

Owner explicitly ratified deferring independent concurrent counting (the M1
"stock-scope fence" / independent-observation mechanism) until after App Store
launch, and approved archival with selective extraction. Browser acceptance of
the Opening Count correction flow is **mandatory and NOT waived** by this
decision.

**Extracted from the launch worktree (HEAD `347ede235` unchanged; nothing staged
or committed):**
- Migration 0277 (`20261231140000_0277_stock_scope_fence.ts`) and
  `stockScopeFence.service.ts`; the latest migration is again 0276.
- Fence calls in `pickScan`, `stow`, `freeStow` and `rebuildInventoryProjection`
  (each file's whole diff was fence-only and was restored from HEAD) and the four
  fence hunks in `inventoryRecount.service.ts` `commitRecount` (reversed
  selectively; the GH-1372 hunks remain).
- 11 further untracked test files: the five `stock-scope-fence-*` suites and six
  `m1-*` experiment files (13 deferred untracked files in all, with the two above).

**Preserved (migration 0276 and the original Opening Count UX / GH-1372 work
are untouched).**

**Archive:** `~/.lasyncro/m1-archive/` (outside the repository) holds the full
`git diff HEAD` patch, per-file patches, a fence-hunks-only patch, a tar of the
13 deferred files, a tar of the three launch-owned untracked files, the
pre-extraction ledger, and `MANIFEST-files.sha256` / `MANIFEST-archive.sha256`.
The patch was verified to apply to a clean HEAD baseline and reproduce the
pre-extraction tree byte-for-byte; the tar was verified against per-file hashes.

**Verification evidence retained (not re-run):** provenance matrix and closure
suite 7/7; real-service suite 11/11 (ordering 24/24 with 0 deadlocks; redaction);
migration 0277 fresh / DOWN / UP 1/1; rebuild overhead (batch 50: off ~120 ms,
detect ~385, enforce ~360); existing suites in detect mode identical to off.

**Open obligations for the post-launch work:**
1. The fence bumps on every movement type, including `reservation_hold`;
   its classification must be aligned with `wherePhysicalMovement`
   (`recountCorrectionEligibility.service.ts`) before the observation contract
   can rely on it.
2. Recount settlement must consume a captured fence version (version at
   observation vs. at settlement); no observation persistence exists.
3. Remaining writers are uncovered: receive/receiveHeld*, shopifyRecountCorrectionSync,
   shopifyRecoveryInventorySync, openingInventoryCutover*, problemBin*,
   cancellationUnwind, batch/pack settlement, returns, Shopify inventory-level
   handlers, packReplacement, scanIdentification, seed/backfill scripts.
4. Enforce mode must not become the default until every writer is covered.
5. The held-scope GUC is forgeable by the runtime role (it weakens only the
   buggy-writer assertion, not classification).
6. Ratified contract items CC-01–CC-15: the text is not in this repository;
   the owner-supplied source must be added to this ledger.

**RC04-I1 bounded recount regression hygiene (2026-12-18):** Retired the
obsolete `recount-integrity-rc04.test.ts` RC04-I1 fixture: the reservation,
offsetting physical-movement and old-window C4 tests were removed together with
their `movement`, `countingTask`, `count`, `close` and `reviewLines` helpers.
Replacement coverage is now in `recount-operation-recovery-rc1330.test.ts` and
uses the suite's authoritative `task`/`envelope`/`submit` operation identity
and claim-generation helpers:
- reservation activity does not contest a physical count;
- offsetting physical movements net to zero yet contest the count.

Executed only the two affected integration suites through
`scripts/ci/local-integration.sh`: 2 suites passed, 66 tests passed, 0 failed.
The runner dropped disposable database
`synchroflow_test_102k_se42hux71_6b186e4bd364`; cleanup returned
`TEST_DB_CLEANUP_OK=zero_orphans_baseline_preserved`.

**Launch baseline after extraction:** backend `tsc` 0 errors; absence of the
fence identifiers verified by specific names (0 hits); affected integration
suites 66 pass / 0 fail; affected UI suites 56 pass / 1 fail (CC-06, authored
RED and not yet implemented).

### Deferred concurrency — GitHub tracking (2026-12-18)

- GH-1375: Independent concurrent inventory counting and
  discrepancy reconciliation — deferred until after launch.
- https://github.com/MiladArbabi/SynchroFlow/issues/1375
- Reconstructed CC-01–CC-15 contract, ratified refinements,
  preserved evidence and continuation obligations recorded
  in GH-1375.
- GH-1372 remains an active launch blocker and cross-references
  GH-1375.
- CC-06 and existing inventory integrity requirements remain
  launch-required.
- M1 bounded integration passed; full M1 certification remains
  outstanding.
- Durable private archive backup remains required before
  final housekeeping.


### SF-DEV-ENV-STABILITY-001 — local runtime acceptance (2026-12-18)

Owner accepted DEV-01, DEV-02, DEV-04, DEV-05 and DEV-07–DEV-10 using prior evidence. DEV-03 passed the final launchd-backed stop, no-respawn observation and readiness restart; DEV-06 passed a new browser-mediated online launch and session handoff for shop 2, user 3, with installation, encrypted credentials and founder record preserved. Detailed evidence, commands and limitations are in `local-development-runtime.md`. Warm-infrastructure startup measured eight seconds; no cold Docker Desktop boot was measured. The historical fresh-install authentication failure remains an outstanding L2 acceptance obligation. Deferred concurrency and its archive obligation remain unchanged.

### GH-1372 — UX-11 initial count browser observation (2026-12-18)

Owner observed a repeated Brief and Claim & Start Count at each subsequent bin during the initial four-bin Opening Count, despite UX11-05 requiring continuous-entry automatic claim. Automatic progression, progress tracking, empty-bin confirmation and return to Operations were observed. This is an outstanding launch obligation. The possible loss of `autoClaim` during URL/task resolution is a source-backed hypothesis, not a proven runtime cause. No correction has been implemented. Independent concurrent counting remains deferred to GH-1375.

### GH-1372 — correction quantity UX refinement (2026-12-18)

Owner approved a proposed correction-count UX refinement: pre-fill quantity inputs from the latest settled quantities and remove the redundant “Keep N” action. Prefilled values remain unverified references until explicit physical confirmation; preserve explicit zero observations, interrupted draft recovery, and exact LSU identity and custody protections. Group implementation with the outstanding UX-11 continuous-claim regression after functional acceptance. This records the decision, not an implementation or certification. CNT-2-0005 backend settlement is owner-accepted; supplied screenshots establish single-bin scope, product population, unverified references, inline editing and completion review. Direct entry, location confirmation and final navigation still require owner confirmation.

### GH-1372 — multi-bin correction acceptance checkpoint (2026-12-18)

Owner accepted the actual selected scope PICK-01, PICK-03 and PICK-04. Read-only shop 2 verification: CNT-2-0006, -0007 and -0008 are committed once, one task per selected location; no uncommitted supplemental task remains. Explicit observations are PICK-01 Hydrogen 0 and Liquid 4, PICK-03 Oxygen 1, and PICK-04 Hydrogen 1. Original CNT-2-0001 through -0004 observations and prior CNT-2-0005 observations remain. Final truth: PICK-01 Liquid 4 and Hydrogen 0; PICK-02 Hydrogen 2; PICK-03 Oxygen 1; PICK-04 Hydrogen 1. Eight stowed LSUs have matching variant/line lineage. The only new movements are PICK-01 Hydrogen -1 and PICK-04 Hydrogen +1. A supersession receipt identifies the one-unit PICK-01 original cohort. Unchanged Liquid and Oxygen retain their prior originating LSUs; PICK-02 retains its original two LSUs and has no new task or movement. There are no cutovers, cutover executions or correction-sync intents, and the Shopify-synced marker is null.

Owner-supplied browser evidence establishes selected-scope progression from PICK-01 to PICK-03, final PICK-04 completion, return to Operations and zero open tasks. Interruption and recovery remain unconfirmed until the owner explicitly confirms a successful refresh/resume. The observed generic “We couldn't load current Shopify quantities” warning remains an unresolved comparison blocker: the UI uses this wording for an absent or unrecognized comparison reason; inspected backend logs did not identify a causal comparison failure. The stored credential is ACTIVE with access and refresh expiries in the future, which does not establish a successful live provider read. The initial 26-line Shopify snapshot completed before the counts; no fresh comparison success was established. Do not execute Shopify synchronization. UX-11 and the approved prefilled-reference refinement remain outstanding; GH-1375 independent concurrency remains deferred.

### GH-1372 — Shopify comparison audit checkpoint (2026-12-18)

Owner reports the unavailable-comparison warning, disabled approval and disabled sync action, with Refresh Comparison available. Source trace: authenticated WMS GET `/opening-inventory/progress` invokes `getOpeningInventoryPublicationPreview`, which reserves a preview and calls the existing location evidence collector and `createOpeningInventoryLocationPageReader`; the reader invokes `resolveShopifyAdminCredentialForConsumer` then Shopify GraphQL `Location.inventoryLevels` and `on_hand`. The progress controller catches comparison errors and returns an unavailable comparison with a classified reason; the displayed generic warning also covers missing or unrecognized reasons. The actual HTTP response/classified reason and sanitized provider error were not captured; the root cause of the earlier warning is unproven.

At 2026-12-18 16:12 UTC the isolated shop 2 credential was ACTIVE but its access expiry was 16:07:54 UTC; the refresh credential had a future expiry. The consumer calls lifecycle resolution, which may claim a rotation lease and refresh when the access token has less than five minutes remaining. Accordingly no reproduction request was made: a comparison could mutate credentials, expressly prohibited for this audit. The expired token is a current diagnostic prerequisite, not proof it caused the earlier warning while the token was still valid. No provider operation, credential refresh or synchronization was executed by this audit.

Backend source requires authenticated capability/action checks, explicit physical-truth approval, and a fresh comparison token before a new cutover generation/execution. Existing comparison route and generation integration tests cover unavailable/stale comparison scenarios in source; no tests were rerun and this audit does not claim a new backend execution proof. Smallest next diagnostic: owner decision on allowing the normal credential lifecycle refresh, then capture the authenticated progress endpoint's HTTP status and classified comparison reason without executing sync; investigate its cause based on that result. No product regression or environment/transient classification is established. Interruption/recovery remains pending because owner did not refresh during PICK-03; verify after consolidated UX work. UX-11 auto-claim root cause remains a hypothesis; correction prefill/removal of Keep N is approved but unimplemented; historical fresh-install authentication remains outstanding; independent concurrent counting remains deferred to GH-1375.

### GH-1372 / L2 — authorized credential refresh and comparison attempt (2026-12-18)

Before the attempt, shop 2 credential generation was 0, state ACTIVE, access expired at 16:07:54 UTC, refresh expiry was in the future, and no rotation lease was present. Using the authenticated merchant UI, Operations loaded and Refresh Comparison was clicked; browser request diagnostics recorded authenticated GET requests to `/api/v1/wms/opening-inventory/progress`. The UI continued to show the generic unavailable-comparison warning, with approval and synchronization disabled. Afterward the credential was still generation 0 and ACTIVE, with the same expired access and no lease. Thus refresh/generation advancement was not observed, and live Shopify inventory-read success and a fresh comparison token are not established. The exact HTTP response status and classified comparison reason were not captured; generic UI copy alone cannot distinguish causes. Source shows readiness, approver, location, installation and identity preflight can fail before the credential consumer; no specific preceding failure is proven. Earlier warning remains unexplained.

Read-only before/after aggregates matched: 29 truth rows with 8 on hand, 25 movements, 12 LSU records including 8 stowed, 10 count lines, zero cutover executions and zero correction-sync intents. These aggregates do not prove every row byte unchanged. No sync was executed. Next diagnostic requires capturing the authenticated progress response's status and classified reason through the existing browser/network diagnostics without revealing session or comparison tokens, then resolving the actual preflight failure before retrying lifecycle refresh. No production changes, inventory writes or manual credential edits were made.

### GH-1372 — reproduced internal comparison failure (2026-12-18)

Owner supplied HTTP 200 progress response with comparison `OPENING_CUTOVER_INTERNAL`. Scoped temporary shop-2 diagnostics in the isolated compiled backend reproduced the authenticated Refresh Comparison path. The preview reached `createOpeningInventoryLocationPageReader` and `resolveShopifyAdminCredentialForConsumer`; the canonical refresh provider attempted the Shopify OAuth access-token refresh and returned `PROVIDER_REJECTED`, HTTP 401, `ERR_BAD_REQUEST`. The reader threw `[OPENING_START_SHOPIFY_FAILED] SHOPIFY_CREDENTIAL_PROVIDER_REJECTED: Shopify Admin credential is not ready`. The progress controller catches this exception; `classifyOpeningInventoryCutoverError` recognizes only its own cutover prefixes and translates the unmatched `OPENING_START_SHOPIFY_FAILED` prefix into `OPENING_CUTOVER_INTERNAL`. No Shopify inventory GraphQL read was reached. The specific reason Shopify rejected refresh was not captured; HTTP 401 alone cannot establish whether the refresh token, client identity, app configuration, or another provider condition caused it. Nor does this prove the historical warning had the same cause.

This establishes a genuine error-classification/merchant-guidance gap in addition to the current provider refresh rejection; propose narrowly mapping the existing sanitized credential failure to an actionable comparison/connection classification, preserving fail-closed behavior, after owner approval. Do not silently change credential lifecycle or reconnect. The minimum next diagnostic for the 401 is approved inspection of sanitized provider error classification and app/credential configuration, or owner-directed recovery via the existing sanctioned path; no manual credential edits. Temporary instrumentation was removed and both compiled files compared identical to their originals; the local backend was restarted and ready. Credential generation remains 0, state ACTIVE, no rotation lease; access remains expired. Read-only aggregate checks remained 29 truth rows/8 on hand, 25 movements, 12 LSU records/8 stowed, 10 observations, zero cutover executions and zero correction-sync intents. UX-11, prefill refinement, interruption recovery and historical fresh-install authentication remain open; GH-1375 concurrency remains deferred.

### L2 — Shopify refresh rejection diagnosis (2026-12-18)

Reused the captured 401 without another provider attempt. The canonical issuance code requests an expiring offline grant at the shop OAuth access-token endpoint, validates the access/refresh pair and expiries, and persists both encrypted with the shop's installation. The refresh provider uses the same shop endpoint and runtime client ID/secret with form-encoded `grant_type=refresh_token`; successful rotations replace the pair under the installation/generation/lease fence and increment generation. This shape matches Shopify's documented refresh flow. Development runtime client ID matches the development TOML, and both runtime client ID and secret match the pre-local configuration; this does not verify Shopify's currently accepted secret. Shop 2 credential remains bound to active installation 2 and shop 2, generation 0, with both encrypted fields present and no lease. Source reads the stored refresh token through the canonical decrypt path and reached the provider in the prior reproduction.

The 401 was classified PROVIDER_REJECTED rather than REAUTH_REQUIRED; the classifier returns REAUTH_REQUIRED for status 401 only when the parsed provider error equals `invalid_request`. Therefore that exact recognized condition was not observed by the classifier in the captured attempt, but the provider response body/error code was not retained: malformed/non-JSON/other provider responses cannot be distinguished. Local `refresh_expires_at` in the future does not prove Shopify still accepts that token. Exact cause and environment-versus-lifecycle classification remain unresolved. Do not repeat refresh without new evidence. Next inspect the app's current client-secret rotation/status and provider-side error evidence without revealing secrets; if unavailable, request owner approval for one narrowly instrumented canonical refresh that logs only an allowlisted error category and content-type/status, not provider text or credentials. Reauthorization/reconnect is not yet justified, and requires separate owner approval. Its fenced implementation targets the existing shop/installation and credential authority, but actual preservation and downstream sync side effects must be checked before execution; do not claim a recovery has been performed.

The confirmed comparison error-classification defect (the credential rejection masked as OPENING_CUTOVER_INTERNAL) remains a pending consolidated correction: preserve actionable credential guidance and fail-closed synchronization. The approved UX-11 and correction-quantity refinements also remain pending; independent concurrent counting is deferred to GH-1375.

### L2 — controlled refresh rejection reproduction (2026-12-18)

Existing local evidence did not include provider error details or authoritative app-secret rotation metadata. Owner authorized one canonical attempt. Temporary shop-2-scoped diagnostics recorded one refresh failure when the existing authenticated comparison resumed after backend startup: HTTP 401; no recognized allowlisted OAuth error category or description; response was not a parsed JSON object; Shopify request identifier `63f17010-ca1c-4c44-b504-543916f951d2-1797611681`. No raw response, credentials or provider description was logged. This is insufficient provider evidence to distinguish invalid client authentication from invalid/revoked refresh credential or another provider condition. Generation remains 0, credential state ACTIVE, access expired and no lease or rotation in progress. No successful live comparison or inventory read was established. Temporary instrumentation was removed and the compiled file verified byte-identical to its prior contents; backend restored and ready. One diagnostic attempt was recorded; no deliberate second attempt was initiated. The start controller initially reported a startup failure even though the backend later came online and handled the request; this runtime observation is not a new certification or root-cause determination.

Stop without another refresh attempt. Minimum owner decision: review the provider request identifier with Shopify/app administration and, if provider evidence remains insufficient, approve a scoped sanctioned reconnection/reauthorization assessment and execution plan before any action. Preserve shop 2, its merchant identity, inventory and count history; evaluate existing reconnect side effects and prove post-state rather than assuming them. Comparison-error classification, UX-11 and prefill refinement remain pending; no inventory sync was executed by this diagnostic.

### L2 — sanctioned Shopify reauthorization assessment (2026-12-18)

NO-GO pending a concrete safe recovery decision. The existing merchant-facing path is Settings → Connections → Reconnect Shopify, when offered; it calls authenticated `/api/v1/integrations/oauth/initiate` for the existing shop, then Shopify authorization and the localhost callback. The initiation guard requires membership in the existing shop/domain, and the reconnect finalizer fences shop 2, installation 2, domain, generation and lease. Its direct writes replace credential authority, update the existing installation and shop currency/timezone, reset integration sync status and insert a durable `integration/sync_dispatch_requested` event; it does not directly delete the shop, founder identity, memberships, warehouse, count observations, movements or LSUs. These source-level facts are not a post-recovery preservation proof.

The current state is ACTIVE with expired access but a locally unexpired refresh credential; `classifyShopifyConnection` treats this metadata as CONNECTED absent other blockers, while Settings only offers Reconnect for REAUTH_REQUIRED or unresolved uninstall verification. Thus the intended button may not be available despite provider rejection; no safe executable reconnect command has been demonstrated. Do not force state or use install as a workaround. A successful reconnect automatically queues sync: dispatcher/worker can import Shopify products and orders, collect inventory and rebuild local inventory projections. The local shop uses `reconcile_opening_expectation_v2`; its existing expectation rows cause the v2 seeder to return without reseeding, but the normal sync still rebuilds inventory_truth from movements and may update other local state. The OAuth callback also reconciles Shopify billing/entitlements and attempts Shopify webhook registration. The separately configured recovery inventory sync worker was previously observed disabled; other background workers remain active. Source inspected does not establish an unconditional guarantee that no provider inventory writeback or other downstream effect can occur across all queued/background paths. No Shopify sync, reauthorization, credential mutation or process change was executed in this assessment.

Before approval, resolve merchant-facing reconnect availability and establish the exact scope/guarding of all automatic jobs, billing and webhook effects for this isolated environment without weakening production safeguards. Then capture read-only shop/installation and founder/membership identities, warehouse and cutover state, exact count/LSU/movement/truth fingerprints and sync/outbox status; after any approved browser reconnect, compare the same records, credential generation/lease, and inspect downstream jobs and review state before any writeback. Do not publish inventory. Fresh-install authentication, UX-11, prefilled-reference refinement and interruption recovery remain outstanding; GH-1375 independent concurrency remains deferred.

### SF-L2-SHOPIFY-CREDENTIAL-401 — production interference established (2026-12-18)

Read-only investigation; no refresh, authorization, restart, source change or Shopify write. Production was read as `sf_app` in `READ ONLY` transactions. All times UTC.

- Production and acceptance use the same Shopify client ID (`[redacted client ID]`), read from both runtimes.
- Local shop 2 received its offline grant at 15:07:54. Production tenant 63 (installation 83, same store) then completed an offline reconnect: credential expiry 16:10:20.536 places issuance at about 15:10:20, generation 0 -> 1, installation and credential updated 15:10:21.675, uninstall verification closed as `LATER_RECONNECT_VERIFIED`.
- Shopify documents that a new offline acquisition through the authorization code grant immediately retires all other refresh tokens for that app and store, while retired access tokens last until expiry. This accounts for the successful 15:41 snapshot and the later refresh 401.
- Root cause of the shop 2 401: established to high confidence as retirement by the production grant. Shopify did not state the reason for the rejection, so this rests on timing plus documented behavior. Which browser action started the production grant is not established. Retained production logs began at 16:41:16 and do not cover it.
- The original comparison warning is probably the same failure: refresh starts five minutes before expiry (16:02:54) and the last correction committed at 16:03:56. The observation time was not recorded.
- Online founder authorization retiring offline refresh tokens: no longer needed to explain shop 2, and documented retirement is scoped to offline acquisition. One general Shopify sentence omits that scope, so it remains uncertified, not disproven.

Correction obligations (none implemented):

| ID | Item | Status |
|---|---|---|
| CR-1 | Comparison classifier returns `OPENING_CUTOVER_INTERNAL` for `OPENING_START_SHOPIFY_FAILED` credential failures | Confirmed defect |
| CR-2 | A 401 without parsed `invalid_request` leaves the credential ACTIVE; Settings offers no Reconnect and each consumer call retries refresh | Behavior confirmed in source and runtime; correct terminal handling needs the real response body |
| CR-3 | Refresh rejection inside the five-minute window returns PROVIDER_REJECTED although the access token is still valid | Confirmed in source |
| CR-4 | Partner billing settings absent from the acceptance runtime; offline callbacks fail after credentials commit, before webhook registration and founder authentication | Settings absence confirmed; causal link probable (exception masked) |
| CR-5 | Refresh request sends no explicit `Accept: application/json`, unlike Shopify's example | Omission confirmed; effect on the non-JSON response unproven |
| CR-6 | Acceptance and production share one Shopify app identity, so each can retire the other's credentials | Confirmed environment defect; caused this incident to high confidence |

Shop 2 reauthorization remains NO-GO pending the shop 1 online-launch test and owner approval. Until then, do not open LaSyncro for the v03 store from Shopify admin: it routes to production.

### SF-L2-SHOPIFY-CREDENTIAL-401 — shop 1 lifecycle certification, in progress (2026-12-18)

- **Stage 1 control PASS.** One canonical refresh at 16:53:39 UTC: one provider call, HTTP 200, `application/json; charset=utf-8`, request ID `656271aa-9f22-40e0-ac8c-3a515926d539-1797612820`. Generation 5 -> 6, ACTIVE, lease cleared, access expiry 17:53:38.757 UTC. Across 354 per-shop table fingerprints, only shop 1's credential row changed.
- **Stage 2 BLOCKED before any grant.** The local launch started at 16:53:52 UTC as an online launch; the owner reports Shopify rejected it with `invalid_request: The redirect_uri is not whitelisted`. No callback reached the backend. Afterwards every shop 1 and shop 2 fingerprint matched the post-control snapshot.
- Probable cause: the earlier `shopify app dev` preview still overrides this store's redirect URLs with the tunnel address. It ran with automatic URL updates, its process is gone, and the same localhost redirect worked on v03, which never had the preview. Not confirmed with Shopify.
- The documented rollback, `shopify app dev clean` for this store, changes Shopify-side state and needs owner approval. It has not been run. Online-launch behavior and Stage 3 remain uncertified.

### SF-L2-SHOPIFY-CREDENTIAL-401 — Stage 2 PASS, Stage 3 pending (2026-12-18)

- **Preview cleanup (owner-authorized).** `shopify app dev clean` at 16:59 UTC for `ACCEPTANCE_STORE_1.myshopify.com` only. The CLI reported the preview stopped and the app's active version restored. The release list was identical before and after (active: `smb-a74b4d04-orders-updated`); no deploy. The localhost redirect then worked, which supports the preview override as the cause of the earlier rejection.
- **Stage 2 PASS.** One retried online launch: `shopify_founder_authenticated` for shop 1, user 1 (`online_launch`) at 16:59:35 UTC and session handoff at 16:59:37 UTC on the local runtime. Shop 1's credential row fingerprint was unchanged: generation 6, ACTIVE, expiry 17:53:38.757 UTC, no lease. Across 354 per-shop table fingerprints, only shop 1's `refresh_tokens` (application session) and `shopify_session_handoffs` changed. No domain event or sync was dispatched; all shop 2 fingerprints matched.
- An unchanged local row does not show that Shopify still accepts the refresh token. Only Stage 3 tests that.
- **Stage 3 pending.** One canonical refresh, eligible from 17:48:39 UTC, expected generation 6 -> 7. Rotation after online authorization remains uncertified until it passes.

### L2 — consolidated credential correction contract refinement (2026-12-18)

**Status: HIGH-risk contract, owner decisions incorporated; implementation and configuration execution await owner approval.** Stage 3 remains pending. Stage 2's unchanged offline credential fingerprint is not provider acceptance. No provider, runtime, credential, synchronization or merchant-state action is authorized by this entry.

- **CR-1 (confirmed defect):** Map the sanitized `OPENING_START_SHOPIFY_FAILED` credential failure to an actionable comparison/connection reason, with approval and synchronization still fail-closed and existing authority unchanged. Reuse cutover controller and unavailable/stale-comparison coverage; add the actual wrapped credential failure case and confirm the unavailable response.
- **CR-2 (confirmed behavior; terminal meaning unresolved):** Classify terminal failure only on sufficient provider evidence, never HTTP 401 alone. A proven terminal credential failure must surface reauthorization and offer the existing authorized, tenant-bound reconnect to an eligible merchant. An ambiguous persistent rejection must not be presented as healthy connectivity or as proof of revocation: show that Shopify connection cannot currently be confirmed, that affected operations are unavailable, and provide a clear sanctioned recovery route appropriate to the existing authorization and lifecycle guards. Do not silently force REAUTH_REQUIRED, assert reinstall is needed, or invent a new credential authority. Define persistence/detection and the exact recovery entry/guard with the owner before implementation; transient errors remain distinguishable and safely retryable. Recovery itself has normal downstream sync, billing and webhook effects and is not authorized for shop 2. Reuse provider, credential resolution and connection-state tests; add only evidence-supported terminal versus ambiguous cases and a behavioral assertion from persistent rejection to truthful guidance and authorized recovery availability, including authorization and fencing.
- **CR-3 (confirmed current behavior):** No functional change for launch: proactive refresh rejection remains fail-closed even while local access expiry is in the future. No access-token fallback absent concrete evidence of need and safety and a separately approved policy. Existing lifecycle coverage remains authoritative; no new test is required solely for unchanged behavior.
- **CR-4 (missing acceptance configuration confirmed; observed exception masked):** For App Store install and reconnect, after OAuth acquisition, credential/integration persistence and the durable sync-dispatch intent commit, the callback writes the separate sync-requested observability event, then executes commercial reconciliation in a separate tenant transaction. `applyShopifyBillingState` calls `fetchShopifyBillingState`, which requires `SHOPIFY_PARTNER_ORG_ID`, `SHOPIFY_PARTNER_API_ACCESS_TOKEN` and `SHOPIFY_APP_GID` before its Partner API request. Missing values throw `SHOPIFY_PARTNER_CONFIG_MISSING`; the billing transaction rolls back its provider transition and the outer catch masks the exception as failed finalization. Webhook registration and, for App Store install, the redirect to online founder authentication occur later and are not reached on this path. The already committed credential and durable dispatch intent are not rolled back; dispatch may proceed despite callback failure. This is the exact source failure boundary conditional on execution reaching reconciliation with missing settings, not proof the masked historical exception was that error. Correct acceptance configuration under separate owner authorization if confirmed; propose source changes only on evidence of an actual lifecycle defect. Reuse billing reconciliation and install-retry integration suites; add a missing-config callback boundary test only if existing assertions do not cover the demonstrated failure and committed post-state.
- **CR-5 (confirmed omission):** Add `Accept: application/json` to refresh and bound structured error parsing to safe recognized fields; malformed, non-JSON and unknown responses stay conservative, and secrets/raw provider text must not cross logs or responses. Reuse refresh-provider request, error classification and secret-boundary tests; add header and relevant malformed/unknown response cases. JSON negotiation does not prove the reason for the past 401.
- **CR-6 (confirmed environment defect):** Permanently separate acceptance and production Shopify app identities. Before any provider changes, owner selects or creates a distinct acceptance app and its owner-controlled lifecycle, records acceptance app identity and matching Partner organization/app GID and billing access, scopes, webhook endpoints, app URL and exact callback/redirect allowlist; production identity and settings remain production-owned. Prepare acceptance-only secrets and runtime configuration through approved secret handling, validate identity/config alignment without revealing secrets, then plan an explicitly authorized cutover. Existing acceptance credentials belong to the old app and cannot be assumed usable with the new identity: preserve tenant, shop/domain, founder/memberships, installation and warehouse/inventory history; assess the existing install/reconnect path, app-specific installation and billing/webhook implications and sync side effects before choosing migration or reauthorization. Capture exact pre/post identity, inventory/count/LSU/movement/truth fingerprints and sync/outbox status; separately authorize any provider action and recovery. No provider setup, credential replacement or recovery is authorized now.

**Reconnect sync-dispatch:** Preserve existing durable intent and worker behavior. Existing `gh1068-t3b-durable-sync-dispatch` integration coverage exercises committed intent, rollback, replay, current-intent and tenant fencing, and temporary credential unavailability. Reuse relevant cases when a changed boundary requires them; do not add a dispatch modification absent a demonstrated integrity defect. Shop 2 recovery remains separately gated and needs an approved side-effect and post-state plan.

**Order and remaining decisions:** (1) Preserve pending Stage 3; prepare CR-6 plan and establish CR-4 conditional source boundary without provider action. (2) With owner approval, implement CR-1 and CR-5 together and run their targeted existing coverage plus the necessary new cases. (3) Owner/lead resolves evidence threshold, persistence/detection and exact guarded merchant recovery path for CR-2; implement and verify the resulting narrowly bounded behavior, retaining CR-3 fail-closed. (4) Owner separately approves acceptance identity configuration/cutover and any tenant recovery; use appropriate targeted regression, risk-based review and HIGH-risk certification before release. CR-4 source changes require evidence of a defect, not merely absent configuration. No new tests were run for this contract.

### SF-L2-SHOPIFY-CREDENTIAL-401 — Stage 3 PASS (owner-provided evidence, 2026-12-18)

One canonical refresh after online founder authorization returned HTTP 200, JSON, request ID `1319d24f-90a7-440b-be27-1e30de9c4481-1797617354`; one provider call, result READY. Shop 1 credential advanced generation 6 → 7, remained ACTIVE, lease cleared; access expiry changed from 2026-12-18 17:53:38.757 UTC to 19:09:12.936 UTC. Protected data unchanged before and after. The tested online-founder/offline-rotation compatibility obligation is closed for this observed sequence; no broader claim is made. Experiment not repeated.

### SF-L2-SHOPIFY-CREDENTIAL-401 — bounded implementation and CR-2 blocker (2026-12-18)

Owner ratified the refined contract and authorized implementation. CR-1 maps the recognized wrapped credential failures to existing `OPENING_CUTOVER_SHOPIFY` guidance; comparison remains unavailable without a token and no generation is invoked. CR-5 sends `Accept: application/json` and reads only the allowlisted `invalid_request` category from a JSON object or a JSON string bounded to 4096 characters; unknown, malformed or oversized responses remain nonterminal, and provider text is not returned. Existing 401-plus-invalid_request semantics are retained; no new terminal interpretation is claimed. CR-3 remains unchanged.

Targeted RED: the new wrapped-classification, Accept-header and JSON-string tests failed against the pre-correction behavior. A sandboxed full controller run could not bind its local test server (EPERM); the authorized escalated local test run succeeded. Final targeted verification: `npx --no-install jest --selectProjects backend-legacy --runInBand --runTestsByPath tests/unit/services/shopify/shopifyAdminCredentialRefreshProvider.red3b.test.ts tests/unit/backend/wms/openingInventoryCutover.controller.test.ts` — 2 suites, 89 tests passed. `npx --no-install tsc --noEmit -p apps/backend/tsconfig.json --incremental false` passed. No provider, database or production operations were executed. Existing unrelated dirty work was preserved.

CR-2 is **BLOCKED, not implemented**: rotation settlement releases the lease without recording PROVIDER_REJECTED; the pure connection classifier derives CONNECTED from local credential metadata, and the worker exits on credential rejection before an authenticated sync cycle can record a status error. Other operation-specific failures do not reliably cover this path or identify the current installation/generation. Therefore there is no general durable, generation-fenced rejection fact available to produce persistent truthful connection guidance. Existing reconnect preparation supports ACTIVE credentials with its current fencing, but Settings does not offer that path in the current state; merely showing a button would not solve truthful persistent status. A solution needs an owner decision authorizing a bounded durable rejection signal with installation/generation binding, stale clearing and guarded recovery, or a materially different approved recovery/read-model mechanism. No arbitrary retry threshold, forced credential state, new authority, reconnect dispatch change or shop 2 recovery was introduced. HIGH-risk review readiness is partial only; CR-2 and its necessary behavioral verification remain open. No release certification or deployment.

### SF-L2-SHOPIFY-CREDENTIAL-401 — CR-2 WIP stopped at protected migration boundary (2026-12-18)

Owner authorized generation-fenced rejection persistence. WIP adds nullable `rejected_generation` to credential metadata, records `PROVIDER_REJECTED` through the existing owned-lease settlement, keeps it separate from `REAUTH_REQUIRED`, exposes `CONNECTION_UNCONFIRMED` and the existing permission-gated reconnect, and attempts to clear evidence on material replacement. A generation carry was added to the existing reconnect fence for no-issuance recovery. These changes are **incomplete and not certified**: the trigger, stale/concurrent behavior, replacement/erasure, actual authorization, synchronization and tenant boundaries have not passed disposable-DB verification. Preserve CR-1/CR-5 accepted 89/89 and backend typecheck evidence.

Settings behavioral RED: both new unconfirmed-state tests failed before implementation. GREEN: `npx --no-install jest --selectProjects frontend --runInBand --runTestsByPath tests/unit/ui/settings/ShopifyConnectionsSettings.test.tsx` passed 29/29. Backend `npx --no-install tsc --noEmit -p apps/backend/tsconfig.json --incremental false` passed after CR-2 WIP. No provider or acceptance database action was performed.

The repository-sanctioned `scripts/ci/local-integration.sh tests/integration/shopify/gh1101-connection-state.test.ts` created its disposable test DB and passed RLS scanning, but migration failed before any test with `RECONNECT_SECURITY_BOUNDARY_CHANGED` for 0277: `migrateAfterCorrection` snapshots protected reconnect catalog metadata and rejects any changes, including credential columns. This is a material security-authority conflict; the guard was not altered or bypassed. The runner also reported `CLEANUP_ERROR=DISPOSABLE_TEST_CLEANUP_FAILED` and did not report cleanup proof. A read-only Docker inventory confirmed the disposable database `synchroflow_test_10he_wjys2iv7e_4593c3e5dcc3` remains in the owned `sf-rc1-c6b17d4f7974-pg` test container. It was not manually dropped because the harness cleanup validation failed; owner/lead must determine and approve a safe harness recovery path. No inference about acceptance or production databases follows.

STOP: owner/lead review is required for a narrowly authorized change to the protected migration authority (including exact migration identity, catalog delta, postconditions, privacy-erasure, rollback and concurrency proof) or another contract-compliant persistence design, and for disposable cleanup recovery. Review the WIP before resuming; it is not ready for independent HIGH-risk review, release certification or deployment. Required real-Postgres RED/GREEN and recovery/dispatch/erasure regression proofs remain outstanding.

### CR2-SEC-01 — bounded protected security evolution (2026-12-18)

Owner authorized the bounded 0277 evolution. The migration-runner conflict is
resolved in source without weakening the reconnect guard: only
`20270101120000_0277_shopify_credential_rejection_health.js` may add the
nullable bigint `shopify_admin_credentials.rejected_generation` column, its
validated equality CHECK, and the exact invoker-security INSERT/UPDATE trigger
and function. The comparator strips only these pinned objects after checking
their names and definitions, then requires the rest of the protected catalog
to equal the pre-state. Every other migration still requires complete snapshot
equality, and unexpected changes during 0277 are rejected. The migration's
independently pinned postconditions extend 0266 and require the sole function
ACL entry to be non-grantable EXECUTE for its owner.

The trigger rejects stale evidence and unowned writes, clears evidence on
credential material replacement and non-approved generation changes, and
permits carry only across the existing fenced reconnect generation transition.
Application settlement continues to use the existing lease owner query. The
new field remains connection-health metadata; it does not grant credential,
reconnect, tenant or provider authority. Existing 0266 privacy postconditions
remain inherited. No historical migration or checksum was changed.

CR-2 files in this bounded change:
- `apps/backend/migrations/20270101120000_0277_shopify_credential_rejection_health.ts`
- `apps/backend/src/scripts/reconnectCatalogEvolution.ts`
- `apps/backend/src/scripts/runMigrationsWithChecksum.ts`
- `apps/backend/src/services/shopify/shopifyAdminCredential.repository.ts`
- `apps/backend/src/services/shopify/shopifyAdminCredentialConsumer.service.ts`
- `apps/backend/src/services/shopify/shopifyAdminCredentialLifecycle.service.ts`
- `apps/backend/src/services/shopify/shopifyConnectionState.service.ts`
- `apps/backend/src/services/shopify/shopifyIntegrationStatus.service.ts`
- `apps/frontend/src/components/ShopifyConnectionBadge/ShopifyConnectionBadge.tsx`
- `apps/frontend/src/pages/ft2-pages/ShopifyConnectionsSettings.tsx`
- `scripts/shopify-reconnect-prerequisites.js`
- `tests/contract/gh979-0220-security-evolution.contract.test.ts`
- `tests/contract/shopify-admin-active-legacy-reader-prohibition.contract.test.ts`
- `tests/contract/shopify-reconnect-provisioning.contract.test.ts`
- `tests/integration/shopify/gh1101-connection-state.test.ts`
- `tests/unit/ui/settings/ShopifyConnectionsSettings.test.tsx`

DB-free verification in the specified worktree: four targeted contract suites,
95/95 passed; Shopify Settings, 29/29 passed; backend TypeScript, exit 0;
`git diff --check`, exit 0. The contract coverage admits the exact 0277 delta,
rejects unrelated/missing/altered catalog objects, checks the 0266 predecessor
and evolved postconditions, and retains fail-closed consumer checks. These are
GREEN results, not behavioral RED evidence. No real-Postgres migration,
trigger/lifecycle, tenant/RLS, recovery-authorization, concurrency, privacy
erasure or rollback test has run for this change.

The target worktree is branch `feat/launch-readiness-l2`, HEAD `347ede235`, RC1 id
`c6b17d4f7974`. Its disposable container is
`sf-rc1-c6b17d4f7974-pg`, with matching `synchroflow.rc1` and
`synchroflow.disposable-test=1` labels. Read-only inspection found the exact
orphan `synchroflow_test_10he_wjys2iv7e_4593c3e5dcc3`, owner `sf_user`, zero
active connections, and the `synchroflow_db` baseline still present; it is the
only `synchroflow_test_*` database. The runner's retained error is generic
`CLEANUP_ERROR`; the specific failed cleanup sub-step is not available, so no
more specific cause is claimed. `databaseMaintenance(cleanup)` in
`scripts/ci/test-network-isolation.js` requires the network-namespace harness
and does not apply to this local Docker RC1 container. The existing
`gh1372-verification-runbook.md` local recovery path is applicable. The
following exact command is provided but has **not** been executed:

```sh
set -eu
cd <LAUNCH_WORKTREE>
id=$(printf '%s' "$PWD" | shasum -a 256 | cut -c1-12)
test "$id" = "c6b17d4f7974"
container="sf-rc1-$id-pg"
target="synchroflow_test_10he_wjys2iv7e_4593c3e5dcc3"
test "$(docker inspect -f '{{index .Config.Labels "synchroflow.rc1"}}' "$container")" = "$id"
test "$(docker inspect -f '{{index .Config.Labels "synchroflow.disposable-test"}}' "$container")" = "1"
test "$(docker exec "$container" psql -U sf_user -d synchroflow_db -Atc "SELECT pg_catalog.pg_get_userbyid(datdba) FROM pg_catalog.pg_database WHERE datname='$target'")" = "sf_user"
test "$(docker exec "$container" psql -U sf_user -d synchroflow_db -Atc "SELECT pg_catalog.pg_get_userbyid(datdba) FROM pg_catalog.pg_database WHERE datname='synchroflow_db'")" = "sf_user"
test "$(docker exec "$container" psql -U sf_user -d synchroflow_db -Atc "SELECT count(*) FROM pg_catalog.pg_stat_activity WHERE datname='$target'")" = "0"
test "$(docker exec "$container" psql -U sf_user -d synchroflow_db -Atc "SELECT count(*) FROM pg_catalog.pg_database WHERE datname IN ('$target','synchroflow_db')")" = "2"
test "$(docker exec "$container" psql -U sf_user -d synchroflow_db -Atc "SELECT count(*) FROM pg_catalog.pg_database WHERE datname ~ '^synchroflow_test_[A-Za-z0-9_]+$'")" = "1"
docker exec "$container" psql -U sf_user -d synchroflow_db -v ON_ERROR_STOP=1 -c 'DROP DATABASE IF EXISTS "synchroflow_test_10he_wjys2iv7e_4593c3e5dcc3"'
test "$(docker exec "$container" psql -U sf_user -d synchroflow_db -Atc "SELECT count(*) FROM pg_catalog.pg_database WHERE datname='synchroflow_db'")" = "1"
test "$(docker exec "$container" psql -U sf_user -d synchroflow_db -Atc "SELECT count(*) FROM pg_catalog.pg_database WHERE datname='synchroflow_test_10he_wjys2iv7e_4593c3e5dcc3'")" = "0"
test "$(docker exec "$container" psql -U sf_user -d synchroflow_db -Atc "SELECT count(*) FROM pg_catalog.pg_database WHERE datname ~ '^synchroflow_test_[A-Za-z0-9_]+$'")" = "0"
```

STOP: do not run integration verification until the owner resolves the orphan
cleanup obligation. Once owner-confirmed cleanup is complete, run only the
focused migration UP/DOWN and existing Shopify lifecycle, tenant/RLS,
recovery-authorization, concurrency and privacy-erasure coverage. Preserve
CR-1, CR-5 and Stage 3 evidence. No cleanup, integration execution, provider
operation, acceptance or production change, commit, push or deployment was
performed. Await owner review before resuming.

### CR2-FINAL-01 — rollback and reconnect authorization regressions (2026-12-18)

The previously recorded orphan cleanup obligation is superseded for the
current RC1 environment: the sanctioned disposable integration runner completed
both targeted runs and verified `TEST_DB_CLEANUP_OK=zero_orphans_baseline_preserved`.
No manual database cleanup was performed.

`scripts/ci/local-integration.sh tests/integration/shopify/gh1101-connection-state.test.ts`
passed: 1 suite, 20/20 tests. PostgreSQL coverage confirms that DOWN refuses
while current-generation rejection evidence exists and preserves the evidence
and 0277 schema; clean DOWN preserves the 0266 postconditions before 0277 is
reapplied. It also covers replacement clearing and an observed replacement /
stale-settlement lock race. RLS scanning passed.

`scripts/ci/local-integration.sh tests/integration/oauth-callback-provider-mocked.test.ts`
passed: 1 suite, 49/49 tests. The added `CONNECTION_UNCONFIRMED` HTTP regression
confirms the eligible owner enters canonical reconnect, an operator receives
403, and an owner cannot initiate for another tenant; denied requests preserve
credential authority, sync events, dispatch intents and OAuth state. Existing
owner/revoked-admin coverage remains in this suite. RLS scanning passed.

Both runners reported cleanup success with baseline preservation. These are
targeted disposable-PostgreSQL results, not provider, acceptance or production
evidence. The earlier rollback RED established the missing guard; the earlier
concurrency assertion mismatch was corrected to preserve the established
`REFRESHING` surface semantics. Final `git diff --check` passed. No source,
migration or test changes were made during these verification runs; this entry
records their results. Owner review remains required before certification or
phase transition.

### Owner decision — production acceptance strategy and launch path (2026-12-18)

Owner ratified retaining the existing production footprint and stopping the
infrastructure cost optimization assessment; no scaling is authorized by this
checkpoint. Localhost live Shopify acceptance is discontinued. Outstanding live
Shopify/provider journeys are to be performed on production after the consolidated,
certified release, under their existing explicit provider and inventory-write
boundaries. This changes acceptance location and timing; it does not mark any
unexecuted journey PASS or waive authorization, privacy, tenant isolation,
inventory integrity, exact-SHA certification or independent deployment gates.
Production webhook delivery reconciliation remains outstanding.

Preserve the shop 2 acceptance database and its count, inventory, credential
rejection and private preflight evidence (`<PRIVATE_CR6_PREFLIGHT_EVIDENCE>`,
including `post-uBSmTp`); this temporary path is not a permanent archive. No
local Shopify reconnect or further provider mutation is authorized here.

**Launch critical path:** GH-1372 remains open. The observed UX-11 repeated
brief/claim across continuous opening locations and the owner-ratified correction
quantity prefill/removal of redundant Keep N require bounded implementation and
relevant verification; the prefilled quantity remains an unverified reference
until explicit physical confirmation. Preserve zero versus unknown, claim and
tenant authority, interruption recovery and inventory/LSU lineage. The cause of
UX-11 is not yet proven. The labelled-cohort scan/seal/settlement service symbols
now exist in the worktree, so the older migration-only checkpoint is historical;
completion and evidence must be judged from the current WIP and existing tests,
not assumed or reimplemented. GH-1375 independent concurrent counting remains
owner-deferred until after launch.

**Pre-release:** complete the ratified counting correction and affected targeted
verification, reconcile remaining GH-1372 WIP and applicable security/inventory
proof with retained evidence, conduct required review and owner HIGH-risk
certification, and satisfy the exact-SHA release/CI and migration gates. The
2026-12-17 L2.8 release waiver remains recorded: unexecuted browser and role
journeys are outstanding, not passed. The separate GH-1375 deferral did not waive
Opening Count correction browser acceptance; the present owner decision places
outstanding live Shopify acceptance after the consolidated release and does not
by itself claim fixture-based browser acceptance.

**Production acceptance after release:** complete the outstanding applicable
Shopify lifecycle/fresh-install, founder/session, billing, webhook delivery and
recovery, live inventory comparison and owner-authorized synchronization and
convergence journeys; verify interruption/resume and counting/role journeys at
the appropriate supported layer, with protected post-state evidence. No provider
write or opening inventory synchronization is authorized by this checkpoint.

**Closure:** reconcile L2.2–L2.5 Help and affected counting Help, publish Help
with its application release, preserve permanent evidence/archive, reconcile
issues and documentation, complete L2.10/L2.11 and the applicable post-release
certification before declaring the milestone complete. No authoritative L3
launch milestone definition was found in the inspected launch-readiness ledger;
resolve its mapping from the existing roadmap/issue authority, without inventing
L3 scope or rerunning completed audits.

**Next bounded engineering action:** correct UX-11 continuous-entry claim and
the ratified correction-quantity prefill together, starting from the current
WIP and focused behavioral evidence, then run only checks affected by those
changes. Browser interruption/resume and live Shopify comparison/synchronization
remain outstanding at their authorized acceptance boundary. No commit, push or
deployment is authorized here.

### GH-1372 — bounded counting UX correction (2026-12-18)

**UX-11 root cause and repair:** `continueOpeningLocation` sets the next count
session's `autoClaim`, then the `pendingCountTaskId` resolution effect can run
for that same task and replace the session without the flag while its lines are
loading. A focused parent-level test reproduced the actual continuation and URL
handoff: the next task remained on Brief and `onClaimCountingTask` had zero calls.
The resolution effect now retains `autoClaim` only for the same active task;
new ordinary entries retain the normal Brief. The existing claim/readback,
assignment/generation fencing, failed-claim fallback and bin-location check
remain authoritative. This establishes the source/test cause, not a new live
browser observation.

**Correction references:** a valid previous quantity, including zero, is shown
as an editable unverified reference; the redundant Keep action is removed. A
new product without a reference and an explicitly cleared value remain unknown.
The existing Review and Confirm boundary records displayed totals through the
canonical bin-quantity operation; display alone records no observation or
settlement. Explicit zero and Remove from bin remain available. Unresolved text
drafts now persist in task-and-claim-generation-scoped session storage, so a
cleared reference does not silently reappear after interruption. Existing
labelled-unit scan/seal/settlement and LSU/inventory services were not changed.

**RED/GREEN:** the targeted pre-change run had 3 failed regressions (continuation
claim, prefill display and review of the reference), exit 1. After correction,
the same 3 passed. A second targeted RED showed a cleared reference returning
as 3 after remount; after scoped draft persistence, both cleared-reference and
edited-draft interruption cases passed. Final affected frontend run: 8 suites,
104 tests passed, exit 0. `npx --no-install tsc --noEmit --incremental false
-p modules/wms/tsconfig.json` passed, exit 0. The repository frontend config
`npx --no-install tsc --noEmit --incremental false -p apps/frontend/tsconfig.json`
returned exit 2 with 17 errors, matching the previously recorded count; no
errors named the two edited WMS files. The distinct stricter
`apps/frontend/tsconfig.app.json` invocation also returned exit 2 with many
alias/strictness errors; it is not asserted equivalent to the recorded baseline.
No broader regression, provider call or production change occurred.

Fixture tests do not establish owner browser acceptance, live Shopify comparison,
webhook reconciliation or authorized synchronization/convergence; those remain
outstanding under the owner-ratified production acceptance strategy. HIGH-risk
review/certification, pre-release reconciliation and exact-SHA gates remain.

### GH-1372 — migration 0278 line-scoped capture sealing (2026-12-19)

Owner approved the regression contract. 0276 widened the seal's frozen-set check
to every line in the shop. New forward migration
`20270102120000_0278_opening_capture_seal_line_scope.ts` restores the line scope
and keeps the text privacy signature; `down()` keeps the fix. 0272–0277 were not
edited. Tests added: M0278-01–03 (migration suite), PRIV-L2 (privacy m3 suite).

RED without 0278: 4 failed, 27 passed. M0278-01 (both orders) and M0278-02
failed on the shop-wide check; M0278-03 on the missing migration. Deviation:
M0278-02 was expected to pass before the fix, but its closing valid seal hits the
same defect. PRIV-L2 passed before the fix. GREEN: 2 suites, 31/31, RLS check
passed, `TEST_DB_CLEANUP_OK=zero_orphans_baseline_preserved`. Backend and
migration typechecks exit 0.

Acceptance history, read-only: 0276 applied 2026-12-18 14:56:36 UTC and
credential 0277 at 20:08:18 UTC. 0278 is applied to no persistent database by
this work. `0272–0277` remain unchanged; the 0278 diff adds only the forward
line-scoped seal and non-reverting `down()` behavior. The preserved contract
requires line-local frozen-set checks, the text privacy signature and no restore
of known-broken behavior.

**GH-1372 certification closure (2026-12-19):** the supplement suite was
already owned by broad Jest discovery under `backend-integration`, so it is not
a second broad-discovery entry. It is now explicitly selected once in the
existing `ci-security` / `rls-security` isolated migration round-trip step,
which owns 0272–0278 migration rollback and preserves the round-trip database
boundary. CI ownership: `CI / RLS Security Boundary` →
`rls-security` → `Run GH-1101, GH-1372 migration 0278 and GH-1262 S1 regression suites`.
No other workflow names the suite, and it has no duplicate CI execution.
Final evidence reuses the prior GREEN: 2 suites, 31/31, RLS check passed,
`TEST_DB_CLEANUP_OK=zero_orphans_baseline_preserved`; backend and migration
typechecks both exited 0. The 31/31 GREEN and successful typechecks were not rerun
for this closure-only CI/ledger update.

**Certification recommendation:** recommend migration 0278 certification closure
GREEN, subject to the normal exact-SHA CI run confirming the explicit one-time
selection. No migration execution, staging, commit, push or deployment.

### GH-1372 — labelled-unit execution closure (contract approved)

Owner approved the LU-01..LU-10 contract, including narrowing the empty-bin
increase exemption to opening-count lineage.

Implemented: label verdict runs after unit-history, pick and ledger proofs, and
acknowledged labels now reach the sealed-scan path; sealed cohort must equal the
current cohort; scan/seal require the claimant, claim generation and an open
correction; seal requires scanned = counted and allows a counted zero; a sealed
count is frozen; `identity-scans` / `identity-seal` routes; capture state on the
lines read; counting-session scan step; `manual_review` and omitted-variant
completions no longer advance; typed refusals no longer return 500; Help.
No migration added. SCAN-06 changed by contract: the mismatch is now refused at
seal (LU-06) instead of at completion.

Evidence: RED 8 failed / 36 passed. GREEN recovery 44/44 and opening HTTP 32/32
(cleanup zero orphans); supplement migration, regeneration and rc1330 suites
passed in the same earlier serial run. Contract suites 254/254, controller and
identity UI 59/59, backend and wms typechecks exit 0, frontend typecheck at its
17-error baseline. UI regression: 18 suites under parallel load had timeouts;
the failed files rerun at lower concurrency gave 174/175.

Open: CONTRACT-1164-UI-09 `countFocus` source-text assertion fails on the earlier
uncommitted correction-scope change in `WmsOperationsPage.tsx` (passes pattern at
HEAD). Browser acceptance, HIGH-risk review/certification and exact-SHA CI are
outstanding. Partly labelled cohorts route to review by design. Whether the
generic recount commit can act on an opening task in `manual_review` is still
unverified. No commit, push or deployment.

### GH-1372 — bounded correction and re-verification

**CONTRACT-1164-UI-09.** Focus and navigation behaviour is intact; only the
source-text match broke. Replaced that one assertion with a behavioural test of
the page's focus adapter (with and without `correctionBins`). countFocus 29/29.

**Settlement bypass — confirmed and closed.** RED: `commitRecount` on a
correction in `manual_review`, and the ordinary close on a claimed correction,
both succeeded without settlement (BYPASS-01/02). Both now refuse with
`OPENING_CORRECTION_SETTLEMENT_REQUIRED` for tasks with `supplements_task_id`;
committed replay is unchanged.

**LU-10 gap — confirmed and closed.** RED LU-10b: an empty bin accepted an
increase while unit-less stock existed elsewhere. Truth not accounted for by
stowed opening units now counts as non-opening footprint.

**LU coverage.** 01, 02 retirement; 03 movement history, 03b ledger mismatch
(pick lineage shares the history refusal and is not exercised separately); 04
changed cohort; 05/05b claimant, generation, closed task (tenant: SCAN-08);
06/06b mismatch retryable, sealed count frozen; 07 replay (LU-01, SCAN-04/05);
08 HTTP auth, tenant, count-permission denial, typed codes (entitlement
capability denial not exercised separately); 09 read state and UI resume,
investigation fallback and omitted variants do not advance; 10 received and 10b
unit-less stock refuse, opening redistribution still passes
(CONSOLIDATION/CLOSURE cases).

**Evidence.** Serial disposable run of 7 suites (recovery, opening HTTP, recount
review, operation recovery, quantity journey, physical target, bootstrap
progress): 226/226, RLS passed, zero orphans. Contract and controller suites
307/307, backend typecheck exit 0. Earlier GREEN reused for the supplement
migration, regeneration, UI and frontend/wms typechecks (paths unchanged). No
migration, staging, commit, push or deployment.

**Known limits.** A correction in review with no discrepancy (for example a
counted zero sent to review) now has no exit and blocks cutover: owner decision
needed. One with a discrepancy can be sent back by the review "recount" decision
(not exercised for corrections). Initial (non-correction) opening tasks share the
close/commit paths; not probed or changed.

**Remaining browser acceptance** (fixture shop, no Shopify sync): real label
issue and acknowledge, reduced count, scan, complete; wrong-bin, duplicate and
non-LSU scans; counted zero; refresh mid-scan; "I can't scan these units";
owner review of that task (commit must be refused, with readable copy); keyboard
wedge focus; mobile layout. HIGH-risk review and exact-SHA CI also outstanding.

### GH-1372 — correction recovery contract (REC-01–13, LU-03c, LU-08b)

Supersedes the "Known limits" of the previous entry: a discrepancy did not by
itself make a review recoverable (investigation-routed, contested and
finding-bearing corrections were also stuck), and count investigations cannot be
closed by hand.

**Implemented (no migration).** Corrections in review offer only "Count again"
(any variance, including investigation-routed lines) with a fresh time window.
Findings are listed; those shown at a "Count again" are recorded as acknowledged
in the audit log and no longer hold completion; records unchanged. Settlement
resolves only its own `opening_cohort_identity` tasks
(`opening_correction_settled`). Initial opening and ordinary recounts unchanged.

**RED.** 7 REC cases and REC-10 failed before the change. LU-03c, LU-08b and
REC-04 passed already (coverage only). REC-08 also failed on a test fixture error.

**GREEN.** Disposable PostgreSQL, 8 suites: 251/252, RLS passed, zero orphans.
Contract/controller/UI 358/358 plus 3 review UI suites 31/31. Backend and wms
typecheck exit 0; frontend 17 errors (baseline). Not committed or deployed.

**OPEN — REC-03 fails; needs owner approval for a migration.** The 0274 guard
`opening_scan_retirement_guard` picks any sealed capture containing the unit
(`LIMIT 1`, unordered). An earlier sealed scan that saw the unit then rejects its
retirement (`OPENING_SCAN_UNIT_PRESENT`); the transaction rolls back, completion
errors and the task stays in counting. Proposed: choose the latest sealed capture
(`ORDER BY c.sealed_at DESC`). Inferred, untested: the same would affect a later
correction of a bin whose earlier sealed correction committed.

**Principle observations (existing behaviour, unchanged).** An open Problem
Center task from elsewhere still refuses settlement for that product, and held or
mixed units still route to review rather than settle.

**Outstanding.** Browser acceptance (add: review screen with findings, Count
again, investigation task closed after settlement, its label in Problem Center);
HIGH-risk review; exact-SHA CI; consolidated architecture and E2E audit of
Opening Inventory, Opening Corrections and Reconciliation after Issues B and C.

### GH-1372 — REC-03 bounded correction (migration 0279)

Closes the open REC-03 item above.

**RED.** REC-03 and REC-14 (second correction of one bin) both failed with
`OPENING_SCAN_UNIT_PRESENT`. After 0279, REC-14 then failed with
`OPENING_SCAN_ORIGIN_MISMATCH`: sealing took origin lineage from the immediate
predecessor only.

**Change.** `20270103120000_0279_opening_retirement_current_capture`: the guard
accepts only a sealed capture whose line was not counted again and whose task no
later correction supplements. Every other 0274 protection is unchanged; earlier
captures remain. Sealing now takes origin lines from the whole supplements chain
(service change, no migration). Migrations 0276–0278 verified byte-identical.
Not run against any persistent database.

**CI ownership.** `gh1372-opening-recovery` and `opening-inventory-http-1164` were
in no CI step; added to the cutover job. The migration suite stays in the GH-1101
step, whose registered name is restored (an earlier rename broke the registry
contracts) and whose registry now lists the suite.

**GREEN.** Disposable PostgreSQL: cutover step set 15 suites 369/369; GH-1101
step set 21 suites 463/463; contract suites 439/439; backend typecheck exit 0;
zero orphans. Earlier UI, wms and frontend evidence reused. One earlier run of
the cutover set failed `GH-1179 B1-01/B1-02` (lease timing); it passed alone and
on the full rerun, cause not investigated.

**Deferred findings.** #1377 (Problem Center blocking across bins), #1378 (held
or mixed units cannot settle). Neither is shown to block an essential workflow.

**Outstanding.** HIGH-risk review, browser acceptance, exact-SHA CI, then the
consolidated audit after Issues B and C.

### GH-1372 — Issue B HIGH-risk evidence closure (2026-12-19)

The earlier review finding that all three RC04-I1 regressions were missing was
incorrect. The reservation and offsetting-movement tests were moved to
`recount-operation-recovery-rc1330.test.ts` during the GH-1375 extraction. The
replacement reservation test checks successful count and finish, zero variance,
zero window delta and committed status. The replacement offsetting-legs test
checks a -1/+1 physical window, manual review, zero delta, contested physical
activity and two movements. These preserve the original outcomes using current
operation identity and claim-generation requests. Reuse the recorded 66/66
affected-suite GREEN and zero-orphan cleanup; no re-run was necessary.

C4 was not replaced or shown obsolete: `assessWindow` still classifies a
missing or mismatched historical window as contested, and the review path uses
it. Restored the original review-state and disposition assertions, with an
additional HTTP 200 assertion, in `recount-integrity-rc04.test.ts`. The affected
suite passed 17/17 on disposable PostgreSQL; RLS passed and cleanup reported
`TEST_DB_CLEANUP_OK=zero_orphans_baseline_preserved`.

Added entitlement-denial regressions for both identity-scan and identity-seal
routes: Starter is denied `warehouse.operations` with the commercial denial
reason. The affected `opening-inventory-http-1164.test.ts` suite passed 37/37
on disposable PostgreSQL; RLS passed and cleanup reported zero orphans. Existing
role-denial coverage remains. No production code was changed.

**Review disposition:** No remaining code or regression-evidence blocker has
been identified in the bounded Issue B HIGH-risk review. This is a review
disposition, not owner certification or browser acceptance. Fixture browser
acceptance remains outstanding; exact-SHA CI is a consolidated release
obligation. The consolidated architecture/E2E audit follows Issues B and C.
GH-1375, GH-1377 and GH-1378 remain deferred as previously recorded.

### GH-1372 — Issue C draft and counting integrity correction (2026-12-19)

**Authority.** `inventory_truth` is the current per-variant/location projection;
row existence distinguishes a current zero reference from no projection row.
An initial opening count of zero creates no movement and need not create a
projection row, although its settled recount line records the observation.
That historical observation alone does not establish current truth. The reader
therefore does not invent a current zero from a missing row. A zero projection
is exposed only for an already-selected line; it does not populate new rows.

**RED.** The disposable `gh1372-opening-recovery` suite reproduced DP-01:
a newly selected absent variant returned 0 instead of null (1 failed, 61
passed); a nonzero reference remained correct. RLS passed and cleanup reported
zero orphans. This backend result explains both the UI's review-as-zero and
hidden removal paths; no separate browser reproduction is claimed.

**Correction.** The correction lines read uses current projection values,
including a real zero for selected variants, and returns null for no row. The
existing frontend treats null as unknown, blocks review, and exposes eligible
removal. Initial opening, ordinary counts, settlement, LSU, authorization and
confirmation paths were not changed. No migration.

**GREEN.** Disposable integration: recovery + opening HTTP 99/99, followed by
recovery 63/63 after adding the actual-zero projection case; RLS passed and
both runs cleaned up with zero orphans. Frontend quantity, correction and UX11
suites 56/56; after adding DP-06 cleared-draft/new-generation coverage, correction
suite 21/21. The first DP-06 attempt failed because the new claim had not
reconfirmed the bin; correcting the test setup passed. New DP-04 checks typed
zero survives remount and records as bin_quantity. Existing cleared-reference,
unknown quantity, removal, ownership, race and settlement coverage is reused.
Backend and WMS TypeScript no-emit checks passed; `git diff --check` passed.

**CI ownership.** Recovery and opening HTTP suites are registered in the cutover
job and DB regression registry. UI tests belong to the frontend project, with
WMS group impact selection and comprehensive certification. Exact-SHA CI is
still required. The previously recorded frontend application typecheck baseline
was not rerun. No persistent database migration or browser acceptance was run;
owner deferred browser acceptance to production. HIGH-risk review and owner
certification remain outstanding, as do consolidated release gates and the
consolidated architecture/E2E audit. GH-1375 through GH-1378 remain deferred.

### GH-1372 — final Issue C and lifecycle boundary corrections (2026-12-19)

**RED.** The focused frontend suite failed DP-03b (the remove control was
missing for a genuine zero reference): 1 failed, 24 passed. The disposable
opening HTTP suite reproduced DP-09 and DP-10: old-generation completion and
removal after A → B → A both returned 200 rather than 409 (2 failed, 37 passed).
RLS passed and disposable cleanup reported zero orphans.

**Change.** Operator line reads expose a server-derived removal-eligibility
boolean using the existing countable-task, unresolved, zero-expectation,
lineage and finding guards; the endpoint retains its locked rechecks. The UI
uses that boolean independently of reference quantity. Opening completion and
removal carry claim_generation through the existing frontend callers and check
it under the existing task transaction lock, using the existing recount UUID
validation and RECOUNT_STALE_CLAIM_GENERATION semantics. Wrong-owner ordering,
settlement, ordinary reconciliation and identity/custody guards remain.
Existing service-test fixtures now supply their current generation; no
migration was added.

**GREEN.** Final disposable PostgreSQL: opening HTTP, GH-1372 recovery,
recount operation recovery and opening replay lifecycle, 4 suites / 159 tests;
RLS passed and cleanup was zero orphans with the baseline preserved. Includes
real-zero eligible removal and physical post-state, ineligible lines, stale
A → B → A, missing/invalid and current generations. Frontend: quantity,
correction, identity and UX-11, 4 suites / 63 tests. Backend and WMS no-emit
TypeScript passed. Frontend application no-emit returned the recorded 17-error
baseline; no errors named the changed files. `git diff --check` passed.

The initial wider 16-suite run used an earlier source snapshot: replay failed
because the first implementation checked generation before the established
wrong-owner refusal. That check was moved after ownership under the same lock;
the replay suite passed in the final run. Four other cutover suites passed
before the intentionally over-broad run was stopped; its disposable database
was dropped with zero orphans. This interrupted run is not a full GREEN claim.

**CI ownership.** The new regressions extend existing frontend-project and
backend-integration suites. GH-1372 recovery and opening HTTP remain explicitly
selected by the cutover job/registry; UI impact selection and comprehensive
frontend certification remain applicable. Existing affected neighbouring suites
retain their project ownership; exact-SHA CI is still required.

**Issue C assurance verdict:** the two audited blocker boundaries are corrected
and pass their targeted regressions; no remaining blocker was identified in
this delta review. This is a review disposition, not owner HIGH-risk
certification or production acceptance.

**Consolidated lifecycle assurance verdict:** the two findings from the previous
consolidated audit are corrected; unaffected Issue A/B evidence is reused, and
no full lifecycle re-audit is claimed. Release composition remains subject to
owner HIGH-risk certification, exact-SHA CI, migration and release gates.
Browser and CR-4/CR-6 verification remain deferred to production as directed;
GH-1375–GH-1378 remain deferred. No persistent migration, staging, commit, push
or deployment was performed.

### Administrative closure (2026-12-19)

**Owner ratifications.**

- The person who requests an opening count correction is its initial assignee,
  subject to existing authorization and reassignment rules. This supersedes the
  2026-12-17 inherited-assignee decision.
- Multi-bin correction is retained.
- Issues A, B and C and the consolidated automated lifecycle assurance are
  certified. This is not browser or production acceptance.
- The existing 17-error frontend typecheck baseline is non-blocking.
- Browser acceptance and CR-4/CR-6 verification are deferred to production.
- GH-1375, GH-1376, GH-1377 and GH-1378 remain deferred.

**Help reconciliation (L2.2–L2.5 and counting).** Updated: getting started
(correction selection, assignment, references; unavailable comparison), connect
your store (connection states, reconnect, founder-only Shopify Admin entry),
sign in (Shopify Admin entry and its messages), Shopify troubleshooting
(recovery messages, Connection unconfirmed, retry) and Shopify sync (the retired
top-bar pill and manual Resync replaced by the side-navigation status and Retry
synchronization). Password reset needed no change. L2.4 webhook reliability has
no merchant control and needed no change. Marketing build passed. Publication
rides with the application release.

**CI ownership.** `opening-inventory-replay-lifecycle-s4a`,
`recount-integrity-rc04` and `recount-operation-recovery-rc1330` are registered
once, in the warehouse execution integrity step and regression registry.

**Migrations.** 0276 and 0277 are applied in the local development and
acceptance databases; 0278 and 0279 are applied only in disposable databases.
0276–0279 are pending in production, whose last successful migration run was for
`c6e55ac5e` (through 0275). DOWN for 0276, 0278 and 0279 keeps the corrected
functions; 0277 DOWN refuses while current rejection evidence exists. After
migrating, application rollback means a previous image, not redeploying an old
SHA, and has not been rehearsed.

**Evidence preservation.** The GH-1375 archive passes its checksum manifest. A
verified owner-only local copy of the CR-6 preflight evidence was made. Neither
has an off-machine copy: no durable private destination is authorized or
configured. This remains open before final housekeeping.

**Local infrastructure.** Acceptance bridge, frontend and backend stopped.
Containers, volumes, environment files and evidence retained. No OAuth or
provider action. Worktree retirement is deferred until production acceptance.

**Verification of the closure changes.** Warehouse execution integrity step with
the three suites added: 8 suites, 150 tests, zero-orphan cleanup, disposable
database. CI contract tests 169/169; test ownership `UNOWNED=0`,
`MULTI_OWNED=0`. CR-6 is tracked in GH-1379.
