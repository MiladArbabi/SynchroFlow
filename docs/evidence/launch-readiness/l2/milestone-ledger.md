# L2 — Shopify lifecycle launch-readiness ledger

Date: 2026-12-16
Branch: feat/launch-readiness-l2
Status: Release A deployed 2026-12-21 (`b87cb3954`); production acceptance in progress. Current obligations: see the 2026-12-22 reconciliation at the end.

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
| L2.4 Webhook reliability | Released 2026-12-17; automated verification passed; no Help change needed (no merchant-facing control); production delivery partly accepted 2026-12-22, defects D1/D2/D6 assigned to Release B |
| L2.5 OAuth error recovery | Released 2026-12-17; owner approved; Help reconciled 2026-12-19; production acceptance outstanding |
| L2.6 Team consolidation | Automated verification passed; non-blocking UX refinements deferred |
| L2.7 Environment isolation | Complete — runtime verified ready for merchant acceptance (2026-12-16) |
| L2.8 Real merchant journeys | Issues A/B/C and consolidated automated lifecycle assurance certified (owner, 2026-12-19); live team access C1–C7 passed 2026-12-22 (GH-1381); C8 not passed, deferred to L4; other deferred journeys per the 2026-12-22 reconciliation |
| L2.9 Billing and compliance | Local engineering certified/frozen 2026-12-21 (F4); plan configuration, Billing navigation, CR-4 path and reminder eligibility evidenced in production 2026-12-22; reminder delivery, expiry, paid billing and overage delivery outstanding |
| L2.10 Integrated certification and release | Release A certified and deployed at `b87cb3954` 2026-12-21, migrations through 0283; production acceptance outstanding |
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

L2.2–L2.5 Shopify/authentication Help was reconciled in the administrative
closure recorded below; publication remains coordinated with the release.

## GH-1381 — SF-L2-TEAM-IDENTITY-UX-001 regression contract

Owner ratified the consolidated audit, TM-D01–D08, unified regression contract
and supplementary UX constraints. This section supersedes this ledger’s earlier
post-submission deferral of GH-1257 and GH-1258. Risk tier: HIGH. The production
baseline is 8b9cc8edc0c018d484483422debc50251638e6d4.

- Founder presentation uses verified Shopify identity and store name while
  retaining synthetic authentication identity, founder binding, authorization,
  tenant isolation and privacy erasure. Preserve registered/invited users.
- TM-D01: discoverable accessible member details; compact full-width
  performance, equal responsive schedule and Labour cost & private notes
  cards; preserve hourly cost and Analytics integration. Recorded activity
  uses existing authorized sources, truthful limits and progressive disclosure.
- TM-D02–D08: accessible refresh, meaningful collapsed workflow groups and
  read-only effective locked states; preserve locked authority, entitlements,
  isolation and authoritative mutation reconciliation. Retire no unproven
  permission and add no activity collection.
- Preserve Owner manages/Admin reads/Operator excluded, owner protection, seats,
  Problem Center authority and existing schedule safeguards. Prove shop-scoped
  FT_MINUS_ONE/FT1/FT2 inheritance, founder and rollback; do not mechanically
  project lifecycle. Reconcile pending/rejected entitlement and cross-shop
  stale requests against retained isolation evidence.
- Reuse canonical components, styles, assets and layout primitives; no new
  standalone UX components, stylesheets or patterns. Default desktop layouts
  are symmetrical, compact, scroll-free and clutter-free; preserve responsive
  behavior, accessibility and truthful states. Use existing modals for detail.
- Reuse L2.6 60/60 and certified founder, handoff, locked authority and shop
  isolation evidence where applicable. Add missing focused tests and real
  restricted-role disposable-DB proof where required; preserve inventory truth.
  L2.8 live role journeys, exact-SHA certification and production UX remain
  outstanding. No production mutation or deployment is authorized here.

### GH-1381 RED evidence

- Team UI suite: 18 existing cases passed and 5 new cases failed for the
  expected missing detail link, labour-cost heading, activity disclosure,
  icon-only refresh and collapsed permission groups.
- Provider-mocked founder acquisition: 1 expected failure; associated-user
  display values do not leave acquisition. This does not prove persistence or
  downstream projections.
- Existing shop-isolation frontend suite: 8/8 passed.
- Disposable-DB member seat/lifecycle suite: 17/17 passed, including three
  new shop lifecycle phase/founder-snapshot cases; test DB removed and
  zero-orphan cleanup/baseline preservation reported. Membership-write failure
  rollback and other-shop post-state remain unproved by these new cases.
- Visual viewport fit, the remaining founder persistence/presentation contract,
  activity authorization and pagination, full permission relevance, live role
  journeys and exact-SHA certification remain outstanding. RED is not GREEN or
  release authorization. No production implementation was changed.

### GH-1381 RED completion — contract-to-evidence map

- Founder acquisition: retained 1 expected RED at online-associated-user boundary.
- Founder HTTP (fresh/returning, internal identity, missing values, store name,
  tenant separation and erasure): `tests/integration/founder-profile-http.test.ts`.
  Final result: 6 RED / 2 PASS. Store-name acquisition and cross-tenant member
  isolation passed; fresh display, internal-email preservation, refresh and
  fallback failed. The erasure case fails at its display precondition. Its
  post-state asserts no erasable tenant tables survive and the other tenant
  remains unchanged; execution after the verified-display precondition is
  implementation-dependent until the profile exists. Shared-user profile
  sanitization and reinstall-epoch erasure remain mandatory follow-up coverage.
- Member rollback and tenant isolation: `tests/integration/members/member-failure-isolation.test.ts`
  injects failure at the membership write after the user insert on the real
  transaction; 1/1 passed with restricted runtime, RLS gate and zero-orphan cleanup.
  Existing lifecycle phase/founder tests 17/17 and frontend isolation 8/8 remain
  retained; they were not repeated.
- Recorded actions: `tests/integration/members/member-activity.test.ts` verified
  Operator and cross-tenant denial, same-tenant actor exclusion and no raw private
  audit metadata, then failed as expected
  because an attributable recorded stow action was absent. UI behavior cases
  exercise disclosure, actual batch values, empty versus unavailable, and access
  beyond ten entries. Expanded interaction is currently blocked by the missing
  disclosure control (2 additional RED cases); backend cursor/ordering pagination and complete action-type
  authorization remain implementation-dependent proof, not a passing claim.
- Permissions: 3 new behavioral UI cases produced the expected activity and
  immutable-state RED; two manual-refresh authoritative reconciliation/failure
  guards passed. Existing partial-rejection and GH-1242 locked authority evidence
  remains retained. Human-readable mappings and granted/denied read-only states
  still need complete final-implementation verification.
- The six previously recorded RED failures remain retained. DOM/layout tests do
  not prove visual symmetry or viewport fit: final browser acceptance must check
  desktop fit, equal cards, spacing/alignment, responsive reflow, touch, keyboard,
  modal focus/return, zoom and truthful error/empty states.
- No production implementation, permissions, source event collection, production
  data, inventory truth, staging, commit, push or deployment was changed.


### GH-1381 per-action permission classification

70 actions: 16 protected, 51 configurable with a direct source reference, and 3 configurable with no direct reference. Classification is bounded to current source references, not a claim of live usage. Protected actions derive authority from LOCKED_ACTIONS even without a direct action reference. Configurable actions with no direct reference are UNCLEAR and retained; a literal reference is evidence of use, not proof every advertised workflow is correctly enforced. No action or security test is proven deprecated.

| Action | Classification | Source reference (first match) | Label |
|---|---|---|---|
| `suppliers:read` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/middleware/require-action.middleware.ts` | present |
| `suppliers:write` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/suppliers/suppliers.routes.ts` | present |
| `po:read` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/suppliers/suppliers.routes.ts` | present |
| `po:write` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/suppliers/suppliers.routes.ts` | present |
| `po:receive` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/suppliers/suppliers.routes.ts` | present |
| `po:status` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/suppliers/suppliers.routes.ts` | present |
| `receive-job:create` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/suppliers/suppliers.routes.ts` | present |
| `receive-job:assign` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/suppliers/suppliers.routes.ts` | missing |
| `receive-job:read` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/suppliers/suppliers.routes.ts` | present |
| `receive-job:inspect` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/wms/wms.routes.ts` | present |
| `receive-job:close` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/suppliers/suppliers.routes.ts` | present |
| `receive-job:exception` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/suppliers/suppliers.routes.ts` | present |
| `wms:read` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/wms/wms.routes.ts` | present |
| `wms:batch:release` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/middleware/require-action.middleware.ts` | present |
| `wms:batch:claim` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/wms/wms.routes.ts` | present |
| `wms:pick:assign` | PROTECTED | `apps/backend/src/api/wms/wms.routes.ts` | present |
| `wms:pick:scan` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/wms/wms.routes.ts` | present |
| `wms:pack:scan` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/wms/wms.routes.ts` | present |
| `wms:pack:assign` | PROTECTED | `apps/backend/src/api/wms/wms.routes.ts` | present |
| `wms:label:reconcile` | PROTECTED | `apps/backend/src/api/wms/wms.routes.ts` | present |
| `wms:writeback:resolve` | PROTECTED | `apps/backend/src/api/wms/wms.routes.ts` | present |
| `wms:returns:scan` | CONFIGURABLE / UNCLEAR | No direct source reference outside policy/matrix | missing |
| `wms:stow:claim` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/wms/wms.routes.ts` | present |
| `wms:stow:confirm` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/wms/wms.routes.ts` | present |
| `wms:stow:assign` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/wms/wms.routes.ts` | missing |
| `wms:stow:location` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/wms/wms.routes.ts` | present |
| `wms:exception:report` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/wms/wms.routes.ts` | present |
| `wms:ship:confirm` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/wms/wms.routes.ts` | present |
| `wms:settings:write` | PROTECTED | `apps/backend/src/api/settings/shopSettings.routes.ts` | present |
| `wms:analytics:read` | PROTECTED | `apps/backend/src/api/wms/wms.routes.ts` | present |
| `wms:analytics:display:write` | PROTECTED | `apps/backend/src/api/wms/wms.routes.ts` | present |
| `wms:problem:resolve` | PROTECTED | `apps/backend/src/api/wms/wms.routes.ts` | present |
| `wms:recount:create` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/wms/wms.routes.ts` | present |
| `wms:recount:read` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/wms/wms.routes.ts` | present |
| `wms:recount:claim` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/wms/wms.routes.ts` | present |
| `wms:recount:count` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/wms/wms.routes.ts` | present |
| `wms:recount:review` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/wms/inventoryRecount.controller.ts` | present |
| `wms:recount:commit` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/wms/wms.routes.ts` | present |
| `wms:recount:reassign` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/wms/inventoryRecount.controller.ts` | missing |
| `returns:read` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/returns/returns.routes.ts` | missing |
| `returns:job:create` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/returns/returns.routes.ts` | missing |
| `returns:job:claim` | CONFIGURABLE / UNCLEAR | No direct source reference outside policy/matrix | missing |
| `returns:job:process` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/returns/returns.routes.ts` | missing |
| `returns:job:complete` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/returns/returns.routes.ts` | missing |
| `returns:decision:write` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/returns/returns.routes.ts` | missing |
| `floor-planning:read` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/search/search.controller.ts` | present |
| `floor-planning:write` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/floor-planning/floor-planning.routes.ts` | present |
| `alerts:read` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/alerts/alerts.routes.ts` | missing |
| `alerts:acknowledge` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/alerts/alerts.routes.ts` | missing |
| `alerts:snooze` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/alerts/alerts.routes.ts` | missing |
| `alerts:resolve` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/alerts/alerts.routes.ts` | missing |
| `alerts:rules:read` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/alerts/alerts.routes.ts` | missing |
| `alerts:rules:write` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/alerts/alerts.routes.ts` | missing |
| `orders:prioritise` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/order-nexus/orderNexus.routes.ts` | missing |
| `orders:execute` | PROTECTED | `apps/backend/src/api/orders/orders.routes.ts` | present |
| `orders:shipping-address:write` | PROTECTED | `apps/backend/src/api/orders/orders.routes.ts` | present |
| `customers:read` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/customers/customers.routes.ts` | missing |
| `overview:read` | CONFIGURABLE / UNCLEAR | No direct source reference outside policy/matrix | present |
| `morning-brief:read` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/overview/overview.ft2.routes.ts` | present |
| `members:read` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/operators/operators.routes.ts` | present |
| `members:write` | PROTECTED | `apps/backend/src/api/members/members.routes.ts` | present |
| `members:remove` | PROTECTED | No direct source reference outside policy/matrix | present |
| `exports:read` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/exports/exports.routes.ts` | missing |
| `billing:read` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/billing/billing.routes.ts` | present |
| `billing:write` | PROTECTED | `apps/backend/src/api/billing/billing.routes.ts` | present |
| `integrations:write` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/bootstrap/express.ts` | missing |
| `shopify-billing:read` | CONFIGURABLE / REFERENCE PRESENT | `apps/backend/src/api/shopify/shopify.billing.routes.ts` | present |
| `shopify-billing:write` | PROTECTED | No direct source reference outside policy/matrix | present |
| `finances:sensitive:read` | PROTECTED | `apps/backend/src/api/wms/wms.controller.ts` | missing |
| `products:cost:write` | PROTECTED | `apps/backend/src/api/products/products.ft2.routes.ts` | missing |

All entries remain in scope for human-readable grouping; absence of a label or direct action reference is not authorization to remove a permission.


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

## GH-1381 — IMPLEMENT / VERIFY results (2026-12-19, uncommitted)

Resumed from the interrupted session. Stopped here for owner review: nothing
staged, committed, pushed or deployed; no production or persistent-database
mutation. Review route: SAME_SESSION_VERIFY.

### Implementation changes

- Founder presentation: verified Shopify first name, last name and email are
  held on `shop_founder_identity` (migration 0280) and projected into tokens,
  Team, rosters, Analytics and WMS operator names. Authentication email,
  binding and authorization are unchanged. The install path no longer
  overwrites the login email; it still sets the store name.
- Member detail: full-width performance, equal schedule and labour-cost/notes
  cards, discoverable detail links, paged "Recent activity" modal. Activity
  comes from existing pick batches and operator audit rows, filtered by the
  viewer's workflow permission and commercial capability; no raw audit
  metadata and no new collection.
- Permissions and access: collapsed labelled workflow groups for all 70
  actions, read-only Granted/Denied for non-editable states, icon refresh.
- Correction in this session: the 0280 trigger was renamed to
  `founder_presentation_erasure_fence`. Its `privacy_` prefix broke the
  unchanged 0266 round-trip assertion, which enumerates `privacy_%` triggers.

### RED to GREEN

RED evidence is recorded above. Final results, all on disposable databases
with `TEST_DB_CLEANUP_OK=zero_orphans_baseline_preserved`:

| Selection | Result |
|---|---|
| Founder: founder-profile-http, founder-analytics, member-activity, member-failure-isolation, member-seat-commercial-enforcement | 5/5 suites, 35/35 |
| Six Shopify privacy suites + founder-profile-http, after the rename | 7/7 suites, 90/90 (0266 round-trip failed 1 test before the rename) |
| Founder authentication, OAuth callback, session lifecycle, locked action, owner authority (from the 12-suite neighbour run) | passed |
| Pick/stow/roster: receive-dispatch-1109, opening-inventory-1164, stow-placements, stow-assignment-claim, both pick-assignment suites | passed |
| Analytics V1 (GH-1231) | 42/42 |
| Frontend: Team (2), AuthContext, authenticated shop isolation | 4/4 suites, 68/68 |
| 70-action matrix + founder acquisition unit (exact files) | 2/2 |
| Frontend `tsc -p apps/frontend/tsconfig.json` | 17 errors (baseline), 0 in changed files |
| Backend `tsc --noEmit` | 0 errors |
| 0280 up, down, up (disposable DB) | columns, trigger, function and migration record as expected |

Not green, judged pre-existing from source; not run against HEAD:

- `recount-reassignment.test.ts`: 3 tests fail. Stale-claimant cases receive
  `RECOUNT_OPERATION_IDENTITY_REQUIRED` / 409 and no blocked waiter appears.
  The test and recount sources are untouched by this diff.
- `auth-identity-contract.test.ts`: does not load; it mocks
  `middleware/auth.middleware`, which does not exist. It therefore gives no
  coverage of the `token.service.ts` change.

Runner note: the sanitized integration sync omits `apps/frontend` sources, so
the Analytics suite needed `analyticsAvailability.ts` copied into the runner
volume for that run (removed afterwards).

### Remaining browser obligations

Desktop viewport fit and scroll; equal cards, spacing and alignment;
responsive reflow and touch; keyboard order; modal focus and return; zoom;
activity empty, unavailable, error and paging states; collapsed groups and
locked states per role; founder name and email after a real Shopify sign-in.
L2.8 live role journeys and exact-SHA certification remain outstanding.

### Residual risks and limits

- Founders bound before 0280 have no stored presentation: name and email show
  empty ("Account" in rosters) until their next verified Shopify sign-in.
- `sf_app` already holds table-wide UPDATE on `shop_founder_identity` through
  the 0105 default privileges, so the 0280 column grant narrows nothing.
  Pre-existing; needs an owner decision on a separate hardening change.
- 0280 rollback refuses while any presentation value is stored.
- If any persistent database applied the earlier 0280 text, the rename will
  show as a checksum divergence there; this session applied it only to
  disposable databases.
- Three configurable actions remain UNCLEAR and retained.
- Activity history is limited to recorded sources and may be incomplete.

### GH-1381 browser acceptance setup (2026-12-19, owner-approved)

Acceptance DB only: backup
`~/.lasyncro/l2-acceptance/pre-0278-20261219-193624.dump`, then 0278–0280
applied by the checksum runner (279 recorded, RLS release gate passed).
Previous backend build kept at
`~/.lasyncro/l2-acceptance/dist-pre-gh1381-20261219-193649`; backend rebuilt and
`start local` healthy. 0280 down refuses once presentation values are stored;
restore the backup instead. Browser acceptance itself has not been performed.

### GH-1381 targeted pre-browser closure (2026-12-20)

Review route: SAME_SESSION_VERIFY. No production implementation changed in
this closure. The old feedback identity test mocked obsolete middleware and DB
paths; both now target the modules used by the route, without removing its
assertion. The founder HTTP test additionally verifies the signed token's
shop/user/provider, synthetic authentication email and verified display claims.

**Snapshot.** HEAD `f0377f2f63a6d949039be87fcd0c350b11ffb5ed` and production
baseline `8b9cc8edc0c018d484483422debc50251638e6d4` share tree
`279a8ad17b4dc88c8091039f4c1d68b405df6fd0`. Previous GREEN logs did not contain
an attributable content manifest, so affected focused suites were rerun. The
29 modified/untracked backend, frontend and test files have manifest SHA-256
`e89dc72d6ad86db8346d75661e97b9a0c2ffbdd28def487d1d9589903195f873`.
The manifest was unchanged across the final targeted verification. Reproduce
from the worktree root (documentation and this ledger are intentionally
excluded; the base tree identifies unchanged files):

```sh
python3 - <<'PY'
import hashlib, subprocess
from pathlib import Path
paths = subprocess.check_output(['git', 'ls-files', '--modified', '--others', '--exclude-standard', '-z']).decode().split('\0')
paths = sorted(p for p in paths if p.startswith(('apps/backend/', 'apps/frontend/', 'tests/')) and Path(p).is_file())
manifest = ''.join(f'{hashlib.sha256(Path(p).read_bytes()).hexdigest()}  {p}\n' for p in paths)
print(len(paths), hashlib.sha256(manifest.encode()).hexdigest())
PY
```

**Targeted verification.** Disposable integration: repaired identity plus
founder, founder Analytics, activity, failure isolation and seat enforcement,
6 suites / 36 tests; founder including the new signed-claims assertion, privacy
M3 and locked/owner permission authority, 4 / 30; 0266 privacy D03 including
round-trip and reinstall fencing, 1 / 42. RLS passed and each run reported
`TEST_DB_CLEANUP_OK=zero_orphans_baseline_preserved`. The 36-test run preceded
the added founder-token assertion; the founder suite was rerun in the 30-test
selection. Frontend Team and AuthContext passed 57 tests; Team isolation,
authenticated shop isolation and sidenav passed 3 suites / 16 tests. The first
frontend invocation included an incorrect isolation test path, producing an
ENOENT for that path; the corrected invocation passed. Permission-label and
founder-acquisition units passed 2 / 2. Marketing production build and
`git diff --check` passed. Prior unchanged certified evidence remains reusable.

**Baseline recount attribution.** An isolated checkout of production baseline
ran the unchanged `recount-reassignment.test.ts` with the ownership-checked
disposable runner: 18 passed / 3 failed with the same old-claimant identity,
new-claimant 409 and blocked-waiter failures previously observed. An afterAll
pool-cleanup hook also timed out. RLS passed and the database was dropped with
zero-orphan cleanup. This establishes these failures on the unchanged baseline;
it does not establish that the recount behavior or test is harmless. No recount
source or assertions were changed.

**Help.** Team member and roles articles now describe recorded activity and its
limits, grouped permissions and read-only effective states. The permission
troubleshooting and sign-in articles remain applicable without changes; the
founder presentation changes do not introduce a new merchant procedure. The
earlier L2.2–L2.5 Help statement is reconciled with the administrative closure.
Publication remains tied to the corresponding release. Browser acceptance,
L2.8 live role journeys, exact-release-SHA certification and production UX
remain outstanding; none is claimed by this checkpoint.


## D05 — Shopify credential lifecycle: local engineering certification and freeze (2026-12-20)

**Scope and verdict.** HIGH-risk component, same-session review route. Owner requested certification and freeze. Local engineering evidence is accepted for the bounded D05 implementation; freeze this component at the content fingerprints below. This is not live-provider acceptance, release certification, exact-SHA certification or permission to deploy. Reopen for material changes or a finding that invalidates the evidence.

A locally active installation routes ordinary Admin launch to browser-bound online founder identity irrespective of offline credential health. An explicit, permission-gated reconnect is available as a secondary action when Connected. Under the existing rotation lock, an App Store offline callback against a currently active installation is rejected before offline credential acquisition. Fresh installation, confirmed reinstall, authorized reconnect and refresh retain their existing paths and safeguards. GH-979 T1/R55 now require identity-first routing for ambiguous authority and retain the original authorized reconnect credential and unresolved-receipt settlement assertions.

**Evidence reused.** RED: identity integration 42 passed / 4 intended failures; Connections UI 1 passed / 2 intended failures; GH-979 callback suite 47 passed / 2 intended failures. GREEN: disposable launch identity, mocked OAuth/GH-979 and reconnect finalizer suites 3 / 105; subsequent launch-identity suite 1 / 47 including the verified founder handoff followed by authorized reconnect; Connections UI 1 / 32. Backend typecheck and `git diff --check` passed. Both disposable GREEN runs reported `TEST_DB_CLEANUP_OK=zero_orphans_baseline_preserved`. The founder/reconnect test checks founder identity, memberships, installation identity and subscription rows; it does not prove a live Shopify journey. No tests were rerun for this certification checkpoint.

**Mandatory live acceptance outstanding.** Verify (1) identity-only Admin launch across credential states, with offline authority unchanged; (2) missed-uninstall recovery through verified founder authentication and explicit reconnect; (3) confirmed reinstall; and (4) authorized reconnect, including identity, workspace and trial preservation and the applicable downstream sync, billing and webhook effects. No live-provider acceptance is claimed. Exact-SHA CI, release review and deployment authority remain applicable.

**Separate pre-existing acquisition concurrency risks.** A provider request can outlive the 30-second credential lease, and first-install/legacy-bootstrap acquisition lacks an equivalent credential lease across provider HTTP. D05 does not resolve or certify exclusivity for those cases. Their launch disposition is unresolved: this checkpoint neither declares them harmless nor approves deferral beyond launch.

**Help disposition.** The Shopify connection and getting-started articles now describe optional reconnect while Connected and the resulting fresh synchronization. Publication remains tied to the authorized release.

**Preservation.** Before implementation, 56 existing worktree entries were content-fingerprinted; after implementation 54 remained byte-identical, with only the intended integration controller and D05 identity test changed. At this checkpoint, 28 selected GH-1381 and webhook-related entries matched those pre-implementation SHA-256 fingerprints. No GH-1381 or webhook changes were modified.

**D05 changed-file fingerprints.** SHA-256 over file bytes at this checkpoint, excluding this self-referential ledger entry:

- `apps/backend/src/api/integrations/integration.controller.ts` — SHA-256 `0942a0362a7158fe747df5be24ddc0a0f1f35a97e5a9a06aaa221be216531a17`
- `apps/backend/src/services/shopify/shopifyAdminCredentialLifecycle.service.ts` — SHA-256 `1ac8ccd39c112655042684d515d6d17a0ba0bdc3af5d480c9732e8f4b05fffbf`
- `apps/frontend/src/pages/ft2-pages/ShopifyConnectionsSettings.tsx` — SHA-256 `3e7eb323c62e33561c5231d9ef405291552ab87638e4d669e469968d2e861206`
- `tests/integration/shopify-launch-identity-red.test.ts` — SHA-256 `9ae41fa1fbdfc8a264a8ea5034eeadab09eb654f8503c41d68c35e064ce6774b`
- `tests/integration/oauth-callback-provider-mocked.test.ts` — SHA-256 `fe8e6bdc0da2024e3ca07edc056045ff07b93174da52b0a24ff7a86c9eee31d6`
- `tests/unit/ui/settings/ShopifyConnectionsSettings.test.tsx` — SHA-256 `f36b9b3450865d75ff7df1187d425c8733bd349217d5061ce3e355c4c571c17d`
- `apps/marketing/content/help/getting-started/connect-your-shopify-store.mdx` — SHA-256 `daaaaf7d1db09df2d6a85e4e5e161995f908acba0372ff2566b06c861e44db39`
- `apps/marketing/content/help/shopify/shopify-connection.mdx` — SHA-256 `a75082d53a061ad7ba01634f00f2a3d95e6648cc7182cfe3d1173c9b185289e9`

The ledger itself is additionally changed by this checkpoint; its final content fingerprint is reported in the handoff, rather than embedded recursively. No migration, production mutation, staging, commit, push or deployment was performed.


## SF-PERF — Lifecycle and readiness polling: local engineering certification and freeze (2026-12-20)

**Scope and verdict.** Frontend component certification, same-session review route (`SAME_SESSION_VERIFY`, not independent). Owner requested certification and freeze on branch `feat/launch-readiness-l2`, base HEAD `f0377f2f63a6d949039be87fcd0c350b11ffb5ed`; the certified change is uncommitted. Freeze at the content fingerprints below. This is not release, exact-SHA or production certification and grants no deployment authority. Reopen for material changes or a finding that invalidates the evidence.

**Certified behavior.** `LifecycleProvider` runs one lifecycle loop per shop with no overlapping requests, a 10-second request timeout and automatic retry. Recurring FT2 readiness polling and the mount readiness request are removed; readiness is still validated on demand at FT2 confirmation. Polling stops at `FT2_READY` and while the tab is hidden, and nonterminal phases poll 3 seconds after each settled request. Until the backend confirms a phase for the current shop, no lifecycle context is published and the existing `Loader` is shown; later failures keep the last confirmed phase. No backend change: authorization and session enforcement are unchanged.

**Request reductions per visible tab, derived from source and not measured.**

| Phase | Before | After |
|---|---|---|
| FT2 | 40/min | none after hydration |
| FT1, FT0 | 40/min | about 20/min |
| FT_MINUS_ONE | 140/min | about 20/min |
| Hidden tab | polling continued | no recurring requests |

**Evidence reused; no tests were rerun for this checkpoint.** RED: 13 intended failures, 11 passing contracts. GREEN: polling contracts 39/39. Lifecycle folder 137/137 in aggregate: 135 in the folder run; the FT2 restore mock (which served no lifecycle reply; assertion unchanged) and a `TopnavbarContent.billing-usage` 5-second timeout under load passed on rerun. Authenticated shop isolation plus `AhaMomentPage`: 19/19 in each of 16 repeated runs of the two-file command; isolation cases also 8/8 alone and as a whole file. Frontend `tsc`: 17 errors, identical to the pre-change baseline, so no new errors. ESLint on the two source files and `git diff --check` passed.

**Local browser acceptance (owner-attested, 2026-12-20).** Zero lifecycle-related requests after more than 30 seconds; DevTools showed 0 of 51 requests matching; Overview and sidenav navigation were operational. This covers that local journey only. It does not prove the nonterminal phases, hidden-tab behavior, Shopify connection or production.

**Unresolved: intermittent Jest hang.** One run of `App.authenticated-shop-isolation-gh1247-gh1246.test.tsx` spun CPU-bound for about 6.5 minutes in a Jest worker while other heavy checks ran; only that worker was terminated (SIGTERM, no `forceExit`). It did not reproduce in the reruns above. Root cause is not established and a product cause is not ruled out: the suite changes shop identity, where this change now shows the loader instead of the previous screen. Watch this suite in CI with a job timeout; treat a recurrence as a finding that reopens this certification.

**Mandatory post-deployment polling verification (CERT-02).** On the released SHA, in production: an FT2 Overview left open at least 60 seconds sends no recurring `/api/v1/lifecycle` or `/api/v1/lifecycle/ft2/readiness` requests; hiding and returning to the tab starts none; no lifecycle error loop appears.

**Live acceptance outstanding.** (1) FT_MINUS_ONE and FT0/FT1 tabs poll about every 3 seconds and stop while hidden; (2) Shopify connection advances through the sync screen to the next phase; (3) FT1 confirmation reaches FT2 and polling then stops.

**Known limits.** First-transition detection may take up to 3 seconds. If the backend is unreachable at first load, only the progress bar is shown, without a message, while retries continue. A tab left hidden long enough may require sign-in again.

**Help impact assessment.** No Help change. A keyword search of the Help content found no article describing lifecycle or readiness polling. The connection, sync-screen and sign-in guidance concerns flows whose steps are unchanged (connection status has its own refresh). This rests on source and search, not on the outstanding live connection acceptance; reassess if that finds different behavior.

**SF-PERF file fingerprints (SHA-256 of file bytes).**

- `apps/frontend/src/lifecycle/LifecycleProvider.tsx` — `a1eef81cb62fab9b7fa5320cc95fa3fd841d6a27cdbf81fbb76ae1eb0a758f25`
- `apps/frontend/src/lifecycle/ShopLifecycleContext.ts` — `0d1700b3ed93a454ca88149070844f832dc312a43ce471d60cffcbe68097c4da`
- `tests/unit/ui/lifecycle/LifecycleProvider.polling-contract.test.tsx` — `5532d802b9b0b77e5f215d03f02e399f8ce0a070d0498b844e07ce7c8598eed8`
- `tests/unit/ui/lifecycle/LifecycleProvider.ft2-restore.test.tsx` — `0f73043b00ea33b6a0b1b8d46775e431a41226ddb0d99e72db28a8f4475f6b49`

No staging, commit, push, migration, production mutation or deployment was performed.


## Continue with Shopify — local engineering certification and freeze (2026-12-20)

**Scope and verdict.** Owner requested local engineering certification and freeze on `feat/launch-readiness-l2`, base HEAD `f0377f2f63a6d949039be87fcd0c350b11ffb5ed`. The uncommitted login action is certified locally at the file fingerprints below. This is not exact-SHA certification, production acceptance, a waiver of submission requirements, or deployment authorization. Reopen for material changes or evidence invalidating this checkpoint.

**Behavior and evidence reused.** The login page offers an accessible, deliberately activated Continue with Shopify link to `https://admin.shopify.com/apps/lasyncro` in the same tab, using the existing login slot and Shopify icon. Credential sign-in and existing session routing remain in place; no automatic Shopify redirect or custom OAuth flow was added. Targeted contracts passed 2/2; neighboring contracts passed 22/22; component ESLint and `git diff --check` passed. The frontend typecheck reported the 17-error baseline, with no error in the changed component. No tests were rerun for this checkpoint.

**Owner-attested local observations.** Desktop visual layout and scroll-free presentation, same-tab Shopify navigation, fresh Shopify authentication, and founder profile presentation passed. The observed Shopify route required no separate LaSyncro credentials. The resulting new local workspace was explained by Shopify selecting a different store from the established acceptance fixture; the audit did not establish a duplicate-workspace regression. These observations do not establish multiple-store selection, installation consent, or production preservation.

**Owner-verified Shopify configuration.** Active version `smb-a74b4d04-orders-updated`; application URL points to production; production and localhost callback URLs are allowlisted; webhook destinations point to production. Reconcile removal of the localhost callback and any development preview override before live acceptance. Retain GH-1379: acceptance and production have shared Shopify app identity and credential authority, with a demonstrated historical cross-environment credential risk. Discontinue localhost live Shopify OAuth testing.

**Mandatory release obligations.** Verify production credential health; verify existing workspace, founder, subscription, onboarding and offline credential preservation; verify selection among multiple eligible stores; verify explicit installation consent for uninstalled stores; and verify the 14-day Growth trial and Shopify billing reconciliation, including expiry to the approved Basic tier. The owner approves production-dependent acceptance after consolidated deployment and routing reconciliation, subject to existing provider, inventory-write, release, exact-SHA and submission boundaries. This does not mark those obligations passed or waive submission requirements.

**Help impact.** The sign-in article now documents the login-page Continue with Shopify action, Shopify authentication when prompted, and the existing owner/team sign-in distinction. Help publication remains tied to the authorized release.

**Frozen file fingerprints (SHA-256).**

- `apps/frontend/src/pages/authentication/OAuthButtons.tsx` — `985d4ac0cab559572fa279a5ed989791b4eb7e8be1cfea2fd6567ddb8c840b99`
- `tests/unit/ui/auth/ShopifyContinue.contract.test.tsx` — `848c4f2ab9a4370ac5020255281d67ec7fd2719675f62259bf1b173e6d113202`
- `apps/marketing/content/help/getting-started/sign-in.mdx` — `944e27e4b7360b79674e70b7e990137ad0f82cc2678dc076f66b7ed970191eb2`

The ledger is append-only at this checkpoint; its final fingerprint is reported separately to avoid self-reference. No product implementation, provider change, staging, commit, push or deployment was performed during this checkpoint.


## SF-L2-CONNECTION-PRIVACY-UX-001 F1 — Post-erasure reinstall integrity: engineering certification and freeze (2026-12-20)

**Scope and verdict.** HIGH-risk component (authentication, tenant authority, privacy fences), review route `SAME_SESSION_VERIFY`, not independent. Owner accepted IMPLEMENT & VERIFY and CORRECTION & RE-VERIFY and requested certification and freeze on `feat/launch-readiness-l2`, base HEAD `f0377f2f63a6d949039be87fcd0c350b11ffb5ed`; the certified change is uncommitted. **This certifies F1 engineering only. It is not privacy-compliance certification, release readiness, exact-SHA certification, live-provider acceptance or deployment authority.** Reopen for material changes or a finding that invalidates the evidence.

**Certified behavior.** After a shop erasure, a signed App Store entry rebuilds a fresh workspace in stages: (S1) an inert placeholder user with no membership, only to bind OAuth state; (S2) the offline callback accepts it only for that exact state, then runs the existing reconnect finalizer, which starts a new installation period; (S3) the non-personal baseline in one transaction, with no trial (`starter`/`canceled`) and the retained shop name and timezone reset; (S4) owner membership and founder binding in one transaction, only after Shopify verifies a non-collaborator account owner with a verified email. Password forgot and reset refuse every ghost address. No migration, fence, function or trigger changed. No erased row is restored.

**Binding conditions.**

| Condition | Evidence |
|---|---|
| BC1 — synchronization readiness and retryability | The sync claim is refused while the baseline is missing (`BASELINE_PENDING`); the intent stays `PENDING` and unconsumed. F1 drives the existing dispatcher: the same intent is republished and one sync cycle starts after provisioning. Only the backoff clock was advanced. |
| BC2 — no merchant authority before founder verification | No membership or founder binding exists before S4 (B3, D1, E1–E4). The placeholder cannot log in or recover a password. Staff and collaborators get no membership, binding or session. |
| BC3 — no destructive authority from unsigned webhook headers or elapsed time alone | F1 adds no destructive path and no use of webhook headers. The existing shop/redact gate is unchanged (B7). C2 remains open. |

**Evidence reused; no tests were run for this checkpoint.** Disposable PostgreSQL, mocked Shopify.
- RED before implementation: 10 failed / 3 passed (13); after adding recovery, ghost and sync cases, 16 failed / 3 passed (19).
- F1 contract: 19 of 20 pass. A2 fails intentionally (L2.9).
- Final targeted run, seven suites together: 160 passed, 2 failed (A2 and C1, both intentional), covering F1, C1, GH-979 disconnect, connection state, reconnect executor, durable sync dispatch and order-update recovery.
- Earlier 38-file neighbor run, taken before the correction round's test-only changes: 484 passed, 6 failed, plus 3 files that did not load. Failures are A2, C1, the baseline failures below, and three order-dependent cases that pass in isolation.
- Sync-worker unit suites: 29/29 under plain Jest with a mocked database.
- Backend TypeScript (application and migrations configs, no emit) and `git diff --check` on tracked files passed. There is no backend lint script or ESLint configuration, so no lint ran.
- A C1-suite contamination of GH-979 (a retained pending uninstall check) was reproduced and fixed in the F1 harness teardown.

**Effect on the D05 freeze.** F1 changes `integration.controller.ts`, one of D05's fingerprinted files, so D05's fingerprint for that file is superseded by the one below. The launch-identity and mocked OAuth callback suites passed in the 38-file run. D05's other fingerprinted credential lifecycle service and its two named test files were not changed by F1.

**Retained obligations — none is closed by this certification.**
- **C1 — Admin uninstall privacy authority (release blocker).** An uninstall from Shopify admin does not fence the shop, so shop/redact ends `SHOP_AUTHORITY_NOT_FENCED` and erases nothing. RED: `tests/integration/shopify/admin-uninstall-privacy-authority.test.ts`.
- **C2 — Subsequent erasure authority (release blocker).** A shop/redact body identical to an earlier period's is held as `PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS` with no completion path. F1 makes a second erasure reachable. Source-derived, not tested.
- **L2.9.** A2 (remaining trial across reinstall before erasure); post-erasure trial eligibility; billing reconciliation after provisioning recovery (if the callback fails at S3, its reconciliation is skipped and the shop starts `starter`/`canceled`; the later path is unverified).
- **Existing baseline failures, also without F1:** `shopify-install-retry-d08` R6; `auth-shop-membership.invariants`, `login-membership-invariants` and `login-resets-stale-session` do not load (`server.ts` `import.meta`). Separately, GH-979 C, CR-2 and T3-A have failed only in large shared-database runs.
- **Mandatory live Shopify acceptance:** online grant roles; staff completion of the offline grant; shop/redact timing; reinstall after erasure end to end; per-shop webhook re-registration after an S3 failure.
- **Mock limitations:** provider responses are doubled; in the webhook-window test the provider read fails first, so the unknown-order refusal is from source; redelivery timing (about 5 minutes) was not observed.
- **Residual risks:** a retained shared account at a shop's ghost address makes provisioning fail closed and needs support; a staff install can reactivate the installation and start a sync into a shop with no owner; a shop repaired after an S3 failure shows its domain as its name until a later reconnect.

**Help disposition.** No Help article changed here. Merchant-facing updates for F1 are assigned to the already ratified consolidated F7 closure and publish with the authorized release.

**F1 file fingerprints (SHA-256 of file bytes).** `integration.controller.ts` and `shopifyFounderAuthentication.service.ts` also carry earlier uncommitted work.

- `apps/backend/src/services/shopify/shopifyPostErasureReinstall.service.ts` — `2413634a8673f5a51ea32f0de5e92b6606e4001ac203579c992e8d4cdc28d002`
- `apps/backend/src/api/integrations/integration.controller.ts` — `d2fdf09f035bb67f11717ebb422174f525d4793cf6808b3671cba95a76a3f59a`
- `apps/backend/src/services/shopify/shopifyFounderAuthentication.service.ts` — `8e8829249413e234faccd3f7c8c1eb9f7ffb3d920412706c59fd851d9a65d5b4`
- `apps/backend/src/services/shopify/shopifyIntegrationStatus.service.ts` — `7479a85f3d1bfbd1167bcf3747e2aef4ae2231ed07ea3ebbf3ee6bfb7786e225`
- `apps/backend/src/api/auth/auth.controller.ts` — `e4213f7acc225e6b0261c57537bc01ed3919aa4892dc277353e397354a78b378`
- `tests/integration/shopify/post-erasure-reinstall.test.ts` — `ac6c637e91d0ecdbf4d16616fb29c3c48ef1d3eecf896fa699bf2cc92cc8bbac`
- `tests/integration/shopify/reinstall-harness.ts` — `31cc988cade862108f20bdbbb3746a0f43b8372baf4dd44c66f69d56b7f435c3`
- `tests/integration/shopify/admin-uninstall-privacy-authority.test.ts` — `9321e409464004c02e243cc25ac5232ae1ad537291b60f7616c31b32389807d1`


## C1 — Reversible hold: engineering certification and freeze (2026-12-20)

**Scope and verdict.** HIGH-risk component.
Engineering certification only, based on existing
implementation and correction evidence; not independent
certification, production acceptance or release authority.
Freeze the reversible hold at the fingerprints below.

**Certified behavior.** Durable uninstall holds serialize
against guarded synchronization claims, applies, credential
refresh and settlement. Product webhook redelivery remains
retryable and idempotent. Valid live-authority settlement
recovers interrupted synchronization and fences stale intents.
GH-979 ORDER_UNPROVEN recovery is preserved.

**Evidence reused.** Seven accepted RED failures resolved;
122/122 implementation checks, 11/11 serialization checks,
74/74 GH-979 checks, 5/5 focused correction checks and
171/171 neighboring checks passed. F1/D05 targeted
re-verification passed 149/150, with the existing L2.9
trial-policy RED retained. Backend TypeScript, diff integrity
and disposable database cleanup passed.
Counts overlap and are not additive.

**Retained obligations and limitations.**
- C1 Admin-uninstall/privacy authority remains release-blocking.
- Manual product replay remains uncertified.
- C2 subsequent erasure authority remains open.
- L2.9 trial-policy RED remains open.
- Earlier executor session-count failure did not recur;
  its original cause remains unestablished.
- Production memory headroom, starvation and live-provider
  acceptance remain unverified.
- Existing credential acquisition concurrency risks remain open.
- F1/D05 affected fingerprints are superseded by this checkpoint;
  unchanged evidence remains reusable.
- Merchant-facing Help reconciliation remains assigned to F7.

**Evidence references.**

- `docs/evidence/launch-readiness/l2/c1-hold-implementation-blocker.md` — `66784674c7ae4d08a04ce61a2131eac00da15d7e17887b5afbb61ac31d761692`
- `docs/evidence/launch-readiness/l2/c1-serialization-regression-red.md` — `c9b5ca42d1979cece4c1a851695f9f7af049876817a641d410d2e623730be08a`
- `docs/evidence/launch-readiness/l2/c1-hold-implement-verify.md` — `e0ba5c7c37f55d536148431f3195b697cfa8d9f35883875600c2005d01798eb9`
- `docs/evidence/launch-readiness/l2/c1-hold-correction-reverify.md` — `9f3f04caba0fccca2d79e16094da7066df84f5fa17845a4c8fd7869747e36063`

**Final content fingerprints (SHA-256).**

- `apps/backend/src/api/shopify/handlers/appUninstalled.handler.ts` — `345086708414f861f6e6e73e9ba48021d7ecd28dad9cee27a68e7e728dea133a`
- `apps/backend/src/api/shopify/handlers/handleOrderUpdated.ts` — `b38fae7f76edf80d245a1c29171e404ec3a6c0eb6a4bea6228f14a81796ddb4d`
- `apps/backend/src/api/shopify/shopifyUninstallIngress.ts` — `0e9f0a1ea67ba655cf0e2ced491ed0e194b7ef08f3e8a2cd514a6b08dc75c7fb`
- `apps/backend/src/api/webhooks/webhookRouter.ts` — `90c5845b03c34ef64616eb515698a1e3996b3dcce7db58bceb5c00f00854da77`
- `apps/backend/src/services/inventory/seedShopifyOpeningBalances.ts` — `75dd9ca2dd2c009eb35918db3f0b7107bd10ef3a46a0805d8836f97b8b7e55dd`
- `apps/backend/src/services/shopify.service.ts` — `71d6ba142d0c93164fcab5432423adc490b7f89174e40424ed8a7966e8699797`
- `apps/backend/src/services/shopify/orderUpdateReceipt.service.ts` — `c9fec480ce62492813c8c74a0550888bf14e25902360175ab34c6e54c8785ebb`
- `apps/backend/src/services/shopify/shopifyAdminCredentialConsumer.service.ts` — `905c9640a8a92f1c1f981c2aacb3b6d90888c4502e58cf91d5d9a117737093fa`
- `apps/backend/src/services/shopify/shopifyAdminCredentialLifecycle.service.ts` — `02b61b50718b9df356de4f770956115638ee4a9e9e682666a4c4dea3790ddac5`
- `apps/backend/src/services/shopify/shopifyAppDisconnect.service.ts` — `6c02ece794b65404321dec7998f9b68dfe16790dea869e0f9dbcaeb869cc7993`
- `apps/backend/src/services/shopify/shopifyIntegrationStatus.service.ts` — `dbcf965b5a48c6cdb2bcbbf16a217f0ae96acffb051a85dff9ef06bf560d04e1`
- `apps/backend/src/services/shopify/shopifyProductReconciliation.service.ts` — `ac5322c1b78a734f8071b040d45786041f49f9eb3d86db1c9a7b98004176a8ec`
- `apps/backend/src/services/shopify/shopifyRefundBackfill.service.ts` — `5826b8637a8ae3a9b1ce65ae7c9bd26f71857141b503f60e8c1324d39c11a9e2`
- `apps/backend/src/services/shopify/shopifyUninstallVerification.repository.ts` — `632d7d7c00fa1d0fad53fa5537dba63413f4f1d60e7c627898c4c9086ea88a32`
- `apps/backend/src/sync.worker.ts` — `38e24a878a5091743f3a612a2388f9d5fc24b5afeb2ef27aaa7600f9192edaeb`
- `tests/integration/lifecycle/c1-executor-session-scope.test.ts` — `7f068c4db4bfb8320dc14a6a4a161df60beaf04b93e2a1998ca1393c783a41ba`
- `tests/integration/shopify/c1-correction-regression.test.ts` — `ab89ef24fcce4dc74bed677b9187d9c6fac7616bba0a4d47e3781eb7b596fbd3`
- `tests/integration/shopify/c1-shop-row-serialization.test.ts` — `625824892bd449ee310217ff1c95ed486e4fef1283c201a1b39f557d21287fd2`
- `tests/integration/shopify/c1-uninstall-hold-regression.test.ts` — `dd1b0f6e9caff219b5ece0d574be69fb8286b28db49cdbf736b848a207c1e81b`
- `tests/integration/shopify/gh979-shopify-disconnect.test.ts` — `8c15fb9e14f2ef1d706e3924e9565436920c9c7ae6e92ed5719cffb17d295f09`

No tests rerun for certification. No product changes, migration, staging, commit, push or deployment.

## C1/C2 — Uninstall authority and erasure interlock: implementation evidence, certification pending owner decision (2026-12-20)

**Status:** implemented and locally verified on `f0377f2f6` plus the uncommitted worktree. Not certified:
the migration 0281 repeated-digest rule awaits owner ratification, and no live Shopify call was made.

**Corrected.** (C1.1) The Partner events query named the nonexistent type `EventFilter!`; it is now
`EventFilterInput!`, per Shopify's published 2026-07 schema. History older than 365 days is clamped to
Shopify's maximum range instead of yielding no evidence. (C1.2) Privacy requests escalated before
settlement are requeued with receipt, epoch and deadline preserved; an exhausted uninstall check is
re-armed. (C2.1) Erasure and activation are serialized, and activation is held during an unfinished
erasure. (C2.2) Repeated `shop/redact` rule: see the privacy decision contract.

**RED** (two suites, before implementation): 19 failed, 10 passed of 29. One of the 19 was a fixture
ordering fault, not a product defect. Most serious: a reinstall committed during an erasure lost the live workspace.

**GREEN.**
- 22 neighboring integration suites in one shared database: 429 of 432 passed. The three failures:
  - A2 (L2.9 trial policy): known RED, still open.
  - CR-2 0277 rollback in `gh1101-connection-state`: it counts rejected credentials across the whole
    database, so other suites' rows trip it. Run alone: 20/20.
  - T3-B in `gh1068-t3b-durable-sync-dispatch`: stale assertion predating the C1 `sync.worker.ts` intent
    fence. It now requires the exact intent id. Run alone: 29/29.
- Contracts 257/257; mocked backend units 70/70; UI suites 49/49.
- Backend and migration TypeScript 0 errors; frontend 17 (existing baseline), none in changed files.
- `git diff --check` clean; index empty; every database run reported `zero_orphans_baseline_preserved`.

**Open.**
- Owner ratification of the 0281 rule.
- Live Partner API call, including the "Manage apps" permission, event delay and retention.
- Live Shopify uninstall, redact and reinstall acceptance.
- A later-period redact received before local settlement goes to the operator.
- A redact escalated during an owner Disconnect that stays unresolved past 48 hours is not requeued automatically.
- Escalated residual or exhausted erasures hold reinstall until an operator acts; there is no in-app retry.
- L2.9 trial-policy RED.

These files supersede any earlier fingerprints for the same paths.

**Content fingerprints (SHA-256).**

- `apps/backend/migrations/20270105120000_0281_repeated_shop_erasure_authority.ts` — `fe6f8368442b674d47bb4ba440d816f6ba07344aec7468d92d8f9f333d91cb68`
- `apps/backend/src/api/integrations/integration.controller.ts` — `803bb0a387909a5c3aac746da018e027d18158d41748050eb24a65be636ed2d0`
- `apps/backend/src/api/shopify/shopifyPrivacy.service.ts` — `9dfa788cc337f68b4ac26901ca09ce0228b058208f34536af46aacb5e45c4f08`
- `apps/backend/src/services/shopify/shopifyAdminCredentialLifecycle.service.ts` — `361815758a1330178ef4d0aa306f3876a5fd4794cff2ff64a179dff5e6d30220`
- `apps/backend/src/services/shopify/shopifyBillingReconciliation.service.ts` — `40bc2118e6f04bd8a8fd077430fe16e46989e7993ff96c6eff42d86b462af19d`
- `apps/backend/src/services/shopify/shopifyUninstallVerification.repository.ts` — `2f6dcf9be52b8d12d2bfdd5f04a6427bc9ffcc702b7907462a573a0610bc5d80`
- `apps/frontend/src/components/ConnectionErrorModal.tsx` — `636faa84abbdb3b9d7888817c22ed4ab5560e6ff1ad6e3587eb65871f1cb5d96`
- `apps/frontend/src/pages/authentication/LoginPage.tsx` — `97caef63497441c073da150dfe3731a4968ff788f9f9425a4429df3ef3259a57`
- `docs/blueprints/shopify_privacy_decision_contract.md` — `562dce7cb2ed47ea5e4346aeb732eb2c854792d932533d264f9d0b3a834ce6d2`
- `tests/integration/lifecycle/gh1068-t3b-durable-sync-dispatch.test.ts` — `ff5795cce10411574b244eea51e1725b76c981d99788797655d1a97f65e2c836`
- `tests/integration/shopify/admin-uninstall-privacy-authority.test.ts` — `5203d36b464512777ec33ba7d0bc489758c84b2a187f621579102699008c5781`
- `tests/integration/shopify/c2-erasure-interlock.test.ts` — `3727a541abeaae118675bdc3b8426ed84b0631a83300989f865aaa7c2e37b8f9`
- `tests/unit/ui/auth/LoginPage.test.tsx` — `b8a9f806a7e7c58218b4ab5be7732114e517710f2611d6e2a5b4ecf3a78fc825`
- `tests/unit/ui/settings/ShopifyConnectionsSettings.test.tsx` — `3023ea697f0748b25931618d91f657482fac15064c0cf6867b154bcac7fed731`


## C1/C2 — Engineering certification and freeze (2026-12-20)

**Verdict:** CERTIFIED AND FROZEN for local engineering.
HIGH-risk component; SAME_SESSION_VERIFY, not independent.
Owner explicitly ratified migration 0281 and the reviewed risk
disposition. This is not exact-SHA certification, live Shopify
acceptance, compliance certification or deployment authority.

**Ratified authority contract.**
Repeated shop/redact may proceed only with independently
established current-period uninstall authority, fenced credentials,
the trusted uninstall-based 48-hour boundary and serialized
authority revalidation before deletion. Unsigned headers or
elapsed time alone confer no destructive authority.
Active or newly authorized workspaces remain protected.
Bounded replay ambiguity is accepted only within these conditions.
Conflicting or indistinguishable authority remains fail-closed
and recoverable through the operator workflow.

**Certified scope.**
C1.1 uninstall authority and documented Partner query compatibility;
C1.2 early-redact recovery; C2.1 reinstall/erasure interlock and
merchant-facing activation hold; C2.2 repeated erasure under the
ratified authority rule.

**Evidence reused; no tests rerun.**
- Integration: 429/432, not a fully GREEN combined run.
- A2 trial-policy RED remains assigned to L2.9.
- Migration 0277 rollback: isolated 20/20.
- Corrected T3-B intent assertion: isolated 29/29.
- Contracts: 257/257.
- Mocked backend units: 70/70.
- UI: 49/49.
- Backend and migration TypeScript: zero errors.
- Frontend TypeScript: 17 existing baseline errors.
- Disposable database cleanup and diff integrity: PASS.

Owner accepted the isolated evidence without requiring another
combined integration run.

**Fingerprint reconciliation.**
All 14 implementation fingerprints immediately above were verified
against current file bytes before certification. They supersede
earlier fingerprints for the same paths, including affected
F1, D05 and C1 evidence. Unchanged certified evidence remains
reusable.

**Mandatory outstanding obligations.**
- Live Partner query, permission and provider-history acceptance.
- Live uninstall, redact and reinstall lifecycle acceptance.
- Documented operator recovery for later-period early redact,
  unresolved Disconnect, residual erasure, exhausted retries
  and deadline escalation. Mandatory privacy obligations remain.
- External erasure completion and operator notification.
- L2.9 trial preservation and billing/compliance.
- Previously retained manual replay, credential acquisition
  concurrency, capacity and release obligations remain open.
- Merchant-facing Help reconciliation under F7.
- Exact-SHA integrated release certification, production
  acceptance and administrative closure before submission.

**Scope disposition.**
Rare ambiguous cases may require operator intervention.
Advanced automatic recovery is deferred; safe recovery and
mandatory privacy fulfillment are not waived.

Reopen only for material changes, invalidated evidence or
live acceptance findings.

**Next milestone:** F3 — Privacy request UI.

No product changes, migration execution, staging, commit,
push or deployment performed during certification.

## F3 — Shopify connection privacy request management

### F3 implementation evidence

Baseline HEAD: `f0377f2f63a6d949039be87fcd0c350b11ffb5ed`.

Targeted RED before implementation:
- `tests/unit/ui/settings/ShopifyConnectionsSettings.test.tsx`
- The initial RED run reported the missing accessible Shopify header, privacy tab,
  attention, and expired-request behavior.
- After implementation, the same suite is GREEN: 36/36 passed.

Contract map:
- F3-01: Shopify SettingsCard header is now an accessible button and opens
  `?connection=shopify`.
- F3-02: Overview and Privacy & Data are URL-addressable tabs with refresh and
  browser-navigation-compatible query changes.
- F3-03: The existing merchant owner-only backend endpoints remain authoritative;
  the UI independently presents no write/download action to non-owner sessions.
- F3-04: Privacy request loading is independent of connection actions and does
  not require an active Shopify connection or subscription entitlement.
- F3-05: The contextual dot uses the authoritative privacy request list and is
  shown only for pending, processing, review-required, failed or escalated requests.
- F3-06: Privacy notifications now deep-link to the exact privacy request in
  Settings; notification actions use the existing in-app notification mechanism.
- F3-07: Downloads remain explicitly labeled preliminary review JSON, preserve
  `complete=false`, and do not mark the request completed.
- F3-08: Expired exports are not regenerated in the UI as success; the retry
  endpoint remains authoritative and may return escalation, failure or retry state.
- F3-09: Loading, empty, processing, available, expired, completed, escalated
  and failure states are represented in the existing Settings card.
- F3-10: Privacy query state is identity-keyed; download responses are generation-
  guarded and abort on identity changes, and logout/shop/permission changes cannot
  publish a late download response in the current UI context.
- F3-11: Existing connection, synchronization, OAuth recovery, reconnect and
  disconnect behavior and URLs remain retained.
- F3-12: Existing SettingsModalShell, SettingsCard, theme tokens, buttons,
  responsive layout and return-location behavior remain reused.

Implementation fingerprints:
- `apps/frontend/src/pages/ft2-pages/ShopifyConnectionsSettings.tsx` —
  `bb63d85ddaa4f929e710d88934e7a390ee7bf2a5c338617da28807d383908ada`
- `apps/frontend/src/pages/ft2-pages/ShopSettingsShared.tsx` —
  `da807ef43b1916aeb51ddf683fd61ecc251bf39ec00216d605b148030fab2e24`
- `apps/frontend/src/api/shopSettings.ts` —
  `b842b9894ef4b3cc2fac65f4683dead3dc7f47a0e6042ba8042a9b4519cb1ad6`
- `apps/frontend/src/pages/ft2-pages/AlertsPage.tsx` —
  `1c7aa37aedde6bc081f8e1cbb04390ecaf43646b8dd4a8ebcf9bbb2c0d20598c`
- `apps/backend/src/services/notifications/notificationConditionRegistry.ts` —
  `86188eaeeb269cfb0940748d0ecd8ecffa2219f4e8d485b3206ff94164cc53c6`
- `apps/backend/src/services/notifications/notificationOccurrence.service.ts` —
  `3a4fb7f2c244af6b1fd71ce8d4b233ec8c4fe507b51126431bad4273f0a04661`
- `apps/backend/src/api/shopify/shopifyPrivacy.service.ts` —
  `06d2edc6896e5f1552297d819417fa6978b33f88abe4854b2c4b06af58489413`
- `tests/unit/ui/settings/ShopifyConnectionsSettings.test.tsx` —
  `35fb32d71ef2a3e67cb7fcd72bc87ad7216578cc5875e5843ea424f5d6339afb`

Browser acceptance remains mandatory; no F3 self-certification or F4/L2.9 work
is recorded here.

Browser acceptance status: NOT RUN — `http://localhost:5173` returned
`ERR_CONNECTION_REFUSED`; no local UI session was available. The disposable
database integration command was also rejected before execution by
`DISPOSABLE_TEST_CONTEXT_REJECTED`, so no database mutation or cleanup was performed.


## F3 — Engineering certification and freeze (2026-12-20)

**Verdict:** CERTIFIED AND FROZEN for local engineering.
HIGH-risk component; SAME_SESSION_VERIFY, not independent.
Not exact-SHA certification, live Shopify acceptance,
compliance certification or deployment authority.

**Certified scope:** F3-01 through F3-12, including
request-scoped error feedback, bounded pagination,
notification deep links, preliminary export semantics,
and identity/session-generation isolation for download
and retry responses.

**Evidence reused.**
- Final frontend regressions: 53/53.
- Backend privacy and notification integration: 44/44.
- Connection regressions: 19/19.
- Notification registry: 7/7.
- Prior corrected browser acceptance: PASS.
- Semantic browser acceptance: 9/9.
- Final wording and responsive acceptance: 3/3.
- Owner visual acceptance: PASS.
- Backend TypeScript: PASS at implementation checkpoint.
- Frontend TypeScript: 17 existing baseline diagnostics
  at implementation checkpoint.
- Disposable database cleanup and diff integrity: PASS.

**Final corrections.**
- Ordinary download failure: RED 12/13; corrected.
- Obsolete stale-error assertion repaired with positive controls.
- Invalidated retry failure: RED 14/15; corrected.
- Successful stale retry responses cannot initiate a refetch.
- Final combined frontend verification: 53/53.

**Ratified decisions.**
- D1: preliminary review copy requires support before sharing;
  expired-request action is labeled Request help.
- D2: server request-admission authority remains binding.
  Observed identity/session invalidation suppresses stale
  client publication. Already-authorized server operations
  are not retroactively cancelled.
- Connection-card discoverability polish deferred to GH-1383.

**Evidence limitations.**
Browser acceptance used intercepted synthetic API responses,
not live Shopify or production data. Browser evidence predates
the final error-feedback and retry-isolation corrections,
which were verified by targeted automated regressions.
TypeScript evidence predates those final corrections.

Local browser artifacts:
- /private/tmp/f3-browser-evidence/
- /private/tmp/f3-semantic-evidence/
- /private/tmp/f3-final-evidence/

**Mandatory retained obligations.**
- Integrated production acceptance of owner authorization,
  privacy requests, downloads, retry and identity transitions.
- Secure final privacy-export delivery and operator workflow.
- External erasure and mandatory privacy fulfillment.
- Merchant-facing Help reconciliation under F7.
- Previously retained C1/C2, acquisition concurrency,
  manual replay, capacity and live-provider obligations.
- Exact-SHA release certification and administrative closure.

**Final content fingerprints (SHA-256).**
These supersede earlier fingerprints for the same paths,
including overlapping C1/C2 evidence.

- `apps/frontend/src/pages/ft2-pages/ShopifyConnectionsSettings.tsx` — `ed1e6488c19fdc25deb9ccfdef9ef12d227165d5ab84d2bae29f6d8933190f8c`
- `apps/frontend/src/pages/ft2-pages/ShopSettingsShared.tsx` — `da807ef43b1916aeb51ddf683fd61ecc251bf39ec00216d605b148030fab2e24`
- `apps/frontend/src/api/shopSettings.ts` — `b842b9894ef4b3cc2fac65f4683dead3dc7f47a0e6042ba8042a9b4519cb1ad6`
- `apps/frontend/src/pages/ft2-pages/AlertsPage.tsx` — `1c7aa37aedde6bc081f8e1cbb04390ecaf43646b8dd4a8ebcf9bbb2c0d20598c`
- `apps/backend/src/services/notifications/notificationConditionRegistry.ts` — `86188eaeeb269cfb0940748d0ecd8ecffa2219f4e8d485b3206ff94164cc53c6`
- `apps/backend/src/services/notifications/notificationOccurrence.service.ts` — `3a4fb7f2c244af6b1fd71ce8d4b233ec8c4fe507b51126431bad4273f0a04661`
- `apps/backend/src/api/shopify/shopifyPrivacy.service.ts` — `06d2edc6896e5f1552297d819417fa6978b33f88abe4854b2c4b06af58489413`
- `tests/unit/ui/settings/ShopifyConnectionsSettings.test.tsx` — `75a529f563650ab6c7a911f972ff7ca1ba5876f54098f2c6d933bd13dbe12cab`
- `tests/unit/ui/settings/ShopifyPrivacyCorrection.test.tsx` — `dd7178c63a7558fa7bd79e9eee06636d6292cb13d7bfc387c555f2bffc7d1bd8`

Reopen only for material changes, invalidated evidence
or integrated acceptance findings.

**Next milestone:** F4/L2.9 — Billing and compliance.

No product changes, migration execution, staging, commit,
push or deployment performed during certification.

## F4-A2 — Engineering certification and freeze (2026-12-21)

**Verdict:** CERTIFIED AND FROZEN for local engineering.
HIGH-risk commercial lifecycle component.
Cross-agent audit, owner-approved certification and terminal
source inspection. Final strengthened RED/GREEN evidence
is agent-reported, not independently re-executed.

**Baseline:** feat/launch-readiness-l2
HEAD: f0377f2f63a6d949039be87fcd0c350b11ffb5ed

**Certified scope.**
- Versioned trial-interruption binding in commercial ledger.
- Verified uninstall and legitimate successor installation.
- Original immutable trial deadline.
- Atomic commercial restoration and effective entitlements.
- Paid subscription precedence and fail-closed eligibility.
- Erasure removes interruption evidence.
- F4-D01 deadline evaluation after authoritative lock acquisition.

**Evidence.**
- Original integration verification: 225/225 PASS.
- Commercial architecture contracts: 33/33 PASS.
- Final billing/reinstall suite: 15/15 PASS.
- Strengthened F4-D01 RED: 1 intended failure, 14 PASS.
- Strengthened F4-D01 GREEN: 15/15 PASS.
- RED demonstrated incorrect Growth restoration after expiry.
- GREEN demonstrated Starter/canceled, cleared deadline,
  no WMS access and retained Overview access.
- Backend TypeScript, RLS, diff integrity and disposable
  database zero-orphan cleanup: PASS.
- No redundant full regression rerun.

**Ratified commercial policy.**
- Complimentary 14-day Growth trial on first installation only.
- Original deadline continues running during uninstall.
- Eligible pre-erasure reinstall restores remaining time only.
- No trial restart, extension or post-erasure new trial.
- Expiry returns merchant to the free Basic/Starter tier.
- Paid upgrades require explicit merchant approval through Shopify.
- No new retention mechanism or historical trial reconstruction.

**Compliance and release disposition.**
- Direct Shopify communication deferred to post-launch.
- Assess published official requirements before submission.
- Document unresolved compliance ambiguity without claiming
  confirmed compliance.
- Retain mandatory live provider, billing, privacy, role,
  credential lifecycle and production acceptance obligations.
- Preserve all earlier release and housekeeping obligations.
- Not exact-SHA certification or deployment authorization.

**Final content fingerprints (SHA-256).**
c7645a04748c452b7ec63fce91f35e0b48b9d8cebfd379021919383adf95f703  apps/backend/src/services/shopify/shopifyTrialInterruption.service.ts
4d6a91bca84a5df5671ba6c8ce63afa362597fa30e6405420fbc755d7c2f0bcf  apps/backend/src/services/shopify/applyShopifyBillingState.service.ts
b47b6f7e633f5c885266c54e76f314586eadb0812b8c6fe292a8a3ea63015b6e  apps/backend/src/services/shopify/forceDowngradeToStarter.service.ts
3c1860ec38cf078b3ec6ed2467cd87119cdfed85e897cf8924bda8d0f6cd7365  apps/backend/src/services/billing/subscriptionTransition.service.ts
c8c142fa44a9db71c5e37557d8408113943451abcebf92d46946ff8a57101778  apps/backend/src/api/shopify/handlers/handleAppUninstalled.ts
a52c998d2f31fa598fc600641682221e1b2bf6513cc5e4fc35ace2595607c317  apps/backend/src/api/integrations/integration.controller.ts
ce25945623c80b39193b12c4402f32b21ae5f9d79a4c9cdf7fd9754146a77bd0  tests/integration/shopify/billing-reinstall-contract.test.ts
1dcfc9420c3c7d06fd5d75d1f55522fb3a88c5cf77007008f80c8025e6fc3719  docs/playbooks/monetization_billing_playbook.md

These fingerprints supersede earlier fingerprints for
overlapping paths.

Reopen A2 only for material changes, invalidated evidence
or demonstrated integrated acceptance defects.

**Next:** F4/L2.9 final bounded pricing consistency,
subscription-selection UX and published Shopify compliance audit.
Reuse existing evidence and components. Correct only demonstrated
gaps following owner ratification.

No product changes, migration execution, staging, commit,
push or deployment performed during certification.

## F4 delivery authority decisions D08–D11 — owner ratified

D08 reuses existing notification occurrence persistence and commercial locking if evidence lifetime is sufficient; otherwise the smallest justified persistence evolution requires owner approval. D09 guarantees eligibility at final delivery preflight, accepts the in-flight provider race, and prohibits external provider I/O under commercial locks. D10 specifies best-effort reminder analytics following durable accepted-delivery finalization, without exactly-once infrastructure. D11 respects existing notification preferences, channel gates and quiet hours; expiry feedback remains available through the existing billing UI. These decisions do not certify implementation or RED completion.

## F4-D12 — reminder milestone persistence contract (owner ratified)

Require database-enforced uniqueness per shop, original trial deadline and milestone; retain evidence across user or membership deletion and eligible uninstall/reinstall; erase it during authoritative shop privacy erasure. Existing recipient-specific occurrences and delivery execution remain authoritative. Distinguish recorded, pending, cancelled, failed and accepted outcomes; preserve tenant isolation, RLS, foreign keys, notification contracts, D08–D11 and frozen A2. Schema proposal and behavioral contracts remain subject to review before any migration or implementation. No historical backfill is authorized.

## F4-D12 — approved schema and planning semantics

Owner approved the proposed `notification_trial_milestones` schema, composite tenant foreign key, partial unique index, RLS requirements and guarded rollback. A recorded milestone without a previously planned delivery remains eligible for planning within its original reminder window. Once delivery has been planned, no automatic reissue to another recipient is permitted, including after recipient deletion. Recipient deletion deterministically cancels a pending milestone without overwriting an accepted outcome; accepted outcomes are immutable. The schema-only migration and disposable verification are authorized, without historical backfill or production service implementation.

## F4 disposable runner recovery deviation — owner verified

The owner completed the documented recovery of orphan `synchroflow_test_abg_1t07qj3oh4_b64c34a363e0`: worktree ownership `c6b17d4f7974` and disposable container labels were verified, active connections were zero, DROP DATABASE succeeded, and the post-cleanup inventory returned zero rows. The owner also verified whitespace checks for the untracked migration and regression test. This records owner-reported recovery evidence; it does not certify migration 0282 or consolidated RED.

## F4 backend implementation and disposable verification (2026-12-21)

Implemented deadline-bound D-7/D-3/D-1 notification planning, verified owner
resolution, lifecycle/commercial delivery preflight, claim-fenced milestone
finalization and preference-aware expiry notifications. Reused migration 0282
and existing delivery execution; no historical backfill was performed.

Disposable integration verification: seven suites 75/75 passed; after the
channel-gating correction, four affected suites 66/66 passed; the final F4
behavior suite including observed lock contention and window boundaries passed
21/21. Each run dropped its disposable database and reported
`zero_orphans_baseline_preserved`. Backend no-emit typecheck and whitespace
checks passed. Provider delivery was mocked. This is implementation and local
verification evidence, not certification or release authorization.


## F4/L2.9 — Engineering certification and freeze (2026-12-21)

**Verdict:** CERTIFIED AND FROZEN for local engineering.
SAME_SESSION_VERIFY; not production or exact-SHA certification.

**Baseline:** feat/launch-readiness-l2
HEAD: f0377f2f63a6d949039be87fcd0c350b11ffb5ed

**Certified scope:** Ratified F4 commercial disclosure, trial
reminder persistence and delivery authority, authoritative expiry,
role-aware billing UX, pricing consistency and D02-D12.

**Evidence:**
- Integrated commercial and notification regression: 110/110.
- Neighboring privacy regression: 26/26.
- Notification eligibility contract: 8/8.
- Frontend functional regression: 106 distinct passing tests.
- Final focused frontend rerun: 39/39, overlapping prior evidence.
- Final mocked browser acceptance: 17/17; owner visual approval.
- Earlier F4 reminder, milestone schema, lifecycle and expiry
  authority evidence retained without redundant reruns.
- Backend TypeScript, migration execution, RLS 179 tables,
  disposable database cleanup and diff integrity: PASS.
- Frontend TypeScript: previously accepted 17 baseline errors.
- Existing Jest force-exit warning retained as runner concern.

**Reconciliation:**
- All seven frozen A2 implementation/test fingerprints match.
- A2 playbook fingerprint superseded by attributed D08-D12 additions.
- Notification registry regression extended without weakening
  existing behavioral assertions.
- Existing agreement-query evidence script whitespace corrected.

**D12 clarification:** At most one delivery per milestone per
channel. Previously unplanned channels may be enabled within the
original window for the same recipient. No replacement recipient
or terminal delivery reissue. Email milestone outcomes remain
independent of other channel deliveries.

**Outstanding obligations:**
- Shopify Partner Dashboard pricing and configuration verification.
- Live provider billing and lifecycle acceptance after release.
- Published Shopify compliance ambiguity remains documented;
  no claim of confirmed compliance.
- Preserve all earlier privacy, credential acquisition concurrency,
  release and housekeeping obligations.

**Final content fingerprints (SHA-256):**

98e1de8b15bd8905205a1be6b648bedaa8232188eb1b0d1c758b98b865e11ff5  apps/backend/src/services/trialReminder.service.ts
340349dc96efd3f99ee1a7ee887b202ef0952c89522227b87334043fd3e0f29d  apps/backend/src/services/trial-expiry.service.ts
b011985ac2543d834b4abc596922f1d77881f8f986a9dd7d54edc6a0168001a3  apps/backend/src/services/notifications/notificationConditionRegistry.ts
2b592d7f9bc2d54a41a205b535b9bc953d09ca28c28c96735487b7b5194978ab  apps/backend/src/services/notifications/notificationOccurrence.service.ts
76cd96b2306da1b1575f9d4fe7f948e4de94c91545cd1f0de81b35fdd3c18bfb  apps/backend/src/services/notifications/notificationDeliveryPlanner.service.ts
66e467dcf9dd782a606e2ce0e1ce7c8f49bd6a55b3b7caa43646a553ba514345  apps/backend/src/services/notifications/notificationDeliveryExecution.service.ts
cc179a500ea9ae7477634de512a17e985bff98fe787091911c104468b60f923a  apps/backend/src/api/entitlements/entitlements.controller.ts
d117f26829b3f823f5b54e821ea8b05d5b35f54e200fff915081a6eb86281d35  apps/backend/migrations/20270106120000_0282_notification_trial_milestones.ts
f9e9378500faeff5c7beef54bdb4632ee43d99796efe9bff55b89ddaae2b8fa4  apps/frontend/src/components/PostTrialInterstitial.tsx
6d05475577308b80589cbb36e8319827e816c2a09f72e3109e97f21d8836dbc4  apps/frontend/src/contexts/EntitlementsContext.tsx
5395077b9d7cc11abba9d53a24e13463590ec33acfc1ac53d7d1ba7486c76698  apps/frontend/src/layouts/AppLayout/index.tsx
648442f66181d6ff02eff2e129ee927959b9aee1a2889019985e9a2c758b7a76  apps/frontend/src/layouts/AppLayout/SidenavContent.tsx
7f2a8d314338ff24b0121b7451f93a77e4ae7563a9e4d5674d5119ae3d06e684  apps/marketing/app/pricing/page.tsx
6921dc9b84b06a1031ca671727f30007bd6ccef94bb23f8c5b0eafa5478d75d6  apps/marketing/components/pricing/PricingPlans.tsx
d2fbaf76dd8e7d81e73b631955cebfa8ccd4f1b5d949289beb3636e52559430d  tests/unit/backend/alerts/notification-eligibility-1147.test.ts
026e6883af2ceadff71cc126d7aeef1e30c7add9e13abc32f90e054fbb8e7dff  docs/playbooks/monetization_billing_playbook.md
0f3f11a3beeb391d4a27cc80938b0e6382fdab125a28e609145f5caf2b248bf9  tests/integration/billing/f4-milestone-schema.test.ts
d3cd14ab548bae0e20afe9935193e00c32919b7ef21c2f4c2b98dce569692332  tests/integration/billing/f4-trial-expiry-authority.test.ts
235289e8b7f4b4b4c011035f439b4cdd78cf6bb029b23ee5ea7119212b7da191  tests/integration/billing/f4-trial-reminder-behavior.test.ts
bab7e3e1f8b3a1d5b3473a73c27a7ba0beb4ab2fda153205f4f7e14adbf10497  tests/integration/billing/f4-trial-reminder-red.test.ts
c957bbdf492dee69dc1c4e8259c1515d62f91919768a3fa1a7f123fd1d58b6e8  tests/integration/shopify/f4-milestone-lifecycle.test.ts
8594c5438ab79b40374b1b3340599ecf5c247b4363259749e3554724eb8d45fd  tests/integration/shopify/f4-trial-reminder-shopify.test.ts

Reopen only for material changes, invalidated evidence or
demonstrated integrated acceptance defects.

**Next:** F2/F5/F6/F7 consolidated closure.

No staging, commit, push or deployment performed.

## F6 owner-only Account — partial execution, 2026-12-21

**Status: PARTIAL; F6 is not certified or launch-ready.** The owner-only
Account route and navigation change is implemented locally. The personal
account erasure executor and its required security, data-integrity, retry and
external-obligation evidence remain unimplemented. Support intake remains
open; do not claim fulfillment is available.

The new role/tier Account tests first failed for the six non-owner route
cases and two navigation cases. After implementation, seven affected frontend
suites passed (178 tests). The adapted synthetic browser fixture passed 20/20
scenarios against local Vite with provider calls mocked. Its [fixture](f6-owner-account/acceptance.cjs)
and [results](f6-owner-account/results.json) are retained here; this is not
live provider acceptance. The initial local integration run of
`auth-shop-membership.invariants.test.ts` failed during existing server import
(`Cannot access '_filename' before initialization`) before tests ran; the
disposable database was dropped and cleanup proved. No conclusion about
personal erasure follows from either frontend or browser evidence.

Review route: SAME_SESSION_VERIFY, preliminary implementation evidence only;
no independent review or owner certification is asserted. No production data,
commit, push or deployment was changed.

Follow-up disposable integration run: `scripts/ci/local-integration.sh
 tests/integration/auth/auth-admission-01.db.test.ts` passed 12/12 tests.
It verified existing request-time membership revocation, tenant mismatch and
multi-membership fail-closed behavior; it did not test individual erasure.
The migration RLS gate reported `sf_app` as non-superuser without BYPASSRLS,
and the generated test database was dropped with zero orphan databases.

## F6 personal account erasure — implementation and verification, 2026-12-21

**Status: COMPLETE for the scoped local implementation and verification.** This
closes the fulfillment gap recorded in the historical F6 owner-only Account
entry. Existing 178-case frontend, 20-case provider-mocked browser and 12-case
auth admission evidence was reused.

The support-operated executor in migration 0283 verifies case-bound evidence,
guards workspace ownership and live assignments, removes personal-account
data and sessions, and preserves operational FKs through a non-authenticating
historical actor. Individual account erasure is independent of Shopify shop
redaction. The support runbook governs external closure and backup quarantine.

The bounded RED reached the missing executor in five cases. The final
disposable run passed 44/44 tests across four suites and proved database
cleanup. The older membership suite reproduced its server-import failure
before execution and remains independently red. See the executable commands,
scope and results in [F6 personal erasure evidence](f6-personal-erasure.md).

Review route `SAME_SESSION_VERIFY`. Production activation and per-case
external or backup fulfillment remain owner-operated. No commit, push or
deployment occurred.

### F6 — Final local certification and freeze

- Status: CERTIFIED / FROZEN — owner approved 2026-12-21.
- Review authority: SAME_SESSION_VERIFY.
- Owner-only Account: 178/178 automated, 20/20 browser PASS.
- Authentication admission: 12/12 PASS.
- Personal erasure: 44/44 integration PASS, including seven F6 regressions.
- Backend/migration TypeScript, RLS, whitespace and disposable database cleanup: PASS.
- All three personal-erasure implementation fingerprints independently matched recorded evidence.
- Evidence: f6-personal-erasure.md and f6-owner-account/.
- Legacy membership suite independently failing before test execution; excluded from certification evidence.
- Production execution, external fulfillment and backup restoration remain unverified.
- No independent source-code security audit, exact-SHA release certification or deployment claimed.
- Self-service account deletion remains post-launch under GH-979.
- Reopen only upon material defect, implementation change or evidence invalidation.

### Credential acquisition concurrency — launch risk disposition (2026-12-21)

- Owner-approved residual risk acceptance and post-launch deferral.
- Retained risks: provider requests outliving credential leases, concurrent first-install/legacy-bootstrap acquisition, and stale acquisition intent across lifecycle boundaries.
- Existing D05 identity-first routing, credential fencing, request timeouts and authorized reconnect recovery remain intact.
- Provider-side acquisition exclusivity is not certified.
- Mandatory live lifecycle acceptance remains unchanged.
- Track comprehensive hardening in the existing GitHub backlog.
- Reopen before launch only upon demonstrated material security, data integrity, critical merchant workflow or Shopify compliance failure.
- L2 engineering scope closed; proceed to consolidated release certification.


## L2.10 — Consolidated release CI coverage reconciliation (2026-12-21)

**Status: COMPLETE for this non-release CI-registration scope.** Integrated
release certification and production release remain outstanding. Risk: MEDIUM
(mandatory CI selection/registry maintenance; no product or migration changes).
Review: `SAME_SESSION_VERIFY`; production acceptance level for this delta:
`CI_ONLY`. `WORKFLOW_DOC_UPDATE_REQUIRED: NO` — existing policy and architecture
are unchanged.

**Attribution and preservation.** Branch `feat/launch-readiness-l2`, observed
HEAD `8b9cc8edc0c018d484483422debc50251638e6d4`, with the inherited
106 modified and 52 untracked files. The initial 158 file fingerprints matched
before CI edits. All inherited files other than this intentionally updated
ledger remain byte-identical. No staging, commits, pushes, deployment, builds,
database provisioning or product integration suite execution was performed.
The results below describe the uncommitted release composition, not a
certification of HEAD or a future release SHA.

### Mandatory coverage before and after

| Changed/new suites | Before | After | Execution owner |
|---|---:|---:|---|
| Backend integration | 5/30 | 30/30 | Existing `rls-security` selections via `test:integration` |
| Backend legacy/unit | 1/4 | 4/4 | Existing reconnect, privacy worker and SMB selections |
| Frontend | 17/17 | 17/17 | `release-ui`, complete `frontend` Jest project |
| Total | 23/51 | 51/51 | Required by `release-certification` on the exact release SHA |

`tests/integration/shopify/order-amendment.fixture.ts` and
`tests/integration/shopify/reinstall-harness.ts` are imported helpers, not Jest
suites. Their dependencies are recorded in the existing registry; neither is
selected as an executable suite. New suites ending in `-red.test.ts` remain
active regression suites, not excluded RED artifacts.

Only four existing step bodies changed. The two existing targeted groups
(reconnect and SMB) have synchronized command/source entries. Privacy remains
full-certification-only. Certification inventory and metadata match the live
workflow selections; no new job, selector, target ID or release gate was added.

### Newly mandatory selections (28 suites)

**Reconnect — identity, executor and Team integration:**

- `tests/integration/auth/auth-identity-contract.test.ts`
- `tests/integration/lifecycle/c1-executor-session-scope.test.ts`
- `tests/integration/members/founder-analytics.test.ts`
- `tests/integration/members/member-activity.test.ts`
- `tests/integration/members/member-failure-isolation.test.ts`
- `tests/integration/members/member-seat-commercial-enforcement.test.ts`
- `tests/integration/shopify-launch-identity-red.test.ts`

**Reconnect — DB-free permission/founder regressions:**

- `tests/unit/backend/permissions/permission-labels-1381.test.ts`
- `tests/unit/backend/shopify/founder-profile-presentation.test.ts`

**Reconnect — isolated founder/0280 regression:**

- `tests/integration/founder-profile-http.test.ts`

**SMB — commercial amendments and post-shipment custody:**

- `tests/integration/shopify/order-amendment-commercial-reconciliation.test.ts`
- `tests/integration/shopify/order-amendment-follow-up.test.ts`
- `tests/integration/wms/order-amendment-after-shipment.test.ts`

**Privacy — uninstall, reinstall and personal erasure:**

- `tests/integration/auth/personal-account-erasure-gh979.test.ts`
- `tests/integration/shopify/admin-uninstall-privacy-authority.test.ts`
- `tests/integration/shopify/billing-reinstall-contract.test.ts`
- `tests/integration/shopify/c1-correction-regression.test.ts`
- `tests/integration/shopify/c1-shop-row-serialization.test.ts`
- `tests/integration/shopify/c1-uninstall-hold-regression.test.ts`
- `tests/integration/shopify/post-erasure-reinstall.test.ts`

**Privacy — trial authority/reminder runtime:**

- `tests/integration/billing/f4-trial-expiry-authority.test.ts`
- `tests/integration/billing/f4-trial-reminder-behavior.test.ts`
- `tests/integration/billing/f4-trial-reminder-red.test.ts`
- `tests/integration/shopify/f4-milestone-lifecycle.test.ts`
- `tests/integration/shopify/f4-trial-reminder-shopify.test.ts`

**Privacy — isolated 0281 erasure interlock:**

- `tests/integration/shopify/c2-erasure-interlock.test.ts`

**Privacy — isolated 0282 milestone schema:**

- `tests/integration/billing/f4-milestone-schema.test.ts`

**Privacy worker — DB-free notification eligibility:**

- `tests/unit/backend/alerts/notification-eligibility-1147.test.ts`

The six already registered changed backend suites remain selected once:
`oauth-callback-provider-mocked`, `gh1068-t3b-durable-sync-dispatch`,
`gh979-shopify-disconnect`, `order-update-receipt-recovery`,
`order-updated-webhook-activation` and `shopifyOrderAmendmentPlan`. The 17 changed
frontend suites remain covered by full-project certification, without new
per-suite commands.

### Isolation and preserved gates

- Founder HTTP/0280, C2/0281 and F4 schema/0282 each have a separate harness
  invocation and database. Trial runtime scans have a separate database from
  the uninstall/personal-erasure group and from the pre-existing privacy group.
  The existing privacy invocation is retained unchanged, including isolation
  from suites that recreate earlier privacy functions.
- Migration 0283 remains in the normal empty-database migration chain; its
  restricted support-erasure regression is now mandatory. Existing local
  migration/security evidence is inherited; registration is not new migration
  certification or an assertion of an unexecuted 0283 DOWN round-trip.
- Each integration invocation still uses `with-test-db.js`, restricted `sf_app`,
  separate migration credentials, blocked egress and disposable cleanup.
  Existing cutover, migration round-trip and held-unit database boundaries
  remain unchanged. No normal development database was used.
- All job definitions and step properties outside the four command bodies are
  unchanged. Static/live RLS, OAuth isolation, fresh-install, independent
  cutover, full UI/contracts and exact-SHA release enforcement remain required.
  There are zero duplicate executions among the 51 changed/new suites.
  Independently required existing security contracts are retained even where
  comprehensive contract verification also includes them.

### Verification observed

- `npm run test:config`: PASS; `UNOWNED=0`, `MULTI_OWNED=0`,
  `ROOT_MOBILE_CLAIMS=0`, `MOBILE_OUTSIDE_CLAIMS=0`,
  `TRACKED_WORKSPACE_DIST=0`. Root discovery: 363 integration, 210 legacy,
  115 contract and 481 frontend suites; isolated mobile discovery: 22.
- Seven applicable contract suites: **238/238 tests PASS**, 86.244 seconds:
  `ci-efficiency-1347`, `ci-efficiency-1360`, `ci-impact-selection-rc2`,
  `ci-release-rc3`, `release-gate-1347`, `test-db-safety` and
  `test-network-isolation` (all `.contract.test.ts` under `tests/contract/`).
  Their executable assertions verify exact Jest discovery against every
  certification/targeted registry selection, conservative fallback, fixture
  consumers, isolation and rejection of partial/targeted/wrong-SHA evidence.
- Independent discovery of the four root projects and evaluation of the actual
  workflow patterns: **51/51** changed/new suites covered, **0** gaps,
  **0** changed-suite duplicates, **0** helpers treated as suites. Single-suite
  database selections for 0280/0281/0282 and unchanged gates were also checked.
- `git diff --check`: PASS. Existing applicable CI contracts were sufficient;
  no test assertions or product implementation changed. Already-certified
  integration suites were not rerun merely for registration.

### Certification attribution and retained obligations

Earlier `f0377f2f...` references identify the historical component worktree base;
those local results do not certify the synchronized HEAD or a final release SHA.
Inherit the final D05, polling, Continue with Shopify, F1, C1/C2, F3, F4 and F6
local freezes and the owner's launch-risk dispositions. Later checkpoints
supersede historical pending/blocker statements only within their approved scope:
C1/C2 closed the earlier uninstall/erasure gaps, F4 closed local L2.9 engineering,
and final F6 closed the earlier partial personal-erasure implementation.

F4's final recorded fingerprints match **20/22** current files. Its two shell
fingerprints (`AppLayout/index.tsx`, `AppLayout/SidenavContent.tsx`) predate the
later F6 Account-navigation changes: attribute the current shells to the final
F6 freeze and retained 178-case/20-browser-case evidence, not to F4's older bytes.
This is inherited owner/ledger attribution, not an independent rerun or new
exact-hash F4 shell certification. F6 personal-erasure's three final file hashes
match **3/3**. No previously certified product behavior is reopened by this CI
registration change. The known independently failing legacy membership suite
is still excluded from F6 evidence; this creates no waiver of required red CI.

**Remaining release/closure obligations (not registration blockers):**

- Owner integrates the preserved composition, establishes the final release
  SHA and requests `ci-security.yml` with `suite=certify` on that SHA on `main`.
  The integrated mandatory run must be fully green; no current CI certification
  or authorization to deploy is claimed here.
- Retain live Shopify identity/credential, uninstall/redact/reinstall, billing,
  role and production acceptance obligations, including CR-4/CR-6. Preserve
  the accepted acquisition-concurrency deferral; provider exclusivity is not
  certified. See the latest component freezes for the accepted boundaries.
- Retain [order-amendment provider acceptance](shopify-order-amendment-certification.md),
  including served-version agreements-query acceptance and refund/custom-line
  evidence. Query incompatibility remains a release blocker; no live query was
  executed here. Partner Dashboard pricing/configuration and documented Shopify
  compliance ambiguity also remain outstanding.
- F7/L2.11 still needs final merchant Help reconciliation for the later
  reinstall/privacy, trial and Account changes, followed by coordinated Help
  publication (or an evidence-backed no-change disposition per affected page).
  Existing edited Help and support playbooks are preserved; publication is not
  established by local content edits. This CI delta itself adds no merchant
  behavior or Help requirement.
- Preserve secure privacy-export delivery, support-operated external/backup
  erasure fulfillment, production migrations/runtime acceptance and explicit
  owner deployment authority. Final housekeeping includes issue disposition,
  off-machine evidence preservation and safe worktree retirement. Earlier
  owner-waived browser journeys remain residual risk, not invented PASSes.

**Release-composition result:** CI registration is complete and ready for owner
integration and mandatory exact-SHA certification. The release is not yet
production/submission ready. There are no outstanding blockers within this
bounded registration task.

CI file fingerprints at verification (SHA-256):

- `.github/workflows/ci-security.yml` — `5c31d9933821618974287fd006faca20feec3daf7b94445ea633c5a189ecf912`
- `scripts/ci/db-regression-targets.json` — `16060ba4eeb026c818b0e6c3784a6cb10381730fed1cf123a8cbd68a94b63699`

## L2.10 — CI correction and fail-fast enforcement (2026-12-21)

**Status: COMPLETE for this CI/test-isolation correction.** Risk: LOW–MEDIUM
(test isolation and workflow conditions only; no production source, migration
or database-guard change). Policy recorded as `CI-FAILFAST-01` in
`docs/agent_directives/engineering_workflow.md`. PR #1386, base HEAD `5f0bf5d3a`.

**Evidence (CI run 50832423693).** The GH-1068 reconnect executor step failed in
its first command: `founder-profile-presentation.test.ts` imported
database-bound modules unmocked, and backend-core refused the non-disposable
`PGDATABASE=synchroflow_db` (`REFUSING_BACKEND_CORE_NON_DISPOSABLE_TEST_DB`).
The step's integration commands never ran. RLS execution then continued about
31 minutes because 22 steps used `steps.live-rls.outcome == 'success' &&
!cancelled()`.

**Corrections.**
- `tests/unit/backend/shopify/founder-profile-presentation.test.ts`: mocks the
  persistence boundary (`@lasyncro/backend-core/db.js`, the post-erasure
  persistence service). Real `acquireShopifyOnlineIdentity` acquisition and the
  presentation assertions are unchanged; the DB guard is not bypassed.
- `.github/workflows/ci-security.yml`: the 22 steps now use
  `success() && steps.live-rls.outcome == 'success'`. Restore-network
  (`always()`), measurement and the fail-closed gate/certification jobs are
  untouched.
- `tests/contract/ci-efficiency-1347.contract.test.ts`: the inventory assertion
  uses the new condition; a new contract asserts exactly 22 fail-fast steps, no
  other conditional step after `live-rls` except `Restore runner network`
  (`always()`), no `continue-on-error`, no `outcome … && !cancelled()` in any
  workflow, unconditional measurement, and fail-closed gate/certification.

**Workflow audit.** `ci-ui-modules.yml`, `fly-deploy.yml` and
`migration-principal-diagnostic.yml` contain no `!cancelled()`, `always()`,
`continue-on-error` or outcome-continuation conditions; the cutover and
targeted jobs in `ci-security.yml` use default `success()`. No other workflow
modified.

**Verification.**
- Founder unit step under CI env (`PGDATABASE=synchroflow_db`): RED before
  (suite failed with the refusal), GREEN after (2 suites, 2 tests, ~0.8 s).
- Contract `ci-efficiency-1347`: RED against the original workflow (2 failed),
  GREEN after (8 tests). With 1360, rc3, network-isolation, select-db-targets
  and impact-selection contracts: 6 suites, 225 tests passed.
- Previously unexecuted GH-1068 integration command via the existing disposable
  runner (`scripts/ci/local-integration.sh`): 14 suites, 215 tests passed,
  95 s total (migration 21.6 s, tests 58.1 s, cleanup 0.26 s).
- `founder-profile-http.test.ts`: 12 tests passed, 29 s total.
- Disposable databases dropped (`TEST_DB_DROPPED`); no `synchroflow_test_*`
  database remained on the disposable cluster.

CI file fingerprints (SHA-256, supersede the registration entry above):

- `.github/workflows/ci-security.yml` — `8a7a3fa1433eaf9f25c122b5b20b428a95ebdf47677db0d270c181a8398c4f40`
- `scripts/ci/db-regression-targets.json` — `16060ba4eeb026c818b0e6c3784a6cb10381730fed1cf123a8cbd68a94b63699` (unchanged)

Not verified here: a fresh GitHub Actions run (nothing committed or pushed).

## L2.10 — Release A: commercial contract reconciliation (2026-12-21)

Base HEAD `1b00a6e83911453b70479bb0b152997b1308ad44`; uncommitted. Run `50843505036` (RLS, opening cutover, development) already passed; `50843504923` (UI modules) failed on the two contracts below.

**A — surface parity.** Root cause: the contract still pinned the pre-F4 public copy. Public Basic is the internal `starter` identifier (unchanged); marketing allowance wording changed; the post-trial dialog is no longer a plan comparison. Pricing is now asserted against canonical `PLAN_LIMITS`, `PLAN_PRICING_CENTS` and `PLAN_PROCESSED_ORDER_OVERAGE_CENTS` (price, finite allowance, overage, seats, locations, history, owner-only Basic). The post-trial plan-comparison assertions were replaced by the existing behavioral suite `tests/unit/ui/layouts/PostTrialInterstitial.test.tsx` (7/7); only the no-unlimited / no-priority-support negatives remain.

**B — warehouse bootstrap boundary.** Audit: all three callers of `ensurePostErasureBaseline` (`runPostErasureBaseline`, the install controller repair path, `claimPostErasureOwnership` via `authenticateShopifyFounder`) run under the per-domain `pg_advisory_xact_lock` at READ COMMITTED; the DB already enforces `warehouses_one_default_per_shop_idx`, `(shop_id,name)` and `(shop_id,root_location_code)` uniqueness and the erased-period write fence (`PRIVACY_SHOP_ERASED`); F1 E2/E3/B4 already prove atomicity, repair and concurrent idempotency. Genuinely missing: (1) the function did not itself enforce erased+unclaimed eligibility; (2) a pre-existing non-default warehouse or location was not refused, so a second warehouse could exceed the starter limit of 1. Both added to the service (no new quota mechanism). The contract exception lists the service only while its guards are present (single insert, eligibility, inconsistency, active-installation, default-only); a mutation removing `POST_ERASURE_BASELINE_INCONSISTENT` made the contract fail.

**RED/GREEN.** `post-erasure-reinstall.test.ts` H1 (stray warehouse became a second warehouse: 2 warehouses) and H3 (non-eligible shop resolved) failed before the change; H2 and H4 are guards passing before and after. After: 27/27. Contracts: parity 19/19, seat-location 6/6, all `tests/contract/commercial-*` 16 suites / 487 tests. Backend `tsc --noEmit` 0 errors. Disposable-DB run of 7 shopify reinstall/erasure suites: 92/92, `TEST_DB_CLEANUP_OK`. `git diff --check` clean.

Fingerprints (SHA-256):
- `apps/backend/src/services/shopify/shopifyPostErasureReinstall.service.ts` — `4d89ccc88c1b76d3ca631b315af28a411ea87cd1e439a0916b6ce2375162f21b` (supersedes the F1 entry)
- `tests/contract/commercial-surface-parity.contract.test.ts` — `b386b4ec56ccfa5bdbb3afdc2527f0182f2eb21e5e3a08e40be29a0a059a3790`
- `tests/contract/commercial-seat-location-boundary.contract.test.ts` — `ad8cfadc03e538a59e94c3d07ed37b3744298ea5640f121958a5fd7bb7bea3c7`
- `tests/integration/shopify/post-erasure-reinstall.test.ts` — `fb76fe99e53fff64d7073c8300bfec68a1037f7833dd6165c7e6867e7726e5d7`

Not verified: a fresh GitHub Actions run (nothing committed or pushed); frontend typecheck not rerun (no frontend source changed).

## L2-D — Production commercial acceptance and obligation reconciliation (2026-12-22)

**Status: D1–D3 recorded; L2 production acceptance remains open.** No source,
subscription, charge, usage or deployment change. The only merchant-state change
was the shop 64 Owner's email preference. Certified suites were not rerun.
Baseline: HEAD `891f079a4`; both production machines carry image label
`GH_SHA=b87cb39546d488698c4678ea6191bedaf48c6c68` (Fly v886), with the same tree
as HEAD. Exact-SHA CI runs 50864789865, 50864789921 and 50867736802 and deploy
50876184740 succeeded. Tenant reads used `sf_app` in READ ONLY transactions.

### D1–D3 evidence

| Check | Accepted | Not established |
|---|---|---|
| D1 Plans and meter | Handles `starter`/`core`/`growth`/`scale`; Core $99, Growth $249, Scale $599; 0 Shopify trial days on paid plans; redirect `/settings/billing`; meter `shipped-order` equals the production setting; flat rate $0.08/$0.06/$0.04 with no Shopify-side allowance | **Overage delivery.** Over-allowance units are recorded by source design, but the dispatcher that sends them does not run in production (Release B D4) |
| D2 Billing navigation | Owner reached the hosted plan page for the correct store with all four plans and left without selecting; subscription row unchanged | Approval, return, change, cancellation |
| D3 Reminder | **Eligibility only.** Growth/trialing, deadline `2027-01-02 16:28:34.591Z` unchanged, one eligible Owner address, email enabled and persisted, no premature milestone or email. The trial and email workers are started by the production server process | **Delivery.** No production email has been observed for shop 64 |

D1 correction: the first GH-1065 record describes the outbox as sending overage
units. That is the source design, not production behavior. An owner-authorized
aggregate read on 2026-12-22 found no overage event in any shop, so no charge has
been missed.

Listing display name `Extra orders` is saved in the draft listing; the hosted
page still shows `shipped_order`. "Add Payment Method" (#1175) and "Everything in
Starter" remain copy findings.

### Reconciliation of retained obligations

B1–B3 and the background audit were read-only production sessions on 2026-12-21
and 2026-12-22 that had not been recorded here. Session evidence is reused.

| Obligation | Production evidence | Disposition |
|---|---|---|
| Uninstall authority; live Partner query and permission (C1) | B1: receipt 535 verified 20:00:08Z; Partner uninstall confirmed and access fenced 20:05:09Z on attempt 2; data retained | Satisfied. Provider-history retention limits not measured |
| Reinstall and trial restoration (D05-3, F4-A2) | B2: same workspace, installation 84 epoch 0 → 1, credential generation 33 → 34, transition 130 restores the original deadline; no duplicate records found | Satisfied. Owner confirmation that Shopify showed a consent screen is outstanding |
| Authorized reconnect (D05-4) | B3: generation 34 → 35, one sync intent, data and trial unchanged, 13/13 webhooks | Satisfied |
| Identity-only Admin launch (D05-1) | Both installed-store sign-in journeys passed; a later Owner launch left generation 35 unchanged | Satisfied for a healthy credential. Unhealthy states: automated evidence only |
| Missed-uninstall recovery (D05-2); rejected-credential recovery (CR-2) | None live. Certified suites, plus the B3 reconnect route | **Not passed.** Needs owner disposition: a live run would require losing a webhook or tampering with a credential |
| CR-4 callback reaches billing, webhooks and founder sign-in | Partner settings present; B2 and B3 completed all applicable stages | Satisfied for production; owner acceptance pending |
| CR-6 separate app identity | Localhost live OAuth discontinued; no production credential rejection on shop 64. `shopify.app.toml` still lists the localhost callback; the active Shopify version also allows it (checked 2026-12-22) | **Not satisfied** (GH-1379). Needs owner disposition |
| Webhook delivery (L2.4) | Uninstall delivery proven across B1. Earlier shop 64 order events were processed before v886. Shopify reports 63 failures on 2026-12-20; D6 rejects every `orders/fulfilled`, a probable but unproven cause | **Partial.** Order delivery on v886 and D1/D2/D6 outstanding |
| Order-amendment provider acceptance | Run 2026-12-22, see next section | **Failed on order editing; refunds blocked** |
| Live erasure and post-erasure reinstall (C2, F1) | None. Shop 64 has no privacy request and was reinstalled before 48 hours | **Outstanding** |
| Team access C1–C7 | GH-1381 record, 2026-12-22 | Passed |
| C8 non-owner Shopify staff denied live | None | **Not passed; deferred to L4** |
| Selection among several eligible stores | None recorded | Outstanding |

Release B scope approved by the owner, not started: D1 false registration
failure, D2 registration recovery not running, D4 overage delivery not running,
D5 false stall warning, D6 `orders/fulfilled` rejected, **AMD-1** webhook
line-ID format (GH-1387) and **AMD-2** stale order totals and payment status
(GH-1388). AMD-1 and AMD-2 are separate launch-blocking defects; both correction
scopes were approved and frozen on 2026-12-22 until Release B execution. These
audit identifiers are distinct from the L2-D checks D1–D3 above.

### Shortest acceptance sequence

Times are UTC. Steps 1, 5 and 7 each need explicit owner authorization.

| # | When | Check | Pass condition |
|---|---|---|---|
| 1 | Now | One test order on shop 64 with a stocked line and a custom line; edit it, then make one line refund and one amount-only refund. **Do not fulfil it:** D6 would fail and may cost the subscription | Order webhooks process on v886; agreements query accepted; refund identifiers and quantities match; custom-line and address shapes confirmed; credential stays ACTIVE; no overage event |
| 2 | Now | Owner dispositions: CR-4 acceptance, CR-6, unhealthy-credential and missed-uninstall evidence, consent-screen confirmation | Recorded as accepted, waived or required; a waiver is not a PASS |
| 3 | After 2026-12-23 20:05:09 | Shop 64 privacy re-read, 48 hours after uninstall enforcement | Data intact, installation epoch 1 active, credential ACTIVE, no erasure; any late `shop/redact` escalated, not executed |
| 4 | 2026-12-26 16:28:34 to 12-27 16:28:34 | 7-day reminder. Repeat for 3-day (from 12-30 16:28:34) and 1-day (from 2027-01-01 16:28:34) | One milestone and one received email per window, correct date, link opens Billing |
| 5 | Any time; allow more than 48 hours | Live erasure on a disposable store: uninstall, leave uninstalled, then reinstall. The 2026-12-18 uninstall does not provide this evidence: that shop reinstalled within minutes | Real `shop/redact` completes; other shops unaffected; reinstall gives a fresh Basic workspace with no new trial |
| 6 | After 2027-01-02 16:28:34; allow about 6 hours | Shop 64 trial expiry | Basic, no charge, paid access removed, data kept, expiry notice |
| 7 | After step 6 | Paid billing on shop 64: approve Core, change to Growth, cancel; the owner approves each in Shopify | Each change reconciles without a new sign-in; cancellation returns to Basic |
| 8 | After Release B | One fulfilled order; one reconnect; one controlled overage. Repeat the overage backlog count before activation | No failed `orders/fulfilled`; no false registration failure; overage confirmed in Shopify, not only accepted with 202 |
| 9 | L4 | C8 with a non-owner Shopify staff user | Access denied, no session or workspace created |

**Constraint:** approve no plan on shop 64 before step 6. It would end the trial
and remove the remaining reminder and expiry evidence.

Order-amendment obligations 5 and 7 need a fulfilled order and move to step 8.
Closure items stay open: Help publication, published Shopify compliance
ambiguity, private evidence backup, D08 R6, privacy-export delivery and external
erasure workflow, issue reconciliation and worktree retirement.

**Next executable action:** superseded by the order-amendment result below.

## L2 — Order-amendment production acceptance (2026-12-22)

**Status: FAILED on order editing; refund checks NOT RUN.** The owner authorized
one test order, an edit and two refunds on shop 64. The edit exposed a defect
that makes any further change to that order unsafe, so no refund was issued. No
source change, deployment, fulfilment, sync or reconnect.

**Fixture:** Shopify order #1011 (`9816874287368`), sample customer, manually
marked paid (no card charge). Created with 2 x Collection Snowboard: Liquid at
712.45 SEK and one 200.00 SEK custom line; edited from 2 to 3 snowboards. Shopify
emailed an order confirmation to the sample `example.com` address; the edit
notification was switched off.

| Check | Shopify | LaSyncro production | Result |
|---|---|---|---|
| Agreements query, served 2026-04 (obligation 1) | HTTP 200, no errors, order and edit agreements returned | n/a | PASS |
| Order creation | 2 + 1 custom, 1,624.90 | 2 units, total 1,624.90 | PASS |
| Custom line (obligation 4) | `variant_id` null | Not a warehouse line; order marked `PARTIALLY_MAPPED` | PASS |
| Address format (obligation 6) | n/a | All eight stored fields equal the REST payload after the GraphQL edit was applied | PASS for this address |
| Order edit, financial evidence | 2,337.35 | Amendment event 1307: total 2,337.35, snowboards 3 / 2,137.35 | PASS |
| **Order edit, operational lines** | **3 snowboards** | **Two rows for one Shopify line: 2 + 3 = 5 units demanded** | **FAIL** |
| Line refund; amount-only refund (obligations 2, 3) | Not issued | Not run | BLOCKED |
| Fulfilled-order obligations 5, 7 | Not fulfilled | Not run | Pending Release B D6 |

**Defect AMD-1 (launch-blocking by owner decision, GH-1387).** Live `orders/create` webhooks
store the line ID as a bare number (`orders.create.ts`, `li.lineItemId ?? li.id`).
Sync stores `gid://shopify/LineItem/...`. The amendment planner normalizes both,
but the amendment writer matches raw text, finds no row and inserts a second one
(`shopifyOrderAmendment.service.ts`, `existing.get(id)`). Demand for an amended
order is the sum of its lines.

- Observed: numeric row quantity 2, GID row quantity 3, demand 5 against 3 sold.
- Confirmed by running the planner on this state: every later read of the order
  throws `SHOPIFY_AMENDMENT_PLAN_INVALID:INVALID_STORED_LINE`. A refund would
  therefore fail its `orders/updated` delivery, hold the order and retry. Repeated
  failures may also cost the webhook subscription.
- By source inspection, not observed: before any edit or later sync, refund and
  fulfilment line matching also use the GID and would miss a webhook-created line.
- A later sync does not repair #1011: amended orders are skipped. It also does not
  stop other shops' processing.
- Why certification missed it: the amendment fixtures seed GID line IDs, never the
  numeric ID that a live webhook stores.
- Exposure in other shops: see the AMD-1 audit below.

**Inventory and commercial state**

- Shopify: 50 on hand, 3 committed, 47 available (was 50 / 0 / 50).
- LaSyncro: one `sale` movement of -2; the edit adds none, by existing design.
  `inventory_truth`, opening expectations and units are unchanged for every
  variant; no reservations or pick batch.
- `orders.total_price` stays 1,624.90 and `payment_state` stays `paid`, while
  Shopify shows 2,337.35 partially paid. Whether merchants see the old total was
  not checked.
- Trial, subscription and deadline unchanged; 0 overage events; 0 shipped orders.
- Eight of eight webhooks processed. Credential generation 35 -> 36 by normal
  refresh, ACTIVE. No synchronization event.

**Final fixture state:** #1011 is open, unfulfilled and partially paid (712.45 SEK
outstanding), with no refund. LaSyncro still holds the duplicate line. The
`PARTIALLY_MAPPED` exception keeps the order out of warehouse release. Do not
edit, refund, cancel, collect payment on or fulfil it until AMD-1 is fixed.

**Next executable action:** superseded by the AMD-1 audit below.

## L2 — AMD-1 bounded audit (2026-12-22)

**Status: AUDIT COMPLETE; correction not started.** Read-only, against source
`891f079a4`. Issue: GH-1387; no earlier issue owned this defect. #1011 re-read
unchanged after the audit (numeric row 2, GID row 3).

**Method.** Production counts used the normal application role, one tenant at a
time under row-level security, in a read-only transaction, returning aggregates.
It saw 51 shops, matching the earlier all-shop count. Code behavior was checked
by running the current amendment source with stubbed data and no database; the
corrected simulation reproduces the production result (rows 2 and 3).

| Population | Count |
|---|---|
| Lines stored with a numeric ID | 20 of 322, on 17 of 259 orders, in 3 shops |
| Of those orders: unfulfilled / in pick batches | 17 / 7 |
| Duplicated lines; amended orders | 1; 1 (both #1011) |
| Refunds that recorded no lines | 2 |
| Fulfilment rows unmapped because of the format | 1 |
| Failed or pending `orders/updated` deliveries | 0 |
| Webhook-created orders so far | 20 |

**Findings**

1. Editing is not the only trigger. An `orders/updated` delivery with no quantity
   change also fails (`AMENDMENT_LINE_QUANTITY_INVALID`) for an unallocated,
   unfulfilled webhook order without a custom line. Reproduced on source, not
   observed in production. #1011 avoided it because of its custom line.
2. Refund and fulfilment matching miss numeric rows. This was previously a
   source-only finding; production now shows it (2 refunds, 1 fulfilment row). A
   later sync corrects the line ID but does not restore those records.
3. The line-ID backfill in `orders.create.ts` matches by variant. Two lines of the
   same variant violate the unique constraint, for webhook and sync alike. The
   statement was reproduced; the full handler was not run. No such order exists in
   production. It is the same code block, so it is included in AMD-1.
4. **AMD-2, separate defect:** stale `orders.total_price` and `payment_state` have
   a different cause. A correctly stored GID order also keeps its old values after
   an edit, because the amendment path never writes them. Consumers include order
   pages, exports, search, the invoice PDF and paid-revenue metrics. Added to
   Release B by the owner as GH-1388.

**Correction scope, regression contract, compatibility and repair requirements:**
GH-1387. In short: one validated GID at intake; normalized comparison at every
matcher; backfill by line; the historical repair tool normalized in the same
change; no schema change; existing line primary keys kept. Repair runs after
deployment as a separate, owner-authorized, dry-run-first operation, not as a
migration.

#1011 stays untouched until the correction is certified. It is then repaired last,
and the acceptance is repeated on a new order with both refunds.

**Next executable action:** superseded by the section below.

## L2 — Release B scope freeze and independent checks (2026-12-22)

### Scope freeze

The owner approved the AMD-1 correction scope and added AMD-2 to Release B. No
earlier issue covered AMD-2. Neither correction has been started.

| | AMD-1 (GH-1387) | AMD-2 (GH-1388) |
|---|---|---|
| Defect | Webhook line IDs stored in a different format from sync | Total and payment status never refreshed after creation |
| Affects | Webhook-created orders not yet corrected by a sync | Any order changed in Shopify after creation |
| Order | First | Second; an update can fail under AMD-1 before totals would be written |
| Sign-off | Separate | Separate |

**Reconciled regression contracts.** The issues hold the full text. Points settled:

- **Active pick batches:** deployment and in-place ID repair change no batch,
  allocation, scan or task. Duplicate removal is refused during picking.
- **Refund recovery:** add only missing lines and the refund total; no return job,
  restock or stock movement. Amended orders already include refunds in net revenue.
- **Fulfilment recovery:** replay does not relink an unmapped row, so the link is
  set directly when exactly one line matches.
- **Same-variant refunds:** the refund record is unique per refund and variant, so a
  second line of the same variant would be ignored. Found by source inspection and
  added to the AMD-1 contract.
- **Financial truth:** net revenue is never derived from the order total.
  Creation-time totals are kept, because finance facts define gross revenue that
  way; current values are stored separately. Refreshing totals must not mark an
  order as amended. **Not ratified:** how partly paid, refunded or voided orders
  count in paid-revenue metrics. The owner decides before AMD-2 implementation.
- **Failure isolation:** invalid or conflicting line identity is recorded as a failed
  event for that shop while others continue. Temporary or unknown database errors
  still stop and retry.

**Repair baseline, not a repair list.** The population in the AMD-1 audit stands. For
AMD-2: 259 orders, 187 `paid`, 72 `unpaid`, consistent with the last Shopify status
LaSyncro received; 8 orders have refunds and 1 is edited. Current Shopify values were
not read. Recount before any repair.

### Independent checks run today

Read-only: normal application role under row-level security, and the released
Shopify app configuration.

| Obligation | Result | Disposition |
|---|---|---|
| Order webhooks on v886 (L2.4) | `orders/create`, `orders/paid` and `orders/updated` processed for shop 64 on 2026-12-22 | **Satisfied for these three topics.** `orders/fulfilled` still fails (D6); D1 and D2 outstanding |
| Shop 64 before the 48-hour check | Installation active, credential generation 36 ACTIVE, trial and deadline unchanged, no privacy request, no early reminder | Baseline only. The check itself opens 2026-12-23 20:05:09 UTC |
| Existing erasure evidence (C2, F1) | No shop has a recorded privacy request. The 2026-12-18 uninstall was reversed within minutes | **Outstanding.** A live run on a disposable store is required |
| Earlier uninstalls | Three shops uninstalled before the privacy pipeline was deployed on 2026-12-13 have no recorded erasure | **Owner disposition required.** Details kept out of this public file |
| Missed-uninstall recovery (D05-2) | Two uninstall receipts remain `UNRESOLVED` after five attempts; both installations are still marked active | **Not passed.** This is live evidence that some cases need operator action |
| Separate app identity (CR-6) | The active Shopify version still allows the localhost callback | **Not satisfied** (GH-1379) |
| Released permissions | `shopify.app.toml` declares optional `write_orders`; the active version has no optional permissions | Open. Shopify Shipping labels cannot receive that permission until a version is released |

### Remaining L2 obligations

- **Owner decisions now:** earlier uninstalls and the two unresolved receipts (see
  the investigation below); CR-4
  acceptance; CR-6; rejected-credential evidence; consent-screen confirmation.
- **Dated:** 48-hour check after 2026-12-23 20:05:09; 7-day reminder 12-26 16:28:34
  to 12-27 16:28:34; 3-day from 12-30; 1-day from 2027-01-01; trial expiry after
  2027-01-02 16:28:34 (all UTC); then paid billing.
- **Needs a disposable store:** live erasure and reinstall.
- **After Release B:** order edit and both refunds on a new order, fulfilled orders,
  reconnect, controlled overage; #1011 repaired last.
- **Other:** several-store selection, C8 in L4, Help publication, evidence backup,
  D08 R6, privacy-export delivery, worktree retirement.

**Next executable action:** superseded by the privacy investigation below.

## Owner-ratified roadmap (2026-12-22, latest revision)

This sequence replaces the earlier orders of the same day.

1. Governance consolidation (committed `e199bfe05`, in PR #1389).
2. CI/CD Milestone A (committed `43b5a4296`, in PR #1389; accepted in hosted runs and frozen).
3. Release A.1: privacy remediation (ratified with amendments 2026-12-22; independently reviewed
   and owner-certified; not yet merged or deployed).

   Items 1 to 3 integrate through PR #1389 as one consolidated release (owner-confirmed
   2026-12-22): one merge, exact-SHA certification, then production deployment.
4. Benchmarking and housekeeping, including Release A and A.1 closure and the first
   `RELEASE-OPT-01` assessment.
5. Release B (frozen): D1, D2, D4, D5, D6, AMD-1 (GH-1387), AMD-2 (GH-1388).
6. Release C.
7. Shopify App Store submission.

CI/CD Milestone B is **not required for Shopify App Review** and is deferred until after the App Store
launch (owner amendment 2026-12-22); its scope and evidence stay in GH-1347. Milestone A release
benchmarking proceeds in item 4. No further CI/CD optimization before submission unless a demonstrated
material release blocker requires it.

Outstanding Release A production acceptance is date-bound (privacy re-reads, trial
reminders, trial expiry, paid billing). It continues alongside this sequence and must
finish before Release A closes.

## L2 — Earlier uninstalls and unresolved receipts: investigation (2026-12-22)

**Status: INVESTIGATED; remediation awaits owner approval.** Read-only production
queries under row-level security, plus Shopify Partner install history through the
same query the application uses. No production change. Shop-level evidence is held
privately.

**Three earlier uninstalls**

- Confirmed: Shopify's history agrees with each recorded uninstall. All three ended
  before the privacy pipeline existed (2026-12-13). The code of that period answered
  `shop/redact` with 200 and kept no record, so whether requests arrived cannot be
  shown from the database.
- Inferred, strong: these were Shopify App Review stores, not merchants. This agrees
  with the owner's 2026-12-13 statement that no real merchant or customer data
  existed. Whether every retained name and address is fictional is not proven.
- Gap: the certified erasure path needs a recorded Shopify request. None exists, and
  there is no operator route for uninstalls that predate the pipeline. A fabricated
  request, direct SQL or use of migration credentials is not acceptable.

**Two unresolved uninstall receipts**

- Both are the project's own acceptance stores and hold no orders or customers.
- All five attempts ran before Partner-history confirmation was deployed on
  2026-12-21. An exhausted check is re-armed only by a new `shop/redact`.
- One store is still uninstalled. Shopify shows the other was reinstalled 30 seconds
  after its uninstall, so its uninstall must not be confirmed locally.
- Existing recovery for both: the store owner reconnects through Shopify. That
  settles exhausted receipts as well.

**Opportunity:** the uninstalled acceptance store can also serve as the disposable
store for the outstanding live erasure and reinstall check.

**Next executable action:** superseded by the design audit below.

## L2 — Historical erasure design audit (2026-12-22)

**Status: DESIGN PROPOSED, not ratified. Nothing implemented.** Shop-level evidence,
the full design and the acceptance runbook are in a restricted case folder outside the
repository (checksummed, owner-only, no off-machine copy).

- **Existing infrastructure is not enough.** The certified executor needs a recorded
  Shopify request. The personal-account command refuses sole owners and does not erase
  shop data. The completion command only closes an erasure that has already run.
- **Shopify's rule** is deletion within 30 days of uninstall. The three earlier
  uninstalls are past that. Its documentation describes no replay of an acknowledged
  request.
- **Proposed extension:** one migration and one founder command that record an openly
  operator-authorized case, limited to uninstalls before the privacy pipeline existed.
  The executor, worker, fences and completion command stay unchanged. The regression
  contract has 11 rules.
- **Release:** needs its own certified release. Placed after CI/CD Milestone A in the current roadmap.
- **Found during the audit:** erasure keeps the workspace name, which can contain owner
  identity, until a reinstall resets it. The operator alert address for stuck privacy
  requests must also be configured in production.
- **Acceptance stores:** opening the app only signs the owner in. The owner must then
  use Settings → Connections → Reconnect Shopify. This path has settled an unresolved
  uninstall in production before. One store then runs uninstall, genuine erasure and
  reinstall, with a separate read-only check after each transition.
- **Order:** the genuine erasure must pass before any historical erasure.

**Next executable action:** superseded by the Release A.1 preparation below.

## L2 — Release A.1 preparation (2026-12-22)

**Status: DESIGN AND R1-R12 RATIFIED WITH AMENDMENTS (owner, 2026-12-22). IMPLEMENTED LOCALLY,
UNCOMMITTED. INDEPENDENT REVIEW (REVIEW-01) OUTSTANDING.** See the implementation section below.

- **Acceptance run approved by the owner** for the two acceptance stores. Baselines are
  captured for both.
- **Corrected from the audit above:** the executor and the completion function each need
  one small change. A second Shopify request in an already erased period would fail and
  hold a later reinstall (source finding, not executed).
- **Identity kept after erasure** is wider than the workspace name: the connection record
  also keeps an optional notification address and an error text. The proposed fix covers
  genuine and historical erasures.
- **Scope:** one migration, one founder command, an alert-address check, tests and
  documentation. The regression contract has 12 rules. Release B stays frozen.
- **Alert delivery** becomes an acceptance item: the live erasure must produce an operator
  notice that the owner confirms receiving.
- **Final presentation (2026-12-22).** Rechecked against source at `43b5a4296`. The 12 rules stayed,
  with three refinements, as presented (the owner's amendments follow in the implementation section):
  - An erasure completed before A.1 deploys would miss the identity reset. The migration
    applies it once to shops that are already erased and still uninstalled.
  - One case per uninstall period. A failed case stays escalated and is not re-authorized;
    a store that reinstalls returns to the normal Shopify path.
  - Every new privileged function is pinned by the protected assertion.

**First acceptance store: PASSED (2026-12-22 13:02 UTC).** Checked separately after each
owner step:

- Sign-in linked the founder. It did not settle the uninstall, as expected.
- Reconnect created a new authorization. The exhausted uninstall check was settled as
  `SUPERSEDED / LATER_RECONNECT_VERIFIED` and its receipt processed in the same second.
- No fence, uninstall marker, erasure or subscription change. Product sync completed; the
  product count is unchanged.

**Second acceptance store, reconnect: PASSED (2026-12-22 13:04 UTC).** Same result as the
first store. Its product sync also imported existing store orders, so the erasure run will
cover order and customer rows. Row counts for it and three neighbouring shops were captured
for the isolation check.

**Second acceptance store, uninstall: PASSED (2026-12-22).** Receipt 13:05:41 UTC; the
first check was inconclusive and the automatic retry confirmed the uninstall from Shopify's
history. Access was fenced and tokens cleared at 13:10:43 UTC. Data is retained until
Shopify's request. Row counts for three neighbouring shops are identical before and after.

**Genuine erasure window:** expected from 2026-12-24 13:05:41 UTC; investigate if nothing
has arrived by 2026-12-25 13:05:41 UTC. The store must stay uninstalled until the erasure
is verified. **Live erasure and reinstall remain NOT PASSED until then.**

## Engineering governance consolidation (2026-12-22)

**Status: ACCEPTED BY THE OWNER (2026-12-22).** Committed as `e199bfe05` in PR #1389, unmerged.
Documentation only. The three document headers now record the acceptance (uncommitted).

- Workflow v5.3, agent operating instructions and product design principles v1.1 hold the
  owner-ratified governance improvements. Root `AGENTS.md` and `CLAUDE.md` only point to
  the agent instructions.
- Owner decisions included: independent evidence verification always; separate independent
  review for high-risk privacy, security, financial, inventory and destructive changes;
  PR-based release integration with exact-SHA certification; progressive loading.
- All 86 earlier rule IDs are retained, `RELEASE-OPT-01` is added, and the SAFE rules are
  unchanged word for word.
- Release A.1 is a high-risk privacy and destructive change, so it requires a separate
  independent review. Release B's inventory and financial corrections do too.
- Ships with the consolidated release, not alone.

**Next executable action:** superseded by the CI/CD Milestone A section below.

Next dated checks: the shop 64 privacy re-read after 2026-12-23 20:05:09 UTC, then the
second acceptance store's genuine erasure from 2026-12-24 13:05:41 UTC.

## CI/CD Milestone A implementation (2026-12-22)

**Status: ACCEPTED IN HOSTED RUNS AND FROZEN (owner, 2026-12-22).** Committed as `43b5a4296` in
PR #1389; not merged, certified or deployed. Contract, baseline, results and limitations: GH-1347.

- The 41-minute `rls-security` job is split into four isolated groups. All 28
  certification steps keep identical definitions; live RLS runs in every group.
- Every gate requires every group and inspects every attempt. Only a demonstrated
  environment failure can be retried; anything unclear blocks the SHA.
- Main UI verification reuses identical-tree pull request evidence. Frontend tests keep
  one worker until hosted stability evidence exists.
- Contract suites outside the database inventory, CI policy and agent instructions run
  the contract job instead of the database groups. This takes effect once merged.
- Independent review (REVIEW-01): the first review and the first delta review returned BLOCKED;
  the final delta review passed on 2026-12-22. Corrected in between: the release gate
  also judges the main UI push runs of the SHA (F1), requires complete job lists and GitHub's own
  conclusions (F2), the Fly gate can read annotations (F4), and measurement never adds a second
  failure (F5), a missing main UI push run refuses (D1), and the partial-job guard has effective
  tests again (D2). F6 and F7 stay as they are.
- Hosted pull request run at `43b5a4296`: security 15.7 minutes against 44.6 before (longest job
  14.8 against 43.5; total runner time 62.0 against 54.9); UI 15.4 against 16.0. The same database
  suite files ran.
- Hosted retry acceptance (F3) passed on a disposable branch, since removed: a demonstrated
  environment failure recovered on one retry, and a real failure stayed refused after a green
  rerun.
- Still outstanding: the merge, exact-SHA certification against the 41.8-minute baseline, reuse on
  the next merge (the first main push runs security in full, D3), and the two-worker UI
  measurement.
- GH-1281 stays open. GH-1282 closes only after certification. Branch protection is
  assessment only.

**Next executable action:** superseded by the Release A.1 implementation section below.

## L2 — Release A.1 implementation (2026-12-22)

**Status: IMPLEMENTED AND VERIFIED LOCALLY (`SAME_SESSION_VERIFY`). Independent review outstanding.
Uncommitted, not certified, not deployed. No historical erasure was run or authorized.**

- **Owner amendments applied:** authority limited to shops 14, 15 and 24, one authorization per
  execution; transient failures separated from permanent ineligibility within the existing retry path;
  fifth privacy helper approved; cleanup only for the current erased, uninstalled and fenced period;
  completion by demonstrated expiry or verified absence; 0281 replay risk ratified; governance accepted.
- **Contract, operation, cutoff evidence and rollback:** "Release A.1" in the
  [privacy decision contract](../../../blueprints/shopify_privacy_decision_contract.md).
- **Changed:** migration 0284 (also a protected security evolution), the founder command, the read-only
  identity inventory, one startup check, and the tests and CI registration for them.
- **RED (before implementation):** 34 of 34 new integration tests failed. A second Shopify request for
  an erased period returned 500, and the workspace name, notification address and error text survived
  erasure.
- **GREEN (local, disposable PostgreSQL):** 14 integration suites, 217 of 217, including every existing
  privacy, reinstall and connection suite; the A.1 suite was then extended to 35 and passed. Security,
  privacy and CI policy contracts pass. Type errors: 0.
- **Corrections:** one cycle, all in test mechanics (cleanup order, a dynamic import that forced full CI
  selection, the provisioning fake). No existing assertion was weakened. Two existing fixtures changed:
  the completion fixture now erases before its evidence date, and the 0281 test restores the installed
  gate.
- **Known limits:** a genuine Shopify request that exhausts its retries has no supported re-queue
  command. Until A.1 is live, a second request for an erased shop can still hold its reinstall. A
  `customers/redact` still open when its shop is erased loses its tombstone and cannot be closed
  (existing behaviour, outside A.1).
- **Owner actions outstanding:** alert inbox; encrypted off-machine evidence copy; external erasure
  register; authorization to run the production candidate inventory before deployment.

**Next executable action:** superseded by the correction section below.

## L2 — Release A.1 independent review and correction (2026-12-22)

**Status: CORRECTED LOCALLY (`SAME_SESSION_VERIFY`). `INDEPENDENT_DELTA` review outstanding. Uncommitted,
not certified, not deployed. No historical erasure was run or authorized.**

A separate session reviewed the change at fingerprint `939d673a…ac9e` and returned CORRECTION REQUIRED with
seven findings. Its report, probes and logs, and the correction's RED log, are kept in the restricted local
folder `~/.lasyncro/release-a1-review-20261222/` with a checksum manifest. That folder is on one machine.

| Finding | Correction |
|---|---|
| F1 One authorization could be reused | The case guard now refuses everything except forward progress of a running case. The database enforces the deadline and five attempts. A restart needs a new founder authorization. |
| F2 Late request in a later period stayed open | The executor checks the exact period's recorded erasure before the period gate. |
| F3 Exhausted requests held reinstall | An erasure settles all open erasure requests of exactly its period. The upgrade does this once for stored rows. The reinstall hold ignores erased periods. The inventory lists open and exhausted requests. |
| F4 Two concurrent cases could share a manifest | A manifest table binds each manifest to one case by primary key and foreign key. |
| F5 Drift was accepted | The protected assertion pins the full text and grants of eight functions and every new column, constraint, index, trigger and policy. |
| F6, F7 Contract and runbook gaps | R1-R12, the amendments, preconditions and execution order 24, 14, 15 are in the [privacy decision contract](../../../blueprints/shopify_privacy_decision_contract.md). |

- **Customer requests:** an open `customers/redact` could never be completed after its shop was erased. It
  now settles with the shop erasure. An undelivered `customers/data_request` stays open by design; its
  operating rule is in the contract, and its final status is an owner decision.
- **Exhausted Shopify requests:** a tested founder statement re-opens one stopped request; the existing
  gates still decide.
- **RED:** 30 of the final 70 A.1 tests fail against the original reviewed migration, covering F1-F5 and the
  customer-request rule. One of the 30 fails only because an exported name changed.
- **GREEN:** 14 integration suites, 252 of 252 (A.1 suite: 70). Contract project: 1,971 of 1,971. Type
  errors: 0. The reviewer's own probes were rerun: every reproduced defect is now refused or settled.
- **One unrelated contract failure:** `gh1131-b-process-tree` failed once with `kill EPERM` while several
  jobs ran in parallel. It then passed five of five alone, and its shard passed in full. The log is kept.
- **Previous runtime:** the same 14 suites ran with production's versions of the three changed runtime files
  against a database with 0284. Two tests failed, both for behaviour that only the new runtime has (startup
  warning, refined hold). All others passed.
- **Test changes after the first RED run:** mechanical fixes in new tests, and one new test for customer
  requests; the "kept open" example moved from `customers/redact` to `customers/data_request` when that rule
  was settled. RED was then repeated with the final tests. No existing test was weakened.
- **Correction cycles:** two of three used in total.
- **Known limits:** a `customers/redact` first received after the erasure of a second or later period stays
  open, with no data left. Requests already marked ambiguous stay open. The production inventory has not run.
- **Owner actions outstanding:** alert inbox and confirmed delivery; encrypted off-machine evidence copy;
  external erasure register; one manifest per shop; authorization for the production inventory.

**Next executable action:** independent delta review of the corrections. Then owner authorization to commit
and push to PR #1389. Release B and CI/CD Milestone B remain frozen.

## L2 — Release A consolidated certification and preparation (2026-12-22)

**Status: CERTIFIED BY THE OWNER FOR COMMIT. Not merged, not certified on a `main` SHA, not deployed.**

- **Certified fingerprint:** `4e2576a2a7d62ed7763c615169e05840e18bbda536470fd68d09ceb8a696b351` at
  `43b5a4296`, verified before any further edit. Later edits in the same commit are documentation only.
- **Evidence:** F1-F7 corrected; integration 252/252; contracts 1,971/1,971; independent delta review
  PASS and owner certification, both as recorded in the owner's release brief.
- **Production candidate inventory (read-only, 17:29 UTC).** 51 shops checked (IDs 1-64). No privacy
  request and no shop erasure is recorded, so there is no exhausted request, no reinstall hold and no
  identity reset for migration 0284 to apply. Uninstalled and not erased: the three pre-pipeline shops
  and the second acceptance store, which awaits its genuine request.
  - Deviation: the production runtime holds no migration credential, so the script's queries ran as
    `sf_app` under row-level security in a `READ ONLY` transaction, iterating tenants. `sf_app` cannot
    execute `privacy_shop_credentials_fenced`, so its body was inlined.
- **Alert address:** `PRIVACY_ESCALATION_EMAIL` is not set in production.
- **Accepted non-blocking findings:** residual customer ID in late redact requests, recovery-command
  audit limitation and undelivered export status (GH-1076); PostgreSQL version documentation (GH-1181).
- **Unproved:** migration 0284 was verified on PostgreSQL 16; production runs 17.2. Its protected
  assertion compares catalog text. A mismatch would fail the migration step before the runtime changes.

### Remaining Release A obligations

1. Merge PR #1389, then exact-SHA certification on the resulting `main` commit.
2. Set `PRIVACY_ESCALATION_EMAIL`, deploy that SHA, and confirm that a real alert arrives.
3. Reconcile the CI/CD benchmarks in GH-1347.
4. Production acceptance: shop 64 privacy re-read after 2026-12-23 20:05:09 UTC; shop 59 genuine
   erasure from 2026-12-24 13:05:41 UTC (investigate after 2026-12-25 13:05:41 UTC), then reinstall;
   trial reminders, trial expiry and paid billing.
5. Housekeeping, `RELEASE-OPT-01`, backlog reconciliation and Release B scope lock.

**Historical erasures** stay unauthorized until shop 59's genuine erasure is verified and accepted, the
evidence is encrypted off the machine, the external erasure register exists and each shop has its own
manifest and owner authorization. Order: 24, then 14, then 15.
