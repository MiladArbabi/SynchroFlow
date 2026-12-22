-- GH-1076: founder recovery of ONE stopped Shopify erasure request. Run with migration credentials,
-- only after the cause is fixed and the owner has authorized this request:
--   psql -X --single-transaction -v ON_ERROR_STOP=1 -v shop_id=ID -v request_id=UUID -f <this file>
-- It re-opens Shopify's own request. It proves nothing and erases nothing: the worker picks it up and
-- the unchanged period, replay and credential gates decide. Expect exactly "UPDATE 1"; 0 = refused.
-- Historical cases are never eligible (they need a new owner authorization through their own command).
SELECT set_config('app.current_tenant', :'shop_id', true);
UPDATE public.shopify_privacy_requests r SET status = 'PENDING', error_code = NULL, attempt_count = 0,
    next_attempt_at = now(), deadline_at = now() + interval '48 hours', lease_expires_at = NULL,
    escalation_notice_attempts = 0, escalation_notice_next_at = NULL, escalation_notice_lease_until = NULL,
    escalation_notified_at = NULL, escalation_notice_error = NULL, updated_at = now()
  WHERE r.id = :'request_id'::uuid AND r.shop_id = :'shop_id'::integer AND r.status = 'ESCALATED'
    AND r.db_redacted_at IS NULL AND r.payload_sha256 IS NOT NULL AND r.shopify_triggered_at IS NOT NULL
    AND r.error_code IN ('PRIVACY_RETRY_EXHAUSTED', 'PRIVACY_DEADLINE_EXCEEDED', 'SHOP_ERASURE_RESIDUAL')
    AND (r.topic = 'shop/redact' OR (r.topic = 'customers/redact' AND r.customer_numeric_id IS NOT NULL));
