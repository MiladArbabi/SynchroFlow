import { buildOpeningInventoryComparison } from 'api-src/services/wms/openingInventoryComparison.service';

const input = () => ({ shopId: 1, snapshotId: 'snapshot', locationGid: 'gid://shopify/Location/1',
  shopGid: 'gid://shopify/Shop/1', identityFingerprint: 'identities',
  target: [{ lasyncroVariantId: 'variant', targetQuantity: 680 }],
  lines: [{ lasyncro_variant_id: 'variant', shopify_inventory_item_id: 'gid://shopify/InventoryItem/1',
    shopify_variant_id: 'gid://shopify/ProductVariant/1', inventory_level_present: true,
    inventory_level_active: true, tracked: true, on_hand_quantity: 560 }],
});

it('OC05 compares physical 680 against location on_hand 560 without historical arithmetic', () => {
  expect(buildOpeningInventoryComparison(input()).lines).toEqual([{ lasyncro_variant_id: 'variant',
    current_shopify_quantity: 560, physical_quantity: 680, proposed_adjustment: 120 }]);
});
it('OC05 preserves a measured zero as distinct from unavailable inventory', () => {
  const zero = input(); zero.lines[0].on_hand_quantity = 0;
  expect(buildOpeningInventoryComparison(zero).lines[0].current_shopify_quantity).toBe(0);
  const missing = input(); missing.lines[0].on_hand_quantity = null as any;
  expect(() => buildOpeningInventoryComparison(missing)).toThrow('[OPENING_CUTOVER_SHOPIFY]');
  expect(() => buildOpeningInventoryComparison({ ...input(), lines: [] })).toThrow('[OPENING_CUTOVER_SHOPIFY]');
});
it('OC05 invalidates the consent fingerprint for Shopify drift, physical changes and scope changes', () => {
  const original = buildOpeningInventoryComparison(input()).token;
  const drift = input(); drift.lines[0].on_hand_quantity = 561;
  expect(buildOpeningInventoryComparison(drift).token).not.toBe(original);
  const physical = input(); physical.target[0].targetQuantity = 681;
  expect(buildOpeningInventoryComparison(physical).token).not.toBe(original);
  expect(buildOpeningInventoryComparison({ ...input(), locationGid: 'gid://shopify/Location/2' }).token).not.toBe(original);
  expect(buildOpeningInventoryComparison(input()).token).toBe(original);
});
it('OC05 refuses duplicate canonical identity evidence and inactive/untracked inventory', () => {
  const duplicate = input(); duplicate.lines.push(duplicate.lines[0]);
  expect(() => buildOpeningInventoryComparison(duplicate)).toThrow('[OPENING_CUTOVER_SHOPIFY]');
  const inactive = input(); inactive.lines[0].inventory_level_active = false;
  expect(() => buildOpeningInventoryComparison(inactive)).toThrow('[OPENING_CUTOVER_SHOPIFY]');
  const untracked = input(); untracked.lines[0].tracked = false;
  expect(() => buildOpeningInventoryComparison(untracked)).toThrow('[OPENING_CUTOVER_SHOPIFY]');
});
