# Release D: cancellation warning on handover

Same-session evidence (`SAME_SESSION_VERIFY`), 2026-12-29, `feat/release-d` on `d01d75493`, uncommitted. **Independent delta review is outstanding.**
Rule: shipping decision contract, amendment A3.

| Place | Change |
|---|---|
| Packed orders | A cancelled order is marked on its card; the bulk confirmation names the cancelled orders |
| Outbound | "Order cancelled" follows `order_fulfillment_status`, beside the warehouse state, in the list and the detail |
| Handover | Unchanged. Nothing is refused; permissions, carrier events, manual fallback, inventory and Shopify writeback code are untouched |

The database case cancels a really packed order with the registered `orders/cancelled` projection handler; no warehouse status is written by hand.

| File | What it shows |
|---|---|
| `red-ui.txt`, `red-integration.txt` | Before the correction |
| `green-ui.txt` | 18 Packed orders and Outbound suites, 178 passed |
| `green-integration.txt` | Final source, throwaway database: parcel dispatch and Outbound read model suites, 31 passed |
| `tsc-web.txt` | 19 errors, the recorded baseline |
| `source-fingerprints.txt` | SHA-256 |

## Limits

- No browser, signed-in or visual check.
- Packed orders warns from the list it loaded; an order cancelled while the list is open shows after it is read again.
- Single-order and single-package handover rely on the card warning; they have no confirmation step.
- Phone handover and the order-wide ship action on a batch show no warning; they were not in this correction.
- The outbound export does not show cancellation.
