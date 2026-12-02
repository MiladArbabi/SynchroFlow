import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import CountingSessionPage, {
  type CountingLine,
  type CountingSessionPageProps,
  type CountingTask,
} from '../../../../modules/wms/src/ui/pages/CountingSessionPage';

const TASK_ID = 'task-rc04';
const BIN = 'A-1';

const task: CountingTask = {
  recount_task_id: TASK_ID,
  label: 'CNT-1-RC04',
  status: 'claimed',
  scope: 'location',
  blind: true,
  assigned_to: 7,
  claimed_by: 7,
  created_at: '2026-11-28T00:00:00.000Z',
  claimed_at: '2026-11-28T00:00:00.000Z',
  claim_generation: 'gen-rc04',
  line_count: 1,
  counted_count: 0,
};

const line: CountingLine = {
  recount_line_id: 'line-rc04',
  lasyncro_variant_id: 'variant-rc04',
  location_code: BIN,
  counted_quantity: null,
  count_method: null,
  scan_count: null,
  counted_at: null,
  skip_reason: null,
  skipped_at: null,
  product_title: 'Blue mug',
  variant_title: null,
  sku: 'SKU-RC04',
  image_url: null,
};

const counted: CountingLine = { ...line, counted_quantity: 0, count_method: 'unit_scan', counted_at: '2026-11-28T00:01:00.000Z' };

function apiError(status: number, error: string, code?: string) {
  return Object.assign(new Error(error), { response: { status, data: { error, ...(code ? { code } : {}) } } });
}

function buildProps(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    task,
    onComplete: jest.fn(),
    onFetchLines: jest.fn().mockResolvedValue([line]),
    onFetchFindings: jest.fn().mockResolvedValue([]),
    onCreateFinding: jest.fn().mockResolvedValue({}),
    onClaimTask: jest.fn().mockResolvedValue(undefined),
    onResolveBarcode: jest.fn().mockResolvedValue({ lasyncro_variant_id: 'variant-rc04' }),
    onRecordCount: jest.fn().mockResolvedValue(undefined),
    onSkipLine: jest.fn().mockResolvedValue(undefined),
    onCloseTask: jest.fn().mockResolvedValue(undefined),
    onCreateOpeningLine: jest.fn(),
    onCompleteOpening: jest.fn(),
    ...overrides,
  };
}

async function confirmBin() {
  const input = await screen.findByPlaceholderText('Scan bin barcode');
  fireEvent.change(input, { target: { value: BIN } });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm bin' }));
  return screen.findByPlaceholderText('Scan product barcode');
}

beforeEach(() => sessionStorage.clear());


describe('RC04 quantity entry in the existing blind session', () => {
  async function openQuantity(props = buildProps()) {
    render(<CountingSessionPage {...(props as unknown as CountingSessionPageProps)} />);
    await confirmBin();
    fireEvent.click(screen.getByRole('button', { name: 'Enter quantity' }));
    return screen.findByRole('textbox', { name: 'Quantity counted' });
  }

  it.each([0, 12, 2147483646, 2147483647])('explicitly confirms %i with bin_quantity, without expected stock', async (quantity) => {
    const props = buildProps();
    const input = await openQuantity(props);
    const confirm = screen.getByRole('button', { name: 'Confirm quantity' });
    expect(input).toHaveValue('');
    expect(confirm).toBeDisabled();
    expect(document.body.textContent).not.toMatch(/expected|variance|on.hand/i);
    fireEvent.change(input, { target: { value: String(quantity) } });
    expect(props.onRecordCount).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() => expect(props.onRecordCount).toHaveBeenCalledWith(TASK_ID, line.recount_line_id, { counted_quantity: quantity, count_method: 'bin_quantity' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(getComputedStyle(screen.getByRole('button', { name: 'Finish Count' })).minHeight).toBe('44px');
  });

  it.each(['', '-1', '1.5', '1e2', 'NaN', '2147483648'])('refuses invalid quantity %s', async (raw) => {
    const props = buildProps();
    const input = await openQuantity(props);
    fireEvent.change(input, { target: { value: raw } });
    const confirm = screen.getByRole('button', { name: 'Confirm quantity' });
    expect(confirm).toBeDisabled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(props.onRecordCount).not.toHaveBeenCalled();
  });

  it('displays untouched products as Not counted', async () => {
    const props = buildProps();
    render(<CountingSessionPage {...(props as unknown as CountingSessionPageProps)} />);
    await confirmBin();
    expect(screen.getByText('Not counted')).toBeInTheDocument();
  });

  it('blocks bin completion without implicitly recording zero', async () => {
    const props = buildProps();
    render(<CountingSessionPage {...(props as unknown as CountingSessionPageProps)} />);
    await confirmBin();
    fireEvent.click(screen.getByRole('button', { name: 'Done With This Bin' }));
    expect(props.onRecordCount).not.toHaveBeenCalled();
  });

  it('keeps individual scan tallying unchanged and prevents mixing it with quantity entry', async () => {
    const props = buildProps();
    render(<CountingSessionPage {...(props as unknown as CountingSessionPageProps)} />);
    const scanner = await confirmBin();
    fireEvent.change(scanner, { target: { value: 'PRODUCT' } });
    fireEvent.keyDown(scanner, { key: 'Enter' });
    await waitFor(() => expect(props.onResolveBarcode).toHaveBeenCalledWith('PRODUCT'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Enter quantity' })).toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'Done With This Bin' }));
    await waitFor(() => expect(props.onRecordCount).toHaveBeenCalledWith(TASK_ID, line.recount_line_id, { counted_quantity: 1, count_method: 'unit_scan' }));
  });

  it('never infers successful zero quantity confirmation from server lines', async () => {
    const props = buildProps({ onRecordCount: jest.fn().mockRejectedValue(new Error('Network Error')),
      onFetchLines: jest.fn().mockResolvedValueOnce([line]).mockResolvedValue([{ ...counted, count_method: 'bin_quantity' }]) });
    const input = await openQuantity(props);
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm quantity' }));
    await waitFor(() => expect(props.onRecordCount).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Confirm quantity' })).toBeEnabled());
    expect(screen.queryByText('Count already saved.')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(input).toHaveValue('0');
    expect(props.onFetchLines).toHaveBeenCalledTimes(1);
  });

  it('preserves the draft under Ops Console suspension without submitting', async () => {
    const props = buildProps();
    const { rerender } = render(<CountingSessionPage {...(props as unknown as CountingSessionPageProps)} />);
    await confirmBin();
    fireEvent.click(screen.getByRole('button', { name: 'Enter quantity' }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Quantity counted' }), { target: { value: '7' } });
    rerender(<CountingSessionPage {...({ ...props, suspended: true } as unknown as CountingSessionPageProps)} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    rerender(<CountingSessionPage {...(props as unknown as CountingSessionPageProps)} />);
    expect(await screen.findByRole('textbox', { name: 'Quantity counted' })).toHaveValue('7');
    expect(props.onRecordCount).not.toHaveBeenCalled();
    expect(getComputedStyle(screen.getByRole('button', { name: 'Confirm quantity' })).minHeight).toBe('44px');
  });

  it('keeps a failed quantity available for retry and blocks repeated submissions while saving', async () => {
    let fail!: (e: Error) => void;
    const props = buildProps({ onRecordCount: jest.fn(() => new Promise<void>((_resolve, reject) => { fail = reject; })) });
    const input = await openQuantity(props);
    fireEvent.change(input, { target: { value: '3' } });
    const confirm = screen.getByRole('button', { name: 'Confirm quantity' });
    fireEvent.click(confirm); fireEvent.click(confirm);
    expect(props.onRecordCount).toHaveBeenCalledTimes(1);
    fail(new Error('Network Error'));
    expect(await screen.findByText('Count could not be saved. Check the connection and try again.')).toBeInTheDocument();
    expect(input).toHaveValue('3');
    expect(confirm).toBeEnabled();
  });
});
