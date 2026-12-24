/**
 * AMD-1 (GH-1387) operator command, run from the compiled backend. Dry run unless every execution argument is given:
 *
 *   npm run repair:shopify-line-identity -- --shop-id=7 --scope=lines
 *   npm run repair:shopify-line-identity -- --shop-id=7 --scope=lines --order-ids=1001,1002 \
 *     --apply --plan=<PLAN_DIGEST of a dry run for the same orders> --confirm=GH-1387
 */
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import path from 'path';

dotenv.config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../.env') });

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

const shopId = Number(arg('shop-id'));
const scope = arg('scope');
const externalOrderIds = arg('order-ids')?.split(',').map((id) => id.trim());
const apply = process.argv.includes('--apply');
const planDigest = arg('plan');

if (!Number.isSafeInteger(shopId) || shopId <= 0 || !['lines', 'refunds', 'fulfillments'].includes(scope ?? '')
  || externalOrderIds?.some((id) => !/^[1-9]\d*$/.test(id))) {
  throw new Error('Usage: --shop-id=<id> --scope=lines|refunds|fulfillments [--order-ids=<numeric Shopify order IDs>]');
}
if (apply && (!externalOrderIds || !planDigest || arg('confirm') !== 'GH-1387')) {
  throw new Error('[LINE_IDENTITY_REPAIR_APPLY_REQUIRES] --order-ids, --plan and --confirm=GH-1387');
}

const { runShopifyLineIdentityRepair } = await import('../services/shopify/shopifyLineIdentityRepair.service.js');

const { orders, ...summary } = await runShopifyLineIdentityRepair({
  shopId, scope: scope as 'lines' | 'refunds' | 'fulfillments', externalOrderIds,
  ...(apply ? { execute: { planDigest: planDigest! } } : {}),
});

console.log(`LINE_IDENTITY_REPAIR_MODE=${summary.mode}`);
console.log(`PLAN_DIGEST=${summary.planDigest}`);
console.log(JSON.stringify({ ...summary, blockedOrders: orders.filter((o) => o.blockers.length).length }, null, 2));
console.log(JSON.stringify(orders, null, 2));

process.exit(0);
