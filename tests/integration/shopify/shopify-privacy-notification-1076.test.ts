/** M4 operator escalation: no merchant membership or real email transport. */
import crypto from 'crypto';
import db, { setTenantContext, systemQuery, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { sendPrivacyEscalation } from 'api-src/api/shopify/shopifyPrivacy.service';
import type { DeliveryTransport } from 'api-src/services/notifications/notificationDeliveryExecution.service';

afterAll(async () => { await db.destroy(); });

it('discovers and notifies an escalation after merchant memberships are gone', async () => {
  const shopId = await systemTransaction(async trx => {
    const id = await createTenantShop(trx, `privacy-notice-${crypto.randomBytes(5).toString('hex')}`);
    await setTenantContext(trx, id);
    return id;
  });
  const [request] = await withTenant(shopId, trx => trx('shopify_privacy_requests').insert({
    shop_id: shopId, shop_domain: 'erased.test.invalid', event_id: crypto.randomUUID(),
    topic: 'shop/redact', status: 'ESCALATED', error_code: 'EXTERNAL_ERASURE_OUTSTANDING',
  }).returning('id'));
  const id = String(request.id);
  expect(Number((await withTenant(shopId, trx => trx('shop_memberships').where({ shop_id: shopId }).count('* as n').first()))!.n)).toBe(0);
  const due = await systemQuery(db.raw('SELECT shop_id FROM public.list_due_shopify_privacy_tenants()'));
  expect(due.rows.some((row: { shop_id: number }) => Number(row.shop_id) === shopId)).toBe(true);

  const sent: string[] = [];
  const accepted: DeliveryTransport = async delivery => {
    sent.push(JSON.stringify(delivery));
    return { kind: 'accepted', providerMessageId: 'mock-only' };
  };
  expect(await sendPrivacyEscalation(shopId, id, accepted, 'founder@test.invalid')).toBe('sent');
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain(id);
  expect(sent[0]).toContain('EXTERNAL_ERASURE_OUTSTANDING');
  // Without proof of the database erasure this is still a real escalation.
  expect(sent[0]).toContain('LaSyncro privacy request escalated');
  expect(sent[0]).not.toMatch(/erased\.test\.invalid|customer_numeric_id|@test\.example/);
  expect(await sendPrivacyEscalation(shopId, id, accepted, 'founder@test.invalid')).toBe('skipped');
  expect(sent).toHaveLength(1);
  const row = await withTenant(shopId, trx => trx('shopify_privacy_requests').where({ id }).first());
  expect(row.escalation_notified_at).toBeTruthy();
  expect(row.escalation_notice_error).toBeNull();
});

it.each([
  ['EXTERNAL_ERASURE_OUTSTANDING', new Date(), 'Complete the follow-up checks'],
  ['ERASURE_ALREADY_RECORDED', null, 'No action is needed'],
])('reports a successful erasure (%s) as completed, never as an escalation', async (error_code, db_redacted_at, text) => {
  const shopId = await systemTransaction(async trx => {
    const id = await createTenantShop(trx, `privacy-notice-${crypto.randomBytes(5).toString('hex')}`);
    await setTenantContext(trx, id);
    return id;
  });
  const [request] = await withTenant(shopId, trx => trx('shopify_privacy_requests').insert({
    shop_id: shopId, shop_domain: 'erased.test.invalid', event_id: crypto.randomUUID(),
    topic: 'shop/redact', status: 'ESCALATED', error_code, db_redacted_at,
  }).returning('id'));
  const sent: Array<{ title: string; body: string }> = [];
  const accepted: DeliveryTransport = async delivery => {
    sent.push(delivery as never);
    return { kind: 'accepted', providerMessageId: 'mock-only' };
  };
  expect(await sendPrivacyEscalation(shopId, String(request.id), accepted, 'founder@test.invalid')).toBe('sent');
  expect(await sendPrivacyEscalation(shopId, String(request.id), accepted, 'founder@test.invalid')).toBe('skipped');
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ title: 'LaSyncro privacy erasure completed', body: expect.stringContaining(text) });
  expect(`${sent[0].title} ${sent[0].body}`).not.toMatch(/escalated/i);
});

it('persists missing-recipient and provider failures for retry without changing privacy status', async () => {
  const shopId = await systemTransaction(async trx => {
    const id = await createTenantShop(trx, `privacy-notice-${crypto.randomBytes(5).toString('hex')}`);
    await setTenantContext(trx, id);
    return id;
  });
  const [request] = await withTenant(shopId, trx => trx('shopify_privacy_requests').insert({
    shop_id: shopId, shop_domain: 'erased.test.invalid', event_id: crypto.randomUUID(),
    topic: 'customers/redact', status: 'ESCALATED', error_code: 'PRIVACY_RETRY_EXHAUSTED',
  }).returning('id'));
  const id = String(request.id);
  const shouldNotSend: DeliveryTransport = async () => { throw new Error('must not send'); };
  expect(await sendPrivacyEscalation(shopId, id, shouldNotSend, '')).toBe('failed');
  let row = await withTenant(shopId, trx => trx('shopify_privacy_requests').where({ id }).first());
  expect(row).toMatchObject({ status: 'ESCALATED', escalation_notice_error: 'PRIVACY_ESCALATION_RECIPIENT_MISSING', escalation_notice_attempts: 1 });
  expect(row.escalation_notice_next_at).toBeTruthy();
  await withTenant(shopId, trx => trx('shopify_privacy_requests').where({ id }).update({ escalation_notice_next_at: new Date(0) }));
  const failed: DeliveryTransport = async () => ({ kind: 'retryable_failure', error: 'RESEND_NETWORK_OR_ABORT' });
  expect(await sendPrivacyEscalation(shopId, id, failed, 'founder@test.invalid')).toBe('failed');
  row = await withTenant(shopId, trx => trx('shopify_privacy_requests').where({ id }).first());
  expect(row).toMatchObject({ status: 'ESCALATED', escalation_notice_error: 'RESEND_NETWORK_OR_ABORT', escalation_notice_attempts: 2 });
  expect(row.escalation_notified_at).toBeNull();
  await withTenant(shopId, trx => trx('shopify_privacy_requests').where({ id }).update({
    escalation_notice_next_at: new Date(0), error_code: 'customer jane@example.com',
  }));
  let payload = '';
  expect(await sendPrivacyEscalation(shopId, id, async delivery => {
    payload = JSON.stringify(delivery);
    return { kind: 'accepted', providerMessageId: 'mock-only' };
  }, 'founder@test.invalid')).toBe('sent');
  expect(payload).toContain('PRIVACY_ESCALATED');
  expect(payload).not.toContain('jane@example.com');
});
