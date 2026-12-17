# GH-1372 terminal verification handoff

Run from the existing `SynchroFlow-launch-readiness` worktree on branch
`feat/launch-readiness-l2`. The milestone ledger is the engineering checkpoint;
GH-1372 is the owner-decision channel. These commands do not use the L2 merchant
acceptance database or Shopify fixture.

## Confirm the checkout and preserve local work

```sh
cd /Users/miladarbabi/Codes/projects/SynchroFlow-launch-readiness
git branch --show-current
git rev-parse --short HEAD
git status --short
```

Expected: `feat/launch-readiness-l2`, `53654fced` until the owner changes the
baseline, and the existing uncommitted L2.8/UX-11 files. If the branch or HEAD
differs, read the latest ledger and GH-1372 comment before proceeding. Never
reset or stash these changes as a test shortcut.

## Static verification

```sh
npx tsc --noEmit --incremental false -p apps/backend
```

Expected: exit 0 with no TypeScript diagnostics. `--incremental false` avoids
writing `apps/backend/tsconfig.tsbuildinfo` in a restricted worktree. On failure,
fix the named source error and rerun this exact command. Do not treat an EPERM
build-info write from plain `--noEmit` as a TypeScript code failure.

## Disposable PostgreSQL integration runner

Run exact suites serially. The runner is `scripts/ci/local-integration.sh`; it
verifies this worktree's owned containers, migrates a fresh per-run database,
and drops that database afterward. Do not invoke `with-test-db.js` directly on
the host, start acceptance infrastructure, or reuse another worktree's test DB.

```sh
scripts/ci/local-integration.sh tests/integration/inventory/gh1372-opening-recovery.red.test.ts
scripts/ci/local-integration.sh tests/integration/inventory/opening-inventory-cutover-regeneration.service.test.ts
scripts/ci/local-integration.sh tests/integration/wms/shopify-recount-correction-dispatch-rc04.test.ts
```

Add the migration-rollback suite, which runs `down()` through a real
PGMIGRATION_USER connection and rolls it back:

```sh
scripts/ci/local-integration.sh tests/integration/inventory/gh1372-opening-supplement.migration.test.ts
```

Current checkpoint (2026-12-17, C1/C5/F6/rollback complete). Expected per suite:

| Suite | Expected |
| --- | --- |
| `gh1372-opening-recovery.red.test.ts` | 15 passed / 15 |
| `gh1372-opening-supplement.migration.test.ts` | 7 passed / 7 |
| `opening-inventory-cutover-regeneration.service.test.ts` | 19 passed / 19 |
| `shopify-recount-correction-dispatch-rc04.test.ts` | 25 passed / 25 |

Every completed run must also report `Test Suites: N passed`,
`RC1_RESULT exit=0`, `RLS CHECK PASSED` and
`TEST_DB_CLEANUP_OK=zero_orphans_baseline_preserved`.

One serial integrated run over GH-1372 and its neighbours:

```sh
scripts/ci/local-integration.sh tests/integration/inventory/gh1372-opening-recovery.red.test.ts tests/integration/inventory/gh1372-opening-supplement.migration.test.ts tests/integration/inventory/opening-inventory-cutover-regeneration.service.test.ts tests/integration/wms/shopify-recount-correction-dispatch-rc04.test.ts tests/integration/wms/opening-inventory-http-1164.test.ts tests/integration/wms/opening-count-catalogue-l28.test.ts tests/integration/wms/recount-operation-recovery-rc1330.test.ts
```

`opening-recount-bootstrap-progress.test.ts` may now be included and is expected
GREEN at 20/20: its fixture built an inactive warehouse by inserting locations
under it, which migration 0251 refuses (`LOCATION_WAREHOUSE_INVALID`). It now
creates the warehouse active, builds the hierarchy and stands it down bottom-up
(bins, root, warehouse) — the only order 0251 permits. If that error reappears,
a fixture is inserting or deactivating warehouse geography in the wrong order;
it is not a product defect.

The merchant surface has its own fast, non-PostgreSQL check:

```sh
npx jest --testPathPatterns "tests/unit/ui/wms/(OpeningInventoryCutoverCard|WmsOperationsPage.openingInventoryCutover)" --runInBand
```

Expected: `Tests: 66 passed, 66 total`. Always pass `--testPathPatterns`; a bare
positional path is ignored by this repository's Jest configuration.

When a suite fails, preserve its full terminal output, identify the named
contract and first causal error, and record the result in the ledger. Do not
hide an expected RED as GREEN or run unrelated suites. If cleanup does not
report zero orphans, inspect only this worktree's runner resources and stop
before another test; do not delete foreign containers or reset acceptance
fixtures. If migration fails, inspect the migration error and its down guard
before changing stock data. A failed authorization or custody assertion is a
product safety failure until proven otherwise.

## Recovery — orphan disposable database

If a run reports `CLEANUP_ERROR=DISPOSABLE_TEST_CLEANUP_FAILED` while the tests
themselves passed, an earlier failed run left a per-run database behind and the
zero-orphan check refuses. Inspect ONLY this worktree's own labelled container:

```sh
docker exec "sf-rc1-$(printf '%s' "$PWD" | shasum -a 256 | cut -c1-12)-pg" psql -U sf_user -d synchroflow_db -tAc "SELECT datname FROM pg_database WHERE datname LIKE 'synchroflow_test\_%' ESCAPE '\'"
```

Expected: no rows. If a row is listed, confirm the container carries
`synchroflow.rc1=<this worktree's id>` and `synchroflow.disposable-test=1`
(`docker inspect -f '{{index .Config.Labels "synchroflow.rc1"}}'`), then drop
that database in that container only:

```sh
docker exec "sf-rc1-$(printf '%s' "$PWD" | shasum -a 256 | cut -c1-12)-pg" psql -U sf_user -d synchroflow_db -c 'DROP DATABASE IF EXISTS "<orphan name>"'
```

Never drop a database in a container you do not own, never touch the L2
acceptance database, and never reset the Shopify fixture. Record the drop in the
ledger as a deviation.

## Handoff boundary

Record changed files, exact pass/fail counts, disposable-DB cleanup,
remaining safety decisions and next action in the ledger. Post one concise
REPORT-03 checkpoint on GH-1372. No commit, push, deployment, Shopify
approval, fixture reset, browser acceptance or certification is authorized.
