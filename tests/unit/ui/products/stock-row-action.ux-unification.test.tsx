/** @jest-environment jsdom */
// The canonical contextual table action: the shared action row, one size, semantic icon.
import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { StockActions, type StockFacts } from 'pages/orders/StockShortage';

jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: jest.fn(), post: jest.fn() } }));

const item = (over: Record<string, unknown> = {}) => ({
  variantId: 'v1', identity: { productTitle: 'Coat', variantTitle: null, sku: 'C-1' },
  supply: { available: 0, needed: 8, short: 8, uncounted: false, arrived: 0, toPutAway: 0, problemBin: null, deliveries: [], belowZero: [] },
  nextStep: { main: { type: 'order', quantity: 8 }, order: null, stillShort: null, waiting: null }, stockRecord: null, ...over,
}) as unknown as StockFacts;
let at = '';
const Where = () => { const l = useLocation(); at = l.pathname + l.search; return null; };
const show = (facts: StockFacts) => render(<MemoryRouter><Where /><StockActions item={facts} part="row" /></MemoryRouter>);

it('a table action is the shared action row and keeps its destination', () => {
  show(item());
  const action = screen.getByRole('button', { name: 'Problem: Order 8' });
  expect(action).toHaveAttribute('data-pulse-state', 'critical');
  fireEvent.click(action);
  expect(at).toContain('/suppliers-portal?action=create-po&variantId=v1');
});

it('takes its icon from the server facts and stays neutral without any', () => {
  show(item({ supply: { ...item().supply, short: 0 }, nextStep: { main: { type: 'receive' }, order: null, stillShort: null, waiting: null } }));
  expect(screen.getByRole('button', { name: 'Next step: Receive' })).toHaveAttribute('data-pulse-state', 'action');
});

it('a count with a warning needs attention', () => {
  show(item({ supply: { ...item().supply, short: 0 }, stockRecord: { type: 'count', warning: true }, nextStep: { main: null, order: null, stillShort: null, waiting: null } }));
  expect(screen.getByRole('button', { name: 'Needs attention: Count' })).toHaveAttribute('data-pulse-state', 'attention');
});
