# LaSyncro CI/CD Decision Contract

**Version:** 1.0 | **Owner ratification:** 2026-12-12 | **Initiative:** SF-CI-EFFICIENCY-002 ([#1360](https://github.com/MiladArbabi/SynchroFlow/issues/1360))
**Status:** D01–D10 ratified; implementation and measured acceptance pending.
**Canonical repository destination:** `docs/blueprints/ci_cd_decision_contract.md`

## 1. Purpose and authority

Deliver maximum necessary engineering confidence with minimum execution cost, feedback time, manual effort and maintenance overhead. CI cost should primarily scale with the impact and risk of the change, not with the cumulative size of LaSyncro. More tests must increase coverage without automatically increasing routine execution frequency.

This contract governs CI/CD architecture and release verification. Apply it alongside [Engineering Workflow](../agent_directives/engineering_workflow.md), including its risk, evidence, ownership and production safety rules. Use the existing engineering lifecycle; this document introduces no additional approval stage or recurring manual report. The engineering workflow should link here at its existing verification and release boundaries. Consult this document before each release cycle and whenever changing CI architecture or registering new coverage.

**MUST** denotes a binding requirement; **SHOULD** denotes a default that may be departed from with a concrete risk or cost justification. Existing safety and release enforcement remain binding until an equivalent replacement is verified. Ratified design is not evidence that the implementation already exists.

## 2. Findings and baseline

The Release A experience demonstrated cumulative, milestone-driven CI growth and repeated full verification for narrow corrections. At the inspected Release A revision, `ci-security.yml` was 826 lines; the general RLS job ran on qualifying PRs and main pushes, while the targeted PostgreSQL job introduced in #1347 was manual-dispatch only. Existing cutover selection and release-gate logic already support bounded impact assessment and evidence reuse, and should be reused where appropriate.

Observed examples:

| Evidence | Finding |
|---|---|
| [PR #1359 failed run 48837199031](https://github.com/MiladArbabi/SynchroFlow/actions/runs/48837199031) | RLS 30m23s, cutover 10m55s, UI 4m34s; about 46 runner-minutes across those three jobs. |
| [PR certification 48959340122](https://github.com/MiladArbabi/SynchroFlow/actions/runs/48959340122) | RLS 22m56s, cutover 10m13s; UI 4m19s in the PR check rollup. |
| [Main certification 48961872531](https://github.com/MiladArbabi/SynchroFlow/actions/runs/48961872531) | Repeated certification failed on Free Stow overlap observation; downstream steps did not run. |
| Release A correction history | Missing Short Pick product verification in downstream fixtures caused repeated CI failures; the dependency from Pick to Pack recovery and metering was real. |

These are observed job durations, not verified billing charges. Unrelated execution, duplicated setup, serial discovery of independent failures and repeated certification are the optimization targets. Do not equate all broad tests with waste: the cross-domain regressions exposed by Release A demonstrate why conservative dependency selection matters.

## 3. Ratified decisions (D01–D10)

### D01 — Execution architecture and lifecycle

Separate PR development CI, main integration CI, comprehensive release certification, controlled CD and scheduled regression sweeps. PR and main verification MUST be change-aware and risk-based. Full certification MUST establish readiness of the exact final production release SHA; it is not the default for every development push. Main may contain verified integrated changes not yet production-certified. Production remains on the last successfully deployed release until the applicable certification and authorization gates pass.

### D02 — Change-impact detection

Use one canonical hybrid domain/dependency registry, extending existing infrastructure where practical. Select coverage from changed code, tests, fixtures, dependencies (including transitive consumers), schema, shared infrastructure, security boundaries and business contracts. Unknown, incomplete or ambiguous impact MUST fail closed to sufficiently broad verification. Emit a compact deterministic explanation of selected and omitted groups. Do not rely on filename filtering alone or introduce unnecessary external graph services. Actual dependency edges MUST be source-backed.

### D03 — Regression inventory and execution layers

Organize coverage by functional domain and protected contract, not historical ticket or milestone. Retain meaningful tests; avoid renaming or restructuring solely for organization. Classify static verification (L1), unit/component (L2), integration (L3), cross-domain (L4) and comprehensive release certification (L5). These are coverage layers, not five mandatory jobs. Record source/fixture dependencies, required environment and release applicability. Group compatible executions, collect independent failures safely, and consolidate equivalent coverage only with proof. New features register coverage rather than append permanent unconditional steps.

**Regression groups (GH-1347 Milestone A, ratified 2026-12-22).** The comprehensive inventory runs as independent jobs: `rls-security`, `regression-receiving`, `regression-floor-execution` and `regression-fulfilment`. The registry's `regressionGroups` is canonical. Each group owns its runner, disposable PostgreSQL cluster, restricted roles and network namespace, and repeats the full setup, migrations and live RLS prerequisite; every other certification step runs in exactly one group. The development gate, certification and release gate require every group. Assign a new step to the fitting group and keep the groups balanced; add a group only when measured feedback justifies its setup cost.

### D04 — Security and integrity

Permanent invariants include tenant isolation, authentication/authorization, inventory conservation and physical custody, transaction/concurrency safety, idempotency, financial integrity, Shopify synchronization/privacy, migration safety and production control. Verification frequency is risk-based; the safeguards are not optional. Every applicable real-database execution MUST enforce the approved database context, restricted runtime roles, network isolation and disposable cleanup. Prerequisite security/migration failures stop dependent execution; independent safe functional checks may continue but failures still block the applicable gate. Unknown security impact requires broader verification. Never mask failures or silently accept new baseline errors.

### D05 — Evidence reuse and invalidation

Reuse attributable evidence for unchanged independent contracts until source, dependencies, fixtures, schema, execution environment or another material condition invalidates it. Record source revision, regression group, execution context, outcome and CI/artifact reference using existing GitHub metadata where sufficient. Missing, ambiguous or stale evidence requires verification. Combined development results are not full release certification. New final release SHAs require comprehensive certification; a previously certified identical SHA may reuse its valid release evidence. No historical result overrides a current unresolved mandatory failure.

A main push reuses a pull request's development evidence (security and UI alike) only when all of these match: the exact tree, the last verified base, the workflow and configuration identity printed by that run (`CONFIG`), every job the selected mode requires, and an accountable history of every attempt and of every run of the same head. When a workflow's job list changes, its earlier main runs no longer qualify as the verified base, so the first main push verifies in full and reuse resumes with the next merge. Certification never reuses development evidence.

### D06 — Infrastructure efficiency

Minimize duplicated dependency installation, compilation, provisioning, migration execution, logs and artifacts. Reuse compatible PostgreSQL/container lifecycles and builds only when source, environment and isolation match. Keep independent schema/state tests isolated. Use lockfile-keyed dependency caching and existing GitHub infrastructure; do not cache away required test execution. Cancel superseded PR runs, preserve release evidence, and avoid unaffected previews where supported. Parallelize only when feedback benefits justify runner consumption. No new paid or complex infrastructure without measured benefit. Maintain supported action versions.

### D07 — Certification and deployment

Integrate compatible changes, batch production releases where sensible, and fully certify the exact final release SHA once successfully. Owner requests certification and explicitly authorizes production deployment/migrations. Production gate MUST reject missing, failed, cancelled, partial, wrong-SHA or untrusted evidence. Targeted results MUST NOT satisfy full certification. Preserve cutover coverage across the range since last successful deployment; any existing ancestor-based cutover reuse requires verified absence of intervening relevant changes. Prevent concurrent production deployment; verify deployed version, migration status and runtime health. Retry deployment only when evidence and state remain valid. Application rollback requires schema compatibility; never automatically roll back production data/schema. Fly.io operational releases and Vercel marketing deployments remain independent.

### D08 — Failure diagnosis and recovery

Classify failures (production, obsolete fixture, concurrency observation, infrastructure, security, baseline or unknown). Establish the actual cause before correction/retry. Investigate related regression consumers together within a bounded scope, then verify invalidated coverage. Do not weaken assertions, skip flaky tests, blindly retry assertion failures or arbitrarily extend timeouts. Preserve real overlap and post-state evidence. Report failed group/test, expected vs actual, error code, cleanup and reproduction command where available. Keep full logs accessible without making routine diagnosis depend on them.

**Retry eligibility (Milestone A).** Gates read every attempt, and the release gate reads every main security run and every main push run of `CI — UI modules` for the SHA; it refuses when that UI push run is missing (diagnostic UI dispatches never count). Each attempt must list every job of its workflow exactly once and agree with GitHub's own conclusion; a result that no listed job explains refuses. An earlier failure is tolerated only when its own record demonstrates an environment failure: GitHub's "job was not started" annotation, or a network or registry error logged by the runner-preparation step that failed. A step name alone proves nothing. Build, migration, isolation-control and regression failures, cancellations, timeouts, missing logs and anything unclear refuse the SHA; correct the cause and verify a new commit. `scripts/ci/release-gate.js` owns the rule and prints each recovered failure.

### D09 — Cost, performance and maintainability

Measure runner-minutes per release, feedback latency, repeated setup/execution, flaky failures and maintenance overhead against meaningful coverage and safety. Use existing GitHub execution metadata and available billing data. Targets in section 6 are optimization goals, not timeouts or permission to omit tests. Every material cost increase needs a concrete justification. Routine cost must not grow merely because additional unrelated features are certified.

### D10 — Governance and extensibility

Engineering Workflow owns policy; this blueprint owns architecture; one canonical registry owns selection/inventory; GitHub Actions owns execution/evidence; release gate owns enforcement. Avoid duplicating authority. Within approved scope agents apply the established rules without additional owner checkpoints; retain lead/owner authority over architecture, risk, verification strategy, material contract changes, high-risk certification and production authorization. New coverage MUST be registered with dependencies and protected contract. Lightweight contracts MUST prove coverage cannot silently disappear, unknown changes fail closed, and targeted checks cannot bypass release enforcement. Prefer testing meaningful guarantees over sealing incidental step positions. Update this document only for material ratified changes; do not reopen unchanged decisions each cycle.

## 4. Verification selection contract

| Change class | Expected development selection |
|---|---|
| Documentation only | Applicable integrity/document checks; no unrelated runtime work |
| CI policy and agent instructions (this document, `docs/agent_directives/`, root `AGENTS.md`/`CLAUDE.md`) | Contract job: CI policy and instruction contracts; no database group |
| Contract suite outside the database inventory | Contract job, which runs the whole contract project |
| Marketing-only | Affected site checks/build/preview; no operational application certification |
| UI presentation | Affected component, application and dependency checks |
| Test-only / fixture | Changed tests and dependent consumers, with applicable runtime safeguards |
| Domain backend | Relevant static, unit, integration and downstream contracts |
| Cross-domain workflow | Affected domains and end-to-end business invariants |
| Migration | Schema/migration/RLS and dependent runtime coverage; dedicated isolation when needed |
| Shared critical infrastructure or unknown impact | Conservative broad/full verification as warranted |
| Production candidate | Comprehensive mandatory release inventory, exact final SHA, applicable cutover evidence |

Every qualifying CI decision must be attributable to the evaluated base/head range and registry version. PR impact includes the effective PR diff and merge integration context where applicable; main impact uses the actual integration delta. Missing base/range or classification must not yield a silent pass. Safety-sensitive changes to the selector, registry, workflow or release gate require verification of those controls themselves. Stable required-check outcomes must distinguish a justified not-applicable result from skipped, missing or failed required coverage.

Examples to prove during implementation: Short Pick fixture consumers; Adaptive Pick → Pack recovery/metering; Floor Planning → location consumers; OAuth → connection lifecycle/security; migration → schema consumers; shared dependency → all relevant domains. This is a minimum acceptance sample, not the complete registry.

## 5. Release-cycle reference (use within existing gates)

Do not create a new manual approval ceremony. This checklist is a compact reference for the existing REVIEW/VERIFY and RELEASE stages; automate its checks where practical.

**Before integration**
- [ ] Scope, base/head and changed contracts identified; canonical impact selection includes downstream consumers and safe fallback.
- [ ] Required development checks pass; reused evidence is attributable and unaffected. Existing baseline defects are explicitly attributed under the engineering workflow, not silently waived.
- [ ] Independent safe failures collected together; prerequisite failures stop dependent work. No unrelated fixes or repeated tests without justification.

**Before production authorization**
- [ ] Final release SHA and intended release scope established; no unresolved mandatory failures.
- [ ] Comprehensive release certification succeeds for the exact SHA; required security, migration, fresh-install, runtime and cross-domain coverage retained.
- [ ] Applicable cutover coverage established across the full undeployed range; no reliance on missing/skipped/targeted-only evidence.
- [ ] Owner explicitly authorizes deployment and production migrations; existing release gate verifies trusted evidence, SHA and applicable safety conditions.

**After deployment**
- [ ] Verify deployed version, migration status and health; follow safe recovery procedure if needed.
- [ ] Record outcome, relevant run links and material follow-ups in existing authoritative records; no duplicate certification report required.

## 6. Performance targets and measurement

| Category | Feedback target |
|---|---:|
| Documentation only | <1 min |
| Small UI correction | 1–3 min |
| Targeted backend/fixture correction | 2–5 min |
| Standard feature PR | 5–10 min |
| Cross-domain/high-risk change | 10–15 min where feasible |
| Comprehensive release certification | As required by safety and coverage |

Track both wall-clock feedback and total runner-minutes, including setup and all applicable jobs. Compare representative changes before/after; separate actual billing from runner time and account for scheduled sweeps. Example only: five 25-minute PR runs plus one 25-minute main run = 150 minutes; six 5-minute targeted runs plus one 25-minute release certification = 55 minutes (63% reduction for that example). Not a measured saving or commitment. A slower safe verification is preferable to a fast unsafe one.

`CI_MEASUREMENT` reports elapsed, runner, setup, retry and critical-path minutes separately, labelled by workload. Compare only runs of the same workload: benchmark CI changes on comparable workloads, and report actual release workloads separately. Frontend tests keep one worker until hosted runs prove two are stable; `ci-ui-modules.yml` offers a manual run for that measurement, which is never evidence.

## 7. Implementation direction for #1360

The following is a proposed execution sequence derived from the ratified architecture, not a claim of completed work. Keep it bounded to CI/CD; reuse existing scripts and tests. The exact implementation design and scheduling cadence follow the focused gap analysis.

| Stage | Deliverable / acceptance |
|---|---|
| A — Focused gap analysis | Inventory current triggers, required checks, registry/harness, build/setup costs, cutover and deploy enforcement; identify minimal changes and baseline metrics. |
| B — Impact selection | Extend canonical registry and conservative selector; prove domain/dependency/fixture mapping, changed ranges, unknown fallback and coverage completeness. |
| C — Efficient execution | Automatic PR/main selection; group compatible execution, preserve isolation, collect independent failures, avoid unrelated previews, cancel superseded work, improve actionable reports and supported action versions. |
| D — Release enforcement | Separate full exact-SHA certification from development evidence; preserve cutover semantics and owner-controlled CD. Prove trusted success, wrong-SHA rejection, partial/failed/skipped/targeted rejection and safe transition of required checks. |
| E — Acceptance and rollout | Verify changed CI contracts, representative selection/execution scenarios and comprehensive release path. Measure before/after; update Engineering Workflow cross-reference and close only on accepted evidence. |

Stages are implementation boundaries, not additional workflow gates. Combine compatible work and verification. No disabling existing branch protection or release enforcement while transitioning. Scheduled full sweep cadence, safe grouping boundaries, exact job names and registry schema are implementation details still to be established. No new platform or broad product refactor.

**#1360 rollout governance note (2026-12-12).** Authenticated owner-side `gh` checks found `main` branch protection HTTP 404 (unprotected) and no active branch rulesets. No required-check migration is needed now. Before relying on automated merge enforcement, the owner should enable a rule for `main` requiring the stable `Development verification gate` and `validate-modules` checks, require PR review or the approved solo-developer equivalent, and prevent direct bypass except the intended owner emergency route. This is a recommended repository-settings decision, not a setting changed by #1360. The weekly Sunday 02:30 UTC comprehensive sweep is a configurable starting cadence: it exposes latent unselected coverage without making every development push pay for full certification. Measure its runner cost and failure yield before changing frequency.

## 8. Current roadmap and preserved handoff (as of workshop)

1. **#1360 — CI efficiency v2:** active priority; D01–D10 approved. Workshop complete; bounded gap analysis next.
2. **Release A:** PR #1359 merged to `ab5d91f2120d3ec205e04b6e3e5e0595fbd8d6dc`; not production-deployed at the last verified state. Main certification failed `OVERLAP_NOT_ESTABLISHED`. Agent reports a test-only fix enabling the existing fresh-snapshot option in `free-stow-concurrency.rc02.test.ts`; three targeted passes and 20/20 suite pass, disposable cleanup and diff integrity pass. Fix remains separate pending integration and release certification. Preserve this local evidence and correction; do not omit it through CI reclassification.
3. **#1076 — Shopify privacy compliance:** next after safe Release A; mandatory before Shopify App Review.
4. **Remaining S8.1–S8.4**, then Release B. Preserve original continuation WIP.

This section records the handoff, not permanent design constraints; update live execution status in the relevant issue/roadmap rather than re-ratifying the architecture.

## 9. Existing authoritative references

- `docs/agent_directives/engineering_workflow.md` (v5.2 at workshop baseline)
- `.github/workflows/ci-security.yml`, `.github/workflows/ci-ui-modules.yml`, `.github/workflows/fly-deploy.yml`
- `scripts/ci/db-regression-targets.json`, `scripts/ci/release-gate.js`, `scripts/ci/cutover-impact.js`
- `scripts/with-test-db.js` and existing network isolation, database safety and CI contract tests
- [#1347 — previous targeted verification initiative](https://github.com/MiladArbabi/SynchroFlow/issues/1347), [#1360 — current initiative](https://github.com/MiladArbabi/SynchroFlow/issues/1360)

**Release principle:** retain the strongest necessary evidence, execute only what the change and release require, and never reduce safety to reduce cost.
