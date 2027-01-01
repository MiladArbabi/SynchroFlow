import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

import type { Alert } from 'pages/alerts/useAlerts';
import type { GlobalSearchResult } from 'components/OpsConsole/useGlobalSearch';

const mockNavigate = jest.fn();
const mockOnClose = jest.fn();
const mockUseGlobalSearch = jest.fn();
const mockUsePickBatches = jest.fn();

const mockFreeScan = { current: null as null | { active: boolean; scannerOwned: boolean; executionActive: boolean } };
const mockScannerBusy = { current: false };

// MAP-05 P5-B: stow and return obligations have their own suite; App.tsx always provides the plan they read.
jest.mock('components/OpsConsole/useWorkObligationRows', () => ({ useWorkObligationRows: () => ({ rows: [], unavailable: [], pending: false }) }));
// OPS-UX-01: the Console reads the count entitlement; App.tsx always provides it.
// D4-C: the Problem Center summary has its own suite; no cases are read here.
jest.mock('components/OpsConsole/useProblemCaseSummary', () => ({ useProblemCaseSummary: () => null, useResolvedProblemCount: () => 0 }));
jest.mock('hooks/usePlanEntitlement', () => ({ usePlanEntitlement: () => ({ can: () => false }) }));
jest.mock('react-router-dom', () => ({ useNavigate: () => mockNavigate }));

// MI-D21 — Free Scan and Warehouse scanner ownership suspend Global Search.
jest.mock('runtime/freeScan/freeScanExecutionContext', () => ({
  useFreeScanExecution: () => mockFreeScan.current,
}));
jest.mock('utils/warehouseScannerOwnership', () => ({
  useWarehouseScannerBusy: () => mockScannerBusy.current,
}));

jest.mock('components/OpsConsole/useGlobalSearch', () => ({
  useGlobalSearch: (...args: unknown[]) => mockUseGlobalSearch(...args),
}));

jest.mock('pages/wms/usePickBatches', () => ({
  usePickBatches: (...args: unknown[]) => mockUsePickBatches(...args),
  usePickBatchOrders: () => ({ data: { orders: [] }, isLoading: false, isError: false }),
}));

jest.mock('pages/wms/useOrderPool', () => ({
  useBulkSetPriority: () => ({ mutateAsync: jest.fn() }),
}));

// Mirrors the shared EntityDetailModal shell contract (proven against the
// real shell in tests/unit/ui/shared/EntityDetailModal.parent-navigation):
// generic parentNavigation back control + a separately named Close control.
jest.mock('@lasyncro/shared/ui', () => ({
  EntityDetailModal: ({ entityId, title, onClose, parentNavigation, children }: any) =>
    entityId ? (
      <section data-testid="entity-detail-modal" aria-label={title}>
        {parentNavigation && (
          <button type="button" onClick={parentNavigation.onNavigate}>
            ← {parentNavigation.label}
          </button>
        )}
        <button type="button" aria-label="Close" onClick={onClose} />
        {children}
      </section>
    ) : null,
}));

jest.mock('pages/orders/OrderDetailModalBody', () => ({
  OrderDetailModalBody: ({ orderId }: { orderId: string }) => (
    <div data-testid="order-detail-body">ORDER:{orderId}</div>
  ),
}));

jest.mock('pages/ft2-pages/BatchDetailModalBody', () => ({
  BatchDetailModalBody: ({ batch, onNavigateToOrder }: any) => (
    <div data-testid="batch-detail-body">
      BATCH:{batch.pick_batch_id}
      <button type="button" onClick={() => onNavigateToOrder('order-from-batch')}>
        Open order
      </button>
    </div>
  ),
}));

jest.mock('pages/ft2-pages/VariantDetailModalHost', () => ({
  VariantDetailModalHost: ({ variantId, onClose }: any) =>
    variantId ? (
      <section data-testid="variant-detail-host">
        VARIANT:{variantId}
        <button type="button" onClick={onClose}>
          Close variant
        </button>
      </section>
    ) : null,
}));

jest.mock('hooks/useActivationChecklist', () => ({
  useActivationChecklist: () => ({
    items: [{ key: 'map-zones', label: 'Map warehouse', complete: false }],
    completedCount: 0,
    allComplete: false,
    isLoading: false,
    isError: false,
  }),
}));

// OPS-CONSOLE-HISTORY-01: the console's HISTORY tab now reads
// useHistory() (backend-classified verified_resolved episodes), not
// useAlerts({status:'resolved'}) — see opsConsoleModel.ts's buildHistoryRows.
jest.mock('pages/operations/useHistory', () => ({
  useHistory: () => ({
    data: {
      items: [{
        interventionId: 'history-1',
        treatment: 'address_correction',
        lasyncroOrderId: 'order-hist-1',
        externalOrderId: '#2001',
        constraintId: 'constraint-hist-1',
        constraintType: 'customer',
        blockType: 'incomplete_address',
        occurredAt: '2026-09-08T08:00:00.000Z',
        resolvedAt: '2026-09-08T09:00:00.000Z',
        outcome: 'verified_resolved',
        presentation: {
          title: 'Resolved episode',
          subtitle: 'Canonical verification confirmed the address block cleared.',
          actionLabel: 'View order',
        },
        routing: { route: '/overview?resolution=address' },
      }],
    },
    isLoading: false,
    isError: false,
  }),
}));

jest.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: {} }),
}));

jest.mock('hooks/useAppTheme', () => ({
  useAppTheme: () => ({
    isDark: false,
    bg: 'var(--bg)', bg2: 'var(--bg-2)', bg3: 'var(--bg-3)', surface: 'var(--surface)',
    ink: 'var(--ink)', ink2: 'var(--ink-2)', ink3: 'var(--ink-3)', ink4: 'var(--ink-4)',
    rule: 'var(--rule)', rule2: 'var(--rule-2)',
    accent: 'var(--accent)', accentHover: 'var(--accent-hover)',
    accentGhost: 'var(--accent-ghost)', accentBorder: 'var(--accent-border)',
    rowHover: 'rgba(0,0,0,0.02)', tileHover: 'rgba(0,0,0,0.02)', shadowMd: 'none',
  }),
}));

import { OpsConsolePanel } from 'components/OpsConsole';
import { GlobalSearch, locationInspectionPath } from 'components/OpsConsole/GlobalSearch';

const searchResults: GlobalSearchResult[] = [
  { type: 'order', id: 'order-1', label: '100200', secondary: 'paid', meta: null, match: 'exact' },
  { type: 'batch', id: 'batch-1', label: 'batch-1', secondary: 'pending', meta: null, match: 'prefix' },
  { type: 'variant', id: 'variant-1', label: 'Widget Red', secondary: 'SKU-1', meta: 'LSP-ABCDEF23', match: 'text' },
  { type: 'order', id: 'order-2', label: '100201', secondary: null, meta: null, match: 'text' },
  { type: 'order', id: 'order-3', label: '100202', secondary: null, meta: null, match: 'text' },
  { type: 'order', id: 'order-4', label: '100203', secondary: null, meta: null, match: 'text' },
  { type: 'order', id: 'order-5', label: '100204', secondary: null, meta: null, match: 'text' },
];

const locationResult: GlobalSearchResult = {
  type: 'location', id: 'A-01-PICK-02', label: 'A-01-PICK-02', secondary: 'bin · pick', meta: 'SCAN-77', match: 'exact',
};


function alert(over: Partial<Alert> = {}): Alert {
  return {
    id: 'a1', alert_key: 'k', source: 'wms', alert_type: 'wms_pick_exception',
    severity: 'critical', title: 'Pick exception on batch 12', message: 'm',
    entity_id: null, entity_type: null, revenue_impact: null, category: null,
    audience: 'all', is_active: true, dismissed_at: null, resolved_at: null,
    acknowledged_at: null, acknowledged_by: null, snoozed_until: null,
    escalated_at: null, rule_id: null,
    created_at: '2026-09-09T10:00:00.000Z', updated_at: '2026-09-09T10:00:00.000Z',
    treatment: null, action: null,
    ...over,
  };
}

function renderConsolePanel() {
  return render(
    <OpsConsolePanel
      alerts={[alert()]}
      deepLink={() => ({ route: '/problem-center', label: 'Problem Center' })}
      open
      onClose={mockOnClose}
    />,
  );
}

// MI-D20 — Global Search lives in the persistent TopNav, not in Ops Console.
// Every surviving search guarantee below is asserted against that single
// instance; console-placement assertions are retired.
function renderPanel(focusRequest?: number, locationsAllowed = true) {
  return render(<GlobalSearch focusRequest={focusRequest} locationsAllowed={locationsAllowed} />);
}

function activeBatchQuery() {
  return {
    data: {
      batches: [{
        pick_batch_id: 'batch-1',
        status: 'pending',
        release_trigger: 'manual',
        total_line_items: 1,
        total_units: 1,
        units_picked: 0,
        units_packed: 0,
        picked_by: null,
        packed_by: null,
        pick_claimed_at: null,
        pick_completed_at: null,
        pack_claimed_at: null,
        pack_completed_at: null,
        released_at: '2026-09-11T10:00:00.000Z',
        assigned_operator_id: null,
        assigned_packer_id: null,
        picker_name: null,
        packer_name: null,
      }],
    },
    isLoading: false,
    isError: false,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockFreeScan.current = null;
  mockScannerBusy.current = false;
  mockUsePickBatches.mockReturnValue({
    data: { batches: [] },
    isLoading: false,
    isError: false,
  });
  mockUseGlobalSearch.mockImplementation((query: string) => ({
    data: query.trim().length >= 2 ? { results: searchResults } : undefined,
    isLoading: false,
    isError: false,
  }));
});

describe('TopNav Global Search (MI-D20 placement; surviving GH search guarantees)', () => {
  it('shows the idle discovery copy and terminal caret only while empty and unfocused', () => {
    renderPanel();

    const input = screen.getByLabelText(/^Search orders, products, SKUs, barcodes(?:, locations)?, or batches$/);

    expect(screen.queryByRole('listbox', { name: 'Search results' })).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(input);
    expect(screen.getByTestId('ops-search-idle-hint')).toHaveTextContent('FIND ORDER, SKU, BARCODE OR BATCH');
    expect(screen.getByTestId('ops-search-idle-caret')).toBeInTheDocument();
    expect(input).toHaveAttribute('placeholder', 'FIND ORDER, SKU, BARCODE OR BATCH');

    act(() => {
      input.focus();
    });

    expect(document.activeElement).toBe(input);
    expect(input).toHaveAttribute('placeholder', 'FIND ORDER, SKU, BARCODE OR BATCH');
    expect(screen.queryByTestId('ops-search-idle-hint')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ops-search-idle-caret')).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: '10' } });

    expect(input).toHaveValue('10');
    expect(screen.queryByText('FIND ORDER, SKU, BARCODE OR BATCH')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ops-search-idle-caret')).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: '' } });
    act(() => {
      input.blur();
    });

    expect(screen.getByTestId('ops-search-idle-hint')).toHaveTextContent('FIND ORDER, SKU, BARCODE OR BATCH');
    expect(screen.getByTestId('ops-search-idle-caret')).toBeInTheDocument();
  });

  it('does not request results for one character and shows quiet guidance', () => {
    renderPanel();
    fireEvent.change(screen.getByLabelText(/^Search orders, products, SKUs, barcodes(?:, locations)?, or batches$/), {
      target: { value: 'a' },
    });

    expect(screen.getByText('Keep typing…')).toBeInTheDocument();
    expect(screen.queryByRole('listbox', { name: 'Search results' })).not.toBeInTheDocument();
  });

  it('renders bounded backend results for 2+ characters', () => {
    renderPanel();
    fireEvent.change(screen.getByLabelText(/^Search orders, products, SKUs, barcodes(?:, locations)?, or batches$/), {
      target: { value: '10' },
    });

    const listbox = screen.getByRole('listbox', { name: 'Search results' });
    expect(within(listbox).getAllByRole('option')).toHaveLength(6);
    expect(within(listbox).getAllByText('ORDER')).toHaveLength(4);
    expect(within(listbox).getByText('BATCH')).toBeInTheDocument();
    expect(within(listbox).getByText('PRODUCT')).toBeInTheDocument();
  });

  it('uses ArrowDown + Enter to activate the selected result', () => {
    mockUsePickBatches.mockReturnValue(activeBatchQuery());
    renderPanel();
    const input = screen.getByLabelText(/^Search orders, products, SKUs, barcodes(?:, locations)?, or batches$/);
    fireEvent.change(input, { target: { value: '10' } });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(screen.getByTestId('batch-detail-body')).toHaveTextContent('BATCH:batch-1');
  });

  it('uses ArrowUp + Enter to keep the first result selected at the top boundary', () => {
    renderPanel();
    const input = screen.getByLabelText(/^Search orders, products, SKUs, barcodes(?:, locations)?, or batches$/);
    fireEvent.change(input, { target: { value: '10' } });

    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(screen.getByTestId('order-detail-body')).toHaveTextContent('ORDER:order-1');
  });

  it('clears results with Escape without navigating', () => {
    renderPanel();
    const input = screen.getByLabelText(/^Search orders, products, SKUs, barcodes(?:, locations)?, or batches$/);
    fireEvent.change(input, { target: { value: '10' } });
    expect(screen.getAllByRole('option')).toHaveLength(6);

    fireEvent.keyDown(input, { key: 'Escape' });

    expect(input).toHaveValue('');
    expect(screen.queryByRole('listbox', { name: 'Search results' })).not.toBeInTheDocument();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('opens canonical order and batch destinations from search', () => {
    mockUsePickBatches.mockReturnValue(activeBatchQuery());
    renderPanel();
    fireEvent.change(screen.getByLabelText(/^Search orders, products, SKUs, barcodes(?:, locations)?, or batches$/), {
      target: { value: '10' },
    });

    fireEvent.click(screen.getByTestId('ops-search-result-order-order-1'));
    expect(screen.getByTestId('order-detail-body')).toHaveTextContent('ORDER:order-1');

    fireEvent.change(screen.getByLabelText(/^Search orders, products, SKUs, barcodes(?:, locations)?, or batches$/), {
      target: { value: '10' },
    });
    fireEvent.click(screen.getByTestId('ops-search-result-batch-batch-1'));
    expect(screen.getByTestId('batch-detail-body')).toHaveTextContent('BATCH:batch-1');
  });

  it('transitions from Batch Detail to Order Detail', () => {
    mockUsePickBatches.mockReturnValue(activeBatchQuery());
    renderPanel();
    fireEvent.change(screen.getByLabelText(/^Search orders, products, SKUs, barcodes(?:, locations)?, or batches$/), {
      target: { value: '10' },
    });
    fireEvent.click(screen.getByTestId('ops-search-result-batch-batch-1'));
    fireEvent.click(within(screen.getByTestId('batch-detail-body')).getByRole('button', { name: 'Open order' }));

    expect(screen.getByTestId('order-detail-body')).toHaveTextContent('ORDER:order-from-batch');
    expect(screen.queryByTestId('batch-detail-body')).not.toBeInTheDocument();
  });

  describe('BATCH-DETAIL-HANDOFF-01 — Ops Console Batch → Order neighbour regression', () => {
    const openBatchThenOrder = () => {
      mockUsePickBatches.mockReturnValue(activeBatchQuery());
      renderPanel();
      fireEvent.change(screen.getByLabelText(/^Search orders, products, SKUs, barcodes(?:, locations)?, or batches$/), {
        target: { value: '10' },
      });
      fireEvent.click(screen.getByTestId('ops-search-result-batch-batch-1'));
      fireEvent.click(within(screen.getByTestId('batch-detail-body')).getByRole('button', { name: 'Open order' }));

      // OPS-BATCH-HANDOFF-02: only one entity surface is visible at a time.
      const modals = screen.getAllByTestId('entity-detail-modal');
      expect(modals).toHaveLength(1);
      expect(within(modals[0]).getByTestId('order-detail-body')).toHaveTextContent('ORDER:order-from-batch');
      expect(screen.queryByTestId('batch-detail-body')).not.toBeInTheDocument();

      return modals[0];
    };

    it('OPS-BATCH-HANDOFF-01/02/03 — Order Detail keeps the originating batch as parent and Back restores it', () => {
      const orderModal = openBatchThenOrder();

      // OPS-BATCH-HANDOFF-01: originating batch context retained as parent.
      fireEvent.click(within(orderModal).getByRole('button', { name: /Batch BATCH-1/i }));

      // OPS-BATCH-HANDOFF-03: Back returns to the same Batch Detail only.
      expect(screen.getAllByTestId('entity-detail-modal')).toHaveLength(1);
      expect(screen.queryByTestId('order-detail-body')).not.toBeInTheDocument();
      expect(screen.getByTestId('batch-detail-body')).toHaveTextContent('BATCH:batch-1');
    });

    it('OPS-BATCH-HANDOFF-04 — Order X closes the full inspection flow without resurfacing Batch', () => {
      const orderModal = openBatchThenOrder();

      // Precondition: the batch context is retained, so closing must clear it.
      expect(within(orderModal).getByRole('button', { name: /Batch BATCH-1/i })).toBeInTheDocument();

      fireEvent.click(within(orderModal).getByRole('button', { name: 'Close' }));

      expect(screen.queryAllByTestId('entity-detail-modal')).toHaveLength(0);
      expect(screen.queryByTestId('order-detail-body')).not.toBeInTheDocument();
      expect(screen.queryByTestId('batch-detail-body')).not.toBeInTheDocument();
    });
  });

  it('opens canonical variant detail in place over the current route', () => {
    renderPanel();
    const input = screen.getByLabelText(/^Search orders, products, SKUs, barcodes(?:, locations)?, or batches$/);

    fireEvent.change(input, {
      target: { value: '10' },
    });
    fireEvent.click(screen.getByTestId('ops-search-result-variant-variant-1'));

    expect(mockNavigate).not.toHaveBeenCalled();
    expect(screen.getByTestId('variant-detail-host')).toHaveTextContent('VARIANT:variant-1');
    expect(input).toHaveValue('');
    expect(screen.queryByRole('listbox', { name: 'Search results' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close variant' }));

    expect(screen.queryByTestId('variant-detail-host')).not.toBeInTheDocument();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('keeps existing OPEN/HISTORY behavior intact and renders no second search in Ops Console', () => {
    renderConsolePanel();

    expect(screen.getByText('Pick exception on batch 12')).toBeInTheDocument();
    expect(screen.queryByTestId('ops-global-search-input')).not.toBeInTheDocument();

    expect(screen.getByText('TO DO')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'HISTORY' }));
    expect(within(screen.getByTestId('ops-console-body')).getByText('HISTORY')).toBeInTheDocument();
    expect(screen.getByText('Resolved episode')).toBeInTheDocument();
  });
});

// ─── GH-1165 — SEARCH INTENT ─────────────────────────────────────────────────

describe('TopNav Global Search intent (GH-1165)', () => {
  const searchInput = () => screen.getByLabelText(/^Search orders, products, SKUs, barcodes(?:, locations)?, or batches$/);

  it('Escape with a query clears query/results and stays in search; empty focused Escape leaves search', () => {
    renderPanel();
    const input = searchInput();
    act(() => { input.focus(); });
    fireEvent.change(input, { target: { value: '10' } });
    expect(screen.getAllByRole('option')).toHaveLength(6);

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input).toHaveValue('');
    expect(screen.queryByRole('listbox', { name: 'Search results' })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(input);

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(document.activeElement).not.toBe(input);

    // Neither Escape navigates or manufactures anything.
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('never focuses search without an explicit search request', () => {
    renderPanel(0);
    expect(document.activeElement).not.toBe(searchInput());
  });

  it('focuses search for each explicit request, including while already open', () => {
    const { rerender } = renderPanel(1);
    const input = searchInput();
    expect(document.activeElement).toBe(input);

    act(() => { input.blur(); });
    expect(document.activeElement).not.toBe(input);

    rerender(<GlobalSearch focusRequest={2} locationsAllowed />);
    expect(document.activeElement).toBe(input);
  });
});

// ─── MI-D27 — CATEGORY PILLS ──────────────────────────────────────────────────

describe('MI-D27 — Global Search category pills', () => {
  const searchInput = () => screen.getByTestId('ops-global-search-input');
  const pill = (name: string) => screen.getByRole('button', { name });
  const lastCategory = () => mockUseGlobalSearch.mock.calls.at(-1)?.[2];

  it('shows compact All / Products / Orders / Locations / Batches pills while searching, All selected', () => {
    renderPanel();
    expect(screen.queryByRole('group', { name: 'Search category' })).not.toBeInTheDocument();

    act(() => { searchInput().focus(); });
    const group = screen.getByRole('group', { name: 'Search category' });
    expect(within(group).getAllByRole('button').map((b) => b.textContent))
      .toEqual(['All', 'Products', 'Orders', 'Locations', 'Batches']);
    expect(pill('All')).toHaveAttribute('aria-pressed', 'true');
    expect(lastCategory()).toBe('all');
  });

  it('a pill filters at the backend source: the category is passed to the search authority', () => {
    renderPanel();
    act(() => { searchInput().focus(); });
    fireEvent.click(pill('Products'));
    fireEvent.change(searchInput(), { target: { value: '10' } });

    expect(pill('Products')).toHaveAttribute('aria-pressed', 'true');
    expect(pill('All')).toHaveAttribute('aria-pressed', 'false');
    expect(lastCategory()).toBe('variant');
    expect(document.activeElement).toBe(searchInput());

    fireEvent.click(pill('Locations'));
    expect(lastCategory()).toBe('location');
    fireEvent.click(pill('Orders'));
    expect(lastCategory()).toBe('order');
    fireEvent.click(pill('Batches'));
    expect(lastCategory()).toBe('batch');
  });

  it('hides the Locations pill and never requests locations without spatial inspection access', () => {
    renderPanel(0, false);
    act(() => { searchInput().focus(); });

    expect(screen.queryByRole('button', { name: 'Locations' })).not.toBeInTheDocument();
    expect(mockUseGlobalSearch.mock.calls.every((call) => call[2] !== 'location')).toBe(true);
  });

  // P6-A supersedes the Floor Planning destination of MI-D21: Overview is the warehouse map (UNIFIED-MAP-01).
  it('a location result opens Overview with that exact location selected', () => {
    mockUseGlobalSearch.mockImplementation((query: string) => ({
      data: query.trim().length >= 2 ? { results: [locationResult] } : undefined,
      isLoading: false,
      isError: false,
    }));
    renderPanel();
    const input = searchInput();
    fireEvent.change(input, { target: { value: 'A-01' } });

    expect(within(screen.getByRole('listbox', { name: 'Search results' })).getByText('LOCATION')).toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(mockNavigate).toHaveBeenCalledWith('/overview?location=A-01-PICK-02');
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(input).toHaveValue('');
    expect(screen.queryAllByTestId('entity-detail-modal')).toHaveLength(0);
  });
});

it('P6-A: the link carries the exact code, whatever characters it holds', () => {
  expect(new URLSearchParams(locationInspectionPath('A&1 #2/+ä').split('?')[1]).get('location')).toBe('A&1 #2/+ä');
});

// ─── MI-D21 — SCANNER OWNERSHIP SUSPENDS SEARCH ──────────────────────────────

describe('MI-D21 — Global Search yields to scanner ownership', () => {
  const searchInput = () => screen.getByTestId('ops-global-search-input');
  const lastEnabled = () => mockUseGlobalSearch.mock.calls.at(-1)?.[1];

  it.each([
    ['an active Free Scan surface', () => { mockFreeScan.current = { active: true, scannerOwned: true, executionActive: false }; }],
    ['a Free Scan operational execution', () => { mockFreeScan.current = { active: false, scannerOwned: false, executionActive: true }; }],
    ['Warehouse scanner ownership (Pick / Stow / Count execution)', () => { mockScannerBusy.current = true; }],
  ])('is suspended during %s: disabled, no request, and a focus request is ignored', (_label, arrange) => {
    arrange();
    renderPanel(1);

    expect(searchInput()).toBeDisabled();
    expect(document.activeElement).not.toBe(searchInput());
    expect(lastEnabled()).toBe(false);
  });

  it('suspension clears an in-progress query so a scan never lands in search', () => {
    const { rerender } = renderPanel();
    fireEvent.change(searchInput(), { target: { value: '10' } });
    expect(screen.getAllByRole('option')).toHaveLength(6);

    mockFreeScan.current = { active: true, scannerOwned: true, executionActive: false };
    rerender(<GlobalSearch locationsAllowed />);

    expect(searchInput()).toHaveValue('');
    expect(screen.queryByRole('listbox', { name: 'Search results' })).not.toBeInTheDocument();
  });
});


it('MI-D21: announces location search only when authorized', () => {
  const { rerender } = renderPanel(undefined, true);

  expect(screen.getByLabelText(
    'Search orders, products, SKUs, barcodes, locations, or batches'
  )).toBeInTheDocument();

  rerender(<GlobalSearch locationsAllowed={false} />);

  expect(screen.getByLabelText(
    'Search orders, products, SKUs, barcodes, or batches'
  )).toBeInTheDocument();
});
