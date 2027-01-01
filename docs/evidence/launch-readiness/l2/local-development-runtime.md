# Local L2 acceptance development runtime

This is the local workflow for the existing isolated L2 acceptance environment. It supplements the historical L2.7 preview instructions in `milestone-ledger.md`; use the commands below for ordinary development. Docker Desktop must be running, and the existing acceptance containers, sealed environment files, compiled backend and workspace dependencies must already exist. Nothing here creates containers, installs dependencies, migrates or resets a database, builds code, starts a tunnel or runs a Shopify preview.

```sh
~/.lasyncro/l2-acceptance/l2ctl.sh start local
~/.lasyncro/l2-acceptance/l2ctl.sh status local
~/.lasyncro/l2-acceptance/l2ctl.sh verify
~/.lasyncro/l2-acceptance/l2ctl.sh stop local
~/.lasyncro/l2-acceptance/l2ctl.sh oauth STORE.myshopify.com
```

Start waits for the dedicated PostgreSQL, Redis and RabbitMQ containers to report healthy, starts them if stopped, and starts the backend, frontend and localhost OAuth bridge as per-user launchd jobs. It reuses existing listeners only after identifying them as the dedicated acceptance processes. The frontend is at http://localhost:5174. Stop affects those three local processes and leaves the infrastructure running and its volumes intact. A conflicting port or missing compiled backend stops the command with an error; inspect the reported issue and logs under `~/.lasyncro/l2-acceptance/logs/`. A deliberate backend source rebuild remains an explicit separate operation (`l2ctl.sh build`); restarting does not compile source.

`status` says only that the processes answer. `verify` proves that they run the current code (RUNTIME-FRESHNESS-01, `engineering_workflow.md`); it takes about 15 seconds and is required before live acceptance. `start local` runs it before and after starting and refuses on a mismatch; `oauth` runs it before a sign-in. Each run writes an evidence file to `~/.lasyncro/l2-acceptance/evidence/runtime-freshness/`.

When it blocks, use the fix it prints. `l2ctl.sh build` compiles only the backend; a stale shared package needs its own build. Plain `npm run migrate` targets the root `.env` database, not acceptance.

Ordinary startup does not initiate OAuth. Continue using an existing authenticated browser session for as long as it remains legitimately valid. If reauthentication is needed, run the OAuth command with the **full lowercase domain of an existing authorized development store**, for example:

```sh
~/.lasyncro/l2-acceptance/l2ctl.sh oauth ACCEPTANCE_STORE_2.myshopify.com
```

The command checks the isolated database for exactly one active installation and live offline credential, checks the development app identity and localhost configuration, and opens a short-lived signed entry in the system default browser without printing the signed URL. Sign in as the store founder, approve Shopify's requested authorization if prompted, and allow the same browser tab to return to localhost. Do not copy the redirect into another browser: the online grant and single-use handoff depend on browser-bound cookies. The default browser may be different from the Codex in-app browser, and sessions are not shared across browsers. This recovery command does not create or reinstall a store; a missing or expired offline credential requires separate lifecycle investigation.

Genuine Shopify lifecycle acceptance is separate from ordinary development and any sanctioned fixture-based access. Do not describe fixture access as Shopify founder verification. The historical fresh-install authentication failure remains an outstanding L2 acceptance obligation; the successful online launch of existing shop 2 does not close it.

## Verification on 2026-12-18

The existing dedicated processes were stopped and restarted once. Installation, credential and founder snapshots matched before and after that cycle. An initial detached launch exited with the controlling execution session, so process supervision was corrected to use per-user launchd jobs. The corrected start reached readiness in eight seconds with infrastructure already healthy; a subsequent invocation reused all three process IDs, and a later independent status command confirmed all services and containers healthy. The existing browser session reopened shop 2's operational overview. Invalid and nonexistent store guards were checked without initiating authorization; final launchd-backed shutdown and OAuth recovery evidence follows. The measured startup time is not a cold Docker Desktop boot measurement.


## Final acceptance evidence — 2026-12-18

- **DEV-03 PASS:** `stop local` terminated the dedicated bridge, frontend and backend. Ports 3000, 5174 and 3002 remained unbound after a three-second observation. The dedicated PostgreSQL, Redis and RabbitMQ containers remained running with the same container IDs; the checked unrelated database containers and port 5432 listener also remained running. `start local` restored all three services, and health checks passed. This is a bounded observation, not proof about all unrelated processes.
- **DEV-06 PASS:** `l2ctl.sh oauth ACCEPTANCE_STORE_2.myshopify.com` completed in the default browser using its existing Shopify session. Backend audit events recorded a new `online_launch` founder authentication for shop 2, user 3 at 15:30:05 UTC and a successful session handoff at 15:30:06 UTC. The browser returned to the operational overview. The shop 2 installation, encrypted credential values, credential state and founder identity matched read-only snapshots before and after the launch. No fresh installation was attempted.

The eight-second result above is a warm-infrastructure measurement, not a cold Docker Desktop startup. Browser sessions expire according to their normal security rules; different browsers do not share session cookies. Historical fresh-install authentication remains an outstanding L2 acceptance obligation.
