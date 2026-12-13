// SF-S8-FIND-REPLACEMENT-001 — B2: the global Free Scan entry establishes a
// valid exception context BEFORE anything consequential, and acquires nothing
// itself.
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const mockGet = jest.fn();
const mockPost = jest.fn();
jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: (...a: unknown[]) => mockGet(...a), post: (...a: unknown[]) => mockPost(...a) } }));

import GlobalReplacementFinderDialog from '../../../../apps/frontend/src/pages/problem-center/GlobalReplacementFinderDialog';

const CONTEXT = {
  batch_id: 'b1', order_id: 'o1', line_id: 'l1', cycle_id: 'c1',
  order_name: '#1001', exception_type: 'item_missing', outstanding: 2,
};

const STOCK = [
  { location_code: 'A-1', available_quantity: 4, unavailable_quantity: 2, acquirable: true,
    ineligible_reason: null, identity: { verification: 'scan_product_barcode', exact_lsu_required: false } },
];
const FLOOR = [{
  location_code: 'A-1', type: 'bin', parent_location_code: null, barcode: 'LOC-A-1', active: true,
  children_count: 0, position_x: 1, position_y: 1, width: 1, depth: 1, orientation: 0,
  rack_levels: 1, zone_type: 'pick', last_printed_at: null, warehouse_name: null,
}];
const ELIGIBLE = { codes: ['A-1'], acquirable: ['A-1'] };

/** Defaults mirror the server: stock, floor and eligible are always present. */
const ok = (body: Record<string, unknown>) => Promise.resolve({
  data: { stock: STOCK, floor: FLOOR, eligible: ELIGIBLE, ...body },
});

beforeEach(() => { mockGet.mockReset(); mockPost.mockReset(); });

function open(onEnterContext = jest.fn()) {
  render(<GlobalReplacementFinderDialog onClose={jest.fn()} onEnterContext={onEnterContext} />);
  return onEnterContext;
}

async function scan(value: string) {
  fireEvent.change(screen.getByLabelText('Scan item or product barcode'), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Find' }));
}

describe('context establishment', () => {
  it('looks the scan up read-only and never posts', async () => {
    mockGet.mockReturnValue(ok({ scan: 'LSP-ABC', product: { variant_id: 'v1', title: 'Tee — Red / L', sku: 'TEE-R-L', barcode: null }, exact_unit: null, contexts: [CONTEXT], reason: 'ok' }));
    open();
    await scan('LSP-ABC');
    await waitFor(() => expect(screen.getByTestId('replacement-context-c1')).toBeInTheDocument());
    expect(mockGet).toHaveBeenCalledWith('/api/v1/wms/problem-center/replacement-contexts', { params: { scan: 'LSP-ABC' } });
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('shows the exact variant it resolved', async () => {
    mockGet.mockReturnValue(ok({ scan: 'LSP-ABC', product: { variant_id: 'v1', title: 'Tee — Red / L', sku: 'TEE-R-L', barcode: null }, exact_unit: null, contexts: [CONTEXT], reason: 'ok' }));
    open();
    await scan('LSP-ABC');
    await waitFor(() => expect(screen.getByText(/Tee — Red \/ L/)).toBeInTheDocument());
  });

  it('names the order, the exception and how many are needed', async () => {
    mockGet.mockReturnValue(ok({ scan: 'LSP-ABC', product: null, exact_unit: null, contexts: [CONTEXT], reason: 'ok' }));
    open();
    await scan('LSP-ABC');
    await waitFor(() => expect(screen.getByTestId('replacement-context-c1')).toHaveTextContent('Order #1001'));
    expect(screen.getByTestId('replacement-context-c1')).toHaveTextContent('Item missing');
    expect(screen.getByTestId('replacement-context-c1')).toHaveTextContent('2 needed');
  });

  it('hands the chosen context to the host so the same Finder can open', async () => {
    mockGet.mockReturnValue(ok({ scan: 'LSP-ABC', product: null, exact_unit: null, contexts: [CONTEXT], reason: 'ok' }));
    const onEnter = open();
    await scan('LSP-ABC');
    await waitFor(() => expect(screen.getByTestId('replacement-context-c1')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Open Finder' }));
    expect(onEnter).toHaveBeenCalledWith(CONTEXT);
  });

  it('offers a choice when several orders wait for the same variant', async () => {
    mockGet.mockReturnValue(ok({ scan: 'LSP-ABC', product: null, exact_unit: null,
      contexts: [CONTEXT, { ...CONTEXT, cycle_id: 'c2', order_name: '#1002' }], reason: 'ok' }));
    open();
    await scan('LSP-ABC');
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Open Finder' })).toHaveLength(2));
  });
});

describe('no context means no acquisition', () => {
  it('offers no route into acquisition when nothing is waiting for the item', async () => {
    // ATTEMPT 5: standalone discovery carries no order-exception explanation.
    // It shows the stock and simply offers no way into acquisition.
    mockGet.mockReturnValue(ok({ scan: 'LSP-ABC', product: { variant_id: 'v1', title: 'Tee', sku: null, barcode: null }, exact_unit: null, contexts: [], reason: 'no_open_exception' }));
    open();
    await scan('LSP-ABC');
    await waitFor(() => expect(screen.getByTestId('replacement-finder-panels')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Open Finder' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Take item' })).not.toBeInTheDocument();
    expect(screen.queryByText(/No order is waiting/i)).not.toBeInTheDocument();
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('reports an unrecognised barcode without offering a context', async () => {
    mockGet.mockReturnValue(ok({ scan: 'NOPE', product: null, exact_unit: null, contexts: [], reason: 'unresolved' }));
    open();
    await scan('NOPE');
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('not recognised'));
    expect(screen.queryByRole('button', { name: 'Open Finder' })).not.toBeInTheDocument();
  });

  it('surfaces a refusal and offers no context', async () => {
    mockGet.mockReturnValue(Promise.reject({ response: { data: { error: 'PROBLEM_CENTER_ACCESS_FORBIDDEN' } } }));
    open();
    await scan('LSP-ABC');
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Open Finder' })).not.toBeInTheDocument();
  });

  it('cannot search on an empty scan', () => {
    open();
    expect(screen.getByRole('button', { name: 'Find' })).toBeDisabled();
    expect(mockGet).not.toHaveBeenCalled();
  });
});

// ── ATTEMPT 4 deltas ────────────────────────────────────────────────────────

describe('discovery is independent of order exceptions', () => {
  it('shows the shared map/list panels when stock exists and NO exception does', async () => {
    mockGet.mockReturnValue(ok({
      scan: 'QA-SHIRT-S', product: { variant_id: 'v1', title: 'QA Shirt', sku: 'QA-SHIRT-S', barcode: null },
      exact_unit: null, contexts: [], reason: 'no_open_exception',
    }));
    open();
    await scan('QA-SHIRT-S');
    await waitFor(() => expect(screen.getByTestId('replacement-finder-panels')).toBeInTheDocument());
    expect(screen.getByTestId('replacement-finder-map')).toBeInTheDocument();
    expect(screen.getByTestId('finder-row-A-1')).toBeInTheDocument();
  });

  it('shows physical location and distinguishes available from unavailable', async () => {
    mockGet.mockReturnValue(ok({ scan: 'QA-SHIRT-S', product: null, exact_unit: null, contexts: [], reason: 'no_open_exception' }));
    open();
    await scan('QA-SHIRT-S');
    await waitFor(() => expect(screen.getByTestId('finder-row-A-1')).toBeInTheDocument());
    const row = screen.getByTestId('finder-row-A-1');
    expect(row).toHaveTextContent('A-1');
    expect(row).toHaveTextContent('4 available');
    expect(row).toHaveTextContent('2 unavailable');
  });

  it('still shows the panels when an exception DOES exist', async () => {
    mockGet.mockReturnValue(ok({ scan: 'QA-SHIRT-S', product: null, exact_unit: null, contexts: [CONTEXT], reason: 'ok' }));
    open();
    await scan('QA-SHIRT-S');
    await waitFor(() => expect(screen.getByTestId('replacement-finder-panels')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Open Finder' })).toBeInTheDocument();
  });

  it('says so plainly when the variant has no stock anywhere', async () => {
    mockGet.mockReturnValue(Promise.resolve({ data: {
      scan: 'QA-CAP-OS', product: { variant_id: 'v9', title: 'QA Cap', sku: 'QA-CAP-OS', barcode: null },
      exact_unit: null, contexts: [], stock: [], floor: [], eligible: { codes: [], acquirable: [] },
      reason: 'no_stock',
    } }));
    open();
    await scan('QA-CAP-OS');
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('No stock of this item is recorded'));
    expect(screen.queryByTestId('replacement-finder-panels')).not.toBeInTheDocument();
  });
});

describe('Take item stays behind the order exception', () => {
  it('never offers Take item in the global dialog, even for acquirable stock', async () => {
    mockGet.mockReturnValue(ok({ scan: 'QA-SHIRT-S', product: null, exact_unit: null, contexts: [CONTEXT], reason: 'ok' }));
    open();
    await scan('QA-SHIRT-S');
    await waitFor(() => expect(screen.getByTestId('finder-row-A-1')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Take item' })).not.toBeInTheDocument();
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('routes into the contextual Finder instead, where acquisition lives', async () => {
    mockGet.mockReturnValue(ok({ scan: 'QA-SHIRT-S', product: null, exact_unit: null, contexts: [CONTEXT], reason: 'ok' }));
    const onEnter = open();
    await scan('QA-SHIRT-S');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open Finder' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Open Finder' }));
    expect(onEnter).toHaveBeenCalledWith(CONTEXT);
    expect(mockPost).not.toHaveBeenCalled();
  });
});
