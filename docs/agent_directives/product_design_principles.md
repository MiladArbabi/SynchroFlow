# Product Design Principles

- **Version:** 1.4. **Adds SMB-LANGUAGE-01 (2026-12-27): requirement and the release wording approved by the owner.**
- **Previous baseline:** v1.3, ratified by the owner 2026-12-24, adding CONTEXT-VISUAL-01; v1.2, accepted by the owner 2026-12-24, adding the canonical product vocabulary and SCAN-UX-01; v1.1, accepted by the owner 2026-12-22, from the owner-ratified governance improvements; v1.0 ratified by Milad 2026-12-04 (`SF-PRODUCT-DESIGN-PRINCIPLES-001`, `SF-SELF-SERVICE-HELP-AUDIT-001`), with the dated owner directions below.
- **Scope:** Product workshops, material workflow and UX decisions, acceptance criteria and relevant verification across LaSyncro.
- **Execution governance:** [Engineering workflow](engineering_workflow.md) and [agent operation guidelines](agent_operation_guidelines.md) retain their authority over execution, safety, evidence and approvals. This directive supplies the product design criteria; it grants no implementation or release authorization.

## North star

**Enterprise-grade capabilities. Consumer-grade usability.**

Win the Shopify-first SMB warehouse market through exceptional ease of understanding, ease of use, operational efficiency and low cognitive load.

**Complexity belongs in the system, not in the operator's experience.**

## Canonical product vocabulary — owner ratified 2026-12-24

The merchant-facing name of each action and place, with its short description.

| Term | Description |
|---|---|
| Receive | Receive incoming stock. |
| Stow | Place items in bins. |
| Pick | Pick order items. |
| Pack | Pack orders. |
| Ship | Ship orders. |
| Count | Count and correct stock. |
| Returns | Manage returns. |
| Scan Info | View product details. |
| Replace | Find replacements. |
| Problems | Resolve reported issues. |
| Floor Plan | Organize your warehouse. |
| Overview | View warehouse activity. |

Binding principles:

- **One action, one term.**
- **Fewest effective words**, without sacrificing clarity.
- **Consistency** across desktop, smartphone and future native.
- **Accessible hover or tap explanations** where beneficial.
- **No technical identifier or route renaming.** This vocabulary governs what merchants read, not code, data or addresses.

### SMB-LANGUAGE-01 — words a small merchant understands — requirement and release wording owner approved 2026-12-27

Everything a merchant or operator reads uses the everyday words of a small or medium-sized shop: labels, statuses, reasons, alerts, errors and Help.

- **Name the situation, not the mechanism.** "Out of Stock", not "inventory constraint" or "oversell".
- **Say what happened, why it matters and what to do next.** Leave out what the reader does not need.
- **No internal terms:** constraint, projection, reconciliation, allocation, exception codes, raw status values.
- **One meaning per word,** using the vocabulary above, on every device.
- **Be exact about what is promised.** For an order that can be released (wording owner approved 2026-12-27): "Ready to release. Stock is checked and set aside when released."

New and changed wording MUST meet this rule. Existing wording is corrected when its screen or message is next changed.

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

## MOBILE-UX-01 — responsive operational workspaces

Measure the space available to the task, including navigation, safe areas and the keyboard. Use the existing module breakpoints. At narrow widths show one working area at a time. Keep the current selection, filters, progress and return point when switching. Keep the next action visible or within easy reach.

Let the whole page scroll: a mobile workspace grows with its content and neither lists nor Pulse containers scroll on their own (mobile scroll rule, UX-CONSISTENCY-01). Let labels wrap and reflow columns into labelled rows. Avoid horizontal scrolling for lists and nested scroll areas. Preserve intentional spatial navigation for maps and independent lanes on wide boards. Keep controls at least 44 × 44 CSS pixels on touch screens, with readable labels, visible focus and a logical keyboard order. Never conceal a necessary action to fit the screen.

Check first use, long names, many rows, errors, retries and return from details on a phone and at both sides of the layout breakpoint. Test light and dark themes, zoom and keyboard operation. Verify the last row, the primary action and the result of a selection by interaction.

## Binding rule — canonical component reuse

Ratified 2026-12-09 (SF-S8-FIND-REPLACEMENT-001). This is a binding rule, not
a preference: it applies to every new or reworked surface and is verified in
review alongside principles 5 and 8.

- **Reuse rule:** UX-CONSISTENCY-01 (engineering workflow). A native MUI
  primitive is used only where no canonical equivalent exists.
- **The canonical set, by purpose:**
  | Purpose | Use |
  |---|---|
  | Entity/task modal shell | `EntityDetailModal` (`@lasyncro/shared/ui`) — header, subtitle, body, `footerActions`, and `entityId: null` to suspend |
  | Confirming an irreversible step | `DecisionConfirmationModal` |
  | Buttons and text actions | `ActionButton` (`@lasyncro/shared/ui`; `@lasyncro/problem-center` still exports it) / `TextLink` |
  | Message inside a surface | `InlineNotice` (`@lasyncro/shared/ui`) |
  | Consent or single checkbox | `CheckField` (`@lasyncro/shared/ui`) |
  | Choosing bins for a count | `BinPicker` (`modules/wms/src/ui/components`) |
  | Scanner input | `ScannerField` (`modules/wms/src/ui/components`) |
  | Warehouse spatial presentation | `IsometricCanvas`, with its own selection, pulse and `destinationHighlight` grammar |
  | Filter chips | `FilterChipGroup` |
  | Searching a list | `ListSearchField` |
  | Paging a list | `ListPagination` |
  | Filter or sort on a phone | `CompactSelect` |
  | Comparable metrics | `MetricGrid` |
  | Short state label | `StatusPill` |
- **Reusing the shell does not relax behavioural guarantees.** Focus order,
  suspension, and close/dismiss guards for pending or uncertain operations are
  preserved exactly when a surface migrates onto a canonical component. A
  pending consequential operation stays undismissable.
- **A bespoke variant** is extended from the canonical component rather than
  forked, with the reason recorded in the issue contract.
- **Semantic treatments are reused, not re-invented.** For example a confirmed
  spatial target takes `IsometricCanvas`'s existing green `destinationHighlight`
  tone rather than a new colour.

## SCAN-UX-01 — one smartphone scanner — owner ratified 2026-12-24

Binding for every smartphone workflow, including all future ones, and the interaction future native apps follow.

**One shared component** (`apps/frontend/src/phone/PhoneScanner.tsx`, built on the warehouse `BarcodeScanSurface` and `ScannerField`). No workflow builds its own scanner or its own scan feedback. A workflow supplies only its instruction, the barcode types it expects and its domain rule.

**Interaction contract:**

- One tap turns the camera on for the scanning session. Readable, unambiguous barcodes are then captured automatically, with no further tap or confirmation.
- A green pulse marks the barcode (or the scanning frame when its position is unknown) only after the server has accepted it, with the shared message, sound and vibration.
- A barcode that cannot be read is retried silently. Only a barcode under the mark in the scanning frame is captured. Two different barcodes in the frame capture nothing, until position shows that only one is left (CAM-6).
- A barcode held in view is captured once. It is captured again only after it has left the view and been shown again.
- While an outcome is pending, and while the connection is lost, nothing is captured. Capture rearms only after an authoritative outcome and safe recovery.
- The camera stops on leaving the screen, on backgrounding (starting again takes a tap) and when the session ends.
- Typing a code is always available and follows the same path as the camera.
- Reduced motion keeps the highlight and drops the animation.
- The camera is used on phone pages only, never on desktop pages.

## CONTEXT-VISUAL-01 — show the place, then the product — owner ratified 2026-12-24

Binding for every smartphone workflow that sends a worker to a place for a product: Pick first, then Count, then Stow.

| Step | The screen shows |
|---|---|
| Location | The warehouse map, read-only, with the target bin highlighted |
| Product | The product or variant image, large, with the quantity that matters now |

- **The change is automatic.** An accepted scan replaces the map with the product, without navigation or scrolling. The scanner, the feedback and the primary action stay where they are.
- **One map.** `IsometricCanvas` with its existing colours, `destinationHighlight` tones and geometry: `suggested` until the server accepts the bin, then `confirmed`. A phone changes only the size, the fit and the interaction. No second renderer, colour or highlight meaning.
- **One component.** `apps/frontend/src/phone/PhoneTaskVisual.tsx`. It fetches nothing and decides nothing.
- **It never blocks work.** Without a map position the bin code is shown large; without an image, the existing package icon.
- **Instructions come first.** The visual takes only the height that is left, and is the first thing to go. Place, product, variant and quantity are always also in text.
- **Count never shows recorded stock** on the visual or anywhere else.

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
