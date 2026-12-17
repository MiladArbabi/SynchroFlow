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
  // L2.8 U1.3: no level at the mapped Location is an inventory setup issue, not connectivity.
  expect(() => buildOpeningInventoryComparison({ ...input(), lines: [] })).toThrow('[OPENING_CUTOVER_INVENTORY_SETUP]');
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
  // L2.8 U1.3: configuration incompatibilities are distinct from provider failures
  // and name every affected product with its specific issue.
  const inactive = input(); inactive.lines[0].inventory_level_active = false;
  expect(() => buildOpeningInventoryComparison(inactive)).toThrow(expect.objectContaining({
    message: expect.stringContaining('[OPENING_CUTOVER_INVENTORY_SETUP]'),
    affected: [{ lasyncro_variant_id: 'variant', issue: 'inactive_at_location' }] }));
  const untracked = input(); untracked.lines[0].tracked = false;
  expect(() => buildOpeningInventoryComparison(untracked)).toThrow(expect.objectContaining({
    affected: [{ lasyncro_variant_id: 'variant', issue: 'not_tracked' }] }));
});
it('L28-U1.3 reports every incompatible product together, and keeps unknown flags a provider failure', () => {
  const several = input();
  several.target.push({ lasyncroVariantId: 'variant-b', targetQuantity: 2 });
  several.lines[0].tracked = false;
  expect(() => buildOpeningInventoryComparison(several)).toThrow(expect.objectContaining({
    affected: [{ lasyncro_variant_id: 'variant', issue: 'not_tracked' },
      { lasyncro_variant_id: 'variant-b', issue: 'not_stocked_at_location' }] }));
  const unknown = input(); unknown.lines[0].tracked = null as any;
  expect(() => buildOpeningInventoryComparison(unknown)).toThrow('[OPENING_CUTOVER_SHOPIFY]');
});
