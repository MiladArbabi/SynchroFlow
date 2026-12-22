# Shopify fulfillment-triggered orders/updated — certification preparation

Date: 2026-12-20
Branch: feat/launch-readiness-l2, HEAD f0377f2f63a6d949039be87fcd0c350b11ffb5ed (work uncommitted)
Status: locally verified. Not CI certified, not released, not production accepted.

`milestone-ledger.md` belongs to GH-1381's uncommitted work and was not updated.

## Local verification

| Check | Result |
|---|---|
| Integration, 13 suites in one disposable database | 140 passed, 3 skipped |
| Amendment planner and webhook subscription contract | 38 passed |
| Privacy ingress contract | 3 passed |
| Commercial surface parity contract (run after the Help edit) | 19 passed |
| Backend typecheck | clean |
| Affected test typecheck | one pre-existing error, below |
| `git diff --check` | clean |
| Disposable databases left | 0 |

The 3 skips are mode-gated cases in `pack-recovery-certification.test.ts`; this source has neither the
temporary commit refusals nor the disposable overlay they require.

Pre-existing type error: `order-update-receipt-recovery.test.ts` TS2322 (UUID template type), line 433 with
all tracked files at HEAD content and line 439 in the worktree. Same statement, not introduced here, not changed.

Not run: full repository suite, `registered-worker-lifecycle`, CI.

## API version

| Where | Value |
|---|---|
| Local `.env`, `.env.example` | 2026-04 |
| `shopify.app.toml` webhooks | 2026-04 |
| CI and integration tests | 2025-04 |
| Production runtime, as recorded in `monetization_billing_playbook.md` §38.9 (not re-checked) | 2025-07 |

Shopify's versioning page lists 2025-10 and older as retired and says a retired version is served by the
oldest accessible stable one. If production still requests 2025-07, it is served 2026-01. The
`X-Shopify-API-Version` response header states the version actually used.

`RefundAgreement.refund` (`Refund!`, not marked deprecated, `read_orders`) is documented for 2026-04. It has
not been checked against the served version or a real store.

## Modified query

`GET_ORDER_AGREEMENT_PAGE_QUERY` in `apps/backend/src/services/shopify/shopify.queries.ts`. The only change:

```graphql
... on RefundAgreement {
  refund { id }
}
```

The full query text is embedded in `verify-agreement-query.mjs`, generated from that constant.

## Store verification (step 1 executed 2026-12-22; step 2 not executed)

`verify-agreement-query.mjs` runs inside the backend runtime that holds the acceptance store's installation.
It sends only this query, uses the stored access token only if unexpired, never refreshes or writes, and
prints no token, amounts, identifiers of orders or customer data. Run from `apps/backend` in that runtime,
feeding the file on stdin:

```bash
node --input-type=module - STORE.myshopify.com 1 < verify-agreement-query.mjs
```

1. Order id `1` (no such order): accepted query means `httpStatus` 200, `errors` null, `orderFound` false.
2. Repeat with the numeric id of an order that has an amount-only refund, and one with a line refund.

`NOT_RUN` means the stored token had expired. Obtaining a fresh one rotates credentials through normal
product use, which is the owner's decision.

Exercised so far only for syntax and control flow with stubbed database, decryption and network.

## Mandatory production acceptance

Production run 2026-12-22 on order #1011: 1, 4 and 6 (one address) satisfied; 2 and 3 blocked by defect
AMD-1; 5 and 7 not run. See `milestone-ledger.md`, "Order-amendment production acceptance".

| # | Obligation | How |
|---|---|---|
| 1 | Shopify accepts the agreements query at the served version | step 1 |
| 2 | An amount-only refund yields a `RefundAgreement` with its refund id (`hasRefundId`) | step 2 |
| 3 | Each refunded line has REFUND or RETURN sales with the matching quantity | step 2 |
| 4 | `orders/create` or `orders/sync` shows a custom line with `variant` or `variant_id` null | real order |
| 5 | A fulfilled custom line reads `variant` null and `unfulfilledQuantity` 0 | real order |
| 6 | REST-stored and GraphQL addresses format identically | real order |
| 7 | A fulfilled order's `orders/updated` is processed and the order is not held | after deploy |

If 2 fails, the request stays open and alerts; nothing is held. If 1 fails, every `orders/updated`
attribution fails: do not release.

## Help

`orders/understand-order-flow.mdx` gained a section on Shopify changes and the three alerts. Publish it only
with the release that ships this behavior. Billing, returns, inventory and sync articles make no statement
this change contradicts (checked by search, not a full Help review).

## Known limits

- An amount-only refund does not change merchandise net revenue.
- Refunds on an order with a post-cutoff increase or a held pending amendment keep retrying.
- A second post-pick reduction may overwrite recovery task ids.
- The recovery tenant cursor is in memory.
- No route was found that imports the webhook replay controller.

## Worktree fingerprint

SHA-1 of the per-file `shasum` list of every modified or untracked file except this one:

```bash
git status --porcelain -uall | grep -v docs/evidence/launch-readiness/l2/shopify-order-amendment-certification.md | cut -c4- | LC_ALL=C sort | while IFS= read -r f; do shasum "$f"; done | shasum
```

`8ed114b44efc579c52476606c915b2b09d2bc755` over 52 files. All 33 GH-1381 file hashes unchanged.
