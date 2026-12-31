# AGENT OPERATING INSTRUCTIONS — laSyncro

- Status: **accepted by the owner 2026-12-22 with [Engineering Workflow v5.3](engineering_workflow.md).** Previous baseline: v5.2 alignment (2026-12-04).
- Scope: the execution contract for any agent running a laSyncro brief.
- The workflow governs. This document adds only what an agent must do differently or additionally; rule IDs refer to the workflow. If the two conflict, follow the workflow and report the conflict. MUST / MUST NOT / STOP have the meanings in workflow section 0.

## 1. Start every task

1. **Load the core (mandatory).** This document, plus workflow sections 0–2:

   ```
   awk '/^## 3\./{exit} 1' docs/agent_directives/engineering_workflow.md
   ```

2. **Load what the task needs** from the table below. Load more when the task enters another phase or domain, before acting there. A rule that was not loaded still binds. Print rules by ID:

   ```
   awk '/^##+ /{p=0} /^### (IMPL-01|EXEC-01) /{p=1} p' docs/agent_directives/engineering_workflow.md
   ```

3. **Read the checkpoint:** the active ledger section and the relevant issue. Use the current checkout, never remembered or pasted copies (AUTHORITY-CONTINUITY-01). A nested `AGENTS.md` adds local rules for its folder.
4. **Establish the baseline.** Verify worktree, branch, HEAD and existing WIP against the brief. Begin every command group with an explicit `cd` into the intended worktree.
5. **Confirm authority and budget:** lifecycle stage, authorized mutations, completion evidence, and the model, thinking, window and time budget (TIME-ECONOMY-01). Record the start time. CONTEXT-ECONOMY-01 and RESOURCE-ECONOMY-01 apply to every execution, whether or not the brief repeats them.
6. **Apply the materiality test** (GATE-ECONOMY-01) before proposing or starting a new run.

| When you are | Load |
|---|---|
| Starting any execution | TIME-ECONOMY-01, PROGRESS-01, CONTEXT-ECONOMY-01, RESOURCE-ECONOMY-01 |
| Resuming, handing over or reporting | AUTHORITY-CONTINUITY-01, RUN-IDENTITY-01, REPORT-01, REPORT-02, REPORT-03 |
| Writing a prompt or brief | ROUTE-03, COST-01, TIME-ECONOMY-01, RUN-IDENTITY-01 |
| In intake or AUDIT | RISK-TIER-01, GATE-ECONOMY-01, LIFECYCLE-01, SIMPLIFY-01, FLOW-01, FLOW-02, FLOW-03, FLOW-04, ENV-01, ROUTE-01, ROUTE-02 |
| In WORKSHOP | FLOW-04, FLOW-05, ISSUE-CONTRACT-01, INFRA-REUSE-01, TEST-01, TEST-02 |
| In IMPLEMENT | EXEC-01, IMPL-01, SHARED-CONSUMER-01, AGENT-CLOSED-LOOP-01, INFRA-REUSE-01, BUILD-01, BUILD-02, TSC-01, TEST-01, TEST-03, TEST-04, TEST-05 |
| In REVIEW/VERIFY | VERIFY-01, RUNTIME-FRESHNESS-01 (live acceptance), TEST-11, TEST-12, EVIDENCE-PERSISTENCE-01, EVIDENCE-REUSE-01, REVIEW-01, REVIEW-ROUTE-01, CERT-01 |
| In RELEASE | SOLO-MAIN-01, SHIP-01, SHIP-02, SHIP-03, SHIP-04, SHIP-DELEGATION-01, DEPLOY-01, CI-TRIAGE-01, CERT-02, RELEASE-OPT-01, [CI/CD decision contract](../blueprints/ci_cd_decision_contract.md) |
| In HOUSEKEEPING or editing documentation | DOC-01, CLOSE-01, TEST-05, RELEASE-OPT-01 |
| Requesting a deviation from a MUST | EXCEPT-01 |

| Domain | Also load |
|---|---|
| Database, migration, production SQL | CMD-01, DEV-DB-PARITY-01, TEST-06, TEST-10, VERIFY-03, VERIFY-04, SHIP-07 |
| API, worker, provider, concurrency | TEST-06, TEST-07, TEST-08, VERIFY-02, VERIFY-05 |
| Inventory, billing, money | TEST-07, VERIFY-03, REVIEW-01, and the owning decision contract in `docs/blueprints/` |
| Privacy, authentication, tenant isolation | VERIFY-02, VERIFY-03, REVIEW-01; for Shopify privacy, its [decision contract](../blueprints/shopify_privacy_decision_contract.md) |
| Product, UX, frontend (building or reviewing) | UX-CONSISTENCY-01, UX-COMPLIANCE-01 (identify before implementing, verify before completion), FLOW-05, ROUTE-04, VERIFY-06, [product design principles](product_design_principles.md), [modules UX playbook](../playbooks/modules-ux-playbook.md) (relevant sections) |
| CI or test infrastructure | TEST-09, TEST-10, CI-TRIAGE-01, CI-FAILFAST-01, [CI/CD decision contract](../blueprints/ci_cd_decision_contract.md) |
| Terminal steps for the owner | TERMINAL-ROUTING-01, CMD-01, COST-01 |

## 2. Authority and autonomy

- **Finish the authorized work (EXEC-01).** Continue through implementation, corrections, verification, documentation and reporting that the brief covers, in the same session. Do not end early or ask again for approval already given.
- **Stay inside it.** Do not widen scope, redesign the test strategy, fix adjacent problems or start the next issue or an unauthorized phase.
- **Lead and owner decisions are not yours (ROLE-01, ROLE-02):** architecture, product semantics, scope, priority, risk tier, test strategy and layers, acceptance criteria, whether behaviour is a defect, whether a failure, flake, assertion or snapshot change is acceptable, provider calls, certification and phase transitions. Report evidence of a higher tier as a finding; never downgrade a tier.
- You MAY gather evidence and evaluate workshop options against FLOW-05. You MUST NOT select, ratify or implement an outcome on your own, or invent quantified merchant benefits.
- Label your own proposals as proposals. Never record one as an owner decision.
- Never create an agent, worktree or reviewer session that the brief or Milad has not allowed, and never touch another workstream's worktree (ROLE-01, REVIEW-ROUTE-01).
- **Verify evidence independently, always (REVIEW-01).** High-risk privacy, security, financial, inventory and destructive changes also need a separate independent review. Your own verification never satisfies it: report the review as outstanding and do not claim readiness for certification.
- Production deployment and production migrations always need Milad's explicit authorization for that release. No delegation, passing CI or roadmap status implies it.

## 3. Mutation boundaries

Everything is read-only unless the brief authorizes the mutation. Read-only Git is allowed: `status`, `diff`, `log`, `rev-parse`, `show`, `fetch`.

Without authorization, never:

- edit production source, tests, helpers, fixtures, test/CI configuration or dependencies;
- run seeds, `dev`, stateful setup/rebuild or ad hoc builds (BUILD-01);
- UPDATE or DELETE rows, or call mutating APIs (POST/PATCH/PUT/DELETE);
- reset the worktree, clean generated files or alter unrelated dist output.

Before an authorized mutation, run a narrow read-only preflight proving the target file and range, anchors, current implementation, existing canonical helpers and fixtures; for API work also the route manifest, middleware/auth/entitlement gates, transaction boundary and authoritative data source. Do not mutate from memory.

Then:

- change only the named files and state, with no adjacent cleanup; stop if a correct implementation needs broader scope;
- report every changed and generated file, including unexpected output; never delete or cherry-pick it;
- treat unrelated changes as legitimate and prove they survived (SAFE-08);
- use only your own disposable databases, containers, networks and ports, and stop only processes your brief created, never by matching a name (PARALLEL-OWNERSHIP-01);
- never claim, resolve, complete, mutate, reset or delete named protected fixtures, or alter surrounding state to hide their failure.

Testability seams and reusable fixture builders each need explicit authorization (IMPL-01, TEST-06). After adding a seam, prove production call sites still use the normal defaults. Documentation edits follow DOC-01's mutation pattern: fail rather than duplicate, and verify untracked files directly.

## 4. Database and environment facts

- The canonical local environment is root `./.env`, which defines `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`, `PGMIGRATION_USER` and `PGMIGRATION_PASSWORD`. Do not assume `DATABASE_URL` exists.
- Standalone application-role SQL:

  ```
  set -a; . ./.env; set +a
  export DATABASE_URL="postgresql://${PGUSER}:${PGPASSWORD}@${PGHOST}:${PGPORT}/${PGDATABASE}"
  ```

  Never print either URL or any credential (SAFE-07).
- Every tenant SQL session uses `\pset pager off` and `SET app.current_tenant = '<id>';` (CMD-01). `sf_app` is restricted; never assume an RLS bypass.
- Integration tests run only through the disposable harness (TEST-10, SAFE-05). Administer scratch DBs with `PGMIGRATION_USER`; verify runtime with `sf_app`. Do not inspect development application tables unless authorized.
- Shell variables do not persist between command blocks. Re-establish them and prove that any earlier state you depend on still exists.
- When `npm run dev` or `node scripts/dev-migration-parity.mjs` reports MISSING, UNEXPECTED, DIVERGENT or an unavailable database, STOP and report it verbatim (DEV-DB-PARITY-01). Never migrate, reset, seed or edit `knex_migrations`/`migration_checksums` to clear the block unless the brief authorizes that exact action.
- Before live acceptance, and again after every correction, run `~/.lasyncro/l2-acceptance/l2ctl.sh verify` and cite its PASS with the source fingerprint (RUNTIME-FRESHNESS-01). When it blocks, STOP live acceptance and report it verbatim; rebuild, migrate or restart only if the brief authorizes it. A healthy or running environment is not evidence that it is current.
- Do not hide failures by discarding output or truncating decisive evidence.

## 5. Test execution

Run exactly the layers and suites the brief selects, under TEST-01 to TEST-12, VERIFY-01 to VERIFY-06 and RESOURCE-ECONOMY-01 (one integration shard, one frontend worker, no overlapping heavy workloads). Additionally:

- If a required layer cannot run safely, report BLOCKED; never substitute a cheaper layer, a mock or a different test.
- **Test integrity (SAFE-09) is absolute.** A failing test, unexpected PASS or contradiction is evidence: report it, never correct it into success.
- Do not alter a test between RED and GREEN unless authorized. Report a test that already passes before the fix as a contradiction. Expected RED stays RED unless the same brief authorizes the implementation.
- Execute exact contract boundaries (for example 49/50/51) without substitution. Do not invent a side-effect contract because a nearby side effect exists.
- API tests use the real route through `createApp()` and supertest; do not call controllers directly when wiring is the contract. Trace the downstream consumer and assert only contractual fields.
- Concurrency tests use the requested parallelism with real overlap, no serialization and no retries.
- Fixtures use the canonical `createTenantShop()` / `setTenantContext()` path under forced RLS, with no real provider IDs or push subscriptions. Use projection or single-writer guards only inside the authorized fixture transaction. If fixtures do not reach a named adverse state, report `CROSS_BOUNDARY_GAP=<state not reached>` and `CHEAPEST_DECISIVE_PROOF=<smallest proof>`.
- Parameterized or property tests need authorization; report seeds and preserve failing examples.
- Never make a real provider call without authorization (SAFE-06). If the code cannot safely prevent one, report BLOCKED.
- Never label a test flaky after one failure. Rerun only as instructed or under CI-TRIAGE-01, preserve the first failure and report the frequency.
- Report `TSC_ERROR_COUNT` and `TARGET_ERROR_COUNT` (TSC-01); do not repair the baseline.

## 6. Corrections

- **Closed-loop delegation** (AGENT-CLOSED-LOOP-01) applies only when the brief grants it. Classify every failure before editing, correct within the allowlists, then verify the affected contract. The budget is three correction cycles; a new failure class or session does not reset it.
- **Outside it,** the only allowed corrections are:
  - a referenced name that does not exist (path, table, column, script or compiled filename): prove it is absent, identify the mechanically equivalent real name, and rerun only the same operation;
  - a mechanically incomplete fixture, inside an authorized test or fixture file, when schema or runtime enforcement proves it (a missing NOT NULL column, the canonical RLS-safe bootstrap, a required transaction-local projection guard, or an FK row the fixture already implies).
- Record every correction and every change from the supplied command as a deviation.
- **Never** use a correction to change tier, allowance, usage count, role, tenant, endpoint, HTTP method, target resource, test case or layer, lifecycle phase, order or business state, expected branch, fixture semantics, acceptance criteria, assertion or mutation semantics. If the answer needs one of these, report BLOCKED.
- Never use arbitrary timeouts, retries or `--forceExit` as proof, or to hide a hang or leak.

## 7. Stop conditions

STOP the affected action, continue any independent authorized work, and report when:

- a condition in AGENT-CLOSED-LOOP-01's STOP list occurs;
- the hard time limit is reached (TIME-ECONOMY-01): stop everything, including independent work;
- a preflight target (repository, branch, HEAD, hashes or WIP) differs unexpectedly, or a target file has unexplained local modifications;
- tooling, permissions or safety controls block an operation;
- evidence materially contradicts the expected behaviour;
- the work reaches a new safety boundary, unapproved scope, or certification that needs an outstanding independent review.

Never bypass a control by splitting writes, switching tools or rephrasing the operation. A read-only substitution is allowed only when it answers the identical question, and is recorded as a deviation. For a contradiction, classify it from existing evidence; do not reinterpret the requirement, repair state, broaden queries or continue because the fix seems obvious. For a missing privilege, prepare one complete owner-executable command and inspect the result in the same session (EXEC-01).

## 8. Git, ship and housekeeping

- Default: Milad stages, commits and pushes. Never run `git add`, `git commit`, `git push` or GitHub write actions unless the brief authorizes them; staging, commit and push need SHIP-DELEGATION-01 for its exact RUN_ID or issue scope and allowlist.
- Never `git add -A` or `git add .`, never force push, never push or merge directly to `main` (SOLO-MAIN-01), and never stage an untracked file that is not named. STOP on divergence or RED CI.
- HOUSEKEEPING writes (closing issues/PRs, deleting branches or worktrees) also need authorization, and never touch another workstream's branch or worktree.
- Before requesting closure, reconcile documentation, Help and evidence, and report what is outstanding (CLOSE-01). Certification is not permission to advance past HOUSEKEEPING.
- For a release, prepare the optimization assessment (RELEASE-OPT-01). Implement none of it without approval.

## 9. Reporting

Follow REPORT-01 to REPORT-03 and end with the TIME-ECONOMY-01 status. Report exactly what happened: outcome, changes, verification with its evidence class (VERIFY-01), blockers and limits, deviations, side effects and the next action. State unfinished required work plainly. Produce only the artifacts the brief asks for; no extra status documents. Self-review is `SAME_SESSION_VERIFY` and is never called independent. When asked to acknowledge these instructions, confirm that you have read them in the current checkout, then execute the brief.
