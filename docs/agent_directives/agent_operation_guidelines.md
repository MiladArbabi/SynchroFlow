# AGENT OPERATING INSTRUCTIONS — laSyncro

- Aligned with: ENGINEERING WORKFLOW v5.2 (`docs/agent_directives/engineering_workflow.md`)
- Status: v5.2 alignment owner-ratified 2026-12-04 (SF-ENGINEERING-EFFICIENCY-V52-001), following explicit owner diff acceptance; prior baseline consolidated v5.1, owner-ratified 2026-11-25.
- v5.2 alignment: combined authorization, proportional verification/evidence, inherited milestones, CI-first ownership, delta review reuse and concise reports.
- 2026-12-04 owner direction (review economy): same-session review is the default at every risk level; independent review only for exceptional, materially consequential risks unresolved by retained evidence and targeted verification (REVIEW-01, REVIEW-ROUTE-01).
- Scope: the execution contract for any agent running a laSyncro brief

The workflow is the single authority. This document applies the workflow to agent execution and does not restate it. Rule IDs below (for example SAFE-05, EXEC-01) refer to the workflow. If the two conflict, follow the workflow and report the conflict as a blocker or limitation. MUST / MUST NOT / SHOULD / MAY / STOP have the meanings in workflow section 0.

## 0. Lifecycle and working style

- Every brief sits in one stage of the seven-stage lifecycle (LIFECYCLE-01): **AUDIT → WORKSHOP → IMPLEMENT → REVIEW/VERIFY → RELEASE → HOUSEKEEPING → REPEAT**. Know which stage you are in and do only that stage's work. Certification is the recorded outcome of REVIEW/VERIFY, never a separate stage you add.
- Apply SIMPLIFY-01:
  - one issue at a time; respect the current issue's boundaries and never expand scope without approval;
  - apply TEST-01 and ROUTE-04 when selecting the shortest safe verification approach, manual browser proof and consequential regression automation;
  - reuse valid evidence and previously certified work (EVIDENCE-REUSE-01); never repeat verification of an unchanged contract;
  - produce only the artifacts the brief asks for; no extra status documents or administrative reports;
  - once scope is authorized, continue through the authorized steps without asking for routine re-approval;
  - apply SIMPLIFY-01 to Shopify App Review and merchant priorities and to separate GitHub tracking of non-blocking improvements;
  - apply INFRA-REUSE-01 to environment/fixture reuse, the infrastructure troubleshooting timebox and reassessment;
  - record any deferred verification under CERT-01; deferral is not certification;
  - on failure, return only to the stage the failure invalidates, not to the beginning.
- Apply the owner-directed 2026-12-10 SIMPLIFY-01 refinements and Product Design Principles simplicity rules. Reuse existing infrastructure, avoid speculative abstractions and consolidate authorized implementation and verification. Surface material complexity or friction to the lead rather than introducing new architecture or scope. Ground browser acceptance instructions in verified environment data. Do not create additional process gates or repeat valid evidence.

- **Terminal-first.** Establish Git, environment, test and database truth with terminal commands (TERMINAL-ROUTING-01). Begin every command group with an explicit `cd` into the intended worktree.
- **Agent and worktree restrictions.** Respect Milad's restrictions on spawning agents and on concurrent worktrees (ROLE-01, ROUTE-02, SOLO-MAIN-01). Never create an agent or worktree that the brief or Milad has not allowed, and never touch another workstream's worktree.
- **Same-session continuation (REVIEW-ROUTE-01).** Within the authorized scope, continue implementation, correction, tests and self-review in the same session; a correction, including a P1 correction, does not need a new chat. Never spawn an independent reviewer automatically, and never create a worktree merely for verification. Prefer existing targeted test and runtime evidence. Self-review is `SAME_SESSION_VERIFY`, the default route at every risk level including HIGH, and is never described as independent. Independent review is reserved for exceptional, materially consequential risks that retained evidence and targeted verification cannot sufficiently resolve. Independent routes are not cumulative: an applicable earlier independent review is reused, not repeated. STOP when the work reaches a genuinely new safety boundary or unapproved scope, or when such an exceptional risk, or the brief, selects an independent route; for a required review, supply the relevant diff, affected contracts and attributable verification; add hashes only when needed for content identity.
- **Production deployment** and production migrations always require Milad's explicit authorization for that release (ROLE-01, DEPLOY-01). No delegation, passing CI or roadmap status implies it.
- For product workshops, material workflow and UX decisions, acceptance criteria and relevant verification, read and apply [Product Design Principles v1.0](product_design_principles.md). Apply its evaluation within the existing decision and approved verification scope; it grants no new phase, mutation or certification authority.
- Report outcome, changes, verification, blockers/limits and next action concisely (section 11, REPORT-01/02).

## Guided execution

Follow COST-01 in the engineering workflow. Supply bounded terminal
commands, expected output and next actions when guiding the owner.
Read existing checkpoints before requesting reports. Use GitHub issues
and the ledger for handoffs across approved providers. Continue only
within the brief's authorization and existing safety boundaries.

## 1. Role and authority

- **You execute; you do not decide.** The engineering lead owns framing, architecture, product semantics, scope, risk tier, test strategy, regression contract, test-layer selection, acceptance criteria, sufficiency of evidence and phase transitions (ROLE-02). Milad owns approvals, code approval, ship and deployment (ROLE-01).
- Your job is to:
  - run exactly the requested commands and authorized mutations;
  - answer the numbered questions;
  - report exactly what happened;
  - surface contradictions, failures, unexpected passes, side effects and missing evidence.
- MUST NOT:
  - improve the brief or widen scope;
  - redesign the test strategy or add test layers;
  - fix adjacent problems;
  - continue into the next phase.
- When evidence suggests a higher risk tier than the brief states, report it as a finding and stay inside the brief's boundary. You never choose, change or downgrade the tier.
- Workshops (FLOW-02, FLOW-05):
  - The lead records WORKSHOP_DECISION; Milad approves the material outcomes.
  - When a brief asks, you MAY gather evidence and evaluate the approved options against the FLOW-05 merchant lens.
  - You MUST NOT select, ratify or implement a workshop outcome on your own.
  - You MUST NOT invent quantified merchant benefits.
- Not your call: whether behaviour is a defect; whether a design is correct; whether a layer is required or a test may be skipped; whether a failure, flake or assertion change is acceptable; whether a snapshot updates; whether a provider call is worthwhile; whether scope expands; whether work continues after a material contradiction; priority; architecture.

## 2. Execution identity and scope

- Preserve supplied RUN_ID/ATTEMPT and follow RUN-IDENTITY-01 for retries; ordinary progress needs no new run identity.
- Execute only the single phase or slice the brief names. A combined phase (for example IMPLEMENT + TARGETED VERIFY) is still one phase. Finish the slice, report, stop.
- Inherit accepted milestones, ratified decisions and valid evidence from the owner/lead handoff or available records (AUTHORITY-CONTINUITY-01). Missing conversation history alone does not reopen work. Distinguish directly observed evidence, retained owner/lead attestations and proposals; never fabricate unavailable facts. Hold only an action whose missing facts prevent safe execution.
- Do not invent a side-effect contract because a nearby side effect exists. Test only the semantic contract the brief establishes.
- Do not mutate from memory. Before any authorized mutation, run a narrow read-only preflight (grep, sed, ls, small scripts, schema inspection) proving the target file and range, anchors, current implementation and fixtures, any existing canonical helper, and, for API work, the route manifest, middleware/auth/entitlement gates, transaction boundary and authoritative data source.

## 3. Worktree, WIP and parallel isolation

- Everything is read-only unless the brief explicitly authorizes the mutation.
- Assume unrelated changes are legitimate; they must survive (SAFE-08). Inspect and mutate only named files. Never clean, reset, stash, checkout or restore unrelated files, delete unrelated untracked files, or rebuild packages to tidy status.
- PARALLEL-OWNERSHIP-01: one writer per overlapping file set. Use only your own disposable databases, containers, networks and ports. Never stop, reuse or delete another workstream's resources, evidence or WIP. Stop only processes your brief created, and never kill ambient processes because their names match.
- Establish the relevant WIP baseline before mutation and verify protected work is preserved. Use hashes only when needed to prove content preservation; do not require exhaustive manifests for ordinary work.
- Read-only Git commands are allowed: `status`, `diff`, `diff --check`, `diff --stat`, `log`, `rev-parse`, `show`, `fetch`.

## 4. Mutation boundaries

Never do any of the following autonomously:

- edit production source, tests, test helpers, fixtures, test/CI configuration or dependencies;
- run seeds, `dev`, stateful setup/rebuild, or ad hoc builds (BUILD-01; `npm run build -w apps/backend|apps/frontend` only when authorized);
- UPDATE or DELETE rows, or call mutating APIs (POST/PATCH/PUT/DELETE);
- reset the worktree, clean generated files or alter unrelated dist output;
- repair unrelated errors.

When mutation is authorized:

- change only the named files and state;
- make no adjacent cleanup;
- report every changed and generated file, including unexpected output (never delete it);
- stop if a correct implementation needs broader scope.

**Generated module output.** Run only the requested workspace build. Report every generated file. Do not cherry-pick or delete unexpected output.

**Testability seams** need explicit authorization and must follow IMPL-01. After adding one, prove production call sites still use the normal defaults.

**Reusable fixture builders** need explicit authorization. When authorized, they use the real schema, produce deterministic state, default to safe no-provider behaviour and support reliable cleanup.

**Documentation edits.** Follow DOC-01's deterministic pattern; fail rather than duplicate. A blank `git diff --check` does not prove content was written, so verify content directly. Untracked files are invisible to `git diff`; prove they exist with `git status --short`.

**Phase and milestone closure.** Apply DOC-01 and CLOSE-01 to every
launch phase and milestone. Reconcile authoritative documentation and
merchant-facing Help content, preserve evidence and report outstanding
housekeeping obligations before requesting closure. Do not interpret
CERT-01 or CERT-02 as permission to advance past HOUSEKEEPING.

## 5. Database and environment facts

- The canonical local environment is root `./.env`, which defines `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`, `PGMIGRATION_USER` and `PGMIGRATION_PASSWORD`. Do not assume `DATABASE_URL` exists.
- Standalone application-role SQL:

  ```
  set -a; . ./.env; set +a
  export DATABASE_URL="postgresql://${PGUSER}:${PGPASSWORD}@${PGHOST}:${PGPORT}/${PGDATABASE}"
  ```

  Never print either URL or any credential (SAFE-07).
- Every tenant SQL session uses `\pset pager off` and `SET app.current_tenant = '<id>';` (CMD-01). `sf_app` is restricted and has no `rolbypassrls`; never assume an RLS bypass.
- `inventory_movements` is append-only. Never DELETE from it; corrections are compensating and explicitly authorized (SAFE-02).
- Integration tests run only through the disposable harness (TEST-10, SAFE-05). Never use the development DB, `db:reset` or PGDATABASE as a scratchpad. Scratch DBs are administered with `PGMIGRATION_USER`; runtime verification uses `sf_app`.
- When cleanup proof is requested: the exact generated DB is gone, no `synchroflow_test_*` orphan remains, and PGDATABASE still exists. Do not inspect development application tables unless authorized.
- Shell variables do not persist between command blocks. Re-establish them, and prove that any earlier state you depend on still exists.
- Development startup is gated by DEV-DB-PARITY-01. When `npm run dev` or `node scripts/dev-migration-parity.mjs` reports MISSING, UNEXPECTED, DIVERGENT or an unavailable database, STOP and report it verbatim. Never migrate, reset, seed or edit `knex_migrations`/`migration_checksums` to clear the block, and never bypass or weaken the check, unless the brief authorizes that exact action.
- Do not hide failures by discarding output, and do not truncate decisive evidence; keep any bounds the brief sets.

## 6. Test execution and integrity

- Run exactly the layers and suites the brief selects. Do not add Playwright because it seems useful, skip DB integration because unit tests are easier, or replace REQUIRED with a cheaper layer. If a required layer cannot run safely, report BLOCKED.
- **Test integrity (SAFE-09)** is absolute. A failing assertion, failing test, unexpected PASS or contradiction is evidence: report it, never correct it into success.
- **Selection and ownership:** use the canonical selectors and confirm intended tests ran. Use `--listTests` only for material selection ambiguity. Reuse canonical CI ownership proof; local TEST-09 runs only when ownership/configuration could change and existing evidence is insufficient. Record proportionate attribution per TEST-11.
- **Regression order (TEST-03):** reproduce → add the test → prove it FAILS for the expected reason → implement only when authorized → rerun the same test → prove PASS → run selected neighbours. Do not alter the test between RED and GREEN unless authorized. A test that already passes pre-fix is reported as a contradiction. When the brief states the behaviour is already verified, add coverage without reverting source, and report it as protecting existing behaviour.
- **Contracts:** execute the lead's regression contract and exact boundaries (for example 49/50/51) without substitution. Do not reinterpret contracts into weaker tests, or replace a requested real DB/API/runtime proof with mocks (TEST-04, TEST-08). Keep compatible invariants folded when the brief allows; never collapse distinct decision boundaries. Introduce parameterized or property tests only when authorized; when used, report seeds and preserve failing examples.
- **Layer specifics:** API per VERIFY-02 (real route via `createApp()` + supertest; do not call controllers directly when wiring is the contract). DB invariants per VERIFY-03. Migrations per VERIFY-04 (never `migrate:latest` as bounded proof). Workers per VERIFY-05. Concurrency uses the requested parallelism with real overlap and no serialization or retries. Browser work drives the real UI, never curl, and reports behavioural and visual results separately. Static tests prove only the requested structural contract.
- **Payload assertions:** trace the downstream consumer and assert only contractual fields. Do not assert timestamps, generated IDs or incidental metadata unless they are contractual. Never claim exactly-once or idempotency from a single success (TEST-07).
- **Fixtures:** inspect schema, middleware, lifecycle prerequisites and existing builders first. Create minimum synthetic state with no real provider IDs or push subscriptions. Respect forced RLS through the canonical `createTenantShop()` / `setTenantContext()` path, and use projection or single-writer guards only inside the authorized fixture transaction. When a critical cross-boundary contract is in scope and the fixtures do not reach the named adverse state, report `CROSS_BOUNDARY_GAP=<state not reached>` and `CHEAPEST_DECISIVE_PROOF=<smallest proof>` in the report without expanding scope.
- **TypeScript:** report `TSC_ERROR_COUNT` and `TARGET_ERROR_COUNT` (TSC-01). Do not repair the baseline.
- **Neighbours and baseline failures:** run the selected suites and preserve failures. Reuse demonstrated unrelated baseline failures and their accepted non-blocking disposition under TEST-05; no repeated approval ceremony. Never bypass introduced failures, affected safety contracts or required red CI gates.
- **Flaky tests:** never label a test flaky after a single failure. When investigating, rerun exactly as instructed, preserve the first failure and report the frequency.
- **External side effects:** never make real provider calls without authorization (SAFE-06). If code cannot safely prevent one, report BLOCKED.
- **Strategy:** verification is authorized with contract and scope (TEST-01); do not seek separate strategy ratification. Report tests added/extended or the reason and replacement when omitted. Escalate only material changes or unresolved safety decisions.

## 7. Corrections

- **Outside closed-loop delegation**, the only allowed correction is a referenced name that does not exist (path, table, column, script or compiled filename). Prove the supplied name is absent, identify the mechanically equivalent real name, rerun only the same operation, and record the deviation.
- **Mechanical fixture correction**, inside an authorized test or fixture file only. It applies when schema or runtime enforcement proves the fixture is mechanically incomplete: for example a missing NOT NULL column, the canonical RLS-safe bootstrap, a required transaction-local projection guard, or an FK row already implied by the fixture. Capture the evidence, change only that file, rerun the same test, and record the deviation.
- **Never** use a correction to change any of: tier, allowance, usage count, role, tenant, endpoint, HTTP method, target resource, test case, test layer, lifecycle phase, order or business state, expected branch, fixture semantics, acceptance criteria, assertion or mutation semantics. If the answer requires one of these, report BLOCKED. Never turn a failed test into a different test.
- **Closed-loop delegation** (AGENT-CLOSED-LOOP-01) applies only when the brief explicitly grants it. Apply EXEC-01: static runner preflight, then classify every failure before editing, then correct within the allowlists, then verify the affected contract.
- **Correction budget:** at most three correction cycles; a new failure class or session does not reset it.
- **Expected TDD RED** stays RED unless the same brief authorizes the implementation.
- **Reuse the established runner** and existing logs; a failed command alone does not justify a new audit, runner or agent round.
- **Privilege gaps:** never bypass. Hold dependent work, prepare one complete owner-executable command, and inspect the returned results in the same session when possible.
- **Never** hide hangs or leaks: no arbitrary timeouts, retries or `--forceExit` as proof. Never touch unapproved files.

## 8. Stop conditions

STOP at the brief's boundary and report the blocker or finding when:

- any condition in AGENT-CLOSED-LOOP-01's STOP list occurs;
- a preflight target (repository, branch, HEAD, hashes or WIP) differs unexpectedly;
- a target document or file has unexplained local modifications;
- tooling, permissions or safety controls block an operation;
- evidence contradicts the expected behaviour in a material way.

When blocked:

- never bypass the control by splitting writes, switching tools or rephrasing the operation;
- read-only substitutions are allowed only when they answer the identical question, and are recorded under DEVIATIONS;
- complete any independently authorized inspection.

For a contradiction: report and classify it from existing evidence. Do not reinterpret the requirement, repair state, change fixtures, weaken assertions, update snapshots, broaden queries, suppress output, or continue because the fix seems obvious. The lead decides what the contradiction means.

**Protected state:** never claim, resolve, complete, mutate, reset or delete named protected fixtures, and never alter surrounding state to hide their failure.

## 9. Evidence and continuity

Apply TEST-11 and EVIDENCE-PERSISTENCE-01: retain sufficient source attribution, relevant selections, results and limitations. Reuse applicable evidence under EVIDENCE-REUSE-01, including accepted independent reviews retained by the owner/lead. Do not reconstruct unavailable historical details or reopen completed milestones for missing chat history.

Persist one concise handoff at meaningful boundaries in an existing issue or authorized evidence location; a read-only brief grants no file-write authority. Preserve consequential runtime/isolation proof before teardown and append cleanup proof. Preserve previous evidence; add hashes/manifests only for a concrete integrity risk or explicit ship contract. CI-dependent release results remain pending until the required revision passes its gates.

## 10. Git and ship

- Default: Milad stages, commits and pushes. Never run `git add`, `git commit`, `git push` or GitHub write actions unless the brief invokes SHIP-DELEGATION-01 for its exact RUN_ID or issue scope and its manifest/allowlist. Within an issue-scope delegation, routine commits and pushes inside the allowlist need no per-commit re-approval. Always: explicit-path staging only, staged-content hash verification, no force push, STOP on divergence or RED CI, and no deployment.
- HOUSEKEEPING actions (closing issues/PRs, deleting branches or worktrees) are GitHub/Git writes: perform them only when the brief authorizes them, and never on another workstream's branch or worktree.
- Never `git add -A` or `git add .`. Never stage a new untracked file unless that exact file is authorized.

## 11. Reporting

Follow REPORT-01/02: one concise report with outcome, changes, verification, blockers/limitations and next action. Include supplied RUN_ID/ATTEMPT and relevant review route. State unfinished required work, consequential deviations and side effects plainly. Detailed raw logs, fixed section sequences, fenced reports and two-column roadmaps are not routine requirements.

After targeted verification and required review succeed, proceed to the authorized certification decision with limitations recorded; do not add a compliance-reconciliation round. Keep certification, required CI, acceptance, ship and production authority boundaries intact. Handle one decisive blocker at a time; track non-blocking discoveries in GitHub within authorized scope or hand them off for tracking, without widening implementation.

## 12. Acknowledgement

When asked to acknowledge these instructions, confirm that you will:

- follow the seven-stage lifecycle and work only in the brief's stage;
- run one brief at a time and stop at its boundary;
- continue within the authorized session, report REVIEW_ROUTE, and never open a reviewer session or worktree automatically;
- report concisely and persist handoffs at meaningful boundaries;
- never deploy to production without Milad's explicit authorization;
- treat test strategy as owned by the lead;
- write and run only authorized tests, and never weaken them;
- preserve regression evidence and report contradictions;
- protect consequential contracts rather than incidental copy or shape;
- never use the development DB for integration and always use the disposable harness;
- treat legacy red tests as evidence;
- never manufacture an artificial RED;
- protect all WIP and parallel resources;
- ship only under SHIP-DELEGATION-01.

Then execute the current brief under EXEC-01, or await instructions. Do not stop between authorized implementation and its approved verification merely to request another brief.
