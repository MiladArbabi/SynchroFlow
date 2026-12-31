# MAP-05 P6-B, correction C4: revenue arithmetic (2026-12-30)

**Status: complete locally, uncommitted; returned for independent certification.** Rule: map decision contract v1.51, TZ-5. Evidence class: `SAME_SESSION_VERIFY`. The patch is on top of [C3](../c3/README.md).

| Check | Result |
|---|---|
| Before (`red.txt`) | 6 new cases failed, the 6 existing ones passed |
| Final source (`green.txt`) | 5 suites, 131 passed: OV-DATA-03 with the new cases, AMD-2 financials, C3, C2 settings, Pulse |
| Types | Backend compiled in the disposable runner without an error. No web file changed; the C2 result of 19 is reused |

**R1, rounding.** An amended order has net revenue in six decimals, and Overview showed them: 10.004 and a difference of 0.008. A day is now rounded to two decimals after it is added up, and the difference is that of the two rounded days, both worked out by Postgres. 10.004 today and 9.996 yesterday give 10.00 and 0.00. The daily rows already round this way, by their column; their rounding was not changed. Tests also cover two sales of 5.002 and three of 3.335, which rounding per sale would get wrong.

**R2, duplicates.** `order_risk_snapshot` keeps a row per version, and the daily projection joined them all: one sale of 40.00 with three snapshots was stored as 120.00. Only the current snapshot, the highest version, is now joined. Overview has not used this join since C3 and already gave 40; its test guards that.

**Consequence for `at_risk_revenue` in the daily rows:** an order that was at risk and no longer is now counts as not at risk. Before, each earlier snapshot at risk added the sale again. The number of orders was already right.

**Unchanged:** which orders are paid, refunds, the tenant boundary, the days of the Shop Clock, and unknown apart from zero. Migration 0301, its security exception and GH-1396 were not touched.

**Limits**
- Stored daily rows that are too high are corrected when the shop's next projection runs. No row was repaired here, and nothing in the product reads them now.
- The launcher ends with exit 1 although every test passes, for the reason given in C3: a test database of another run, left alone. The databases of these runs were dropped.
- Not checked signed in or on a rebuilt runtime.
