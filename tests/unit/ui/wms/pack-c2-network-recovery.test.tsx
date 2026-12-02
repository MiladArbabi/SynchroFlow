/**
 * SF-PACK-B2-1-IMPL-C2-NETWORK-RECOVERY-003 — a consequential Pack write whose
 * server outcome is unknown (no HTTP response) must require reconciliation.
 * Uses real AxiosError shapes; Axios always sets `code` on transport failures.
 */
import React from 'react';
import axios, { AxiosError } from 'axios';
import type { InternalAxiosRequestConfig } from 'axios';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PackSessionPage from '../../../../modules/wms/src/ui/pages/PackSessionPage';
import type { PackFreeScanResult } from '../../../../modules/wms/src/ui/pages/WmsModuleFT2';
import { packNeedsRecovery } from '../../../../modules/wms/src/ui/packSession';

const config = { headers: {} } as InternalAxiosRequestConfig;
const transport = (code: string, message: string) => new AxiosError(message, code, config, {});
const http = (status: number, data: Record<string, unknown>) =>
  new AxiosError('Request failed', AxiosError.ERR_BAD_REQUEST, config, {},
    { status, statusText: '', headers: {}, config, data });

/** Produce an error from a real Axios request whose adapter fails like the XHR/HTTP adapters. */
async function realAxiosFailure(code: string, message: string): Promise<unknown> {
  const client = axios.create({ adapter: (c) => Promise.reject(new AxiosError(message, code, c, {})) });
  try { await client.post('/api/v1/wms/pack/scan', {}); } catch (err) { return err; }
  throw new Error('expected rejection');
}

const transportCases: Array<[string, string, string]> = [
  ['ERR_NETWORK', AxiosError.ERR_NETWORK, 'Network Error'],
  ['ECONNREFUSED', 'ECONNREFUSED', 'connect ECONNREFUSED 127.0.0.1:443'],
  ['ECONNABORTED (timeout)', AxiosError.ECONNABORTED, 'timeout of 15000ms exceeded'],
];

describe('packNeedsRecovery classification', () => {
  it.each(transportCases)('%s without an HTTP response is an unknown outcome', async (_n, code, message) => {
    expect(packNeedsRecovery(transport(code, message))).toBe(true);
    const real = await realAxiosFailure(code, message);
    expect(axios.isAxiosError(real)).toBe(true);
    expect((real as AxiosError).response).toBeUndefined();
    expect(packNeedsRecovery(real)).toBe(true);
  });
  it('plain Error without a response keeps requiring recovery', () => {
    expect(packNeedsRecovery(new Error('Connection lost'))).toBe(true);
  });
  it('HTTP responses retain their established classification', () => {
    expect(packNeedsRecovery(http(409, { error: 'PACK_SESSION_SUPERSEDED' }))).toBe(true);
    expect(packNeedsRecovery(http(409, { code: 'PACK_RETRYABLE_CONFLICT' }))).toBe(true);
    expect(packNeedsRecovery(http(422, { error: 'PACK_DECISION_LINE_NOT_IN_ORDER' }))).toBe(false);
    expect(packNeedsRecovery(http(400, { error: 'UNKNOWN_BARCODE' }))).toBe(false);
    expect(packNeedsRecovery(http(503, {}))).toBe(false);
  });
  it('server-decided refusals relayed without a transport (free-scan result codes) are unchanged', () => {
    expect(packNeedsRecovery({ code: 'PACK_SESSION_HELD_BY_OTHER', message: 'x' })).toBe(true);
    expect(packNeedsRecovery({ code: 'UNIT_WRONG_ORDER', message: 'x' })).toBe(false);
  });
});

const initial = (over: Partial<PackFreeScanResult> = {}): PackFreeScanResult => ({
  type: 'order_opened', pick_batch_id: 'batch-nr', lasyncro_order_id: 'order-nr', lasyncro_unit_id: null,
  order_complete: false, order_packed: false, auto_claimed: false, has_carrier_label: false,
  invoice_printed: false, variant: null, order: null,
  line_items: [{ lasyncro_line_item_id: 'line-nr', lasyncro_variant_id: 'variant-nr', product_title: 'Mug',
    quantity: 2, packed_quantity: 0, packable_quantity: 2, pack_scanned: false,
    has_tracked_unit: false, image_url: null, sku: null, generic_remaining_quantity: 2 }], ...over,
});
const accepted = (qty: number) => initial({ line_items: [{ ...initial().line_items[0], packed_quantity: qty,
  generic_remaining_quantity: 2 - qty, pack_scanned: qty === 2 }] });

function setup(extra: Record<string, unknown> = {}) {
  const props = { initialFreeScanResult: initial(), onPackFreeScan: jest.fn(), onPackCountConfirm: jest.fn(),
    onPrintInvoice: jest.fn().mockResolvedValue(undefined), onPrintLabel: jest.fn().mockResolvedValue(undefined),
    onCreateProblemTask: jest.fn(), onComplete: jest.fn(), onRefreshOrder: jest.fn(), ...extra };
  render(<PackSessionPage labelPurchasingEnabled {...(props as any)} />); return props;
}
// The hint changes with server progress; its "N of M confirmed" suffix is stable.
const input = () => screen.getByPlaceholderText(/of \d+ confirmed/i);
async function scan(value = 'MUG') { await act(async () => {
  fireEvent.change(input(), { target: { value } }); fireEvent.keyDown(input(), { key: 'Enter' });
}); }

describe('PackSessionPage: unknown write outcome requires reconciliation', () => {
  it.each(transportCases)('%s on a product confirm blocks further scans, never replays and never prints', async (_n, code, message) => {
    const p = setup(); p.onPackCountConfirm.mockRejectedValue(transport(code, message));
    await scan();
    await waitFor(() => expect(input()).toBeDisabled());
    await scan(); // a second physical scan is refused client-side
    expect(p.onPackCountConfirm).toHaveBeenCalledTimes(1);
    expect(p.onPrintInvoice).not.toHaveBeenCalled(); expect(p.onPrintLabel).not.toHaveBeenCalled();
  });

  it('an LSU free-scan transport failure also requires reconciliation', async () => {
    const p = setup(); p.onPackFreeScan.mockRejectedValue(transport(AxiosError.ERR_NETWORK, 'Network Error'));
    await scan('LSU-NR-1');
    await waitFor(() => expect(input()).toBeDisabled());
    expect(p.onPackFreeScan).toHaveBeenCalledTimes(1); expect(p.onPrintInvoice).not.toHaveBeenCalled();
  });

  it('explicit refresh reconciles an already-accepted scan from server state without replay', async () => {
    const p = setup(); p.onPackCountConfirm.mockRejectedValue(transport(AxiosError.ECONNABORTED, 'timeout'));
    p.onRefreshOrder.mockResolvedValue(accepted(2)); // the uncertain write had in fact been accepted
    await scan(); await waitFor(() => expect(input()).toBeDisabled());
    expect(input()).toHaveAttribute('placeholder', expect.stringContaining('0 of 2 confirmed'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh order' })); });
    await waitFor(() => expect(input()).toBeEnabled());
    expect(input()).toHaveAttribute('placeholder', expect.stringContaining('2 of 2 confirmed'));
    expect(p.onRefreshOrder).toHaveBeenCalledTimes(1);
    expect(p.onPackCountConfirm).toHaveBeenCalledTimes(1);
    expect(p.onPrintInvoice).not.toHaveBeenCalled(); // reconciliation alone is not an accepted scan
  });

  it('a failed refresh keeps recovery active', async () => {
    const p = setup(); p.onPackCountConfirm.mockRejectedValue(transport(AxiosError.ERR_NETWORK, 'Network Error'));
    p.onRefreshOrder.mockRejectedValue(transport(AxiosError.ERR_NETWORK, 'Network Error'));
    await scan(); await waitFor(() => expect(input()).toBeDisabled());
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh order' })); });
    expect(input()).toBeDisabled();
  });

  it('a refresh started before a newer unknown outcome cannot clear that newer recovery', async () => {
    let finishRefresh: (r: PackFreeScanResult) => void = () => undefined;
    const report = jest.fn().mockRejectedValue(transport(AxiosError.ERR_NETWORK, 'Network Error'));
    const p = setup({ onReportPackProblem: report });
    p.onPackCountConfirm.mockRejectedValue(transport(AxiosError.ERR_NETWORK, 'Network Error'));
    p.onRefreshOrder.mockImplementation(() => new Promise((resolve) => { finishRefresh = resolve; }));
    await scan(); await waitFor(() => expect(input()).toBeDisabled());
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh order' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /report a problem/i })); });
    fireEvent.change(screen.getByLabelText('Affected product'), { target: { value: 'line-nr' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Report' })); });
    expect(report).toHaveBeenCalledTimes(1);
    await act(async () => { finishRefresh(accepted(1)); });
    expect(input()).toBeDisabled();
  });

  it('recognized HTTP session refusals keep their existing message and recovery', async () => {
    const p = setup(); p.onPackCountConfirm.mockRejectedValue(http(409, { error: 'PACK_SESSION_SUPERSEDED', message: 'Resume this order.' }));
    await scan(); expect(await screen.findByText('Resume this order.')).toBeInTheDocument();
    expect(input()).toBeDisabled(); expect(p.onPrintInvoice).not.toHaveBeenCalled();
  });

  it('an HTTP refusal that is not a recovery class leaves scanning available', async () => {
    const p = setup(); p.onPackCountConfirm.mockRejectedValue(http(400, { error: 'UNKNOWN_BARCODE', message: 'Unknown barcode.' }));
    await scan(); expect(await screen.findByText('Unknown barcode.')).toBeInTheDocument();
    expect(input()).toBeEnabled(); expect(p.onPrintInvoice).not.toHaveBeenCalled();
  });
});
