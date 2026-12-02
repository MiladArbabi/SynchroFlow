/**
 * SF-PACK-B2-1-IMPL-C2-INVOICE-RECOVERY-004 — operator-controlled invoice retry/reprint on the
 * order's existing invoice job. GET /orders/:id/invoice is idempotent (one job per order) and its
 * invoice_printed flag means "PDF requested", not "paper printed".
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PackSessionPage from '../../../../modules/wms/src/ui/pages/PackSessionPage';
import type { PackFreeScanResult } from '../../../../modules/wms/src/ui/pages/WmsModuleFT2';

type Helper = typeof import('../../../../apps/frontend/src/pages/wms/packSessionApi')['printPackInvoiceOnce'];
/** A fresh module instance models a separate tab/page load: no shared in-memory flights. */
const freshTab = (): Helper => {
  let helper!: Helper;
  jest.isolateModules(() => { helper = require('../../../../apps/frontend/src/pages/wms/packSessionApi').printPackInvoiceOnce; });
  return helper;
};
/** Minimal Web Locks: one holder per name, FIFO (models Chromium cross-tab locks). */
function installLocks() {
  const tails = new Map<string, Promise<unknown>>();
  const locks = { request: (name: string, cb: () => Promise<unknown>) => {
    const prev = tails.get(name) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(cb);
    tails.set(name, run.catch(() => undefined)); return run;
  } };
  Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
}
const deferred = () => { let resolve!: (v?: unknown) => void; let reject!: (e: unknown) => void;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; };

beforeEach(() => { localStorage.clear(); installLocks(); });
afterEach(() => { delete (navigator as unknown as { locks?: unknown }).locks; });

describe('invoice print helper', () => {
  it('a failed print does not poison the cache: an explicit retry dispatches again on the same job', async () => {
    const print = freshTab(); const job = jest.fn().mockRejectedValueOnce(new Error('PDF failed')).mockResolvedValueOnce({ status: 'dispatched' });
    await expect(print('shop', 'o1', job)).rejects.toThrow('PDF failed');
    await expect(print('shop', 'o1', job, { explicit: true })).resolves.toEqual({ status: 'dispatched' });
    expect(job).toHaveBeenCalledTimes(2);
  });
  it('after a failed automatic attempt, another automatic trigger never replays it', async () => {
    const print = freshTab(); const job = jest.fn().mockRejectedValue(new Error('printer rejected'));
    await expect(print('shop', 'o2', job)).rejects.toThrow();
    await expect(print('shop', 'o2', job)).resolves.toEqual({ status: 'skipped', previous: 'attempted' });
    expect(job).toHaveBeenCalledTimes(1);
  });
  it('an explicit reprint is allowed after a successful print', async () => {
    const print = freshTab(); const job = jest.fn().mockResolvedValue({ status: 'opened' });
    // 005: dispatch counts are asserted at each step, so a source that ignores `explicit` fails on
    // the reprint itself (job not re-dispatched), not on an unrelated result-shape mismatch.
    await print('shop', 'o3', job);
    expect(job).toHaveBeenCalledTimes(1);
    await print('shop', 'o3', job); // automatic replay after success is suppressed
    expect(job).toHaveBeenCalledTimes(1);
    const reprint = await print('shop', 'o3', job, { explicit: true });
    expect(job).toHaveBeenCalledTimes(2); // the explicit reprint dispatches again on the same job
    expect(reprint).toEqual({ status: 'opened' });
  });
  it('two tabs starting the automatic print together dispatch once', async () => {
    const tabA = freshTab(); const tabB = freshTab(); const gate = deferred();
    const job = jest.fn(() => gate.promise.then(() => ({ status: 'dispatched' as const })));
    const a = tabA('shop', 'o4', job); const b = tabB('shop', 'o4', job);
    await Promise.resolve(); gate.resolve(); await Promise.all([a, b]);
    expect(job).toHaveBeenCalledTimes(1);
  });
  it('a second tab never automatically replays an attempt that failed in the first tab', async () => {
    const tabA = freshTab(); const tabB = freshTab(); const job = jest.fn().mockRejectedValue(new Error('response lost'));
    await expect(tabA('shop', 'o5', job)).rejects.toThrow();
    await expect(tabB('shop', 'o5', job)).resolves.toEqual({ status: 'skipped', previous: 'attempted' });
    expect(job).toHaveBeenCalledTimes(1);
  });
  it('concurrent explicit clicks join one in-flight request', async () => {
    const print = freshTab(); const gate = deferred();
    const job = jest.fn(() => gate.promise.then(() => ({ status: 'dispatched' as const })));
    const a = print('shop', 'o6', job, { explicit: true }); const b = print('shop', 'o6', job, { explicit: true });
    await Promise.resolve(); gate.resolve(); await Promise.all([a, b]); expect(job).toHaveBeenCalledTimes(1);
  });
});

const initial = (over: Partial<PackFreeScanResult> = {}): PackFreeScanResult => ({
  type: 'order_opened', pick_batch_id: 'batch-ir', lasyncro_order_id: 'order-ir', lasyncro_unit_id: null,
  order_complete: false, order_packed: false, auto_claimed: false, has_carrier_label: false,
  invoice_printed: false, variant: null, order: null,
  line_items: [{ lasyncro_line_item_id: 'line-ir', lasyncro_variant_id: 'variant-ir', product_title: 'Mug',
    quantity: 2, packed_quantity: 0, packable_quantity: 2, pack_scanned: false,
    has_tracked_unit: false, image_url: null, sku: null, generic_remaining_quantity: 2 }], ...over,
});
const progress = (qty: number) => [{ ...initial().line_items[0], packed_quantity: qty, generic_remaining_quantity: 2 - qty,
  lsu_outstanding_quantity: 0, pack_scanned: qty === 2 }];
function setup(value = initial(), print = jest.fn().mockResolvedValue({ status: 'dispatched' })) {
  const props = { initialFreeScanResult: value, onPackFreeScan: jest.fn(), onPackCountConfirm: jest.fn(),
    onPrintInvoice: print, onPrintLabel: jest.fn().mockResolvedValue(undefined),
    onCreateProblemTask: jest.fn(), onComplete: jest.fn() };
  const view = render(<PackSessionPage labelPurchasingEnabled {...(props as any)} />); return { ...props, ...view };
}
const input = () => screen.getByPlaceholderText(/of \d+ confirmed/i);
async function scan() { await act(async () => {
  fireEvent.change(input(), { target: { value: 'MUG' } }); fireEvent.keyDown(input(), { key: 'Enter' });
}); }
const click = async (name: RegExp | string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

describe('PackSessionPage invoice recovery', () => {
  it('the first accepted scan triggers exactly one automatic attempt (order id only)', async () => {
    const p = setup(); p.onPackCountConfirm.mockResolvedValue({ lines: progress(1) });
    await scan(); await waitFor(() => expect(p.onPrintInvoice).toHaveBeenCalledTimes(1));
    expect(p.onPrintInvoice).toHaveBeenCalledWith('order-ir');
    p.onPackCountConfirm.mockResolvedValue({ lines: progress(1) }); await scan(); p.rerender(<PackSessionPage labelPurchasingEnabled {...(p as any)} />);
    expect(p.onPrintInvoice).toHaveBeenCalledTimes(1);
  });
  it('open, resume and a rejected scan trigger no print', async () => {
    const p = setup(); p.onPackCountConfirm.mockRejectedValue({ response: { status: 400, data: { error: 'UNKNOWN_BARCODE', message: 'Unknown.' } } });
    await scan(); await act(async () => {}); expect(p.onPrintInvoice).not.toHaveBeenCalled();
  });
  it('a failed automatic print offers Retry invoice, which re-requests the existing job explicitly', async () => {
    const print = jest.fn().mockRejectedValueOnce(new Error('PDF failed')).mockResolvedValueOnce({ status: 'dispatched' });
    const p = setup(initial(), print); p.onPackCountConfirm.mockResolvedValue({ lines: progress(1) });
    await scan(); expect(await screen.findByText(/Invoice not delivered/)).toBeInTheDocument();
    await click('Retry invoice');
    await waitFor(() => expect(print).toHaveBeenLastCalledWith('order-ir', { explicit: true }));
    expect(print).toHaveBeenCalledTimes(2);
    expect(await screen.findByText(/accepted by the printer service/)).toBeInTheDocument();
  });
  it('a printer rejection on retry stays retryable without automatic replay', async () => {
    const print = jest.fn().mockRejectedValue(new Error('printer rejected'));
    const p = setup(initial(), print); p.onPackCountConfirm.mockResolvedValue({ lines: progress(1) });
    await scan(); await screen.findByRole('button', { name: 'Retry invoice' });
    await click('Retry invoice'); await screen.findByRole('button', { name: 'Retry invoice' });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(print).toHaveBeenCalledTimes(2); // one automatic + one operator retry, nothing silent
  });
  it('a resumed order with invoice_printed=true offers an explicit reprint and never prints automatically', async () => {
    const p = setup(initial({ invoice_printed: true }));
    expect(screen.getByText(/requested earlier/)).toBeInTheDocument();
    expect(screen.queryByText(/sent to printer/i)).not.toBeInTheDocument();
    expect(p.onPrintInvoice).not.toHaveBeenCalled();
    await click('Reprint invoice');
    await waitFor(() => expect(p.onPrintInvoice).toHaveBeenCalledWith('order-ir', { explicit: true }));
  });
  it('a packed order whose invoice failed is held after the label until retry or explicit Done', async () => {
    const print = jest.fn().mockRejectedValueOnce(new Error('response lost')).mockResolvedValueOnce({ status: 'opened' });
    const p = setup(initial(), print); p.onPackCountConfirm.mockResolvedValue({ lines: progress(2), order_packed: true });
    await scan(); await waitFor(() => expect(p.onPrintLabel).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(p.onComplete).not.toHaveBeenCalled();
    expect(screen.getByText(/invoice was not confirmed/i)).toBeInTheDocument();
    await click('Retry invoice'); await waitFor(() => expect(print).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/printer delivery not confirmed/)).toBeInTheDocument();
    expect(p.onPrintLabel).toHaveBeenCalledTimes(1);
    await click('Done'); expect(p.onComplete).toHaveBeenCalledTimes(1);
  });
  it('a successful invoice keeps the existing automatic completion after the label', async () => {
    const p = setup(); p.onPackCountConfirm.mockResolvedValue({ lines: progress(2), order_packed: true });
    await scan(); await waitFor(() => expect(p.onComplete).toHaveBeenCalledTimes(1));
    expect(p.onPrintInvoice).toHaveBeenCalledTimes(1);
  });
  it('an earlier uncertain attempt in this browser is surfaced, not replayed', async () => {
    const print = jest.fn().mockResolvedValue({ status: 'skipped', previous: 'attempted' });
    const p = setup(initial(), print); p.onPackCountConfirm.mockResolvedValue({ lines: progress(1) });
    await scan(); expect(await screen.findByText(/may not have reached the printer/)).toBeInTheDocument();
    expect(print).toHaveBeenCalledTimes(1); expect(screen.getByRole('button', { name: 'Retry invoice' })).toBeEnabled();
  });
  it('invoice failure never blocks scanning, alters scan payloads or requests a label before packed', async () => {
    const p = setup(initial(), jest.fn().mockRejectedValue(new Error('PDF failed')));
    p.onPackCountConfirm.mockResolvedValue({ lines: progress(1), order_packed: false });
    await scan(); await screen.findByRole('button', { name: 'Retry invoice' });
    expect(input()).toBeEnabled(); await scan();
    expect(p.onPackCountConfirm).toHaveBeenCalledTimes(2);
    expect(Object.keys(p.onPackCountConfirm.mock.calls[1][0]).sort()).toEqual(['client_event_id', 'quantity_confirmed', 'scanned_value']);
    expect(p.onPrintLabel).not.toHaveBeenCalled();
  });
  it('a double click on Retry invoice sends one request', async () => {
    const gate = deferred(); const print = jest.fn().mockRejectedValueOnce(new Error('x')).mockImplementationOnce(() => gate.promise);
    const p = setup(initial(), print); p.onPackCountConfirm.mockResolvedValue({ lines: progress(1) });
    await scan(); const retry = await screen.findByRole('button', { name: 'Retry invoice' });
    await act(async () => { fireEvent.click(retry); fireEvent.click(retry); });
    expect(print).toHaveBeenCalledTimes(2); await act(async () => { gate.resolve({ status: 'dispatched' }); });
  });
});
