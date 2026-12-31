# MAP-05 P6-C: final frontend corrections (2026-12-30; map contract v1.52, C1 to C5)

**Status: implemented locally, uncommitted, returned for independent delta certification.** `feat/release-d` at `d01d75493` with WIP. Evidence class: `SAME_SESSION_VERIFY`.

Files: [patch](p6c.patch), [fingerprints](fingerprints.sha256), [RED](red.txt), [GREEN](green.txt), [typecheck](typecheck.txt).

## Confirmed findings and changes

| Finding (from source, shown by RED) | Change |
|---|---|
| A constraint-only link opened Order Pool | `laneFromLink`; the lane follows link changes |
| Coaches showed while preferences loaded or failed | `useSpotlight` reports dismissed until the flags are known, so every surface gets the Overview guard |
| System mode on a dark OS showed the dark logo | Resolved mode, as in `ThemeToggle` |
| No shell shortcuts | `utils/shellShortcuts.ts`; Ops trigger handler; `SidenavShortcut` |
| Totals in a sentence, lane headings and a strip | One `MetricGrid` with six totals |

## RED and GREEN

RED: 15 passed, 7 failed, 22 run; the shortcut suite did not load (module missing). Five suites failed.

GREEN: 24 suites, 295 passed, 3 failed, 298 run. The 3 failures are in `WmsOperationsPage.countCompletionExit` and are the same with the previous `useSpotlight.ts`. Two existing Order Flow tests needed `MetricGrid` added to their `@lasyncro/shared/ui` mock. A first, broader run was stopped for time, and the Overview, suppliers-portal and floor-planning suites did not finish inside their cap. The full new set passed inside the 24.

Typecheck (`tsc -p tsconfig.json --noEmit`): 25 diagnostics against the recorded 19; none names a file of this patch. The six extra were not traced.

## Readings and limits

- `Blocked · unbatched` stays beside the pool: it counts something else than `Blocked`. The blocked groups keep their counts.
- Stock filter and sort are unchanged: no second consumer is named, so nothing was extracted. `stock-workspace-inv03` passed.
- Coaches: one per surface by source reading; no new test across progression.
- **Browser delivery of Cmd/Ctrl+Shift+O and +B is not verified.** Both are browser bookmark shortcuts in some browsers. The tests fire synthetic events. No other chord was chosen.
- The Ops chord binding is covered by a source check, not by pressing it on the rendered console. The sidebar chord has no AppLayout test.
- The login logo is unchanged.

## Signed-in acceptance, still open

The five passes in the [regression contract](../../../../blueprints/overview-isometric-map-regression-contract.md), plus: the six-tile grid's height at 375 px and 1211 px.
