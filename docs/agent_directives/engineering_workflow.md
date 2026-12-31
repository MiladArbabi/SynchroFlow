# ENGINEERING WORKFLOW v5.3

- Status: **v5.3, accepted by the owner 2026-12-22; TIME-ECONOMY-01 ratified 2026-12-24; CONTEXT-ECONOMY-01 and RESOURCE-ECONOMY-01, ratified 2026-12-23, codified 2026-12-24; RUNTIME-FRESHNESS-01 ratified 2026-12-25.** Previous baseline: v5.2 (2026-12-04) and its dated owner amendments. Earlier history is in Git.
- Repository: SynchroFlow. Mode: solo developer, one integration branch, PR-based releases (SOLO-MAIN-01).
- Companions: [agent operating instructions](agent_operation_guidelines.md) (how an agent executes), [product design principles](product_design_principles.md) (product and UX criteria), [CI/CD decision contract](../blueprints/ci_cd_decision_contract.md) (CI architecture and release verification).
- Operating principle: strongest evidence with the least coordination overhead.

## 0. Conventions

- **MUST** — mandatory; violation invalidates the affected evidence or action.
- **MUST NOT** — prohibited.
- **SHOULD** — default; deviation requires a stated reason.
- **MAY** — permitted, not required.
- **STOP** — halt the affected action, preserve state and report; continuing requires a lead or owner decision.
- Rule identifiers (`XXX-NN`) are stable. Each rule has one authoritative home; other text cites it by ID (DOC-01).
- This document governs. Companions MUST NOT contradict it; on conflict, this document wins and the conflict is reported.
- **Load progressively.** Sections 0–2 are mandatory for every task. Load the other rules by phase and domain, using the table in the agent operating instructions. A rule that was not loaded still binds.
- Rules apply prospectively. Existing certification stays valid where EVIDENCE-REUSE-01 is satisfied; a documentation-only change never restarts certified implementation or PostgreSQL verification.

## 1. Authority, roles and decision ownership

### ROLE-01 — Owner (Milad)

Milad is the decision maker and code approver. Milad:

- authorizes contract, scope and verification strategy together; approves material workshop, architecture and UX decisions (including wireframes); previously ratified decisions are not resubmitted without a material change;
- approves HIGH-risk certification and movement to the next issue (REPEAT);
- explicitly authorizes every production deployment and production migration;
- restricts agent use and concurrent worktrees; those restrictions bind every lead and agent;
- performs or supervises live browser verification by default;
- owns staging, commit, push, merge and deployment; only staging/commit/push MAY be delegated, and only under SHIP-DELEGATION-01;
- MAY run any terminal command, and MAY delegate bounded command, verification and documentation execution within explicit permissions.

### ROLE-02 — Engineering lead (ChatGPT or Claude reasoning role)

The lead owns: issue framing; audit strategy; architecture, product and UX reasoning; implementation scope; acceptance criteria; risk tier; test strategy, test-layer and neighbour selection; regression contract; judging evidence; deciding whether another audit, workshop or review is needed; phase transitions; certification recommendations; and writing exact commands and briefs.

The lead MUST NOT invent command results, treat intended behaviour as observed, claim a guarantee stronger than the evidence, or silently expand scope.

### ROLE-03 — Execution agent

The agent completes one bounded brief autonomously within its authority (EXEC-01). It does not decide architecture, UX, business behaviour, scope, test strategy, risk tier, remediation direction or phase transitions beyond the brief. Its execution contract is `agent_operation_guidelines.md`.

### ROLE-04 — Decision boundary

- A passing test, a GREEN report or a RUN_ID never authorizes commit, push, deployment, a phase transition or the next issue.
- Owner execution of a command does not transfer owner decisions to the executor.
- When a decision belongs to the lead or owner and is unresolved, the executor STOPs.

## 2. Non-negotiable safety invariants

These invariants apply at every risk tier and are never relaxed by evidence reuse, delegation, gate economy or deadline pressure. Reuse changes the route to a proof, never the proof required.

- **SAFE-01 Tenant isolation and authorization.** Never bypass tenant context, RLS, authorization or entitlement checks. Application behaviour runs as the restricted application role (`sf_app`, non-superuser, no `BYPASSRLS`). Never disable RLS or guards globally, and never use migration-role access for behaviour expected to run as the application role.
- **SAFE-02 Inventory and financial truth.** `inventory_movements` is append-only: compensate, never UPDATE or DELETE. Never mutate primary business data without explicit authorization of the exact mutation. Inventory, billing and money effects require post-state proof (VERIFY-03).
- **SAFE-02-PRIVACY-1076 — Owner-ratified scoped exception (2026-12-12).** For GitHub #1076 mandatory Shopify privacy processing only, verified customer redaction may sanitize identifying immutable event payloads, and verified shop erasure may delete the target shop's append-only ledger rows. The exception applies for the life of this privacy functionality and does not authorize ordinary operational mutation, cross-tenant access, unrestricted DELETE grants, disabling RLS, using migration credentials at runtime, or deleting data from a newer installation epoch. Preserve minimal non-identifying audit evidence and prove the exact tenant, request and deletion post-state with the restricted runtime role. The exception is not a general offboarding or inventory-repair permission.
- **SAFE-03 Transactions and concurrency.** Never claim atomicity, idempotency, replay, retry, exactly-once or concurrency safety unless the guaranteeing mechanism is identified and tested (TEST-07). Concurrency proof preserves real overlap.
- **SAFE-04 Migrations.** Migration history is never rewritten. Migration proof follows VERIFY-04. Production migrations are owner-controlled and never delegated.
- **SAFE-05 Disposable integration databases.** The normal development database is never an automated integration scratchpad. Integration runs use the canonical disposable harness (TEST-10) with separated migration and runtime roles and proven cleanup.
- **SAFE-06 External side effects.** Without explicit authorization, never charge Stripe, create Stripe/Shopify billing events, mutate production Shopify stores, send real email/push/Slack messages, register real webhooks or trigger external fulfillment. Never call a live provider merely to prove an internal state-machine contract.
- **SAFE-07 Secrets.** Never print, log or persist secrets, connection URLs with credentials, or plaintext tokens.
- **SAFE-08 WIP ownership.** Never clean, reset, stash, checkout, restore, overwrite or delete unrelated tracked or untracked work. A dirty worktree is not a defect. PARALLEL-OWNERSHIP-01 applies.
- **SAFE-09 Test integrity.** Never weaken, skip, delete or comment out assertions; use `.skip`/`.only`; mark failures expected; add retries or arbitrary timeouts to hide instability; update snapshots or golden files because they differ; swallow errors; mock the code under test; or manufacture RED by reverting verified behaviour.
- **SAFE-10 Evidence honesty.** Never invent results, approvals, provenance, artifacts or completed verification. Unpersisted evidence is reported as `EVIDENCE_NOT_PERSISTED`.
- **SAFE-11 Ship control.** Explicit-path staging only; never `git add -A` or `git add .`; no force push; push proof per SHIP-04; deployment and production mutation are owner-controlled.
- **SAFE-12 Production data.** Production SQL is read-only before any repair; repairs are narrow, tenant-scoped, fail-closed, authorized and post-verified (SHIP-07).

### PARALLEL-OWNERSHIP-01 — Safe parallel work

- Run independent work in parallel when it shortens delivery: read-only analysis always, and mutation only with disjoint, explicitly owned file sets and isolated runtime resources (separate disposable databases, containers and ports).
- At most one active writer owns a file set in a shared worktree. Never overwrite another workstream's WIP, evidence or runtime resources.
- Keep dependent steps sequential. Parallel work never weakens real-overlap concurrency proof (SAFE-03) and grants no permission to create agents or worktrees (ROLE-01).

## 3. Risk classification

### RISK-TIER-01 — One tier per issue

At intake the lead MUST select exactly one tier with a one-line justification.

| Tier | Scope | Gates |
|---|---|---|
| LOW | isolated, reversible, low-consequence | IMPLEMENT → TARGETED VERIFY → SHIP |
| MEDIUM | ordinary application, business-logic or API change | EXISTING CONTRACT or FOCUSED AUDIT → IMPLEMENT + TARGETED VERIFY → SHIP |
| HIGH | authentication, authorization, tenant isolation, credential security, payments, inventory truth, data migrations, concurrency, or any consequential irreversible change | CONTRACT → IMPLEMENT + TARGETED VERIFY → RISK-BASED REVIEW → CERTIFY → SHIP |

Every tier runs inside the seven-stage lifecycle (LIFECYCLE-01); the tier only sets how deep each stage goes. CONTRACT/AUDIT gates belong to AUDIT and WORKSHOP; RISK-BASED REVIEW and CERTIFY belong to REVIEW/VERIFY (CERTIFY is its recorded outcome, not a separate stage); SHIP belongs to RELEASE.

Selection rules:

- Use the LOWEST tier supported by actual consequence, reversibility and uncertainty.
- An issue touching any HIGH category is HIGH unless the lead records why that category is not materially affected.
- Escalate as soon as evidence reveals higher risk. Never downgrade to save time; a downgrade requires new evidence and an explicit lead decision.
- An unclassified issue has no ratified roadmap.
- Every tier retains section 2, the main-sync gate (FLOW-01), an explicit test strategy (TEST-01), ship-lineage verification (SHIP-03) and the ownership rules in section 1.

### Gate definitions

- **CONTRACT** — an approved security/business contract (ISSUE-CONTRACT-01). It MAY be inherited unchanged.
- **EXISTING CONTRACT** — an approved contract, invariant set or certified audit that already satisfies the audit exit condition (FLOW-03); cite it instead of re-auditing.
- **IMPLEMENT + TARGETED VERIFY** — one brief covering implementation and its targeted verification, delegated under AGENT-CLOSED-LOOP-01.
- **RISK-BASED REVIEW** — REVIEW-01, conducted on the route selected under REVIEW-ROUTE-01.
- **CERTIFY** — CERT-01.
- **SHIP** — SHIP-01 through SHIP-04 (with SHIP-DELEGATION-01 when delegated), DOC-01's documentation decision, DEPLOY-01, and production certification at the selected level (CERT-02).

### GATE-ECONOMY-01 — A gate must earn its cost

A separate gate, round or approval is justified only when it establishes a material missing contract, security boundary, irreversible operation or necessary evidence. By default there is no:

- audit when the contract is already known, or workshop unless FLOW-05 selects one;
- standalone round for trivial findings, or separate implementation and verification rounds when one brief can safely do both;
- arbitrary slicing of related changes;
- full-repository suite after each correction;
- repeated verification, review or certification of an unchanged contract;
- new chat, session or worktree for a correction or for verification (REVIEW-ROUTE-01);
- repeated owner approval inside an authorized scope;
- documentation-only ship when the update can ride with the next authorized ship.

## 4. Lifecycle, execution flow and conditional gates

### LIFECYCLE-01 — Seven-stage engineering lifecycle

Every issue moves through one lifecycle:

**AUDIT → WORKSHOP → IMPLEMENT → REVIEW/VERIFY → RELEASE → HOUSEKEEPING → REPEAT**

| Stage | Purpose | Work | Exit |
|---|---|---|---|
| 1. AUDIT | Understand the problem | Examine relevant code and behaviour; identify root cause, risks and dependencies; set a bounded scope; reuse existing evidence (FLOW-03, FLOW-04) | Problem and scope understood |
| 2. WORKSHOP | Decide how to solve it | Evaluate feasible solutions; choose the simplest safe approach; set acceptance criteria; get owner decisions for material architecture or scope changes. Proportional to complexity; MAY be a one-line SKIP (FLOW-05) | Solution and implementation boundaries set |
| 3. IMPLEMENT | Build the agreed solution | Scoped changes; targeted tests; necessary technical docs; no unrelated refactoring (IMPL-01, TEST-01) | Implementation complete with relevant local evidence |
| 4. REVIEW/VERIFY | Prove it is correct | One risk-based review; relevant automated verification; security, tenant isolation, inventory correctness and regression safety where applicable; resolve genuine blockers; reuse valid evidence (VERIFY-01, REVIEW-01). Evidence verified independently; separate independent review where REVIEW-01 requires it | Required checks pass; no unresolved release blockers |
| 5. RELEASE | Deliver safely | Integrate the intended changes; verify the final release SHA and required gates; rehearse migrations when relevant; get production deployment authorization; deploy; verify production (SHIP-01–04, DEPLOY-01, CERT-02) | Intended changes released and production verification successful |
| 6. HOUSEKEEPING | Close properly | Update docs and roadmap status; record decisions and final evidence; close completed issues/PRs; clean up completed branches when safe; record genuinely necessary follow-ups (DOC-01, CLOSE-01). Not another certification pass | Issue closed; no unresolved work hidden behind a Done label |
| 7. REPEAT | Move on | Select the next bounded scope from the project roadmap and begin its AUDIT; never restart completed work | Next issue's AUDIT started |

- CI selection at REVIEW/VERIFY and exact-SHA certification at RELEASE follow the CI/CD decision contract; it adds no approval stage.
- **Certification is the recorded outcome of a successful REVIEW/VERIFY, not an additional stage** (CERT-01).
- Committed or merged is not finished: an issue is finished only after RELEASE, unless it is explicitly designated a non-release milestone (CLOSE-01).
- A failure returns only to the earliest stage it actually invalidates (for example a test failure returns to IMPLEMENT, a disproved root cause to AUDIT), never automatically to the beginning (EXEC-01).
- The gate inventory below is the detailed control inside these stages; the stage names are the shared vocabulary for reports and roadmaps (REPORT-02).

**Materiality test (owner-ratified 2026-12-22).** Before every new run, ask: *does leaving this unresolved materially threaten security, inventory truth, financial integrity, Shopify compliance or a critical merchant workflow?* Classify the run REQUIRED or NOT REQUIRED and state whether it blocks Shopify App Review. The owner makes the final decision; a run already inside an authorized scope needs no new approval (EXEC-01). Log non-blocking findings in GitHub and defer them. The test never waives section 2 or a mandatory gate.

### SIMPLIFY-01 — Process overhead rules

1. **One issue at a time.** Prioritize Shopify App Review requirements and safe merchant functionality within owner-approved scope (FLOW-02, IMPL-01).
2. **Risk-based verification.** Address concrete risk with the shortest sufficient proof (TEST-01, TEST-12); process completeness alone does not justify a check.
3. **Reuse before creation.** Evidence under EVIDENCE-REUSE-01, everything else under INFRA-REUSE-01.
4. **No unnecessary approval loops.** Authorized work runs to completion (EXEC-01).
5. **Safety gates stay.** Section 2, migrations (VERIFY-04) and production deployment (DEPLOY-01) are never simplified away.
6. **One blocker at a time.** Resolve the decisive blocker before expanding investigation. Record non-blocking discoveries in GitHub within authorized tracking scope, or hand them off for tracking; never expand or delay active work for them.
7. **Minimum viable complexity.** Start from the simplest safe merchant outcome. Establish why each added dependency, abstraction, restriction or confirmation is necessary before adding it.
8. **Complete the interaction before implementation.** For material UX changes, settle the primary interaction, essential states, recovery, closure and operational visibility within FLOW-05. Do not defer ratified requirements merely to fragment implementation.
9. **Consolidate execution.** Minimize elapsed time, token use, agent rounds, manual exchanges and database provisioning. Prefer one coherent implementation and verification loop and one browser acceptance.
10. **Factual execution.** Ground manual acceptance instructions in actual environment data, eligible records and implemented behaviour.

These rules add no gate, artifact, approval round or certification phase.

### Gate inventory

The flow below is the complete gate inventory, grouped by lifecycle stage. The risk tier selects which gates run. It is an internal control, not the displayed roadmap (REPORT-02).

```
AUDIT          FLOW-01 MAIN SYNC → FLOW-02 INTAKE → FLOW-03 AUDIT [if no existing contract]
               → FLOW-04 INHERITANCE [if an existing family is touched]
WORKSHOP       FLOW-05 WORKSHOP [per WORKSHOP_DECISION] + scope/TEST-01 authorization
IMPLEMENT      IMPLEMENT + TARGETED VERIFY → correction loop [if needed]
REVIEW/VERIFY  neighbour regression → live/DB/runtime verify [if selected]
               → REVIEW-01 on the REVIEW-ROUTE-01 route → CERT-01 recorded [HIGH]
RELEASE        SHIP (DOC-01 doc decision, ship-lineage, commit, push)
               → release PR → merge → exact-SHA certification → deploy [owner-authorized]
               → production certification
HOUSEKEEPING   roadmap/status and evidence records → CLOSE-01
REPEAT         next issue → FLOW-01
```

### FLOW-01 — Main sync and cleanliness

Before starting an issue:

```
BRANCH=main or the active integration branch (SOLO-MAIN-01)
HEAD contains origin/main
UNMERGED_FILES=0
UNEXPLAINED_DIRTY_FILES=0
CURRENT_ISSUE=NONE
```

- When the worktree is dirty: classify every dirty file, identify its owning issue or process, then finish, intentionally preserve or intentionally revert it. Do not begin the next issue until state is understood.
- Dirty forward sync: fetch; prove whether the local branch diverged; inventory tracked and untracked WIP; compare WIP paths with incoming paths; require zero unexplained non-generated overlap; preserve pre-sync manifests; remove only disposable generated artifacts that block the fast-forward; fast-forward only, or merge origin/main into the integration branch when it has its own commits; prove HEAD contains origin/main and that WIP manifests are unchanged.
- Do not create a worktree merely to escape understood dirty state.
- Establish this baseline once per stable work period; recheck relevant collisions only when state changes.

### SOLO-MAIN-01 — One integration branch, PR-based release

- **`main` is the release line.** Changes reach it only through a pull request. Direct pushes to `main` need a recorded EXCEPT-01 decision.
- **One active integration branch** per release starts from `origin/main` and collects that release's issues as commits. By default there is no branch, worktree or PR per issue.
- An additional branch or worktree is allowed only for actual parallel development, a risky multi-day experiment, an external reviewer, a provider or migration process that requires it, or Milad's choice. Record the reason first; size alone is not one.
- **Release integration:**
  1. Bring the integration branch up to date with `origin/main` and open the release PR.
  2. Required PR checks and any required independent review (REVIEW-01) pass. This is development evidence, not release certification.
  3. Milad authorizes the merge.
  4. Comprehensive certification runs on the exact resulting `main` commit. A merge creates a new SHA, so PR results never certify it.
  5. Milad authorizes deployment of that SHA. Hold other merges until it deploys; a new `main` commit needs its own certification.

### FLOW-02 — Intake

State the issue ID, a plain-language problem (what the user expects, what happens, why it matters, what must stay unchanged), the risk tier (RISK-TIER-01), verification approach and current issue position; reference an existing approved roadmap when relevant (REPORT-02). Run a small environment preflight (ENV-01) when verification will follow. Work discovered outside the issue goes to an existing or new bounded issue; it never drifts the active issue.

Record one workshop decision inline, with a one-line reason, using the FLOW-05 selection rule:

```
WORKSHOP_DECISION=RUN_FRONTEND | RUN_BACKEND | RUN_COMBINED | SKIP
WORKSHOP_REASON=<one line>
```

This is a lead decision made at intake, not a separate approval gate. It MAY be revised when audit evidence changes the picture.

### FLOW-03 — Audit (conditional)

Runs only when no existing contract answers the exit condition.

- Levels: RECON (GitHub reconnaissance plus a few local probes); FOCUSED (default: reconnaissance, local source confirmation and targeted executable evidence); DEEP (add an agent only for many cross-file dependencies, unfamiliar domains, concurrency/idempotency or broad architectural impact).
- Principles: reproduce the defect or requirement; re-audit inherited claims before spending implementation effort; withdrawal is a valid result; audit hypotheses as aggressively as claims; identify what the change could accidentally break; stop once the next decision is supported.
- HTTP: confirm route registration, middleware and handler; exercise the endpoint with a real token where practical; record status and relevant body.
- Reopen an audit only for material missing facts. An execution failure is handled by EXEC-01, not by a new audit.
- **Exit condition:** the lead can state current behaviour, root cause or structural explanation, affected surfaces, regression surface, stable invariant and remaining uncertainty.

### FLOW-04 — Contract inheritance and precedent (CONTRACT-INHERITANCE-01, PRECEDENT-REUSE-01)

Runs when the work touches an existing product family, UX family, lifecycle, navigation pattern, shared component or workflow. Before production mutation, identify the canonical owner, read the applicable playbooks and blueprints, find sibling flows that solved the same class of problem, and enumerate inherited invariants. Examples: first paint, transitions, error and fail-open behaviour, deep links, reload and restoration, authorization, responsive sizing, overflow, accessibility, mutation boundaries, close/back semantics.

Output:

```
CANONICAL_PRECEDENT=<component/flow/NONE>
APPLICABLE_DOCS=<playbooks/blueprints>
INHERITED_INVARIANTS=<decisive rules>
NEW_DECISIONS=<issue-specific only>
RED_CONTRACT=<tests required before implementation>
```

- When the same failure class is already solved, reuse that solution; a new mechanism requires evidence that the precedent does not apply.
- Acceptance criteria and regression contracts include inherited invariants, not only the new happy path.
- If later verification discovers a rule this gate should have found, that is a workflow miss: correct the governing doc, strengthen the executable contract, then fix the implementation.
- Inherit first, implement second, verify third.

### FLOW-05 — Workshop (conditional, merchant-value driven)

**Product design authority.** For product workshops, material workflow and UX decisions, acceptance criteria and relevant verification, read and apply the [product design principles](product_design_principles.md), including owner approval for any merchant-facing restriction. Record the evaluation in the existing workshop decision and carry its criteria into the approved verification scope; this adds no separate gate and does not reopen certified modules.

**Selection.** RUN a workshop when either of these holds:

1. Material decisions remain unresolved: behaviour, architecture, data-flow or transaction boundaries change; UX changes materially; multiple valid patterns exist; domains are being combined; the simple fix creates debt; testing needs a new architectural seam; or Milad asks for one.
2. There is a credible opportunity to materially improve merchant operational outcomes that no existing approved solution or precedent (FLOW-04) adequately resolves.

SKIP when:

- an approved precedent already solves the problem;
- the change is straightforward and bounded;
- no material UX, product or architectural decision remains; or
- further exploration would not meaningfully improve the outcome.

Never run a workshop solely for procedural compliance.

**Merchant lens.** Judge merchant value against LaSyncro's target merchants:

- Shopify-first, running their own warehouse or stockroom.
- Core ICP: roughly $500K–$10M revenue, about 2–10 operators and 20–200 daily orders.
- Broader segment: roughly $100K–$20M revenue and about 1–10 warehouse operators.
- Common conditions: high SKU complexity, fragmented data, disconnected systems, spreadsheet dependency and operational firefighting.

These are context for judgement, not eligibility criteria.

**Types:**

- **FRONTEND** — user journeys, task efficiency, information hierarchy, interaction design, responsiveness, accessibility and exception handling.
- **BACKEND** — data ownership, integration boundaries, inventory truth, lifecycle rules, transaction integrity, automation, synchronization and reliability.
- **COMBINED** — end-to-end merchant workflows spanning frontend interaction and backend behaviour.

**Outcome.** A workshop ends with one concise decision covering:

- the merchant problem and current friction;
- the relevant evidence and assumptions, labelled as such;
- viable solutions and their trade-offs;
- the recommended solution;
- the expected operational improvement (qualitative unless backed by evidence; never invent quantified benefits);
- affected frontend and backend contracts;
- acceptance criteria;
- risks and non-goals;
- Milad's approval of the material decisions.

Rules:

- The decision MAY live inline in the issue contract (ISSUE-CONTRACT-01). Trivial decisions need no separate workshop document.
- A workshop adds no certification or verification gate.
- The workshop outputs the stable invariants that feed TEST-01.
- For an inconsistent UI element, find the canonical implementation and reuse its typography, spacing, tokens, icons, alignment, borders, hover state and interaction instead of approximating them.
- Material UI restructuring follows workshop → wireframe → Milad approval → implement. Tiny approved copy or style corrections need only a narrow factual preflight.
- Never implement in the same response as the audit or workshop that established a material design decision.

### ENV-01 — Environment preflight

Once per issue, before expensive verification, establish where relevant: repository root, branch, HEAD, origin/main relationship, status, root and touched-workspace dependency resolution, `.env` presence (without printing secrets), database reachability and migration level. Do not reinstall dependencies or build automatically. Do not mutate the environment until a missing prerequisite is proven. A failure caused by a missing dependency is an environment failure, not a code failure.

### DEV-DB-PARITY-01 — Development startup requires migration parity

Local development MUST NOT run against a database whose migration ledger differs from the checked-out migrations.

- Root `npm run dev` runs `npm run dev:parity` (`scripts/dev-migration-parity.mjs`) first, before `dev:prepare` and before any concurrent frontend/backend process; a failure exits nonzero and nothing starts. Direct backend startup (`npm run dev-backend` / `scripts/dev-backend-entry.mjs`) repeats the same check after database TCP readiness and before compiling or starting the API or worker. It compares `apps/backend/migrations/*.ts` (as Knex `.js` ledger names) with `public.knex_migrations` and blocks startup (exit 1) on any MISSING (unapplied, newer than the newest applied), UNEXPECTED (applied but absent from the checkout) or DIVERGENT (older gap, duplicate or out-of-order) migration, or when the database cannot be reached or read.
- The check is read-only: it connects as the restricted application role (`PGUSER`) with `default_transaction_read_only=on`, reads inside `BEGIN READ ONLY … ROLLBACK`, and never prints credentials. It MUST NEVER migrate, reset, seed or modify the database; resolving a block is a deliberate human action (`npm run migrate --workspace ./apps/backend` for MISSING; matching code or an intentional dev-DB rebuild for UNEXPECTED/DIVERGENT, never ledger edits).
- Standalone: `node scripts/dev-migration-parity.mjs` (exit 0 PASS, 1 parity failure, 2 database unavailable). It MAY serve as the ENV-01 migration-level probe.
- Scope: development only. Production (`npm start`), CI and the disposable integration harness (TEST-10) do not load it. There is no bypass flag; adding one, or weakening the check, requires an owner decision (EXCEPT-01).
- Regression contract: `tests/contract/env-db-parity-01.test.mjs`, run in `test:contract` through `tests/contract/env-db-parity-01.contract.test.ts`.

### RUNTIME-FRESHNESS-01 — Live acceptance runs the current code

Live acceptance MUST NOT start or continue on a local runtime that differs from the worktree under acceptance, uncommitted changes included.

- **Check.** `~/.lasyncro/l2-acceptance/l2ctl.sh verify` runs `scripts/acceptance-runtime-freshness.mjs`. `start local` runs it before and after starting, and `oauth` before a sign-in. It blocks (exit 1) on a wrong worktree, port, process, role or database; a backend or shared-package build that differs from its source; a process older than its build or settings; a migration or checksum mismatch; or an unhealthy runtime. A check that cannot finish also blocks (exit 2).
- **Evidence.** Live acceptance MUST cite a PASS for the code it accepts: branch, HEAD, source fingerprint, migration level and time, from the evidence file the check writes. Without it, the result is not acceptance evidence.
- **Recheck** after every implementation correction, rebuild, migration, restart or branch change, before acceptance continues. Repeat only the live checks the change affects (EVIDENCE-REUSE-01).
- **Read-only.** The check never builds, migrates, restarts or repairs, and never targets production. It names the fix; applying it is a deliberate action that needs its normal authorization.
- **Scope:** the local acceptance environment. Automated tests, CI and production evidence do not depend on it. There is no bypass flag; adding one, or weakening the check, requires an owner decision (EXCEPT-01).
- **Regression contract:** `tests/contract/runtime-freshness-01.test.mjs`, run in `test:contract`.

## 5. Execution routing

### TERMINAL-ROUTING-01 — Cheapest reliable route

- Terminal-derived evidence establishes Git/WIP truth, environment state, command results, tests, database proofs and ship lineage. The owner or a permitted agent MAY execute approved commands; the terminal is an evidence channel, not an exclusive executor.
- Agents handle bounded reasoning, implementation, approved corrections and verification within their brief and actual permissions.
- Simple deterministic commands need no separate agent round. Unavailable privileges require one bounded owner step (EXEC-01), not a transfer of the whole task.

### ROUTE-01 — Discovery versus proof

- GitHub reconnaissance SHOULD be used first to locate code, contracts, issues and lineage. It is reconnaissance, not proof of dirty-worktree contents, local migrations, database state, runtime behaviour, generated artifacts, staged contents or test results. Consequential findings MUST be confirmed locally before mutation.
- For consequential behaviour, SHOULD combine two evidence classes: static/structural and executable/runtime (for example route source plus curl, service logic plus test, migration plus SQL).

### ROUTE-02 — When to use an agent

Use an agent only when its leverage exceeds the coordination cost: multi-file implementation, complex fixtures, tracing across many files or domains, non-trivial refactors, migration/worker/concurrency analysis, or when reconnaissance plus roughly 2–5 targeted probes cannot answer the question. Agents are precision multipliers, not default scanners. Brief them with the established files, invariants and open questions. Within an authorized scope, implementation, corrections, tests and self-review continue in the same session; a separate session is opened only for a selected independent review route (REVIEW-ROUTE-01).

### ROUTE-03 — Prompt and brief format

Every prompt is minimal and self-contained: it carries what the executor cannot find in the repository, cites rules and prior decisions by ID or path instead of repeating them, and uses one complete brief per bounded task.

```
RECOMMENDED: <model> / <thinking> / <window: this session or a new one> / <time budget: target/hard limit> — <one-line reason> (COST-01, TIME-ECONOMY-01; stated before the prompt)
BASELINE: <worktree, branch, revision, WIP to preserve>
CONTEXT: <only facts the task needs, with references>
OBJECTIVE: <one outcome>
EXECUTION: <steps or decisive questions; acceptance and verification criteria>
BOUNDARIES: <authorized mutations, exclusions, stop conditions>
COMPLETION: <evidence and report expected>
```

Add RISK, RUN_ID and ATTEMPT when the issue carries them (RISK-TIER-01, RUN-IDENTITY-01). Omit an empty field. A closed-loop brief also states the AGENT-CLOSED-LOOP-01 prerequisites.

### ROUTE-04 — Live browser

- Milad is the default executor, guided by the lead. Prefer manual browser verification when it supplies the required proof; automate when the selected contract requires repeatable interaction, interception or measured overlap. A browser agent MAY prove mechanics when delegated; it never replaces Milad's product/UX approval.
- For visual-only acceptance, reuse the already-running localhost and capture screenshots. Do not create accounts, seed fixtures or start runtimes to reproduce a visual state that is already available.
- Escalate to a dedicated runtime only to prove or safely reach auth/role/tenant gating, state transitions, persistence, backend integration, destructive mutations, isolation from parallel work, or an otherwise unreachable state.
- Screenshots are visual evidence, not behavioural proof. Behavioural PASS and visual PASS are separate; neither overrides a FAIL in the other.

### CMD-01 — Command safety

- Long or noisy output MAY go to a temporary log; surface only exit status, totals, failing names, the decisive error and invariant evidence. Avoid full Jest output, route manifests, large diffs and full-file dumps.
- Never provide diagnostic commands that terminate the owner's interactive shell; use conditional PASS/FAILED output. A child process MAY fail closed.
- Command blocks must stay copy/paste safe with embedded heredocs.
- SQL is supplied in heredoc form with `\pset pager off`, tenant context when required (`SET app.current_tenant = '<id>'`) and `\q`; mutations add `\set ON_ERROR_STOP on`. Never rely on an interactive psql session.
- Shell facts: `rg` may be unavailable; use grep/sed/ls/find; quote globs (`--include='*.ts'`); zsh expands unquoted globs.

## 6. Contracts, authority and bounded implementation

### ISSUE-CONTRACT-01 — Persistent issue contract

Substantial issues keep one concise contract (GitHub issue or repository document) recording scope, material decisions, invariants, acceptance criteria, verification approach, exclusions, risk tier and open decisions. Authorize the contract, scope and verification strategy together; TEST-01 has no separate approval ceremony. Briefs cite the existing decision instead of repeating history. Lead-approved adjustments inside authorized scope need no renewed owner approval; material scope or safety changes require it. Trivial tasks may keep the contract inline.

### AUTHORITY-CONTINUITY-01 — Synchronize with authority, inherit completed work

- **Mandatory synchronization.** Before starting or resuming work, and before writing a brief, read the current agent operating instructions, the workflow rules that apply and the active checkpoint from the working checkout. Never rely on remembered, summarized or pasted copies. Re-read after the instructions change, after context is lost, or when a brief conflicts with them. Report a conflict; never choose silently.
- **Inheritance.** Accepted milestones, ratified decisions and valid evidence carry forward from the handoff or accessible records. Missing conversation history alone does not reopen work, invalidate independence or require evidence reconstruction.
- **Handoff.** At a meaningful boundary (session transfer, accepted milestone, unresolved blocker), keep one concise handoff in an existing issue or authorized record: approved scope, completed outcome, revision and evidence, known limits, blocker and next action. A read-only brief grants no file-write authority; put the handoff in the report.
- Distinguish owner/lead attestations, directly observed facts and proposals. Resolve a missing fact only when it prevents safe execution or a consequential claim; hold only the affected action.
- Refer to authority by identity and location. Require checksums or manifests only for a concrete integrity or lineage risk, or an explicit ship contract.

### RUN-IDENTITY-01 — Execution identity

Preserve the supplied RUN_ID and ATTEMPT in briefs, reports and handoffs. Use an issue reference for ordinary work without a supplied run identity; do not create an administrative run solely to report progress.

- Never reuse a completed RUN_ID. Keep the same ID across retries and corrections, incrementing ATTEMPT for each execution retry. Use a new ID for a new phase.
- Evidence records RUN_ID, ATTEMPT and parent RUN_ID where applicable.
- Identity never implies authorization.

### IMPL-01 — Implementation scope

Every implementation brief states: files and tests allowed to mutate, state that must not mutate, behaviour that must remain unchanged, the exact outcome, and the regression contract.

- Slice only at real dependency, risk or release boundaries; one brief MAY implement and verify a slice. Do not create a separate later testing sprint.
- **Correct root causes.** Establish why the defect happened and fix it there, including sibling paths with the same cause inside scope. A symptom-only mitigation needs a recorded reason and a tracked follow-up.
- **Stay backward compatible.** Preserve existing contracts, stored data, deep links and clients unless the approved scope changes them; a breaking change needs an approved transition path.
- Do not combine unrelated fixes. Classify an unrelated defect and route it to a separate issue unless it is a proven blocker.
- Do not re-audit facts established minutes earlier unless state changed.
- Prefer precise, deterministic edits over whole-file rewrites.
- A testability seam is allowed only when explicitly authorized and only when it improves production architecture. No test-only production behaviour, hidden environment bypass, disable-security flag or unapproved provider host override. Production defaults remain unchanged and are proven.

### BUILD-01 — Builds fail closed

- No ad hoc application or module build without explicit authorization for that verification boundary; one authorization never becomes standing permission.
- A canonical command that owns prerequisite generation (`npm test`, `npm run test:foundation`, `npm run dev`) also authorizes its declared `build:deps`.
- `tsc --noEmit` is not a build.
- `modules/*/dist` and `packages/*/dist` are generated-only and ignored, and are never staged. Required invariant: `TRACKED_WORKSPACE_DIST=0`, enforced by `npm run check:generated-artifacts`.
- Any other version-controlled generated class follows its owning policy; report every generated file and stage only the complete intended set.

### BUILD-02 — Verification-cost routing

Match verification to the changed boundary:

- `packages/*` or `modules/*` → build the touched workspace; build dependants only when the public surface changes.
- `apps/backend/*` → targeted unit, integration, DB and runtime tests; the full backend build only for build-config, package-boundary, bootstrap or dependency risk.
- `apps/frontend/*` → targeted tests plus localhost/browser verification; the full production build only for bundling, routing-integration or dependency risk.
- Root or shared configuration → broaden only to the affected dependency graph.

Full monorepo builds are exceptional evidence. After a forward-sync, verify only the incoming delta plus the current issue. CI/deploy MAY supply final full-build evidence but never replaces targeted pre-push behavioural verification.

### TSC-01 — TypeScript baseline

Capture a baseline once per issue, or when environment or build state changes. Report `TSC_ERROR_COUNT=<total>` and `TARGET_ERROR_COUNT=<touched surface>`. Pre-existing unrelated errors are not current failures; `TARGET_ERROR_COUNT > 0` is a failure.

## 7. Testing, evidence reuse and regression selection

### TEST-01 — Verification within scope authorization

The contract or brief includes the verification approach as part of the same authorization: concrete risks and acceptance criteria, the shortest sufficient targeted checks, relevant neighbours, evidence to reuse, material exclusions and the production acceptance level (CERT-02). No separate TEST-01 approval, layer checklist ceremony or retrospective strategy ratification is required. Previously ratified choices carry forward; escalate only a material change or unresolved safety decision.

Select applicable layers using TEST-02; explain only consequential omissions or deferrals. Prioritize permanent automation for authorization, tenant isolation, inventory truth, financial integrity, replay and concurrency. Keep required CI and real DB/migration proofs. A passing cheaper layer does not replace a required safety proof.

Record whether tests were added, extended or omitted; when omitted, give the reason and sufficient replacement evidence. Tests ship with the behaviour they protect. Verification must resolve the named risk, not generate paperwork.

### TEST-02 — Default layer selection

| Change | Default protection |
|---|---|
| Pure calculation or business rule | Unit |
| HTTP route, middleware or controller | API integration (`createApp()` + supertest when process startup is not the contract) |
| Transaction, RLS, counters, inventory, alerts | Real PostgreSQL integration |
| Migration, schema or DB function | Scratch migration (VERIFY-04) |
| Worker, retry or outbox | Worker integration |
| Concurrency or atomic claim | Concurrent integration |
| Important frontend interaction | Playwright or live browser, depending on wiring risk |
| Pure visual or copy correction | Live browser; automation usually skipped |
| Canonical architectural rule | Architecture/static contract |
| Previously working behaviour broke | Regression test strongly expected |
| Docs-only change | Automated tests normally skipped |

Use the cheapest layer that proves the invariant; add higher integration only when wiring is materially risky. For a consequential merchant journey that crosses services, authority boundaries or lifecycle states, identify the entry point, the consequential adverse transition (for example, credential expiry before reinstall), the required recovery or invariant, and the cheapest decisive verification. Reuse existing coverage; this does not require a full state matrix, tests at every layer or redundant suites.

### TEST-03 — Defect regression

For a confirmed meaningful defect: reproduce → define the regression contract → add a failing test where practical → implement → the same test turns GREEN → selected neighbours stay GREEN.

- If RED-first is unsuitable, record why.
- A test that passes before the fix is not proof of the defect.
- When coverage is added for already-verified behaviour, do not manufacture RED; report it as protecting existing behaviour.

### TEST-04 — Contracts, not files

- Protect business and system contracts: merchant workflows, inventory, fulfillment, billing, data integrity, auth, tenant isolation, Shopify, migrations, async delivery and critical UX.
- Assert downstream-consumed fields, machine-readable error codes, routing facts, security/tenancy facts and declared provider contracts.
- Do not freeze debugging metadata, generated IDs, timestamps, serialization order, prose, incidental DOM shape or copy, unless that exact text or structure is itself contractual (accessibility labels, legal disclosures, API errors, security boundaries).
- Use the minimum decisive cases; do not collapse distinct business branches. Test consequential boundaries at limit−1, limit and limit+1.
- Parameterized or property tests only where they genuinely improve clarity, or when authorized.

### TEST-05 — Test relevance and retirement

A red test is evidence, not automatically a product defect. Before correcting it, identify the invariant it protects and whether that invariant is still authoritative, then classify it (ACTIVE, SHARED/INFRA, PAUSED, DEPRECATED or UNCLEAR).

- Fix production defects that valid tests expose.
- Correct a harness or stale assertion only when its behavioural coverage remains valid. When ownership moved, update the test to the current invariant and correct documentation that names retired ownership.
- Retire tests that enforce superseded logic, deprecated features or retired architecture, and consolidate redundant coverage. Record the justification. Never restore retired behaviour to satisfy a stale contract.
- Preserve valid security, data-integrity and merchant-facing guarantees; never weaken or delete a valid test to obtain green CI (SAFE-09).
- A demonstrated unrelated baseline failure may be recorded once and accepted by the lead as non-blocking, with a GitHub follow-up where needed; reuse that disposition while its evidence and scope apply. It never bypasses introduced failures, affected safety contracts or required red CI gates.

Apply this in every initiative and housekeeping phase.

### TEST-06 — Fixtures

- Use the smallest deterministic fixture on the real schema with minimum valid state, synthetic identifiers, no provider side effects and deterministic cleanup.
- Reuse canonical tenant bootstrap and context paths; do not bypass RLS.
- For guarded or single-writer tables, prove the guard and use the canonical writer or a supported transaction-local mechanism only.
- Extract reusable builders only when multiple suites share stable semantics.
- When a critical cross-boundary contract is in scope, the fixtures MUST reach the adverse state the contract names; if they do not, report the gap.

### TEST-07 — Semantic strength

One successful write does not prove exactly-once; one outbox row does not prove provider idempotency. Retry, replay, uniqueness and concurrency claims require their own contract and evidence.

### TEST-08 — Mocks and providers

Avoid mocks where safe real local boundaries are practical. Never substitute a mocked proof for a required real DB/API/runtime proof. Provider E2E is separate and runs only when external acceptance is part of the contract and authorized.

### TEST-09 — Jest ownership

Every `.test.ts`/`.test.tsx` belongs to exactly one configured project. Canonical CI ownership validation must report `UNOWNED=0` and `MULTI_OWNED=0` for the release revision. Run local `npm run test:config` only when additions, moves or configuration changes could affect ownership and existing applicable evidence is insufficient. Editing test contents alone does not require another local ownership check. Reuse valid CI/local results; required CI gates remain mandatory. Fixed test counts are not a permanent contract.

### TEST-10 — Test infrastructure contract

- **DB-free foundation:** `npm test` / `npm run test:foundation` / `npm run test:fast` run test:prepare → build:deps → test:config → test:db-safety → test:contract. This path never resets, migrates or seeds the development DB, and never creates tracked dist. The former `test:setup` path no longer exists.
- **Disposable integration:** `npm run test:integration -- --testPathPatterns <pattern>` (via `scripts/with-test-db.js`) generates `synchroflow_test_*`, validates safety fail-closed, creates the DB with the migration role, migrates from empty, verifies restricted runtime access, runs the selection serially, drops the exact DB and proves removal. Never point it at PGDATABASE, never substitute `db:reset`, and never add an implicit global seed.
- **Local launcher:** `scripts/ci/local-integration.sh <exact tests/integration paths>` runs this harness in owned containers named after the checkout path. If that checkout's runner is in use, run the launcher from a sanitized copy: `scripts/ci/local-integration-sync.js list <root>` gives the files, and `git init` in the copy gives it its own identity. If Docker has no free address pool, create the launcher's internal network first, with its `synchroflow.rc1` label and an explicit subnet.
- **Reusing dependencies:** an existing runner volume with the same `package-lock.json` hash may be mounted read-only and copied into your own labelled volume. Never write to, start or remove another run's resources. Let the launcher rebuild the packages.
- **Database preflight (mandatory before any test that can reach PostgreSQL, including `backend-legacy` files):**
  1. Identity: `current_database()` is the generated `synchroflow_test_*` name, and the runtime role is neither superuser nor allowed to bypass RLS.
  2. Isolation: the harness accepted the container and its internal network. Never fall back to root `.env`.
  3. Migrations: migrated from empty in this run; no migration file is missing from `knex_migrations` and none is unexpected.
  4. Packages: compiled packages were built from the source under test.
  5. If any point is unproven, report BLOCKED. A result from an outdated or unidentified database is not evidence.
- **Comparing with a baseline:** run both revisions one after the other against the same fresh database and the same fixtures, and compare test by test. Totals alone do not show that failures are the same.
- **Cleanup proof:** the exact generated DB is absent, no `synchroflow_test_*` orphan remains, and the normal PGDATABASE still exists.
- **Frontend suite** (`npm run test:frontend`) is diagnostic and non-gating; triage it by invariant relevance (TEST-05).
- **Playwright** (`npm run test:e2e`) is separate from the Jest harness; prepare its environment deliberately.
- **Open handles:** the existing `--forceExit` is compatibility debt, not proof of healthy lifecycle. Do not remove it without separate proof and authorization, and do not hide a new open handle behind it.

### TEST-11 — Sufficient test attribution

Retain enough evidence to identify the relevant source revision or content, selected tests/contracts, results and known limitations. Existing CI records, runner logs and an attributable local result are sufficient when they establish that relationship. Confirm that selection reached the intended tests; use `--listTests` when pattern ambiguity makes it necessary, not automatically before every run.

Use exact paths, per-file counts, hashes, environment details or manifests only to resolve a concrete selection, source, isolation or integrity risk. Do not demand exhaustive inventories, checksums or reconstruct unavailable historical commands merely for administrative completeness. Preserve exact-SHA release attribution (SHIP-03, DEPLOY-01) and consequential DB, migration, security and concurrency proof.

### TEST-12 — Regression selection

- **Level 1 — issue gate:** the new or changed contract, the neighbours selected in TEST-01, the affected TypeScript surface, and DB/runtime/browser evidence where selected.
- **Level 2 — release/CI gate:** broader foundation or deep suites, according to risk.
- Broaden only to actual affected dependencies. Do not skip a failing neighbour as "unrelated" without evidence; report proven pre-existing baseline failures separately.
- Run expensive protected selections once on the final candidate, not after every mechanical correction; corrections run the affected targeted contract.

### EVIDENCE-PERSISTENCE-01 — Durable, proportionate evidence

Keep a concise durable record of outcome, source attribution, relevant verification, material failures/limits and the next action at meaningful boundaries (AUTHORITY-CONTINUITY-01, TEST-11). Prefer the existing issue, CI result or authorized evidence location. No mandatory authority/manifest/handoff file bundle, exhaustive per-file inventory or checksum ritual applies by default.

Before removing disposable resources, preserve the consequential proof that would otherwise be lost, including role/isolation facts and results; append cleanup proof afterward. Keep this durable evidence outside disposable resources and not only in `/tmp`. Preserve earlier executed evidence; version corrections rather than overwrite history. Add manifests or checksums where integrity risk justifies them or the approved ship contract requires them. Supply an accessible compact handoff when the reviewer cannot access local artifacts.

### EVIDENCE-REUSE-01 — Selective reuse

Reuse GREEN evidence only when all of these hold:

- the relevant source is unchanged, established by revision, content match, applicable hashes or retained owner/lead attribution;
- the environment is still applicable;
- the test contract is unchanged; and
- the evidence is available and attributable.

Invalidate only the affected layers. Documentation-only changes do not invalidate PostgreSQL, migration or concurrency proofs. Security or migration changes require renewed proofs for the affected authority. Timestamps never establish same-source evidence. Inspect existing logs and structured results before any rerun.

An accepted review is reused while its source and contract remain applicable (REVIEW-ROUTE-01). Missing local chat history does not invalidate retained owner/lead review evidence. Re-review only a material changed delta or new finding that undermines a consequential guarantee; do not repeat review for administrative evidence completion.

### INFRA-REUSE-01 — Reuse first, in every domain

- Before creating anything, look for an existing service, table, component, contract, workflow, fixture, harness, runner, CI job or document that already owns the need. Extend it before adding a parallel one. FLOW-04 governs product precedent; the product design principles govern UI components.
- A new abstraction, persistence layer, safeguard or tool needs a demonstrated requirement or material risk that the existing owner cannot meet; record that reason in the issue contract.
- Provision new runners, databases, dependencies or paid services only when the proof or outcome is otherwise unobtainable and Milad approves.
- Timebox infrastructure troubleshooting to 15–20 minutes, then report the blocker for reassessment. Do not turn a product issue into an infrastructure project.
- Where safe local execution is unavailable, prefer an existing CI step and DB lifecycle. CI evidence counts only for the exact reviewed revision; until then the result is PENDING. A branch push for that purpose needs SHIP-DELEGATION-01 authorization.

### VERIFY-01 — Three verification questions

1. Did the requested behaviour work? Use the strongest appropriate evidence: API, SQL, test, worker, browser, migration rehearsal, or provider sandbox when required.
2. Did the selected permanent regression contract pass? Report each layer explicitly.
3. Did the selected neighbouring contracts stay intact?

**Name the evidence class of every consequential claim, and never promote one to another:**

| Class | Establishes | Does not establish |
|---|---|---|
| `SOURCE_FINDING` | what the code, schema or configuration says | that it runs or works |
| `SIMULATED_TEST` | behaviour under a test, mock, fixture, rehearsal or localhost | production or live-provider behaviour |
| `PRODUCTION_ACCEPTANCE` | behaviour observed in the deployed release with genuine data and providers | journeys or states not exercised |

A flow that stops before its acceptance boundary is `PARTIAL / NOT VERIFIED`. Proof from an old location is not inherited after rewiring.

### VERIFY-02 — API verification

Exercise the real route with real middleware and valid auth; assert status, body and, when side effects matter, DB post-state. For tiered or commercial routes, separately prove the route-gate authority and the business-decision tier authority.

### VERIFY-03 — Database invariants

Assert state before and after. A rejection path proves its zero-side-effect contract where specified (state, counters and timestamps unchanged; no alert, billing event or outbox row). Scope assertions to the fixture's IDs rather than global counts.

### VERIFY-04 — Migrations

Where applicable: compile; fresh scratch migration; bounded UP and, when required, DOWN; schema, function, index and grant assertions; restricted-role runtime proof.

- Production-mode rehearsal sets `DATABASE_URL` (migration role) and `APP_DATABASE_URL` (`sf_app`) against the same scratch DB with `NODE_ENV=production`.
- Scratch DBs are created, migrated and dropped with the migration role (`PGMIGRATION_USER`), never `sf_app`.
- Independent shippability of migration N: apply sequentially through N only, then assert N is recorded, N+1 is absent, and schema/grants/runtime are correct. `migrate:latest` alone is not proof.

### VERIFY-05 — Workers and outbox

Where applicable: claim, success, failure, retry, backoff, concurrency, stale-claim recovery, already-published behaviour and provider-idempotency assumptions. Assert only the delivery fields the dispatcher actually consumes, plus declared business invariants.

### VERIFY-06 — User-facing work

Browser verification is mandatory for user-facing behaviour unless explicitly justified otherwise (ROUTE-04). Visual acceptance follows UX-CONSISTENCY-01. Milad judges hierarchy, semantics, visual consistency, density and interaction. Never substitute curl when UI wiring is under test.

### UX-CONSISTENCY-01 — The UX and layout authority

The single authority for how laSyncro screens look and are laid out (owner ratified 2026-12-28). It applies to every frontend implementation and to every independent review of one. Where another document names a different visual reference or layout preference, this section wins; the documents linked here own the detail.

**References.** One source per rule; take each only from its row. Problem Center remains the reference for list-and-detail panes.

| Rule | Reference | Single source in code |
|---|---|---|
| Page gutters 40px (desktop), card radius 14px, surfaces | `/orders/outbound` | `@lasyncro/shared/ui/pageFrame` (`PAGE_FRAME`, `CARD_RADIUS`) |
| Page title: semantic `h1`, 26px | `/orders/outbound` | `PAGE_TITLE`, same file |
| Table typography and density | `/inventory/items` | `TABLE_DENSITY` |
| Sorting and filtering | `/orders/flow` | `SortHeader`, `ListSearchField`, `FilterChipGroup` |
| List search and page footer | `/orders/outbound` | `ListSearchField`, `ListPagination` |
| Status summaries | `/overview` | the shared Pulse parts |
| Contextual actions, no movement on hover | Ops Console | `PulseActionRow` |
| Narrow screens | `/inventory` | rows wrap or stack; no hidden or clipped column |

**Components.** Reuse is mandatory: find and reuse before building, the shared kit (`modules/shared/src/ui`, listed under [canonical component reuse](product_design_principles.md)), then the references. Never imitate one with page-specific styling; move a private one to the shared kit. A new variant needs a recorded reason.

**Composition**

- Typography, gutters, radius and titles from the table above; no page states its own value.
- Theme tokens only for colour, surface and border; no per-item or per-metric colours.
- Balanced, symmetrical groups, related ones side by side, not one long column of label and value pairs.
- Comparable metrics: one equal-sized container each, subtly contrasting surface, minimal border, value first (`MetricGrid`).
- Values before explanation; minimal copy.
- Batch, history and other detail behind progressive disclosure.

**Required checks** (details: [modules UX playbook](../playbooks/modules-ux-playbook.md) scroll, overflow and theme rules; MOBILE-UX-01)

1. Standard desktop sizes: the workspace shell does not scroll the page; long content scrolls inside the panel that owns it.
2. Layout is balanced and adapts to the width.
3. Mobile scroll rule (owner-ratified 2026-12-31): a mobile workspace scrolls as one natural page. Lists and Pulse containers grow with their content: no desktop viewport-height bound, no independently scrolling list or Pulse container. Spatial surfaces (a map) keep their own pan and zoom inside a box tall enough to work, and dialogs, drawers and menus may scroll themselves. Also: no more scrolling than the content needs, responsive metric grids and compact controls. "Mobile" is applied below the `lg` breakpoint, where workspaces are single-column; from `lg` check 1 applies.
4. No unintended horizontal scrolling at any width; intended overflow is contained and reachable.
5. Light, dark and system themes are consistent.
6. Nothing is clipped, inaccessible or harder to read.

**Evidence and acceptance.** The implementer reports the components reused, anything missing, and visual evidence in proportion to the change: at least the changed screen on desktop and phone, light and dark, plus what was not checked. A reference screen that fails a check is not a precedent. A material violation (a failed check, a recreated component or a departure from the references) blocks implementation completion and certification unless the owner accepts it (EXCEPT-01). The owner judges visual composition.

### UX-COMPLIANCE-01 — Follow the UX authority, and keep it current

Owner direction 2026-12-31. Applies to every frontend change.

**Before implementing**, identify the governing sources and follow them: UX-CONSISTENCY-01, the [product design principles](product_design_principles.md), the [modules UX playbook](../playbooks/modules-ux-playbook.md) and the screen's decision contract in `docs/blueprints/`. **Before completion**, verify compliance with them and say which were applied.

**Rules**

- Minimal, SMB-friendly copy; low cognitive load. A list row is a short actionable label; instructions live where the task is done.
- Approved components, theme tokens and layout patterns only.
- The primary workspace comes first. No page scroll in the desktop shell, no horizontal scroll, no clipped or overlapping text.
- One primary action per view. Never offer the same action or guidance in two places; the Ops Console is the only onboarding step list.
- A notification or task row is itself the control: whole row, existing hover, trailing chevron, no separate button.
- Progressive disclosure, and semantic truth: show only what the data supports; unknown is never zero.
- Pulse containers come from the shared Pulse parts in `modules/shared/src/ui` (Overview's Operations pulse is the reference); no screen draws its own. See the playbook, "Pulse containers".
- Pulse figures are neutral and static. Nothing in a Pulse moves on hover. What can be acted on is a row or a group title, never a tile.
- Missing configuration in a Pulse is one Ops Console style row (`PulseActionRow`): required `!`, optional `○`, needs attention `!`, problem `!` critical, checking `…`, unavailable `–`. No extra button; a finished step is removed; checking and unavailable are never clickable and never read as "not configured".
- Stock states use the [inventory state words](../blueprints/overview-isometric-map-decision-contract.md#inventory-state-words-map-05); never a bare "Unknown".
- Responsive verification is mandatory before completion: the rendered screen, in both themes, expanded and compact navigation, with rows in its tables. **Viewport matrix** (owner brief UX-COMPLIANCE-02, 2026-12-31): 1920×1080, 1440×900, 1440×720, 1280×800, 1280×720, 1024×820, 1024×768, 768×1024, 390×844, 375×667. Viewport sets named elsewhere record what an earlier change checked. **A size passes when:** the document does not scroll sideways; no text or control lies past the window or is clipped without a way to reach it; a desktop workspace shell does not scroll the page; a closed panel holds nothing focusable; the `h1` is 26px; cards use `CARD_RADIUS`; empty values stay named where column headings no longer line up with them. Existing valid measurements may be reused (EVIDENCE-REUSE-01). Record every combination not checked. Keyboard operable. jsdom cannot verify layout.
- **Usability criteria.** Overflow measurements alone never pass a size. At each size also check, on the rendered screen with data: **list visibility** (a working list shows its rows; no list is squeezed to a sliver or to zero height); **unobstructed controls** (scrolled into view, a control's centre is not covered by another element); **touch targets** (at least 44 × 44 CSS pixels on touch, or a recorded gap); **action accessibility** (every primary and row action can be reached and activated, and on mobile by scrolling the page).
- The same interaction behaves the same way across the application.

**Change control.** A new or conflicting pattern needs the owner's ratification. An approved decision is written into the governing source and the guidance it replaces is removed or marked superseded. Amend an existing document rather than add one.
- A contextual action inside a table row is the shared action row (`PulseActionRow`, the Ops Console pattern): whole row clickable, trailing chevron, neutral surface, one size, semantic icon taken only from server facts, no taller than the row. Eligibility, permissions, destinations and confirmations stay with the owning module. Stock's "Next step" column is the reference.
- Table density follows the Items ledger (`TABLE_DENSITY`): 12px primary and 11px secondary text at line height 1.35, cell padding 3px 8px, header padding 2px around the 32px sort heading, hairline rules. Frame values are in UX-CONSISTENCY-01. A two-line row is 40px of content (44px on touch); a row action fits inside it. Long names wrap and are never cut off.
- Guard: `tests/contract/page-frame.ux-compliance.contract.test.ts` fails when a listed page drops the shared frame. Add each new page to it.
- The Order Pool (`/orders/flow`) is the canonical reference for list sorting and filtering on every current and future screen: shared `SortHeader` column headings (first press ascending, second descending, return to page one), `FilterChipGroup` chips and `ListSearchField` search. Offer a sort only where the whole list is ordered: on the server for paged or capped lists, never over one loaded page, and not for fields the data does not support. Module business rules stay; advanced filters stay unless the owner retires them.

## 8. Failure handling and correction loops

### EXEC-01 — Execution continuity (EXECUTION-CONTINUITY-01)

Within an approved execution, run:

APPROVED CONTRACT → IMPLEMENT → TARGETED VERIFY → CLASSIFY FAILURES → CORRECT WITHIN BOUNDARY → VERIFY AFFECTED CONTRACTS → PERSIST EVIDENCE → REPORT

Complete **all** authorized work in one execution. Do not stop at a slice, a passing test or a progress report while authorized work remains, and do not ask for approval the brief already gives. Pause only for a STOP condition, the hard limit (TIME-ECONOMY-01), a decision that belongs to the owner or lead, or a privilege you lack; continue every independent part meanwhile. This grants no new scope, test-layer choice, privilege, evidence-write permission or production authority.

**Static runner preflight** (before expensive execution, reusing the established infrastructure). Verify:

- intended worktree/revision and allowlists, sufficient source attribution, protected WIP, and snapshot ownership;
- dependencies, including nested workspaces, entry points and native bindings for the target OS/architecture;
- runtime/tool versions, module-loading configuration and process flags against the last valid run;
- credential availability and the intended restricted role, tenant and DB targets, without printing secrets;
- test configuration, project, exact paths, arguments, approved neighbours, resource ownership and cleanup;
- evidence-write authority and destination.

Static preflight is never reported as runtime verification.

**Failure classes:** production implementation; test/assertion; fixture; runner/harness; environment/dependency; existing regression or stale contract; material contract conflict. Classify before correcting. Inspect existing logs before any audit, rerun or new runner; a failing command alone justifies none of them. Return only to the lifecycle stage the failure invalidates (LIFECYCLE-01): restart AUDIT or WORKSHOP only when evidence invalidates the approved audit or design.

**Privilege gap:** when Docker or another privilege is unavailable, never bypass it. Hold the dependent operations, prepare one complete owner-executable command for the approved isolated environment, and let the same session inspect the returned results when possible.

**Finish** with attributable results, correction history, WIP integrity and owned-resource cleanup proof, or with explicit blockers and incomplete work.

### AGENT-CLOSED-LOOP-01 — Delegated implement-and-verify

An approved brief (`MODE: CLOSED_LOOP_IMPLEMENT_AND_VERIFY`, or an explicitly equivalent brief stating the same permissions and limits) delegates one bounded slice. A single-phase or `READ_ONLY` brief grants no unstated implementation or correction authority.

**Prerequisites:**

- approved architecture, scope, acceptance criteria and regression contract;
- explicit source/test/fixture allowlists and any runner/evidence paths;
- approved verification commands and actual permissions;
- protected WIP and approved neighbours identified;
- no unresolved material decision.

**Within its allowlists the agent MAY:**

- inspect neighbouring code;
- fix mechanical path/import and disposable-harness defects, and its own implementation defects;
- correct mechanically incomplete fixtures without changing business state, execution path or assertions;
- correct a configured timeout only when an approved bounded longer window is evidenced;
- verify the affected contracts.

**Correction budget:** at most three correction cycles per delegated slice, inside its time budget (TIME-ECONOMY-01). A new failure class, runner version or agent session does not reset it. Never rerun until a flaky PASS appears. On exhaustion, STOP.

**Expected TDD RED** is recorded as RED. Continue to GREEN only when the same brief authorizes the implementation.

**STOP immediately when:**

- files or privileges outside the boundary are needed;
- architecture, business contract, product semantics or acceptance criteria would change or are disputed;
- a security invariant or migration history would change;
- a destructive or production operation is needed;
- an unexpected unrelated failure needs source edits;
- staging, commit, push or deployment would be needed without authorization;
- passing would require weakening assertions (SAFE-09);
- isolation, authorization, RLS or data safety would be bypassed;
- the DB, provider or runtime target cannot be confirmed;
- WIP or parallel ownership conflicts;
- the environment is unsafe or cleanup cannot be assured;
- material unexpected behaviour appears;
- the correction budget or the hard time limit is exhausted.

Agent-owned verification is preliminary evidence; review, certification and ship decisions stay with the lead and owner. The implementing session's tests and self-review form a SAME_SESSION_VERIFY record (REVIEW-ROUTE-01); they are never described as independent review.

### CI-TRIAGE-01 — Classify before changing source

| Class | Meaning | Default action |
|---|---|---|
| CURRENT_ISSUE_REGRESSION | the change broke a relevant invariant | smallest correction loop |
| STALE_CONTRACT | the test protects retired behaviour | audit the invariant; update or replace the test (TEST-05) |
| MAINLINE_REGRESSION | existing main is genuinely broken | separate issue or blocker |
| ENVIRONMENT_FAILURE | a prerequisite failed | correct the environment only |
| FLAKY_INFRA | the same tree passes and fails | reproduce and track; never relabel without evidence |
| UNRELATED_ACTIVE_FAILURE | real, but outside this issue | separate issue |
| UNKNOWN | evidence insufficient | narrow audit |

**Independent retries.** Diagnose before retrying. After a confirmed `ENVIRONMENT_FAILURE`, or to reproduce a suspected `FLAKY_INFRA` failure, rerun only the failed job on the same SHA; jobs that passed keep their evidence. Record the cause and preserve the first failure. An assertion failure is never retried into a pass (SAFE-09), and a source correction creates a new SHA whose affected coverage runs again. Release certification still requires every mandatory job to succeed for the exact SHA.

Never change production source merely because CI is red. A mainline CI blocker takes the shortest PR to `main` (classify → issue → fix → targeted verify → PR → merge → certify); do not build a chain of worktrees or PRs. A failure is evidence, and a flaky test remains a safety defect until the lead decides otherwise.

## 9. Documentation, commit, push, CI and deployment

### DOC-01 — Documentation within the issue

- Documentation is part of the issue and rides with its ship. It is not a separate gate or round.
- **One authoritative home per rule.** Update the existing home in place; elsewhere cite it. Do not add a document, or a dated addendum beside the rule it changes, when an existing section can hold it. Keep the text as short as the rule allows; history belongs in Git and the ledger.
- At ship the lead records `WORKFLOW_DOC_UPDATE_REQUIRED: YES|NO`: did the issue change how we work, what agents may do, or a standing rule? If YES, update the workflow and any affected companion in the same ship. Defer only with explicit lead approval and a recorded issue ID. Never rely on chat history for workflow rules.
- **Help content.** Review affected Help articles, navigation instructions, screenshots, permissions, commercial access and workflow guidance against verified released behaviour. Update and publish what is affected, with the intended release where possible, or record a justified no-change disposition. Closure requires this (CLOSE-01).
- Verify documentation proportionately (content, links, build, publication) without repeating unaffected application certification.
- Document only verified contracts, invariants, architecture, important reasoning, traps, deliberate exclusions, deferred issue IDs and verification boundaries. Name the evidence class (VERIFY-01).
- Mutation pattern: anchor preflight → deterministic edit (Python when appropriate) → unique-anchor and no-duplicate assertions → verify the content exists once → `git diff --check` → status.
- `git diff` and `git diff --check` do not cover untracked files: verify new files directly. After staging, `git diff --cached --check` is authoritative.

### SHIP-01 — Commit preflight

Declare exact target files → show their status → stage those paths only → print the staged list and compare it with the expected scope → `git diff --cached --check` → staged stat → list remaining unstaged files. When workspace build state is relevant, run `npm run check:generated-artifacts` and prove `TRACKED_WORKSPACE_DIST=0`.

### SHIP-02 — Commit content

Tests ship with the feature they protect, normally in the same commit. The message states the issue reference, the merchant or technical outcome, the meaningful boundary and any critical non-goal; it is not the playbook.

### SHIP-03 — Ship lineage (SHIP-TREE-01)

Final verification targets the exact tree to be committed, pushed and deployed (`VERIFY_SHA ≈ COMMIT_SHA = PUSH_SHA`). It confirms the tree. It does not repeat unchanged expensive tests that pass EVIDENCE-REUSE-01. After a release merge, the certified SHA is the resulting `main` commit: `CERTIFIED_SHA = MAIN_SHA = DEPLOYED_SHA`.

### SHIP-04 — Push proof

Capture `COMMIT_SHA`; push to the integration branch (SOLO-MAIN-01); require `LOCAL_SHA == REMOTE_SHA` and `PUSH_CONFIRMED`. A push alone does not close an issue that still requires CI, deploy or certification.

### SHIP-DELEGATION-01 — Exact-manifest ship delegation

Default: Milad stages, commits and pushes. Milad MAY delegate those actions for one named RUN_ID, or once for a whole named issue scope, against a fixed, certified manifest or approved file allowlist. An issue-scope delegation covers that issue's routine commits and pushes, including correction commits inside the approved allowlist, without per-commit re-approval (SIMPLIFY-01 rule 4). All of the following are required:

- exact RUN_ID or issue scope and explicit authorization;
- exact file allowlist and, for each commit, verified hashes of the staged content;
- clean index before explicit-path staging;
- staged manifest and content hashes equal to the approved manifest, with zero unauthorized files;
- no force push; STOP on remote divergence, with no automatic merge, rebase or reset;
- exact-SHA CI verification and a persistent audit trail.

The delegation never covers merging to `main`, production deployment, production migrations, secret or credential mutation, GH-1262 integration, other issues, files outside the allowlist, or work after the issue closes. A RED CI result stops the execution until it is classified (CI-TRIAGE-01); a correction commit inside the allowlist is covered only by an issue-scope delegation, otherwise it needs separate authorization. HIGH-risk certification and owner approval remain required.

### DEPLOY-01 — CI and deployment safety (DEPLOY-GATE-01, RELEASE-CONTINUITY-01)

- Consequential pushes require the selected local gate to be GREEN first.
- Deployment depends on required CI and never races it: it is dispatched manually for the exact certified `main` SHA, and the release gate refuses anything else. Never bypass or weaken that gate.
- CI and deploy build workspace dependencies from source in dependency order and never rely on committed or pre-existing dist. Targeted workflows list their prerequisites explicitly. A missing output in a fresh clone is a build-order gap, not a reason to commit dist; simulate a fresh clone by removing dist and `*.tsbuildinfo`.
- Never ship a multi-slice feature in a state that leaves an enabled live journey uncompletable; release dependent slices together or keep a safe gate or compatible path.
- **Consolidate releases.** Batch compatible, ready changes into one release and certify the exact final SHA once. Release separately for an urgent safety or merchant-blocking fix, or when combining would raise risk or make recovery harder.
- Fast CI prioritises TypeScript, unit/contract, architecture, critical API/DB integration, migration smoke and commercial/security invariants. Deep suites run on main, nightly or release according to cost. New coverage joins an existing job and DB lifecycle where practical.

### CI-FAILFAST-01 — Fail-fast regression execution

- **Within a job,** every regression step after a prerequisite step uses `if: success() && steps.<prerequisite>.outcome == 'success'` (every regression group: prerequisite `live-rls`). Never combine `!cancelled()` with a prerequisite outcome: it runs the remaining regressions after a failure, wasting runner time and obscuring the first failure. `success()` alone does not replace the prerequisite check.
- **Across jobs,** independent jobs still finish, so independent failures are collected together (CI/CD contract D03, D08).
- Unconditional execution (`always()`) is reserved for network restoration/cleanup, CI measurement, and the fail-closed certification/gate jobs that must report on failed upstream jobs. Regression steps never use it and never use `continue-on-error`.
- Unit tests that import database-bound modules must mock the persistence boundary (`@lasyncro/backend-core/db.js` and persistence services), never the identity/presentation logic under test. A DB-free unit step must pass with `PGDATABASE=synchroflow_db` set, as in CI; the backend-core non-disposable-DB refusal is never bypassed.
- `tests/contract/ci-efficiency-1347.contract.test.ts` enforces this policy; extend it, rather than adding a parallel contract, when a step is added.

### RELEASE-OPT-01 — Release optimization assessment

Every release includes one short assessment, completed before its HOUSEKEEPING closes. Use existing CI, deployment and billing data; the measurement method and targets are in the CI/CD decision contract (D09, section 6).

- **Cover:** execution time, cost, redundancy, reliability, automation, security, observability and scalability. State "no material finding" where that is the result.
- **Quantify** each worthwhile opportunity: current value, expected saving or risk reduction, effort, and confidence. Label estimates; never present runner time as billed cost.
- **Reconcile** with existing GitHub issues first: update the owning issue, and open a new one only when none exists.
- **Obtain Milad's approval before implementing any of it.** The assessment authorizes no change, does not block an already certified release, and never trades safety for speed.
- Record it in the release's existing ledger entry or issue; it is not a separate report or gate.

### SHIP-07 — Production SQL

Inspect read-only first; scope narrowly by tenant and predicate; never guess schema; mutate only when evidence proves the repair; fail closed; verify the exact post-state. Owner authorization is required.

## 10. Review, certification, completion and reporting

### REVIEW-01 — Independent evidence verification and separate review

- **Independent evidence verification is mandatory for every change and route.** Establish each consequential claim from source, runtime state or raw results, look for evidence that would disprove it, and never accept an agent's summary, a green label or an earlier conclusion as proof.
- **Separate independent review is required** before certification, merge and release for a high-risk change to:
  - privacy;
  - security, including authentication, authorization, tenant isolation and credentials;
  - financial truth;
  - inventory integrity; or
  - destructive or irreversible operations.
- A separate review is a read-only session, or Milad, that did not implement the change and re-derives the conclusions from source and evidence. When it is unclear whether a change qualifies, it does.
- The lead reviews all HIGH evidence against the contract. The route is selected under REVIEW-ROUTE-01.

### REVIEW-ROUTE-01 — Risk-based review routes

State the route when reporting review evidence. The lead selects it within the existing scope decision; no separate route approval is required.

| Route | Use | Who reviews | Scope |
|---|---|---|---|
| `SAME_SESSION_VERIFY` | Default for every change outside REVIEW-01's required categories | The implementing session | The change and its affected contracts |
| `REUSE_PRIOR_REVIEW` | Accepted source and contract evidence is unchanged (EVIDENCE-REUSE-01) | Nobody; cite the accepted review and its source attribution | None |
| `INDEPENDENT_DELTA` | **Required** for a bounded change in a REVIEW-01 category, and for a later correction that alters reviewed behaviour there | A separate read-only session or Milad | The affected source and contracts only |
| `INDEPENDENT_INTEGRATED` | **Required** instead when several such changes interact in one milestone or release | One consolidated separate session or Milad | The integrated change, reusing accepted evidence |

Rules:

- Outside the required categories, the lead or Milad MAY select an independent route when retained evidence and targeted verification cannot sufficiently resolve a materially consequential risk; record that risk.
- One applicable independent review is enough. Routes are not cumulative, and an unchanged reviewed scope is reused, not reviewed again.
- Corrections, including P1 corrections, continue in the authorized session. The lead confirms purely mechanical ones (harness, fixture mechanics, evidence completion) from evidence.
- `SAME_SESSION_VERIFY` is never called independent and never satisfies a required independent review. An agent does not open a reviewer session on its own: it reports the review as outstanding and supplies the diff, affected contracts and attributable verification.
- Routes change who reviews, not what is proven. Section 2, VERIFY-04, SHIP-07, DEPLOY-01, CERT-01, CERT-02, the correction budget (AGENT-CLOSED-LOOP-01) and evidence integrity apply on every route.

### CERT-01 — One certification decision per scope

- CERTIFY is the lead's acceptance of the complete HIGH evidence set for a named scope, approved by Milad. It is the recorded outcome of a successful REVIEW/VERIFY stage, not a separate lifecycle stage, and it needs no extra artifacts beyond the evidence already gathered.
- Component certification and milestone certification are distinct: certifying a component (for example, one recovery path) never certifies the milestone or sprint that contains it, and milestone certification requires its own decision over its integrated evidence.
- Successful targeted verification and required review proceed directly to the certification decision, with known limitations recorded. Routine compliance reconciliation is not a phase or prerequisite. Unchanged certified scope is not re-certified; reopen only an affected material change or new finding that invalidates evidence. Genuine acceptance, required CI, release and production authorization gates remain.
- Certification claims describe exactly the journey and state tested: component GREEN does not prove the full merchant journey, fresh install does not prove reinstall after credential expiry, and mocked provider acceptance is not live acceptance. Require further proof only when the missing scenario is consequential and inside the approved contract.
- Deferred verification is not certification: record the unproved scenarios, evidence limits and remaining release or feature-enablement blockers in the issue and its bounded follow-up. A deferral never waives mandatory safety invariants or grants enablement, release or deployment authority.
- Tested is not certified, and certified is not shipped.

### CERT-02 — Production certification levels

Selected at TEST-01; certification is risk-based, not ceremonial.

- `NONE` — no runtime or release consequence; justified explicitly.
- `CI_ONLY` — test ownership, docs-only or non-runtime contract maintenance; no merchant replay.
- `RUNTIME_SMOKE` — runtime wiring changed without deep state risk.
- `DB_INVARIANT` — persistence or state-transition correctness in the deployed runtime.
- `LIVE_BROWSER` — user-facing workflow acceptance.
- `PROVIDER_E2E` — real provider acceptance is part of the contract.

### CLOSE-01 — Closure (HOUSEKEEPING)

HOUSEKEEPING is mandatory for every issue, milestone and launch phase (L1–L6). It reuses existing evidence and is never another certification pass. Technical certification is not administrative closure: **no phase or milestone advances while required housekeeping, documentation or Help reconciliation is incomplete.**

An issue is complete only after its intended release, unless its contract designates it a non-release milestone. It closes only when every gate selected for its tier is complete:

- implementation accepted; test strategy satisfied with its completion state recorded; targeted and neighbour regressions accepted;
- live/DB/runtime acceptance where selected; review and certification for HIGH;
- commit and `PUSH_CONFIRMED`; CI and deploy accepted where required; production certification at the selected level;
- release optimization assessment recorded for the release (RELEASE-OPT-01);
- documentation, roadmap and Help reconciled (DOC-01);
- evidence reconciled: durable, attributable, claims matching their evidence class, and superseded statements corrected;
- obsolete tests and fixtures reviewed (TEST-05);
- completed GitHub issues/PRs closed, completed branches/worktrees retired when safe (SAFE-08), and the next clean baseline established;
- deferred obligations tracked with issue IDs and reasons.

Then: ISSUE CLOSED → REPEAT (next issue).

### REPORT-01 — Concise reports and handoffs (HANDOFF-01)

Return one concise report covering outcome, changes, verification (including reused evidence), blockers/known limitations and next action. Include RUN_ID/ATTEMPT when supplied and the review route when relevant. Surface unfinished required work and consequential deviations; do not hide them behind a success label. Include raw output, detailed evidence, hashes or manifests only when needed to judge a result, failure or safety claim. No mandatory fenced block, fixed section sequence or separate compliance report.

Persist a concise handoff at meaningful boundaries under AUTHORITY-CONTINUITY-01. Existing ratified decisions and accepted baseline dispositions remain inherited; do not request their approval again.

### REPORT-02 — Progress when useful (ROADMAP-PLAIN-ENGLISH-01)

State the current lifecycle position and next action when they help the decision. Update the existing approved roadmap at meaningful milestones; a two-column table or status icons are optional, not required on every response. Do not invent roadmap content or block a bounded task because a project-wide roadmap is absent. Report completed work accurately: certification is not shipping, and a release milestone is not done while its required acceptance or production release remains outstanding. Progress reports never authorize scope expansion, shipping or deployment.

### REPORT-03 — Issue-linked coordination (COORDINATION-01)

- The repository milestone ledger is the authoritative engineering checkpoint; the relevant GitHub issue is the cross-agent coordination and owner-decision channel. Read both before starting or resuming, and read new owner decisions before proceeding.
- Post one concise issue comment at a meaningful checkpoint or handoff, or when an owner decision is required: status, verification outcome, blockers, required decisions and next action.
- Keep detailed logs, test evidence and history in the repository. Never post credentials, secret values, merchant or security-sensitive detail, or unnecessary raw logs.
- Silence or an agent-authored proposal is not owner approval.
- Hand over by issue and ledger reference, not full transcripts.

### COST-01 — Least costly capable route

**Recommend a model and reasoning effort before every prompt,** using the least costly option that can do the work safely. Name a model that is currently available.

| Work | Model class | Effort |
|---|---|---|
| Deterministic, repeatable command | none: terminal or existing script | — |
| Lookup, formatting, mechanical edit | small, fast | low |
| Bounded change or audit with a known contract | mid-tier | medium |
| Multi-file work, unfamiliar root cause, HIGH-risk contract | most capable | high |
| Unresolved concurrency, security or architecture question | most capable | highest, with the reason stated |

Raise the level when evidence shows the task is harder; lower it once the hard decision is settled. A recommendation never changes scope or authority. This supersedes provider-specific routing advice; any approved provider may use local files and authenticated GitHub CLI. Never expose secrets or sensitive merchant data to one.

**Guide the owner through terminal steps.** Give the exact command, expected result, PASS/FAIL criteria and the next, stop or recovery action; the owner need not interpret raw output. Manual execution of a verified command costs no tokens and remains available when AI usage is not. An unexpected result stops only the affected operation. Keep uncommitted local state distinct from GitHub main.

### PROGRESS-01 — Long runs report progress

- A command expected to run longer than two minutes MUST show which units have finished while it runs. A log that only shows failures is not progress. For Jest, pass `--reporters=default`: under an agent Jest otherwise prints failures only.
- Report at the start what runs, how many units it covers and the expected duration when a measured one exists; report again at least every five minutes: done, failed so far, what is left. Where no measure exists, say so.
- Run the affected suites first. A full regression runs when its result is needed for a decision, not after every correction.

### SHARED-CONSUMER-01 — A shared change covers every consumer

- Before reporting a change to a shared component, token or export, list its consumers by search (production code, tests and test stand-ins such as `jest.mock('@lasyncro/shared/ui', …)`), and run the suites of all of them.
- A stand-in that replaces a shared module MUST provide every export its subject reads; prefer spreading the real module (`jest.requireActual`).
- When a control or text is retired, search tests and contract tests for it and update each to the new behaviour with an assertion at least as strong. Name each such change in the report.

### TIME-ECONOMY-01 — Every execution has a time budget

Every execution MUST specify its model, thinking, window and time budget before it starts (ROUTE-03). Owner-ratified defaults:

| Execution | Target | Hard limit |
|---|---|---|
| Audit | 5 min | 10 min |
| Regression contract | 5 min | 10 min |
| Bounded correction | 10 min | 15 min |
| Implementation milestone | 20 min | 30 min |
| Targeted verification | 5 min | 8 min |
| Independent review | 15 min | 25 min |
| Housekeeping | 5 min | 10 min |

- The budget covers the entire execution, including tool and test runs, corrections, documentation and the report. A brief may set another budget; without one, the default applies.
- **At 75% of the hard limit,** reassess: finish only what still fits, and leave time to preserve evidence and report.
- **At the hard limit, STOP.** Start nothing new, preserve the work and evidence, and report what is unfinished. Only the owner extends a budget. An agent MUST NOT extend its own or start an optimization loop.
- Never weaken, skip or shorten verification or security to meet the time. Required work that does not fit is reported as unfinished.
- End with one status: **COMPLETE** (all required work done and verified), **BLOCKED** (a failure, STOP condition or decision prevents completion) or **INTERRUPTED** (stopped by the time limit or the owner).

### CONTEXT-ECONOMY-01 — Read only what the task needs

- Search first; use bounded, task-specific reads.
- Reuse verified evidence and existing authoritative documentation.
- Save verbose logs to disk; inspect summaries and relevant failures.
- Avoid redundant audits, reads, tool calls and regression runs. Do not repeat a broad audit or regression run without causal justification.
- Record observable execution time, context use, compactions and repeated reads where available. Do not invent unavailable measurements.
- Preserve autonomous completion and mandatory verification.

### RESOURCE-ECONOMY-01 — Never overload the workstation

- Run at most one local integration shard at a time, and frontend tests with one worker.
- Do not overlap heavy builds or test workloads.
- Monitor resource pressure and execution progress early and periodically. Reduce the workload before the workstation degrades.
- Investigate contention before attributing timeouts or failures to product defects.
- If contention is established, gracefully stop only your own unfinished test processes. Preserve completed evidence and resume only the outstanding verification.

### EXCEPT-01 — Exceptions

Any deviation from a MUST in this document requires an explicit, recorded owner decision naming the rule ID, scope and duration. Exceptions never extend to section 2 without that decision, and never apply to later issues by implication.
