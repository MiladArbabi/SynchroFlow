# F6 personal account erasure

GH-979 · `feat/launch-readiness-l2` · base HEAD `f0377f2f63a6d949039be87fcd0c350b11ffb5ed` · review route `SAME_SESSION_VERIFY`.

## Bounded contract

- Only the restricted support operator can execute after verified-identity and explicit-confirmation evidence identifies the same case and subject.
- Resolve active authority across the subject's workspaces and refuse sole-owner removal. Hold an unresolved Shopify founder binding or live operational assignment before writes.
- On successful execution, existing access and refresh tokens fail admission, subsequent login to that account fails, memberships and personal/session data are removed, and operational FKs still resolve to the historical actor. Preserve unrelated workspace rows.
- Concurrent submissions of the same case converge on one audit receipt. A retry rechecks postconditions. A mismatched subject or reused case fails closed. External and backup closure stays in the independently held support case.

## RED

```sh
scripts/ci/local-integration.sh tests/integration/auth/personal-account-erasure-gh979.test.ts
```

The corrected pre-implementation run reached the missing `erase_personal_account` function in all five cases. PostgreSQL reported `42883` instead of the expected permission denial for the runtime role. The other four cases reached the absent executor after their prerequisites were satisfied. The runner dropped `synchroflow_test_hnc_1xi0yjr025_1d38b707dd38` and reported `TEST_DB_CLEANUP_OK=zero_orphans_baseline_preserved`. Earlier fixture runs corrected the protected route and supplied the existing pick batch release timestamp. After RED, the suite added exact evidence-to-subject binding at the CLI, founder disposition, receipt ACL and immutability checks, and used real login-issued tokens for both access and refresh checks.

## Final verification

```sh
scripts/ci/local-integration.sh \
  tests/integration/auth/personal-account-erasure-gh979.test.ts \
  tests/integration/auth/auth-session-01-session-lifecycle.test.ts \
  tests/integration/shopify/shopify-privacy-completion-1076.test.ts \
  tests/integration/wms/pick-assignment-recovery-sf-pick-assign-01.test.ts
```

PASS, 44/44 tests in four suites, including all seven F6 regressions. Backend and migration TypeScript builds completed with zero errors. The RLS migration check passed and runtime verification used the non-superuser, non-BYPASSRLS `sf_app` role. The runner dropped `synchroflow_test_jav_1xnzy2392v_59c0df45ce92` and confirmed zero orphan databases and preservation of its baseline. The established runner uses Jest force-exit and reported the standard open-handles reminder. The database cleanup proof is recorded independently.

Verified working-tree files (SHA-256)

```text
4908b44d9acfd5bd92f01a88f524a04410c11e78520062fe5a5777bfec11ac36  apps/backend/migrations/20270107120000_0283_personal_account_erasure.ts
f7f359c40f3e46c0669744b171f41fef4937ecba03d532e26ab30ded857fcb4d  scripts/privacy/erase-personal-account.cjs
badb07bdf2021e66d9ba3f5b4bee21838d47158cae6f821d6861b3ff721c0cf7  tests/integration/auth/personal-account-erasure-gh979.test.ts
```

Intermediate failures were visible in the runner output. The migration replaced Knex's conflicting JSON operator syntax and kept the protected Shopify catalog unchanged by reading the workspace name under its existing tenant policy. Both migration failure runs left a disposable database when the runner refused cleanup at its context gate. The same verified disposable context was re-established before dropping only `synchroflow_test_i26_1xjccvyz9x_6331bada5335` and `synchroflow_test_igp_1xkzdbwiv6_0031f92f9b67`. Each recovery proved zero orphan databases and preserved the runner baseline. The first successful migration run exposed a work trigger enum mismatch. The final implementation filters assignments with the correct per-table status predicates.

## Independent membership suite disposition

```sh
scripts/ci/local-integration.sh tests/integration/auth/auth-shop-membership.invariants.test.ts
```

Reproduced before implementation. Its `api-server` import reaches `server.ts:25` and raises `ReferenceError: Cannot access '_filename' before initialization` with zero test bodies run. Its fixtures also use unscoped writes and omit the existing mandatory user workspace. The runner dropped `synchroflow_test_gu6_1xdweiybi5_6ed5817e5e1a` with zero orphans and preserved its baseline. This suite is independently red and contributes no F6 certification evidence. The retained 12-case admission run and the real `createApp()` access/refresh/login checks cover the relevant contract.

The [support runbook](../../../playbooks/account_deletion_support.md) governs identity evidence, the per-case authority and assignment holds, external closure and backup quarantine. The database proof is isolated and synthetic. No production, provider or backup operation was exercised. The retained [owner-only Account evidence](f6-owner-account/results.json) was reused.
