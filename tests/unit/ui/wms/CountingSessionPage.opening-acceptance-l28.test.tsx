// SF-L2-MERCHANT-ACCEPTANCE-001 — L2.8 opening count regression contract.
//
// Live acceptance (lasyncro-launch-acceptance): 26 variants, 23 without SKU,
// none with a barcode, four single-bin opening tasks (PICK-01..04). A merchant
// could not tell which products to count: Find product was empty until two
// characters were typed, the session showed "Bin 1 of 1", and completing a
// location exited the session.
//
// IDs use the L28-OC prefix; the older OC01–OC04 suites
// (CountingSessionPage.oc0*.test.tsx) belong to a prior contract and remain the
// retained evidence for selection, correction, interruption and resumption.
//
// Proposed session interface (ratified at IMPLEMENT, not by this test):
//   openingInventoryProgress — the existing authoritative shop-wide view from
//     GET /api/v1/wms/opening-inventory/progress (subset used here).
//   onContinueOpeningLocation(taskId) — hands the next pending location to the
//     existing task orchestration (claim + session) instead of exiting.
// The current user is the claimant of the active task (task.claimed_by).
//
// Binding UX (2026-12-16): product search is integrated into the scan step
// (shared ProductSearchField combobox, map/global suggestion design), not a
// separate dialog. Scanning stays available beside it.
//
// L28-OC-01  Find product lists the catalogue on explicit interaction, before any typing.
// L28-OC-02  A product with no SKU and no barcode is selectable from that list
//            and enters the count through the opening-line path.
// L28-OC-10  Results show the product thumbnail when an image is available.
// L28-OC-06  The session shows warehouse-wide progress, not "Bin 1 of 1".
// L28-OC-05  After confirming a location the session offers the next pending
//            location that is not claimed by someone else, and hands it to the
//            orchestration callback.
// L28-OC-07/09 guards: the next location is offered only after the explicit
//            confirmation; no next-location control exists when none remain.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { ProductSearchField } from '../../../../modules/shared/src/ui/ProductSearchField';
import CountingSessionPage, {
  type CountingLine,
  type CountingProductIdentity,
  type CountingSessionPageProps,
  type CountingTask,
} from '../../../../modules/wms/src/ui/pages/CountingSessionPage';

// UX-03/04: the canonical execution map is asserted through its props only.
const mockCanvasProps: Record<string, any>[] = [];
jest.mock('@lasyncro/shared/ui', () => {
  const actual = jest.requireActual('@lasyncro/shared/ui');
  return {
    ...actual,
    IsometricCanvas: (props: Record<string, any>) => {
      mockCanvasProps.push(props);
      return <div data-testid="isometric-canvas-stub" />;
    },
  };
});

const USER = 7;
const OTHER_USER = 9;
const TASK_1 = 'task-pick-01';
const TASK_2 = 'task-pick-02';
const TASK_3 = 'task-pick-03';
const TASK_4 = 'task-pick-04';

type OpeningCountingTask = CountingTask & {
  purpose: 'opening_inventory';
  scope_location_code: string;
};

const openingTask: OpeningCountingTask = {
  recount_task_id: TASK_1,
  label: 'CNT-1-0001',
  status: 'claimed',
  scope: 'location',
  blind: true,
  assigned_to: USER,
  claimed_by: USER,
  created_at: '2026-12-16T16:00:50.674Z',
  claimed_at: '2026-12-16T16:01:00.000Z',
  claim_generation: 'gen-l28',
  line_count: 0,
  counted_count: 0,
  purpose: 'opening_inventory',
  scope_location_code: 'PICK-01',
};

// Mirrors the live catalogue shape: no SKU, no barcode, image present.
const catalogue: CountingProductIdentity[] = [
  {
    lasyncro_variant_id: 'variant-snowboard',
    product_title: 'The Complete Snowboard',
    variant_title: 'Ice',
    sku: null,
    image_url: 'https://cdn.shopify.com/s/files/snowboard-ice.png',
  },
  {
    lasyncro_variant_id: 'variant-wax',
    product_title: 'Selling Plans Ski Wax',
    variant_title: 'Default Title',
    sku: null,
    image_url: 'https://cdn.shopify.com/s/files/ski-wax.png',
  },
];

const createdLine: CountingLine = {
  recount_line_id: 'line-snowboard',
  lasyncro_variant_id: 'variant-snowboard',
  location_code: 'PICK-01',
  counted_quantity: null,
  count_method: null,
  scan_count: null,
  counted_at: null,
  skip_reason: null,
  skipped_at: null,
  product_title: 'The Complete Snowboard',
  variant_title: 'Ice',
  sku: null,
  image_url: 'https://cdn.shopify.com/s/files/snowboard-ice.png',
};

function bin(taskId: string, code: string, status: string, claimedBy: number | null) {
  return {
    recount_task_id: taskId,
    warehouse_id: 'wh-1',
    location_code: code,
    status,
    progress_state: status === 'committed' ? 'complete' : claimedBy ? 'in_progress' : 'not_started',
    assigned_to: null,
    claimed_by: claimedBy,
  };
}

function progress(bins: ReturnType<typeof bin>[]) {
  const complete = bins.filter((b) => b.status === 'committed').length;
  return {
    state: 'counting',
    total_bins: bins.length,
    complete_bins: complete,
    remaining_bins: bins.length - complete,
    all_bins_settled: complete === bins.length,
    bins,
  };
}

const FOUR_LOCATIONS = progress([
  bin(TASK_1, 'PICK-01', 'claimed', USER),
  bin(TASK_2, 'PICK-02', 'dispatched', null),
  bin(TASK_3, 'PICK-03', 'claimed', OTHER_USER),
  bin(TASK_4, 'PICK-04', 'dispatched', null),
]);

function buildProps(extra: Record<string, unknown> = {}) {
  return {
    task: openingTask,
    onComplete: jest.fn(),
    onFetchLines: jest.fn().mockResolvedValue([]),
    onFetchFindings: jest.fn().mockResolvedValue([]),
    onCreateFinding: jest.fn().mockResolvedValue({}),
    onClaimTask: jest.fn().mockResolvedValue(undefined),
    onResolveBarcode: jest.fn().mockResolvedValue(null),
    onRecordCount: jest.fn().mockResolvedValue(undefined),
    onSkipLine: jest.fn().mockResolvedValue(undefined),
    onCloseTask: jest.fn().mockResolvedValue(undefined),
    onCreateOpeningLine: jest.fn().mockResolvedValue(createdLine),
    onCompleteOpening: jest.fn().mockResolvedValue(undefined),
    onSearchProducts: jest.fn().mockResolvedValue(catalogue),
    openingInventoryProgress: FOUR_LOCATIONS,
    onContinueOpeningLocation: jest.fn(),
    ...extra,
  };
}

function renderSession(props: ReturnType<typeof buildProps>) {
  render(<CountingSessionPage {...(props as unknown as CountingSessionPageProps)} />);
  return props;
}

async function confirmBin(code: string) {
  const input = await screen.findByPlaceholderText('Scan bin barcode');
  fireEvent.change(input, { target: { value: code } });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm bin' }));
  await screen.findByRole('combobox', { name: 'Find product' });
}

async function openFindProduct() {
  const field = screen.getByRole('combobox', { name: 'Find product' });
  fireEvent.click(field);
  await screen.findByRole('listbox', { name: 'Product suggestions' });
  return field;
}

const option = (name: RegExp) => screen.findByRole('option', { name });

async function confirmEmptyLocation() {
  fireEvent.click(screen.getByRole('button', { name: 'Confirm bin is empty' }));
  fireEvent.click(within(await screen.findByRole('dialog'))
    .getByRole('button', { name: 'Confirm empty bin' }));
}

beforeEach(() => {
  sessionStorage.clear();
  mockCanvasProps.length = 0;
});

const UNIFIED_PLACEHOLDER = 'Scan barcode or search products';

function setViewport(desktop: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: desktop && query.includes('min-width'),
      media: query,
      addEventListener: () => {}, removeEventListener: () => {},
      addListener: () => {}, removeListener: () => {},
      onchange: null, dispatchEvent: () => false,
    }),
  });
}

function zone(location_code: string, overrides: Record<string, unknown> = {}) {
  return {
    location_code, type: 'bin', parent_location_code: 'SHELF-1', barcode: null, active: true,
    children_count: 0, position_x: 1, position_y: 1, width: 1, depth: 1, orientation: 0,
    rack_levels: 1, zone_type: 'storage', last_printed_at: null, warehouse_name: null, ...overrides,
  } as any;
}

const FLOOR = [
  zone('WH-ROOT', { type: 'warehouse', parent_location_code: null }),
  zone('SHELF-1', { type: 'shelf', parent_location_code: 'WH-ROOT' }),
  zone('PICK-01'), zone('PICK-02'), zone('PICK-03'), zone('PICK-04'),
];

const lastCanvas = () => mockCanvasProps[mockCanvasProps.length - 1];

describe('L28-OC-01 — the catalogue is browsable immediately', () => {
  it('lists products when Find product opens, without typing', async () => {
    renderSession(buildProps());
    await confirmBin('PICK-01');
    await openFindProduct();

    expect(await option(/The Complete Snowboard/)).toBeInTheDocument();
    expect(await option(/Selling Plans Ski Wax/)).toBeInTheDocument();
    // UX-01: scanning and search share one input.
    expect(screen.getByRole('combobox', { name: 'Find product' })).toBeEnabled();
    expect(screen.queryByPlaceholderText('Scan product barcode')).not.toBeInTheDocument();
  });
});

describe('L28-OC-02 — products without SKU or barcode are selectable', () => {
  it('selecting a no-SKU, no-barcode product from the open list uses the opening-line path', async () => {
    const props = renderSession(buildProps());
    await confirmBin('PICK-01');
    await openFindProduct();

    fireEvent.mouseDown(await option(/The Complete Snowboard/));

    await waitFor(() => expect(props.onCreateOpeningLine).toHaveBeenCalledTimes(1));
    expect(props.onCreateOpeningLine).toHaveBeenCalledWith(TASK_1, {
      lasyncro_variant_id: 'variant-snowboard',
    });
    expect(props.onCreateFinding).not.toHaveBeenCalled();
  });
});

describe('L28-OC-02 guard — typed search keeps working for no-SKU products', () => {
  it('a typed name query selects a no-SKU, no-barcode product through the opening-line path', async () => {
    const props = renderSession(buildProps());
    await confirmBin('PICK-01');
    const field = await openFindProduct();
    fireEvent.change(field, { target: { value: 'Snow' } });
    await waitFor(() => expect(props.onSearchProducts).toHaveBeenCalledWith('Snow'));

    fireEvent.mouseDown(await option(/The Complete Snowboard/));

    await waitFor(() => expect(props.onCreateOpeningLine).toHaveBeenCalledWith(TASK_1, {
      lasyncro_variant_id: 'variant-snowboard',
    }));
    expect(props.onSearchProducts).toHaveBeenCalledWith('Snow');
  });
});

describe('L28-OC-10 — product thumbnails in Find product', () => {
  it('shows the product image for a result that has one', async () => {
    renderSession(buildProps());
    await confirmBin('PICK-01');
    await openFindProduct();

    const snowboard = await option(/The Complete Snowboard/);
    const images = within(snowboard).getAllByRole('img');
    expect(images.map((img) => img.getAttribute('src')))
      .toContain('https://cdn.shopify.com/s/files/snowboard-ice.png');
  });
});

describe('L28-OC-06 — warehouse-wide opening progress', () => {
  it('shows the location position and completed locations across all opening tasks', async () => {
    renderSession(buildProps());
    await confirmBin('PICK-01');

    expect(screen.getByText(/Location 1 of 4/)).toBeInTheDocument();
    expect(screen.getByText(/0 of 4 locations complete/)).toBeInTheDocument();
    expect(screen.queryByText(/Bin 1 of 1/)).not.toBeInTheDocument();
  });
});

// SF-L2.8 UX-11 supersedes the intermediate "Continue to" screen: confirming
// the location continues straight to the next eligible one (same guarantees).
describe('L28-OC-05 — continue to the next pending location', () => {
  it('after explicit confirmation continues to the next location not claimed by someone else', async () => {
    const props = renderSession(buildProps());
    await confirmBin('PICK-01');

    // Guard (OC-07): nothing continues before the explicit confirmation.
    expect(props.onContinueOpeningLocation).not.toHaveBeenCalled();

    await confirmEmptyLocation();
    await waitFor(() => expect(props.onCompleteOpening).toHaveBeenCalledTimes(1));

    // PICK-03 is claimed by another operator; claim authority is preserved.
    await waitFor(() => expect(props.onContinueOpeningLocation).toHaveBeenCalledWith(TASK_2));
    expect(props.onContinueOpeningLocation).toHaveBeenCalledTimes(1);
  });

  it('guard: with no remaining location, completion offers no next-location control', async () => {
    const props = renderSession(buildProps({
      openingInventoryProgress: progress([
        bin(TASK_1, 'PICK-01', 'claimed', USER),
        bin(TASK_2, 'PICK-02', 'committed', USER),
      ]),
    }));
    await confirmBin('PICK-01');
    await confirmEmptyLocation();
    await waitFor(() => expect(props.onCompleteOpening).toHaveBeenCalledTimes(1));

    await waitFor(() => expect(props.onComplete).toHaveBeenCalled());
    expect(props.onContinueOpeningLocation).not.toHaveBeenCalled();
  });
});

describe('L28-U1/U2 — status labels, Shopify warnings and non-countable exceptions', () => {
  it('labels archived products, warns on incompatible Shopify setup and never offers a non-physical exception', async () => {
    const props = renderSession(buildProps({
      onSearchProducts: jest.fn().mockResolvedValue([
        { ...catalogue[0], product_status: 'archived', inventory_warning: 'not_tracked' },
        { lasyncro_variant_id: 'variant-gift', product_title: 'Gift Card', variant_title: '$10', sku: null, image_url: null, countable: false },
      ]),
    }));
    await confirmBin('PICK-01');
    await openFindProduct();

    const snowboard = await option(/The Complete Snowboard/);
    expect(snowboard).toHaveTextContent('Archived');
    expect(snowboard).toHaveTextContent(/inventory tracking is off/i);
    expect(screen.queryByRole('option', { name: /Gift Card/ })).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/Gift Card · \$10/);

    // Counting is still allowed: the warning is guidance, not a block (U1.2/U1.3).
    fireEvent.mouseDown(snowboard);
    await waitFor(() => expect(props.onCreateOpeningLine).toHaveBeenCalledWith(TASK_1, {
      lasyncro_variant_id: 'variant-snowboard',
    }));
  });
});

// ── L2.8 Recount UX parity (OC-D01–D22 / UX-01–UX-08) ─────────────────────────

describe('L28-UX-01 — one scan/search input with retained barcode authority', () => {
  afterEach(() => jest.restoreAllMocks());

  it('typed search text submitted by hand never raises a barcode error', async () => {
    let now = 1_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const props = renderSession(buildProps());
    await confirmBin('PICK-01');
    const field = screen.getByRole('combobox', { name: 'Find product' });
    expect(field).toHaveAttribute('placeholder', UNIFIED_PLACEHOLDER);

    fireEvent.change(field, { target: { value: 'Snowboard' } });
    now += 4_000; // human typing speed
    fireEvent.keyDown(field, { key: 'Enter' });

    await waitFor(() => expect(props.onSearchProducts).toHaveBeenCalledWith('Snowboard'));
    expect(screen.queryByText(/Barcode not recognised/)).not.toBeInTheDocument();
    expect(props.onCreateFinding).not.toHaveBeenCalled();
  });

  it('guard: a scanner-speed submission keeps barcode resolution authority', async () => {
    const props = renderSession(buildProps());
    await confirmBin('PICK-01');
    const field = screen.getByRole('combobox', { name: 'Find product' });

    fireEvent.change(field, { target: { value: '7350000000001' } });
    fireEvent.keyDown(field, { key: 'Enter' });

    await waitFor(() => expect(props.onResolveBarcode).toHaveBeenCalledWith('7350000000001'));
    expect(await screen.findByText(/Barcode not recognised/)).toBeInTheDocument();
  });

  it('returns focus to the unified input after an exact variant is selected', async () => {
    renderSession(buildProps());
    await confirmBin('PICK-01');
    await openFindProduct();
    fireEvent.mouseDown(await option(/The Complete Snowboard/));

    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Find product' })).toHaveFocus());
  });
});

describe('L28-UX-02 — suggestions stay inside the viewport', () => {
  function Harness() {
    const [value, setValue] = useState('');
    return (
      <ProductSearchField value={value} onChange={setValue} onSelectSuggestion={() => {}}
        suggestions={[{ variantId: 'v1', title: 'One', detail: null }, { variantId: 'v2', title: 'Two', detail: null }]} />
    );
  }

  afterEach(() => jest.restoreAllMocks());

  it('opens above and bounds its height when the field sits near the bottom edge', () => {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 400 });
    jest.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(
      { top: 300, bottom: 344, left: 0, right: 300, width: 300, height: 44, x: 0, y: 300, toJSON: () => ({}) } as DOMRect);
    render(<Harness />);
    fireEvent.focus(screen.getByRole('combobox', { name: 'Find product' }));

    const list = screen.getByRole('listbox', { name: 'Product suggestions' });
    expect(list).toHaveAttribute('data-placement', 'top');
    expect(parseFloat(getComputedStyle(list).maxHeight)).toBeLessThanOrEqual(300);
  });

  it('guard: opens below with the established height when space allows', () => {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 });
    jest.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(
      { top: 40, bottom: 84, left: 0, right: 300, width: 300, height: 44, x: 0, y: 40, toJSON: () => ({}) } as DOMRect);
    render(<Harness />);
    fireEvent.focus(screen.getByRole('combobox', { name: 'Find product' }));

    const list = screen.getByRole('listbox', { name: 'Product suggestions' });
    expect(list).toHaveAttribute('data-placement', 'bottom');
    expect(getComputedStyle(list).maxHeight).toBe('280px');
  });
});

describe('L28-UX-03 — canonical execution shell and map placement', () => {
  it('desktop: renders the shared execution shell with the map beside execution', async () => {
    setViewport(true);
    renderSession(buildProps({ floorZones: FLOOR }));
    await confirmBin('PICK-01');

    const shell = screen.getByTestId('counting-session-shell');
    const map = within(shell).getByRole('region', { name: 'Warehouse map' });
    const combobox = within(shell).getByRole('combobox', { name: 'Find product' });
    // Map first (left column), execution second.
    expect(map.compareDocumentPosition(combobox) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show map' })).not.toBeInTheDocument();
  });

  it('mobile: the map is hidden until Show map is chosen', async () => {
    setViewport(false);
    renderSession(buildProps({ floorZones: FLOOR }));
    await confirmBin('PICK-01');

    expect(screen.queryByRole('region', { name: 'Warehouse map' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show map' }));
    expect(screen.getByRole('region', { name: 'Warehouse map' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hide map' })).toBeInTheDocument();
  });
});

describe('L28-UX-04 — orientation map states', () => {
  it('current location pulses amber; only authoritatively completed locations are green', async () => {
    setViewport(true);
    renderSession(buildProps({
      floorZones: FLOOR,
      openingInventoryProgress: progress([
        bin(TASK_1, 'PICK-01', 'claimed', USER),
        bin(TASK_2, 'PICK-02', 'committed', USER),
        bin(TASK_3, 'PICK-03', 'claimed', OTHER_USER),
        bin(TASK_4, 'PICK-04', 'dispatched', null),
      ]),
    }));
    await confirmBin('PICK-01');

    const canvas = lastCanvas();
    expect(canvas.destinationHighlight).toEqual({ locationCode: 'PICK-01', tone: 'active' });
    // Scanning the location does not complete it.
    expect(canvas.operationalStateByLocation).toEqual({ 'PICK-02': 'healthy' });
    // Orientation only: no quantities, no navigation.
    const map = screen.getByRole('region', { name: 'Warehouse map' });
    expect(map).not.toHaveTextContent(/\d+\s*(units?|on hand)/i);
    expect(canvas.onSelectLocation).toBeUndefined();
  });
});

describe('L28-UX-05 — canonical segmented progress', () => {
  it('derives one segment per location from authoritative state', async () => {
    renderSession(buildProps({
      openingInventoryProgress: progress([
        bin(TASK_1, 'PICK-01', 'claimed', USER),
        bin(TASK_2, 'PICK-02', 'committed', USER),
        bin(TASK_3, 'PICK-03', 'claimed', OTHER_USER),
      ]),
    }));
    await confirmBin('PICK-01');

    const shell = screen.getByTestId('counting-session-shell');
    expect(within(shell).getByText('1 of 3 locations complete')).toBeInTheDocument();
    expect(shell.querySelectorAll('header [aria-hidden="true"] > div')).toHaveLength(3);
  });
});

describe('L28-UX-06 — canonical exit', () => {
  it('Keep counting closes the sheet and restores the scanner focus', async () => {
    const props = renderSession(buildProps());
    await confirmBin('PICK-01');

    fireEvent.click(within(screen.getByTestId('counting-session-shell')).getByRole('button', { name: 'Exit' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Keep counting' }));

    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Find product' })).toHaveFocus());
    expect(props.onComplete).not.toHaveBeenCalled();
  });

  it('guard: Back to Warehouse leaves without closing the count', async () => {
    const props = renderSession(buildProps());
    await confirmBin('PICK-01');
    fireEvent.click(within(screen.getByTestId('counting-session-shell')).getByRole('button', { name: 'Exit' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Back to Warehouse' }));
    expect(props.onComplete).toHaveBeenCalledTimes(1);
    expect(props.onCloseTask).not.toHaveBeenCalled();
    expect(props.onCompleteOpening).not.toHaveBeenCalled();
  });
});

// UX-07 is asserted in CountingSessionPage.oc03 (offline badge kept, Online suppressed).


describe('L28-UX-01-CORRECTION', () => {
  it('keeps suggestions closed on automatic scanner focus', async () => {
    const props = renderSession(buildProps());
    await confirmBin('PICK-01');

    const field = screen.getByRole('combobox', { name: 'Find product' });

    await waitFor(() => expect(field).toHaveFocus());
    await waitFor(() => expect(props.onSearchProducts).toHaveBeenCalledWith(''));
    await waitFor(() => expect(screen.queryByText('Loading products…')).not.toBeInTheDocument());

    expect(field).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(field);
    expect(await screen.findByRole('listbox')).toBeInTheDocument();

    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    fireEvent.blur(field);
    fireEvent.focus(field);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });
});
