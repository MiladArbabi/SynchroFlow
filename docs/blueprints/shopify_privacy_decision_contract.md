# Shopify privacy decision contract — #1076

Historical baseline: owner-ratified D01–D07 and RED at `6ac2a63b7`. Subsequent implementation, verification and outstanding obligations are recorded below; the source baseline describes the earlier state, not current behavior. Risk: HIGH. Review route: `SAME_SESSION_VERIFY`.

## Source baseline

The app declares all three compliance topics on `/api/v1/shopify/webhooks` (`shopify.app.toml:8-13`). The route verifies the raw-body HMAC before its topic router (`apps/backend/src/api/shopify/shopify.routes.ts:23-37`; `shopify.verify.middleware.ts:19-52`). The topic router currently returns `200 received` for all three without dispatch (`shopify.webhook.router.ts:65-69`). This is the confirmed processing defect. The normal transport has a tenant-bound receipt, unique event keys and failure retry semantics (`webhookRouter.ts:118-171,247-283`; `integration_webhook_events` migration 0016:21-93). Its general ledger stores full payload JSON, so privacy handlers must avoid retaining unnecessary personal data there.

Known data surfaces include customer identity (`customers` migration 0017:4-30), order recipient address and phone (`0001_sovereign_baseline.ts:217-237`), deterministic customer hash (`shopify-to-canonical-order.ts:275-293`), domain event JSON (`domain_events` migration 0018:18-37), installation identity and credentials (`shopify_app_installations` migration 0014:4-28), and webhook JSON (`integration_webhook_events` migration 0016:21-46). This is a targeted source inventory, not proof of every table, log, artifact, job or backup.

Uninstall already provides a durable receipt and verification intent (`shopifyUninstallIngress.ts:15-55`; `appUninstalled.handler.ts:17-33`) and a credential authority fence (`shopify-app.service.ts:47-82`). It does not erase shop data. Customer, order and ledger tables have shop foreign keys and RLS (migrations 0017, 0001, 0016); whole-shop cascade safety is unproven.

## Ratified outcome and acceptance contract

- **D01 — Ingress.** Each authenticated privacy delivery enters durable, tenant-bound processing before success acknowledgement. Duplicate event IDs have one effective outcome. A failed durable write or processing handoff gets a retryable response. Invalid HMAC gets no receipt or mutation. Unknown shops and malformed identities fail closed without cross-tenant access.
- **D02 — Data request.** Resolve the Shopify customer only within the authenticated shop. Export all in-scope retained customer data, including linked order and payload copies once inventoried. Deliver through an authorized, secure channel; temporary artifacts expire and access is auditable. Never expose the export to another tenant or an unauthenticated requester. Historical application logs and externally hosted label files remain specific certification dependencies; review exports report `complete: false` until they are resolved.
- **D03 — Customer redact.** Irreversibly remove or anonymize in-scope customer identity and identifying fields, including duplicate JSON and job copies. Preserve legitimate non-identifying business truth where policy permits. Repeated delivery remains safe; partial failures retry without restoring identity.
- **PRIVACY-EXECUTOR-01 (owner-ratified, 2026-12-12).** D03/D05 may use a NOLOGIN, NOSUPERUSER, NOBYPASSRLS `sf_privacy_executor` role with explicit table and column grants. Its fixed-search-path function must derive tenant, customer and installation scope from a verified durable privacy request, reject unauthorized calls, and preserve tenant RLS. Only that bounded function may sanitize otherwise immutable event payloads under SAFE-02-PRIVACY-1076. `sf_app` receives no unrestricted table updates or arbitrary SQL authority. Tombstones fence replay and synchronization. This authorization covers disposable PostgreSQL verification, not production migration or deployment.
- **PRIVACY-FENCE-01 (owner-ratified, 2026-12-12).** The protected reconnect assertion may admit exactly one additional `domain_events` trigger: `privacy_domain_event_fence` → `public.privacy_event_write_fence()`, BEFORE INSERT OR UPDATE, row-level, enabled, no WHEN clause or arguments, SECURITY INVOKER, fixed search path, body pinned byte-for-byte. Implemented as protected-runner security evolution 0266 (`20261222120000_0266_shopify_customer_redaction`), which runs the unchanged 0220 contract with only that trigger-list literal extended, then pins the fence, executor role attributes, the executor column-grant allowlist and executor-function ACL. The 0266 epoch is also registered in `scripts/shopify-reconnect-prerequisites.js`. Every other unexpected or altered trigger remains rejected; normal immutable-event protections are unchanged.
- **D04 — Shop redact.** Remove shop-owned personal data and credentials in dependency-safe order, with shared user accounts protected. Do not equate uninstall with erasure. Shop identity and current installation authority must be checked before destructive work.
- **D05 — Reinstallation.** Fence stale workers and requests by installation epoch; an older redact cannot erase a new installation, and stale sync/replay cannot recreate erased data. Reinstall behavior is explicit and tested.
- **D06 — Retention.** Each lawful exception identifies data class, basis, owner and expiry rule; retain only minimal nonpersonal audit evidence. Backup expiry and restore procedures must prevent erased-data resurrection. No legal period is inferred from code.
- **D07 — Product boundary.** Backend-first automation. Reuse Settings, notifications and authenticated delivery mechanisms when they satisfy D02. No dedicated privacy workspace or new frontend components without demonstrated need.

## Minimal regression contract

1. DB-free HTTP/router RED test: all three configured privacy topics must reach a processing entrypoint instead of returning an unconditional success. Existing HMAC tests and subscription contract remain neighbors.
2. Disposable database tests under restricted `sf_app` role: receipt/duplicate/retry behavior, shop isolation and malformed identity; complete customer export; customer anonymization across relational and JSON surfaces; shop erasure ordering and shared-account survival; worker/reinstall race fences. Assert post-state, not only handler calls.
3. Delivery and retention tests: authorization, artifact expiry, no secret or PII leakage in audit/log records, approved exceptions, and erasure-safe restoration procedure. Where a backup system cannot be exercised locally, require attributable operational evidence rather than claiming automated proof.

## Implementation boundary and dependencies

Implement the three topic routes, a minimal durable request state and worker path if existing receipts cannot safely represent privacy tasks, scoped data traversal, authorized export delivery, anonymization/erasure and fencing. Reuse existing tenant transactions, receipt uniqueness and uninstall credential fence. Do not broaden general offboarding.

Before implementation, identify every in-scope PII-bearing table/JSON/job/log/artifact and deletion FK; define the export recipient and authorization proof, delivery channel and expiry; ratify lawful retention exceptions and backup/restore expiry; define deletion authority for shared accounts and old versus new installations. These are unresolved dependencies. No legal retention period, complete inventory or whole-shop cascade guarantee is asserted here.

## Attempt 3 owner clarification and open safety conflict

Owner clarification: D02 delivery is to an authenticated merchant owner in Settings through a secure expiring download. For customer redaction, customer personal data is erased or irreversibly anonymized; non-identifying historical orders and inventory/LSU custody records remain for commercial and operational integrity. For shop redaction, business and operational data is deleted; unrelated shop memberships of shared users survive. Privacy audit evidence is minimal and non-identifying. No statutory financial retention exception or period is approved. Backup expiry must be established from actual infrastructure; access to backups containing erased data is restricted, and outstanding erasure obligations must be reapplied before restored data becomes available. A pending shop/redact applies only to its earlier installation epoch.

The existing `/api/v1/exports` CSV routes require authentication, an `exports.core` capability and `exports:read` action (`apps/backend/src/api/exports/exports.routes.ts:32-57`). They do not establish the owner-only privacy delivery or expiring artifact mechanism. Existing user rows have a `shop_id` FK with `ON DELETE CASCADE` (`0010_users_core.ts:20-47`), while `shop_memberships` links users to shops (`0013_shop_memberships.ts:5-20`); deletion must preserve users with unrelated memberships. The migration set contains append-only and DELETE-restricted operational ledgers, including `inventory_movements` (`0037_create_inventory_ledger_and_projection.ts:289-298`) and `shopify_admin_credentials` (`0204_create_shopify_admin_credentials.ts:62`). Whole-shop cascade is not a valid erasure proof.

**Current implementation instruction (Attempt 5):** Owner has explicitly ratified `SAFE-02-PRIVACY-1076` for verified customer immutable event-payload sanitization and scoped shop ledger deletion. The exception is recorded in engineering workflow v5.2. Do not grant unrestricted DELETE, bypass RLS or run erasure with migration credentials. The backup expiry and restoration control are not evidenced in local repository configuration and remain a D06 certification dependency. `domain_events` has full JSON event payloads and no-update/no-delete triggers (`0018_domain_events.ts:18-37,177-183`); customer redaction needs a narrowly authorized way to remove identifying payload content and prevent replay resurrection.

## Attempt 5 epoch disposition

The owner selected **hold for manual resolution** when a pending `shop/redact` refers to an earlier installation epoch but the same Shopify domain has since been reinstalled. Current OAuth reinstall reuses the existing shop and installation identities (`integration.controller.ts:617-638,1034-1067`), while historical orders and events are keyed by shop ID, without an epoch key. The privacy processor must therefore fence the old request and never delete current-epoch records based only on shop ID. This is an explicit incomplete outcome requiring manual resolution, not a successful erasure acknowledgement.

## Attempt 15–16 implemented rules (migration 0266)

### D05 installation epoch rule
- `credential_generation` is **not** an installation epoch. It increments on token rotation, re-authorization, reconnect and uninstall, so it cannot be used to tell installations apart or to determine historical ownership.
- **Epoch source.** The epoch comes from durable uninstall markers (`shopify_privacy_installation_markers`).
  - A marker is written only when `handleAppUninstalled` moves an installation from active to uninstalled. Existing uninstalls are backfilled.
  - Epoch = number of markers, minus one while the installation is currently uninstalled.
  - The start of a later epoch is the first reconnect `integration/sync_dispatch_requested` event after the prior marker.
- **Captured at ingress.** Each request stores `installation_epoch` and `shopify_triggered_at` (from X-Shopify-Triggered-At) when it arrives.
- **Fail-closed.** A request is escalated as `PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS` and erases nothing if any of these holds:
  - either value is missing;
  - the stored epoch differs from the current epoch;
  - the trigger time is not after the start of the current epoch;
  - the start of the epoch is unknown.
- Redaction tombstones are keyed by epoch. A token rotation keeps their protection; a verified reinstall admits new data.

### M3 shop/redact erasure rules
- **Who runs it.** The only path is `execute_shopify_shop_redaction(uuid)`, a SECURITY DEFINER function owned by NOLOGIN `sf_privacy_executor`. Only `sf_app` may EXECUTE it.
- **Request checks.** It verifies the tenant, the `shop/redact` topic and the epoch gate.
- **Authority must be fenced first.** If any installation is still active or any token remains, it escalates as `SHOP_AUTHORITY_NOT_FENCED` and erases nothing.
- **Locking and guard exceptions.** It takes the exclusive per-shop advisory lock; background fences take the shared lock. Guard exceptions apply only while a session row exists for the current transaction, so a forged GUC grants nothing.
- **Executor privileges.**
  - DELETE only on in-scope `shop_id` tables and on `users`.
  - SELECT limited to `shop_id` on those tables.
  - Executor-only, tenant-bound RLS policies.
  - No RLS bypass, no migration credentials at runtime, and no global trigger disabling.
- **Deletion.**
  - Tables are deleted in dependency order, retried until no further progress.
  - Accounts that belong only to this shop are deleted; accounts shared with another shop are kept.
  - Rows are recounted afterwards. Anything remaining escalates as `SHOP_ERASURE_RESIDUAL`, reported by table name and count only.
- **Kept, not erased** (each listed as an outstanding obligation):
  - `shops`, installations, credentials, integrations and the reconnect proof/authorization/disconnect records;
  - privacy requests, markers and evidence;
  - the 0237 label-safety quarantine `carrier_label_legacy_orders`.
- **After erasure.** Customer and order writes for the erased epoch are rejected with `PRIVACY_SHOP_ERASED`. Running the executor again is idempotent.

### EXTERNAL_ERASURE_OUTSTANDING outcome
- A successful database erasure, customer or shop, records `db_redacted_at` and ends as **ESCALATED / EXTERNAL_ERASURE_OUTSTANDING**. It never ends as COMPLETED while obligations remain.
- Shop evidence is a single non-identifying row in `shopify_privacy_shop_erasures`:
  - deleted-row counts per table;
  - exclusive accounts deleted and shared accounts kept;
  - kept tables;
  - outstanding obligations: historical application logs, external label files, backups, reconnect-protected records, label-safety quarantine.

### Verified (Attempts 15–16, disposable Linux PostgreSQL 16 harness)
- **Integration (Attempt 15): 81 of 82 passed** across D03, M1, gh1068-t3 and gh1068-t3b. The single failure was in M3, a test-side bigint type assertion.
- **M3 + D03 rerun (Attempt 16): 34 of 34 passed.** Covered:
  - actual post-state checked as superuser;
  - other tenants, shared accounts, shops and installations preserved;
  - evidence contains no PII;
  - writes rejected after erasure, and repeat runs are idempotent;
  - interruption rolls back completely, then the recovery sweep completes;
  - reinstall safety;
  - deletion authority and cross-tenant rejection;
  - token rotation and delayed-request epoch cases;
  - postcondition probes;
  - 0266 up→down→up, including removal of the erasure guard blocks and policies.
- **Security contracts: 51 of 51 passed** (reconnect provisioning, 0220 security evolution, privacy ingress).

### Outstanding limitations (not certified)
- Free-text sanitization is residual: e-mail-pattern and identity-digest scrubbing only.
- Not covered: historical application logs, external label files, backup restoration.
- Kept reconnect-protected and label-safety records need contract review.
- Uninstalls that bypass `handleAppUninstalled` write no marker.
- The legacy reinstall path emits no reconnect intent, so its requests fail closed.
- Erasure runs in a single transaction, which may not scale to large tenants.
- Writes to tables other than customers and orders are not fenced after erasure.
- X-Shopify-Triggered-At is not covered by the HMAC signature.
- Owners are not notified on escalation.
- The definer helper exceptions (`privacy_installation_epoch`, `privacy_shop_credentials_fenced`, `privacy_user_has_other_authority`, `privacy_erasure_active`) need owner ratification.

## PRIVACY-HELPERS-01 (owner-ratified, Attempt 18)
Only five SECURITY DEFINER helpers are authorized for privacy work, all with search_path `pg_catalog, public`. The first four are read-only, written in SQL and STABLE. The fifth (owner-approved 2026-12-22, migration 0284) is the only one that writes. Each returns a scalar: an integer epoch or a boolean, never an identifier or a token.

| Helper | EXECUTE | Binding |
|---|---|---|
| `privacy_installation_epoch(integer,integer)` → bigint | sf_app, sf_privacy_executor | Returns a value only when `app.current_tenant` is explicitly set and equals `shop`. A missing, empty or mismatched tenant returns NULL. |
| `privacy_shop_credentials_fenced(integer)` → boolean | sf_privacy_executor | Returns false unless the tenant matches. Reports only whether tokens are null, never their values. |
| `privacy_user_has_other_authority(integer)` → boolean | sf_privacy_executor | Returns NULL for a user not linked to the current tenant. Never returns another shop's id. |
| `privacy_erasure_active(text)` → boolean | PUBLIC (the only grant) | True only for a session row bound to the caller's own `txid_current()`. Only the executor can create session rows, and only after its checks pass. |
| `privacy_reset_erased_identity(integer,integer,bigint)` → boolean | sf_privacy_executor | Writes three columns of one shop: sets `shops.name` to the shop domain and clears `integrations.sync_notify_email` and `sync_last_error`. Returns false and writes nothing unless the tenant matches and that exact installation period is erased, current, uninstalled and credential-fenced. |

The protected 0284 assertion pins the fifth helper (`PRIVACY_IDENTITY_HELPER_INVALID`) with the same facts as the 0266 pins listed below.

- **Pinned by the protected 0266 assertion** (`PRIVACY_DEFINER_HELPER_INVALID`). Any drift fails migration and every later security evolution. The pin covers:
  - exact body;
  - language, volatility, strictness and return type;
  - SECURITY DEFINER status and search path;
  - owner: must be the migration owner of `shopify_privacy_requests`, never an app, executor or reconnect role;
  - an exact EXECUTE-only ACL, without grant option.
- **No-tenant contexts fail closed.** When the epoch is unknown because the writer runs with no tenant (owner or system paths), fence triggers and `privacy_shop_erased` match tombstones and erasures from **any** epoch.
- **Ingress keeps working.** It already snapshots the epoch inside `withTenant(shopId)`.
- **Verified (Attempt 18).**
  - Integration: 95 of 95 passed across D03, M3, M1, gh1068-t3 and gh1068-t3b.
  - Security contracts: 51 of 51 passed.
  - New cases:
    - epoch helper with missing, empty and mismatched tenant;
    - ACL widening of the credential-fencing helper to sf_app or PUBLIC, or with grant option;
    - explicit ACL changes to the erasure-session helper (sf_app grant, PUBLIC revoke, reconnect executor grant) and body drift;
    - search-path, owner and SECURITY INVOKER drift;
    - shared-account helper called for a user outside the tenant;
    - no-tenant fence fail-closed.
- **Limitation.** A system-context write for a newer installation of a shop that has an older tombstone or erasure is scrubbed or rejected. This is fail-closed by design.

## Attempt 19 lifecycle and erasure-safety boundaries (migration 0266)

### Installation identity
- **Uninstall.** Every supported uninstall path records a durable marker. `markAppUninstalled` has no callers; all uninstalls go through `handleAppUninstalled`, which records only active→uninstalled transitions.
- **Reinstall.** Both supported reinstall paths commit an `integration/sync_dispatch_requested` intent as the period boundary: the reconnect finalizer (`reconnect`) and OAuth install/bootstrap (`install`). Before clearing `uninstalled_at`, the OAuth path records any uninstall transition that is still missing a marker (period-aware and idempotent).
- **Epoch rule.**
  - Installed: epoch = number of markers.
  - Uninstalled: epoch = number of markers − 1, valid only when a marker is newer than the last reinstall boundary.
  - Otherwise identity is unresolvable and the epoch is NULL. Requests are durably escalated (`PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS`) and fences fail closed.
  - Duplicate `app/uninstalled` deliveries and credential rotation never change the epoch.
- **Ratified-helper change.** `privacy_installation_epoch` now also reads `domain_events` (the reinstall-intent boundary timestamp, aggregate only). This extends the PRIVACY-HELPERS-01 read set and **needs owner acknowledgement**. Body, owner, ACL and search path remain pinned.

### Authorization never rests on X-Shopify-Triggered-At alone
- Ingress stores `payload_sha256`, the SHA-256 of the HMAC-verified raw body.
- Destructive work additionally requires all of:
  - the server-observed receipt time inside the current period;
  - a header time inside the period and no more than 5 minutes after receipt;
  - no request with the same signed body received in an earlier period.
- If any check fails, the request is escalated and nothing is erased.

### An erased period cannot be recreated
- **Generic insert fence.** `privacy_erased_shop_write_fence`, a pinned invoker function, is attached BEFORE INSERT to every erasable `shop_id` table.
  - The protected assertion (`PRIVACY_ERASED_WRITE_FENCE_INVALID`) requires the fence on every such table, including tables added by later migrations.
  - It is checked enabled, with an exact body and trigger type.
- **Events.** The event fence now refuses every event of an erased period, not only order and customer events.
- **Webhooks, queue and replay.** `WebhookRouter.dispatch`, the single entry point for live webhooks, the queue worker and replay, acknowledges and drops webhooks for an erased period before the ledger and before enqueueing.
- **Reconnect roles.** Writers without EXECUTE on `privacy_shop_erased` are not evaluated. That is only the protected reconnect roles, whose finalizer itself starts the newer period.
- **Newer installations.** A reinstalled installation writes normally under its tenant context.

### Verified (Attempt 19, disposable Linux harness)
- **Integration: 150 of 150 passed** across:
  - the new lifecycle suite (11 tests);
  - D03, M3, M1;
  - gh1068-t3 and gh1068-t3b;
  - the OAuth callback provider-mocked suite.
- **Security contracts: 51 of 51 passed.**
- **Defect found and fixed.** The earlier formula counted a duplicate uninstall as a new period.

### Remaining limitations
- Background workers attempting erased-period writes fail with `PRIVACY_SHOP_ERASED` and retry; they are not suppressed.
- Merchant-side re-onboarding of an erased tenant requires a reinstall before any tenant write.
- Any future uninstall path that bypasses `handleAppUninstalled` produces unresolvable identity. This fails closed but escalates.
- Still unaddressed: external labels, historical logs, backups, notifications, scalability, free-text residue, and review of the retained protected records.

## Owner ratifications (Attempt 20)
- **PRIVACY-HELPERS-01 amendment (ratified).**
  - `privacy_installation_epoch` may additionally read `domain_events`, narrowly: only the latest timestamp of `integration/sync_dispatch_requested` intents with source `reconnect` or `install` for the given shop and installation.
  - It returns an integer epoch or NULL; no event content is returned.
  - Body, owner, ACL and search path remain pinned by the protected assertion.
- **Privacy closure strategy (ratified).**
  - Close the remaining personal-data coverage gaps with the simplest effective implementation, using existing mechanisms.
  - No invented retention exceptions, provider capabilities or completion evidence.
  - Where an external dependency prevents completion, name the exact dependency and the required action.

## Attempt 20 coverage results

**Implemented**
- **Free text in retained payloads.**
  - Customer redaction now also digests every word (3+ characters) and the digits of phone-like values from the redacted customer's identity values. Digests are transaction-local and never plaintext.
  - `privacy_scrub_jsonb` replaces matching words and phone runs inside strings with `[redacted]`, after the e-mail pattern pass.
  - Unrelated text and other customers' data are unchanged.
- **Retained reconnect and label-safety records.**
  - Tables: `shopify_reconnect_recovery_proofs`, `shopify_uninstall_recovery_authorizations`, `shopify_app_disconnect_attempts`, `carrier_label_legacy_orders`.
  - Schema-verified to hold no customer personal data: merchant/installation/order identifiers, SHA-256 hashes, statuses and timestamps; no JSON or binary columns.
  - A regression pins this against the existing PII-key classifier.
  - They remain protected unchanged (the 0220 reconnect contract and the 0237 immutability). The evidence lists them as `retained_non_personal_tables`, not as outstanding personal-data obligations.
- **External shipping labels.**
  - Label PDFs and label URLs stored in the database were already erased or scrubbed.
  - Shop erasure now captures the opaque carrier references (`provider_api`, `provider_object_id`) into the completion evidence before the rows are deleted, so a carrier erasure request remains possible.
- **Erasure evidence.** `outstanding` now lists `historical_application_logs`, `external_label_files` and `backups`.

**Verified (disposable Linux harness)**
- Lifecycle suite: 15 of 15 passed, including 3 new Attempt 20 cases.
- D03 and M3: passed (62 tests in the combined run).
- Security contracts: 51 of 51 passed.
- Unaffected Attempt 19 evidence reused: M1, gh1068-t3, gh1068-t3b, OAuth callback.

**External dependencies that prevent completion**
1. **Historical application logs.** The application writes only to stdout on Fly.io; there is no log drain or sink in the repository or fly.toml. Required action:
   - the owner confirms in the Fly.io organization whether any log drain or shipper exists and what the platform's log retention is;
   - any configured sink must be purged, or its retention shown to expire within the obligation window.
2. **Carrier-held label files (Shippo, Sendcloud, Shipmondo).** No provider deletion API is implemented or assumed. Required action:
   - confirm each provider's label and personal-data erasure mechanism (API or DPA request);
   - submit erasure for the references recorded in `external_label_references`. For customer redaction, the references remain on the retained `carrier_label_purchase_attempts` rows.
3. **Backups.** Required action: confirm the database provider's backup retention, and that restores re-apply erasure, before declaring completion.

Requests remain `ESCALATED / EXTERNAL_ERASURE_OUTSTANDING` until these are evidenced.

## Attempt 21 operational facts and manual obligations (owner-confirmed 2026-12-13)

LaSyncro has not launched. There are zero active merchants and no actual merchant or customer data. No real carrier transactions or customer data have been sent to shipping providers. The app writes to Fly.io stdout; there are no external logging services or exported production logs. The database is self-managed PostgreSQL 17.2 in `synchroflow-db`, with encrypted Fly volume `vol_45lz9z7008pqmo1r`. Scheduled snapshots and five-day retention were verified directly with Fly CLI by the owner. These facts are the pre-launch baseline, not a future merchant-data exemption.

### Manual provider-assisted export and erasure

For each request, the privacy operator records the request ID, tenant, topic, receipt time, 48-hour request deadline, installation period, and a case ID in an access-restricted case file outside the production database. The case file contains no customer payload. It records the operator, UTC timestamps, provider ticket IDs, requested scope, provider response and closure evidence. Access is limited to the privacy operator and owner. Preserve this file independently of database snapshots.

1. **Carrier files.** Determine whether the request concerns a customer or whole shop. Use the tenant-scoped `external_label_references` in shop erasure evidence or retained `carrier_label_purchase_attempts` for a customer request. Identify Shippo, Sendcloud or Shipmondo by `provider_api`; transmit only the minimum carrier identifiers and subject data through the provider's authenticated support or DPA channel. Ask for a secure export for `customers/data_request`, or deletion of hosted label PDFs and associated customer data for redaction. Submit within 24 hours of receipt; demand written confirmation or an attributable retention/expiry statement before the 48-hour internal deadline. Capture ticket ID, provider response, object scope and timestamp. If no provider-held object exists, record the query and its zero-result evidence. A carrier acknowledgement alone is not deletion evidence.
2. **Fly.io logs.** Search the `synchroflow` app's available logs for the scoped merchant/customer identifiers using authorized Fly access; do not copy raw lines into the case file. Record query, time range, result count and Fly account/operator. If records with personal data are found, request Fly support-assisted deletion or an attributable expiry statement. Confirm that no drain or external sink exists at the time of the request. Submit within 24 hours and require written deletion or expiry confirmation by the 48-hour internal deadline. Platform behavior or retention is not inferred from `fly.toml`.
3. **Deadlines and escalation.** The 48-hour timer in `shopify_privacy_requests` is the internal fulfillment deadline. If provider confirmation has not arrived, keep `ESCALATED / EXTERNAL_ERASURE_OUTSTANDING`, record the dependency and next follow-up time in the case file, and alert the privacy operator. Never mark complete from a ticket submission, the pre-launch facts, or a snapshot expiry estimate.

### Founder-controlled restoration release gate (M4, Attempt 23)

Fly snapshots remain encrypted with the owner-verified five-day retention. A restored database is **quarantined**: no app, worker, webhook, queue consumer, merchant session or public endpoint may connect until the founder signs the release record below. A snapshot is a copy of earlier state; its privacy requests, tombstones and shop-erasure evidence cannot prove which erasures occurred after it was taken. The external case file described above is a proposed manual record, not an already established independent authority. No automatic replay or safe release is claimed from it.

**Execute for every restore, before connecting the app:**

1. Record the snapshot ID and time, restored database identity, operator, reason and isolation method in a founder-controlled release record outside the restored database. Verify isolation by attempting the app/worker connection from the intended runtime and observing rejection. Keep the original application stopped or pointed away from the restored database. Do not expose a Fly-restored volume in the serving app during this review; if Fly cannot provide an isolated restore path, stop.
2. Classify the snapshot period. For the current pre-launch baseline, the founder may attest in the release record that LaSyncro has never held real merchant/customer data and has made no real carrier transactions through the snapshot and release times. This is a one-time factual route, valid only while those facts remain true. If any real data has ever been held, use the post-launch route below.
3. **Post-launch route:** compare the snapshot time against an independently held, founder-controlled erasure register and its case evidence, covering every customer/shop erasure through release time. The register must exist outside every database and Fly snapshot being restored. For each later erasure, prove the restored database has the corresponding redaction and write fences, or reapply the bounded executor in quarantine from a valid durable request. An older snapshot may lack that request; do not fabricate one or use unrestricted SQL. Verify tenant-scoped customer/shop postconditions, installation epoch, surviving newer-installation data, and no pending worker/replay path that can recreate erased data. Record the request IDs, evidence locations and checks performed without customer plaintext.
4. If the register or any case evidence is missing, unavailable, inconsistent or cannot establish complete coverage since the snapshot, **deny release**. If an erasure cannot be reapplied through the authorized executor, **deny release**. If isolation, postconditions, epoch identity, newer-installation preservation or worker/replay fencing cannot be proved, **deny release**. Preserve the quarantined copy only as restricted recovery material, or discard it under the applicable backup retention; never connect it to active service. The five-day expiry is not a substitute for this gate.
5. Only after all applicable checks pass may the founder sign a release record with snapshot ID/time, evidence inventory, postcondition results, decision time and operator identity. Then point the serving app at the reviewed database and resume workers/ingress. Recheck that the serving database is the reviewed identity. Keep the release record outside Fly PostgreSQL snapshots.

**Current executable decision:** because no independent erasure register has been established, every restore after real merchant/customer data exists is denied active-service release. For the owner-confirmed zero-data pre-launch state, the founder may use step 2 after an isolated restore and written attestation. This sacrifices recovery from an affected backup rather than risk resurrecting erased data. A backup can still be retained for five days as restricted recovery material. This gate does not certify Fly's isolated-restore controls; those must be demonstrated before any real restore.

**Isolated verification (Attempt 23, 2026-12-13).** In a local PostgreSQL 17 container with no network and tmpfs storage, a representative customer row was dumped before erasure. The row count was zero after erasure and one in the quarantined restored database. Missing, unavailable and invalid external evidence each led to the documented `DENY_ACTIVE_RELEASE` decision; no serving app was connected. The disposable container was removed and a subsequent container listing found no drill container. This proves the resurrection risk and the conservative manual decision for absent evidence. It does not prove a valid-evidence replay, Fly's isolation controls, or preservation of newer-installation data after a real restore; those remain prerequisites for any post-launch restoration into service.

### Closure rule

Completion requires proof of database postconditions, carrier export/deletion or verified absence, Fly log deletion/expiry or verified absence, applicable backup obligations, and review of retained merchant/order identifiers for shop erasure. Each proof must be attributable and archived outside the restorable database before a restricted operator records closure. The later Attempt 25 founder command and Attempt 28 data-request evidence gate implement the restricted recording path; neither substitutes for genuine underlying proof.

## Attempt 24 operator escalation notifications

Privacy escalations use the existing Resend email delivery transport with a configured `PRIVACY_ESCALATION_EMAIL` founder/operator inbox. The recovery worker discovers escalated privacy receipts independently of merchant memberships and sends a notice containing only the request UUID, topic and allowlisted status code. It never includes shop domain, customer identity or erased payload. The receipt stores attempt count, lease, retry time, accepted time and a non-identifying failure code; the worker logs failures with request ID and code. Resend's idempotency key is the stable request UUID. An accepted provider response means submission to the configured inbox, not proof the founder read it. The founder must configure and monitor that inbox before enabling privacy processing. Missing/invalid recipient or provider failure leaves the receipt escalated and retries with backoff; neither is treated as compliance completion.

Focused disposable PostgreSQL verification: an escalated shop request remained discoverable and its mocked operator delivery succeeded after all merchant memberships were absent; duplicate delivery was suppressed. A missing recipient and mocked provider failure were persisted as retryable visibility while the privacy request remained `ESCALATED`. No real email was sent. The disposable database and containers were removed. The test is registered in the CI privacy certification inventory.

**Successful erasures are not escalations (owner, 2026-12-26).** When the database erasure succeeded
(`EXTERNAL_ERASURE_OUTSTANDING` with `db_redacted_at`) or was already recorded (`ERASURE_ALREADY_RECORDED`),
the one notice is titled "LaSyncro privacy erasure completed" and names the follow-up, if any. All other
stopped requests keep the title "LaSyncro privacy request escalated". Statuses, retries and the external
obligations are unchanged.

## Attempt 25 restricted founder completion

Except for a customer data request that a merchant owner confirms (Stage 2, Milestone B below), the only completion path is the operational `scripts/privacy/complete-shopify-privacy.cjs` command, run by a founder with migration-role database credentials. It requires an exact request-ID confirmation, an operator ID listed in `PRIVACY_COMPLETION_FOUNDERS`, and a private (mode 0600) JSON evidence file. There is no runtime or merchant route. `sf_app` and `sf_privacy_executor` have no EXECUTE privilege on `complete_shopify_privacy_request`; the command uses the migration role and a parameterized call. This is an operational founder boundary, not a new database login or service. Migration credentials remain powerful and must stay founder restricted.

The evidence file has exactly one object per applicable obligation. Each object contains only `result` (`fulfilled`, `verified_absent`, or `expired`), a nonpersonal `evidence_ref` to the founder-controlled case record, and `verified_at` in UTC. Shop redaction requires `historical_application_logs`, `external_label_files`, `backups`, and `retained_identifiers`. Customer redaction requires the first three. A data request requires `historical_application_logs`, `external_label_files`, and `full_data_export`. A case reference must point to attributable provider/Fly/backup or export confirmation; merely filling the JSON does not make an obligation genuinely fulfilled. The founder reviews those source records before running the command. Do not put customer names, email, phone, carrier object IDs, or label URLs in the evidence file.

The database function locks the tenant-bound receipt, requires `ESCALATED / EXTERNAL_ERASURE_OUTSTANDING`, checks the database redaction and installation-specific shop evidence or customer tombstone (and export download for data requests), validates the exact evidence shape, then atomically writes a single completion audit row and sets `COMPLETED`. The audit stores operator ID, evidence references, results and time; an update/delete trigger and rollback guard protect completed audit rows. A repeat call returns `ALREADY_COMPLETED` without changing the audit. On shop completion it removes `external_label_references` from the retained shop-erasure evidence and clears its `outstanding` list. Attempt 29 adds the bounded customer carrier-reference removal described below.

Example invocation (illustrative only; no production completion was performed):

```sh
PRIVACY_COMPLETION_FOUNDERS=founder-id PGMIGRATION_USER=... PGMIGRATION_PASSWORD=... \
  PGHOST=... PGPORT=5432 PGDATABASE=... \
  node scripts/privacy/complete-shopify-privacy.cjs \
    --shop-id 123 --request-id UUID --confirm-request-id UUID \
    --operator founder-id --evidence-file /restricted/case-evidence.json
```

The current data-request review export explicitly reports `complete: false`; a founder must obtain and verify a genuinely complete export before supplying `full_data_export` evidence. The function can prove recorded evidence and database preconditions, not the truth of an external provider statement or Fly snapshot expiry. Those remain founder verification duties.

## D09 customer export scope (owner-ratified, Attempt 27)

Include applicable customer personal data whether customer-facing or internal. Select relevant fields explicitly from confirmed customer-linked sources. Exclude unrelated operational and commercial data, secrets, and unrelated third-party personal information. Database export coverage is assessed separately from historical application logs and provider-hosted label files, which retain the manual procedures above. A review export must continue to report incomplete coverage while either database scope or external obligations remain unverified.

Attempt 27 verified two database omissions: purchased line-item details linked through a tenant-owned order, and Shopify webhook payloads carrying a top-level `customer_id` without a nested `customer.id`. Both now enter the owner-only review export. The queries select explicit customer/order fields and the JSON projection discards unlisted keys, including internal cost and credential fields. The targeted disposable M1 suite passed 9/9 with another customer and another tenant present; the disposable database was dropped.

This is **not database-complete certification**. Other order-linked free-text and JSON stores can contain customer personal data but lack a proven field-level subject attribution and third-party filtering rule. The response exposes `databaseComplete: false`, `externalComplete: false`, `complete: false`, and names that database review separately from historical application logs and provider-hosted labels. No `full_data_export` closure evidence may be asserted from this review response alone.

The export also carries each order's present Shopify payment status and figures and its recorded refund amounts (GH-1388, 2026-12-23).

## Attempt 28 D09 founder-assisted database export review

The owner-only review download is the automated baseline. Its explicit fields cover `customers`, `orders`, `order_line_items`, `external_order_identity_map`, webhook and domain events, shipment/tracking, carrier purchase attempts, delivery commitments, reconciliation intents, fulfillment writebacks and pack resolution events. The tenant-owned order set comes from `orders.customer_hashed_id`; matching webhook/domain events also accept direct Shopify customer IDs. The download strips unlisted JSON keys and provider access URLs. It intentionally excludes cost/margin, credentials and unrelated operators' personal information. It **always** reports `databaseComplete: false`, `externalComplete: false`, `complete: false`.

The remaining review candidates include `customer_blocking_events.reason`, `operational_blocking_events.reason`, `pack_decision_requests.note`, `order_intake_exceptions.detail`, and other order-linked text/JSON introduced by later schema changes. The first two are tied through `orders`; the latter two carry order and shop IDs. `order_projection_audit_log` and `order_constraint_events` contain operational metadata, not a confirmed personal field. Arbitrary event/operational JSON can still hide customer data under an unlisted key; automated key projection is therefore not a completeness assertion. Provider-hosted labels and Fly logs are separate manual obligations.

**Execute per customer request, before recording `database_review` evidence:**

1. The founder opens a restricted case record outside the restorable database, noting request UUID, tenant ID, installation epoch, operator, review time and artifact location without customer plaintext. Download the owner-only review export within its expiry, verify its request/tenant identity, and keep it in restricted storage. If expired, regenerate through the existing owner retry flow. Never send this review artifact as a complete response by itself.
2. With the existing tenant runtime role, start `BEGIN TRANSACTION READ ONLY; SET LOCAL app.current_tenant = '<verified shop ID>';` and end with `ROLLBACK`. Resolve the subject hash as SHA-256 of `shopId:customerNumericId` (the same rule as the download), then query `SELECT lasyncro_order_id FROM orders WHERE shop_id = <shop ID> AND customer_hashed_id = '<subject hash>';`. Record the resulting order-ID set in the restricted case file. An empty set still requires a customer-identity and direct-ID event check. Refuse review if the request, installation or subject identity cannot be verified.
3. Inventory the *current* schema, including any migrations since this checklist. This PostgreSQL query lists candidate text/JSON columns on order-linked relations; inspect the result and the source writers for direct customer-ID relations that lack an order link. Do not treat the list as an automatic PII classifier:

   ```sql
   SELECT c.table_name, c.column_name, c.data_type
   FROM information_schema.columns c
   WHERE c.table_schema = 'public'
     AND c.data_type IN ('text','character varying','json','jsonb')
     AND EXISTS (SELECT 1 FROM information_schema.columns link
       WHERE link.table_schema = c.table_schema AND link.table_name = c.table_name
         AND link.column_name IN ('lasyncro_order_id','customer_id','customer_numeric_id'))
   ORDER BY c.table_name, c.ordinal_position;
   ```

4. For each candidate relation, query only rows belonging to the selected tenant and subject orders, using its `shop_id` plus `lasyncro_order_id` where present, or a join to the tenant-scoped `orders` for tables without `shop_id`. For example, `SELECT b.lasyncro_order_id,b.reason FROM customer_blocking_events b JOIN orders o USING (lasyncro_order_id) WHERE o.shop_id = <shop ID> AND o.customer_hashed_id = '<subject hash>';`; repeat for `operational_blocking_events`, and use the same order join for `pack_decision_requests.note` and `order_intake_exceptions.detail`. For direct customer-ID events, apply the same bound ID predicates used by the download. Review every free-text/JSON value for the subject's personal data, including unlisted keys. Add only attributable subject data missing from the automated download to the restricted export artifact; remove provider secrets, unrelated people and nonpersonal commercial/operational content. Record table/field, row count, inclusion or exclusion reason, and reviewer identity in the case file, without copying payload into the audit reference. If a column's subject attribution cannot be established, keep the request escalated and obtain a scoped source review before completion. Check that the other-customer and other-tenant control rows are absent from the final artifact.
5. Reconcile the reviewed database artifact with Fly log and provider-hosted label results under their separate procedures. Deliver the combined applicable export through the authorized secure owner channel, record the delivery and recipient evidence, and securely remove temporary working copies under the case retention procedure. `database_review` evidence references the signed field/row review; `historical_application_logs` and `external_label_files` reference their own confirmations; `full_data_export` references verified delivery of the reconciled result. Only the restricted founder completion command may then close the receipt. The database function requires all four exact evidence objects and an owner download timestamp. An evidence JSON object is an accountability record, not proof that the founder actually performed the review.

This procedure requires a trained founder with restricted read access and case storage before the first real merchant request. It has not been exercised on real data; ambiguous content still needs human judgment. If the founder cannot establish complete source coverage, subject attribution, protection of third parties, or secure delivery within the deadline, leave the receipt escalated and resolve that concrete case before claiming fulfillment.

## Attempt 29 customer carrier-reference closure

For `customers/redact`, `carrier_label_purchase_attempts.provider_object_id` is retained after database redaction solely to identify provider-held data for the manual carrier erasure procedure. The founder must verify the carrier response or verified absence, historical logs and applicable backup evidence in the external case file before submitting the exact evidence objects to the restricted completion command. A provider ticket submission alone is insufficient. The command records the audit evidence first, then clears only provider object IDs on redacted order links matching the request's shop, customer hash, installation ID and epoch in the same transaction. The carrier attempt row and nonpersonal commercial state remain. The purchase-attempt immutability guard allows this one-column change only for the function owner, during that request's audited escalated transaction; runtime and privacy-executor roles cannot call completion. Any failure rolls back the audit, reference removal and status change together. Repeated completion is a no-op. Unrelated customers, shops and newer-installation links are outside the update scope.

## Reinstall after shop erasure (SF-L2-CONNECTION-PRIVACY-UX-001 F1, engineering certified 2026-12-20)

- **Before erasure**, an eligible reinstall resumes the existing workspace and owner and retains only the original remaining trial time; the deadline is not extended.
- **After erasure**, a signed App Store entry provisions a fresh workspace on the retained shop and installation rows. Nothing erased is restored, and no new trial is granted. The free Basic/Starter tier applies without an eligible paid subscription. See the ratified A2/F4 entries in the L2 milestone ledger.
- **Order of authority:** inert placeholder user (no membership) → offline grant and reconnect finalizer, which starts a new installation period and thereby lifts the erasure fence → non-personal baseline → owner membership and founder binding, only for a verified, non-collaborator account owner.
- **Before founder verification** there is no membership, binding or session. Ghost addresses are refused by password forgot and reset.
- **Synchronization** is not claimed until the baseline exists; the intent stays pending for the dispatcher.
- **Webhooks** of an erased period are still dropped. After the new period starts they are processed normally.
- **Unchanged:** fences, functions, triggers and the destructive-authority gate. Authorization does not rest on unsigned headers or elapsed time.

### Open obligations (release blockers; not certified)
- **C1.** An uninstall from Shopify admin does not currently reach `handleAppUninstalled`: the webhook only records a verification. shop/redact then ends `SHOP_AUTHORITY_NOT_FENCED` and erases nothing. The earlier statement that all uninstalls pass through that handler is not true of the current code.
- **C2.** A later shop/redact with the same signed body as an earlier period's is escalated as ambiguous and has no completion path.

## C1/C2 closure: repeated erasure and activation hold (migration 0281)

Status: implemented. **The owner ratified the repeated-digest rule and its bounded replay risk
(reconfirmed 2026-12-22).** It narrows the unconditional 0266 replay refusal for `shop/redact`.

- **Why.** The signed `shop/redact` body contains only `shop_id` and `shop_domain`, so every genuine
  request for a shop has the same digest. Under 0266 a second installation period could never be erased.
- **Rule.** A digest seen in an earlier period is accepted only for `shop/redact`, and only when a
  verified uninstall marker of the current period exists, predates receipt of the request, and is at
  least 48 hours old (Shopify's published `shop/redact` delay). All other 0266 checks, including fenced
  credentials, still apply. `customers/redact` keeps the unconditional refusal.
- **Residual.** A replay of a genuine signed body, sent after a verified uninstall and executed 48 hours
  later, cannot be told apart from Shopify's own request. It can only erase an uninstalled, fenced shop
  that is already due for erasure.
- **Arrival just before the 48-hour mark.** Between 47 and 48 hours the request waits as `PENDING` /
  `PRIVACY_REDACTION_WINDOW_PENDING`. Earlier copies, and copies received before the uninstall was
  verified, go to the operator as `PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS` with nothing erased.
- **Activation hold.** Install, reconnect and OAuth completion are refused
  (`SHOPIFY_ERASURE_IN_PROGRESS`) while the uninstalled period has an unfinished database erasure:
  `PENDING`, `PROCESSING`, `FAILED`, or `ESCALATED` with `SHOP_ERASURE_RESIDUAL`,
  `PRIVACY_RETRY_EXHAUSTED` or `PRIVACY_DEADLINE_EXCEEDED`. The hold ends when the recorded state
  changes, never by elapsed time. Outstanding external erasure does not hold a fresh installation.
- **Lock order.** Credential-rotation lock, `shops` row, exclusive shop-erasure lock, request row. The
  executor re-reads its authority after these locks are held.
- **Operator duty.** An escalated erasure listed above keeps the merchant from reinstalling until the
  operator resolves it. There is no in-app retry for it. For an operator-authorized historical case,
  use the re-authorization path in the next section. A genuine Shopify request in that state has no
  supported re-queue command: treat it as an incident that needs its own owner-authorized change.

## Release A.1: historical erasure, late requests and retained identity (migration 0284)

Status: design and rules R1-R12 owner-approved with amendments 2026-12-22; implemented and tested
locally, corrected after an independent review found seven defects, then passed independent delta review
and owner certification (2026-12-22). Merge, exact-SHA certification and deployment are outstanding. **No historical erasure is authorized by
this document.** Each execution needs its own owner authorization.

### Ratified regression contract (R1-R12)

Owner-ratified 2026-12-22. This is the only authoritative copy.

| Rule | Contract |
|---|---|
| R1 | App and worker roles cannot create or alter a historical case. Must fail first. |
| R2 | Each eligibility condition has a refusing case that writes nothing. One case per uninstall period. |
| R3 | Missing, malformed, mismatched or reused evidence is refused. |
| R4 | Only the target store is erased; other stores and shared accounts are intact. |
| R5 | A reinstall before execution erases nothing, and the store returns to the normal path. |
| R6 | Repeats and concurrent runs give one erasure and one audit row. |
| R7 | A later genuine request, before or after completion, deletes nothing, does not fail and does not block reinstall. Must fail first. |
| R8 | A later genuine request after a reinstall erases nothing. |
| R9 | No name, email or error text remains after genuine or historical erasure, including stores erased before A.1. Reinstall still builds one fresh workspace. Must fail first. |
| R10 | A missing alert address is reported; adding it sends each waiting notice once. |
| R11 | Completion needs all four evidence items and closes duplicates of the period together. |
| R12 | Existing protections pass and every new privileged function is pinned. Migration runs up/down/up; down refuses once an audit row exists. A dry run writes nothing. |

Existing privacy suites must still pass; expectations change only for R7 to R9.

**Owner amendments (same ratification):**

1. Historical authority covers only shops 14, 15 and 24 (installations 8, 13 and 25). Every destructive
   execution needs its own owner authorization.
2. The cutoff is 2026-12-13T00:00:00Z, supported by the deployment evidence below.
3. Reuse the existing retry and escalation. Separate transient failure from permanent ineligibility, with a
   secure operator resolution and no parallel architecture.
4. The fifth privileged helper is approved (PRIVACY-HELPERS-01). Identity cleanup must verify the
   installation period, erased state, uninstalled state and credential fencing, and never affect a
   reinstalled workspace. A read-only candidate inventory runs before deployment.
5. Completion needs demonstrated expiry or verified absence, not elapsed retention time. Encrypted
   off-machine evidence and a minimal external erasure register must exist before any historical execution.
6. The migration 0281 rule and its replay risk are ratified.

### Historical shop erasure

Three shops uninstalled before the privacy pipeline existed, when compliance webhooks were acknowledged
but not recorded. Their erasure is openly operator-authorized. It never claims to come from Shopify: the
row has event ID `historical:<case>`, no Shopify trigger time and no payload digest.

- **Who.** Only the founder, with migration credentials, through
  `scripts/privacy/authorize-historical-erasure.cjs`. `sf_app` and `sf_privacy_executor` cannot
  authorize a case, set or change its case field, retarget it, extend its deadline, reset its attempts,
  restart it or mark it finished. They can only move a running case forward: claim the next attempt
  (exactly one more, at most five), record a failure, or stop it. Only the executor can settle a case, and
  only against an erasure recorded for exactly that period. A stopped or completed case is final for them.
- **Which shops.** The database allows only shops 14, 15 and 24. Changing that needs a new migration.
- **Conditions, all rechecked by the database.** The installation belongs to the shop; every
  installation is uninstalled; no usable credential; no recorded `shop/redact` from Shopify; no earlier
  erasure; the current uninstall marker is before the cutoff; the Partner uninstall time is within five
  minutes of the marker; Partner history shows no later install.
- **Cutoff: 2026-12-13T00:00:00Z.** Deployment evidence: Fly Deploy run 49111925140 applied 0265-0267 at
  13:38:10-13:44:16 UTC that day and began replacing the runtime at 13:44:17 UTC, so the pipeline cannot
  have been live earlier. That run is marked failed only because its final check found both machines
  auto-stopped; the next successful runtime deployment was 2026-12-14 08:49:20 UTC. A shop uninstalled
  within 48 hours before the cutoff could still have had its request recorded. The allowlist and the
  "no recorded request" condition cover that case.
- **What it does.** It records one pending request and one immutable authorization row
  (`historical_shop_erasure_authorizations`). The existing worker, gate and bounded executor then erase
  the shop. A reinstall that happens first wins: nothing is erased.

**Before the first execution**, all of these must be true and recorded in the restricted case folder:

1. **Alerts reach a person.** `PRIVACY_ESCALATION_EMAIL` is set in production, the recorded send
   succeeded, and the owner confirmed that the email arrived. A stopped case is otherwise invisible.
2. **The genuine path works first.** Shop 59's Shopify-requested erasure has completed in the production
   database and the owner has accepted the result: one erasure for that period, no retained name, address
   or error text, and no residual rows. If it has not happened, no historical case may run.

**Before each execution**, per shop:

1. A case folder of its own with its own manifest. One shared manifest for several shops is not usable:
   the database binds a manifest to one case for ever, also under concurrent authorization, and refuses a
   case ID or owner authorization used before. The same case may cite its own manifest again.
2. An encrypted copy of that folder off the machine, with the key kept separately and a test restore
   that matches the manifest.
3. The read-only inventory shows no open `customers/data_request` for the shop. Deliver any first.
4. An entry in the external erasure register, kept outside every database and Fly snapshot. Minimum
   fields: register reference, internal shop and installation ID, installation period, request ID,
   authorization reference, erased-at time, and later the completion time. No names, domains or
   customer data. This is the register the restoration release gate above requires.
5. The owner's authorization for this shop only.

**Order: shop 24, then 14, then 15.** Verify each result before asking for the next authorization. An
authorization never carries over to another shop.

The case file (mode 0600) contains exactly these keys, with nonpersonal references only: `case_id`,
`owner_authorization_ref`, `partner_uninstalled_at` (UTC), `partner_history_ref`,
`partner_no_later_install` (`true`), `scope_review_ref`, `offsite_evidence_ref`,
`erasure_register_ref`, `manifest_sha256`.

```sh
# Dry run (default): PostgreSQL READ ONLY transaction, reports ELIGIBLE or the refusal code.
node scripts/privacy/authorize-historical-erasure.cjs --shop-id ID --installation-id ID \
  --operator founder-id --case-file /restricted/case.json
# Only after separate owner authorization for this shop, add:
#   --execute yes --confirm-shop-id ID
```

### Failed historical cases

The existing retry, deadline and escalation handling applies unchanged.

| State | Class | Operator action |
|---|---|---|
| `PENDING`, `PROCESSING`, `FAILED` | Automatic retry (5 attempts, 48 hours, both enforced by the database) | None. Authorization is refused (`CASE_ACTIVE`). |
| `ESCALATED` with `PRIVACY_RETRY_EXHAUSTED`, `PRIVACY_DEADLINE_EXCEEDED` or `SHOP_ERASURE_RESIDUAL` | Transient; holds reinstall | Find and fix the cause. Then run the same command with the same `case_id` and a **new** owner authorization. All conditions are rechecked and the same case is re-queued (`REAUTHORIZED`), with another audit row. |
| `ESCALATED` with any other code before erasure, such as `PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS` or `SHOP_AUTHORITY_NOT_FENCED` | Permanent; does not hold reinstall | Do not retry; the database refuses. The shop is back on the normal Shopify path. Record the outcome in the case. |
| `ESCALATED / EXTERNAL_ERASURE_OUTSTANDING` | Database erased | Complete the external obligations below. |
| `ESCALATED / ERASURE_ALREADY_RECORDED` | A Shopify request erased the shop instead | None. It closes with that request. |

Never repair a case with direct SQL.

### Late, duplicate and exhausted requests of an erased period

An erasure settles every other open erasure request of **exactly** that shop, installation and period:
`ESCALATED / ERASURE_ALREADY_RECORDED`, or `COMPLETED` when the original is completed. Nothing more is
deleted. Settled requests do not hold a reinstall, cannot be completed on their own, and close with the
original in one transaction. This applies:

- to a later Shopify request, in any installation period. The executor checks the recorded erasure before
  the period gate, because that gate reads events which the erasure itself deleted. The period must still
  be the current one and the credentials fenced; otherwise the unchanged gate decides.
- to requests that had already stopped (`PRIVACY_RETRY_EXHAUSTED`, `PRIVACY_DEADLINE_EXCEEDED`,
  `SHOP_ERASURE_RESIDUAL`, `SHOP_AUTHORITY_NOT_FENCED`), including a stopped historical case.
- once, during migration 0284, to requests stored before it.

A request of another or unknown period, or one marked `PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS`, is never
settled this way and stays open.

### Customer requests when a shop is erased

[Shopify requires](https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance) each compliance
request to be completed within 30 days, and all shop data to be deleted within 30 days of uninstall.

- **`customers/redact`.** The shop erasure deletes that customer's data together with the request's own
  tombstone and customer reference, so the request could never be completed afterwards. Its evidence needs
  (logs, labels, backups) are a subset of the shop's. An open one of the same period therefore settles and
  closes with the shop erasure, as above. One exception: a request that first arrives after the erasure of
  a second or later period is marked `PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS` and stays open. The shop's
  data is already erased, but this request row keeps the numeric Shopify customer ID (accepted
  non-blocking finding, GH-1076). It holds nothing; record the shop erasure as its evidence in the case
  folder.
- **`customers/data_request`.** Erasure is not delivery, so the system never settles or completes one this
  way. Shopify can request shop erasure 48 hours after uninstall, and that erasure is not delayed. Deliver
  data requests as soon as they arrive (Attempt 28 procedure). If the shop is erased first, the export can
  no longer be produced: the request ends `ESCALATED`. Do not complete it. Tell the store owner through a
  verified channel that the data was erased, when and on whose request, and keep that record in the case
  folder. Whether such a request should get its own closing status is an open owner decision.

### Exhausted Shopify requests

After five failed attempts or 48 hours a genuine erasure request stops, alerts the operator and, for
`shop/redact`, holds a reinstall. It never restarts by itself. In order of preference:

1. Find and fix the cause from the alert's request ID and the inventory below.
2. If Shopify sends another request for the period, it erases the shop and settles the stopped one.
3. Otherwise, with owner authorization for that request, re-open it. This restarts Shopify's own request
   and grants no new authority: the unchanged period, replay and credential gates still decide. It accepts
   only the three transient codes, one request at a time, and never a historical case. Expect `UPDATE 1`.
   Record the authorization and output in the case folder; the database keeps no separate audit row.

```sh
psql -X --single-transaction -v ON_ERROR_STOP=1 -v shop_id=ID -v request_id=UUID \
  -f scripts/privacy/requeue-exhausted-redaction.sql
```

Requests stopped with any other code are not re-openable. Never release a reinstall hold by hand.

### Retained identity

Every shop erasure now also runs the fifth helper in the same transaction. Migration 0284 applies it once
to shops erased earlier; a shop whose period is no longer current is never touched.

### Candidate inventory

Before deployment, run the read-only `scripts/privacy/list-erased-identity-candidates.cjs` with the
migration credentials. It works before 0284 and prints internal IDs, codes, dates and booleans only.

- `erased_identity` rows: which erased shops 0284 will reset, and why others are left alone.
- `open_request` rows: every unfinished request. `exhausted` marks the stopped ones, `period_erased` means an
  erasure of exactly that period exists, and `holds_reinstall` is the state once A.1 is live. Review every
  row with `exhausted: true` or `holds_reinstall: true` before deploying.

### External completion

Completion needs **demonstrated expiry or verified absence**, never elapsed retention time alone:

- **Backups:** a listing of the provider's current snapshots showing that none predates the erasure.
  The database refuses `shop/redact` backup evidence verified before the erasure. It cannot check what
  the evidence shows; the founder must.
- **Logs:** a query, or provider confirmation, showing no remaining entries for the shop.
- **Label files:** provider confirmation of deletion, or a record that no label was ever purchased.
- **Retained identifiers:** the reviewed list of what stays and why.

### Operator alert address

The recovery worker logs `[SHOPIFY_PRIVACY_ESCALATION_RECIPIENT_MISSING]` once at every start while
`PRIVACY_ESCALATION_EMAIL` is missing or invalid. Notices wait and are sent once each after it is set.
The owner chose `contact@lasyncro.com`; it is set with the consolidated deployment, and receipt of a
real notice must be confirmed.

### Rollback

DOWN restores the exact earlier functions. It refuses once any authorization is recorded, or while a
settled request still waits for its original to complete. The identity reset and settled requests are not
reversible. The previous runtime works against the migrated database, so rolling back only the application
is safe. It lacks the startup warning, and a request that runs out **after** the erasure of its period
holds a reinstall again until the original is completed.

## Data-request automation (owner-ratified 2026-12-29)

D4-C privacy is certified locally and frozen. See the [milestone ledger](../evidence/launch-readiness/l2/milestone-ledger.md#release-d-d4-c-final-certification-reconciliation-2026-12-29) for the B1/B2 disposition and [production conditions](../evidence/launch-readiness/l2/release-d-review-01/deployment-conditions.md). Routine automatic completion stays disabled. The founder must verify withheld data, review shared parcels and retain restricted evidence as described below.

**Direction.** Routine customer data requests should eventually complete without founder intervention.
Founders handle exceptions. LaSyncro delivers its relevant data to the merchant; the merchant handles the
customer-facing response.

### Stage 1: no time expiry (certified locally)

Supersedes, for `customers/data_request` only, every 24-hour review window and deadline escalation above,
including "temporary artifacts expire" (D02), the Attempt 28 instruction to regenerate an expired export,
and "Download expired" handling.

- An outstanding request stays actionable until completed: `REVIEW_REQUIRED` for the owner until receipt is
  confirmed (Milestone B), then completed or, as an exception, `ESCALATED / EXTERNAL_ERASURE_OUTSTANDING`. The export is generated on
  demand for the authenticated owner with `no-store`; no artifact is stored. It is refused once the request
  is `COMPLETED`, in any other state, or after the shop's data is erased.
- `deadline_at` and the original timestamps are unchanged. Milestone B below sets the reminder and founder
  timing. Retry exhaustion still escalates.
- A shop erasure covering the request's installation period ends it `ESCALATED / PRIVACY_DATA_ERASED`.
  Do not complete it (see "Customer requests when a shop is erased").
- Erasure topics keep their deadline, retry and escalation rules. Founder completion and its evidence are
  unchanged, and the review export still reports `complete: false`.

**Already expired requests** (`ESCALATED` with `REVIEW_WINDOW_EXPIRED` or `PRIVACY_DEADLINE_EXCEEDED`) are
not reopened or rewritten. They have **no supported in-app recovery**: the download is refused, the requeue
script takes erasure topics only, and completion rejects their state. Open recovery requirement: an
owner-authorized, audited path. Until then the founder handles each in the restricted case record.

### Stage 2, Milestone A: export completeness (certified locally)

Extends the Attempt 28 review export; it replaces "strips unlisted JSON keys" there. No migration.

- **JSON fields** are classified in code as customer data (exported), free text (exported, masked) or withheld
  by rule (credentials, access links, internal and commercial fields). Any other non-empty field is withheld
  and its name, never its value, is listed in `review.unclassifiedFields`.
- **Carrier payloads** in the webhook ledger (Shippo, Sendcloud) are matched by tracking number inside the shop.
  A number also recorded on another customer's order is not exported; it is counted in
  `review.sharedTrackingNumbers`.
- **Notes** on the customer's returns, refunds, Pack decisions and label resolutions, and free text inside
  payloads, are listed by source without their text (certification correction, 2026-12-29).
- **Recipients.** A recipient is not assumed to be the purchaser. Delivery and billing details, label files and
  carrier recipient fields are exported only when they carry the purchaser's own first and last name.
  Without a full match they are withheld and counted by source in `review.withheld`. Order contact fields and
  the purchaser's own Shopify record and nameless saved addresses are exported.
- **Withheld content** stays in the live records. The founder command reads it with `--action withheld`; it is
  not stored again and no merchant route returns it.
- `review.required` is true when any of these is present. The file always reports `complete: false`; the
  request, not the file, is what completes (Milestone B).
- **After customer erasure** in the request's installation period or a later one, the download is refused and an
  undelivered request ends `ESCALATED / PRIVACY_DATA_ERASED`, as after a shop erasure.

### Stage 2, Milestone B: receipt and completion (certified locally)

Migration 0296, additive. Founder completion and the certified erasure functions are not redefined.

- **Identity.** A request without a customer ID is resolved inside the shop from exact, normalised e-mail
  matches in stored Shopify events, together with the orders Shopify lists. Every trace must point to one
  customer. No match gives `CUSTOMER_ID_UNRESOLVED`; several customers, a guest order, a different customer
  e-mail or a listed order of somebody else gives `CUSTOMER_ID_AMBIGUOUS`. Both escalate and disclose nothing.
- **Stored identity.** Shopify's data-request number gives one obligation per request, also under a new event
  ID, and is kept. A shop-scoped digest of the e-mail and the listed order IDs are kept on unresolved data and
  erasure requests until completion or erasure clears them. The plain e-mail is never stored on the request.
- **Receipt.** A download records the SHA-256 of the export's content and leaves the request with the owner.
  "Confirm receipt" names that exact export. It is generated again at confirmation; if the content changed,
  the owner must download again.
- **Completion.** `confirm_shopify_privacy_export` locks the request and checks current owner membership,
  tenant, export, identity, erasure and coverage. It completes once and writes the existing completion audit.
  A trigger refuses any other completion, reopening or confirmation by the runtime role.
- **Coverage.** `shopify_privacy_standing_coverage` holds founder-verified evidence for application logs and
  carrier-held labels, for at most one year. The runtime role cannot read or write it. **It starts empty, so
  every confirmation escalates until verified log evidence is recorded.** Labels need a record only when the
  customer has a stored label or a label purchase attempt.
- **Exceptions** go to the founder after confirmation, with `exception_reason` `EXPORT_REVIEW_REQUIRED`,
  `LOG_COVERAGE_UNVERIFIED` or `LABEL_COVERAGE_UNVERIFIED`. Withheld content stays withheld.
- **Timing.** The owner gets one reminder at 48 hours. The founder gets one e-mail at day 21. The request stays
  open with the owner and never completes or expires by time.

### Stage 2, Milestone C: customer erasure coverage (certified locally)

Migration 0297, additive. It adds one marked block to the certified customer executor and one bounded helper.
Whole-shop erasure, both completion functions and the executor's pinned column grants are unchanged. It applies
to erasures that run after it is deployed; nothing already erased is revisited.

- **Carrier events.** Stored Shippo and Sendcloud events for a parcel that belongs only to this customer keep
  their row, IDs, times, event type and status codes. Everything else in the payload is removed.
- **Shared parcels.** When another order in the shop has the same tracking number, the event is left as it is.
  The request gets `exception_reason` `SHARED_CARRIER_RECORD_REVIEW` and the event row IDs in
  `erasure_review_event_ids`, because the tracking number itself is erased. The founder e-mail names the reason.
- **Notes.** Return, refund, refund-line and Pack decision notes on the customer's orders are cleared. Reasons,
  conditions, quantities, amounts, decisions and times stay.
- **Identity.** An erasure without a customer ID uses Milestone B's e-mail resolution with the orders Shopify
  lists. No match or an unclear match erases nothing and escalates. An erasure that carries an ID works as before.
- **Authority.** The runtime role cannot call the helper. The helper refuses any shop, request or customer other
  than the open erasure request it is called for. Rolling back 0297 is refused while a request lists shared records.

### Identity exceptions: founder recovery (certified locally)

`CUSTOMER_ID_UNRESOLVED` and `CUSTOMER_ID_AMBIGUOUS` requests, for a data request or a customer erasure, use the
same founder command, credentials and allowlist as completion. No new service, route or migration.

1. Verify the person outside LaSyncro and record it in the restricted case.
2. Write a private evidence file with exactly `customer_id`, `authorization` (`approved`) and
   `identity_verification` (`verified`). The last two hold `result`, `evidence_ref` and `verified_at`, dated
   after the request arrived.
3. Run the completion command with `--action verify-identity`.

The command also requires that the customer exists in this shop and matches what Shopify's request named: its
listed orders or its e-mail digest. A listed order of somebody else (`PRIVACY_IDENTITY_CONFLICT`), an unknown
customer (`PRIVACY_IDENTITY_UNKNOWN`) or no match (`PRIVACY_IDENTITY_UNPROVEN`) changes nothing and the request
stays stopped. Success writes `privacy_identity_verified` to the operator audit log, without the customer ID or
e-mail, and re-opens Shopify's own request with a new 48-hour processing window. The original deadline is in the
audit entry. The normal worker, period and erasure gates, delivery and completion evidence then apply unchanged.

Not recoverable here: a guest order without a Shopify customer, a request that kept no identity evidence
(including erasures stopped before this change), and the expired requests above.

For a data request, read what the merchant file withheld before recording `database_review` and
`full_data_export`. `--action withheld --output-file PATH` writes it to a new file with mode 0600. Keep that file
in the restricted case and delete it when the case closes.

**Shared parcels** (`SHARED_CARRIER_RECORD_REVIEW`): before completing such an erasure, the founder reviews the
events in `erasure_review_event_ids` and records the result in the case. The completion command does not check this.

### Stage 2, remaining

1. Verified evidence for application-log retention, recorded as standing coverage. Until then no request
   completes without the founder.
2. A verified rule for carrier-held labels.
3. A recovery path for the already expired requests above.
4. Automated enforcement of the shared-parcel review (deferred by the owner; the condition above applies).

## GH-979 individual account erasure

The [personal account deletion runbook](../playbooks/account_deletion_support.md) governs verified support requests. The operator binds separate identity and explicit deletion confirmation evidence to the exact user and case. The founder-restricted command `scripts/privacy/erase-personal-account.cjs` calls migration 0283's `erase_personal_account` function. It uses no Shopify redaction authority. The ordinary runtime and Shopify privacy roles have no execution grant.

Active memberships resolve workspace authority across the subject's account. A sole owner, unresolved Shopify founder binding, registration-derived personal workspace name or outstanding operational assignment holds execution before data changes. Existing workspace authority and handoff processes govern resolution. The transaction removes membership and account-owned session, authentication, onboarding and notification data, clears personal profile fields and retains a non-authenticating historical actor without a home workspace. Existing operational references stay intact. The durable case receipt records an opaque case, actor key, operator and evidence references. A retry of that case revalidates the database postconditions.

Database completion is one step in support fulfillment. The restricted case held outside snapshots must account for verified personal residues, provider/support/log records and applicable backup evidence. Add individual cases to the founder-controlled restoration release gate above. Keep any restore quarantined until the independent register establishes complete coverage and each later erasure is verified or successfully reapplied. Evidence from a disposable database establishes database behavior. Retention and external closure require their own attributable case evidence.
