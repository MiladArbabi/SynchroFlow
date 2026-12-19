// GH-1372 LU-09 — the identity step, resume, and refusals that must not advance.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import CountingSessionPage, { type CountingLine, type CountingTask } from '../../../../modules/wms/src/ui/pages/CountingSessionPage';

const taskId = '12345678-1234-4234-8234-123456789abc';
const lineId = '22345678-1234-4234-8234-123456789abc';
const generation = '32345678-1234-4234-8234-123456789abc';
const task: CountingTask = { recount_task_id: taskId, label: 'CNT-ID', status: 'claimed', scope: 'location', blind: true, assigned_to: 9, claimed_by: 9, created_at: '2026-12-16T00:00:00Z', claimed_at: '2026-12-16T00:00:00Z', claim_generation: generation, purpose: 'opening_inventory', scope_location_code: 'PICK-01', line_count: 1, counted_count: 1 };
const counted: CountingLine = { recount_line_id: lineId, lasyncro_variant_id: '42345678-1234-4234-8234-123456789abc', location_code: 'PICK-01', counted_quantity: 1, count_method: 'bin_quantity', scan_count: null, counted_at: '2026-12-16T00:00:00Z', skip_reason: null, skipped_at: null, product_title: 'Blue mug', variant_title: null, sku: 'MUG', image_url: null, reference_quantity: 2 };

function setup(line: CountingLine, extra: Record<string, unknown> = {}) {
  const props = {
    task, onComplete: jest.fn(), onFetchLines: jest.fn(async () => [line]), onFetchFindings: jest.fn().mockResolvedValue([]),
    onCreateFinding: jest.fn(), onClaimTask: jest.fn(), onResolveBarcode: jest.fn(), onRecordCount: jest.fn(),
    onSkipLine: jest.fn(), onCloseTask: jest.fn(), onSearchProducts: jest.fn().mockResolvedValue([]),
    onCreateOpeningLine: jest.fn(), onCompleteOpening: jest.fn().mockResolvedValue({ status: 'committed' }),
    onScanIdentity: jest.fn().mockResolvedValue({ scanned_units: 1 }), onSealIdentity: jest.fn().mockResolvedValue({}),
    ...extra,
  };
  render(<CountingSessionPage {...(props as any)} />);
  return props;
}

async function confirmBin() {
  const field = await screen.findByPlaceholderText('Scan bin barcode');
  fireEvent.change(field, { target: { value: 'PICK-01' } }); fireEvent.keyDown(field, { key: 'Enter' });
  fireEvent.click(await screen.findByRole('button', { name: 'Review & Complete Bin' }));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /Confirm/ }));
}

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });

describe('GH-1372 LU-09 — identity step', () => {
  it('scans, seals, then completes a reduced labelled count', async () => {
    const line = { ...counted, capture_required: true };
    const props = setup(line, {
      onSealIdentity: jest.fn(async () => { line.identity_sealed = true; }),
    });
    await confirmBin();
    const unit = await screen.findByRole('textbox', { name: 'Scan unit label' });
    expect(props.onCompleteOpening).not.toHaveBeenCalled();
    fireEvent.change(unit, { target: { value: 'LSU-1' } }); fireEvent.keyDown(unit, { key: 'Enter' });
    const finish = screen.getByRole('button', { name: 'Finish unit scan' });
    await waitFor(() => expect(finish).toBeEnabled());
    fireEvent.click(finish);
    await waitFor(() => expect(props.onCompleteOpening).toHaveBeenCalledWith(taskId, task.claim_generation));
    expect(props.onScanIdentity).toHaveBeenCalledWith(taskId, lineId, generation, 'LSU-1');
    expect(props.onSealIdentity).toHaveBeenCalledWith(taskId, lineId, generation);
  });

  it('resumes from the scans the server already holds', async () => {
    setup({ ...counted, capture_required: true, scanned_units: 1 });
    await confirmBin();
    expect(await screen.findByText('1 of 1 scanned')).toBeInTheDocument();
  });

  it('does not advance when the server sends the count to review', async () => {
    const props = setup({ ...counted, capture_required: true }, {
      onCompleteOpening: jest.fn().mockResolvedValue({ status: 'manual_review' }),
    });
    await confirmBin();
    fireEvent.click(await screen.findByRole('button', { name: "I can't scan these units" }));
    expect(await screen.findByText('This count was sent for review. Bin stock was not changed.')).toBeInTheDocument();
    expect(props.onComplete).not.toHaveBeenCalled();
  });

  it('asks for the omitted quantities instead of advancing', async () => {
    const props = setup(counted, {
      onCompleteOpening: jest.fn().mockResolvedValue({ status: 'manual_review', omitted_variant_ids: ['x'] }),
    });
    await confirmBin();
    expect(await screen.findByText(/Some products previously in this bin have no quantity/)).toBeInTheDocument();
    expect(props.onComplete).not.toHaveBeenCalled();
  });
});
