import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ProblemBinPresenceFlow, { type PhysicalPresenceAdapter } from '../../../../modules/wms/src/ui/components/ProblemBinPresenceFlow';

const registration = 'dfa61946-c883-492a-84fa-895a2a475856';

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: async (_key: string, _options: unknown, run: (lock: object) => unknown) => run({}) },
  });
});

afterEach(() => {
  Reflect.deleteProperty(navigator, 'locks');
});

function scan(label: string, value: string) {
  fireEvent.change(screen.getByRole('textbox', { name: label }), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
}

function adapter(): jest.Mocked<PhysicalPresenceAdapter> {
  return {
    scope: '42:7', session: '42:7:1',
    verifyBin: jest.fn().mockResolvedValue({ location_code: 'PB-1' }),
    inspectUnit: jest.fn().mockResolvedValue({ previous: null, active: null }),
    submit: jest.fn().mockImplementation(async (op) => ({ operation_id: op.operation_id, action: op.action, location: 'PB-1' })),
  };
}

test('replays the exact pending registration after a lost response and reopen', async () => {
  const api = adapter();
  api.submit.mockRejectedValueOnce(new Error('Connection lost'));
  const props = { adapter: api, disabled: false, onExit: jest.fn() };
  const page = render(<ProblemBinPresenceFlow {...props} />);
  scan('Scan Problem Bin', 'PB-BARCODE');
  await screen.findByText('Scanning items into PB-1');
  scan('Scan item LSU', 'LSU-ONE');
  await screen.findByText('Pending registration for LSU-ONE.');
  await screen.findByText('The scan could not be confirmed. Retry the pending scan.');
  const operation = api.submit.mock.calls[0][0];
  expect(operation).toEqual({ action: 'register', operation_id: expect.any(String), unit: 'LSU-ONE', bin: 'PB-BARCODE', previous: null });
  page.unmount();

  render(<ProblemBinPresenceFlow {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Retry pending scan' }));
  await screen.findByText('LSU-ONE registered in PB-1.');
  expect(api.submit).toHaveBeenNthCalledWith(2, operation);
  expect(localStorage.length).toBe(0);
});

test('duplicate scans confirm an existing location and collection remains bound to that registration', async () => {
  const api = adapter();
  api.inspectUnit.mockResolvedValue({ previous: registration, active: { registration, location: 'PB-1' } });
  render(<ProblemBinPresenceFlow adapter={api} disabled={false} onExit={jest.fn()} />);
  scan('Scan Problem Bin', 'PB-BARCODE');
  await screen.findByText('Scanning items into PB-1');
  scan('Scan item LSU', 'LSU-ONE');
  await screen.findByText('LSU-ONE is already registered in PB-1.');
  expect(api.submit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Collect items' }));
  scan('Scan item LSU', 'LSU-ONE');
  await screen.findByText('LSU-ONE collected from PB-1.');
  expect(api.submit).toHaveBeenCalledWith({ action: 'collect', operation_id: expect.any(String), unit: 'LSU-ONE', registration });
  await waitFor(() => expect(localStorage.length).toBe(0));
});

// SF-UX-FREE-SCAN-CONSOLIDATION-001 A5 — canonical task-based Stow exit sheet.
test('Exit presents the canonical exit sheet; a pending scan stays recoverable and is stated honestly', async () => {
  const api = adapter();
  api.submit.mockRejectedValueOnce(new Error('Connection lost'));
  const onExit = jest.fn();
  render(<ProblemBinPresenceFlow adapter={api} disabled={false} onExit={onExit} />);
  fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
  expect(onExit).not.toHaveBeenCalled();
  expect(await screen.findByRole('dialog')).toHaveTextContent('Progress is saved.');
  fireEvent.click(screen.getByRole('button', { name: 'Keep scanning' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  scan('Scan Problem Bin', 'PB-BARCODE');
  await screen.findByText('Scanning items into PB-1');
  scan('Scan item LSU', 'LSU-ONE');
  await screen.findByText('Pending registration for LSU-ONE.');
  fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
  expect(await screen.findByRole('dialog')).toHaveTextContent('Confirmation is pending.');
  fireEvent.click(screen.getByRole('button', { name: 'Leave Problem Bin' }));
  expect(onExit).toHaveBeenCalledTimes(1);
  expect(localStorage.length).toBe(1);
});

// SF-UX-FREE-SCAN-CONSOLIDATION-001 A6 — exact registration exit confirmation,
// pending recovery preserved, and no exit while a submission is in flight.
test('registration exit confirmation is exact, keeps the pending operation and refuses exit in flight', async () => {
  const api = adapter();
  let settle!: (value: unknown) => void;
  api.submit.mockImplementationOnce(() => new Promise((resolve) => { settle = resolve; }))
    .mockRejectedValueOnce(new Error('Connection lost'));
  const onExit = jest.fn();
  render(<ProblemBinPresenceFlow adapter={api} disabled={false} onExit={onExit} />);

  fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
  const saved = await screen.findByRole('dialog');
  expect(saved).toHaveTextContent('Leave Problem Bin');
  expect(saved).toHaveTextContent('Progress is saved.');
  expect(saved).toHaveTextContent('Items already registered or collected stay recorded. Nothing else changes when you leave.');
  fireEvent.click(screen.getByRole('button', { name: 'Keep scanning' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  scan('Scan Problem Bin', 'PB-BARCODE');
  await screen.findByText('Scanning items into PB-1');
  scan('Scan item LSU', 'LSU-ONE');
  await waitFor(() => expect(api.submit).toHaveBeenCalledTimes(1));
  // In flight: exit is refused and no sheet opens.
  expect(screen.getByRole('button', { name: 'Exit' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(onExit).not.toHaveBeenCalled();
  settle({ operation_id: api.submit.mock.calls[0][0].operation_id, action: 'register', location: 'PB-1' });
  await screen.findByText('LSU-ONE registered in PB-1.');

  scan('Scan item LSU', 'LSU-TWO');
  await screen.findByText('Pending registration for LSU-TWO.');
  const pending = api.submit.mock.calls[1][0];
  fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
  const sheet = await screen.findByRole('dialog');
  expect(sheet).toHaveTextContent('Confirmation is pending.');
  expect(sheet).toHaveTextContent('This scan is still being confirmed. Its record stays on this device: reopen Problem Bin to retry it before scanning this item again.');
  fireEvent.click(screen.getByRole('button', { name: 'Leave Problem Bin' }));
  expect(onExit).toHaveBeenCalledTimes(1);
  expect(localStorage.length).toBe(1);
  expect(localStorage.getItem(localStorage.key(0)!)).toContain(pending.operation_id);
});

test('a Problem Bin scanned by its full address is recorded by its internal code (Release D slice 1)', async () => {
  const api = adapter();
  api.verifyBin.mockResolvedValue({ location_code: 'PB-1', barcode: 'PB-BARCODE' });
  render(<ProblemBinPresenceFlow adapter={api} disabled={false} onExit={jest.fn()} />);
  scan('Scan Problem Bin', 'Z-09-PB-1');
  await screen.findByText('Scanning items into PB-1');
  scan('Scan item LSU', 'LSU-ONE');
  await screen.findByText('LSU-ONE registered in PB-1.');
  expect(api.verifyBin).toHaveBeenCalledWith('Z-09-PB-1');
  expect(api.submit).toHaveBeenCalledWith(expect.objectContaining({ bin: 'PB-1' }));
});
