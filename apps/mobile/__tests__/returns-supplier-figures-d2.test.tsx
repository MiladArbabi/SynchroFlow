/**
 * Release D, D2 — the phone shows the same supplier figures as the web page, from the same response
 * (tests/unit/ui/commercial-access/returns-commercial-access.test.tsx, "Release D, D2").
 */
import React from 'react';
import { render, screen } from '@testing-library/react-native';
import { ReturnsView } from '../src/intelligence/views/ReturnsView';

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));

const row = { lasyncro_variant_id: 'v-1', variant_title: 'Blue Hoodie / M', sku: 'BH-M', receive_job_id: 'rj-1',
  batch_received_at: '2026-08-01T00:00:00.000Z', supplier_name: 'Northwind Textiles', units_returned: 12, units_refunded: 15,
  units_received: 40, return_rate_pct: 30 };
const show = (data: unknown[], totals: unknown[]) => render(
  <ReturnsView data={data as never} supplierTotals={totals as never} loading={false} error={null} onRetry={() => undefined} />);

it('rates only what came back, shows refunds apart, and never rates an unknown supplier', () => {
  show([row], [
    { supplier_id: 7, supplier_name: 'Northwind Textiles', units_returned: 12, units_refunded: 15, units_received: 400, return_rate_pct: 3 },
    { supplier_id: null, supplier_name: null, units_returned: 5, units_refunded: 6, units_received: 0, return_rate_pct: null },
  ]);
  expect(screen.getByText('12 of 400 returned · 15 refunded')).toBeTruthy();
  expect(screen.getAllByText('3.0%').length).toBeGreaterThan(0);
  expect(screen.getByText('5 returned · 6 refunded')).toBeTruthy();
  expect(screen.queryByText(/revenue at risk/)).toBeNull();
});

it('a refund without a returned unit is not a 0% return rate', () => {
  show([{ ...row, units_returned: 0, return_rate_pct: null }], [
    { supplier_id: 7, supplier_name: 'Northwind Textiles', units_returned: 0, units_refunded: 15, units_received: 400, return_rate_pct: null }]);
  expect(screen.getByText('0 of 400 returned · 15 refunded')).toBeTruthy();
  expect(screen.queryByText(/^0(\.0)?%$/)).toBeNull();
});
