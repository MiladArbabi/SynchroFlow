// SF-L2.8 QTY-01..06 — opening count quantity and interaction simplification
// (owner-ratified OC-D23–D31). Opening counts only; ordinary Reconcile
// Inventory keeps its controls (QTY-06 guard at the end).
//
// QTY-01 inline numeric field and +/− on each unsaved row; no Enter quantity
//        modal, None here or Can't count in normal opening interaction.
// QTY-02 empty field until counted; selection is not a count; a scan adds one;
//        invalid input is refused; Save Bin Count never defaults to zero.
// QTY-03 compact removal of an unsaved selection through the server authority.
// QTY-04 inline edit before save; saved correction keeps the existing path.
// QTY-05 completed bins expose no quantity or removal controls.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { screen as ux11Screen, within as ux11Within } from '@testing-library/react';
import CountingSessionPage, { type CountingLine, type CountingTask } from '../../../../modules/wms/src/ui/pages/CountingSessionPage';
import { createRecountRecovery } from '../../../../apps/frontend/src/pages/wms/recountRecoveryApi';
import { readPendingRecount } from '../../../../modules/wms/src/ui/recountPendingRecovery';
import { axiosInstance } from '../../../../apps/frontend/src/api/axiosConfig';

jest.mock('../../../../apps/frontend/src/utils/authStore', () => ({ getSessionGeneration: () => 11 }));
jest.mock('../../../../apps/frontend/src/api/axiosConfig', () => ({ axiosInstance: { get: jest.fn(), post: jest.fn() } }));

const scope = { shopId: 7, userId: 9 };
const taskId = '12345678-1234-4234-8234-123456789abc';
const lineId = '22345678-1234-4234-8234-123456789abc';
const line2Id = '72345678-1234-4234-8234-123456789abc';
const generation = '32345678-1234-4234-8234-123456789abc';
const variantId = '42345678-1234-4234-8234-123456789abc';
const task: CountingTask = { recount_task_id: taskId, label: 'CNT-QTY', status: 'claimed', scope: 'location', blind: true, assigned_to: 9, claimed_by: 9, created_at: '2026-12-16T00:00:00Z', claimed_at: '2026-12-16T00:00:00Z', claim_generation: generation, purpose: 'opening_inventory', scope_location_code: 'PICK-01', line_count: 1, counted_count: 0 };
const mug: CountingLine = { recount_line_id: lineId, lasyncro_variant_id: variantId, location_code: 'PICK-01', counted_quantity: null, count_method: null, scan_count: null, counted_at: null, skip_reason: null, skipped_at: null, product_title: 'Blue mug', variant_title: null, sku: 'MUG', image_url: null, removal_eligible: true };
const plate: CountingLine = { ...mug, recount_line_id: line2Id, lasyncro_variant_id: '82345678-1234-4234-8234-123456789abc', product_title: 'Red plate', sku: null };
const savedMug: CountingLine = { ...mug, counted_quantity: 5, count_method: 'bin_quantity', counted_at: '2026-12-16T01:00:00Z' };

const get = axiosInstance.get as jest.Mock, post = axiosInstance.post as jest.Mock;
function receipt() {
  const p = readPendingRecount(scope)!;
  return { status: 'recorded', shop_id: 7, operator_id: 9, operation_identity: p.request.operation_id, request: p.request, result: { recount_line_id: p.request.payload.line_id, recorded: true, ...(p.request.payload.correction ? { replacement_line_id: '92345678-1234-4234-8234-123456789abc' } : {}) } };
}
function setup(initial: CountingLine[] = [mug], extra: Record<string, unknown> = {}) {
  let serverLines = initial;
  const adapter = createRecountRecovery(scope, 11, () => true, () => true);
  const props = {
    task, recountRecovery: { ...adapter, refreshTask: jest.fn().mockResolvedValue(task) }, onComplete: jest.fn(),
    onFetchLines: jest.fn(async () => serverLines), onFetchFindings: jest.fn().mockResolvedValue([]), onCreateFinding: jest.fn(),
    onClaimTask: jest.fn(), onResolveBarcode: jest.fn().mockResolvedValue({ lasyncro_variant_id: variantId }),
    onRecordCount: jest.fn(), onSkipLine: jest.fn(), onCloseTask: jest.fn(),
    onSearchProducts: jest.fn().mockResolvedValue([]),
    onCreateOpeningLine: jest.fn(), onCompleteOpening: jest.fn(),
    onRemoveOpeningLine: jest.fn(async (_t: string, id: string) => { serverLines = serverLines.filter((l) => l.recount_line_id !== id); }),
    ...extra,
  };
  render(<CountingSessionPage {...(props as any)} />);
  return props;
}
async function confirmBin() {
  const field = await screen.findByPlaceholderText('Scan bin barcode');
  fireEvent.change(field, { target: { value: 'PICK-01' } }); fireEvent.keyDown(field, { key: 'Enter' });
  return screen.findByPlaceholderText('Scan barcode or search products');
}
async function scanMug() {
  const field = screen.getByPlaceholderText('Scan barcode or search products');
  fireEvent.change(field, { target: { value: 'MUG' } }); fireEvent.keyDown(field, { key: 'Enter' });
  await waitFor(() => expect(field).toHaveValue(''));
}
const qty = (name = 'Blue mug') => screen.getByRole('textbox', { name: `Quantity counted for ${name}` });
const saveBin = saveBinCount;

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); get.mockReset(); post.mockReset();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (_k: unknown, _o: unknown, run: (held: object) => unknown) => run({}) } });
  post.mockResolvedValue({ data: {} }); get.mockImplementation(async () => ({ data: receipt() }));
});

describe('QTY-01 — inline quantity controls', () => {
  it('shows a direct field and +/− on the row, without the modal or None here / Can\'t count', async () => {
    setup(); await confirmBin();
    expect(qty()).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Increase Blue mug' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Decrease Blue mug' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Enter quantity' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'None here' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: "Can't count" })).not.toBeInTheDocument();
  });

  it('+ and − adjust the unsaved quantity without saving', async () => {
    setup(); await confirmBin();
    fireEvent.click(screen.getByRole('button', { name: 'Increase Blue mug' }));
    fireEvent.click(screen.getByRole('button', { name: 'Increase Blue mug' }));
    expect(qty()).toHaveValue('2');
    fireEvent.click(screen.getByRole('button', { name: 'Decrease Blue mug' }));
    expect(qty()).toHaveValue('1');
    expect(post).not.toHaveBeenCalled();
  });
});

describe('QTY-02 — quantity truth', () => {
  it('an uncounted product shows an empty field, not zero', async () => {
    setup(); await confirmBin();
    expect(qty()).toHaveValue('');
  });

  it('a unit scan adds exactly one to the field', async () => {
    setup(); await confirmBin(); await scanMug(); await scanMug();
    expect(qty()).toHaveValue('2');
  });

  it('Save Bin Count refuses an unresolved quantity instead of saving zero', async () => {
    setup([mug, plate]); await confirmBin();
    fireEvent.change(qty(), { target: { value: '3' } });
    await saveBin();
    expect(await screen.findByText('Enter a quantity for each product, or remove it.')).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });

  it('an explicit 0 is a real count and saves as bin_quantity', async () => {
    setup(); await confirmBin();
    fireEvent.change(qty(), { target: { value: '0' } });
    await saveBin();
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0][1]).toMatchObject({ counted_quantity: 0, count_method: 'bin_quantity' });
  });

  it.each(['-1', '1.5', 'abc', '2147483648'])('invalid %s is refused at save', async (value) => {
    setup(); await confirmBin();
    fireEvent.change(qty(), { target: { value } });
    await saveBin();
    expect(await screen.findByText('Enter a whole number for each product, or remove it.')).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });
});

describe('QTY-03 — removing an accidental selection', () => {
  it('DP-03b: a removable selection with a zero reference can be removed', async () => {
    const props = setup([{ ...mug, reference_quantity: 0, removal_eligible: true } as CountingLine]);
    await confirmBin();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Blue mug' }));
    await waitFor(() => expect(props.onRemoveOpeningLine).toHaveBeenCalled());
  });
  it('DP-03c: a server-ineligible selection cannot be removed even with a zero reference', async () => {
    setup([{ ...mug, reference_quantity: 0, removal_eligible: false }]);
    await confirmBin();
    expect(screen.queryByRole('button', { name: 'Remove Blue mug' })).not.toBeInTheDocument();
  });
  it('Remove calls the server authority and drops the unsaved row and its tally', async () => {
    const props = setup([mug, plate]); await confirmBin(); await scanMug();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Blue mug' }));
    await waitFor(() => expect(props.onRemoveOpeningLine).toHaveBeenCalledWith(taskId, lineId, generation));
    await waitFor(() => expect(screen.queryByText('Blue mug')).not.toBeInTheDocument());
    expect(screen.getByText('Red plate')).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });

  it('a refused removal keeps the row and its quantity', async () => {
    const props = setup([mug], { onRemoveOpeningLine: jest.fn().mockRejectedValue(new Error('Refused')) });
    await confirmBin(); await scanMug();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Blue mug' }));
    await waitFor(() => expect(props.onRemoveOpeningLine).toHaveBeenCalled());
    expect(await screen.findByText('Refused')).toBeInTheDocument();
    expect(qty()).toHaveValue('1');
  });

  it('saved lines offer no removal', async () => {
    setup([savedMug]); await confirmBin(); await screen.findByText('Count recorded');
    expect(screen.queryByRole('button', { name: 'Remove Blue mug' })).not.toBeInTheDocument();
  });
});

describe('QTY-04 — editable quantities', () => {
  it('typing replaces the scanned tally before saving and saves the typed total', async () => {
    setup(); await confirmBin(); await scanMug(); await scanMug();
    fireEvent.change(qty(), { target: { value: '7' } });
    expect(post).not.toHaveBeenCalled();
    await saveBin();
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0][1]).toMatchObject({ counted_quantity: 7, count_method: 'bin_quantity' });
  });

  it('a saved count is corrected through the existing correction lineage', async () => {
    setup([savedMug]); await confirmBin(); await screen.findByText('Count recorded');
    fireEvent.click(screen.getByRole('button', { name: 'Edit quantity' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Quantity counted' }), { target: { value: '4' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm quantity' }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0][1]).toMatchObject({ counted_quantity: 4, correction: true });
  });
});

describe('QTY-05 — completed bins are not editable', () => {
  it('a committed task shows no inline quantity or removal controls', async () => {
    setup([savedMug], { task: { ...task, status: 'committed' } });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: /Quantity counted for/ })).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /^Remove / })).not.toBeInTheDocument();
  });
});

describe('QTY-02 provenance — a typed total survives reload as bin_quantity', () => {
  it('DP-04: an explicit zero survives reload and records as bin_quantity', async () => {
    const first = render(<CountingSessionPage {...(setupProps() as any)} />);
    await confirmBin();
    fireEvent.change(qty(), { target: { value: '0' } });
    first.unmount();
    render(<CountingSessionPage {...(setupProps() as any)} />);
    await resumeBin();
    expect(qty()).toHaveValue('0');
    await saveBin();
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0][1]).toMatchObject({ counted_quantity: 0, count_method: 'bin_quantity' });
  });

  it('reload keeps the typed total and saves it as bin_quantity', async () => {
    const first = render(<CountingSessionPage {...(setupProps() as any)} />);
    await confirmBin();
    fireEvent.change(qty(), { target: { value: '7' } });
    first.unmount();
    render(<CountingSessionPage {...(setupProps() as any)} />);
    await resumeBin();
    expect(qty()).toHaveValue('7');
    await saveBin();
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0][1]).toMatchObject({ counted_quantity: 7, count_method: 'bin_quantity' });
  });

  it('a scanned-only tally still reloads as unit_scan', async () => {
    const first = render(<CountingSessionPage {...(setupProps() as any)} />);
    await confirmBin(); await scanMug(); await scanMug();
    first.unmount();
    render(<CountingSessionPage {...(setupProps() as any)} />);
    await resumeBin();
    await saveBin();
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0][1]).toMatchObject({ counted_quantity: 2, count_method: 'unit_scan' });
  });

  it('provenance is claim-generation scoped: a new claim starts with no typed totals', async () => {
    const first = render(<CountingSessionPage {...(setupProps() as any)} />);
    await confirmBin();
    fireEvent.change(qty(), { target: { value: '7' } });
    first.unmount();
    const other = '52345678-1234-4234-8234-123456789abc';
    render(<CountingSessionPage {...(setupProps({ task: { ...task, claim_generation: other } }) as any)} />);
    await resumeBin();
    expect(qty()).toHaveValue('');
    expect(sessionStorage.getItem(`recount-scan-tally-${taskId}-${generation}-manual`)).toBe(JSON.stringify([lineId]));
    expect(sessionStorage.getItem(`recount-scan-tally-${taskId}-${other}-manual`)).toBeNull();
  });
});

function setupProps(extra: Record<string, unknown> = {}) {
  const adapter = createRecountRecovery(scope, 11, () => true, () => true);
  return {
    task, recountRecovery: { ...adapter, refreshTask: jest.fn().mockResolvedValue(task) }, onComplete: jest.fn(),
    onFetchLines: jest.fn(async () => [mug]), onFetchFindings: jest.fn().mockResolvedValue([]), onCreateFinding: jest.fn(),
    onClaimTask: jest.fn(), onResolveBarcode: jest.fn().mockResolvedValue({ lasyncro_variant_id: variantId }),
    onRecordCount: jest.fn(), onSkipLine: jest.fn(), onCloseTask: jest.fn(),
    onSearchProducts: jest.fn().mockResolvedValue([]), onCreateOpeningLine: jest.fn(), onCompleteOpening: jest.fn(),
    onRemoveOpeningLine: jest.fn(), ...extra,
  };
}

// After a reload the verified location may already be restored; confirm only if asked.
async function resumeBin() {
  await waitFor(() => expect(
    screen.queryByPlaceholderText('Scan bin barcode') ?? screen.queryByPlaceholderText('Scan barcode or search products'),
  ).not.toBeNull());
  if (screen.queryByPlaceholderText('Scan bin barcode')) await confirmBin();
}

// SF-L2.8 UX-09 — scroll-free execution: the shell does not scroll; only the
// product list does. The decorative step track gives way to the count once the
// location is confirmed, so scanner, list and Save Bin Count stay in view.
describe('UX-09 — scroll-free opening execution', () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ ...mug, recount_line_id: `line-${i}`, lasyncro_variant_id: `v-${i}`, product_title: `Product ${i}` }));

  it('confines overflow to the product list', async () => {
    setup(many); await confirmBin();
    const list = screen.getByTestId('opening-count-lines');
    expect(list).toHaveStyle({ overflowY: 'auto' });
    expect(list).toContainElement(screen.getByText('Product 11'));
    expect(list).not.toContainElement(screen.getByRole('button', { name: 'Review & Complete Bin' }));
    expect(list).not.toContainElement(screen.getByPlaceholderText('Scan barcode or search products'));
  });

  it('drops the step track during counting but keeps it for the location scan', async () => {
    setup();
    expect(await screen.findByTestId('count-step-track')).toBeInTheDocument();
    await confirmBin();
    expect(screen.queryByTestId('count-step-track')).not.toBeInTheDocument();
    expect(screen.getByText('PICK-01')).toBeInTheDocument();
  });
});

// SF-L2.8 UX-10 — native browser history/autofill never competes with
// LaSyncro suggestions on opening scan and quantity inputs.
describe('UX-10 — no native browser autocomplete', () => {
  const noAutofill = (input: HTMLElement) => {
    expect(input).toHaveAttribute('autocomplete', 'off');
    expect(input).toHaveAttribute('autocorrect', 'off');
    expect(input).toHaveAttribute('autocapitalize', 'off');
    expect(input).toHaveAttribute('spellcheck', 'false');
  };

  it('applies to the location scanner, unified scan/search input and quantity fields', async () => {
    setup();
    noAutofill(await screen.findByPlaceholderText('Scan bin barcode'));
    await confirmBin();
    noAutofill(screen.getByPlaceholderText('Scan barcode or search products'));
    noAutofill(qty());
  });

  it('keeps LaSyncro suggestions and keyboard selection on the unified input', async () => {
    const props = setup([mug], { onSearchProducts: jest.fn().mockResolvedValue([{ lasyncro_variant_id: variantId, product_title: 'Blue mug', variant_title: null, sku: 'MUG', image_url: null }]) });
    await confirmBin();
    const field = screen.getByRole('combobox', { name: 'Find product' });
    fireEvent.change(field, { target: { value: 'Blu' } });
    await screen.findByRole('option', { name: /Blue mug/ });
    fireEvent.keyDown(field, { key: 'ArrowDown' });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(field).toHaveValue(''));
    expect(props.onCreateOpeningLine).not.toHaveBeenCalled();
  });
});

// SF-L2.8 UX-11: Save Bin Count is superseded by Review & Complete Bin ->
// Confirm & Continue/Complete (same exact-operation save path). Opens the review
// and confirms when quantities are valid; otherwise the review shows the refusal.
async function saveBinCount() {
  fireEvent.click(await ux11Screen.findByRole('button', { name: 'Review & Complete Bin' }));
  const dialog = ux11Screen.queryByRole('dialog');
  if (dialog) fireEvent.click(ux11Within(dialog).getByRole('button', { name: /^Confirm & / }));
}
