/**
 * L1.3 2C FS-D48 — component-local view state (filters, sort, search, read-only
 * selection) and scroll survive a Free Scan decision handoff and its back path.
 * Owner- and pathname-fenced, applied once; the screen's useState stays the
 * single authority.
 */
import { useState, type ReactNode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { FreeScanExecutionContext, type FreeScanExecutionContextValue } from '../../../../apps/frontend/src/runtime/freeScan/freeScanExecutionContext';
import { useFreeScanViewState } from '../../../../apps/frontend/src/runtime/freeScan/useFreeScanViewState';
import { useFreeScanOriginReturn } from '../../../../apps/frontend/src/runtime/freeScan/useFreeScanOriginReturn';
import {
  APP_SCROLL_ROOT_ATTR, captureFreeScanOrigin, clearPendingFreeScanViews, originOwner, stashFreeScanOrigin,
} from '../../../../apps/frontend/src/runtime/freeScan/freeScanOrigin';
import { advanceSessionGeneration } from 'utils/authStore';

const identity = { shopId: 'shop-1', userId: 'u-1' };
// The real owner exposes the live shell pathname; this harness mirrors it.
function Owner({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return <FreeScanExecutionContext.Provider value={{ identity, pathname } as unknown as FreeScanExecutionContextValue}>
    {children}
  </FreeScanExecutionContext.Provider>;
}

function Origin() {
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  useFreeScanViewState('view', { search, selected }, v => { setSearch(v.search); setSelected(v.selected); });
  return <div>
    <input aria-label="search" value={search} onChange={e => setSearch(e.target.value)} />
    <button onClick={() => setSelected('order-9')}>select</button>
    <span data-testid="selected">{selected ?? 'none'}</span>
  </div>;
}

let handoff: () => void = () => undefined;
function Handoff() {
  const location = useLocation();
  const navigate = useNavigate();
  handoff = () => {
    stashFreeScanOrigin('decision:1', captureFreeScanOrigin(location, originOwner(identity.shopId, identity.userId)));
    navigate('/warehouse/problem-center');
  };
  return null;
}
function Destination() {
  const { available, back } = useFreeScanOriginReturn('decision:1');
  return <button disabled={!available} onClick={back}>Back to where you were</button>;
}

function App() {
  return <MemoryRouter initialEntries={['/orders/outbound']}>
    <Owner>
      <div {...{ [APP_SCROLL_ROOT_ATTR]: '' }} data-testid="root">
        <Handoff />
        <Routes>
          <Route path="/orders/outbound" element={<Origin />} />
          <Route path="/orders/other" element={<Origin />} />
          <Route path="/warehouse/problem-center" element={<Destination />} />
        </Routes>
      </div>
    </Owner>
  </MemoryRouter>;
}

beforeEach(() => {
  clearPendingFreeScanViews();
  jest.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { cb(0); return 0; });
});
afterEach(() => jest.restoreAllMocks());

function prepare() {
  render(<App />);
  fireEvent.change(screen.getByLabelText('search'), { target: { value: 'SKU-42' } });
  fireEvent.click(screen.getByRole('button', { name: 'select' }));
  screen.getByTestId('root').scrollTop = 640;
  act(() => handoff());
  expect(screen.queryByLabelText('search')).toBeNull();
}

describe('L1.3 2C FS-D48 — origin view-state restoration', () => {
  it('restores filters, read-only selection and scroll on the back path', () => {
    prepare();
    fireEvent.click(screen.getByRole('button', { name: 'Back to where you were' }));
    expect(screen.getByLabelText('search')).toHaveValue('SKU-42');
    expect(screen.getByTestId('selected')).toHaveTextContent('order-9');
    expect(screen.getByTestId('root').scrollTop).toBe(640);
  });

  it('applies once: later origin-store activity never re-applies the snapshot', () => {
    prepare();
    fireEvent.click(screen.getByRole('button', { name: 'Back to where you were' }));
    fireEvent.change(screen.getByLabelText('search'), { target: { value: 'edited' } });
    act(() => { stashFreeScanOrigin('decision:other', captureFreeScanOrigin({ pathname: '/x', search: '', hash: '', state: null }, 'z')); });
    expect(screen.getByLabelText('search')).toHaveValue('edited');
  });

  it('a foreign session generation never restores the origin or its view state', () => {
    prepare();
    act(() => { advanceSessionGeneration(); });
    fireEvent.click(screen.getByRole('button', { name: 'Back to where you were' }));
    expect(screen.queryByLabelText('search')).toBeNull();
    expect(screen.getByRole('button', { name: 'Back to where you were' })).toBeInTheDocument();
  });
});
