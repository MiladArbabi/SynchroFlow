/**
 * AMD-2 (GH-1388) operator command, run from the compiled backend. Dry run unless every execution argument is given:
 *
 *   npm run repair:shopify-order-financials -- --shop-id=7 [--limit=100]
 *   npm run repair:shopify-order-financials -- --shop-id=7 --order-ids=1001,1002 \
 *     --apply --plan=<PLAN_DIGEST of a dry run for the same orders> --confirm=GH-1388
 */
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import path from 'path';

dotenv.config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../.env') });

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

const shopId = Number(arg('shop-id'));
const limit = Number(arg('limit') ?? 100);
const externalOrderIds = arg('order-ids')?.split(',').map((id) => id.trim());
const apply = process.argv.includes('--apply');
const planDigest = arg('plan');

if (!Number.isSafeInteger(shopId) || shopId <= 0 || !Number.isSafeInteger(limit) || limit <= 0
  || externalOrderIds?.some((id) => !/^[1-9]\d*$/.test(id))) {
  throw new Error('Usage: --shop-id=<id> [--order-ids=<numeric Shopify order IDs>] [--limit=<orders in a dry run>]');
}
if (apply && (!externalOrderIds || !planDigest || arg('confirm') !== 'GH-1388')) {
  throw new Error('[ORDER_FINANCIAL_RECOVERY_APPLY_REQUIRES] --order-ids, --plan and --confirm=GH-1388');
}

const { runShopifyOrderFinancialRecovery } = await import('../services/shopify/shopifyOrderFinancialRecovery.service.js');

const { orders, ...summary } = await runShopifyOrderFinancialRecovery({
  shopId, externalOrderIds, limit, ...(apply ? { execute: { planDigest: planDigest! } } : {}),
});

console.log(`ORDER_FINANCIAL_RECOVERY_MODE=${summary.mode}`);
console.log(`PLAN_DIGEST=${summary.planDigest}`);
console.log(JSON.stringify({ ...summary, blockedOrders: orders.filter((o) => o.blockers.length).length }, null, 2));
console.log(JSON.stringify(orders, null, 2));

process.exit(0);
