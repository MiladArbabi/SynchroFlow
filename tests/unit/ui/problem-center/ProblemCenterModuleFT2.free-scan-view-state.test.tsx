import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ProblemCenterModuleFT2, { type ProblemCenterModuleFT2Props } from '../../../../modules/problem-center/src/ui/pages/ProblemCenterModuleFT2';

afterEach(cleanup);

it('restores read-only filters and inspection selection after an origin remount', async () => {
  let captured: NonNullable<ProblemCenterModuleFT2Props['viewState']> | undefined;
  const props: ProblemCenterModuleFT2Props = {
    data: { tasks: [], total_unresolved: 0 }, isLoading: false, isError: false,
    onResolve: jest.fn(), onRefresh: jest.fn(),
    shippingProblems: [{ kind: 'carrier_attention', lasyncro_order_id: '11111111-1111-1111-1111-111111111111',
      external_order_id: '800001', since: new Date().toISOString(), title: 'Shipment needs attention',
      message: 'Packages are awaiting carrier collection.', actions: ['handover'] }],
    onViewStateChange: state => { captured = state; },
  };
  const first = render(<ProblemCenterModuleFT2 {...props} />);
  fireEvent.change(screen.getByLabelText('Search exceptions'), { target: { value: '800001' } });
  await waitFor(() => expect(captured?.selectedKey).toBeTruthy());
  expect(captured?.filters.q).toBe('800001');
  const saved = captured!;
  first.unmount();
  render(<ProblemCenterModuleFT2 {...props} viewState={saved} />);
  expect(screen.getByLabelText('Search exceptions')).toHaveValue('800001');
  expect(screen.getAllByRole('option')).toHaveLength(1);
  await waitFor(() => expect(captured?.selectedKey).toBe(saved.selectedKey));
});
