import express from 'express';
import request from 'supertest';

const mockDispatch = jest.fn(async (_req: unknown, res: express.Response) => res.status(200).json({ status: 'ok' }));

jest.mock('../../apps/backend/src/api/shopify/shopify.webhook', () => ({
  shopifyWebhookHandler: (...args: unknown[]) => mockDispatch(...(args as [unknown, express.Response])),
}));

import webhookRouter from '../../apps/backend/src/api/shopify/shopify.webhook.router';

const app = express();
app.use(express.json());
app.use('/api/v1/shopify/webhooks', webhookRouter);

describe('Shopify mandatory privacy ingress #1076', () => {
  beforeEach(() => mockDispatch.mockClear());

  it.each(['customers/data_request', 'customers/redact', 'shop/redact'])(
    '%s reaches durable processing rather than acknowledging without work', async topic => {
      const response = await request(app)
        .post('/api/v1/shopify/webhooks')
        .set('X-Shopify-Topic', topic)
        .send({ shop_domain: 'fixture.myshopify.com' });

      expect(mockDispatch).toHaveBeenCalledTimes(1);
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ status: 'ok' });
    },
  );
});
