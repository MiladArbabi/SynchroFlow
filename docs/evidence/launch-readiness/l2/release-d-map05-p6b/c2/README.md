# MAP-05 P6-B, correction C2: one shop timezone (2026-12-30)

**Status: complete locally, uncommitted; returned for independent security and delta certification.** Two sessions: the first stopped at the migration guard, the second had the owner's ratification for `shops.timezone`. Rules: map decision contract v1.49, TZ-1 to TZ-6. Evidence class: `SAME_SESSION_VERIFY`.

| Check | Result |
|---|---|
| Interface and contract, before (`red.txt`) | 56 failed, 15 passed |
| Server, before (`red.txt`) | 35 failed, 3 passed |
| Interface and contract, final source (`green.txt`) | 132 suites: 1798 passed, 5 failed, all five in `commercial-readiness-gh1209` (below) |
| Server, final source (`server.txt`) | 24 suites pass, T1 to T7 and the neighbours. Run 1: 230 of 240 cases; the 10 failures were fixtures and one suite could not load. Run 2, same product source: those four suites pass, 397 of 402 in all. The other 5, in 3 further suites, fail the same way on the source from before C2 |
| Security contract | 54 passed; before the exception 2 failed: admitting 0301, and refusing it when it changes nothing. The other refusals already held |
| Types (`tsc-web.txt`) | Backend: compiled in the disposable runner without an error. Web: 19 with Overview and Floor Planning from source, the same files and codes as the C1 baseline |

**Security contract.** The migration runner lets no migration after 0216 change the structure of `shops`, `integrations` or the two Shopify credential tables. `reconnectCatalogEvolution.ts` now has a second named exception, for the exact file name of 0301 only. It takes the state before, requires `shops.timezone` to be `character varying(100) NOT NULL DEFAULT 'UTC'`, changes three catalog values (`attnotnull`, `atthasdef`, the default), and requires the state after to be byte-identical to that. Refused by test: any other change of that column, another column, constraint, trigger, function, policy, grant, owner or row security, any change of the other three tables, another starting point, another migration, the way back, and no change at all. The rule for 0277 and for every other migration is untouched, and the security conditions of 0284 are still checked before and after 0301. On a real database the runner refused 0301 without the exception and accepted it with it.

**Release order.** 0301 first, then the code. Against the old column, a reinstall without a readable timezone is refused by the database. 0301 locks `shops` for the length of the migration.

**Before.** Many of these failures only say that a function did not exist yet, or that the column could not be empty. The behaviour itself failed in, among others, the revenue projection that Postgres refused and the period export without a reason.

**Migration 0301** (last number before it: 0300). `shops.timezone` may be empty and has no default. UTC marked as from Shopify is emptied, because it cannot be told from the old default and Shopify's own answer is stored nowhere. Merchant choices, UTC included, stay. 19 older names become current ones. The way back is refused while a shop has no timezone. Up, down on seeded rows, up again, and the refused way back pass on a disposable database. **After release, every shop with UTC from Shopify gets the To do row once.**

**Names.** On a disposable Postgres 16.10, all 418 names of Node 20.20 are accepted after normalization, with the same wall time in January and July; 18 of the older names are refused as they were.

**Work without a timezone.** A new shop has none, and `dispatch-s5` (pick, pack, departure) passes on such a shop.

**Frozen files changed:** `liveActivity.service.ts` (shop day as moments) and `OverviewFT2Page.tsx` (unknown departures as a notice in the corner; the map does not move). Their earlier fingerprints no longer match.

**Changed existing assertions:** `ops-console-d4c-account`: an admin now makes two reads, not one, and the test states that none is of privacy requests. `outbound-read-model.contract`: the two clock-change cases use the new predicate; expected answers unchanged. `reinstall-harness`: the timezone that Shopify answers can be set. `carrier-cutoff-p6b`: two cases used `Etc/GMT` offsets, which are no longer a shop timezone; they now use places with the same clock, and no expected answer changed. In the new `shop-timezone-p6b-c2` one line was removed: it called the finance export, whose address is switched off in the product.

**Not from this change, side navigation:** five cases in `commercial-readiness-gh1209` look for "Floor Planning" in the menu. UNIFIED-MAP-01, another uncommitted Release D change, hides that entry on purpose (`hidden: true` in `navBootstrap.ts`); the suite was not updated. These files are the same as before C2. The first version of this record said they were unchanged since HEAD; that holds for the component only.
**Not from this change, server:** `catalog-lifecycle-gh1262` M1a to M1c expect the database as of migration 0218. `first-entry-readiness` has one case that migration rules for locations refuse. **`wms-display-commercial-access-gh1219` F: the display answers 200 where the test wants 503 when the plan cannot be read; that needs its own look.**

**Only in the disposable copy:** a warehouse root row in `live-activity-spatial-truth-c2e`, and four frontend files let through by the runner, as in C1.

**Deviation:** the interface suites ran while the server suites of the old source were still running.

**Left alone:** quiet hours and the morning brief still use UTC without a timezone (scheduling); historical Analytics keeps its disclosed UTC fallback. A day with revenue that no stored order explains stays as it is after a change of timezone.

**Remaining:** independent security certification of the exception, the migration and the tenant boundary; independent delta certification; a signed-in and visual check on a rebuilt runtime; that production Postgres is version 16 and knows the same names (18 also lists NOT NULL as a constraint, and the guard would then refuse 0301); which spelling Shopify returns.
