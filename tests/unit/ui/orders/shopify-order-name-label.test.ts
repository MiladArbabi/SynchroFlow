/**
 * Release B — merchant-facing order identity: screens name an order by Shopify's order name, never by a number
 * rebuilt from its ID. The names here deliberately share nothing with the IDs.
 */
import { orderReference } from '@lasyncro/shared';
import {
  packOrderRef,
  shippingOrderLabel,
} from '../../../../modules/problem-center/src/ui/pages/problemCenterModel';

const order = {
  external_order_name: 'EU-1001-X',
  external_order_id: '5550001',
  lasyncro_order_id: 'abcdef12-0000-0000-0000-000000000000',
};

describe('Shopify order name on screen', () => {
  it('shows the name exactly as Shopify states it', () => {
    expect(orderReference(order.external_order_name, order.external_order_id, order.lasyncro_order_id)).toBe('EU-1001-X');
    expect(shippingOrderLabel(order)).toBe('Order EU-1001-X');
    expect(packOrderRef(order)).toBe('EU-1001-X');
  });

  it('labels an ID as an ID while the name is unknown', () => {
    expect(orderReference(null, order.external_order_id, order.lasyncro_order_id)).toBe('ID 5550001');
    expect(orderReference(null, null, order.lasyncro_order_id)).toBe('ABCDEF12');
    expect(orderReference(undefined, undefined, undefined)).toBe('—');
  });
});
