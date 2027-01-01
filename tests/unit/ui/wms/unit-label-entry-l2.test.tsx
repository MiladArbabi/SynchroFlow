import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import FreeScanModeDialog from '../../../../modules/wms/src/ui/components/FreeScanModeDialog';
import UnitLabelingWorkflow from '../../../../apps/frontend/src/pages/ft2-pages/UnitLabelingWorkflow';

const mockGet = jest.fn();
const mockPost = jest.fn();
jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: (...a: unknown[]) => mockGet(...a), post: (...a: unknown[]) => mockPost(...a) } }));
jest.mock('contexts/AuthContext', () => ({ useAuth: () => ({ user: { shop_id: 7, id: 11, role: 'operator' } }) }));
jest.mock('utils/qzPrint', () => ({ printViaQz: jest.fn(async () => ({ status: 'fallback', reason: 'no_default_printer' })) }));

beforeEach(() => {
  localStorage.clear(); mockGet.mockReset(); mockPost.mockReset();
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: jest.fn(() => 'blob:label-pdf') });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: jest.fn() });
  mockGet.mockImplementation((url: string, config?: { params?: { scan?: string } }) => {
    if (url.endsWith('/pending')) return Promise.resolve({ data: { operations: [] } });
    if (url.endsWith('/stock')) return Promise.resolve({ data: { total_stock: 8, physically_labeled: 2, identified_units: 8, awaiting_attachment: 1 } });
    if (url.endsWith('/history')) return Promise.resolve({ data: { page: 1, page_size: 5, total: 0, operators: [], items: [] } });
    if (url.endsWith('/pdf')) return Promise.resolve({ data: new Blob(['labels'], { type: 'application/pdf' }) });
    if (url.endsWith('/scan-info') && config?.params?.scan === 'SKU-AMB') return Promise.resolve({ data: {
      status: 'ambiguous', matches: [{ kind: 'product', variant_id: 'a' }, { kind: 'product', variant_id: 'b' }],
    } });
    if (url.endsWith('/scan-info') && config?.params?.scan === 'LOC-A') return Promise.resolve({ data: {
      status: 'found', matches: [{ kind: 'location', location_code: 'A' }],
    } });
    if (url.endsWith('/scan-info')) return Promise.resolve({ data: {
      status: 'found', matches: [{ kind: 'product', variant_id: 'v1', product_name: 'Shirt', variant: 'Blue' }],
    } });
    return Promise.resolve({ data: { operation_id: 'op1', variant_id: 'v1', location_code: 'A', quantity: 2,
      units: [{ lasyncro_unit_id: 'LSU-1', acknowledged: false }, { lasyncro_unit_id: 'LSU-2', acknowledged: false }] } });
  });
  mockPost.mockResolvedValue({ data: {} });
});

const submit = (label: string, value: string) => {
  const field = screen.getByLabelText(label);
  fireEvent.change(field, { target: { value } });
  fireEvent.keyDown(field, { key: 'Enter' });
};

it('offers the global mode without changing the existing modes', () => {
  const select = jest.fn();
  render(<FreeScanModeDialog onClose={jest.fn()} onSelect={select} reportAvailable recoveryState="none"
    canReconcile recountLocked={false} labelingAvailable />);
  fireEvent.click(screen.getByRole('button', { name: /^Print .*LSU label/i }));
  expect(select).toHaveBeenCalledWith('unit-labels');
  expect(screen.getByRole('button', { name: 'Scan Info' })).toBeInTheDocument();
});

it('refuses an ambiguous Free Scan product before issuance', async () => {
  render(<UnitLabelingWorkflow onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByLabelText('Scan item to label')).toBeEnabled());
  submit('Scan item to label', 'SKU-AMB');
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('single item'));
  expect(mockPost).not.toHaveBeenCalled();
});

it('uses the same issuance authority with an Inventory Items selected variant and validates quantity', async () => {
  render(<UnitLabelingWorkflow variantId="v1" onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByLabelText('Scan stock location')).toBeInTheDocument());
  expect(screen.queryByLabelText('Scan item to label')).not.toBeInTheDocument();
  submit('Scan stock location', 'LOC-A');
  await waitFor(() => expect(screen.getByLabelText('Quantity to print')).toBeInTheDocument());
  fireEvent.change(screen.getByLabelText('Quantity to print'), { target: { value: '1.5' } });
  expect(screen.getByRole('button', { name: /^Print .*LSU label/i })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Quantity to print'), { target: { value: '2' } });
  fireEvent.click(screen.getByRole('button', { name: /^Print .*LSU label/i }));
  await waitFor(() => expect(mockPost).toHaveBeenCalledWith('/api/v1/wms/unit-label-issuances', expect.objectContaining({
    variant_id: 'v1', location_code: 'A', quantity: 2,
  })));
});

it('suppresses form-history suggestions on labeling inputs without changing scanner Enter submission', async () => {
  render(<UnitLabelingWorkflow onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByLabelText('Scan item to label')).toBeEnabled());
  expect(screen.getByLabelText('Scan item to label')).toHaveAttribute('autocomplete', 'off');
  submit('Scan item to label', 'SKU-1');
  await waitFor(() => expect(screen.getByLabelText('Scan stock location')).toBeInTheDocument());
  expect(screen.getByLabelText('Scan stock location')).toHaveAttribute('autocomplete', 'off');
  submit('Scan stock location', 'LOC-A');
  await waitFor(() => expect(screen.getByLabelText('Quantity to print')).toBeInTheDocument());
  expect(screen.getByLabelText('Quantity to print')).toHaveAttribute('autocomplete', 'off');
});

it('retains the resolved Free Scan product name when a pending attempt is reopened', async () => {
  const first = render(<UnitLabelingWorkflow onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByLabelText('Scan item to label')).toBeEnabled());
  submit('Scan item to label', 'SKU-1');
  expect(await screen.findByText('Shirt · Blue')).toBeInTheDocument();
  submit('Scan stock location', 'LOC-A');
  fireEvent.change(await screen.findByLabelText('Quantity to print'), { target: { value: '2' } });
  fireEvent.click(screen.getByRole('button', { name: 'Print 2 LSU labels' }));
  expect(await screen.findByText('Label ready')).toBeInTheDocument();
  expect(screen.getByText('Shirt · Blue')).toBeInTheDocument();
  expect(screen.getByLabelText('Quantity to print')).toBeInTheDocument();
  expect(screen.queryByLabelText('Scan attached LSU label')).not.toBeInTheDocument();
  first.unmount();

  render(<UnitLabelingWorkflow onClose={jest.fn()} />);
  await waitFor(() => expect(screen.getByLabelText('Scan item to label')).toBeEnabled());
  submit('Scan item to label', 'SKU-1');
  expect(await screen.findByText('Shirt · Blue')).toBeInTheDocument();
  expect(mockPost).toHaveBeenCalledTimes(1);
});

it('retries an interrupted request with its original operation internally', async () => {
  const operationId = 'c65e5fd8-50a6-4b79-9d65-cab2b8a59468';
  localStorage.setItem('unit-label-draft:7:11', JSON.stringify({ operation_id: operationId,
    variant_id: 'v1', product_name: 'Shirt · Blue', location_code: 'A', quantity: 1 }));
  let issued = false;
  mockGet.mockImplementation((url: string) => {
    if (url.endsWith('/pending')) return Promise.resolve({ data: { operations: [] } });
    if (url.endsWith('/stock')) return Promise.resolve({ data: { total_stock: 2, physically_labeled: 0,
      identified_units: 2, awaiting_attachment: 1 } });
    if (url.endsWith('/history')) return Promise.resolve({ data: { page: 1, page_size: 5, total: 0, operators: [], items: [] } });
    if (!issued) return Promise.reject({ response: { status: 404 } });
    return Promise.resolve({ data: { operation_id: operationId, variant_id: 'v1', location_code: 'A', quantity: 1,
      units: [{ lasyncro_unit_id: 'LSU-1', acknowledged: false }] } });
  });
  mockPost.mockImplementation(() => { issued = true; return Promise.resolve({ data: {} }); });
  render(<UnitLabelingWorkflow variantId="v1" variantName="Shirt · Blue" onClose={jest.fn()} />);
  await waitFor(() => expect(mockPost).toHaveBeenCalledWith('/api/v1/wms/unit-label-issuances',
    expect.objectContaining({ operation_id: operationId, quantity: 1 })));
  expect(await screen.findByLabelText('Scan stock location')).toBeInTheDocument();
  expect(screen.queryByLabelText('Scan attached LSU label')).not.toBeInTheDocument();
  expect(screen.queryByText(operationId)).not.toBeInTheDocument();
  expect(screen.queryByText(/previous print attempt/i)).not.toBeInTheDocument();
});

it('prints consecutive issuances without attachment administration', async () => {
  const onClose = jest.fn();
  const attached = new Set<string>();
  let operationId = '';
  mockGet.mockImplementation((url: string, config?: { params?: { scan?: string } }) => {
    if (url.endsWith('/pending')) return Promise.resolve({ data: { operations: operationId && attached.size < 2
      ? [{ operation_id: operationId, variant_id: 'v1', location_code: 'A', pending_count: String(2 - attached.size) }] : [] } });
    if (url.endsWith('/stock')) return Promise.resolve({ data: { total_stock: 8, physically_labeled: attached.size,
      identified_units: 8, awaiting_attachment: 2 - attached.size } });
    if (url.endsWith('/history')) return Promise.resolve({ data: { page: 1, page_size: 5, total: 0, operators: [], items: [] } });
    if (url.endsWith('/scan-info') && config?.params?.scan === 'LOC-A') return Promise.resolve({ data: {
      status: 'found', matches: [{ kind: 'location', location_code: 'A' }],
    } });
    if (url.endsWith('/pdf')) return Promise.resolve({ data: new Blob(['labels'], { type: 'application/pdf' }) });
    return Promise.resolve({ data: { operation_id: operationId, variant_id: 'v1', location_code: 'A', quantity: 2,
      units: ['LSU-1', 'LSU-2'].map(lasyncro_unit_id => ({ lasyncro_unit_id, acknowledged: attached.has(lasyncro_unit_id) })) } });
  });
  mockPost.mockImplementation((url: string, body: { lasyncro_unit_id?: string; operation_id?: string }) => {
    if (url === '/api/v1/wms/unit-label-issuances') operationId = body.operation_id!;
    if (url.endsWith('/attach') && body.lasyncro_unit_id) attached.add(body.lasyncro_unit_id);
    return Promise.resolve({ data: {} });
  });
  const createObjectURL = jest.fn(() => 'blob:label-pdf');
  const revokeObjectURL = jest.fn();
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
  render(<UnitLabelingWorkflow variantId="v1" variantName="Shirt · Blue" onClose={onClose} />);
  submit('Scan stock location', 'LOC-A');

  fireEvent.change(await screen.findByLabelText('Quantity to print'), { target: { value: '2' } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Print 2 LSU labels' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Print 2 LSU labels' }));

  expect(await screen.findByText('Label ready')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Open label PDF' })).toHaveAttribute('href', 'blob:label-pdf');
  expect(screen.queryByLabelText('Scan attached LSU label')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Confirm attachment' })).not.toBeInTheDocument();
  expect(screen.queryByText('Awaiting attachment')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Quantity to print')).toBeInTheDocument();
  expect(localStorage.getItem('unit-label-draft:7:11')).toBeNull();

  fireEvent.change(screen.getByLabelText('Quantity to print'), { target: { value: '1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Print 1 LSU label' }));

  await waitFor(() => expect(mockPost.mock.calls.filter(([url]) => url === '/api/v1/wms/unit-label-issuances')).toHaveLength(2));
  const operations = mockPost.mock.calls
    .filter(([url]) => url === '/api/v1/wms/unit-label-issuances')
    .map(([, body]) => body.operation_id);

  expect(new Set(operations).size).toBe(2);
  expect(mockPost.mock.calls.some(([url]) => url.endsWith('/attach'))).toBe(false);
});

it('shows compact searchable history with lifecycle, operator and date filters', async () => {
  mockGet.mockImplementation((url: string, config?: { params?: Record<string, string | number> }) => {
    if (url.endsWith('/pending')) return Promise.resolve({ data: { operations: [] } });
    if (url.endsWith('/stock')) return Promise.resolve({ data: { total_stock: 3, physically_labeled: 1,
      identified_units: 3, awaiting_attachment: 1 } });
    if (url.endsWith('/history')) return Promise.resolve({ data: { page: Number(config?.params?.page ?? 1), page_size: 5,
      total: 6, operators: [{ id: 11, name: 'Alex' }], items: [{ operation_id: 'hidden-operation-id',
        operator_id: 11, operator_name: 'Alex', product_name: 'Shirt', variant_name: 'Blue', variant_id: 'v1',
        location_code: 'A', quantity: 2, issued_at: '2026-12-10T10:00:00Z', last_attachment_at: null,
        attached_count: 1, issued_count: 2, lifecycle_stage: 'stored_inventory', stage: 'partially_attached' }] } });
    if (url.endsWith('/scan-info')) return Promise.resolve({ data: { status: 'found',
      matches: [{ kind: 'location', location_code: 'A' }] } });
    return Promise.resolve({ data: {} });
  });
  render(<UnitLabelingWorkflow variantId="v1" variantName="Shirt · Blue" onClose={jest.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: 'View labeling history' }));
  expect(await screen.findByText('Shirt · Blue')).toBeInTheDocument();
  expect(screen.getByText('Stored inventory · A · 2 issued')).toBeInTheDocument();
  expect(screen.queryByText('hidden-operation-id')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Search product, barcode, SKU, LSP or LSU'), { target: { value: 'LSU-1' } });
  await waitFor(() => expect(mockGet).toHaveBeenCalledWith('/api/v1/wms/unit-label-issuances/history',
    expect.objectContaining({ params: expect.objectContaining({ q: 'LSU-1' }) })));
  expect(screen.queryByLabelText('Attachment status')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Reopen labels' })).toBeInTheDocument();
  fireEvent.mouseDown(screen.getByLabelText('Operator'));
  fireEvent.click(await screen.findByRole('option', { name: 'Alex' }));
  await waitFor(() => expect(mockGet).toHaveBeenCalledWith('/api/v1/wms/unit-label-issuances/history',
    expect.objectContaining({ params: expect.objectContaining({ operator_id: 11 }) })));
  fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-01' } });
  fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-10' } });
  await waitFor(() => expect(mockGet).toHaveBeenCalledWith('/api/v1/wms/unit-label-issuances/history',
    expect.objectContaining({ params: expect.objectContaining({ from: '2026-12-01', to: '2026-12-10' }) })));
  fireEvent.click(screen.getByRole('button', { name: 'Next →' }));
  await waitFor(() => expect(mockGet).toHaveBeenCalledWith('/api/v1/wms/unit-label-issuances/history',
    expect.objectContaining({ params: expect.objectContaining({ page: 2 }) })));
});
