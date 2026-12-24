/**
 * SF-SHIP-S6-CLOSURE-001 — the Problem Center search placeholder names every
 * entity the search actually matches, order numbers included (shipping
 * exceptions are searchable by order number).
 */
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import ProblemCenterModuleFT2 from '../../../../modules/problem-center/src/ui/pages/ProblemCenterModuleFT2';
import type { ShippingProblem } from '../../../../modules/problem-center/src/ui/pages/problemCenterModel';

const SHIPPING: ShippingProblem = {
  kind: 'carrier_attention', lasyncro_order_id: '11111111-1111-1111-1111-111111111111',
  external_order_id: '800001', external_order_name: '800001', since: new Date().toISOString(),
  title: 'Shipment needs attention', message: 'Packages are awaiting carrier collection.',
  actions: ['handover'],
};

afterEach(cleanup);

it('the placeholder names order numbers, and searching one works', () => {
  render(<ProblemCenterModuleFT2
    data={{ tasks: [], total_unresolved: 0 }}
    isLoading={false} isError={false}
    onResolve={jest.fn()} onRefresh={jest.fn()}
    shippingProblems={[SHIPPING]}
  />);

  const search = screen.getByLabelText('Search exceptions');
  expect(search).toHaveAttribute('placeholder', 'Search order, SKU, unit, bin');

  fireEvent.change(search, { target: { value: '800001' } });
  expect(screen.getAllByRole('option')).toHaveLength(1);
  // Present in the queue row and in the auto-selected detail panel.
  expect(screen.getAllByText('Order 800001').length).toBeGreaterThan(0);
});
