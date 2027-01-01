/** Release D, D3: supplier performance lives in the one Suppliers workspace. */
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import Module, { Supplier, SuppliersPortalPageProps } from '../../../../modules/suppliers-portal/src/ui/pages/SuppliersPortalModuleFT2';

const base: Supplier = { id: 1, name: 'Alpha', contact_name: 'Alice', contact_email: null, contact_phone: null, active: true,
  moq: null, lead_time_days: 4, open_po_count: 0, total_pos: 8, on_time_rate: 90, fill_rate: 95, defect_rate: 3, avg_delivery_days: '4.50' };
const alpha = base;
const beta: Supplier = { ...base, id: 2, name: 'Beta', on_time_rate: null, fill_rate: null, defect_rate: null, avg_delivery_days: null };

const batch = (supplier_id: number | null, sku: string, rate: number | null) => ({
  lasyncro_variant_id: sku, variant_title: `Item ${sku}`, sku, receive_job_id: supplier_id ? `job-${sku}` : null,
  batch_received_at: supplier_id ? '2026-11-02T10:00:00Z' : null, supplier_id, units_returned: 6, units_refunded: 7, units_received: 20, return_rate_pct: rate,
});
const total = (supplier_id: number | null, rate: number | null, returned: number, received: number, refunded = returned) =>
  ({ supplier_id, units_returned: returned, units_refunded: refunded, units_received: received, return_rate_pct: rate });
const returns = {
  status: 'ready' as const,
  batches: [batch(2, 'B1', 30), batch(1, 'A1', 2), batch(1, 'A2', 4)],
  suppliers: [total(1, 3, 12, 400, 15), total(2, 30, 6, 20), total(null, null, 5, 0, 6)],
};

function setup(overrides: Partial<SuppliersPortalPageProps> = {}, url = '/?supplier=1') {
  const props = {
    view: 'suppliers', data: { suppliers: [alpha, beta], purchase_orders: [], never_ordered: [], never_ordered_count: 0 },
    isLoading: false, isError: false, onCreateSupplier: jest.fn(), onUpdateSupplier: jest.fn(), onDeleteSupplier: jest.fn(),
    supplierReturns: returns, ...overrides,
  } as unknown as SuppliersPortalPageProps;
  render(<ThemeProvider theme={createTheme()}><MemoryRouter initialEntries={[url]}><Module {...props} /></MemoryRouter></ThemeProvider>);
}
const performance = () => screen.getByRole('region', { name: 'Performance' });
const fact = (label: string) => within(performance()).getByText(label, { selector: 'dt' }).parentElement!;
const sortBy = () => within(screen.getByRole('group', { name: 'Supplier sort' }));
const rows = () => screen.getAllByTestId(/^supplier-row-/).map((row) => row.getAttribute('data-testid'));

it('shows every known figure in plain numbers, with the counts behind the return rate', () => {
  setup();
  for (const [label, value] of [['On time', '90%'], ['Fill rate', '95%'], ['Defect rate', '3%'], ['Average delivery', '4.5 days'], ['Return rate', '3%']]) {
    expect(fact(label)).toHaveTextContent(value);
  }
  expect(performance()).toHaveTextContent('12 returned of 400 received · 15 refunded');
  expect(performance()).not.toHaveTextContent('suspect');
});

it('says "Not enough data" for an unknown figure and never 0%', () => {
  setup({ supplierReturns: { ...returns, suppliers: [], batches: [] } }, '/?supplier=2');
  for (const line of ['On time', 'Fill rate', 'Defect rate', 'Average delivery', 'Return rate', 'Suspect batches']) {
    expect(fact(line)).toHaveTextContent('Not enough data');
  }
  expect(performance()).not.toHaveTextContent('0%');
});

it('opens batch details on request and marks only batches at the existing threshold', async () => {
  setup({}, '/?supplier=2');
  expect(screen.queryByText('Item B1')).toBeNull();
  const toggle = screen.getByRole('button', { name: 'Returns by delivery (1)' });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(toggle);
  await waitFor(() => expect(screen.getByText('Item B1')).toBeVisible());
  expect(fact('Suspect batches')).toHaveTextContent('1');
  expect(performance()).toHaveTextContent('Suspect: return rate at least 15% and at least 1.5× your average.');
  expect(screen.getByTestId('supplier-row-2')).toHaveTextContent('Suspect batch');
  expect(screen.getByTestId('supplier-row-1')).not.toHaveTextContent('Suspect batch');
});

it.each([
  ['at least 15% but under 1.5× the average', [20, 20, 20]],
  ['at least 1.5× the average but under 15%', [10, 1, 1]],
])('does not mark a batch that is %s', (_, rates) => {
  setup({ supplierReturns: { ...returns, batches: rates.map((rate, i) => batch(2, `C${i}`, rate)) } }, '/?supplier=2');
  expect(fact('Suspect batches')).toHaveTextContent('0');
  expect(screen.getByTestId('supplier-row-2')).not.toHaveTextContent('Suspect batch');
});

it('sorts by return rate with unknown rates last, and states returns it cannot attribute', () => {
  setup({ supplierReturns: { ...returns, suppliers: [total(1, null, 2, 0), total(2, 30, 6, 20), total(null, null, 5, 0, 6), total(9, 8, 1, 12)] } });
  fireEvent.click(sortBy().getByRole('button', { name: 'Return rate' }));
  expect(rows()).toEqual(['supplier-row-2', 'supplier-row-1']);
  expect(screen.getByText('5 returned and 6 refunded units have no known supplier.')).toBeVisible();
  expect(screen.getByText('1 removed supplier with returns is not listed.')).toBeVisible();
});

it('tells a locked plan apart from unknown data, showing no figure and no return control', () => {
  setup({ deliveryLock: 'Delivery performance is included in the Growth plan.',
    supplierReturns: { status: 'locked', message: 'Return rates are included in the Growth plan.' } });
  expect(performance()).toHaveTextContent('Delivery performance is included in the Growth plan.');
  expect(performance()).toHaveTextContent('Return rates are included in the Growth plan.');
  expect(performance()).not.toHaveTextContent('Not enough data');
  expect(performance()).not.toHaveTextContent('90%');
  expect(sortBy().queryByRole('button', { name: 'Return rate' })).toBeNull();
});

it('reports a failed return read instead of an unknown rate', () => {
  setup({ supplierReturns: { status: 'error' } });
  expect(performance()).toHaveTextContent('Return data could not be loaded.');
  expect(within(performance()).queryByText('Return rate', { selector: 'dt' })).toBeNull();
});
