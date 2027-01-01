# Release D: deployment conditions for migrations 0295–0301

Source: REVIEW-01 (2026-12-28), consolidated acceptance and the owner’s 2026-12-31 pre-staging brief. This checklist is pending. Production reads, migrations, deployment and corrections require their applicable authority.

## Production preflight

- [ ] Before authorizing production, verify the exact merged main SHA, full certification and applicable cutover evidence. Confirm the prior deployed revision and the recovery path if migration succeeds but rollout stops.
- [ ] Confirm the target PostgreSQL version, timezone catalog and migration guard compatibility, including 0296/0297 privacy privileges, 0298 layout groups and 0301’s pinned exception. Check D-RESTORE after any logical restore. Inspect the migration ledger and checksums read-only. Verify a fresh recoverable snapshot.
- [ ] Confirm the deployed Release C image can serve the migrated schema during rollout or establish an approved traffic hold. The 22-suite source rehearsal found no runtime failure. It did not cover mixed traffic or the deployed image. Account for D-API and null timezones, which can leave old period views empty and export dates blank. Do not assume a schema downgrade is available.
- [ ] Review D-LOCK, D-DATA, D-INTAKE, D-FLOW and D-TZ below. Inspect existing ambiguous warehouse addresses and their scan impact. Match the web and phone clients to the server supplying location scans. Document affected shops and dispositions before proceeding.
- [ ] Verify mandatory webhook subscriptions, founder access, restricted case storage and secure delivery. Keep automatic privacy completion disabled. Require documented manual shared-parcel review. Handle expired requests individually. Retain the inactive-alert reconciliation.
- [ ] Confirm the quiet window, watcher, cancellation authority and the owner’s separate production migration and deployment authorization. Use the gated Fly workflow on the certified main SHA.
- [ ] After rollout verify every running revision, migration status and health. Check signed-in setup, map and order flow, label resolution, return intake, supplier metrics, privacy routing and mandatory webhooks at the approved certification levels. Run D-RECON per shop, check timezone recovery, unexplained daily revenue and reviewer-demo revenue. Record any affected rows before seeking separate repair authority. Verify the marketing publication matches the serving version.

## D-LOCK: the migration can stall the whole application

- 0295 lifts forced row security on `suppliers`, `purchase_orders`, `receive_jobs`, `receive_job_lines` and `receive_exceptions`, which locks all five until commit.
- The production runner (`runMigrationsWithChecksum.ts`) also takes `ACCESS EXCLUSIVE` on `shops`, `shopify_app_installations`, `shopify_admin_credentials` and `integrations` for each pending migration.
- No lock timeout was found. A long transaction in front of the migration keeps those locks held while it waits.
- Before release: read the row counts of the five tables and check for long-running transactions. Release in a quiet period and watch the migration step. If it does not finish within 60 seconds, cancel it; it rolls back. **Owner-ratified for the entire 0295–0301 transaction.** The runner sets no lock or statement timeout. Before dispatch, assign a watcher and an authorized operator with a verified way to cancel the exact migration transaction. Time the batch from transaction start, including lock waits. At 60 seconds without commit, cancel the transaction, stop the release and verify rollback, the checksum ledger and forced row security before any retry. Do not rely on cancelling the CI job to prove database rollback.

Validated in a disposable database (`10-green-integration.log`): with a reader holding `receive_exceptions` and a 3-second test `lock_timeout`, the migration waited, an ordinary supplier read waited 2.1 s behind it, the migration gave up (`55P03`), and row security and figures were unchanged. Unblocked it ran in 38 ms on a few rows, which says nothing about production duration.

## D-RECON: reconcile supplier figures after deployment

Migrations run before the new code is deployed. A delivery closed in between is recalculated by the old formula and stays wrong until the next delivery.

1. Note the time the migration committed and the time the new release took traffic.
2. For each shop, run the query below read-only as `sf_app`.
3. Each returned row is a supplier whose stored figure differs from the ratified rules. Zero rows: reconciled.
4. A correction is a production mutation and needs the owner's authorization (SHIP-07).

```sql
\pset pager off
BEGIN READ ONLY;
SET LOCAL app.current_tenant = '<shop id>';
WITH po AS (
  SELECT supplier_id, actual_delivery_date - expected_delivery_date AS late,
         status = 'received' AND actual_delivery_date IS NOT NULL AND expected_delivery_date IS NOT NULL AS dated
  FROM purchase_orders WHERE status IN ('received', 'partially_received')
), timing AS (
  SELECT supplier_id,
         ROUND(100.0 * COUNT(*) FILTER (WHERE dated AND late <= 0) / NULLIF(COUNT(*) FILTER (WHERE dated), 0), 2) AS on_time_rate,
         ROUND(AVG(late) FILTER (WHERE dated), 2) AS avg_delivery_days
  FROM po GROUP BY supplier_id
), quality AS (
  SELECT p.supplier_id,
         ROUND(100.0 * SUM(d.units) / NULLIF(SUM(GREATEST(l.quantity_accepted + l.quantity_rejected + COALESCE(l.quantity_held_recoverable, 0), d.units)), 0), 2) AS defect_rate
  FROM receive_job_lines l
  JOIN receive_jobs j ON j.receive_job_id = l.receive_job_id AND j.status::text <> 'cancelled'
  JOIN purchase_orders p ON p.id = j.po_id
  CROSS JOIN LATERAL (SELECT COALESCE(SUM(e.quantity_affected), 0) AS units FROM receive_exceptions e
    WHERE e.receive_job_line_id = l.receive_job_line_id AND e.exception_type = 'defect' AND e.superseded_at IS NULL) d
  WHERE l.inspection_complete GROUP BY p.supplier_id
)
SELECT s.id, s.on_time_rate, t.on_time_rate AS expected_on_time, s.avg_delivery_days, t.avg_delivery_days AS expected_days,
       s.defect_rate, q.defect_rate AS expected_defect
FROM suppliers s
LEFT JOIN timing t ON t.supplier_id = s.id
LEFT JOIN quality q ON q.supplier_id = s.id
WHERE (t.supplier_id IS NOT NULL AND (s.on_time_rate, s.avg_delivery_days) IS DISTINCT FROM (t.on_time_rate, t.avg_delivery_days))
   OR (q.defect_rate IS NOT NULL AND s.defect_rate IS DISTINCT FROM q.defect_rate);
ROLLBACK;
```

Validated in a disposable database: it lists a stale supplier before the migration, nothing after it, and the supplier again when a figure is overwritten afterwards. It has not been run against production. `SET LOCAL` takes the shop id as a literal.

## D-DATA: older defect records

Before release, read-only: list delivery lines where a defect was recorded and `quantity_rejected` is 0. For those, the denominator may miss the defective units, so Defects can read too high.

## D-API: figures that changed meaning

- Returns CSV: `units_returned` now counts received units; refunded units are the new column `units_refunded`.
- Returns Overview API: `by_variant.return_rate_pct` is now `refund_rate_pct`. A web page left open from before the release shows it blank until reloaded.

## D-INTAKE: stock recorded before the intake and Stow limits

The new limits refuse new excess; they correct nothing already stored. Before release, read-only, per shop as `sf_app`:

```sql
\pset pager off
BEGIN READ ONLY;
SET LOCAL app.current_tenant = '<shop id>';
-- Order lines received more often than they shipped.
SELECT u.lasyncro_order_id, u.lasyncro_variant_id, j.origin, SUM(l.quantity_received) AS received,
       (SELECT SUM(x.quantity) FROM order_revenue_units x
         WHERE x.lasyncro_order_id = u.lasyncro_order_id AND x.lasyncro_variant_id = u.lasyncro_variant_id) AS ordered
FROM refund_execution_line_items l
JOIN order_revenue_units u ON u.lasyncro_revenue_unit_id = l.lasyncro_revenue_unit_id
JOIN return_jobs j ON j.return_job_id = l.return_job_id
   OR (l.return_job_id IS NULL AND j.lasyncro_refund_execution_id = l.lasyncro_refund_execution_id)
WHERE l.processed_at IS NOT NULL
GROUP BY 1, 2, 3
HAVING SUM(l.quantity_received) > (SELECT SUM(x.quantity) FROM order_revenue_units x
  WHERE x.lasyncro_order_id = u.lasyncro_order_id AND x.lasyncro_variant_id = u.lasyncro_variant_id);
-- Return Stow tasks that placed more than they held.
SELECT stow_task_id, lasyncro_variant_id, quantity, quantity_placed FROM stow_tasks
WHERE trigger = 'return_restock' AND quantity_placed > quantity;
ROLLBACK;
```

Neither query has been run against any database. They do not find stock credited without a matching movement: compare stock with the movement ledger using the existing projection rebuild in read-only mode. Stock over-credited by the old code is corrected by a count, with the owner's authorization.

## D-FLOW: return Stow is stricter

A return Stow needs one unit on record per item placed: a unit recorded as sent or returned, else one marked received whose receipt is closed with nothing deferred and no putaway or exception left. Shops whose returned units are only on record under an unfinished receipt or putaway are refused until that work is finished. Check how many such shops and tasks exist before release; no query has been run.

## D-SCHEMA: seven migrations, measured on acceptance (2026-12-31)

0295 to 0301 run in one transaction: 4.4 s wall, exclusive locks about 1.7 s on the acceptance copy (23 shops, no load). The ratified D-LOCK 60-second limit applies to the whole batch. The privacy postcondition must hold before migrating: check the grants on `privacy_erasure_active(text)` if production was ever restored from a logical dump.

## D-TZ: shops left without a timezone

Before release, read-only: count shops that 0301 will clear (`timezone = 'UTC'` with `timezone_source = 'shopify'`). After release, confirm each gets a real timezone from a Shopify sync or Settings. Until then week and month figures are unknown.

## D-RESTORE: after a logical restore (`pg_dump` / `pg_restore`)

Before any later migration, as the database owner. Cluster roles must already exist.

```sql
GRANT EXECUTE ON FUNCTION public.privacy_erasure_active(text) TO PUBLIC;
GRANT CONNECT ON DATABASE <database> TO sf_app, sf_shopify_reconnect_executor;
REVOKE TEMPORARY ON DATABASE <database> FROM PUBLIC;
```

All three were rehearsed on a restore of the pre-0295 backup (2026-12-31): database and function grant entries then matched the source exactly, and the seven migrations passed (rc 0, 300 migrations). Without the first they stop at `PRIVACY_DEFINER_HELPER_INVALID`; it only writes the default grant explicitly, which the postcondition requires. Volume snapshots need none of this.
