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
