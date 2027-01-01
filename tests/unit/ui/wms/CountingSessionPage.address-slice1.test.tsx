// Release D, canonical address, slice 1: Count asks the server which bin a scan
// names, and never confirms another, an ambiguous or an unchecked one.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import CountingSessionPage, {
  type CountingLine, type CountingSessionPageProps, type CountingTask,
} from '../../../../modules/wms/src/ui/pages/CountingSessionPage';

const task: CountingTask = { recount_task_id: 'task-s1', label: 'CNT-1-S1', status: 'claimed', scope: 'location', blind: true,
  assigned_to: 7, claimed_by: 7, created_at: '2026-12-29T00:00:00.000Z', claimed_at: '2026-12-29T00:00:00.000Z',
  claim_generation: 'gen-s1', line_count: 1, counted_count: 0 };
const line: CountingLine = { recount_line_id: 'line-s1', lasyncro_variant_id: 'variant-s1', location_code: 'B-02', counted_quantity: null,
  count_method: null, scan_count: null, counted_at: null, skip_reason: null, skipped_at: null, product_title: 'Blue mug',
  variant_title: null, sku: 'SKU-S1', image_url: null };

function open(onResolveLocation: jest.Mock) {
  const props = { task, onComplete: jest.fn(), onFetchLines: jest.fn().mockResolvedValue([line]), onFetchFindings: jest.fn().mockResolvedValue([]),
    onCreateFinding: jest.fn(), onClaimTask: jest.fn().mockResolvedValue(undefined), onResolveBarcode: jest.fn(), onRecordCount: jest.fn(),
    onSkipLine: jest.fn(), onCloseTask: jest.fn(), onCreateOpeningLine: jest.fn(), onCompleteOpening: jest.fn(), onResolveLocation };
  render(<CountingSessionPage {...(props as unknown as CountingSessionPageProps)} />);
}
async function confirm(value: string) {
  fireEvent.change(await screen.findByPlaceholderText('Scan bin barcode'), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm bin' }));
}
const products = () => screen.queryByPlaceholderText('Scan product barcode');
beforeEach(() => sessionStorage.clear());

it('confirms the bin by its full address', async () => {
  const resolve = jest.fn().mockResolvedValue({ location_code: 'B-02' });
  open(resolve);
  await confirm('A-01-PICK-02-B-02');
  expect(await screen.findByPlaceholderText('Scan product barcode')).toBeInTheDocument();
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(resolve).toHaveBeenCalledWith('A-01-PICK-02-B-02');
});

it.each([
  ['another bin', () => Promise.resolve({ location_code: 'B-04' }), 'Wrong bin. Go to B-02.'],
  ['an unknown value', () => Promise.resolve(null), 'Wrong bin. Go to B-02.'],
  ['an ambiguous value', () => Promise.reject({ response: { status: 409, data: { error: 'LOCATION_IDENTITY_AMBIGUOUS' } } }),
    'This label matches more than one location. Ask a manager to check it.'],
  ['a lost connection', () => Promise.reject(new Error('Network Error')), 'The bin could not be checked. Try again.'],
])('refuses %s and stays on the bin step', async (_name, answer, message) => {
  open(jest.fn(answer));
  await confirm('A-01-PICK-02-B-04');
  expect(await screen.findByText(message)).toBeInTheDocument();
  expect(products()).toBeNull();
});

it('a double press asks once', async () => {
  let answer: (value: { location_code: string }) => void = () => undefined;
  const resolve = jest.fn(() => new Promise<{ location_code: string }>((done) => { answer = done; }));
  open(resolve);
  await confirm('A-01-PICK-02-B-02');
  fireEvent.click(screen.getByRole('button', { name: 'Confirm bin' }));
  expect(resolve).toHaveBeenCalledTimes(1);
  answer({ location_code: 'B-02' });
  await waitFor(() => expect(products()).not.toBeNull());
});

// Certification correction B1: the server is asked about exactly what was scanned.
it.each(['aisle-a-B-02', 'b02 label', 'LOC-B-02', 'b-02'])('sends %s exactly as scanned, and shows it that way', async (value) => {
  const resolve = jest.fn().mockResolvedValue({ location_code: 'B-02' });
  open(resolve);
  fireEvent.change(await screen.findByPlaceholderText('Scan bin barcode'), { target: { value } });
  expect(screen.getByPlaceholderText('Scan bin barcode')).toHaveValue(value);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm bin' }));
  expect(await screen.findByPlaceholderText('Scan product barcode')).toBeInTheDocument();
  expect(resolve.mock.calls).toEqual([[value]]);
});

it.each(['b-02', 'LOC-B-02', 'loc-b-02'])('%s that belongs to another location cannot confirm B-02', async (value) => {
  // As the server answers: the exact value names another location; only the exact code names B-02.
  const resolve = jest.fn(async (scan: string) => ({ location_code: scan === 'B-02' ? 'B-02' : 'OTHER' }));
  open(resolve);
  await confirm(value);
  expect(await screen.findByText('Wrong bin. Go to B-02.')).toBeInTheDocument();
  expect(products()).toBeNull();
  expect(resolve.mock.calls).toEqual([[value]]);
});

// Certification correction C2: spaces are part of the scanned value, so the server judges them too.
const spaced = [['leading', ' B-02'], ['trailing', 'B-02 '], ['surrounding', ' B-02 '], ['surrounding an address', ' A-01-PICK-02-B-02 '], ['a tab before', '\tB-02']];
describe.each([['button', () => fireEvent.click(screen.getByRole('button', { name: 'Confirm bin' }))],
  ['Enter', () => fireEvent.keyDown(screen.getByPlaceholderText('Scan bin barcode'), { key: 'Enter' })]])('submitted with %s', (_how, submit) => {
  // As the server answers: exact values only.
  const exact = (names: Record<string, string>) => jest.fn(async (scan: string) => (names[scan] ? { location_code: names[scan] } : null));
  const enter = async (value: string) => {
    fireEvent.change(await screen.findByPlaceholderText('Scan bin barcode'), { target: { value } });
    submit();
  };

  it.each(spaced)('%s whitespace is sent as it is and confirms nothing', async (_name, value) => {
    const resolve = exact({ 'B-02': 'B-02', 'A-01-PICK-02-B-02': 'B-02' });
    open(resolve);
    await enter(value);
    expect(await screen.findByText('Wrong bin. Go to B-02.')).toBeInTheDocument();
    expect(products()).toBeNull();
    expect(resolve.mock.calls).toEqual([[value]]);
  });

  it('a spaced identity of another location cannot confirm this bin', async () => {
    open(exact({ 'B-02': 'B-02', ' B-02': 'OTHER' }));
    await enter(' B-02');
    expect(await screen.findByText('Wrong bin. Go to B-02.')).toBeInTheDocument();
    expect(products()).toBeNull();
  });

  it.each(['B-02', 'b02 label', 'A-01-PICK-02-B-02'])('the exact identity %s still confirms the bin', async (value) => {
    const resolve = exact({ 'B-02': 'B-02', 'b02 label': 'B-02', 'A-01-PICK-02-B-02': 'B-02' });
    open(resolve);
    await enter(value);
    expect(await screen.findByPlaceholderText('Scan product barcode')).toBeInTheDocument();
    expect(resolve.mock.calls).toEqual([[value]]);
  });
});
