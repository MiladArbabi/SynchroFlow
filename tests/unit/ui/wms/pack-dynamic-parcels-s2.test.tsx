/**
 * SF-SHIP-S2-DYNAMIC-PACK-UX-001 — Dynamic Pack UX (ship_operations_decision_contract.md D03A, S1 F1–F4).
 *
 * Regression contract (UI layer; server semantics are covered by tests/integration/wms/pack-parcel-s1.test.ts):
 *  U1  Package 1 is shown open before any scan, but is never persisted or requested by the client.
 *  U2  The prompt names the active package; it follows the server's active parcel (resume restores P2).
 *  U3  Per-line package allocation comes from the server parcel view (same SKU split shows P1 ×1 · P2 ×1).
 *  U4  "New package" is offered only when the server reports the switch on, the order has more than one unit
 *      and the order is not complete; it is disabled while the open package is empty.
 *  U5  "New package" sends one request with a stable event id (reused after a lost response, new after success)
 *      and renders the server's resulting view: closed package green, new package open.
 *  U6  Closed package contents are inspectable.
 *  U7  Packaging: no selector without merchant profiles; with profiles, none is preselected and a choice is sent.
 *  U8  Legacy orders (F2): no package UI.
 *  U9  No completion button: Pack completion stays automatic.
 */
import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import PackSessionPage from '../../../../modules/wms/src/ui/pages/PackSessionPage';
import type { PackFreeScanResult, PackParcelView } from '../../../../modules/wms/src/ui/pages/WmsModuleFT2';

type Line = PackFreeScanResult['line_items'][number];
const beanie: Line = { lasyncro_line_item_id: 'line-beanie', lasyncro_variant_id: 'v-b', product_title: 'Wool Beanie', quantity: 2,
  packed_quantity: 0, packable_quantity: 2, pack_scanned: false, has_tracked_unit: false, image_url: null, sku: 'WBE-003',
  lsu_outstanding_quantity: 0, generic_remaining_quantity: 2 };
const scarf: Line = { ...beanie, lasyncro_line_item_id: 'line-scarf', lasyncro_variant_id: 'v-s', product_title: 'Linen Scarf',
  quantity: 1, packable_quantity: 1, sku: 'LSC-002', generic_remaining_quantity: 1 };

const base = (parcels: PackParcelView | null | undefined, lines: Line[] = [beanie, scarf]): PackFreeScanResult => ({
  type: 'order_opened', pick_batch_id: 'b', lasyncro_order_id: 'o', lasyncro_unit_id: null, order_complete: false,
  order_packed: false, auto_claimed: false, has_carrier_label: false, invoice_printed: true, variant: null, order: null,
  line_items: lines, parcels,
});
const view = (parcels: PackParcelView['parcels'], multi = true): PackParcelView => ({
  mode: 'parcel', parcels, multi_parcel_enabled: multi,
  active_parcel: parcels.find((p) => p.status === 'open') ? { id: parcels.find((p) => p.status === 'open')!.id,
    sequence: parcels.find((p) => p.status === 'open')!.sequence } : null,
});
const p = (id: string, sequence: number, status: string, lines: [string, number][], profile: string | null = null) => ({
  id, sequence, status, closure_basis: status === 'closed' ? 'next_parcel' : null, packaging_profile_id: profile,
  lines: lines.map(([l, q]) => ({ lasyncro_line_item_id: l, quantity: q, exact_units: [] })),
});
const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';

function setup(initial: PackFreeScanResult, extra: Record<string, unknown> = {}) {
  const props = { initialFreeScanResult: initial, onPackFreeScan: jest.fn(), onPackCountConfirm: jest.fn(),
    onPrintInvoice: jest.fn().mockResolvedValue({ status: 'skipped', previous: 'printed' }), onPrintLabel: jest.fn(),
    onCreateProblemTask: jest.fn(), onComplete: jest.fn(), onScanNext: jest.fn(), ...extra };
  render(<PackSessionPage {...(props as any)} />);
  return props;
}
const cards = () => screen.getAllByTestId('pack-package-card');
// Desktop layout (C4): ledger + packages in the left panel. jsdom has no matchMedia, which MUI reads as mobile.
const setDesktop = (on: boolean) => {
  (window as any).matchMedia = on
    ? (q: string) => ({ matches: true, media: q, onchange: null, addListener() {}, removeListener() {},
      addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })
    : undefined;
};
beforeEach(() => setDesktop(true));
afterAll(() => setDesktop(false));
const scan = async (value: string) => {
  const input = screen.getByRole('textbox', { name: 'Item barcode' });
  await act(async () => { fireEvent.change(input, { target: { value } }); fireEvent.keyDown(input, { key: 'Enter' }); });
};

describe('S2 Dynamic Pack — packages', () => {
  it('U1/U2 — before any scan Package 1 is shown open but not persisted; the prompt names it', () => {
    setup(base(undefined), { onNextParcel: jest.fn() });
    expect(cards()).toHaveLength(1);
    expect(cards()[0]).toHaveAttribute('data-state', 'open');
    expect(cards()[0]).toHaveAttribute('data-persisted', 'false');
    expect(screen.getByTestId('pack-active-package')).toHaveTextContent('Scanning into Package 1');
  });

  it('U2/U3 — resume restores the active Package 2; the split line shows its per-package allocation', () => {
    setup(base(view([p(P1, 1, 'closed', [['line-scarf', 1], ['line-beanie', 1]]), p(P2, 2, 'open', [['line-beanie', 1]])]),
      [{ ...beanie, packed_quantity: 2, pack_scanned: false }, { ...scarf, packed_quantity: 1, pack_scanned: true }]));
    expect(screen.getByTestId('pack-active-package')).toHaveTextContent('Scanning into Package 2');
    expect(cards().map((c) => [c.getAttribute('data-sequence'), c.getAttribute('data-state')])).toEqual([['1', 'closed'], ['2', 'open']]);
    // S8.4 D01: on desktop the ledger is persistent in the left panel (no Contents sheet).
    expect(within(screen.getByTestId('pack-workspace-ledger')).getByTestId('pack-contents-ledger')).toBeInTheDocument();
    const row = screen.getAllByTestId('pack-ledger-row').find((r) => r.getAttribute('data-line-id') === 'line-beanie')!;
    expect(within(row).getAllByTestId('pack-ledger-allocation').map((t) => t.textContent)).toEqual(['P1 ×1', 'P2 ×1']);
    const scarfRow = screen.getAllByTestId('pack-ledger-row').find((r) => r.getAttribute('data-line-id') === 'line-scarf')!;
    expect(within(scarfRow).getAllByTestId('pack-ledger-allocation').map((t) => t.textContent)).toEqual(['P1']);
  });

  it('U4 — New package: hidden when the switch is off, for single-unit orders and for legacy orders', () => {
    setup(base(view([p(P1, 1, 'open', [['line-beanie', 1]])], false)), { onNextParcel: jest.fn() });
    expect(screen.queryByTestId('pack-new-package')).toBeNull();
  });

  it('U4 — single-unit order: no New package (nothing to split)', () => {
    setup(base(view([p(P1, 1, 'open', [])]), [{ ...scarf }]), { onNextParcel: jest.fn() });
    expect(screen.queryByTestId('pack-new-package')).toBeNull();
  });

  it('U8 — legacy order: no package UI and no active-package prompt', () => {
    setup(base({ mode: 'legacy', active_parcel: null, parcels: [], multi_parcel_enabled: true }), { onNextParcel: jest.fn() });
    expect(screen.queryByTestId('pack-packages')).toBeNull();
    expect(screen.queryByTestId('pack-active-package')).toBeNull();
  });

  it('U4 — disabled while the open package is empty (before the first scan)', () => {
    setup(base(view([], true)), { onNextParcel: jest.fn() });
    expect(screen.getByTestId('pack-new-package')).toBeDisabled();
  });

  it('U5/U6 — New package: server view rendered; closed contents inspectable', async () => {
    const after = view([p(P1, 1, 'closed', [['line-scarf', 1]]), p(P2, 2, 'open', [])]);
    const onNextParcel = jest.fn().mockResolvedValueOnce({ parcels: after });
    setup(base(view([p(P1, 1, 'open', [['line-scarf', 1]])]), [beanie, { ...scarf, packed_quantity: 1, pack_scanned: true }]),
      { onNextParcel });
    await act(async () => { fireEvent.click(screen.getByTestId('pack-new-package')); });
    expect(onNextParcel).toHaveBeenCalledTimes(1);
    expect(cards().map((c) => c.getAttribute('data-state'))).toEqual(['closed', 'open']);
    expect(screen.getByTestId('pack-active-package')).toHaveTextContent('Scanning into Package 2');
    expect(screen.getByTestId('pack-new-package')).toBeDisabled(); // Package 2 is empty: no empty parcel can be created
    const toggle = within(cards()[0]).getByRole('button'); // desktop package card: the closed header is the toggle
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(screen.getByTestId('pack-package-contents')).toHaveTextContent('Linen Scarf × 1');
  });

  it('U5 — lost response: no blind retry; the refreshed server view decides (no duplicate package)', async () => {
    const before = base(view([p(P1, 1, 'open', [['line-scarf', 1]])]), [beanie, { ...scarf, packed_quantity: 1, pack_scanned: true }]);
    const committed = { ...before, parcels: view([p(P1, 1, 'closed', [['line-scarf', 1]]), p(P2, 2, 'open', [])]) };
    const onNextParcel = jest.fn().mockRejectedValueOnce(Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK', isAxiosError: true }));
    const onRefreshOrder = jest.fn().mockResolvedValue(committed);
    setup(before, { onNextParcel, onRefreshOrder });
    await act(async () => { fireEvent.click(screen.getByTestId('pack-new-package')); });
    expect(screen.getByTestId('pack-new-package')).toBeDisabled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Refresh order' })); });
    expect(cards().map((c) => c.getAttribute('data-state'))).toEqual(['closed', 'open']);
    expect(screen.getByTestId('pack-new-package')).toBeDisabled();
    expect(onNextParcel).toHaveBeenCalledTimes(1);
  });

  it('U3 — a committed scan updates allocation from the server view returned with it (never optimistic)', async () => {
    const onPackCountConfirm = jest.fn().mockResolvedValue({
      order_complete: false, order_packed: false,
      lines: [{ ...beanie, packed_quantity: 1 }],
      parcels: view([p(P1, 1, 'closed', [['line-scarf', 1]]), p(P2, 2, 'open', [['line-beanie', 1]])]),
    });
    setup(base(view([p(P1, 1, 'closed', [['line-scarf', 1]]), p(P2, 2, 'open', [])]),
      [beanie, { ...scarf, packed_quantity: 1, pack_scanned: true }]), { onPackCountConfirm, onNextParcel: jest.fn() });
    await scan('501234567893');
    expect(cards()[1]).toHaveTextContent('1 unit');
    const row = screen.getAllByTestId('pack-ledger-row').find((r) => r.getAttribute('data-line-id') === 'line-beanie')!;
    expect(within(row).getAllByTestId('pack-ledger-allocation').map((t) => t.textContent)).toEqual(['P2']);
  });

  it('U7 — packaging selector absent without profiles; with profiles nothing is preselected and a choice is sent', async () => {
    const opened = base(view([p(P1, 1, 'open', [['line-scarf', 1]])]), [beanie, { ...scarf, packed_quantity: 1, pack_scanned: true }]);
    setup(opened, { loadPackagingProfiles: jest.fn().mockResolvedValue([]) , onSetParcelPackaging: jest.fn() });
    await act(async () => {});
    expect(screen.queryByTestId('pack-packaging-select')).toBeNull();
  });

  it('U7 — choosing packaging sends the open parcel and profile; the server view is rendered', async () => {
    const opened = base(view([p(P1, 1, 'open', [['line-scarf', 1]])]), [beanie, { ...scarf, packed_quantity: 1, pack_scanned: true }]);
    const onSetParcelPackaging = jest.fn().mockResolvedValue({ parcels: view([p(P1, 1, 'open', [['line-scarf', 1]], 'prof-box')]) });
    setup(opened, {
      loadPackagingProfiles: jest.fn().mockResolvedValue([{ id: 'prof-box', name: 'Small box', packaging_type: 'box', active: true }]),
      onSetParcelPackaging,
    });
    await act(async () => {});
    const select = screen.getByTestId('pack-packaging-select') as HTMLInputElement;
    expect(select.value).toBe(''); // never defaulted
    await act(async () => { fireEvent.change(select, { target: { value: 'prof-box' } }); });
    expect(onSetParcelPackaging).toHaveBeenCalledWith(P1, 'prof-box');
  });

  it('single flow (mobile and desktop) — packages and New package stay in the main column; the ledger is a sheet', () => {
    setDesktop(false);
    setup(base(view([p(P1, 1, 'open', [['line-scarf', 1]])]), [beanie, { ...scarf, packed_quantity: 1, pack_scanned: true }]),
      { onNextParcel: jest.fn() });
    expect(screen.getByTestId('pack-new-package')).toBeEnabled();
    expect(screen.queryByTestId('pack-contents-ledger')).toBeNull();
    expect(screen.getByRole('button', { name: 'Order contents' })).toHaveTextContent('Contents · Package 1');
  });

  it('U9 — no completion button is introduced', () => {
    setup(base(view([p(P1, 1, 'open', [['line-scarf', 1]])])), { onNextParcel: jest.fn() });
    expect(screen.queryByRole('button', { name: /complete packing|complete/i })).toBeNull();
  });
});
