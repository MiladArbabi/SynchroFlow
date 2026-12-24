# L2 — Shopify lifecycle launch-readiness ledger

Date: 2026-12-16
Branch: feat/launch-readiness-l2
Status: Release A deployed 2026-12-21 (`b87cb3954`); production acceptance in progress. Current obligations: Release A, see the 2026-12-22 closure; Release B, see "Release B: certification readiness" at the end.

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
  order as amended. How partly paid, refunded or voided orders
  count in paid-revenue metrics was ratified on 2026-12-23 (AMD-2 section below).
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

## Owner-ratified roadmap (2026-12-22, latest revision; items 5 to 8 amended 2026-12-24)

This sequence replaces the earlier orders of the same day. Item 5 carries the owner's later
Release B amendments, also ratified 2026-12-22.

1. Governance consolidation (committed `e199bfe05`, in PR #1389).
2. CI/CD Milestone A (committed `43b5a4296`, in PR #1389; accepted in hosted runs and frozen).
3. Release A.1: privacy remediation (ratified with amendments 2026-12-22; independently reviewed
   and owner-certified; not yet merged or deployed).

   Items 1 to 3 integrate through PR #1389 as one consolidated release (owner-confirmed
   2026-12-22): one merge, exact-SHA certification, then production deployment.
4. Benchmarking and housekeeping, including Release A and A.1 closure and the first
   `RELEASE-OPT-01` assessment.
5. Release B, in this order (amended; replaces the frozen D1, D2, D4, D5, D6, AMD-1, AMD-2 list):
   AMD-1 (GH-1387) → D6 → AMD-2 (GH-1388) → Shopify order names → confirmed order and approval blockers → D1, D2, D4 →
   essential smartphone functionality → certification and release. Candidates for the blockers are in
   [the scope proposal](release-b-scope-proposal.md); only confirmed ones enter Release B.
   Deferred: D5, non-material defects, activation instrumentation and CI/CD Milestone B.
   A new finding is assessed for materiality and Shopify App Review blocking; non-blocking findings are
   logged and deferred, and scope expansion needs owner approval.
   GH-1024 is not a confirmed blocker; a controlled paid-draft webhook acceptance is mandatory before Release B
   certification (owner, 2026-12-23; see "Release B: GH-1024 paid draft orders").
   GH-1234 is a confirmed blocker, corrected 2026-12-23 and frozen pending independent review
   (see "Release B: GH-1234 line-level shortage approval").

   **Identity requirements across Release B (owner-ratified 2026-12-22).** Correct material inconsistencies
   only; log and defer cosmetic ones.

   | Requirement | Where it is met |
   |---|---|
   | Inbound: every Shopify order, line, refund and fulfilment is stored and matched by one canonical identity | AMD-1 |
   | Outbound: audit that every identity LaSyncro sends to Shopify, and every change it makes there, targets the right shop, order, line, fulfilment and inventory item, once | Audit within D6 and AMD-2 |
   | Merchant-facing Shopify order name, with the shop's own prefix or suffix, shown consistently, searchable and tenant-isolated on desktop, smartphone, reports, exports and notifications | Its own package after AMD-2 (owner, 2026-12-22): persistence, backfill of existing orders, search and consistent display |
   | Live verification in both directions, Shopify to LaSyncro and LaSyncro to Shopify | Release D (was Release C until 2026-12-24) |

   Known at ratification: no migration defines a column for the Shopify order name, and the canonical order mapper
   does not read it. Order screens show the long numeric Shopify order ID.

   **Boundary (owner-ratified 2026-12-24).** Release B is the current engineering scope plus the smartphone foundations.
   Smartphone merchant entry stays closed in this release.
6. **Release C** (owner-ratified 2026-12-24): Isometric Map and Floor Plan UX refinement, exclusively.
7. **Release D** (owner-ratified 2026-12-24): customer-led feature viability; every earlier Release C obligation except map
   refinement; printer connectivity; physical smartphone acceptance (GH-1392; deferred from Release B, **not waived**); and final
   launch readiness. "Release C" in text written before 2026-12-24, here and in the scope proposal, now means Release D.
8. Shopify App Store submission.

GTM strategy is outside this pre-launch roadmap (owner, 2026-12-24).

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

## L2 — Release A closure (2026-12-22)

**Status: ENGINEERING RELEASE COMPLETE; PRODUCTION ACCEPTANCE OPEN.** Release A is not closed.

- **Released:** `5dc58dd854b6b924c36a6c282addc4ea5f5217aa` (PR #1389). Certification 51128558933 and
  Fly Deploy 51133409723 passed; migration 0284 applied on PostgreSQL 17.2.
- **Verified 18:43 UTC:** both machines report that revision; backend and app health are OK; the alert
  address in both runtimes matches `contact@lasyncro.com`; inventory unchanged (no privacy request or
  erasure). **Alert delivery is not verified:** nothing has escalated.
- **CI/CD:** certification 17.9 minutes against 41.8. Full table and the `RELEASE-OPT-01` assessment:
  GH-1347. GH-1282 closed.
- **Help:** published connection, billing and team articles already describe reinstall, trial and account
  deletion; Release A.1 changes no merchant control, so no change. The billing article states that usage
  above plan volume is billed, which is not true until Release B D4. L1 Help stays in GH-1369.
- **Housekeeping:** the disposable retry branch is already gone. Worktrees, branches and containers were
  left in place; other workstreams own them.
- **Shop 59, owner decision 2026-12-24:** production erasure accepted on Fly 887. Genuine
  `shop/redact` at 13:25:05 UTC, one matched erasure, zero residual rows across 167 tables,
  credentials and sessions fenced, 11 write fences enabled, isolation verified within IDs 1–64.
  Disposable acceptance shop. Reinstallation is waived and unauthorized. Carrier erasure is
  `NOT_APPLICABLE` (owner confirms no purchases, zero external label references).
- **External closure remains open** (`ESCALATED / EXTERNAL_ERASURE_OUTSTANDING`). Restricted
  case SF-59-20261224 records the original period and preliminary retained identifier review.
  Confirm inbox delivery of the recorded send, full Fly log coverage and drain absence, founder
  review of retention basis and expiry, and independent encrypted evidence preservation. Recheck
  backups after 2026-12-28 21:50:29 UTC. Require a listing with no pre-erasure snapshots and
  all four evidence entries before founder completion. See the Shopify privacy decision contract.
- **Open acceptance:** shop 64 privacy re-read, reminders, expiry and paid billing; CR-4, CR-6
  and rejected-credential dispositions; off-machine evidence copy and external erasure register;
  live team case C8 (L4). Historical shops 24, 14 and 15 retain all separate authorization gates.
- **Blocking Release B:** none of the dated checks blocks audit, design or local implementation. A failed
  shop 59 erasure or a failed trial expiry would take priority. Release B's billing acceptance on shop 64
  must wait for the trial to expire after 2027-01-02.

**Next executable action:** superseded. The owner ratified the amended Release B roadmap on 2026-12-22
(see Owner-ratified roadmap, item 5); AMD-1 is authorized first.

## L2 — Release B: AMD-1 implementation (2026-12-22)

**Status: IMPLEMENTED AND LOCALLY VERIFIED; uncommitted; independent review outstanding.** GH-1387.
Branch `feat/release-b` from deployed main `5dc58dd854b6b924c36a6c282addc4ea5f5217aa`. The correction itself needs no
migration; fulfilment recovery below adds 0285. No production write, provider call or deployment. #1011 untouched.

- **Correction:** one normalizer (`services/mappers/shopifyLineItemId.ts`), applied at the canonical
  mapper and at every matcher, so stored numeric rows work without repair. Intake backfill matches the
  line, not the variant. A refund sums lines that share a revenue unit. Invalid, missing, repeated or
  already-held line IDs raise the existing contract error and are quarantined.
- **Evidence (`SIMULATED_TEST`):** RED 20 of 21 before the fix; new suite
  `order-line-identity-amd1.test.ts` and 17 neighbouring integration suites pass on disposable
  PostgreSQL; amendment planner unit tests 14/14; backend `tsc` 0 errors. In the DB-free contract
  project one GH-1131-B process-tree test failed once in a full run and passed with its file alone.
  The full integration suite and CI were not run.
- **Fixture corrections:** made-up or missing line IDs in two lifecycle suites became numeric IDs;
  assertions unchanged.
- **Review:** `SAME_SESSION_VERIFY` only. Inventory and financial truth require a separate independent
  review before certification (REVIEW-01).
- **Logged, not blocking App Review:** a quarantined order is recorded for operators only and a repeated
  sync does not re-create its event, so recovery needs a rebuild. It takes malformed provider data to
  occur. The GH-1131-B failure is classified below.

### AMD-1 recovery operation (2026-12-22)

**Status: all recovery (numeric lines, duplicated lines, refund lines, unmapped fulfilments) BUILT AND LOCALLY
VERIFIED; uncommitted; independent review outstanding.** Never run on production; #1011 untouched.

- **Operation:** `npm run repair:shopify-line-identity` (`apps/backend`), service
  `services/shopify/shopifyLineIdentityRepair.service.ts`. Scopes `lines`, `refunds` and `fulfillments` each
  have their own dry run. Execution needs named orders, the dry run's plan digest and `--confirm=GH-1387`.
  It takes the order lock that batch release takes, re-plans, and rolls back every named order if one is
  blocked or the plan changed.
- **Reused:** the shared line normalizer, amendment planner and evidence, Shopify collectors and credential
  fences, and the `orders/canonical_data_repaired` event as audit record (it holds the removed row's values;
  its handler changes no data). Refund-line arithmetic moved to `refundLineRecord.ts`, shared with the webhook handler.
- **Rules:** a numeric ID changes in place, also during picking. A duplicate merges into the older row only when
  Shopify confirms quantity and amount, the order is not in the warehouse, no table references the duplicate
  (read from the database catalog) and Shopify has not changed since the recorded amendment. A refund line is
  added only when Shopify's agreement for that refund shows the same lines, units and amounts. No inventory
  movement, reservation, revenue unit or return job is written; a line repair that would move net revenue aborts.
- **Line and refund evidence (`SIMULATED_TEST`, disposable PostgreSQL, provider mocked):**
  `order-line-identity-repair-amd1.test.ts` 24/24 (recovery, replay, concurrency, ambiguity, active picking,
  rollback, tenant isolation, inventory and revenue preservation); 15 other affected integration suites pass; backend
  `tsc` 0 errors; test ownership check passes; contract project 1970/1971 (GH-1131-B below).
- **Fulfilment recovery (owner-approved, GH-1387 amended):** 0238 made the link immutable for every role, so
  additive migration `20270109120000_0285_shopify_fulfillment_link_recovery.ts` permits NULL to one line only. The
  trigger requires the table owner's context, no other change in the row, and that the target is the single line of the
  same order and shop with the row's Shopify line ID. `sf_app` reaches it only through the definer function
  `link_unmapped_shopify_fulfillment()`, which needs the repair's audit event for that exact row and line from the
  same transaction and takes the order lock. `sf_app` gets no column privilege. DOWN restores the deployed guard
  (corrected 2026-12-23, see "Release B: migration 0285 keeps shop erasure").
  The command also requires Shopify to show the line on the order with enough units.
- **Fulfilment evidence (`SIMULATED_TEST`):** `order-fulfillment-link-repair-amd1.test.ts` 18/18 (24/24 with the convergence tests below); 15 of its
  first 16 cases failed before the migration. It covers permitted recovery, unauthorized change, other order or tenant, ambiguity,
  concurrency, replay, later cancellation, migration UP/DOWN, a non-superuser table owner, and
  `npm run repair:shopify-line-identity` as its own process for all three scopes with Shopify answered locally. That
  run found that the npm script could not start under `ts-node`; it now runs the compiled backend.
  With it, 17 affected suites pass together: 298/298 (identity, repair, amendments, ledger 033, packed 029, labels,
  dispatch, intake, quarantine, privacy); backend `tsc` 0 errors; contract project 1970/1971 (GH-1131-B).
- **Unexplained single failure:** in the first of two combined runs `order-intake-classification` case B3 failed with
  no error message; it passed in the two later runs. Cause not established; recheck in CI.
- **Link only; stock, demand and status do not follow by themselves.** Order status, fulfilled quantity and stock stay
  unchanged at recovery (an edited order's demand is corrected at once). The operator alert for the unmapped line stays open.
- **Convergence without a new Shopify event (assessed 2026-12-22, `SIMULATED_TEST`):** possible by projecting the
  fulfilment's own recorded `orders/fulfilled` event again through the existing engine. Six tests in the fulfilment
  suite show stock removed exactly once and demand and status correct after one, repeated and concurrent replays, for
  partial and complete orders, a race with the live event, picked and reserved units, and a later cancellation. A fulfilment
  older than any matching stock raises the existing conflict instead of guessing.
  - **No safe production path calls it today.** Shopify redelivery of the same webhook is deduplicated; reconciliation does not
    read the fulfilment ledger; the repair's audit event changes no data; `rebuild` truncates projections for every shop.
  - **Stock can be deducted twice after a recount**, with or without AMD-1 (probe: 125, recount 124, replay 123, no conflict).
    Convergence and this defect are one correction, moved into D6 (owner, 2026-12-22; see the D6 section). Until it is
    in place, do not run fulfilment recovery in production.
- **Limit:** a duplicated order that is edited in Shopify again before its repair is refused
  (`SHOPIFY_CHANGE_NOT_RECORDED`), and the duplicate also stops that edit from syncing. Recheck #1011 by dry run.
- **GH-1131-B: demonstrated development-environment flake (owner, 2026-12-22); no correction now.** `kill EPERM` in the
  development-only compiler supervisor. macOS returns EPERM when a process group holds only dead, unreaped processes. Reproduced in 1 of 20
  idle and 5 of 64 loaded runs; in a direct probe 7 of 120 second kills returned EPERM and no process survived.
  Not product code and not touched by AMD-1.
- **Pre-existing failures, confirmed on clean deployed main `5dc58dd85`:** `returns-schema-drift-01` (1; expects one
  repair migration, two exist), `problem-center-physical-resolution-safety-1202` (1) and
  `problem-center-resolution-safety-gh1238` (56), both from fixture locations rejected as `LOCATION_WAREHOUSE_INVALID`.
  A clean clone gave the same 58 failing and 22 passing tests, name for name. Not caused by AMD-1; not changed.
  **Problem Center safety suites corrected (owner-authorized 2026-12-22): 69/69 pass.** Fixture changes only: the second warehouse is
  active, because 0251 refuses locations in an inactive one, and a short pick with found units sends the product scan now
  required. No assertion changed. Both suites are registered in the existing group "Run Stow location capacity S1 and Problem
  Bin integration" (job `regression-receiving`); its six suites pass together locally, 163/163. GH-1202 is still open.
  **Deferred, not material (owner):** the returns test counts migration 0186's comment, which quotes 0165's marker, as a second repair.
- **CI (owner-authorized 2026-12-22):** the three AMD-1 suites are registered in the existing group "Run SMB merchant stress
  regressions" (job `regression-fulfilment`), which already owns the order amendment suites. The group's 14
  integration suites ran together locally by exact file and passed; the CI registry contract tests pass. GitHub CI has not run.
- **For the independent inventory and financial review:** merge eligibility and adopted values (`planMerge`),
  catalog reference check (`operationalReferences`), refund confirmation (`confirmedByShopify`), refundable
  limit, in-place change during picking, and the shared refund arithmetic. For fulfilments: migration 0285 (trigger,
  definer function, audit check, DOWN), `planFulfillments`, and the convergence decision above.
  0285 boundary to review: the database proves the link is the row's one correct line and that a matching audit event exists in
  the same transaction; it cannot prove the repair command wrote that event. Other `sf_app` code could forge it, but could only
  set an empty link to its correct line.
  This review is consolidated after D6 and AMD-2 (owner, 2026-12-22). Same-session verification only.

## L2 — Release B: D6 audit and regression contract (2026-12-22)

**State: audit complete; the correction was approved with amendments and is implemented locally, see "D6 correction" below.** This section
records the audit as it stood before the correction. Risk tier: high (stock truth, concurrency). Issue: GH-1391; GH-1387 and GH-1377 are related.

### Findings

| # | Finding | Evidence | Blocks Shopify submission (agent assessment) |
|---|---|---|---|
| 1 | Every `orders/fulfilled` delivery fails. Shopify sends the order; the handler requires a fulfilment with `order_id` and throws `FULFILLMENT_INVALID_PAYLOAD` | Signed delivery through the real route returns 500 | Yes: a webhook the app subscribes to always fails |
| 2 | Fulfilment webhook logging must be reduced to sanitized diagnostics | Same route, captured output | Treat as yes |
| 3 | A fulfilment processed after the stock was counted, corrected or written off is deducted again, silently | Six cases, one with the two transactions overlapping | No, but material: wrong stock |
| 4 | A fulfilment that LaSyncro raises for review is raised again by each later Shopify update of it | Two bins, one update: two reviews | No; fixed by the same rule |
| 5 | Such a review cannot be completed. Problem Center allows no action on it, nothing calls the function that requests its count, and while it is open every stock correction for that product is refused (`RECOUNT_CUSTODY_ACTIVE_PROBLEM`) | Real count and commit services; source search | No, but material: a dead end, and the correction for 3 depends on it |
| 6 | After an AMD-1 fulfilment repair, order status, demand and stock stay wrong | Repair, then processing of everything it recorded | No; blocks using the repair |

Finding 5 was hidden: `fulfillment-reconciliation-conflict.test.ts` is not in CI, and its three tests of this route stop at
`RECOUNT_OPERATION_IDENTITY_REQUIRED`, a later rule their setup does not meet. Correct and register it with D6.
Finding 1 proves a cause of failed deliveries. It does not prove that all 63 failures Shopify reported were `orders/fulfilled`.

### Regression contract

`tests/integration/shopify/order-fulfillment-webhook-d6.test.ts`: 18 tests, 14 failing for the causes above, 4 controls passing.
Evidence class `SIMULATED_TEST`: signed ingress, real projection and real recount services on a disposable database. The write-off case
inserts its movement directly, and events are projected directly, not by the polling worker. **Not registered in CI while it fails**;
register it with the correction.

Four facts stay separate: what Shopify fulfilled (status), what is left to pick (demand), what is on the shelf (stock), and what
was recorded (movements, never rewritten). Status and demand always follow Shopify. Only stock waits for a person when a count or
correction of the same product and bin is dated after the fulfilment. The count is not assumed to include the fulfilment, nor to exclude it.

### Outbound audit

LaSyncro makes one fulfilment change in Shopify, `fulfillmentCreateV2`. No fulfilment cancellation, tracking update, order or refund
change exists. No defect was shown in shop, order, line or quantity targeting:

- the shop's own credential; exact line quantities compared with Shopify's open fulfilment orders, and any difference or incomplete page refused;
- one active attempt per order, stored with the shipment; an unknown outcome is never sent again without evidence or owner authorization;
- numeric and GID line IDs both resolve, so AMD-1 lines work;
- Shopify reporting our shipment before its result is recorded removes nothing more (control test).

Logged, not blocking: `fulfillmentCreateV2` is deprecated but still listed in the pinned 2026-04 version; replace it with
`fulfillmentCreate` before a version that drops it. Whether a Shopify Shipping label also creates a fulfilment is undocumented and
needs live verification (Release C). Inventory changes were listed, not re-audited: opening cutover, recovery and recount publishing.
A recount that already included an unprocessed fulfilment would also publish that unit to Shopify. **Corrected 2026-12-22:** the audit called
that worker opt-in. It is not: it always starts (`bootstrap/workers.ts`). The D6 correction covers it.

### Proposed correction (approved with amendments; the amended rules are in "D6 correction")

1. **Webhook.** `orders/fulfilled` gets its own handling: a valid order is accepted and recorded, and changes nothing, because
   `fulfillments/create` and `fulfillments/update` carry the per-line truth. Unidentifiable payloads stay refused. Remove payload logging.
2. **One stock rule in the shared removal service.** Lock the stock row, then compare the fulfilment's creation time with later counts,
   corrections and write-offs of that product and bin. If there is one: no deduction, the order's reservation ends, one review is raised.
   Units already under review, or settled by its count, are neither deducted nor raised again.
3. **A review can be completed.** A count of its bins is accepted while the review is open, and committing it closes the review.
4. **AMD-1 convergence.** The repair appends one copy of the recorded event in the link's transaction, with a fixed identity; the normal
   worker applies it under rule 2. AMD-1 tests that expect no new event after a repair change with it.

No migration, new table, worker or screen. Rejected: subtracting only when the count "looks" as if it missed the unit (a guess); dropping the
`orders/fulfilled` subscription alone (existing shops keep theirs); creating fulfilments from the order payload (duplicates another topic).

Limits: a unit that left the shelf before Shopify recorded its fulfilment, and was counted in between, is still deducted twice. A review
with no candidate bin stays open, but no longer blocks corrections. If stock moved to another bin after the fulfilment, the total is
right and the bin is not; logged, existing behaviour.

**Independent review stays outstanding**, consolidated after D6 and AMD-2, with all AMD-1 obligations including migration 0285's boundary.

## L2 — Release B: D6 correction (2026-12-22)

**State: implemented and verified locally, uncommitted. Not deployed.** Approved by the owner with amendments. Issue GH-1391. No migration.
Evidence class `SAME_SESSION_VERIFY` / `SIMULATED_TEST`. Independent review (REVIEW-01) is outstanding.

### What changed

1. **Webhook.** `orders/fulfilled` is accepted and derives nothing from the order. A fulfilment inside it that LaSyncro has not recorded is
   ingested as its own topic would have been, so a missed `fulfillments/create` is covered. All three topics are registered and repaired as
   one required set. Shopify documents `fulfillments/create` for every fulfilment created. Fulfilment logs carry identifiers and shape only.
2. **One stock rule** (`removeFulfilledUnits`, evidence in `fulfillmentStockEvidence.service.ts`) for ordinary, late, concurrent and recovered
   fulfilments. The remainder of a line goes to one review, and nothing is deducted, when its bin was counted after Shopify created the
   fulfilment (committed or not, whatever it found), or when units of the product went missing while the order was open. Counts in progress
   are locked first. Each missing unit is explained by one review only. One undecided line no longer undoes the others.
3. **Withheld stock.** A review holds its units through an ordinary ledger reservation, so ending the order's own reservation does not offer them.
4. **Reviews can be completed.** Any committed count of all bins concerned, taken after the review was raised, settles it. A review without a
   bin is settled by counting the product where it is recorded, or in any bin through `discovered_variant_ids` on the existing create-count
   endpoint. Reviews no longer block the correction they ask for. Other incidents still do (tested).
5. **AMD-1 convergence.** The repair records each linked, successful fulfilment once more, without recipient data, in the link's transaction.
   The existing worker projects it under rule 2.
6. **Recount publishing.** See below.

### Outbound inventory changes

| Change | Direction | Can it repeat a reduction Shopify made for an order? |
|---|---|---|
| Stow (`shopifyInventorySync`) | adds only | No |
| Recovery (`shopifyRecoveryInventorySync`) | +1 only | No |
| Opening cutover (`openingInventoryCutover*`) | sets the opening quantity, or adds | Not a reduction path for later orders; its own baseline contract applies |
| Recount correction (`shopifyRecountCorrectionSync`) | signed | **It could. Now prevented for every order LaSyncro knows** |

*Superseded in part 2026-12-23: a later fulfilment of the same line could still be deducted twice, and held corrections had no ending. See "Release B: D6 review settlement".*

A recount reduction is held at commit while the product has an open review. Otherwise it waits while an order placed before the count is
neither picked nor settled, or an order event is received but not projected; it is never sent once such an order ends in a review. This is
checked at claim and again before dispatch. An interrupted dispatch still repeats only its own identical request.

### Verification

- `order-fulfillment-webhook-d6.test.ts`: 30/30 (14 of the original 18 failed before the correction). New: a missed create, withheld and
  released stock, loss while the order was open, counted but uncommitted, one undecided line of two, simultaneous deliveries, cancelled and
  fulfilled again, no known bin (through the API), another incident still blocking, one of two bins counted, the opening baseline, and the
  AMD-1 repair through `processNextProjectionEventOnce` with concurrent replay.
- `shopify-recount-correction-dispatch-rc04.test.ts`: 30/30, five new. `fulfillment-reconciliation-conflict.test.ts` passes, its three stale tests included.
- 41 affected integration suites pass on disposable databases, among them all AMD-1, amendment, Problem Center, Problem Bin and recount suites run.
- **Six failures remain, the same six on a clean copy of deployed main `5dc58dd85`:** `recount-reassignment` (3),
  `cancellation-unwind-pick-concurrency-r0-1` PS2, `recount-enqueue-ordering`, `problem-bin-registration-concurrency` (assigned-stow case).
  Not caused by D6; not changed. The last one leaves a transaction open, which made a later suite in the same run hang; that suite passes alone.
- Found while rereading the finished rule, with a failing test first: units fulfilled before the opening baseline were counted again by
  the line's next fulfilment. They are now left out.
- Contract tests 1971/1971; backend `tsc` 0 errors; `test:config` UNOWNED=0, MULTI_OWNED=0.
- **CI:** the D6 suite, the reconciliation-conflict suite and the physical-removal temporal contract are registered in the existing group "Run SMB
  merchant stress regressions" (job `regression-fulfilment`). Selection checked by listing; GitHub CI has not run.
- Run method: shards at the same time in the harness's own runner, each through `scripts/with-test-db.js` with its own database. The per-shard
  "no other test database" check then sees the sibling shards and reports a cleanup error; zero databases remained after every run.

### Changed expectations (deviations from the audit's tests)

- "A count made before the fulfilment does not stop its deduction" used a count that found a unit missing while the order was open. Under
  amendment 3 that is doubtful, so it is now a review. The control uses a count that found every unit, and a second control covers a loss before the order.
- Cases with an open review expect one withheld unit (`reserved: 1`), not zero.
- AMD-1 repair tests: the added event is asserted, and excluded from "nothing else changed".
- `fulfillment-reconciliation-conflict.test.ts`: operation identity added, a clean count precedes corrections (RC04 rule), and variances are
  read from the recorded lines because the counting API no longer returns them.

### Limits

- A reduction for an order LaSyncro has never received cannot be recognised before it is published.
- A held or waiting reduction may also withhold a genuine loss. It stays visible; long-open orders delay it.
- A write-off or missing unit makes the next external fulfilment of that product a review, even when the two are unrelated.
- A bin with unlabelled stock that no clean count ever verified still refuses corrections (existing RC04 rule), so a review there closes only
  when the count matches the record. Counting a product in a bin with no record of it has no screen yet, only the endpoint.
- If a fulfilment is cancelled and made again, both reviews withhold a unit until counted.

**Independent review stays outstanding**, consolidated after D6 and AMD-2, with all AMD-1 obligations including migration 0285's boundary.

## L2 — Release B: AMD-2 financial integrity (2026-12-23)

**State: implemented and verified locally; not committed. Independent review outstanding.** Issue GH-1388.

### Ratified contract

**Ratified by the owner 2026-12-23** after the AMD-2 audit, with amendments. It replaces "Open owner decision: paid-revenue rule" in GH-1388.

1. Shopify is the authority. LaSyncro stores its figures and does not calculate its own.
2. Six figures stay distinct: current order value, collected payments, successful refunds, net collected payments, outstanding balance and net merchandise revenue. None stands in for another.
3. Creation-time totals are never changed.
4. Shopify's payment status is stored as Shopify states it. Authorized money is not collected.
5. Figures refresh on every accepted order update, payment event and sync, including after packing starts. Stale or inconsistent figures are refused and the last good ones kept.
6. A financial refresh never marks an order as amended and never changes lines, stock, batches or fulfilment.
7. Existing operational fulfilment eligibility is preserved.
8. Outstanding payments and revenue exposed to operational delays are separate figures.
9. ~~Paid revenue is the lower of net merchandise revenue and net collected payments. A refund that names no line lowers it only through that cap.~~
   **Superseded by the owner 2026-12-23**, see "Bounded correction" below.
10. A refund's amount is the money returned by its successful transactions, tax and shipping included.
11. Discounts and same-variant lines are corrected at their source, with demand and inventory regression coverage.
12. Historical recovery is dry-run-first. No production execution, and Shopify test order 1011 is untouched.

**Shopify's received-payment semantics (Admin GraphQL 2026-04 and Help, read 2026-12-23).** `totalReceivedSet` is "the total amount received from the customer before returns". An AUTHORIZATION reserves an amount and "Money does not change hands until the authorization is captured". `totalCapturableSet` holds uncaptured authorizations separately. No page states in one sentence that received excludes them, so the writer also refuses figures that report money held on an authorized, expired or voided order.

### What changed

1. **Migration 0286** (additive). `orders` gets Shopify's payment status, present total, subtotal and tax, received, refunded and outstanding money, and
   their source time. `refund_executions` gets returned and pending money. A database check refuses impossible combinations. `payment_state` keeps
   its one meaning, "was paid", so every fulfilment eligibility query is unchanged.
2. **One writer** (`shopifyOrderFinancials.service.ts`), called by order updates, `orders/create`, `orders/paid` and sync. It ignores older figures. It
   refuses, and logs by reason only, a wrong currency, malformed money, a net payment that does not add up, more refunded than received, an unknown
   status, and money held on an authorized, expired or voided order. A refusal never stops the operational part of the update.
3. **Sync** reads the same figures in a separate query and also refreshes orders it already knows. If that query fails, orders still sync.
4. **Refunds** (`refundMoney`) record successful transactions, tax and shipping included. A pending refund counts zero until Shopify's order total includes
   it. Without transactions, the refund's lines are used as before.
5. **Discounts.** A line is worth its price less every discount allocated to it, for webhook and synced orders. The revenue view returns the exact line
   total when the unit price is only its rounding. Rows without such a difference keep their value (tested against both view definitions).
6. **Same variant on several lines** is one revenue unit with all quantities and totals, so demand and the sale movement count every unit.
7. **Metrics.** Paid revenue (operational snapshot and "Revenue today") follows rule 9 per order. The daily figure is also recomputed with the shop
   snapshot, and a day left without paid orders returns to zero. `at_risk_revenue` keeps its name and is what customers still owe, cancelled orders
   excluded. Operational exposure stays in `blocked_revenue` and the SLA figure; the "waiting over 72 hours" insight now uses the SLA figure.
8. **Present values shown** on the order page and list, order, finance and outbound exports, search, customers, blocked, shipped and address-resolution lists,
   Pack, dispatch, scan results, the invoice, SLA value and alerts. **Kept at creation value:** finance facts, order facts, the daily brief.
9. **Recovery** (`npm run repair:shopify-order-financials`, confirmation GH-1388). Dry run by default. Execution needs named orders and the digest of an
   unchanged plan. It restores figures, refund money, discounted line prices and same-variant units. A change of demand after work started is blocked,
   and a sale movement that counted too few units is only reported. **Not executed anywhere outside tests.**

### Decisions made during implementation (for the reviewer)

- A shop's unpaid orders now read `pending` or `authorized`, Shopify's words, once figures arrive. The export filter `unpaid` includes them.
- A newer webhook that states a status without collected money leaves the collected figures unknown until the next update. A `paid` order then counts
  its net merchandise revenue; any other status counts zero.
- Existing behaviour, unchanged: each accepted update of an order nobody has worked on records a revision, because the revision fingerprint includes
  Shopify's update time. The financial writer adds none.
- Orders are created from three sources: the webhook, sync, and the order fetched when a fulfilment arrives before its order. All three read line
  discounts; the last two queries had not asked for them.

### Verification (local, 2026-12-23; `SAME_SESSION_VERIFY`, simulated Shopify)

| Check | Result |
|---|---|
| AMD-2 suite before implementation | 20 failed, 7 passed |
| AMD-2 suite, final code | **71/71**, including migration 0286 up, down and view comparison |
| AMD-1, D6, amendment and pulse suites | 172/172, before the last discount change. D6 webhook and AMD-1 line identity rerun after it: passed |
| 93 affected integration suites and the outbound export contract | 80 pass. **14 fail with exactly the same tests on deployed main** (`5dc58dd85`); none fails only here |
| Contract tests, backend typecheck, test ownership | 1971/1971, 0 errors, UNOWNED=0 and MULTI_OWNED=0 |

- **The 14 suites failing on main too:** `opening-balance-physical-capacity-1145a`, `stock-protection-monitoring-evidence`, `first-entry-readiness`, `sla-treatment`,
  `returns-schema-drift-01`, `catalog-lifecycle-gh1262`, `sourcing-targeted-contract`, `sourcing-worklist-contract`, `cancellation-unwind-pick-concurrency-r0-1`,
  `live-activity-spatial-truth-c2e`, `pack-commercial-b1-claim-race`, `pack-gate-1086`, `pick-exception-allocation-1049`, `release-regression-completion`.
  The two sourcing suites passed in main's CI run 51128558933, so their local failure has a local cause that was not identified.
- **CI registration:** the AMD-2 suite is in "Run SMB merchant stress regressions" (job `regression-fulfilment`), checked by listing. GitHub CI has not run.
- **Test changes:** the F4 isolating case now arranges Shopify's status instead of `payment_state`. Four new tests were corrected while being written, after wrong
  assumptions of mine. No existing suite was changed for AMD-2.

### Findings outside AMD-2 (reported, not changed)

- **CI blocker, from D6:** 33 tests in `tests/unit/backend/workers/registered-worker-lifecycle.test.ts` fail because its database mock lacks `orderByRaw`, which D6
  added in `shopifyRecountCorrectionSync.service.ts`. CI runs this file. D6's report missed it.
- **Two script tests outside CI:** `test:shopify-canonical-repair` and `test:shopify-canonical-rest` each fail one case. Both expect line IDs in the format AMD-1 replaced;
  the second also lacks AMD-2's new `discountedTotal` field.

### Limits

- Orders and refunds from before AMD-2 keep their old values until an update, a sync (order figures only) or recovery. A rebuild from events restores only what events carry.
- That `totalReceivedSet` excludes authorizations is inferred from Shopify's definitions. The writer refuses held money on an authorized order in case it does not.
- Sync reads at most 20 lines per order (existing). Tax-inclusive prices are untested. The customer privacy export does not include the new columns.

### Recovery (needs separate production authorization; order 1011 last)

Dry run: `npm run repair:shopify-order-financials`. Execution adds `--apply --order-ids=… --plan=<digest> --confirm=GH-1388`.

### Efficiency record (for CONTEXT-ECONOMY-01)

- **Resource contention, my error.** Five integration shards ran together from about 10:15 to 11:01, with a dependency copy and backend build beside them. The laptop became
  unresponsive: load average 17.9 on 8 cores, 9.2 of 10 GB swap used, test container at 757% CPU, and the build killed for lack of memory.
- **It was slower and less reliable.** `shopify-fulfillment-line-integrity-033` took 1,073 s in five shards and 44 s alone; the quarantine suite 268 s and 23 s. Seven suites
  failed only through contention and passed alone. One shard then ran 19 suites in under 5 minutes and 10 baseline suites in under 2.
- **Recovered without repeating finished work.** Three unfinished runs were stopped after their logs were saved, and their databases were dropped by the harness.
- **Rule of thumb for this laptop (proposal):** one integration shard at a time, and no build beside it.
- **Elapsed:** 85 minutes from start to final verification, about 46 of them in the contended run. Two context compactions, after which reader and metric files were read again.

### Outstanding before Release B certification

Independent review of AMD-1, D6 and AMD-2 together, including migrations 0285 and 0286; the D6 CI fix above; merchant-accessible reconciliation and private data in logs
(both from D6); mandatory governance updates; GitHub CI; order 1011.

## L2 — Release B: bounded correction and regression reconciliation (2026-12-23)

**State: implemented and verified locally; not committed. Independent review outstanding.** `SAME_SESSION_VERIFY`, simulated Shopify.

### Paid revenue (GH-1388, rule 9 superseded)

The owner removed the minimum-value formula as a contract deviation and directed that no replacement definition be invented.

- Paid revenue is **net merchandise revenue** of the orders that count. Collected money neither decides nor limits it. `paidRevenue` is deleted.
- Which orders count is decided by payment status alone (`hasPaidRevenue`): `paid` and `partially_refunded` count; `partially_paid`, or no
  stored status, counts if the order was once paid; unpaid, authorized, expired, voided and fully refunded count zero.
- **Agent reading, for owner confirmation:** the two partial statuses. Under the removed rule collected money settled them.
- Affected outputs, verified: "Revenue today" and its change from yesterday, the daily revenue figure, and `pending_revenue` in the
  operational snapshot (read by Order Nexus). Collected, refunded and outstanding figures are unchanged.
- **Consequences:** a refund that names no line no longer lowers paid revenue unless it refunds everything. A paid order edited upwards counts
  its new merchandise value although part is uncollected, and that part also appears as outstanding (the #1011 shape). A deposit counts zero.

### Regression reconciliation

- `registered-worker-lifecycle.test.ts`, 33 failures: **the mock was defective.** `orderByRaw` is valid Knex and the real-database RC04 suite
  runs that path. The mock now supports what the D6 guard uses, with the real guard running. 65/65.
- `test:shopify-canonical-repair` and `test:shopify-canonical-rest`: **stale expectations.** Line IDs are canonical GIDs (AMD-1) and a line
  carries `discountedTotal` (AMD-2). Expectations updated, coverage unchanged: 12/12 and 2/2. Both stay outside CI, as on main.

### Materiality assessment

| Item | Finding | Disposition |
|---|---|---|
| Privacy export | Confirmed omission: it exported creation total and "was paid" only | **Corrected** under D09: present status and figures, and a `refunds` list (`refund_executions`) |
| 20-line sync limit | Confirmed, also on main: sync took 20 lines, the early-fulfilment fetch 100, neither checked for more. Lost lines meant missing demand, picks, stock deduction and net revenue. Shopify's money figures were unaffected | **Corrected:** further pages are read; if that fails or the order changes meanwhile, the sync fails and stores no order |
| Tax-inclusive prices | Shopify's total, tax and money figures are stored as stated and nothing adds tax on top. Net merchandise revenue and margin **include VAT** for tax-inclusive shops and exclude it otherwise (existing, also on main) | Owner decision needed on the revenue basis; deferred to GH-1117. Not an AMD-2 defect |

**Unverified:** whether a tax-inclusive refund line `subtotal` includes tax. If it does not, netting a refunded line leaves its VAT in revenue.
Shopify's pages found did not say, and no provider call was authorized.

### Verification

- 12 affected integration suites, one shard, `scripts/ci/local-integration.sh`: **178/178**, including AMD-2, the privacy export and the sync suites.
- Contract tests 1971/1971; backend typecheck 0 errors; `test:config` UNOWNED=0, MULTI_OWNED=0.
- **CI registration:** no suite added. New cases went into registered suites. GitHub CI has not run.
- Changed expectations: the deposit and amount-only refund cases now expect the rule above; one upward-edit case added.
- Not proven: the paging of the early-fulfilment fetch has no end-to-end test (shared helper and query text only). The new paging and export
  cases were not run against the old code.

### Limits and recovery (production, separate authorization)

- Orders already stored short stay short: a repeated sync refreshes only their figures. Read-only candidates are `orders/sync` events with
  exactly 20 line edges (or 100, from the early-fulfilment fetch); only a provider read can confirm one.
- Line collection is one extra request per 100 lines for each order over the first page.

### Efficiency record

- About 15 minutes elapsed. One integration run, no rerun: 116 s (build 56 s, migrations and tests 55 s). No heavy runs overlapped.
- Load average peaked near 6 (10.5 at start, before any run). Swap was already 7.6 GB used at start; free swap fell to 0.9 GB during the shard.
- Unit file run twice (red, green); contract tests and typecheck once each.

### Outstanding before Release B certification

Independent review of AMD-1, D6, AMD-2 and this correction, including migrations 0285 and 0286; merchant-accessible reconciliation and private data
in logs (both from D6); mandatory governance updates; GitHub CI; owner confirmation of the partial statuses; order 1011.

## L2 — Release B: AMD-2 closure and freeze (2026-12-23)

**State: AMD-2 implementation frozen; not committed; not certified (independent review outstanding).** It reopens only for a defect found by that
review or CI, or a confirmed launch blocker.

### Order ingestion and fulfilment eligibility: preserved

Source comparison with deployed main `5dc58dd85`. AMD-2 adds no writer of `payment_state` and changes no query that decides eligibility.

| Order in Shopify | Ingested | Reserve, pick, pack, ship | Counted in "ready to ship" |
|---|---|---|---|
| Unpaid, authorized, partially paid (never fully paid) | Yes, before and after | Not gated on payment, before and after | No, before and after (`payment_state` stays `unpaid`) |
| Paid | Yes | Yes | Yes (`orders/paid` sets `payment_state`) |
| Draft | No: no draft subscription or query; only a completed draft becomes an order | — | — |

The one visible change: payment status now shows Shopify's word (for example `partially_paid`) where it showed `paid` or `unpaid`. No screen
branches on it.

### Financial figures a merchant can see

| Surface | Figures | Verdict |
|---|---|---|
| Order flow, detail, outbound, search, Pack, dispatch, scan, invoice | Shopify's present total, subtotal, tax, payment status | Correct (AMD-2 suite) |
| Order flow summary | Held and releasable sums | Sums correct; currency symbol finding below |
| Overview, first-run Overview | Blocked, past-SLA and awaiting-inventory values; "potential impact" (SLA value) | No AMD-2 inaccuracy |
| Returns | Money refunded, revenue and margin lost | Follows ratified rule 10 |
| Exports: orders, outbound, returns, products | Present totals and status, refund money, stock cost | Correct |

**Computed but not drawn anywhere:** "Revenue today" and its change, outstanding payments, and pending (paid) revenue. `FirstInsightBanner` is not
used; Finances, Cash Flow and the post-activation Customers routes are off. The paid-revenue rule, including the two partial statuses the owner has
not confirmed, therefore has no merchant-visible effect today. It stays as built; deferred to GH-1117.

**No confirmed launch-blocking inaccuracy.** No production source changed in this closure.

### Early-fulfilment pagination: verified

New case in `c1-shop-row-serialization.test.ts`, through the signed `fulfillments/create` route with a faked provider: 103 lines are all stored; a
failed second page returns 500 and stores no order; the redelivery then stores all lines. **13/13.** CI: the suite already runs in "Run Shopify privacy
lifecycle and erasure integration". This closes the gap recorded under "Bounded correction".

### Deferred

| Finding | Where | Reason not blocking (agent assessment) |
|---|---|---|
| Held and releasable sums, Returns amounts and first-run "potential impact" show `$` whatever the shop currency (also on main) | GH-1341 | Amounts are right, order rows show their own currency, and USD review stores are unaffected. No confirmed App Review requirement in hand |
| Revenue and margin tax basis | GH-1117 | Owner decision; predates AMD-2 |
| Paid-revenue treatment of partial statuses; unrendered revenue figures; dormant Finances | GH-1117 | Not visible |

### Efficiency record

About 10 minutes. One integration run of one suite, 42 s with the build cache, no rerun; contract tests and typecheck not repeated because no
production source changed. Load average peaked near 5; swap stayed at about 7.5 GB used, as before the run.

### Outstanding

Unchanged from "Bounded correction", less the pagination gap and the partial-status confirmation (deferred): consolidated independent review of
AMD-1, D6, AMD-2 and the correction, including migrations 0285 and 0286; D6 merchant-accessible reconciliation and private data in logs; mandatory
governance updates; GitHub CI; separately authorized production recovery; order 1011.

## Release B: merchant-facing order identity (2026-12-23)

Status: implemented locally on `feat/release-b` (base `5dc58dd85`), uncommitted. Same-session verification only. Not independently reviewed, not in CI,
not deployed. No production access.

### What changed

- `external_order_identity_map.external_order_name`: nullable, filled once from Shopify, never replaced or cleared, never derived from the numeric ID.
  Migration `20270111120000_0287_shopify_order_name.ts` (additive).
- Filled by order webhooks, sync and repeated sync, early-fulfilment fetch, and `orders/updated`.
- Shown and searchable through one display rule: the name as Shopify states it; while unknown, `ID <numeric id>`; with neither, the internal reference.
  The owner accepted the `ID` wording on 2026-12-23.
- Surfaces: order lists and details, global and outbound search, scan resolution, picking, batches, packing, packed orders, shipping problems,
  returns, Problem Center, sourcing, CSV exports (`order_number`), invoice PDF, new-order alerts, carrier label order number, mobile scanner.
  Unrouted or dormant screens were left unchanged.

Documentation: one Help note (`understand-shopify-sync-and-resync`) and the order identity fields in `docs/blueprints/OrdersModule.md`.

### Recovery for existing orders (not run)

0287 backfills from stored `orders/create`, `orders/sync` and `orders/paid` payloads, newest first, matched per shop, only where the name is empty. It
lifts forced RLS on the two tables inside the migration transaction and restores it. No provider call. Orders whose stored payloads carry no name stay
`ID …` until a later sync or update. Running it in production needs separate authorization.

**Kept for the consolidated independent review:** migration 0287, `tests/integration/shopify/order-name-identity.test.ts` (backfill per shop, two shops
with the same name), and the privacy effect: the name is not treated as personal data, so it survives customer redaction; shop erasure removes the row.

### Deferred

| Finding | Where | Reason not blocking (agent assessment) |
|---|---|---|
| Invoice PDF may fail on names or addresses outside Latin-1 (unverified, predates) | GH-1393 | Post-launch by owner direction |
| Privacy review download lists orders by numeric ID only | GH-1394 | Shopify's data request identifies orders by that ID |
| Pack session V17 expects `printed`; the route only writes `printing` (predates; suite not in `db-regression-targets.json`) | GH-1395 | Deliberate route behaviour, unchanged by Release B |
| 17 web type errors, none in files changed here | — | Owner determination: established pre-existing. No baseline comparison was run |

### Verification

| Check | Result |
|---|---|
| New integration suite | RED 7/7 failed, then 7/7 passed |
| 22 affected integration suites, one shard | 20 suites, 373/375 tests. Search failure was an old fixture without a name (fixed, 4/4 on rerun); the other is GH-1395 |
| Frontend | First run: 27 of 196 suites failed. All 27 then passed (21 needed the new field in fixtures, 5 were load only, 1 was a dropped `#` fallback in the pack screen, restored) Pack suites 31/31, 252 tests |
| Contract | 114/116, two CI inventory failures from the incomplete registration; both pass after it was completed (53/53) |
| Invoice unit suite | 5/5 |
| Types | backend 0, migrations 0, mobile 0, web 17 (none in files changed) |
| CI ownership | `UNOWNED=0`, `MULTI_OWNED=0`; suite registered in `db-regression-targets.json` and `ci-security.yml` |

Existing tests changed only by adding the order name to fixtures (21 web files, one search file); assertions unchanged. Corrections made between RED and
GREEN: one missing provider mock added, one wrong expected label and one wrong CSV column name fixed in the new suite.

Not covered: no browser or device walkthrough; the full integration and unit inventories are left to CI.

### Efficiency record

About 45 minutes of work to this point, one context compaction. Integration: four runs of the new suite, one 22-suite run (7 min), one single-suite
rerun. The first web run used four Jest workers and made the workstation unresponsive (load average about 24, swap 8.3 of 9.2 GB); it was followed by
single-worker runs only.

### Outstanding

Consolidated independent review (AMD-1, D6, AMD-2, correction, Release B; migrations 0285, 0286, 0287); GitHub CI; D6 merchant-accessible
reconciliation and private data in logs; mandatory governance updates; separately authorized production migration and recovery; order 1011.

## Release B: GH-1024 paid draft orders (2026-12-23)

Status: audit accepted by the owner. No code change. Pre-certification acceptance **passed 2026-12-24** (last section); GH-1024 stays open for the post-deployment part.

### Owner decisions

1. The original draft-specific ingestion defect is **not established**.
2. A controlled paid-draft webhook acceptance is **mandatory before Release B certification**.
3. The full lifecycle is verified by reusing the planned post-deployment fulfilment acceptance (the "one fulfilled order" of the L2 schedule,
   step 8), with a completed draft as that order. No separate exercise.
4. The confirmed missing-create recovery weakness is reconciled against existing issues, and logged separately only if necessary.
5. No recovery implementation is authorized unless material pre-launch necessity is established.

### Basis (`SOURCE_FINDING` unless stated)

- The June count (63 `orders/paid`, 1 `orders/create`) does not isolate drafts: initial sync writes `orders/sync` plus `orders/paid`, each unresolved
  payment adds up to three deferred copies, and the handler then dropped `orders/create` at the plan cap (fixed in `c0b03d79c`). Which of these, or a
  missing subscription, affected the three June orders is unknown.
- Order 1011, with a custom line and manually marked paid, had `orders/create`, `orders/paid` and `orders/updated` processed in production on
  2026-12-22. Its draft origin is not recorded, so this is strong evidence, not proof.
- Shopify documents that completing a draft creates an order and that `ORDERS_CREATE` occurs whenever an order is created. The pages read do not link the two.
- Once `orders/create` arrives there is no draft-specific path. Custom lines keep the order out of warehouse release (`PARTIALLY_MAPPED`), as designed.

### Missing-create recovery weakness

For any order, if `orders/create` never arrives, `orders/paid` is deferred three times and then skipped, so the order is absent until a full sync or a
fulfilment webhook recovers it. **Reconciliation:** GH-1024 already describes this gap and its fix idea, so it stays the owner and no new issue was
opened. GH-1102 covers a different cause (stale or missing subscriptions), not recovery of an order already missed; GH-1100 is closed. When GH-1024 is
ready to close, this weakness needs its own disposition first.

### Acceptance still required

| When | Check | Pass |
|---|---|---|
| Before Release B certification | Complete one controlled draft as paid, stocked product, no custom line, not order 1011 | `orders/create` and `orders/paid` processed; one order with correct lines, shown paid |
| After Release B deployment | The planned fulfilment acceptance, on a completed draft | Demand and stock change once; fulfilled in both systems |

Both need separate execution authorization. If `orders/create` does not arrive, return the materiality decision to the owner.

## Release B: GH-1234 line-level shortage approval (2026-12-23)

Status: corrected and locally verified (`SAME_SESSION_VERIFY`), uncommitted. **Frozen for the consolidated independent review.** GH-1234 stays
open until that review and release. Risk tier HIGH; not claimed ready for certification.

### Defect and correction

Pack eligibility read the approvals of an order without their line, so one approved line released every short line of that order. Approving a line that
was not short did the same. The picked-quantity limit still held, so no missing unit could be packed, but a short order could ship without the owner's decision.

Correction, in `packEligibility.service.ts` only: every short line needs its own approved partial-shipment decision. A hold on any line still holds the
order. Orders already packed keep the former rule, so their batches can still complete. Quantity limits, exception cycles and amendment holds are
unchanged. No migration, API or UI change.

### Evidence (real PostgreSQL, one shard)

| Run | Result |
|---|---|
| RED: new suite, old service | 2 failed as intended (A approved with B missing or pending; healthy line approved), 4 controls passed |
| Three neighbour suites, old service | 29 of 29 passed |
| GREEN: the identical new suite and the three neighbours, corrected service | 35 of 35 passed |
| Pack exception-cycle unit suite; CI contract suites | 21 of 21; 368 of 368 |
| Backend type check; test ownership | 0 errors; `UNOWNED=0`, `MULTI_OWNED=0` |

The new suite and the three neighbours (`pack-gate-1086`, `pack-decision-access-correction-001`, `pack-decision-integration-r7`) are registered in CI
target `warehouse-execution-integrity`, each exactly once. After that registration: affected CI contracts 223 of 223, `UNOWNED=0`, `MULTI_OWNED=0`; the
integration evidence above was reused, not rerun. GitHub CI has not run.

### Can a shortage change after it was approved?

No material gap found. Pick writes and Pick exceptions are refused once Pick is complete (tested). A Pack-stage missing-item report changes no approval or
quantity limit (tested). Shopify quantity changes hold the order, and a new exception cycle ignores earlier approvals (`SOURCE_FINDING`). Approvals store
no quantity, so this protection rests on those fences.

### Superseded claims

The October 2026 comments on GH-1234 certify a correction that was never committed; it is in no Git ref. They are historical only and are not evidence for Release B.

### Findings and where they belong

| Finding | Disposition |
|---|---|
| The three neighbour suites were in no CI target, and their short-pick setup had silently broken | Resolved: setup repaired, assertions unchanged, suites registered |
| A hold recorded on an order with no Pick deficit does not block it (pre-existing) | Deferred to GH-1235, which already asks whether such holds are allowed |
| `/pack-complete` expects full ordered quantity, so an approved partial order completes its batch only by automatic closing (pre-existing) | Deferred to GH-1335, which owns authorized partial fulfilment |
| Approvals store no quantity | Deferred to GH-1335 (quantity-aware evidence); safeguards below go to the independent review |
| Governance update for GATE-ECONOMY-01, CONTEXT-ECONOMY-01 and RESOURCE-ECONOMY-01 | Done 2026-12-24; all three are in the workflow |

No new issues were opened.

### For the consolidated independent review: approval validity

An approval names a line, not a quantity. It stays valid only because the shortage cannot change afterwards. Please confirm each safeguard:

1. Pick scans and exceptions are refused once Pick is complete (tested for exceptions).
2. A Pack-stage missing-item report changes no approval or quantity limit (tested).
3. A Shopify quantity change puts the order on hold (`SOURCE_FINDING`).
4. A new exception cycle ignores earlier approvals (`SOURCE_FINDING` for this path; the cycle's own unit suite passes).
5. Every released batch has allocations, so Pick completion accounts for every unit (`SOURCE_FINDING`); batches without allocations are legacy only.
6. Already-packed orders keep the former any-approval rule, only so their batches can complete (tested).

Customer-led shortage handling is post-launch and recorded on GH-1385.

## Release B: D6 review settlement (2026-12-23)

Status: implemented and locally verified (`SAME_SESSION_VERIFY`), uncommitted. **Frozen for the consolidated independent review.** Risk tier HIGH; not
claimed ready for certification. Issue GH-1391. Migration 0288. Rules in use: `docs/playbooks/inventory_recount_playbook.md`, "Counts under an open stock review".

### Ratified contract and what it supersedes

The owner ratified D01–D08, Q1–Q4, R17 and the regression contract R01–R24 on 2026-12-23. While a product has an open stock review:

| Earlier rule | Now |
|---|---|
| RC04 / OD2: a count that differs on stock tracked by unit, or on stock no clean count verified, is refused | A shortage is settled with proof: whole-set replacement of opening records, an exact sealed scan, or two matching counts of stock never tracked by unit |
| GH-1372 D2: cohort supersession and scan retirement only for an opening-inventory correction | Also for a count under an open stock review. The receipt or capture then names no opening correction, and the database checks the review |
| 0239 clarification 2: a held correction never leaves its state automatically | Unchanged. It may now end as `reconciled`, by a person's matching comparison, and can then never be published |
| Frozen D6: a later fulfilment of a line whose earlier units went to review could be deducted twice (Q4) | Corrected in `unexplainedLosses` (`fulfillmentStockEvidence.service.ts`); a matching count closes the review |
| Free Stow accepts unit sets from opening counts only | Also sets reissued by this settlement. Registering such a set in a Problem Bin is still refused by the database |

Without an open stock review every earlier refusal is unchanged (tested). Surpluses on unit-tracked stock stay refused.

### Merchant journey

Problem Center "Count these bins" → count, with a unit scan when labels identify the units → review and Apply → "Check Shopify quantity" → "Check again" until it
matches. The reminder stays in the Ops Console until then. LaSyncro reads Shopify and never writes to it here.

### Evidence (real PostgreSQL, one shard)

| Run | Result |
|---|---|
| RED, unchanged logic: R18 first | Failed as intended (stock 8, not 9) |
| RED, unchanged logic: settlement suite | 17 of 22 failed: 14 causal, 3 fixture faults (R20 and both R17 cases have no clean causal RED) |
| GREEN: `d6-review-settlement` 25, `d6-shopify-stock-check` 13 | 38 of 38 |
| 11 neighbour suites (D6 webhook, conflict, RC04, GH-1372, line integrity, C2 erasure interlock) | 238 of 238 |
| Free Stow, member activity, M3 privacy | All passed |
| Frontend: 90 affected suites; after the browser findings, 81 suites | 1,070 of 1,070; 970 of 973, then the 3 corrected and the affected 319 of 319 |
| Contract suites | 1,970 of 1,971, then the CI suites 187 of 187 after moving one registration |
| Types; test ownership | Backend 0; frontend 17, all present before; `UNOWNED=0`, `MULTI_OWNED=0` |

The Shopify comparison had no RED run: its routes did not exist. GitHub CI has not run.

**Migration 0288.** Refuses to roll back once a count has settled a review or a correction was reconciled, and leaves row security forced. With no such evidence
it rolls back and applies again (tested as the migration role, always undone).

**Browser** (real frontend and API, disposable database, Shopify reads simulated). Unlabelled, desktop: 10 → 9, ten records replaced by nine, Shopify 11 then 9.
Labelled, phone width: 3 → 2, only the unscanned unit retired. Three Shopify reads, no write. It found two defects tests had missed, both corrected: the reminder
was missing from the Ops Console, and an internal reference was shown as a problem label. Not covered: a real Shopify store, a camera or a hand scanner.

### Changed expectations

- `ops-console-model.test.ts`: the exact list of console alert types gains `shopify_stock_check` (22 types), as Q3 requires a lasting reminder.
- Two new fixtures used a negative `manual_adjustment`, and one counted untracked stock once; both contradicted existing rules and were corrected before GREEN.

### Findings for separate disposition (not changed here)

| Finding | Evidence | Proposal |
|---|---|---|
| **Shop erasure is incomplete once a shop has a fulfilment.** Migration 0285 (AMD-1, uncommitted) replaces the guard of `order_line_shopify_fulfillments` without the erasure exception 0266 gave it. Those rows, their orders, products and variants stay, and the request ends in `SHOP_ERASURE_RESIDUAL` | Reproduced. It is the only in-scope delete guard without the exception. Deployed code is not affected | **Corrected 2026-12-23**, see the next section |
| **A fulfilment from any Shopify location deducts warehouse stock.** Nothing on that path reads `location_id` | Reproduced with an unrelated location, same result as the control | Owner decision: matters for shops that also ship from another location |
| GH-1082 (G3), GH-1377 (G4) | A product recorded in no bin has no count to offer; an unrelated open task still blocks a count | Deferred by the owner |

### Limits

- A held correction the merchant never compares stays open, and visible.
- Orders LaSyncro never received cannot be allowed for in the comparison.
- The comparison is correct at the moment it is made; the screen withdraws it after five minutes.
- The comparison needs the correction's warehouse to be the connected Shopify location.

## Release B: migration 0285 keeps shop erasure (2026-12-23)

Status: corrected and locally verified (`SAME_SESSION_VERIFY`), uncommitted. The owner reopened only this AMD-1 guard; it is **frozen again for the
consolidated independent review**. Risk tier HIGH (privacy). Owner issue GH-1387. GH-1076 stays closed: its deployed contract is unchanged.

**Cause.** 0266 adds a shop-erasure exception to every delete guard. 0285 replaced the guard of `order_line_shopify_fulfillments` from its 0238 text,
without that exception, in UP and in DOWN. 0285 was never deployed.

| | Deployed (0238 + 0266) | 0285 before | 0285 now |
|---|---|---|---|
| Delete, ordinary | Refused | Refused | Refused |
| Delete, inside a verified erasure of the row's own shop | Admitted | **Refused** | Admitted |
| Update, inside such an erasure | Admitted without checks | Identity and link checks apply | Identity and link checks apply |
| DOWN | n/a | 0238 without the exception | The deployed text, exactly |

The exception admits deletion only, unlike 0266's general text. No foreign key of this table sets a column to NULL, so erasure never updates these rows,
and the checks 0285 adds can never be skipped.

**Evidence (real PostgreSQL, one shard).**

- RED on the unchanged migration: the erasure ended in `SHOP_ERASURE_RESIDUAL`, first in the D6 suite and again in the new AMD-1 test.
- GREEN: 121 of 121 in six suites (three AMD-1, ledger 033, M3 privacy, D6 Shopify comparison). Backend types 0 errors.
- New in `order-fulfillment-link-repair-amd1.test.ts`: a verified `shop/redact` erases a shop with linked and unlinked fulfilments and leaves another shop
  unchanged; the runtime role and the table owner cannot delete a row outside its own shop's erasure; identity and link checks hold inside one; DOWN gives
  the deployed guard text exactly and UP returns.
- The D6 suite again asserts that the whole erasure finishes. Test only; D6 code is unchanged.
- The historical-erasure and interlock suites do not use this guard. They passed the same day, before the correction, and were not repeated.
- CI: the suite was already registered once ("Run SMB merchant stress regressions"). A change to a migration selects full certification. GitHub CI has not run.

**Added to the independent review:** the guard's erasure exception in 0285 (UP and DOWN), its deletion-only scope, and migration 0289 (below).

## Release B: migration 0289, privacy-record privileges (2026-12-23)

Status: implemented and locally verified (`SAME_SESSION_VERIFY`), uncommitted, **frozen for the consolidated independent review**. Risk tier HIGH (privacy).

0289 states the 0266 contract as explicit table privileges, and stops the migration if they do not hold: only the redaction executor writes erasure
sessions, erasure records, redacted-customer records and redacted-order links; the application role reads the last three. Grants only: no table, function,
policy or row changes. DOWN keeps the privileges; no release writes these tables as the application role.

Evidence (real PostgreSQL): 178 of 178 in seven suites on the final migration (M3, D03, lifecycle, completion and historical privacy, erasure interlock,
post-erasure reinstall). Earlier the same day, before the last three tables were added: 225 of 225 in eight suites, including AMD-1 repair with 0285, D6
settlement with 0288 and the opening-supplement migration. Backend types 0 errors. New tests are in `shopify-privacy-m3-1076.test.ts`, already registered in
CI. GitHub CI has not run. The owner holds the supporting review notes.

## Release B: fulfilment-location authority (2026-12-23)

**State: engineering frozen, uncommitted; independent review pending.** Final results are in "Final checkpoint" below, which supersedes the BLOCKED states and counts recorded on the way. Risk tier HIGH (inventory).
Issue GH-1391. No migration. Evidence class `SAME_SESSION_VERIFY` / `SIMULATED_TEST`. Independent review outstanding.

### Rule (owner-ratified)

Shopify decides what was fulfilled; order status and demand follow it. Warehouse stock is deducted only for units Shopify fulfilled from a mapped warehouse's
Shopify Location. Units fulfilled from another Location give up their reservation and leave stock alone. Units without location authority (no mapping, no
location, two Locations for one fulfilment, or no fulfilment record, as in a sync backfill) are not deducted and go to the existing stock review.
The rule is applied in `removeFulfilledUnits`, which every deduction path uses. The location is read from all events received for a fulfilment, so the
line-repair replay needed no change.

### Evidence (real PostgreSQL, one shard)

| Run | Result |
|---|---|
| `order-fulfillment-webhook-d6`, final tests, earlier service | 13 of 47 failed, the location cases |
| `order-fulfillment-webhook-d6`, corrected | 47 of 47 |
| Backend types; test ownership | 0 errors; `UNOWNED=0`, `MULTI_OWNED=0` |
| 14 neighbour suites, corrected | 34 of 249 tests failed, in 8 suites |
| Those 8 suites, earlier service | 128 of 128 |
| Those 8 suites, diagnostic: units without authority deducted as before (temporary, reverted) | 128 of 128 |

The diagnostic shows the 34 failures come only from fixtures that supply no location authority. GitHub CI has not run.

### Outstanding

Fixtures in these suites need a mapped warehouse and a fulfilment location, or a fulfilment record for direct calls. Needs approval to edit them.

- In CI: `order-fulfillment-link-repair-amd1`, `d6-review-settlement`, `fulfillment-reconciliation-conflict`, `fulfillment-physical-removal-temporal-contract`.
- Not in CI: `shopify-fulfillment-line-integrity-033`, `shipment-integrity-hardening-035`, `batch-cancel-owned-reservation-r0-1`,
  `reservation-unwind-batch-cancel-concurrency-r0v1`.

### For the independent review

- A shop with no mapped warehouse now gets a review for every fulfilment of unpicked units. Check which installed shops are unmapped before release.
- A line reserved as one allocation and partly fulfilled from a mapped Location still raises the existing partial-allocation review.
- Deductions made before this rule are not repaired.
- Confirm that privacy redaction keeps `location_id` in stored events (not tested).
- The Shopify stock comparison for units picked here but fulfilled elsewhere was not examined.

### Fixture correction (2026-12-23)

**State: BLOCKED on one contract decision.** Fixtures only in the 8 suites above; no production change, no assertion changed or removed.
Webhook suites now map their warehouse and send the fulfilment's Location; suites that call the service directly now record the Shopify
fulfilment first. One shard: **127 of 128**. This supersedes the failing count above.

The remaining case is `shopify-fulfillment-line-integrity-033` S14 (not in CI). It expects an order-level sync backfill with no fulfilment record to
deduct every line. The ratified rule forbids that: such a backfill has no location authority. No legitimate fixture can supply one, so S14 is unchanged.

Local custody is covered by the earlier `order-fulfillment-webhook-d6` run (47 of 47, case L9: fulfilled elsewhere after a local pick); that suite
and the service are unchanged since.

### Final checkpoint (2026-12-23)

Recorded from the owner's checkpoint; nothing was rerun when this was written.

| Contract | Final result |
|---|---|
| `order-fulfillment-webhook-d6` | 47 of 47 |
| Eight neighbour suites | 128 of 128, cumulative across runs, not one run |
| `shopify-fulfillment-line-integrity-033`, final run | 27 of 27 |

S14 changed after the fixture correction: it now covers only the partial historical backfill. Its assertion that a complete backfill deducts every line was
removed, because the ratified location rule forbids it. Engineering is frozen. Independent review is outstanding; GitHub CI has not run.

## Release B: D1 deferral, D2 gate and GH-1102 reconciliation (2026-12-23)

Audit only. No source, test, production or GitHub change.

### D1

**Deferred by the owner** (recorded from the owner's brief of 2026-12-23). D1, the false registration failure, leaves Release B and is not
reopened without a demonstrated release blocker. It supersedes D1 in roadmap item 5 and in the scope proposal (B3), and the "no false
registration failure" pass condition in acceptance step 8. The cause of D1 is not recorded in this ledger.

### D2 gate (recommendation; owner decision outstanding)

- **Finding (`SOURCE_FINDING`):** durable registration retries are not executed in production. Only `startDomainEventOutboxDispatcher` calls
  `dispatchShopifyWebhookRegistrationRecoveryOnce`; only `worker-entry.ts` starts it; production runs `server.js` alone (`Dockerfile`,
  `fly.toml`), whose bootstrap starts the Shopify sync-intent loop only.
- **Consequence:** reconciliation still runs inline at OAuth and after a successful sync. A retryable failure in both leaves subscriptions
  missing until a later reconnect or sync, with an `OPEN` row, a failure log and no `UNRESOLVED` alert. Permanent failures are escalated
  without the worker.
- **Materiality:** consequence substantiated (a missing `orders/create` subscription loses order intake). **Pre-launch necessity:** not
  substantiated. No occurrence is recorded; the last production reconnect showed 13/13 webhooks (B3). **Recommendation: defer D2.**
- **If deferred:** watch for `[SHOPIFY_WEBHOOK_REGISTRATION_FAILED_NON_FATAL]` and reconnect the affected shop. `OPEN` rows persist, because
  a later inline success closes only `UNRESOLVED` rows; count them read-only before any future activation, which would claim them.
- **If required:** run only the registration recovery in its own loop in the HTTP runtime; do not start the combined dispatcher.

### GH-1102 (stays open)

This corrects the scope proposal's "likely already fixed: verify acceptance and close".

| Acceptance item | Source state at `5dc58dd85` |
|---|---|
| Canonical topic and callback set | Present |
| Reconcile at OAuth and sync; create missing idempotently | Present |
| Repair stale callbacks and duplicates, preserving unknown topics | Present; contract suite covers an outdated address (not rerun) |
| Drift observable before ingestion stops | **Partial:** logged only when a reconciliation runs |
| No indefinite subscription to an obsolete callback | **Not met:** converges only at OAuth or sync; failed attempts are not retried (D2) |
| Delivery idempotency during overlap | Ledger deduplication exists; not re-verified |

No live stale-callback acceptance has been run since the reconciliation was released.

## Release B: D2 webhook-registration recovery (2026-12-23)

**Owner authorized D2**, overriding the deferral recommended in the D2 gate above. Uncommitted and frozen for independent review.

### What changed

- `domain-event-outbox.dispatcher.ts`: a recovery-only loop (30 s interval, first run after one interval, no overlap, survives a failed cycle,
  stop waits for the active cycle). It calls only `dispatchShopifyWebhookRegistrationRecoveryOnce`.
- `bootstrap/workers.ts`: the HTTP runtime starts it under the existing `WORKER_RUNTIME` guard and drains it with the sync-intent loop.
- `registered-worker-lifecycle.test.ts`: five "webhook recovery" cases. No existing assertion changed.

Claim, lease, retry and backoff (migration 0271 and the recovery service) are unchanged, so the WR-D02 evidence is reused, not rerun.

### Verification (local, `SAME_SESSION_VERIFY`, mocked database and providers)

- RED, whole lifecycle file: 3 failed, 66 passed. The `WORKER_RUNTIME` guard case passed before the change, as a guard should. The scope case
  was then split from the loop case that had failed, so it has no separate RED.
- GREEN by name: 5 passed, 65 skipped.
- Six suites (lifecycle, process shutdown, GH-1068 sync dispatch, three bootstrap contracts): 131 passed, run before the split.
- Backend typecheck: exit 0.

### For the independent review

- A recovery run can overlap an inline OAuth or sync registration for the same shop. A duplicate create would then be rejected, which recovery
  records as permanent: a possible false `UNRESOLVED` alert, cleared by the next successful registration (`SOURCE_FINDING`, not reproduced).
- Shopify Admin requests have no timeout. A hung call stops this loop and delays shutdown until the process deadline; the lease then expires.

### Before deployment

Obtain separately authorized read-only counts of `OPEN` rows in `shopify_webhook_registration_recoveries`. Every due row is claimed after
activation, and reconciliation can create, update and delete subscriptions at Shopify.

## Release B: D4 conditional deferral (2026-12-23)

Record only. No source, test, production or GitHub change.

**D4 (overage delivery) is conditionally deferred by the owner** (recorded from the owner's GH-1396 briefs of 2026-12-23, which state that
the deferral and its conditions are ratified).

**Conditions, taken from the D4 audit of 2026-12-23.** D4 must be delivered:

1. before the first non-test merchant's first paid billing cycle ends; and
2. in any case before any paid shop reaches its included allowance.

Nothing alerts the operator to either event, so someone has to check for them while D4 is deferred.

**Confirmed by the owner 2026-12-24:** D4 is deferred until the earliest of these two events. The monitoring obligation is in "Release B: owner decisions
and governance closure" at the end.

- This supersedes D4's place in the Release B order (roadmap item 5 and scope proposal B3) only to the extent of that condition.
- Unchanged facts: over-allowance units are recorded by source design, the dispatcher that sends them does not run in production, and the
  earlier note that billing above plan volume is not true until D4 ships still stands.

## Release B: GH-1396 product-code warehouse route (2026-12-23)

Ordinary barcode-less stock can go Receive → Stow → Pick → Pack on the web without a label on every unit and without an owner override.
Uncommitted on `feat/release-b` at `5dc58dd85`. Not deployed.

- **Receive:** the hold leads with one `LSP-` product code (two copies). The operator confirms that it is in place, and the line records who
  and when. Printing alone records nothing. No unit is marked as labelled. Held units still need their own label. "Label each unit instead"
  stays available.
- **Stow:** scan the bin, scan the product code, enter a count, confirm. Only unlabelled, never-held units of that line move. The evidence is an
  operator count with no scanned unit IDs, and identity flags keep their values.
- **Retry:** each count has an operation ID, stored in the browser before it is sent. The receipt in `free_stow_operations` is bound to tenant,
  task, operator and exact payload. A repeat returns the recorded result, also after the task completes.
- **Bin warning:** a bin that already holds another barcode-less product gives a warning, never a refusal.
- **Migration 0290** adds `receive_job_lines.product_code_confirmed_at` and `_by`. DOWN refuses while a confirmation exists. 0289 is unchanged.
- **Documentation corrected:** Release does not require unit labels; the check the contract cited has no caller.

Evidence (SAME_SESSION_VERIFY, local and disposable databases only):

| Check | Result |
|---|---|
| RED before the change | R1–R10 and U1–U2 all failed (10 integration, 10 UI cases). U2 failed on the missing module, a weaker RED |
| GREEN, R1–R10 with 12 related suites | 238 of 238 |
| Six further Stow, Receive, label and Pack integration suites | 56 of 56 |
| GREEN, U1–U2 with the affected Receive, Stow and Operations UI | 716 of 716; after a last one-line change to the retry module, its 8 Receive and Stow suites again passed 147 of 147 |
| Related contract suites | 345 of 345 |
| Migration 0290: head, exact DOWN/UP, guarded DOWN, `sf_app` isolation | 4 of 4 (scratch proof, not kept in the repository) |

**Update 2026-12-24:** the visual check was done on 2026-12-23 and led to a Stow correction; see "Release B: owner decisions and governance closure".

**Outstanding:** independent review; acceptance with real printed bin and product labels (GH-1099); a visual check of the new screens and a real print in the
running app (label printing in the host page has no automated test). Mobile Stow keeps one scan per unit and has no stored retry. Slice 2 is not started.

## Release B: GH-1392 S2.1 phone sign-in foundation (2026-12-23)

A phone can sign in from a single-use QR code and hold its own session, separate from the computer. It has no authority over any task and
there is no merchant-facing entry point. S2.1 is frozen, uncommitted on `feat/release-b` at `5dc58dd85`. Not deployed. This supersedes
"Slice 2 is not started" above; S2.2–S2.4 are not started.

- **Codes and sessions:** 2-minute code; 30 minutes idle, 12 hours in total. The session row is checked on every request. A phone session can
  reach three phone routes and nothing else. Computer refresh and logout code is unchanged.
- **Identity:** the worker's own computer session, or for a code made by someone else, the worker's existing sign-in on that phone or their
  password. A Shopify founder without a password uses their own code, and the session never outlives the Shopify limit.
- **Lost answers:** the same request may be repeated for 60 seconds, only while the credentials it issued are unused. That covers one timed-out
  request and its automatic retries. Recovering does not extend the window, and at most one credential is valid.
- **Removal is permanent:** removing a member ends their phone sessions and waiting codes in the same transaction, through a trigger on
  `shop_memberships.revoked_at`, so every removal path is covered. Adding them back cannot revive one.
- **Migration 0291** adds `phone_sessions` and `task_device_locks`. The app role can only read the locks. DOWN also revokes phone sign-ins.

**Owner-approved decisions:** a different phone that reuses a started code is refused without ending the real session; idle time is extended
only by an explicit activity call; wrong passwords are limited to 5 per code and 10 per worker in 15 minutes.

Evidence (`SAME_SESSION_VERIFY`, disposable PostgreSQL, one shard at a time):

| Check | Result |
|---|---|
| RED before S2.1 | 46 of 46 failed: routes and tables missing |
| GREEN with sign-in, reset and personal-erasure neighbours | 97 of 97 |
| Admission, shop erasure and privacy suites | 75 of 75 |
| Selected contract suites; tenant-isolation script | 142 of 142; 9 of 9 |
| RED for removal: removed, then added back | the old session answered 200; the racing Start case also failed |
| GREEN for removal: S2.1, migration, admission, shop and personal erasure | 82 of 82 |
| Member removal and seat suite | 17 of 17 |
| Backend typecheck | 0 errors |

Ratified cases covered: R1–R11, R16, R21–R28. For R11 every task route is refused; matching a session to its own task belongs to S2.2.
The removal correction changed only migration 0291 and the two S2.1 test files, so the other results above are reused.

**Seven sign-in suites that cannot load** (`STALE_CONTRACT` harness, existing before S2.1): importing `server.ts` under Jest fails on
`import.meta`. They also clear whole tables without a tenant. `server.ts` is unchanged. Their invariants are covered by loadable tests:

| Suite | Covered by |
|---|---|
| `refresh-token-rotation` | `auth-session-01` D02-6, D02-7a |
| `refresh-token-transient-failure` | `auth-session-01` D02-2, D02-7c |
| `login-resets-stale-session` | `auth-login-reset-race` R3; `auth-session-01` D05-14 |
| `login-membership-invariants`, `auth-shop-membership.invariants`, `refresh-token-user-existence`, `middleware-login-bypass` | five cases added to `phone-session-1392`, which passed before and after the removal correction |

Repairing or retiring the seven files is separate work.

**Runner exit 1** (`ENVIRONMENT_FAILURE`, not a test failure): the harness requires that no `synchroflow_test_*` database remains. One does: the
GH-1396 local acceptance fixture, still running in the same runner container. Every run here dropped its own database, then stopped at that
check. No exit 0 was obtained; it needs that fixture to be stopped by its owner.

**Outstanding:** independent security review (HIGH risk) before certification; cleanup of old `phone_sessions` rows; the phone client must send
one refresh at a time, because two with different keys end the session. The development database does not have 0291.

**S2.2 needs:** explicit activation with write access to `task_device_locks`; the task types and a check that a task exists and belongs to the
worker; specific task routes opened with scope and lock checks; task actions that extend the idle limit.

## Release B: GH-1392 S2.2 device authority for Pick and Count (2026-12-23)

A phone can take over one Pick or Count from the computer, and the backend allows only one of them to write. There is still no merchant-facing
entry point. S2.2 is frozen, uncommitted on `feat/release-b` at `5dc58dd85`. Not deployed. This supersedes "S2.2–S2.4 are not started" above;
S2.3 and S2.4 are not started.

- **Activation is explicit and atomic** (`POST /api/v1/phone/tasks/activate`). It locks the task and checks shop, worker, ownership, state, role
  and session scope. Signing in, reading or a refused write never moves a task. Repeating a lost activation is harmless.
- **One device writes.** Every Pick and Count write checks the holder after locking the task row. The computer gets `TASK_ON_PHONE`; a phone
  without the task gets `PHONE_TASK_NOT_ACTIVE`. An all-work session activates each task separately.
- **Take back** (`POST /api/v1/phone/tasks/take-back`) is open to the task's worker and to anyone who may already reassign it. A phone write
  already in progress is kept; later ones are refused. Nothing is settled or reassigned.
- **Uncertain writes:** a repeated committed Count returns its one receipt. A repeated Pick is refused, and the existing outcome read shows it was
  recorded. The phone can still read outcomes after a take back.
- **Finishing** ends the hold and a one-task session. If that answer was lost, the phone's next refresh says `task_completed`. All-work sessions stay.
- **Idle limit:** saved work and activation extend it. Reads, repeats and refused writes do not. An idle phone cannot write, and the task waits for a take back.
- **Ownership changes** (Count reassignment, idle Pick takeover) end the hold.
- **Cancellation:** when the last order leaves a phone-held Pick, the same transaction ends the hold and a one-task session. The phone's next
  refresh says `task_cancelled`. An all-work session stays signed in; its Pick resume read answers `PICK_BATCH_NOT_PICKING` with
  `status: cancelled`, which is its cue to return to Home. While any order is left, the phone keeps the task.
- **Migration 0292** lets the app role add a hold and release it once, nothing else. Database policies repeat the shop, worker, ownership, state and
  scope checks. DOWN restores read only.
- **Phone routes:** only the Pick and Count routes needed to do a task. Opening inventory, Stow, Receive and Pack stay closed.

**Ratified by the owner on 2026-12-23** (proposed during implementation):

1. After a take back, the same phone session cannot activate that task again; it needs a new code. Otherwise a delayed activation could undo the take back.
2. A take back ends the phone's hold, not its session, so the phone can still find out what was saved.
3. A new phone cannot replace an ended phone's hold directly; the computer takes the task back first.
4. A phone may claim work before activating it, under the existing claim rules.

Evidence (`SAME_SESSION_VERIFY`, disposable PostgreSQL, one shard at a time):

| Check | Result |
|---|---|
| RED before S2.2 | 26 of 26 failed: activation, phone task routes and lock writes missing |
| GREEN: S2.2, 0292, and the unchanged S2.1 and 0291 suites | 80 of 80 |
| Guards removed on purpose | the revocation and deadlock tests failed as they should; the deadlock test first had to cover both orders |
| R18: Pick, Count, cancellation and opening-inventory suites, unchanged, with the S2.2 suite | 317 of 322 |
| Selected contract suites; test ownership | 205 of 205; UNOWNED=0, MULTI_OWNED=0 |
| Backend typecheck | 0 errors |

Cases covered: R12–R15, R17, R18, the S2.2 part of R11 and amended R20 (backend). The first RED run had two fixture mistakes and was repeated.

**The five R18 failures are not from S2.2.** `recount-reassignment` (3), `cancellation-unwind-pick-concurrency-r0-1` PS2 and
`pick-exception-allocation-1049` (1) are recorded above as failing the same way on a clean copy of deployed main `5dc58dd85`. That record is reused, not
rerun. Two of the `recount-reassignment` cases still leave the old and new claimant paths unproven there; the S2.2 suite covers both with current requests.

**Runner exit 1** has the same cause as in S2.1 (`ENVIRONMENT_FAILURE`, the GH-1396 fixture database). No exit 0 was obtained.

**Outstanding:** independent security review of S2.1 and S2.2 (HIGH risk) before certification. The S2.1 and S2.2 suites are not yet in
`scripts/ci/db-regression-targets.json`. The development database has neither 0291 nor 0292.

**Cancellation correction (2026-12-23).** S2.2 first left the hold and a one-task session in place after every order was cancelled. The fix is one call
in `cancellationUnwind.service.ts`, where the empty batch is marked cancelled under its row lock. That file is not on the Step 2 list; the owner's
correction brief requires it. An amendment that removes the last order takes the same path. No migration and no route changed.

| Check (`SAME_SESSION_VERIFY`) | Result |
|---|---|
| RED: the four new cases | 4 of 4 failed because the hold was never released; the 23 existing cases passed |
| GREEN: S2.2 suite, tests unchanged since RED | 27 of 27 |
| Five cancellation and reservation suites, unchanged | 16 of 17; the failure is PS2, listed above |
| Cancellation unit suite; four related contract suites | 14 of 14; 49 of 49 |
| Backend typecheck | 0 errors |

The new cases compare stock movements, Problem Center tasks, line states and allocations with the same cancellation on a computer, replay the
cancellation, and race the last cancellation against a phone scan and a refresh in both orders. The other S2.2 results above are reused, not rerun.

**S2.3 needs:** the phone and computer screens; phone access to task lists, barcode lookup and Count findings; a client that handles
`TASK_ON_PHONE`, `PHONE_TASK_NOT_ACTIVE`, `PHONE_TASK_MOVED` and a cancelled Pick, and reads the outcome of a Pick it is unsure about.

## Release B: GH-1392 S2.3 smartphone foundation (2026-12-23)

**State:** implemented and frozen on `feat/release-b` from `5dc58dd85`, uncommitted. This supersedes "S2.3 and S2.4 are not started" above; S2.4 is not
started. Nothing links to the phone app, and it has no Pick or Count screen yet (Slice 3).

**What exists now**

- **`/phone`** is its own small app: own sign-in, cache and routes; no analytics, no computer sign-in, no modules, no service worker. It uses the
  LaSyncro theme (dark) and the warehouse session components.
- **Pairing:** the code sits after `#` and leaves the address before anything else runs. It is never stored. Opening the link only looks; **Start** signs in.
  A code someone else made asks for the password first.
- **Session:** the access token is in memory only. One refresh at a time, also across tabs. A lost answer is asked again with the same request key.
  Only touches and saved work count as use, at most one call a minute.
- **Tasks:** `GET /wms/batches` and `GET /wms/recount-tasks` now answer phones, only with work the worker is doing or may claim. A one-task phone gets only
  its task. Opening inventory and count variances never appear, whatever the role. Computers get the same answers as before.
- **Screens:** offline, taken back on the computer, cancelled, ended, access removed, signed out, used or wrong code, too many attempts.
- **`MobileWorkflowShell`** fills the existing `ExecutionSessionShell` for a phone. Slice 3 registers a task screen with `PhoneApp`; until then a task can be
  opened but has no Start button.
- **Feedback:** one helper for message, tone and vibration. The same action is signalled once. Lost answers and processing are silent. The Sound switch
  shows only where the browser can play sound; there is no Vibrate switch.

**Differences from the prototype and contract**

1. The two list routes are in files frozen with S2.1 and S2.2. The change is additive; "S2.3 needs" above asked for it.
2. The sign-in answers hold no shop name or name of the person who made the code, so the start screen shows neither. The wrong-person screen names nobody.
3. Navigation has only Tasks and You. Search, Scan and Problems are not built.
4. Barcode lookup stays closed to phones until Slice 3 uses it.
5. The phone sets `viewport-fit=cover` itself, so `index.html` is unchanged.

**Design system:** no new tokens or colour values. Gaps, none filled here: no information colour, no motion durations, no type size above 34px for bin codes, and
the theme's Alert and `WmsConnectionBadge` ignore the dark theme (the phone sets existing tokens on them). The warehouse session components use fixed
pixel text, so they do not grow with the phone's text size, and the step rail's pending number has 1.5:1 contrast (its label is readable).

Evidence (`SAME_SESSION_VERIFY`):

| Check | Result |
|---|---|
| RED, backend lists | 4 of 5 failed with 403; the fifth describes what must stay closed and passed before the change |
| RED, phone app | the suite could not load: no app existed |
| GREEN, backend: new list suite with the unchanged S2.1 and S2.2 suites | 80 of 80 |
| Six neighbouring list, count, Stow and entitlement suites, unchanged | 187 of 187 |
| GREEN, phone app | 40 of 40 |
| Affected frontend suites (phone, WMS, auth, free scan, commercial access, layouts) | 214 suites, 2,342 tests; later edits rerun in the phone, Pick, shell and queue suites |
| Contract suites; test ownership | 544 of 544, the analytics ones again after the last edit; UNOWNED=0, MULTI_OWNED=0 |
| `TSC_ERROR_COUNT` | backend 0, migrations 0, web 19. `TARGET_ERROR_COUNT` 0 |
| Visual, 390x844 and 360x640, mock API | 11 states each, plus pairing, password and stop at 360x640: no clipping, no target under 44px, no scrolling except a long task list |
| Text at 130% and 200%, 360x640 | nothing clipped; the offline task list scrolls at 200% |

Web types were 17 at S2.2. The other two are in `StowSessionPage.tsx`, uncommitted work that S2.3 did not touch.

Test corrections after RED: one backend path that is not a route, and in the phone suite the mock's one-time failures, the timeout setting and unmounting.
No assertion changed. The visual check found one bug, fixed test first: a new code opened over an old task's address stayed on that task.

The integration runner exits 1 for the reason recorded in S2.1 (GH-1396 fixture database).

**To check on real phones in L4** (one iPhone with Safari, one Android with Chrome):

- open the code from the camera app; reopen the page after the phone locks, sleeps or drops it from memory
- lose the connection during Start, a refresh and a scan
- sound after the first touch, with the mute switch, and beside a Bluetooth scanner; vibration on Android (iPhone Safari has none)
- notch and home bar, on-screen keyboard over the password, one-handed reach, gloves, bright light
- VoiceOver and TalkBack, larger system text, reduced motion
- two tabs, and several phones on one warehouse network

**Known limits**

- Start and refresh are limited to 10 a minute per network address. Many phones behind one address can be told to wait.
- The request key is in memory only. Reloading the page while a refresh is unanswered can end the session; the worker scans a new code.
- The phone downloads the computer app's code too. Loading order was checked in development, not in a production build.

**Outstanding:** independent security review of S2.1 to S2.3 (HIGH risk) before certification. The new integration suite is not yet in
`scripts/ci/db-regression-targets.json`.

**S2.4 needs:** the "Use phone" dialog, which opens `/phone#<code>`, and the computer's notice and take back while a phone holds a task.

## Release B: GH-1392 S2.4 desktop-to-phone handover (2026-12-23)

**State:** implemented and frozen on `feat/release-b` from `5dc58dd85`, uncommitted. This supersedes "S2.4 is not started" and "the start screen shows
neither" (shop name) in S2.3. Slice 3 is not started. Merchants see nothing new: no phone task screen exists yet (R30).

**What exists now**

- **One release gate:** `apps/frontend/src/phone/phoneWorkflows.ts` lists the phone's task screens. It is empty. While it is, there are no buttons and no
  phone requests on the computer. Slice 3 adds a screen there, and the entries for that kind of work appear.
- **Use phone:** in the top bar for owners and admins, and next to Log out for operators. **Continue on phone:** in the header of a running Pick or Count,
  for the person doing it. Not for opening inventory, and not on a phone-sized screen.
- **One dialog** for both, built on `DecisionConfirmationModal`: who will use the phone (owners and admins only), the QR code with its countdown,
  confirmed on the phone, expired with New code, and could not be made. Closing it stops an unused code, also one that was still being made.
- **On the computer while a phone has the task:** who is working, when they were last active, progress and what is next. The only actions are Exit and
  Continue here. Losing the connection never gives the controls back.
- **Continue here:** ends the phone's hold, reads what was saved, then shows the controls. If the task ended meanwhile, the computer returns to the board.
- **Phone Start screen** names the warehouse. **Step rail:** the number of a step still to come uses `--ink-3`, the colour of its label
  (1.6:1 before, 6.9:1 now on white; 7.4:1 in dark).

**API, added to S2.1 and S2.2 without changing existing answers:** `GET /phone/workers`, `GET /phone/codes/:id` and `POST /phone/codes/:id/cancel` (both only for
whoever made the code), the QR picture, worker, shop and seconds left on a new code, the shop on the preview, and the worker on a held task. Cancel and Start
wait for each other: exactly one wins, and both hear the truth. A founder without a password is offered only to themself (R25).

**Differences from the wireframes and brief**

1. While a phone picks, the computer lists only what is left. The existing list drops picked lines; the counter shows them.
2. Progress says "units picked" and "items counted". The Pick session's own header counts lines, so a bare number seemed to change at handover.
3. Continue on phone is not on a task's Brief: nothing is running there yet. Use phone covers it.
4. Added wording: "Confirmed on the phone. Tap Start there.", "Active now", "Signed out.", and the two messages for a code that could not be made.
5. `DecisionConfirmationModal` can hold content and can have no confirm button. Every dialog using it now has a name for screen readers.
6. **Outside the listed scope, needed for take back:** a Pick opened with everything already picked showed an empty page. It now goes to the existing
   finishing step (`PickSessionPage`), after the existing ownership and custody checks. This also applies without a phone.

**Found in S2.3, not changed because it is frozen:** the phone's Pick page shows no product names with the real server. `phoneTasks.ts` reads `title`; the server
sends `product_title`. The S2.3 tests used a mock with `title`. Fix it before or with Slice 3.

**Blocks CI until fixed, also from S2.3:** `tests/unit/ui/phone` is not registered as a frontend group in the CI selector (`scripts/ci/ui-impact.js` stops
with "unregistered frontend group: phone"), so 5 tests in `ci-efficiency-1360` and `ci-impact-selection-rc2` fail. S2.3 ran a selection of the contract suites and
missed it. CI configuration was not in this brief. The sixth contract failure is GH-1131-B, already known.

Evidence (`SAME_SESSION_VERIFY`):

| Check | Result |
|---|---|
| RED, backend | 11 of 11 failed on the missing fields and routes |
| RED, screens | entries 14 of 19 failed; the task suite could not load. Old rail colour and empty finished Pick: each failed its test before the change |
| GREEN, backend: new suite with the unchanged S2.1, S2.2 and S2.3 suites | 91 of 91 |
| Migration suites 0291 and 0292, unchanged | passed in the run before the last edit (100 of 100 with the above) |
| GREEN, screens | entries 20 of 20, task 23 of 23 |
| Affected frontend suites (WMS, phone, layouts, shared), final code | 2,236 of 2,243 in one parallel run. The other 7, in 4 WMS files, hit the 5-second limit or scanner timing; alone, those files passed 86 of 86 three times in a row |
| Contract suites; test ownership | 1,965 of 1,971; UNOWNED=0, MULTI_OWNED=0. The 6 failures are not from S2.4, see below |
| `TSC_ERROR_COUNT` | backend 0, migrations 0, web 19 (same as S2.3). `TARGET_ERROR_COUNT` 0 |
| Browser, real server and database, stub phone task | both entries, operator and owner, own and delegated pairing, wrong password, used and cancelled code, activation, read-only computer, reload, take back, late phone work refused, a phone that vanished, Pick and Count: every check passed, over several runs. Layout at 1024 px was checked for Count only |
| Browser, real two minutes | expired after 120.0 s; old code refused; New code worked |
| Browser, as shipped | no entry on Operations or Overview |
| Quantities after four moves between devices | 6 units in 4 scans; both batches complete, 3 of 3 |
| QR code | 340 of 340 decode when read exactly; Apple's detector read 40 of 40 at 208 px on a dark background |

The phone task in the browser run was a stub that sent real scans and counts. It proves the handover, not a phone Pick or Count screen.

First failures, kept: in an earlier parallel run, with browsers beside it, 14 WMS suites (21 tests) failed; alone, unchanged, all 221 tests passed.
Browser runs stopped on script mistakes (a count not claimed first, a button matched too loosely, a decoder that misses 1 code in 20) and on two product bugs,
now fixed: a QR border of 2 squares instead of 4, and the empty finished Pick.

Test changes after RED: the fixture's owner has no password, so a second owner was added; the lock in the race test is always released; the module under test
is not taken from its old build; waiting is done in steps, or by moving the clock; the border colour is read from the style rule; the two progress wordings above;
the QR reader is exact and checks the white border. No check was removed.

The integration runner exits 1 for the reason recorded in S2.1 (GH-1396 fixture database).

**To check on real phones in L4**, besides the S2.3 list (one iPhone with Safari, one Android with Chrome):

- scan the code from the computer's screen with the camera app: light and dark, dim and bright screen, at arm's length
- pair, move a Pick and a Count over, take them back, on the warehouse network
- lock the phone, lose its connection or let its battery run out while it has a task, then continue on the computer
- a supervisor makes a code, the worker types the password with the on-screen keyboard and starts just before the code runs out

**Known limits**

- The computer asks every 5 seconds, so its controls can stay visible that long after the phone takes over. The server refuses anything sent meanwhile (S2.2).
- A bin count typed but not yet saved stays in that computer's browser and does not move to the phone.
- Loading order was checked in development, not in a production build. Slice 3 should load its screens on demand, or the computer app downloads them too.

**Outstanding:** independent security review of S2.1 to S2.4 (HIGH risk) before certification. The new integration suite is not yet in
`scripts/ci/db-regression-targets.json`.

## Release B: GH-1392 foundation correction (2026-12-24)

**State:** both owner-authorized corrections are implemented on `feat/release-b` from `5dc58dd85`, uncommitted, not deployed. Slice 3 is not started and
merchants see nothing new. This supersedes "Found in S2.3, not changed", "Blocks CI until fixed" and the two "not yet in
`scripts/ci/db-regression-targets.json`" notes above.

**Product names on the phone's Pick.** `phoneTasks.ts` read `title`; `/wms/batch/:id/line-items` sends `product_title`, and the phone's mock had copied the
phone's mistake. The phone reads `product_title`. The mock now uses the server's field, and a backend case pins that field on the real route.

**CI registration.** `phone` is a frontend group. Six integration suites (`phone-session-1392`, `phone-sessions-0291`, `task-device-lock-0292`,
`phone-handover-1392`, `phone-task-list-1392`, `task-device-lock-1392`) are in the step "Run warehouse execution integrity regressions" and its target, as
their own command with their own database. The other two S2.4 screen suites were already in registered groups. No suite, step or assertion was removed.
The sign-in suite is security coverage and could move to `rls-security` if the lead prefers.

Evidence (`SAME_SESSION_VERIFY`):

| Check | Result |
|---|---|
| RED, CI contracts before any change | 5 of 84 failed: `unregistered frontend group: phone` |
| RED, phone suite with the server's field name, code unchanged | 1 of 40 failed: the product name was not on screen |
| GREEN, phone suite | 40 of 40 |
| Backend route contract (protects existing behaviour, no RED expected) | `phone-task-list-1392` 6 of 6 |
| GREEN, the 8 contract suites that read the CI registry, scripts or workflows | 433 of 433 |
| Test ownership | UNOWNED=0, MULTI_OWNED=0, TRACKED_WORKSPACE_DIST=0 |
| `TSC_ERROR_COUNT` | web 19 (unchanged). `TARGET_ERROR_COUNT` 0 |

Reused, not rerun: the six suites passing together in one database (S2.4, 100 of 100; one case has been added since). The new CI command itself has not run
in CI.

First attempt, kept: the backend case first imported the phone's `taskLines`, and the suite could not load, because the local runner does not copy
`apps/frontend`. The case now checks the route's fields only.

The integration runner exits 1 for the reason recorded in S2.1. Before running it, container specs and both cache keys were checked to match, so nothing was
replaced, reinstalled or rebuilt under the GH-1396 fixture; its processes were still running afterwards. GH-1131-B was not run or changed.

**Outstanding:** independent security review of S2.1 to S2.4 (HIGH risk) before certification.

## Release B: GH-1392 M3.1 — one phone scanner and read-only Scan Info (2026-12-24)

Owner-ratified D1 amendment (continuous automatic scanning replaces one tap per scan) and SCAN-UX-01 (one shared phone scanner). Worktree on `feat/release-b` at
`5dc58dd85`, nothing staged or committed. No migration. `PHONE_WORKFLOWS` is still empty, so no merchant can reach any phone screen yet.

**Built.** `PhoneScanner` (the only phone scanner), `BarcodeScanSurface` and `useBarcodeScanner` rewritten for continuous capture, `barcodeFrame.ts` (decoding,
loaded only when the camera starts), Scan Info at `/phone/scan-info` for all-work sessions. The old scanner behaviour and its `ScanSource` type are removed; the
component had no other user. `GET /api/v1/wms/scan-info` is the one route added to the phone allowlist; the controller refuses one-task sessions.
Rules: `product_design_principles.md` (SCAN-UX-01), mobile playbook §3 (CAM-1 to CAM-9), webapp and barcode playbooks.

**Choices made here, for the owner to overrule.** Backgrounding stops the camera and takes a new tap. A code rearms after one second out of view (tightened by the correction below). A code is taken
after two matching frames. The phone's typed field does not take focus by itself. Barcodes are searched on every fourth row (2D codes on every row).

**RED.** Phone UI: 29 of 71 failed. Backend: 2 of 4 failed (403 instead of 200); the two refusal cases passed before the change, as guards should.

**GREEN (`SIMULATED_TEST`, `SAME_SESSION_VERIFY`).** Phone UI 72 of 72. The web UI suites that import the warehouse module or the changed field: 40 suites (358 tests) and
132 suites (1,644 tests), all passing with two workers. Integration 78 of 78: the new suite, phone session, phone task list and Scan Info.
`test:foundation` 1,971 of 1,971 contract tests. Type check: web 19 errors (baseline), 0 in changed files; wms module, backend and backend-core 0.

**Corrections.** (1) Two barcodes side by side were read as one: the blanked area was narrower than the code. (2) The reduced-motion case read the style tag's
text, which is empty in this environment; it now reads the style sheet. (3) The permission case registered two mocks and the second took over. Assertions unchanged.
(4) Self-review: on `pagehide` the camera stopped but the screen still showed it on; one failing case added, then fixed, and a camera that opens before the decoder fails to
load is now released. One existing expectation changed with the contract: phone navigation is now Tasks, Scan Info, You.

A run of the whole web UI project at default workers was stopped unfinished: the laptop was at load average 23 and most of its failures were 5-second timeouts.
It is not a result.

**Runner.** The GH-1396 fixture is running in the usual local runner, so integration ran in a second, disposable runner (a copied work volume, its own network
`10.231.57.0/24` because Docker's default pools were full, through a copy of `local-integration.sh` whose container id differs). The fixture was not touched.

**Not verified.** No real camera: physical iPhone and Android certification is pending and needs HTTPS. No browser check of the screen (`dev` was not authorized).
Decode speed on a phone is unmeasured (about 90 to 210 ms a frame on this laptop). No production bundle was built, so the separate decoder chunk is unchecked.
CI has not run. Independent security review is outstanding for S2.1 to S2.4 and now also for this allowlist change.

### M3.1 acceptance and consolidated correction (2026-12-24)

Acceptance in a mocked browser found three defects; the owner approved one correction for all three. Evidence, before and after, with the browser harness:
`gh1392-m31-acceptance/`. Same worktree and HEAD, nothing staged. No migration, dependency, backend or allowlist change.

| Defect | Cause | Correction | RED to GREEN |
|---|---|---|---|
| A code that blurred in place for over a second was read twice | Not decoding a code counted as the code leaving | The scanner remembers how the code looked and where. It rearms only when the picture shows, for four looks over one second, that nothing resembles it and its place can be seen. In doubt it stays held. The one second is unchanged | 7 cases |
| Scanning without touching the phone ended the session at 30 minutes | Only touches and keys recorded use | An accepted camera scan calls the same once-a-minute activity recorder. Rejections, held codes, session checks and lost answers do not | 3 cases |
| Result and choices fell below the fold | The result was drawn under the scanner | The prototype's bottom sheet, as a `placement` option of the canonical `EntityDetailModal`. Capture pauses while a choice is open; otherwise the next code replaces the result with no tap | 8 cases, plus 1 for keyboard scrolling |

**GREEN (`SIMULATED_TEST`, `SAME_SESSION_VERIFY`).** Phone UI 132 of 132 in 5 suites (scanner 30, Scan Info 19, the rest 83). Suites that use the shared modal, Scan Info
or the scanner: 38 files, 663 tests. Web types 19 errors (baseline), 0 in changed files; wms and shared 0. Browser at 390x844 and 360x640: every check passes
(`after/results.json`), including blur for 1.5, 2.5 and 4 s, scanning every 5 minutes for 35 minutes, and an unused phone still ending at 30. Backend, integration and
`test:foundation` results above are reused: nothing they cover changed.

**Tests changed.** The camera scene now draws codes on white labels on a light surface: on a pure white picture, removal and glare look the same. Three Scan Info cases moved from
the inline result to the sheet. One case waits 3 s instead of 1.6 s, because it uses real time and failed only with five processes running. No assertion was weakened.

**Runner.** The phone suites load `@lasyncro/wms` from its built output, which predates this correction, and no module build was authorized. They ran through a scratch Jest config that
reads the module's source. The repository's own `npm test` builds first, so CI needs no change. A mistaken file list started the whole frontend project three times at once;
it was stopped unfinished and is not a result.

**Found, not corrected in this step (owner decision; see the CAM-6 section below).** With two different labels in view the decoder sometimes sees only one, and captures it: 15 of 54 drawn scenes. Its threshold can take a
mid-grey surface for black. This breaks CAM-6 in those scenes and predates this correction.

**Limits.** On busy backgrounds, or when the next item fills the same place, the scanner can stay held; moving the phone away, another code, or Stop and Start releases it.
One sudden large jump while blurred can look like leaving in a single look. At 360x640 the sheet covers most of the green pulse; the tone, vibration and sheet still signal acceptance.
The presence check adds 10 to 25 ms to a look of about 150 to 200 ms on this laptop. All of it needs tuning against real cameras. Physical iPhone and Android, the production
bundle, CI and the independent security review remain outstanding.

### M3.1 CAM-6 two-barcode correction (2026-12-24): BLOCKED, do not freeze

Approved by the owner before the M3.1 freeze, inside the shared scanner only. The final verification failed in the browser. The code is left as verified: no fix was attempted
after the failure. Evidence: `gh1392-m31-acceptance/cam6/`. Same worktree and HEAD, nothing staged.

**Cause.** The decoder uses one black/white threshold per row of the picture. Painting the first label white, to look for a second, could turn a grey, dark or carton surface black and
hide the second label. Separately, a second label that was unreadable for a moment made the first one count as the only one.

**Correction.** `barcodeFrame.ts` reads the areas around the first label on their own. `useBarcodeScanner.ts` remembers the last two codes seen together; when only one is readable, it
works out where the other must be and reads nothing until that place is out of view or looks different.

| Check on the final code (`SIMULATED_TEST`, `SAME_SESSION_VERIFY`) | Result |
|---|---|
| Scanner suite | 42 of 42. 12 cases are new: 7 failed before the correction, 4 already passed, 1 was added after it |
| Types | wms 0; web 19 (baseline), 0 in changed files |
| Browser, 390x844 and 360x640, 15 two-label scenes each | **Failed**, 24 of 31 checks at each size, the same 7 failures at both |
| Drawn scenes, both labels seen | 54 of 54 (was 39); varied size and spacing 72 of 84 (was 60), nothing read in the other 12 |
| Drawn scenes, single label | 30 of 30 read, no false reads |

**Browser failures, at each size.**

- *Ambiguous capture, 2 of 15 scenes* (small labels close together, on white and on carton with tape). With both sharp, nothing is read and the prompt shows. With one blurred, the
  other is read, and then the reverse: both codes were captured. The version before the last edits had none of these (390x844 only).
- *Blocked single capture, 3 of 15 scenes* (carton with tape, two sizes; shelf, small and close; shelf, two sizes). After both labels are replaced by one larger label, it is not read within
  15 s. The version before the last edits had 5 of 15.

**Known failures in drawn scenes, both open.**

- *7 of 252:* one of two labels blurred in place is taken for gone, so the other could be captured. In 6 of them the labels almost touch.
- *13 of 252:* one label is removed while the phone stays still, and the scanner still waits for it. It fails safe, but blocks a valid capture.

CAM-6 is therefore **not** met unconditionally. A second label that is never readable is also not recognised as a second one.

**Performance.** Decoding per look, in Chromium on this laptop: one label about 115 ms to 10 ms, two about 48 ms to 10 ms, no label about 15% slower. Where single capture recovered in
the browser it took 0.2 to 0.4 s.

**Deviations.** Two Jest runs overlapped once for about 80 s, against the rule on concurrent heavy work. The rule for a label that drops out was revised three times, which uses the correction
budget. The scenes with tilt, dim light, glare and moving in were not completed on the final setting and are not claimed. Scan Info (19 of 19) ran before the last scanner edits and was not repeated.

**Outstanding.** An owner decision on the two failures above. Release gates are unchanged: physical iPhone and Android, production bundle, CI and the independent security review.
Merchant entry stays disabled.

### M3.1 CAM-6 targeted scanning frame (2026-12-24): BLOCKED, do not freeze

Owner-ratified replacement (D1 to D4, with two amendments) for the approach that failed above. Built test-first, then stopped at a material failure in the browser. The code is left as it
failed. Evidence: `gh1392-m31-acceptance/cam6/targeted/`. Same HEAD, nothing staged.

**Built.** The scanner searches only the drawn scanning frame and captures only the barcode under its mark. After two were in the frame, position alone decides when the other has left; a
different code does not release it. Comparing pictures to find the second label is retired. The "read once while in view" check is the earlier accepted one, unchanged.

| Check (`SIMULATED_TEST`, `SAME_SESSION_VERIFY`) | Result |
|---|---|
| RED | 22 of 23 new or changed cases failed before the build, several only on the new wording; 1 already passed |
| Scanner suite | 51 of 51 |
| Scan Info suite | 19 of 19 |
| Types | wms 0; web 19 (baseline), 0 in changed files |
| Browser 390x844 | **Failed**, 41 of 53 checks. No ambiguous capture in 20 two-label scenes. The drawn frame matches the scanned area |
| Browser 360x640 | Not run: stopped after the failure |

**The defect (open).** `measured()` finds a barcode's height from the line the decoder read. When that line is the very edge of the bars, the height is wrong: 1 pixel instead of 104 in two
scenes, 67 instead of 104 in a third. The guard then has the wrong place for the other label. In the browser this kept capture closed after moving in, for two labels one above the other on grey, carton and
white. A wrong height could also release too early; that was not seen, and is not ruled out. The Jest cases did not catch it.

**The 12 failed checks.** 3 are this defect, and 3 more follow from it, because the next scene starts still guarded. 4 come from the harness reusing labels the scanner still held (the known limit
on busy surfaces). 1 used a label too small to decode. 1 is a decoding miss: a single label under the mark on the shelf surface is not read. These causes come from one diagnosis, not from a clean rerun.

**Deviations.** `measured()` was listed for removal but kept, to work out positions. The test labels had too little white around enlarged bars to be valid Code 128; the margin was
corrected after the first run (8 failures), with no assertion changed. Per R7, cases that used to read the remaining label with the phone still now move in first.

**Limits.** Nothing tells the scanner about a second label it never reads. If a pair is left unresolved and a different code is aimed at, moving closer may not always be enough; typing, or
stopping and starting the camera, works. The tall camera picture is covered by calculation only.

**Outstanding.** Correct `measured()` with a failing case first, use fresh labels in the harness, and rerun the suites and both browser sizes. The earlier 7 of 252 and 13 of 252 results belong to the
retired approach and were not remeasured. Release gates are unchanged, and merchant entry stays disabled.

### M3.1 CAM-6 height-measurement correction (2026-12-24): defect fixed; BLOCKED on one unproven browser check

Owner-approved correction of the defect in the section above, and nothing else in the decoder. Evidence: `gh1392-m31-acceptance/cam6/height-fix/`. Same HEAD, nothing staged.

**The defect was worse than recorded above.** A wrong height could also release the guard too early: a new case captured one barcode while the other was still partly in the frame. The section above said this
had not been seen.

**Correction.** `measured()` compared the brightness of neighbouring lines, so a pale line at the edge of the bars matched nothing or matched blank space. It now compares the pattern of light and dark. The scenes that
measured 1 and 67 pixels now measure 103 to 106, against a true 104.

| Check (`SIMULATED_TEST`, `SAME_SESSION_VERIFY`) | Result |
|---|---|
| RED | 4 of 4 new cases failed before the correction: height read from the first and last line, capture blocked, capture released too early |
| Scanner suite | 55 of 55 |
| Scan Info suite | 19 of 19 |
| Types | wms 0; web 19 (baseline), 0 in changed files |
| Browser 390x844 | 52 of 54 checks |
| Browser 360x640 | 52 of 54 checks, the same 2 failed |

At both sizes, all 20 two-label scenes captured nothing while ambiguous, also with either label blurred, and all 20 captured the right one after moving in. The drawn frame matches the scanned area.

**The 2 failed checks, at both sizes.**
1. *A third barcode waits for position (R8).* Not a valid test: a replay showed that neither label of the pair was read in that scene, so the guard never started. The scanner then read the only barcode under the
   mark. R8 passes in the scanner suite but is **not proven in the browser**. The script was not corrected again, because the approval allowed no further correction loops.
2. *A single label on the shelf surface is not read.* The known miss. It captured nothing, and typing worked with the camera on that surface. The owner allowed deferral on those terms: **deferred**.

**Also seen.** In that replay, one small label alone under the mark on plain grey was not read. It captures nothing; larger labels on grey were read.

**Deviations.** The early-release case was added after the first RED run, before any product change. The browser script's off-mark and side-by-side labels were made larger, as well as fresh.

**Limits.** A second label the scanner never reads is not detected, so the one under the mark is captured. The tall camera picture is covered by calculation only.

**Outstanding.** One valid browser run of the R8 scene at both sizes, with labels checked as readable first. Release gates are unchanged (physical iPhone and Android, production bundle, CI, independent security review), and
merchant entry stays disabled.

### M3.1 CAM-6 third-barcode rule in the browser (2026-12-24): COMPLETE, freeze recommended

Owner-approved rerun of the one scene left unproven above. No product change: the product and test files match the hashes taken before the verified run. Evidence:
`gh1392-m31-acceptance/cam6/r8-browser/`. The suites, types and other browser checks above were reused, not rerun.

| Check (`SIMULATED_TEST`, `SAME_SESSION_VERIFY`) | 390x844 | 360x640 |
|---|---|---|
| The pair is read together, the worker is told to aim, nothing captured | PASS | PASS |
| A different barcode under the mark does not release the guard | PASS | PASS |
| Moving in until the other must be outside the frame reads it once, no tap | PASS, 206 ms | PASS, 236 ms |

The labels were checked as readable first; the first pair tried was used. The scene differs from the failed one: new labels, spacing kept, and moving in to 2.9 times instead of 2.6, so that the other label is clearly outside the
frame. It was seen on plain grey only.

**Known limit, deferred by the owner.** On the busy shelf surface a single label under the mark was not read, at both sizes. It fails safely: nothing is captured, and typing works with the camera on that surface.

**Other limits.** A second label the scanner never reads is not detected, so the one under the mark is captured; ambiguity prevention is therefore not unconditional. Some small labels are not read, which captures nothing. The tall camera
picture is covered by calculation only.

**Freeze.** M3.1 is recommended for freeze; the decision is the owner's. Still mandatory before release: acceptance on a physical iPhone and Android phone, production bundle, CI, and the independent security review. Merchant entry
stays disabled.

### M3.1 freeze (owner, 2026-12-24)

**State: implementation frozen by the owner; uncommitted on `feat/release-b` at `5dc58dd85`; not certified (independent security review outstanding).** This supersedes the BLOCKED states of the CAM-6 sections
above, which stay as history. It reopens only for a defect found by that review, CI or physical-phone acceptance.

**Scope.** The one phone scanner (SCAN-UX-01, CAM-1 to CAM-9) and read-only Scan Info. Pick and Count are not part of it.

**Accepted with the freeze.** The deferred shelf-surface miss, which fails safely, and the limits listed in the sections above.

**Still mandatory before release.** Acceptance on a physical iPhone and a physical Android phone, production bundle verification, CI, and the independent security review. Merchant entry stays disabled.

| Frozen file | SHA-256 |
|---|---|
| `modules/wms/src/ui/hooks/barcodeFrame.ts` | `48f84650787158dd1929370d1fc076e5fe44938d9c13598ce5323d681a5abace` |
| `modules/wms/src/ui/hooks/useBarcodeScanner.ts` | `5639c0f7c1379c8d7f11e6e8416a39647791356d975c9d5b203dde7f17145a62` |
| `modules/wms/src/ui/components/BarcodeScanSurface.tsx` | `ac593b140b4c80d1915e15aaaeb97e06fbeb1decbd18b6fd69937111761ea299` |
| `apps/frontend/src/phone/PhoneScanner.tsx` | `d52ff0551b5d52fc095fb7789e711fd5ded6c7ec38a25131ca28abcb45dba881` |
| `apps/frontend/src/phone/PhoneScanInfoPage.tsx` | `ccfaf74897acdcacc0b1527c9525856fb6a716a1392554d75a593949591d19b5` |
| `apps/backend/src/api/wms/scanInfo.controller.ts` | `75f8f0b1466338508a16c7bc871a1d7c38ff47c56ed841d52f78b552a27e27e5` |
| `tests/unit/ui/phone/cameraScene.ts` | `588c0a31002870cedf1598d0bb782117e56430ba7c546e03b6ecce6f198f258e` |
| `tests/unit/ui/phone/phone-scanner-1392.test.tsx` | `590a0a954d3c3f7ecaa658aa7426a4143993dde60a2761995854e936bd53c4dd` |
| `tests/unit/ui/phone/phone-scan-info-1392.test.tsx` | `bb0964728b3e16c39739daaba4c4a9ccf0b4954780755376363915c5126060ec` |

Files M3.1 shares with other Release B work (the phone app shell, the phone allowlist, the shared detail modal) are in scope but not fingerprinted here.

### M3.2a Count backend and shared foundations (2026-12-24): COMPLETE, frozen by the owner

**State: built and tested locally, uncommitted on `feat/release-b` at `5dc58dd85`; not certified.** HIGH risk: the independent security review is outstanding and now also covers this change.

**Owner decision.** D1 to D6 and the split into M3.2a and M3.2b were ratified on 2026-12-24. They are recorded in the
[recount playbook](../../../playbooks/inventory_recount_playbook.md#counting-on-a-smartphone--gh-1392-m32-2026-12-24). The amendments recorded there are the ones the M3.2a brief states; no separate amendment text was supplied.

| Item | Defect or gap | Now |
|---|---|---|
| G3 | While a phone had a Count, the computer could still record unit label scans (reproduced: 200) and seal them | Both answer 409 `TASK_ON_PHONE` and write nothing |
| D2 | A phone had no barcode lookup; the computer's answer includes the unit, its status and its location | A phone may look up a code inside its active Count and gets the product and match method only |
| G2 | Count recovery was tied to the computer's client, and the phone session did not name its shop | One recovery takes either client; `GET /phone/session` returns `shopId` |

| Check (`SAME_SESSION_VERIFY`) | Result |
|---|---|
| RED, server | 6 of 10 new cases failed. The other 4 protect existing behaviour |
| RED, recovery | 5 of 5 new cases failed (shared entry point absent) |
| New server suite and 9 neighbours, disposable PostgreSQL | 228 of 228, exit 0, database removed |
| Recovery and computer Count screens, run serially | 136 of 136 |
| Types | backend builds; wms 0; web 19 (baseline), 0 in changed files |
| CI registration contracts | pass, after one correction |
| M3.1 frozen files | all 9 hashes match |

**First failures, kept.** The seal was not reached separately in RED, because the scan case failed first. One computer Count test (`opening-acceptance-l28`, scanner-speed submission) failed once in a parallel run. It passed alone twice,
alone on the previous recovery code once, and in the serial run. The first CI registration missed the targeted command list; the contract tests caught it.

**Limits.** No phone screen uses the lookup or the recovery yet. A unit label scan racing a phone's activation was not tested; it relies on the task row lock that the device-lock suite proves for other writes. The recovery is proven against a simulated server on the client side. The computer's Count page has no wording of its own for `TASK_ON_PHONE` on a unit label scan.

**Open for M3.2b.** How a phone reports an unexpected item: the lookup does not name a product outside the Count.

**Outstanding before release.** Independent security review, physical iPhone and Android acceptance, production bundle, CI. Merchant entry stays disabled.

### M3.2a freeze (owner, 2026-12-24)

**State: frozen by the owner; uncommitted on `feat/release-b` at `5dc58dd85`; not certified (independent security review outstanding).** It reopens only for a defect found by that review, CI or physical-phone acceptance.

**Ratified with it.** Option 1 for unexpected products: the phone names the shop's product, never its stock. This closes "Open for M3.2b" above.

| Frozen file, unchanged by M3.2b | SHA-256 |
|---|---|
| `packages/backend-core/src/services/phone-session.service.ts` | `32a6b98b6ac81a218c3133ba61e4636df6cea8464322862b1e04cc1f8530aad0` |
| `apps/backend/src/services/wms/inventoryRecount.service.ts` | `269d2096ccd52bd959bf1f05ab1676fa1972d80d0abcda5ac414dd0e397523f5` |
| `apps/backend/src/services/phone/phoneSession.service.ts` | `2f9fc012fa28ab03acccdcc5f04fc2e225a332ae0d19f8ed35995bbe4bd0bbab` |
| `modules/wms/src/ui/recountPendingRecovery.ts` | `3b4ee2cea57ff07b53a66a1eeaec126925a3bd39bd18ddd11b6f95d8ae6695b7` |
| `apps/frontend/src/pages/wms/recountRecoveryApi.ts` | `f318e51a5c169f77d1a9e91e259cd6290d17d2c3e8b830cdfa56d62ae5078dbd` |
| `tests/unit/ui/phone/phone-count-1392.test.tsx` | `7dd186250712a46c907d083d67d619c179bb65db1896fd83fc66bdeae7acdae0` |

M3.2b extended the phone lookup in `wms.controller.ts` and added one case to `phone-count-1392.test.ts`, as Option 1 requires. Those two files are not fingerprinted.

### M3.2b Smartphone Count UX (2026-12-24): COMPLETE, frozen by the owner

**State: built and tested locally, uncommitted on `feat/release-b` at `5dc58dd85`; not certified.** HIGH risk: the independent security review is outstanding and now also covers the Option 1 lookup.

**Built.** The Count screen `PhoneCountPage.tsx`, the lookup's `purpose: "unexpected_item"`, and the computer's `TASK_ON_PHONE` wording. The rules are in the
[recount playbook](../../../playbooks/inventory_recount_playbook.md#the-count-screen). No migration, no new settlement, no batch scanning. `PHONE_WORKFLOWS` stays empty.

| Check (`SAME_SESSION_VERIFY`) | Result |
|---|---|
| RED, server | the new case CR-7 failed (404); the 10 existing cases passed |
| RED, screen | the suite could not load (no screen). PC-7b was added later and failed before its fix |
| Server, disposable PostgreSQL | 117 of 117 over 8 suites in two runs, database removed. The first run had 1 failure, see below |
| Phone screens, computer phone gate and Count recovery, run serially from module source | 178 of 178 (17 new) |
| Browser, mocked API, 390x844 and 360x640 | 21 of 21 at each size: camera scans, no scrolling, 44 px targets, lost answer, reload, finish |
| Types | wms 0; web 19 (baseline), 0 in changed files; backend builds in the runner |
| M3.1 frozen files | all 9 hashes match |

Evidence: `gh1392-m32b-acceptance/`.

**First failures, kept.** (1) CR-7 failed in the first GREEN run because the test's default argument replaced a missing task id; the test now sends `null`. The product code did not change between the runs.
(2) Three screen cases failed at first: two needed a second tap after reconnecting, which was fixed in the screen, and one named the exit button wrongly in the test.
(3) The number step scrolled at both sizes and was made compact. (4) Self-review: a product of the Count found in the wrong bin was reported without its name, and padding moved the small camera's scan frame. Both are fixed.
(5) In the browser a unit label shown again after 0.9 s out of view was not read; after 1.5 s it was. The frozen scanner was not changed.

**Scope exception.** `OpeningIdentityScanStep.tsx` was not on the audit allowlist. One line was added to its wording table, because the brief asks for the `TASK_ON_PHONE` message.

**Limits.** No real phone or camera. The browser used a mocked API and opened the merchant gate only inside the test browser. The shared "Paused" notice says "What you confirmed is saved" even while the last save is unknown; the screen settles it on reconnection.
A computer label scan refused with `TASK_ON_PHONE` was tested as wording only. A saved count cannot be corrected on the phone.

**Outstanding before release.** Independent security review, physical iPhone and Android acceptance, production bundle, CI. Merchant entry stays disabled.

### M3.2b bounded closure (2026-12-24): COMPLETE, frozen by the owner

**State: built and tested locally, uncommitted on `feat/release-b` at `5dc58dd85`; not certified.** It closes two limits listed above: correcting a saved count, and the "Paused" notice that called an unknown save confirmed.

| Gap | Now |
|---|---|
| A saved count could not be corrected on the phone | "Correct this count" and "Correct a count", until the Count is finished. Phone screen only: the server's existing `correction` already accepted it |
| An unresolved save could be shown as saved | The pause, sign-out, session-ended, cancelled and moved-task screens check for an unresolved save first. An unresolved save of another Count is pointed out before the phone lets it go |

| Check (`SAME_SESSION_VERIFY`) | Result |
|---|---|
| RED, screen | 9 of 9 new cases failed. One was a duplicate (the same "session ended" answer) and was removed before the first GREEN run |
| GREEN, screen | Count screen 25 of 25 (8 new); phone session and Scan Info 59 of 59 |
| Server, disposable PostgreSQL | `phone-count-1392` 12 of 12, database removed. The new case CC-1 passed without a server change, so it guards and is not a RED: the phone may correct, the computer gets `TASK_ON_PHONE`, stock is unchanged |
| Browser, mocked API, 390x844 and 360x640 | 11 of 11 at each size |
| Types | web 19 (baseline), 0 in changed files. wms and backend sources did not change |
| Frozen files | M3.1 9 of 9 and M3.2a 6 of 6 hashes match |

Evidence: `gh1392-m32b-acceptance/` (`correct.mjs`, `correction-result-*.json`, `screens-corrections.png`).

**Limits.** After the server has said a save was not recorded, the notices still say "isn't confirmed" until the next save. At 360 px wide "Start camera" breaks over two lines at the number step; not corrected, outside this brief.
The outstanding release items above are unchanged.

### M3.2b freeze (owner, 2026-12-24)

**State: implementation frozen by the owner; uncommitted on `feat/release-b` at `5dc58dd85`; not certified (independent security review outstanding).** It reopens only for a defect found by that review, CI or physical-phone acceptance.

**Scope.** The smartphone Count screen, reporting an unexpected product (Option 1), correcting a saved count, the wording for an unresolved save, and the computer's `TASK_ON_PHONE` wording.

**Accepted with the freeze.** The limits listed in the M3.2b and bounded closure sections above.

**Still mandatory before release.** Independent security review (HIGH), acceptance on a physical iPhone and a physical Android phone, production bundle verification, and CI. Merchant entry stays disabled.

| Frozen file | SHA-256 |
|---|---|
| `apps/frontend/src/phone/PhoneCountPage.tsx` | `6b7ef2390c643fcc96aec0fecda51226c82b564f17f85e9a98821c21696be6fa` |
| `apps/frontend/src/phone/savedWork.ts` | `c63ad7c873001980c9793a5dafd2526940f1572093ee52b3591e0a3d67480d49` |
| `modules/wms/src/ui/components/OpeningIdentityScanStep.tsx` | `28528f0cadb48a763f46ce8188bbf5a2c6c1988b7f41b536ed69f0e9763a2079` |
| `tests/unit/ui/phone/phone-count-page-1392.test.tsx` | `af10e3bd3bc7d2cb0fd54f3a1f8c66555a314d39b1686d0928a528083d62e91e` |
| `tests/integration/wms/phone-count-1392.test.ts` | `37eeccb7029d0cec7551568579f96a0dab357b630f50dece98395fe0e75e8654` |

Files M3.2b shares with other Release B work are in scope but not fingerprinted here: the phone lookup in `wms.controller.ts`, and the phone app shell (`phoneApi.ts`, `phoneTasks.ts`, `PhoneTaskPage.tsx`, `MobileAppLayout.tsx`, `PhoneSessionEnded.tsx`, `PhoneStartPage.tsx`, `PhoneHomePage.tsx`).

### M3.3a Pick server and shared parts (2026-12-24): COMPLETE, accepted by the owner 2026-12-24

**State: built and tested locally, uncommitted on `feat/release-b` at `5dc58dd85`; not certified.** HIGH risk: the independent security review is outstanding and now also covers the phone's Pick lookup and map route. No phone screen uses this yet.

**Owner decision.** D1 to D7 were ratified on 2026-12-24 and amended twice that day: no bin barcodes in the phone's map answer; and one "Try again" action, with contact@laSyncro.com for failures it cannot settle. The rules live in the
[Pick playbook](../../../playbooks/pick_exception_workflow.md#15-picking-on-a-smartphone--gh-1392-m33-2026-12-24).

| Gap | Now |
|---|---|
| A phone could look codes up only in a Count | Also inside its active Pick: product and match method, and the unit only for a scanned unit label |
| The map was closed to phones | `GET /floor-planning/grid` is open, without bin barcodes. The computer's answer is unchanged. Everything else there stays closed |
| An unknown Pick save counted as saved, and could stay unknown for good | It counts as unsaved. "Try again" settles it, and repeats the identical request only when nothing is recorded |
| A small screen drew bins a few pixels wide; rack-level bins were not on the map | `minDestinationWidth` centres the same map on the bin; `rack_level` is passed through, also for the computer's maps |

| Check (`SAME_SESSION_VERIFY`) | Result |
|---|---|
| RED, server | 10 of 17 failed. 7 were the missing lookup and map route; 3 were wrong expectations in the new test, corrected below |
| RED, phone and map | 25 of 35 failed. The map cases were repeated on the original canvas: bin 8.3 px wide, 24 asked |
| Server, disposable PostgreSQL | new suite and 6 neighbours: 134 of 134. The harness itself exited 1, see below |
| Phone and computer Pick screens, current sources | 342 of 342 |
| Wider screen and map run | 842 of 856. The 14 are one suite on an outdated local build, see below |
| Types | web 19 (baseline), 0 in changed files; wms 0; backend 0 |
| CI registration contracts | 48 of 48, after two corrections |
| Frozen files | all match except the two D1 reopened |

**Duplicate prevention.** For a pick, a shortage and a nothing-found report, sent twice in turn and overlapping: one record, one stock removal, stock lower by exactly the units picked. A delayed pick after a shortage, and a repeat after take back, are refused.

**First failures, kept.** The new server test expected one stock row for a pick (there are two: removal and reservation release) and expected a phone to reclaim a Pick that was taken back (only a newly started phone can); it also used up one shop's stock and named two routes that do not exist. The first two CI registrations missed the workflow command and the targeted command list; the contract tests caught both.

**Open, not caused by this change.**
- The harness exits 1 after dropping its own database, because an older test database (`synchroflow_test_1utt_...`, 2026-12-23 18:05 UTC) is still there with two connections. It was left alone.
- `phone-scan-info-1392` fails here under the normal test configuration: it loads `@lasyncro/wms` from a build older than its sources. With current sources it passes. A dependency build fixes it.

**Limits.** The recovery is proven against a simulated server on the client side. The map is measured in a simulated browser, not on a phone. A bin on a rack level lights its whole rack.

| Reopened file | New SHA-256 |
|---|---|
| `packages/backend-core/src/services/phone-session.service.ts` | `ed85c75c3ede9af3903ad118bdec8158e15e0d29434dfde39020612341760b4c` |
| `apps/frontend/src/phone/savedWork.ts` | `9f5f2afdcefd5ff9d5719b14c19727f695a94f00b072c1da6486444c1a659e50` |

### M3.3b Pick on the phone (2026-12-24): COMPLETE, accepted by the owner 2026-12-24

**State: built and tested locally, uncommitted on `feat/release-b` at `5dc58dd85`; not certified.** HIGH risk: the independent security review is outstanding and also covers this screen. Merchant entry stays closed: `PHONE_WORKFLOWS` is empty.

**Built.** `PhonePickPage` (the whole Pick), `PhoneTaskVisual` (map, then product; reusable for Count and Stow), and an optional visual in `MobileWorkflowShell`. The behaviour is in the
[mobile playbook 7.3](../../../playbooks/wms_mobile_workflow_playbook.md), the display standard in [CONTEXT-VISUAL-01](../../../agent_directives/product_design_principles.md). No server, scanner, Count or computer file was changed.

| Check (`SAME_SESSION_VERIFY`) | Result |
|---|---|
| CI selection | the workflow's own pattern lists `phone-pick-1392` |
| WMS build refreshed | `phone-scan-info-1392` 19 of 19 under the normal configuration; the 14 failures recorded in M3.3a are gone |
| RED | the new suite failed because the screen did not exist |
| Pick screen | 27 of 27 |
| Count screen, same shell | 25 of 25, file unchanged |
| Types | web 19 (baseline), 0 in phone files; wms builds clean |
| Browser, mocked API | 84 of 84: 360x640 and 390x844, each in light and dark, with a small and a large floor between them |
| Frozen files | all 20 fingerprints match |

**Measured in the browser.** Smallest highlighted bin 24 px wide (large floor), 32 px (small floor, short phone). Smallest camera 126 x 94 px (number step, short phone), 157 x 117 px at the other steps. Smallest product image 64 px high.
Evidence: [`gh1392-m33-acceptance/`](gh1392-m33-acceptance/) (script, results, one sheet of screens for each run).

**First failures, kept.** One of the first 26 tests expected an unconfirmed save after the server had already confirmed it; the test was corrected. The first browser run stopped when the development server reloaded itself, and rendered dark instead of light; a later one looked for a sheet title by the wrong role. All three were faults in the script.

**Open.**
- A rack level whose rack is stored as a **shelf** is centred on the map but not lit, because the shared map draws shelves flat. A level on a rack stored as a bin is lit. This is the shared map's existing behaviour, and the bin code is always shown in text.
- The scanner layout and the number control exist twice until M3.3c moves the frozen Count screen to the shared ones.
- The Pick playbook, section 15, still says that no phone screen uses the contract. It was outside this brief's files.

**Limits.** Not tried on a real phone or with a real camera, nor against a real server from the browser. Enlarged text was not tested. The storage guard added last was tested in the unit suite, after the browser runs.

| File | SHA-256 |
|---|---|
| `apps/frontend/src/phone/PhonePickPage.tsx` | `75095b46d1593f1b3c1441c8efbe2e9f76a910e8cd7c1a59698e3f9b57b673db` |
| `apps/frontend/src/phone/PhoneTaskVisual.tsx` | `357edb14b7c8771bdbdb0177d21e1881ecbf58cf2503ecaa046065afa1b2b49f` |
| `apps/frontend/src/phone/MobileWorkflowShell.tsx` | `7c7ea6c8d1dbe002c7cbdb80e39d13d81299801a2ecabe64d92d12ffb6d60fcf` |
| `tests/unit/ui/phone/phone-pick-page-1392.test.tsx` | `610823459bec034ab70ca3af1378f2c264ce8d7afe46f62f857845177e1b8df6` |

### M3.3c Count visuals (2026-12-24): COMPLETE, frozen by the owner

**State: built and tested locally, uncommitted on `feat/release-b` at `5dc58dd85`; not certified.** Display only. The independent security review stays outstanding, and merchant entry stays closed.

**Changed.** Count shows the map at the bin and product steps and the product image at the number step, through `PhoneTaskVisual`. It uses the shared scanner layout and number control; its own copies are gone. Its rules, saves, corrections and recovery were not edited. The only new request is the read of the warehouse map.
The shared number control now also takes "no number yet" and no upper limit, which Count needs. A visual now hides below 44 px instead of 56 px.

| Check (`SAME_SESSION_VERIFY`) | Result |
|---|---|
| RED | 3 of 5 new tests failed. The other 2 guard blind counting and the number control, and passed before and after |
| Existing Count screen tests | 25 of 25, file unchanged |
| New Count visual tests | 5 of 5 |
| Pick screen tests, same shared parts | 27 of 27 |
| Types | web 19 (baseline), 0 in phone files |
| Browser, Count, mocked API | 88 of 88: both sizes, each in light and dark |
| Browser, Pick again, 360x640 | 21 of 21 |

**Measured.** Smallest highlighted bin 24 px wide. Smallest camera 126 x 94 px, the same as in M3.2b's short layout. Smallest product image 49 px (a two-line name on the short phone).

**First failure, kept.** On the short phone a two-line product name left 49 px, and the image was hidden by the 56 px rule. The rule is now 44 px, in the shell and in the check.

**Closed from M3.3b.** The duplicated layout and number control, and the outdated Pick playbook sentence. **Deferred by the owner:** lighting a level of a rack stored as a shelf; not blocking, because the bin code is always shown.

**Limits.** Not tried on a real phone or camera. Enlarged text was not tested. The server was not run: no server file changed.

These fingerprints replace the earlier ones for the same files:

| File | SHA-256 |
|---|---|
| `apps/frontend/src/phone/PhoneCountPage.tsx` | `8468504c65cfc4b8ac63f814bb3fa7900e52b91135810368fceb174196d65862` |
| `apps/frontend/src/phone/MobileWorkflowShell.tsx` | `6a53141f605b8cac6db0267ee1935aaf13e73824faca353b68ef0cf0fc6ee1a6` |
| `tests/unit/ui/phone/phone-count-visual-1392.test.tsx` | `1f6b3635a6f6f4cfd5d1e4dddfad591d7bbc1fc65386319e45acbed45d3ba35b` |

### M3.3c freeze (owner, 2026-12-24)

**State: implementation accepted and frozen by the owner; uncommitted on `feat/release-b` at `5dc58dd85`; not certified (independent security review outstanding).** Recorded from the existing evidence above, without repeating verification. All 25 fingerprints recorded for GH-1392 in this ledger (the latest for each file) matched before and after M3.4.

### M3.4 Integrated acceptance (2026-12-24): COMPLETE, one display defect, no launch blocker found

**State: verified locally; no product file changed; nothing committed.** Evidence class `SIMULATED_TEST`: a real browser, the real application API and a disposable PostgreSQL as `sf_app`, with a simulated camera. It is not physical-device or security certification. Merchant entry was opened only inside the test browser.

| Area | Result |
|---|---|
| 1 Pairing, one-task and all-work sessions | PASS. The QR picture on the computer was decoded and opened. A used code is refused |
| 2 Scan Info, Count, Pick | PASS. All three finished against the server |
| 3 Handover, ownership, interruption | PASS. Lost phone, takeover with unsaved work, reload, signed-in work resumed on a new phone |
| 4 Wrong scans, duplicates, uncertain saves, retry | PASS. Answers lost before and after the server saved: each save recorded once |
| 5 Inventory truth, blind counting, completion | PASS. Stock fell by exactly the picked units. Counting changed no stock; no answer to the phone carried an expected quantity |
| 6 Map, highlight, product image | PASS for bins. A level on a rack stored as a shelf was not retested (deferred earlier) |
| 7 Inline camera, no scrolling, touch targets, themes | PASS at normal text size. At 130% text: finding F2 |
| 8 Try again, Contact support, Report problem | PASS |

**Findings, both deferred, neither a launch blocker.**
- **F1.** After the last item of a Pick, "Picked 2" is never shown: the scanner clears the message when it closes (`PhoneScanner.tsx:38`). The screen does go on to "All picked", and the save is correct. Seen 3 times out of 3. By the source, the last save of a Count is affected too; not measured.
- **F2.** At 360 px wide with 130% text, "Start camera" and "Type a number" break over two lines and touch the edge of their button, and the Scan Info product sheet scrolls by 49 px. Everything stays readable and tappable. At 390x844 there was no failure.

**First failures, kept.** Every other failed check was a fault in the script: it expected labels where the server allows a visual pick, expected a second phone to take a task without the computer, assumed the item order, and read the screen between two states. A repeated camera scan was once not counted; a targeted rerun counted it at once, twice out of twice. The cause of the first miss was not proven, so repeat scanning belongs in the physical-phone acceptance. One QR picture could not be read by the test's own decoder at its first size.

**Not verified.** Real cameras, sound and vibration; Safari; iPhone and Android text settings above 130%; a password-confirmed code for another worker, a cancelled task and an expired session (earlier tests only); Scan Info with a confirmed quantity (the fixture's stock had no movement history, so it said "not confirmed").

Evidence: [`gh1392-m34-acceptance/`](gh1392-m34-acceptance/) (scripts, results, one sheet of screens). The test database was dropped with no orphan; containers, network, volumes and ports of this run are gone.

### GH-1392 physical phone session: prepared, not run (2026-12-24)

The runbook, checklist, test data, printable labels and one start/stop script are in [`gh1392-phone-session/`](gh1392-phone-session/README.md). No product file changed.

With the owner's OK, a production-mode copy of the frontend was built outside the project, with phone entry open only in that copy. Pairing, Scan Info, Count, Pick, handover, a cancelled Pick and signing out worked in it on this Mac, through the same restricted door the phones will use (`SIMULATED_TEST`, simulated camera). This is not the release's production bundle verification: phone entry was opened and the server was not in production mode.

- **Measured in the built copy:** the phone page downloads 33 files, about 0.9 MB compressed, including parts of the computer app (known limit). The scanner is a separate file, loaded only when the camera starts.
- **Earlier open points:** signing out from the You page and Scan Info with a confirmed quantity now pass. Repeat scans in Count: 10 of 10; the single miss in M3.4 did not come back.
- **Learned:** a Pick that a phone has started cannot be cancelled on the computer (409, status `picking`); "This task was cancelled" follows when customers cancel all its orders. After the computer takes a Pick back, the phone can still check a bin, which records nothing, and is told at its next save.

**Not run:** the temporary HTTPS address, which needs the owner's OK. Physical-device acceptance stays outstanding.

## Release B: certification readiness (2026-12-24)

**State: engineering scope implemented and frozen on `feat/release-b` at `5dc58dd85`; uncommitted, not reviewed, not in CI, not certified, not deployed.**
Read-only reconciliation of this ledger, source and GitHub; no test, build or production access. It replaces the "Outstanding" lists of the Release B
sections above. The order and dispositions marked "proposed" are the agent's, not owner decisions.
**Updated the same day** by "Release B: owner decisions and governance closure" below: items 3, 6 and 7 are closed. Item 4 was closed after that, in the last section.

### Blocks certification

| # | Obligation | State |
|---|---|---|
| 1 | One consolidated independent review (`INDEPENDENT_INTEGRATED`): AMD-1, AMD-2, D6 with settlement and location rule, order names, GH-1234, D2, GH-1396, GH-1392 S2.1 to M3.3c, migrations 0285 to 0292 | Not started |
| 2 | GH-1024: one controlled draft, completed as paid, on the running release | **Closed 2026-12-24:** passed, see the last section |
| 3 | Governance: CONTEXT-ECONOMY-01 and RESOURCE-ECONOMY-01 | **Closed 2026-12-24:** both are in the workflow and the agent instructions |
| 4 | `pack-line-identity-f10` integration suite | **Closed 2026-12-24:** registered in `release-a-lsu`; 3 of 3 passed locally. It has not run in GitHub CI |
| 5 | GitHub CI | Never run on this code. The branch is not on GitHub |
| 6 | GH-1050, GH-1081, GH-1259: "required to prove" in the scope proposal | **Closed 2026-12-24:** deferred to Release D by the owner |
| 7 | GH-1396: visual check of the new Receive and Stow screens | **Closed 2026-12-24:** the browser acceptance of 2026-12-23 is accepted by the owner. "Not done" was an error in this section |

### Blocks deployment, after certification

- Read-only production counts: `OPEN` rows in `shopify_webhook_registration_recoveries` (D2 claims every due row), and installed shops without a mapped
  warehouse (each unpicked fulfilment there becomes a stock review).
- Migrations 0285 to 0292 together on the production PostgreSQL version (17.2; no such run is recorded here). 0288 and 0290 refuse to roll back once used.
- Owner authorization of the merge, the eight migrations and the exact `main` SHA.

### Closed by this reconciliation

- **Private data in fulfilment logs (D6):** corrected in source. Payload logging is gone; the handler logs identifiers and shape only.
- **Merchant-accessible reconciliation (D6):** delivered by review settlement (migration 0288).
- **CI registration:** the 18 new integration suites are all in `db-regression-targets.json`.

### Smartphone entry: closed

`PHONE_WORKFLOWS` is `{}` (`phoneWorkflows.ts:8`). `UsePhoneButton` therefore renders nothing and `PhoneTaskGate` passes through; three tests assert it is empty.
**Limit:** this closes the entry in the screens, not on the server. `/phone` and `/api/v1/phone` ship active, and a signed-in user could request a code by calling
the API directly. The phone security review is therefore required for Release B although entry is closed.

### Deferred

| Obligation | To |
|---|---|
| Physical smartphone acceptance (GH-1392), findings F1 and F2, repeat scans, shelf-level highlight; then opening merchant entry | D; not waived |
| Printer connectivity | D |
| Physical printing and scanning of bin and product labels (GH-1099, GH-1396) | D |
| GH-1050, GH-1081, GH-1259 | D |
| Live verification in both directions, reviewer journey and the other earlier Release C items (GH-1138, GH-1369, GH-1370, GH-1379) | D |
| D1, D5 | Deferred by the owner. D1 returns only for a demonstrated blocker |
| D4 overage delivery | Conditional; conditions confirmed by the owner 2026-12-24 |
| Recovery of existing orders, order 1011 last | After deployment, each separately authorized |

The billing Help article was corrected on 2026-12-24: it no longer says that usage above plan volume is billed.

### Order (proposed)

1. Owner dispositions: done 2026-12-24. Next, the GH-1024 draft and the Release A checks now due (shops 59 and 64).
2. The f10 suite: done 2026-12-24. Freeze one fingerprint.
3. Independent review; correct only confirmed blockers, then review only the changed part.
4. Commit by explicit list, push, open the PR, CI green.
5. Production counts and the PostgreSQL 17 rehearsal.
6. Merge, certify the exact `main` SHA, authorize, deploy, verify. The fulfilment acceptance uses the GH-1024 draft order.
7. Recovery operations, Help, `RELEASE-OPT-01`, housekeeping. Then Release C.

## Release B: owner decisions and governance closure (2026-12-24)

Documentation only. No product code, test, build, production or GitHub change. Release B stays uncommitted, unreviewed and uncertified.

### Owner decisions

| Subject | Decision |
|---|---|
| GH-1050, GH-1081, GH-1259 | Deferred to Release D |
| GH-1396 browser acceptance | The existing evidence is accepted. Physical printing and scanning are deferred to D |
| D4 overage delivery | Deferred until the earliest of: the first non-test merchant's first paid cycle ending, or any paid shop reaching its included allowance |

### Basis for GH-1050 and GH-1081 (`SOURCE_FINDING`)

- **GH-1050:** a return write-off adds a `write_off_return` movement and leaves `inventory_truth` unchanged, as the issue says. The drift it predicts does
  not follow for shops on `reconcile_opening_expectation_v2`: the damaged unit was never credited, and the projection rebuild and recount checks ignore that
  movement type. Reducing stock at write-off would remove a unit that was never added. Shops on `legacy_opening_balance_v1`, where a restocking refund
  credits stock at once, belong to GH-1072.
- **GH-1081:** shown once, on reviewer shop 1 (2026-09-09), where root stock was already negative. Stow refuses the last units; it does not duplicate stock.
  No ordinary path to negative root stock was found in a v2 shop. One path is not excluded: removal at a reserved location has no stock guard. Reassess if a
  v2 shop shows negative root stock. Do not weaken the Stow guard.
- **GH-1259:** not re-verified. It concerns re-seeding the App Review shop.

### D4 monitoring obligation

While D4 is deferred, nothing alerts the operator. The owner is responsible for checking both conditions:

| Condition | What to check | Act |
|---|---|---|
| First paid cycle | Any non-test shop on Core, Growth or Scale, and the end date of its first paid billing cycle | Deliver D4 before that date |
| Allowance | `shipped_orders` in the open usage period of every paid shop, against 2,000 (Core), 7,500 (Growth) or 20,000 (Scale) | Deliver D4 before any shop reaches it |

- **Start:** when Release B is deployed. **End:** when D4 is delivered and verified.
- **Frequency (agent proposal, not yet ratified):** weekly, and on the day a non-test merchant starts a paid plan. Record each check here with its date.
- Each check reads production and needs its own authorization. No check has been run yet. The last read (2026-12-22) found no overage event in any shop.
- **If either event comes near, D4 moves ahead of Release D.** Units not sent before a billing cycle closes cannot be billed: LaSyncro under-bills, and no
  merchant is overcharged.
- **When D4 is delivered:** first restore the wording on every surface listed in "Release B: overage statements audit" at the end. Overage events already recorded in an open cycle could then be sent, so decide on them
  before activation.

### Billing Help corrected

`manage-plan-usage-and-payments.mdx` said that additional processed orders are billed at the plan's overage rate. It now says that they are counted, that no
charge for them is currently added to the bill, and that the app may still show the rate or an estimate. The pricing page
(`PricingPlans.tsx:44`, `:62`, `:80`) lists the rates. **Corrected later the same day:** this entry first said that shops see the usage banner
`ShippedOrderCapBanner`. They do not; no screen uses it. See "Release B: f10 registration and usage banner".

### GH-1396 browser acceptance and Stow correction (2026-12-23)

This was run in a separate Codex session on a disposable local fixture and was never recorded here. That is why the readiness section wrongly said "Not done".

1. **First run: BLOCKED.** Both bin codes and both product-code copies decoded from the PDFs. Receive required the acknowledgement separately from printing. Stow
   refused two units in a one-unit bin (`409 LOCATION_CAPACITY_EXCEEDED`) and left stock unchanged. But the screen then said to scan another bin while the
   scanner was hidden and the refused count could still be sent.
2. **Correction, approved by the owner ("Option B").** After a capacity refusal, the refused count is cleared and the operator can change the quantity or scan
   another bin. A new placement gets a new operation ID. Only `StowSessionPage.tsx` and its test
   `StowSessionPage.expected-units-lsu-visibility-01.test.tsx` changed.
3. **Tests:** 5 expected failures before the correction; 11 passed after it, in two suites.
4. **Second run: COMPLETE.** The recovery worked, and order `#GH1396-1` went through Stow, Pick and Pack with product codes, no unit labels and no owner override.
   Final on-hand, reserved, committed and available stock: 0.

**Known minor findings:** Receive shows "0 of 1 lines counted" beside a finished 2/2 count (deferred by the owner). In Pack, raising the quantity per scan
leaves focus on the `+` button, so the scanner field must be selected again (reported, no disposition recorded).

**Limits:** simulated scanner input and decoded PDFs, not a printer or a hardware scanner. The evidence is not an independent review. **The review must include
the Stow correction.**

Current SHA-256: `StowSessionPage.tsx` `4ee2d092be0b3c9c73e8324dedf064f12e45c1950d300063f75a4a02120c127a`; its test
`94a3f3eca58f194d8fef8a2970c964c9515860924f8c0bb520dcd229fc9372e3`. Neither has changed since the correction. The evidence is on the owner's machine only, in
the Codex folder `2026/12/23/01a2a40a-6bdc-7701-b40e-5167da7bb2ef/gh1396-browser`:

| File | SHA-256 |
|---|---|
| `browser-observations.json` | `6fe6a921acd4cdda22602e11470a8beb6acee6c943231f23dd3e885847d711f5` |
| `correction-browser-evidence.json` | `28e10af05c94ad32c36ef4250fd033275958a01bff28eb0e05d67e5dc4ed1e1b` |
| `stock-after-corrected-refusal.txt` | `d10e1eeac843df404cb17b02d01a633238e5e8f41d054b21dc2d0aa7432e2de4` |
| `stock-after-packed.txt` | `a316fdcefb1c0f972028240ebd4a3dd85b38b741ebbc8d362a22c718fc18c274` |
| `final-order-warehouse-state.txt` | `cb6ff3a66f5a825dbb1e865ce7e2bfc58e7e6482d4cf415c4aa6cd320d02982e` |
| `stow-correction-red.log` | `f6c6d935d588ab2d81f471ea581c8b670f976713a7547fd0b7727094533d6890` |
| `stow-correction-green.log` | `016dc60ae0a794eeee46c3d10faa9d28040e8e9e71df02c0c5705012e3c84cd7` |

### Governance

CONTEXT-ECONOMY-01 and RESOURCE-ECONOMY-01 are in the engineering workflow, next to TIME-ECONOMY-01, and in the agent instructions. The wording comes from the
owner's briefs of 2026-12-23. Nothing was added to it.

### Still blocks certification

1. The consolidated independent review, now including the Stow correction.
2. GH-1024: one controlled draft, completed as paid, on the running release.
3. GitHub CI on this code.

The `pack-line-identity-f10` suite was on this list and is closed in the next section.

## Release B: f10 registration and usage banner (2026-12-24)

### `pack-line-identity-f10`

- **Registered** in the target `release-a-lsu`: step "Run Release A LSU compatibility regressions", job `regression-fulfilment`. The LSU contract requires the
  suite, and this target owns Pick and Pack identity. Changed: `scripts/ci/db-regression-targets.json` (command, sources, certification inventory) and
  `.github/workflows/ci-security.yml` (one path). The suite itself is unchanged.
- **Selection checked without running the target:** the workflow step, target command, sources and inventory hold the same nine files, and Jest lists the same nine.
  f10 is in one target only. Impact selection for f10 returns `release-a-lsu` and its two consumers, as for the other eight. The CI contract tests were not
  run, because the brief allowed only the f10 suite; GitHub CI runs them.
- **Run:** `scripts/ci/local-integration.sh tests/integration/wms/pack-line-identity-f10.test.ts`, one suite, one shard. **3 of 3 passed** (`TARGETED_INTEGRATION`):
  product and variant identity on order open, the same on Pack free scan, and tenant isolation. Total 136 s, of which 89 s was the harness's own build.
- **The runner exited 1 after the pass** (`CLEANUP_FAILURE_STAGE=inventory`). It refuses any remaining `synchroflow_test_*` database. The one that remains
  belongs to the GH-1396 fixture, which was left alone. The database of this run was dropped.

### Usage banner

- `ShippedOrderCapBanner.tsx` now says that additional processed orders "are counted, but not currently charged", below and above the allowance. The rate is
  gone from the banner. Text only: no billing logic, thresholds or layout changed.
- **No screen uses this component.** Nothing imports it, so this correction changes nothing that a merchant sees today.
- **Verified:** the two contract files that read the banner and the billing Help article, 21 of 21. Frontend `tsc`: `TARGET_ERROR_COUNT=0`,
  `TSC_ERROR_COUNT=19`, none in this file. No rendering test was added, because the component is not rendered.

**Closed the same day** by "Release B: merchant-facing overage wording" below. At this point two screens that merchants do see still presented the charge as
active, and tests pinned their wording:

| Screen | Text |
|---|---|
| Billing settings, usage panel (`BillingSettings.tsx:983`) | "Overage billing", "Automatic", then the rate per additional processed order; above the allowance also "Estimated overage" |
| Top bar usage popover (`TopnavbarContent.tsx:253`) | "Overage active", "Estimated overage", and the rate per additional order |

The usage alerts (`Additional orders are $… each`) also quote the rate.

## Release B: merchant-facing overage wording (2026-12-24)

Billing settings and the top bar usage popover now match the billing Help article. Both say: "Additional processed orders are counted, but not currently
charged." Text only: no billing logic, thresholds, styles or API fields changed.

| Screen | Removed | Kept |
|---|---|---|
| Billing settings, usage panel | "Overage billing" (now "Additional orders"), "Automatic" with the rate, "Estimated overage", "before overage" | Usage meter; remaining, total, included and additional orders; "Processing continues normally" |
| Billing settings, plan cards | "with automatic overage" on Core and Growth | The allowance line |
| Top bar popover | "Overage active" (now "Above your allowance"), "Estimated overage", the rate | Processed, remaining and additional orders; reset date; link to billing |

- Two money-format helpers had no other use after this and were removed.
- **Tests:** only the assertions pinning the removed wording changed, in `BillingSettings.provider-routing.test.tsx` and `TopnavbarContent.billing-usage.test.tsx`.
  The five changed tests failed on the old screens (5 of 42) and pass now. They also assert that no estimated charge is shown.
- **Verification** (`SAME_SESSION_VERIFY`): four affected frontend suites and two contract files, 71 of 71. Frontend `tsc`: `TARGET_ERROR_COUNT=0`,
  `TSC_ERROR_COUNT=19`, identical to the baseline.
- **Not checked** in a running browser.

The usage alerts, the pricing page note and the Help reference to an estimate were still open here. They are closed in the next section.

## Release B: overage statements audit (2026-12-24)

Text search of the web app, mobile app, modules, backend messages, marketing site, Help and `llms.txt`. Copy only: no billing logic, thresholds, alert titles,
rates or design changed. Statement used everywhere: "Additional processed orders are counted, but not currently charged."

### Surfaces to restore when D4 ships

| Surface | File | Before the deferral |
|---|---|---|
| Usage alerts at 90% and 100%, in the app and as push notifications | `billingUsageThreshold.service.ts` | "Additional orders are $X each"; "Processing will continue normally at $X per additional order" |
| Pricing page note | `PricingPlans.tsx` | "Paid plans charge for extra orders at the rates shown above" |
| Billing Help article | `manage-plan-usage-and-payments.mdx` | "additional processed orders billed at the plan's overage rate" |
| `llms.txt`, one added line | `packages/landing-page/llms.txt` | No such line |
| Billing settings: usage panel and plan cards | `BillingSettings.tsx` | "Overage billing", "Automatic · $X per additional processed order", "Estimated overage", "remaining before overage", "with automatic overage" |
| Top bar usage popover | `TopnavbarContent.tsx` | "Overage active", "Estimated overage", "Additional orders: $X each" |
| Usage banner (no screen uses it) | `ShippedOrderCapBanner.tsx` | "Additional processed orders are billed at $X each" |

Restore the assertions in `BillingSettings.provider-routing.test.tsx` and `TopnavbarContent.billing-usage.test.tsx` with them. The earlier text is in Git at
`5dc58dd85`. **Alerts are stored when they are created,** so alerts sent before a wording change keep their old text.

### Kept

- **Published rates:** $0.08, $0.06 and $0.04 per additional processed order on the pricing page and in `llms.txt`. The alerts show the rate as "Plan rate".
- `OVERAGE_BILLING_UNAVAILABLE` (`wms.controller.ts`): an error for a shop without a supported billing provider. It does not say that a charge is active.

**Verification:** `commercial-surface-parity` contract, 19 of 19; it reads the pricing page, Help, `llms.txt` and Billing settings. No assertion pins the alert
messages, so none changed and no alert suite was run. A repeat search found no remaining statement that additional orders are charged. Not checked in a browser. Plan text held in Shopify (App Store listing and Shopify's
pricing page) is outside the repository and was not checked.

## Release B: independent review and counted Stow CI registration (2026-12-24)

**Independent review: complete. Certification: BLOCKED** by two proofs that do not exist yet, not by a code defect. This supersedes item 1, "Not started", in
"Release B: certification readiness". The certification decision stays with the owner.

- **Route:** `INDEPENDENT_INTEGRATED`, in a separate read-only session, on the frozen work at `5dc58dd85`. The work was identical before and after.
- **Result (`SOURCE_FINDING`):** no confirmed release-blocking code defect in orders and money, inventory and fulfilment, migrations 0285 to 0292, privacy,
  GH-1234, GH-1396 with its Stow correction, the phone work or the billing wording. Merchant phone entry is closed.
- **Closed question:** customer redaction keeps the fulfilment `location_id`.
- **Limits:** no test was run; recorded results were reused. The phone and warehouse screens, the end of the line-repair service and the detailed phone sections
  of this ledger were not read in full.

**CI gap found by the review, closed.** The counted Stow server tests (GH-1396 R5 to R10) are in `barcode-execution-invariant-1085`, which CI did not run. The
suite is now in `warehouse-execution-integrity` (job `regression-floor-execution`), which already covers Free Stow and Pack custody. Only
`db-regression-targets.json` and `ci-security.yml` changed.

| Check (`SAME_SESSION_VERIFY`) | Result |
|---|---|
| Registry, workflow and certification inventory | one target, one step; same pattern in the registry and the workflow |
| Five CI registration contract suites | 187 of 187 |
| Integration evidence, reused | R1 to R10 with 12 related suites, 238 of 238 (GH-1396 section). Not rerun, and not yet run in GitHub CI |

The reviewing session made this registration, so it is not itself independently reviewed. Seven other changed integration suites stay outside CI: the four listed
in "Release B: fulfilment-location authority", and `global-search-api`, `order-intake-classification` and `projection-worker-canonical-quarantine`.

### Remaining before certification

1. GH-1024: one controlled draft, completed as paid, on the running release.
2. Green GitHub CI on the exact commit. It has never run on this code.
3. The owner's certification decision.

### Remaining before deployment

1. Read-only production counts: `OPEN` webhook-recovery rows, and installed shops without a mapped warehouse.
2. Read-only check whether the production migration role has `BYPASSRLS`. `auth_blueprint.md` says yes; the comment in migration 0273 says no. Phone code lookup
   (0291) and the 0290 and 0291 rollbacks need it; applying the migrations does not.
3. Migrations 0285 to 0292 together on PostgreSQL 17.2. 0287 locks `domain_events` and `external_order_identity_map` while it backfills. 0288 and 0290 refuse
   rollback once used.
4. Owner authorization of the merge, the eight migrations and the exact `main` SHA. The D4 monitoring obligation starts at deployment.

## Release B: final CI/CD assurance (2026-12-24)

**COMPLETE for this brief. Certification still waits for the items at the end.** Tree unchanged except `scripts/ci/db-regression-targets.json`,
`.github/workflows/ci-security.yml` and this ledger. No product, test, fixture or gate change; no production access.

### The seven suites outside CI

Six are registered in existing steps, because Release B changed the code they protect and no CI suite covers the same contract. One stays out.

| Suite | Decision | Reason |
|---|---|---|
| `shopify-fulfillment-line-integrity-033` | `smb-merchant-stress` | Out-of-order cancellation, over-fulfilment, tenant isolation and grants of the fulfilment ledger |
| `shipment-integrity-hardening-035` | `smb-merchant-stress` | Order-scoped shipping and one write-back to Shopify per shipment; no CI suite covered write-back |
| `order-intake-classification` | `smb-merchant-stress` | Orders with unmapped lines stay out of the Order Pool; no CI suite covered it |
| `projection-worker-canonical-quarantine` | `smb-merchant-stress` | AMD-1 adds two reasons to refuse an order; a refused order must not stop the queue |
| `batch-cancel-owned-reservation-r0-1` | `warehouse-execution-integrity` | Exact reservation release on batch cancellation; no CI suite covered it |
| `reservation-unwind-batch-cancel-concurrency-r0v1` | `warehouse-execution-integrity` | The same against a concurrent Shopify fulfilment |
| `global-search-api` | Not registered | Release B changed only order search, which `order-name-identity`, `order-financial-truth-amd2` and `global-search-categories-mi-d27` cover in CI |

- **Run (`TARGETED_INTEGRATION`):** the six together, one shard: **78 of 78**. The runner then exited 1, as recorded for f10, because the GH-1396 fixture
  database still exists; this run's database was dropped.
- **Contracts:** five CI, selection and release-gate suites, **234 of 234**. For both targets the pattern, sources and inventory name the same suites (24 and 25).
- **Cost:** about 2.5 minutes of test time locally, in two existing jobs. No new job, database or setup. Both steps keep their 30-minute limit.
- **Limit:** `order-intake-classification` B3 failed once without a message on 2026-12-22 and has passed since. The release gate accepts no assertion failure, so a
  repeat in GitHub CI would refuse the commit and need a cause, not a retry.

### Counted Stow registration: confirmed

Checked in a session other than the one that made it. `barcode-execution-invariant-1085` is in one target, one workflow step and one inventory entry. The step runs
only after live RLS passes, cannot continue on error, and its job is required by the development gate and by certification. R5 to R10 are present, with no skipped
test. The suite was not rerun; its 238 of 238 evidence is reused. The six registrations above are `SAME_SESSION_VERIFY`.

### Exact-SHA certification and deployment: consistent

- The gate accepts only a full `certify` run on `main` for the exact SHA, with every regression group, UI and cutover job, and a main UI run for that SHA. Deployment
  checks the SHA before the gate, before migrating and on every running Machine.
- Release A shows it working: certification 51128558933 and Fly Deploy 51133409723 are both `5dc58dd85`.
- The branch is not on GitHub, so nothing here is certification evidence.

### Certified build reuse: not implemented

| Option | Saving | Why not |
|---|---|---|
| Build once per certification, share with five database jobs | At most 167 s of runner time | Needs a new job (install and build, about 2 minutes) before all five: no net saving, later results |
| Reuse the certified build for the deploy's migration runner | At most 32 s of 698 s | Dependencies must still be installed, and a cross-workflow artifact needs its own trust rule |
| Reuse it for the production image | None today | Fly builds the image itself from source; changing that is an architecture change |

**Measured opportunity for `RELEASE-OPT-01` (proposal, not approved):** the migration step took 221 s in the last deploy. Applying 0284 took at most 14 s; preparing
the ledger took 55 s and the final RLS gate 149 s, both through the database proxy. The migration runner was not changed.

### Consolidated migration rehearsal: confirmed, with a correction

Run on a disposable PostgreSQL **17.8** (production is 17.2) with the production runner and separate migration and runtime roles. The database held no merchant data.

| Path | Result |
|---|---|
| Fresh to 0284, then 0285 to 0292 | Pass: 291 migrations, RLS gate passed; a second run changed nothing |
| Dump and restore at 0284 as in the playbook (`--no-owner --no-privileges`) | **Refused** before 0285 (`RECONNECT_FINALIZER_ACL_INVALID`) |
| Restore keeping owners and grants | **Refused** before 0285 (`PRIVACY_DEFINER_HELPER_INVALID`): a dump omits a grant that equals the default, and 0266 requires it to be explicit |
| The same, with that grant repeated | Pass: 0285 to 0292 applied; schema equal to the first path apart from how PostgreSQL prints type casts |

Procedure for a copy of production, replacing the restore flags in `migration_drift_playbook.md` section 4 (transferred to the playbook on 2026-12-24, which is now the authority):

1. PostgreSQL 17. Create the roles first: the migration role, `sf_app`, `sf_privacy_executor`, `sf_shopify_reconnect_executor`, `sf_shopify_reconnect_owner`.
2. Restore **without** `--no-owner` and `--no-privileges`.
3. `REVOKE TEMPORARY ON DATABASE <copy> FROM PUBLIC;` and `GRANT EXECUTE ON FUNCTION public.privacy_erasure_active(text) TO PUBLIC;`
4. Run the compiled `runMigrationsWithChecksum.js` with `NODE_ENV=production`, `DATABASE_URL` (migration role) and `APP_DATABASE_URL` (`sf_app`). Expect 0292 last.
5. Run it again: no change. Record how long 0287 takes; that is its lock time on real volumes.

Each migration commits separately, before the new runtime is deployed. A failure part-way leaves the earlier ones applied under the old runtime: correct forward.
Rollback was not rehearsed here.

### Remaining before certification

1. GH-1024: **passed 2026-12-24**, see the last section.
2. Commit, PR, green GitHub CI, merge, then a green `certify` run on the exact `main` SHA.
3. The owner's certification decision.

### Remaining before deployment

1. Read-only production counts: `OPEN` webhook-recovery rows, and installed shops without a mapped warehouse.
2. Owner decision: rehearse on a copy of production data, or accept the empty-database rehearsal above. Only a copy shows the duration of 0287 and any data conflict.
3. Owner authorization of the merge, the eight migrations and the exact `main` SHA. The D4 monitoring obligation starts at deployment.

**Closed:** whether the production migration role bypasses row security. It does (read-only diagnostic run 47172707249, 2026-12-03).

## Release B: final composition and fingerprint (2026-12-24)

Status: release content frozen, uncommitted. Evidence class `SAME_SESSION_VERIFY`; no test, build or production access in this step.

**Composition**, on `feat/release-b` over `5dc58dd85`: 444 files (225 modified, 219 new, none deleted, none staged). 291 are product, test, CI or
configuration files and 153 are documentation and evidence. Migrations: 0285 to 0292.

| Fingerprint | SHA-256 |
|---|---|
| 291 files outside `docs/` | `9364d93ce01970c1b6fc45e825a20689a4801e0601541c8d95d4e158a9563c8e` |
| 443 files, all except this ledger | `3b4fea1a75f1b2e6180fd177dab0d337f4a8f5b0954cd152af529a2ffc8a2c6e` |

Method: list `git diff --name-only` and `git ls-files -o --exclude-standard`, sort with `LC_ALL=C`, run `shasum -a 256` on each file, then hash that list.
The ledger is left out because it cannot contain its own hash. Updated the same day after the GH-1024 record and the last documentation corrections.

**CI registrations.** The six suites registered on 2026-12-24 each have one owner, workflow step, inventory entry and release-gate group. No suite registered at
`5dc58dd85` was removed. The session that added them made this check, so it is not an independent review.

**Playbooks.** The tested restore procedure is now in `migration_drift_playbook.md` section 4, with a link from section 8.5 of
`production-migration-deployment-playbook.md`.

**Publication check.** All 43 screenshots were viewed and the text evidence was pattern-scanned. They show synthetic shops, people and products; no customer data,
credential or usable sign-in code was found. A local folder path in two evidence scripts and one text file was replaced after the recorded runs; the scripts were not rerun.

## Release B: GH-1024 pre-certification acceptance (2026-12-24)

**Result: PASS** against "Acceptance still required" in "Release B: GH-1024 paid draft orders". Read-only production check at 18:16 UTC on release `5dc58dd85`,
restricted application role. The owner created and completed the draft. No customer or shipping field was read.

**Fixture:** shop 62, Shopify order #1001 (`14558027743572`), one stocked line, 2 units, 1771.90 SEK, no custom line.

| Check | Evidence |
|---|---|
| Provider events | One verified `orders/create` (receipt 548) and one verified `orders/paid` (receipt 546), both processed; source `shopify_draft_order` |
| Internal events | Three more `orders/paid`: two deferred copies, because payment arrived about one second before creation, and one derived from the create event |
| Canonical order | One order, one identity record, one line with the correct variant, quantity and price; shown paid with the correct total |
| Failures | No projection failure and no intake exception |

**Separate failure, not part of this contract:** `orders/updated` (receipt 545) failed with `AMENDMENT_LINE_QUANTITY_INVALID`. Cause from source and stored data: AMD-1
(GH-1387), corrected in Release B and not deployed. The unresolved update holds the order from warehouse work.

**Preserve #1001:** do not fulfil, edit, refund, cancel or archive it. After deployment, first confirm that receipt 545 is resolved and the order is released
(AMD-1), then use it for the planned fulfilment acceptance. GH-1024 stays open until that passes. #1011 was not accessed.
