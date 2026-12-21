import pg from 'pg';
import { assertShopifyReconnectExecutorReady, closeShopifyReconnectExecutor } from 'api-src/services/shopify/shopifyReconnectExecutor.db';

jest.setTimeout(30000);
it('distinguishes a separate executor session from the module pool being closed', async () => {
  const database = process.env.PGDATABASE ?? '';
  if (process.env.NODE_ENV !== 'test' || process.env.SYNCHROFLOW_DISPOSABLE_TEST_DB !== '1'
    || !/^synchroflow_test_[A-Za-z0-9_]+$/.test(database)) throw new Error('DISPOSABLE_DATABASE_REQUIRED');
  const independent = new pg.Client({ connectionString: process.env.SHOPIFY_RECONNECT_DATABASE_URL,
    application_name: 'shopify-reconnect-executor' });
  const observer = new pg.Client({ host: process.env.PGHOST, port: Number(process.env.PGPORT), database,
    user: process.env.PGMIGRATION_USER, password: String(process.env.PGMIGRATION_PASSWORD || '') });
  try {
    await observer.connect();
    await independent.connect();
    const pid = (await independent.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await assertShopifyReconnectExecutorReady();
    const sessions = async () => (await observer.query(`SELECT pid FROM pg_stat_activity
      WHERE datname = current_database() AND usename = $1 AND application_name = $2`,
      ['sf_shopify_reconnect_executor', 'shopify-reconnect-executor'])).rows.map(r => r.pid as number);
    expect((await sessions()).length).toBeGreaterThanOrEqual(2);
    await closeShopifyReconnectExecutor();
    const remaining = await sessions();
    expect(remaining).toContain(pid);
    await expect(assertShopifyReconnectExecutorReady()).rejects.toThrow('SHOPIFY_RECONNECT_EXECUTOR_REJECTED');
  } finally {
    await independent.end();
    await observer.end();
    await closeShopifyReconnectExecutor();
  }
});
