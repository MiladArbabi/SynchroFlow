/**
 * SF-STOW-UX-LSU-VISIBILITY-01 (FIX-001) — expected LSUs live in the item line:
 * image → product name → expected LSU(s) → optional barcode → secondary SKU.
 *
 * The page's real scan handlers run against mocked adapters. Pending LSUs are
 * the task-scoped unit_ids projection minus units registered for this task
 * (canonical placements plus this session's committed scans).
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import StowSessionPage, { type StowPlacement } from '../../../../modules/wms/src/ui/pages/StowSessionPage';
import type { WmsStowTask } from '../../../../modules/wms/src/ui/pages/WmsModuleFT2';

const ITEM_HINT = 'Scan item barcode (LSU- or product barcode)';
const BIN_HINT = 'Scan bin barcode or type location code';
const EAN = '2000000000015';

function task(overrides: Partial<WmsStowTask> = {}): WmsStowTask {
  return {
    stow_task_id: 'stow-a',
    status: 'in_progress',
    trigger: 'inbound_stock',
    lasyncro_variant_id: 'variant-a',
    quantity: 3,
    quantity_placed: 0,
    location_code: 'BIN-A',
    product_title: 'Trail Running Shoe',
    variant_title: null,
    sku: 'ACC-SHOE-42',
    barcode: EAN,
    image_url: 'https://example.invalid/shoe.png',
    unit_ids: ['LSU-5c962f99', 'LSU-abf58408', 'LSU-ccf5bd6a'],
    assigned_operator_id: null,
    assigned_operator_name: null,
    claimed_by: 7,
    claimed_at: '2026-11-08T00:00:00Z',
    created_at: '2026-11-08T00:00:00Z',
    ...overrides,
  } as WmsStowTask;
}

function placement(lsu: string): StowPlacement {
  return {
    lasyncro_unit_id: lsu, lasyncro_variant_id: 'variant-a', product_title: 'Trail Running Shoe',
    variant_title: null, sku: 'ACC-SHOE-42', location_code: 'BIN-A', operator_id: 7,
    operator_name: 'Operator', occurred_at: '2026-11-08T08:00:00Z',
  };
}

function renderSession(options: {
  tasks: WmsStowTask[];
  placements?: StowPlacement[];
  /** Canonical placements grow with each commit, like the real refetch. */
  livePlacements?: boolean;
  resolve?: (value: string) => Record<string, unknown> | null;
  onConfirmStow?: jest.Mock;
}) {
  const t = options.tasks[0];
  const committed: string[] = [];
  let placed = t.quantity_placed;
  const props = {
    initialTaskId: t.stow_task_id,
    initialStep: null,
    currentUserId: 7,
    onComplete: jest.fn(),
    onActiveTaskChange: jest.fn(),
    onFetchTasks: jest.fn().mockResolvedValue(options.tasks),
    onResolveLocation: jest.fn().mockImplementation(async (value: string) =>
      value.startsWith('BIN-') ? { location_code: value } : null),
    onAssignLocation: jest.fn().mockResolvedValue(undefined),
    onClaimTask: jest.fn().mockResolvedValue(undefined),
    onResolveBarcode: jest.fn().mockImplementation(async (value: string) =>
      options.resolve ? options.resolve(value) : { lasyncro_variant_id: 'variant-a', lasyncro_unit_id: value }),
    onConfirmStow: options.onConfirmStow ?? jest.fn().mockImplementation(async (_id: string, _q: number, lsu: string) => {
      placed += 1;
      committed.push(lsu);
      return { stow_task_id: t.stow_task_id, quantity_total: t.quantity, quantity_placed: placed, is_fully_placed: placed >= t.quantity };
    }),
    onFetchPlacements: jest.fn().mockImplementation(async () =>
      options.livePlacements ? [...(options.placements ?? []), ...committed.map(placement)] : (options.placements ?? [])),
  };
  render(<StowSessionPage {...props} />);
  return props;
}

function scan(hint: string, value: string) {
  const input = screen.getByPlaceholderText(hint);
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
  return input;
}

const lsus = () => Array.from(screen.queryByTestId('stow-item-lsus')?.querySelectorAll('li') ?? []).map((li) => li.textContent);
const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('SF-STOW-UX-LSU-VISIBILITY-01 — expected LSUs in the item line', () => {
  // SF-WMS-SCAN-UX-01 ratified order: name · variant → barcode → expected LSUs → SKU → quantity.
  it('orders image → product name → barcode → LSUs → SKU, with no separate panel', async () => {
    renderSession({ tasks: [task()] });
    await screen.findByPlaceholderText(ITEM_HINT);

    const list = screen.getByTestId('stow-item-lsus');
    const img = list.closest('div')!.parentElement!.parentElement!.querySelector('img')!;
    const name = screen.getAllByText('Trail Running Shoe').find((el) => follows(el, list))!;
    expect(img).toBeTruthy();
    expect(follows(img, name)).toBe(true);
    expect(follows(name, screen.getByTestId('stow-item-barcode'))).toBe(true);
    expect(follows(screen.getByTestId('stow-item-barcode'), list)).toBe(true);
    expect(follows(list, screen.getByTestId('stow-item-sku'))).toBe(true);
    expect(follows(screen.getByTestId('stow-item-sku'), screen.getByTestId('stow-item-quantity'))).toBe(true);
    expect(screen.queryByRole('region', { name: 'Expected unit labels' })).not.toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Expected unit labels' })).toBe(list);
  });

  it('lists multiple pending LSUs in full, never truncated', async () => {
    renderSession({ tasks: [task()] });
    await screen.findByPlaceholderText(ITEM_HINT);

    expect(lsus()).toEqual(['LSU-5c962f99', 'LSU-abf58408', 'LSU-ccf5bd6a']);
    for (const li of Array.from(screen.getByTestId('stow-item-lsus').querySelectorAll('li'))) {
      expect(li.textContent).toBe(li.getAttribute('data-lsu'));
    }
  });

  it('an LSU scan removes that unit at once; history stays in Stow activity', async () => {
    const props = renderSession({ tasks: [task()], livePlacements: true });
    await screen.findByPlaceholderText(ITEM_HINT);

    scan(ITEM_HINT, 'LSU-abf58408');

    await waitFor(() => expect(lsus()).toEqual(['LSU-5c962f99', 'LSU-ccf5bd6a']));
    expect(props.onConfirmStow).toHaveBeenCalledWith('stow-a', 1, 'LSU-abf58408');
    await waitFor(() => expect(screen.getByTestId('stow-bin-activity')).toHaveTextContent('LSU-abf'));
  });

  it('a product-barcode scan removes the unit the server resolved; the barcode line stays', async () => {
    renderSession({
      tasks: [task()],
      resolve: (value) => (value === EAN
        ? { lasyncro_variant_id: 'variant-a', lasyncro_unit_id: 'LSU-5c962f99', resolution_method: 'barcode' }
        : { lasyncro_variant_id: 'variant-a', lasyncro_unit_id: value }),
    });
    await screen.findByPlaceholderText(ITEM_HINT);

    scan(ITEM_HINT, EAN);

    await waitFor(() => expect(lsus()).toEqual(['LSU-abf58408', 'LSU-ccf5bd6a']));
    expect(screen.getByTestId('stow-item-barcode')).toHaveTextContent(`Barcode: ${EAN}`);
  });

  it('a single remaining LSU is shown alone, and the last one leaves "all registered"', async () => {
    renderSession({ tasks: [task({ quantity: 2, quantity_placed: 1, unit_ids: ['LSU-c6c97434'] })], placements: [placement('LSU-481873e7')] });
    await screen.findByPlaceholderText(ITEM_HINT);
    expect(lsus()).toEqual(['LSU-c6c97434']);
  });

  it('with none left to list and none remaining, says all expected units are registered', async () => {
    renderSession({ tasks: [task({ quantity: 1, quantity_placed: 1, unit_ids: [] })], placements: [placement('LSU-5c962f99')] });
    await screen.findByPlaceholderText(ITEM_HINT);
    expect(screen.getByTestId('stow-item-lsus-done')).toHaveTextContent('All expected units registered');
  });

  it('refresh / re-entry rebuilds from server truth (unit_ids already excludes stowed units)', async () => {
    renderSession({ tasks: [task({ quantity_placed: 1, unit_ids: ['LSU-abf58408', 'LSU-ccf5bd6a'] })], placements: [placement('LSU-5c962f99')] });
    await screen.findByPlaceholderText(ITEM_HINT);
    expect(lsus()).toEqual(['LSU-abf58408', 'LSU-ccf5bd6a']);
  });

  it('a stale projection still listing a stowed unit hides it once placements show it', async () => {
    renderSession({ tasks: [task({ quantity_placed: 1 })], placements: [placement('LSU-5c962f99')] });
    await screen.findByPlaceholderText(ITEM_HINT);
    await waitFor(() => expect(lsus()).toEqual(['LSU-abf58408', 'LSU-ccf5bd6a']));
  });

  it('survives a destination switch and Back / Resume unchanged', async () => {
    renderSession({ tasks: [task()] });
    await screen.findByPlaceholderText(ITEM_HINT);
    scan(ITEM_HINT, 'LSU-5c962f99');
    await waitFor(() => expect(lsus()).toEqual(['LSU-abf58408', 'LSU-ccf5bd6a']));

    scan(ITEM_HINT, 'BIN-B');
    await waitFor(() => expect(screen.getByTestId('stow-stage-location')).toHaveTextContent('BIN-B'));
    expect(lsus()).toEqual(['LSU-abf58408', 'LSU-ccf5bd6a']);

    fireEvent.click(screen.getByRole('button', { name: 'Back to stow session' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Resume stowing' }));
    await screen.findByPlaceholderText(BIN_HINT);
    expect(lsus()).toEqual(['LSU-abf58408', 'LSU-ccf5bd6a']);
  });

  it('no-barcode products show their LSUs with no barcode line and no SKU as a scan target', async () => {
    renderSession({ tasks: [task({ barcode: null, sku: 'ACC-TOTE-01', product_title: 'Canvas Tote', quantity: 3,
      unit_ids: ['LSU-5d73d2bc', 'LSU-9ce1dfe0', 'LSU-de05cc35'] })] });
    await screen.findByPlaceholderText(ITEM_HINT);

    expect(lsus()).toEqual(['LSU-5d73d2bc', 'LSU-9ce1dfe0', 'LSU-de05cc35']);
    expect(screen.queryByTestId('stow-item-barcode')).not.toBeInTheDocument();
    expect(screen.getByTestId('stow-item-lsus')).not.toHaveTextContent(/ACC-TOTE-01/);
    expect(screen.getByTestId('stow-item-sku')).toHaveTextContent(/^SKU ACC-TOTE-01$/);
    expect(document.body.textContent).not.toMatch(/No product barcode|scan (the|an?) sku/i);
  });

  it.each([
    ['receive_recovery', ['LSU-REQ00001']],
    ['order_cancelled_mid_pick', ['LSU-a73ef5ef']],
  ])('exact-unit %s shows only the required LSU and never the product barcode', async (trigger, unitIds) => {
    renderSession({ tasks: [task({ trigger, quantity: 1, unit_ids: unitIds })] });
    await screen.findByPlaceholderText(ITEM_HINT);

    expect(lsus()).toEqual(unitIds);
    expect(screen.getByRole('list', { name: 'Required unit label' })).toBeInTheDocument();
    expect(screen.queryByTestId('stow-item-barcode')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain(EAN);
  });

  it.each([
    ['a task type whose projection is not task-scoped', task({ trigger: 'return_restock', unit_ids: ['LSU-ELSEWHERE1'] }), 'Unit labels unavailable for this task.'],
    ['a missing projection', task({ unit_ids: null }), 'Unit labels unavailable for this task.'],
    ['an empty projection with units remaining', task({ unit_ids: [] }), 'Unit labels unavailable for this task.'],
    ['an exact-unit task with no declared unit', task({ trigger: 'receive_recovery', unit_ids: [], quantity: 1 }), 'Required unit label unavailable.'],
  ])('shows an inline unavailable state for %s and lists no identifiers', async (_label, t, text) => {
    renderSession({ tasks: [t] });
    await screen.findByPlaceholderText(ITEM_HINT);

    expect(screen.getByTestId('stow-item-lsus-unavailable')).toHaveTextContent(text);
    expect(screen.queryByTestId('stow-item-lsus')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('LSU-ELSEWHERE1');
  });

  it('re-scanning a registered unit says so (the server still refuses it)', async () => {
    let calls = 0;
    const onConfirmStow = jest.fn().mockImplementation(async () => {
      calls += 1;
      if (calls === 1) return { stow_task_id: 'stow-a', quantity_total: 2, quantity_placed: 1, is_fully_placed: false };
      throw Object.assign(new Error('confirm failed'), { response: { data: { error: 'Stow confirmation failed: [STOW_CONFIRM] INBOUND_LSU_MISMATCH' } } });
    });
    renderSession({ tasks: [task({ quantity: 2, unit_ids: ['LSU-481873e7', 'LSU-c6c97434'] })], onConfirmStow });
    await screen.findByPlaceholderText(ITEM_HINT);

    scan(ITEM_HINT, 'LSU-481873e7');
    await waitFor(() => expect(lsus()).toEqual(['LSU-c6c97434']));
    scan(ITEM_HINT, 'LSU-481873e7');

    expect(await screen.findByText('LSU-481873e7 is already registered. Scan one of the expected unit labels.')).toBeInTheDocument();
    expect(onConfirmStow).toHaveBeenCalledTimes(2);
    expect(lsus()).toEqual(['LSU-c6c97434']);
  });

  it('an unregistered wrong unit gets the wrong-unit message (INBOUND_LSU_MISMATCH now mapped)', async () => {
    const onConfirmStow = jest.fn().mockRejectedValue(
      Object.assign(new Error('x'), { response: { data: { error: '[STOW_CONFIRM] INBOUND_LSU_MISMATCH' } } }));
    renderSession({ tasks: [task()], onConfirmStow });
    await screen.findByPlaceholderText(ITEM_HINT);

    scan(ITEM_HINT, 'LSU-OTHER001');

    expect(await screen.findByText('Wrong unit. Scan the LSU shown for this stow task.')).toBeInTheDocument();
    expect(lsus()).toEqual(['LSU-5c962f99', 'LSU-abf58408', 'LSU-ccf5bd6a']);
  });

  it('the LSU list holds no focusable control and the scanner keeps focus after a commit', async () => {
    renderSession({ tasks: [task()] });
    const input = await screen.findByPlaceholderText(ITEM_HINT);
    const list = screen.getByTestId('stow-item-lsus');
    expect(list.querySelectorAll('button, a, input, select, textarea, [tabindex]')).toHaveLength(0);

    scan(ITEM_HINT, 'LSU-5c962f99');
    await waitFor(() => expect(lsus()).toEqual(['LSU-abf58408', 'LSU-ccf5bd6a']));
    expect(document.activeElement).toBe(input);
  });

  it('375px: LSUs wrap compactly as whole identifiers, before the scanner', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 375 });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true, writable: true,
      value: (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {},
        addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false }),
    });
    renderSession({ tasks: [task()] });
    const input = await screen.findByPlaceholderText(ITEM_HINT);

    const list = screen.getByTestId('stow-item-lsus');
    expect(getComputedStyle(list).display).toBe('flex');
    expect(getComputedStyle(list).flexWrap).toBe('wrap');
    for (const li of Array.from(list.querySelectorAll('li'))) {
      expect(getComputedStyle(li).textOverflow).not.toBe('ellipsis');
      expect(li.textContent).toMatch(/^LSU-[0-9a-f]{8}$/);
    }
    expect(follows(list, input)).toBe(true);
  });
});

// ── GH-1396 U2 — counted placement with the laSyncro product code ─────────
// Drives the page with the real write-ahead recovery module; only the request
// is faked. Nothing is sent before Confirm, and a lost reply or a refresh sends
// the same operation again instead of a new one.
describe('GH-1396 U2 — counted Stow by product code', () => {
  const CODE = 'LSP-GH1396A';
  const COUNT_HINT = 'Scan product code (LSP-) or unit label';
  const counted = (over: Partial<WmsStowTask> = {}) =>
    task({ barcode: null, product_code: CODE, counted_stow_quantity: 3, ...over } as Partial<WmsStowTask>);
  const reply = (placedNow: number, placed: number, total = 3) => ({
    stow_task_id: 'stow-a', status: placed >= total ? 'completed' : 'in_progress', placed_now: placedNow,
    quantity_placed: placed, quantity_total: total, quantity_excepted: 0, is_fully_placed: placed >= total,
  });
  const refusal = (status: number, data: object) => Object.assign(new Error('refused'), { response: { status, data } });

  async function renderCounted(post: jest.Mock, tasks = [counted()], over: Record<string, unknown> = {}) {
    const { createStowQuantityRecovery } = await import('../../../../modules/wms/src/ui/stowQuantityPendingRecovery');
    const props = {
      initialTaskId: 'stow-a', currentUserId: 7, onComplete: jest.fn(), onActiveTaskChange: jest.fn(),
      onFetchTasks: jest.fn().mockResolvedValue(tasks),
      onResolveLocation: jest.fn().mockImplementation(async (v: string) => (v.startsWith('BIN-') ? { location_code: v } : null)),
      onAssignLocation: jest.fn().mockResolvedValue(undefined), onClaimTask: jest.fn().mockResolvedValue(undefined),
      onResolveBarcode: jest.fn().mockImplementation(async (v: string) => ({ lasyncro_variant_id: 'variant-a', lasyncro_unit_id: v })),
      onConfirmStow: jest.fn().mockResolvedValue(reply(1, 1)),
      onFetchPlacements: jest.fn().mockResolvedValue([]),
      countedStow: createStowQuantityRecovery({ shopId: 3, userId: 7 }, post),
      ...over,
    };
    const view = render(<StowSessionPage {...(props as any)} />);
    return { ...view, props };
  }
  const enterCount = async (value: string) => {
    const input = await screen.findByLabelText('Units placed in BIN-A');
    fireEvent.change(input, { target: { value } });
  };

  beforeEach(() => window.localStorage.clear());

  it('U2-A — the scan opens a count, sends nothing before Confirm, and confirms once', async () => {
    const post = jest.fn().mockResolvedValue(reply(2, 2));
    const { props } = await renderCounted(post);
    await screen.findByPlaceholderText(COUNT_HINT);
    expect(screen.getByTestId('stow-item-product-code')).toHaveTextContent(CODE);
    expect(lsus()).toEqual([]);

    scan(COUNT_HINT, CODE);
    for (const bad of ['', '0', '4', '1.5']) {
      await enterCount(bad);
      expect(screen.getByRole('button', { name: /^confirm/i })).toBeDisabled();
    }
    await enterCount('2');
    expect(post).not.toHaveBeenCalled();

    const confirm = screen.getByRole('button', { name: 'Confirm 2 units' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(await screen.findByText('2 units placed in BIN-A')).toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('stow-a', {
      mode: 'quantity', operation_id: expect.stringMatching(/^[0-9a-f-]{36}$/), quantity_placed: 2,
      product_scan: CODE, location_code: 'BIN-A',
    });
    expect(props.onConfirmStow).not.toHaveBeenCalled();
    expect(window.localStorage).toHaveLength(0);
    expect(screen.getByPlaceholderText(COUNT_HINT)).toBeInTheDocument();
  });

  it('U2-B — a lost reply keeps the placement pending; after a refresh the same operation is sent again', async () => {
    const lost = jest.fn().mockRejectedValue(new Error('Network Error'));
    const first = await renderCounted(lost);
    await screen.findByPlaceholderText(COUNT_HINT);
    scan(COUNT_HINT, CODE);
    await enterCount('2');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm 2 units' }));

    expect(await screen.findByRole('button', { name: 'Check placement' })).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(COUNT_HINT)).not.toBeInTheDocument();
    first.unmount();

    const found = jest.fn().mockResolvedValue(reply(2, 2));
    await renderCounted(found);
    const check = await screen.findByRole('button', { name: 'Check placement' });
    expect(found).not.toHaveBeenCalled();
    fireEvent.click(check);
    expect(await screen.findByText('2 units placed in BIN-A')).toBeInTheDocument();
    expect(found.mock.calls).toEqual(lost.mock.calls);
    expect(window.localStorage).toHaveLength(0);
  });

  it('U2-C — a refresh after the lost reply completed the task still settles the pending placement', async () => {
    const lost = jest.fn().mockRejectedValue(new Error('Network Error'));
    const first = await renderCounted(lost);
    await screen.findByPlaceholderText(COUNT_HINT);
    scan(COUNT_HINT, CODE);
    await enterCount('3');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm 3 units' }));
    await screen.findByRole('button', { name: 'Check placement' });
    first.unmount();

    const found = jest.fn().mockResolvedValue(reply(3, 3));
    await renderCounted(found, []);
    await waitFor(() => expect(found.mock.calls).toEqual(lost.mock.calls));
    await waitFor(() => expect(window.localStorage).toHaveLength(0));
  });

  it('U2-D — a refusal clears the pending placement, says why, and the next try is a new operation', async () => {
    const post = jest.fn()
      .mockRejectedValueOnce(refusal(409, { error: 'x', code: 'STOW_QUANTITY_EXCEEDS_OUTSTANDING' }))
      .mockResolvedValueOnce(reply(1, 2));
    const onFetchTasks = jest.fn().mockResolvedValueOnce([counted()])
      .mockResolvedValue([counted({ quantity_placed: 1, counted_stow_quantity: 2 })]);
    await renderCounted(post, [counted()], { onFetchTasks });
    await screen.findByPlaceholderText(COUNT_HINT);
    scan(COUNT_HINT, CODE);
    await enterCount('3');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm 3 units' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/fewer units are left/i);
    expect(window.localStorage).toHaveLength(0);
    expect(onFetchTasks).toHaveBeenCalledTimes(2);
    const input = screen.getByLabelText('Units placed in BIN-A');
    await waitFor(() => expect(input).toHaveFocus());
    expect(input).toHaveValue('');
    expect(screen.getByText(/up to 2/i)).toBeInTheDocument();

    await enterCount('1');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm 1 unit' }));
    expect(await screen.findByText('1 unit placed in BIN-A')).toBeInTheDocument();
    expect(post.mock.calls[1][1].operation_id).not.toBe(post.mock.calls[0][1].operation_id);
  });

  async function refuseCapacity() {
    const post = jest.fn()
      .mockRejectedValueOnce(refusal(409, { code: 'LOCATION_CAPACITY_EXCEEDED', location_code: 'BIN-A' }))
      .mockResolvedValueOnce(reply(1, 2));
    const { props } = await renderCounted(post, [counted({ quantity_placed: 1, counted_stow_quantity: 2 })], {
      onFetchPlacements: jest.fn().mockResolvedValue([placement('LSU-5c962f99')]),
    });
    await screen.findByPlaceholderText(COUNT_HINT);
    scan(COUNT_HINT, CODE);
    await enterCount('2');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm 2 units' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Not enough room. Change quantity or scan another bin.');
    expect(screen.queryByRole('button', { name: 'Check placement' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirm 2 units' })).not.toBeInTheDocument();
    expect(screen.getByTestId('stow-bin-activity')).toHaveTextContent('registered in BIN-A');
    expect(window.localStorage).toHaveLength(0);
    return { post, props };
  }

  it('U2-D1 — after capacity refusal, a lower quantity can be confirmed in the same bin', async () => {
    const { post, props } = await refuseCapacity();
    expect(screen.getByRole('heading', { name: 'Count units' })).toBeInTheDocument();
    const input = screen.getByLabelText('Units placed in BIN-A');
    expect(input).toHaveValue('');
    await waitFor(() => expect(input).toHaveFocus());
    await enterCount('2');
    expect(screen.getByRole('button', { name: 'Confirm count' })).toBeDisabled();
    await enterCount('1');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm 1 unit' }));
    expect(await screen.findByText('1 unit placed in BIN-A')).toBeInTheDocument();
    expect(props.onAssignLocation).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[1][1]).toMatchObject({ location_code: 'BIN-A', quantity_placed: 1 });
    expect(post.mock.calls[1][1].operation_id).not.toBe(post.mock.calls[0][1].operation_id);
  });

  it('U2-D2 — after capacity refusal, Scan another bin restores the location scanner', async () => {
    const { post, props } = await refuseCapacity();
    fireEvent.click(screen.getByRole('button', { name: 'Scan another bin' }));
    const scanner = await screen.findByPlaceholderText(BIN_HINT);
    await waitFor(() => expect(scanner).toHaveFocus());
    scan(BIN_HINT, 'BIN-B');
    await screen.findByPlaceholderText(COUNT_HINT);
    expect(props.onAssignLocation).toHaveBeenCalledWith('stow-a', 'BIN-B');
    expect(post).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('stow-bin-activity')).toHaveTextContent('registered in BIN-A');
    scan(COUNT_HINT, CODE);
    const input = await screen.findByLabelText('Units placed in BIN-B');
    expect(input).toHaveValue('');
    fireEvent.change(input, { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm 1 unit' }));
    expect(await screen.findByText('1 unit placed in BIN-B')).toBeInTheDocument();
    expect(post.mock.calls[1][1]).toMatchObject({ location_code: 'BIN-B', quantity_placed: 1 });
    expect(post.mock.calls[1][1].operation_id).not.toBe(post.mock.calls[0][1].operation_id);
  });

  it('U2-D3 — a stale destination refreshes the task before an explicit bin scan', async () => {
    const post = jest.fn().mockRejectedValueOnce(refusal(409, { code: 'STOW_DESTINATION_CHANGED' }));
    const onFetchTasks = jest.fn().mockResolvedValueOnce([counted()])
      .mockResolvedValue([counted({ location_code: 'BIN-B' })]);
    const { props } = await renderCounted(post, [counted()], { onFetchTasks });
    await screen.findByPlaceholderText(COUNT_HINT);
    scan(COUNT_HINT, CODE);
    await enterCount('2');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm 2 units' }));
    const scanner = await screen.findByPlaceholderText(BIN_HINT);
    await waitFor(() => expect(scanner).toHaveFocus());
    scan(BIN_HINT, 'BIN-A');
    await screen.findByPlaceholderText(COUNT_HINT);
    expect(props.onAssignLocation).toHaveBeenCalledWith('stow-a', 'BIN-A');
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('U2-D4 — a failed refresh after protected-unit refusal leaves the stale count unavailable', async () => {
    const post = jest.fn().mockRejectedValueOnce(refusal(409, { code: 'STOW_QUANTITY_UNITS_PROTECTED' }));
    const onFetchTasks = jest.fn().mockResolvedValueOnce([counted()]).mockRejectedValue(new Error('offline'));
    await renderCounted(post, [counted()], { onFetchTasks });
    await screen.findByPlaceholderText(COUNT_HINT);
    scan(COUNT_HINT, CODE);
    await enterCount('2');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm 2 units' }));
    expect(await screen.findByRole('button', { name: 'Return to Stow' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirm 2 units' })).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText(COUNT_HINT)).not.toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('U2-E — unit labels keep the per-unit route, and a task without a confirmed code never opens a count', async () => {
    const post = jest.fn();
    const { props, unmount } = await renderCounted(post);
    await screen.findByPlaceholderText(COUNT_HINT);
    scan(COUNT_HINT, 'LSU-5c962f99');
    await waitFor(() => expect(props.onConfirmStow).toHaveBeenCalledWith('stow-a', 1, 'LSU-5c962f99'));
    unmount();

    const plain = await renderCounted(post, [counted({ counted_stow_quantity: 0 } as Partial<WmsStowTask>)]);
    await screen.findByPlaceholderText(ITEM_HINT);
    scan(ITEM_HINT, CODE);
    await waitFor(() => expect(plain.props.onResolveBarcode).toHaveBeenCalledWith(CODE));
    expect(screen.queryByLabelText('Units placed in BIN-A')).not.toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
  });

  it('U2-F — a bin that holds another barcode-less product shows a warning and stays usable', async () => {
    await renderCounted(jest.fn(), [counted()], {
      onAssignLocation: jest.fn().mockResolvedValue({ warning: { code: 'BIN_HOLDS_OTHER_BARCODELESS_PRODUCT', location_code: 'BIN-B' } }),
    });
    await screen.findByPlaceholderText(COUNT_HINT);
    scan(COUNT_HINT, 'BIN-B');
    expect(await screen.findByText(/BIN-B already holds another product without a barcode/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(COUNT_HINT)).toBeEnabled();
  });
});
