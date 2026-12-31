# MAP-05 P6-B, correction C3: revenue and timezone (2026-12-30)

**Status: complete locally, uncommitted; returned for independent delta certification.** Rule: map decision contract v1.50, TZ-5. Evidence class: `SAME_SESSION_VERIFY`.

| Check | Result |
|---|---|
| Server, before (`red.txt`) | 7 failed, 8 passed |
| Contract, before (`red.txt`) | 7 failed: the function did not exist yet |
| Contract, final source (`green.txt`) | 3 suites, 75 passed |
| Server, final source (`green.txt`) | 9 suites, 184 passed: C3, OV-DATA-03, Pulse, C2 settings and ingestion, cutoff, AMD-2 financials, Outbound, dispatch |
| Types | Backend compiled in the disposable runner without an error. No web file changed, so the C2 result of 19 is reused, not rerun |

**C3-1.** Overview was the only reader of `revenue_projection_daily`. It now adds up the sales of today and yesterday from `orders` and `order_revenue_units_net`, between moments of the Shop Clock. No sale moves when the timezone changes, so nothing has to be recalculated at install, reconnect or reinstall, and a read that overlaps the change has one timezone with its own revenue. The meaning is unchanged: net of refunds, paid orders, by the moment of the order. The query covers two days; `orders` has an index on shop and moment. No query plan or timing was measured.

**C3-2.** The stored daily rows are still written. Their day now comes from `readShopDayStart` in the Shop Clock; Postgres only finds the last day that had begun. The difference was real: for St John's on 29 October 2006 Postgres put a sale in the repeated hour on the day before. The one `AT TIME ZONE 'UTC'` left in that file is the C2 search window for rows that may be out of date; it decides no sale's day and was not changed.

**How to read the seven failures before.** Four are the reported defect or its overlap and recovery forms. "Reinstall after an erasure" and "another shop" failed because Overview waited for the projection; no leak between shops was found. The seventh is St John's.

**Changed existing assertion:** `OV-REV-06` put invented rows in the daily table and expected Overview to read them. It now creates the sales, with the same expected answers, and a wrong stored row that must be ignored.

**Frozen C2 files changed:** the three product files in `fingerprints.sha256`; their C2 fingerprints no longer match. Migration 0301 and its security exception are untouched.

**Correction to the new test before the fix:** the first run expected wrong day lengths for St John's (24:01 and 24:59 instead of 24 and 25 hours). The 28 October case was dropped, the 29 October case corrected, and the failing run repeated on the old source.

**Limits**
- After a reconnect the stored daily rows keep the old days until the next projection. Nothing in the product reads them now.
- The demo seeds `seed_reviewer.ts` and `seed_reviewer_activity.ts` write daily rows for the reviewer shop. Overview no longer shows those amounts, only the seeded orders. Check this before the Shopify review; the seeds were not changed.
- The launcher ends with exit 1 although every test passes: its last check finds `synchroflow_test_1utt_35xlvzkg44_f7a72175766a`, a test database of another run with two open connections. It was left alone. The databases of these runs were dropped.
- Not checked signed in or on a rebuilt runtime.

**For the consolidated release regression, not part of C3:** the outdated entitlement mock in `wms-display-commercial-access-gh1219` F, the catalog privilege regression `catalog-lifecycle-gh1262` M1a to M1c, and the superseded side navigation assertions in `commercial-readiness-gh1209`.
