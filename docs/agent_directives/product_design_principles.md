# Product Design Principles

- **Version:** 1.1. **Final text 2026-12-22 from the owner-ratified governance improvements; awaiting owner diff acceptance.**
- **Last accepted baseline:** v1.0, ratified by Milad 2026-12-04 (`SF-PRODUCT-DESIGN-PRINCIPLES-001`, `SF-SELF-SERVICE-HELP-AUDIT-001`), with the dated owner directions below.
- **Scope:** Product workshops, material workflow and UX decisions, acceptance criteria and relevant verification across LaSyncro.
- **Execution governance:** [Engineering workflow](engineering_workflow.md) and [agent operation guidelines](agent_operation_guidelines.md) retain their authority over execution, safety, evidence and approvals. This directive supplies the product design criteria; it grants no implementation or release authorization.

## North star

**Enterprise-grade capabilities. Consumer-grade usability.**

Win the Shopify-first SMB warehouse market through exceptional ease of understanding, ease of use, operational efficiency and low cognitive load.

**Complexity belongs in the system, not in the operator's experience.**

## Mandatory design principles

1. **Low cognitive load.** Show the information and decisions needed for the current task; keep internal complexity out of the operator's path.
2. **Self-explanatory workflows.** Make the current state, next action and expected result understandable without unnecessary training.
3. **Progressive disclosure.** Reveal detail, configuration and exceptional options when they become relevant.
4. **Minimum necessary interactions.** Remove redundant steps, inputs, decisions and confirmations while retaining consequential safety boundaries.
5. **Consistent interaction patterns.** Reuse established module patterns so operators can transfer what they already know.
6. **Context-aware guidance.** Use authoritative task, role and state context to guide the next useful action.
7. **Effortless error recovery.** Preserve valid work and context across mistakes and interruptions; make safe recovery clear without unnecessary repetition.
8. **Clear visual hierarchy and presentation.** Prioritize the active task, primary action and meaningful status; keep detail legible and accessible.
9. **Role-based simplicity.** Present the work and decisions appropriate to the user's authority; enforce authorization independently of presentation.
10. **Safe, intelligent automation.** Automate work when the system has sufficient authority and evidence; expose uncertainty and retain controlled recovery when it does not.
11. **Scanner-first interactions where operationally appropriate.** Keep scanning focused on the active operational task, with clear feedback and an accessible supported fallback.
12. **Self-Service by Design.** Enable users to understand, complete and recover from supported workflows through intuitive UX and appropriate self-service guidance, with human support when necessary.

## Applied simplicity rules — owner direction 2026-12-10

- Start from the simplest merchant mental model and interaction.
- Settle the complete essential journey before implementation: entry, primary action, meaningful status, recovery, success and closure.
- Handle retries, idempotency, recoverable interruptions and technical identifiers internally wherever safe.
- Expose operational uncertainty only when it requires meaningful user action.
- Prefer automatic, contextual feedback over mandatory completion clicks or separate screens.
- Preserve context and valid work across interruptions.
- Capture operational traceability automatically; avoid redundant operator inputs.
- Show factual operational data and distinguish requested, dispatched, completed and physically confirmed actions.
- Challenge every additional interaction against the needs of Shopify-first SMB operators.

Apply these rules within the existing workshop and acceptance criteria. They introduce no additional process gate.

## Layout and presentation

- **Symmetrical.** Align to the shared grid, with balanced columns, consistent spacing and equal treatment of equivalent elements.
- **Clutter-free.** Show one primary action and only what the current task needs. Remove an element that does not support a decision or action.
- **Preferably scroll-free.** Fit the primary task in the supported viewport where practical. Move detail and history into canonical contextual modals, not new pages or panels. Where content must scroll, give it one clear scroll owner and keep the primary action reachable.
- **Responsive through existing patterns.** Reuse the established breakpoints and list/detail behaviour in the [modules UX playbook](../playbooks/modules-ux-playbook.md), including its surface-specific scrolling contracts.
- **Accessibility takes precedence.** Never shrink text or targets, clip or hide content, or break zoom, keyboard, focus or screen-reader use to achieve symmetry or avoid scrolling.

## Binding rule — canonical component reuse

Ratified 2026-12-09 (SF-S8-FIND-REPLACEMENT-001). This is a binding rule, not
a preference: it applies to every new or reworked surface and is verified in
review alongside principles 5 and 8.

- **Never hand-build a surface a canonical component already owns.** Shells,
  controls and inputs come from the shared library; a native MUI primitive is
  used only where no canonical equivalent exists.
- **The canonical set, by purpose:**
  | Purpose | Use |
  |---|---|
  | Entity/task modal shell | `EntityDetailModal` (`@lasyncro/shared/ui`) — header, subtitle, body, `footerActions`, and `entityId: null` to suspend |
  | Confirming an irreversible step | `DecisionConfirmationModal` |
  | Buttons and text actions | `ActionButton` / `TextLink` |
  | Scanner input | `ScannerField` (`modules/wms/src/ui/components`) |
  | Warehouse spatial presentation | `IsometricCanvas`, with its own selection, pulse and `destinationHighlight` grammar |
  | Filter chips | `FilterChipGroup` |
- **Reusing the shell does not relax behavioural guarantees.** Focus order,
  suspension, and close/dismiss guards for pending or uncertain operations are
  preserved exactly when a surface migrates onto a canonical component. A
  pending consequential operation stays undismissable.
- **A bespoke variant needs a recorded reason.** If the canonical component
  genuinely cannot express the need, extend it rather than forking it, and
  record why in the issue contract.
- **Semantic treatments are reused, not re-invented.** For example a confirmed
  spatial target takes `IsometricCanvas`'s existing green `destinationHighlight`
  tone rather than a new colour.

## Applied patterns

These patterns apply principles 2, 4 and 7 and are implemented in Opening Inventory (#1341):

- **Unavailable data states its cause and the next action.** Never show "unavailable, refresh" alone when refreshing cannot fix the cause. Expose only a stable, classified cause from the backend (never raw provider text) and map it in the UI to plain guidance that names the exact place to go (for example **Settings → Connections**).
- **A consequential step that cannot be undone is confirmed with `DecisionConfirmationModal`.** The confirmation says what the step records and what it does not do yet. Reversible or low-impact steps are not confirmed.
- **Consent is worded as the merchant's own action, in plain language.** For example "Update Shopify to match my physical count", not internal truth or publication terminology.

## Self-Service by Design

Use three complementary layers:

- **Contextual in-app guidance:** explain the next action, prerequisites, meaningful status and safe recovery where the user is working.
- **Searchable /help knowledge base:** provide discoverable, task-focused instructions, explanations and troubleshooting linked to the relevant workflow.
- **Operational guidelines and best practices:** help merchants organize real warehouse work, avoid common mistakes and apply supported workflows effectively.

Prioritize intuitive UX first, documentation second and human support when necessary. Help complements a self-explanatory workflow; it does not justify avoidable complexity or replace a missing product capability.

Help content MUST reflect actual implemented behavior, including applicable roles, prerequisites, availability and recovery limits. Distinguish implemented pathways from unavailable, incomplete or planned behavior. Choose the appropriate guidance layer for a demonstrated user need; a missing article alone does not require new content or application work.

## Required workshop evaluation

Every material workflow and UX workshop MUST evaluate:

1. Is the next action immediately obvious?
2. Can a first-time operator understand the workflow without unnecessary training?
3. Can steps, decisions, inputs or confirmations be eliminated?
4. Can the system safely automate manual work?
5. Is the interaction consistent with other modules?
6. Can mistakes and interruptions be recovered from without unnecessary repetition?
7. Does the presentation serve the actual target ICP?
8. Can intended users complete and recover from the workflow through intuitive UX and appropriate self-service guidance, with human support available when necessary? Evaluate all three self-service layers above.

Evaluate the workflow through all three lenses:

- **Engineering correctness:** authoritative data, state transitions, permissions and failure behavior.
- **Operational efficiency:** necessary actions, scanning, handoffs and recovery effort in the merchant's real work.
- **User experience:** understanding, presentation, accessibility and confidence about the next action and outcome.

Record material findings and trade-offs in the existing workshop decision. Use them to shape acceptance criteria and relevant verification within the approved scope and test strategy. Verify the consequential interaction and recovery behavior at the appropriate layer; do not infer usability acceptance from source or backend tests alone. This evaluation adds no separate workshop document, test layer or certification gate by itself.

## Safety and scope boundaries

Simplicity MUST NEVER compromise inventory truth, authorization, security, reliability, accessibility or scalability. Preserve authoritative identity and custody, irreversible-action controls, and safe handling of uncertain outcomes when simplifying a workflow.

Existing certified modules MUST NOT be automatically reopened to apply this directive. Reuse valid evidence and preserve accepted contracts. Track non-blocking UX improvements separately in GitHub within the authorized tracking scope; prioritize Shopify App Review and safe merchant functionality. A design improvement is not authority to expand the active issue, change source or initiate a new release.

## Operational freedom and merchant-facing restrictions

Owner directives ratified 2026-12-11.

- Design for actual SMB warehouse practices. Do not require merchants to reorganize their physical operations around technical abstractions.
- Mixed-variant storage is supported. Digital unit identity uncertainty must not automatically invalidate known variant, location and quantity.
- Technical safeguards must not silently become business requirements. Before introducing a merchant-facing restriction, disclose its operational impact, the concrete risk and less restrictive alternatives, and obtain owner approval.
- Challenge existing restrictions that obstruct normal workflows, while preserving legitimate security, custody and data-integrity safeguards.
