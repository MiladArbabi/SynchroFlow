# UX-COMPLIANCE-02 certification corrections — live browser evidence (2026-12-31)

`SAME_SESSION_VERIFY` by the implementer. Not an independent certification.

## Runtime
- Owner-authorized: rebuilt `modules/shared` and `modules/floor-planning`, then `l2ctl.sh stop local` / `start local` (processes only; database containers untouched, no migration or seed).
- `l2ctl.sh verify`: PASS (live), `feat/release-d` @ `d01d75493`, 237 uncommitted source files, fingerprint `f56e38f08fa69ba1610952935577bb0cedad98a884e1b8146359e3365df6707b`; still PASS after the checks.
- Synthetic Growth owner account (INV-04 seed shop), dark theme, expanded navigation where shown. Data actions: sign-in only; rows were selected, nothing released or saved.

## Results

| Screen | 375×667 | 390×844 | 1024×768 | 1440×900 |
|---|---|---|---|---|
| Order Flow | page is the one scroller; 10 rows of ~50px; select → "Release 1 order"; Blocked lane reads; nothing covered | same | page scrolls, lists grow; select → "Release 1 order"; nothing covered | bounded board, page does not scroll |
| Floor planning | map 420px; zoom/reset 44px and uncovered; zoom in and out work; location summary follows the map on the page | PACK-01 selected, inspector grows with the page | map 420px; all three bins and all controls uncovered | window-bound, rail beside map, nothing covered |
| Overview | — | chip "Shipped today · Unavailable"; one "Set shop timezone" row; no sideways scroll | same | same; no page scroll |

- All checked: no sideways scroll, `h1` 26px.
- 1440×720 Order Flow: pool list scrolls inside its lane (338px of 450px), page and document do not scroll: desktop bounding unchanged.
- The only other scrollable element found on phones is the closed Export drawer.

## Observed limits
- **Floor planning, phones, first map view:** the Zoom out button sits over the centre of bin PACK-01 (the 44px buttons are what reach that far). The visible part of the bin selects it. At 1024×768 and 1440×900 nothing is covered.
- **Touch targets below 44px** (not changed here): Floor planning overlay chips (26px), Edit layout, All zones, search field, Show labels, Legend, rail buttons (34–36px), Clear selection (24px); coach-mark Dismiss (12px); top-bar search input; blocked group heading (28px). Camera buttons on the shared map are 44px on touch.
- The covered-control sweep reports Floor planning/Overview bin buttons at 390 as covered by the map's own drawing; a hit test on each bin shape showed only PACK-01's centre is covered.
- Not checked: light theme, compact navigation, 768×1024 and other matrix sizes, 2D editor, Ops Console open, Stock/Items/other workspaces against the mobile rule, a capped (100-row) blocked read in the browser (tests only), real touch hardware.

## Final blocker correction (2026-12-31)

`SAME_SESSION_VERIFY`. Supersedes the "Floor planning, phones, first map view" limit above.
- Below `lg`, Floor planning and Overview draw the camera controls (zoom, reset, mirror, and Floor planning's refresh) in the map toolbar. From `lg` they stay over the map. Other map consumers are unchanged.
- Runtime freshness PASS after a local restart (database untouched): `d7787c4e0239d9225aa428b6ef3659749aa94063f70ee975fa62e2605b32daa7`.
- Floor planning 375x667 and 390x844: a tap at PACK-01's centre selects it; controls are outside the canvas; no sideways scroll. Zoom in and Reset respond (390).
- Overview 390x844: controls in the toolbar, no sideways scroll. Floor planning and Overview 1440x900: controls over the map, no page scroll.
- Zoom in/out 44x44, Reset 44px high (37px wide, unchanged).
- Not checked: Overview 375x667, Zoom out press, light theme, other matrix sizes, real touch.

**Deferred (owner):** smaller touch-target refinements, including every item under "Touch targets below 44px", Reset's 37px width, Mirror (15x22) and Refresh (28px).

## Camera Reset correction (2026-12-31) — returned for independent delta certification, NOT CERTIFIED

`SAME_SESSION_VERIFY`; `feat/release-d` @ `d01d75493` with WIP, nothing staged; no backend, dependency or database change.
- **Root cause.** Reset and zoom already returned to the fitted view. The canvas drew an unfitted default camera (`translate(420,120)`, zoom 0.9) until its first `ResizeObserver` report, and Reset did nothing in that interval (size still zero). This explains the earlier 55→83px PACK-01 reading, taken before that report. It predates the toolbar move.
- **Correction.** The shared canvas measures its box in a layout effect on mount, so the first painted view is the fitted one (N1, N4).
- **Regression test.** `IsometricCanvas.first-view.n4.render.test.tsx`: failed without the correction (`translate(420,120)` against the fitted camera), passes with it.
- **Checks.** Canvas, Overview and Floor planning suites 61/61 (727/727); map, frame and runtime-freshness contract suites 7/7 (83/83), no freshness failure this time, so the earlier one remains undiagnosed; frontend TypeScript 0; runtime freshness PASS `d48fd8c0…c3d7` after a local restart, data preserved.
- **Live (headless Chromium, synthetic Growth owner).** Floor planning and Overview at 375×667, 390×844, 1440×900: camera identical at load, after immediate Reset, after zoom in→out and after zoom in→Reset; PACK-01 selects; no sideways scroll. At 1440×900 the first view is at the largest zoom, so zoom in does nothing (N3).
- Not checked: light theme, other sizes, real touch hardware.
