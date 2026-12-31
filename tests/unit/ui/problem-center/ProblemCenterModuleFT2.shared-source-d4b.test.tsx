// D4-B — a shared exception is one row; each unit is selected and resolved on its own.
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ProblemCenterModuleFT2 from '../../../../modules/problem-center/src/ui/pages/ProblemCenterModuleFT2';

const unit = (n: number) => ({
  problem_task_id: `0000000${n}-d4b0-4238-8238-123812381238`, status: 'open' as const, source: 'receive' as const,
  exception_type: 'defect', quantity: 1, lasyncro_variant_id: 'aaaaaaaa-d4b0-4238-8238-123812381238',
  lasyncro_unit_id: `LSU-${n}`, created_at: '2026-12-28T10:00:00.000Z', product_title: 'Mug', prob_label: null,
  problem_bin_location: 'PROB', source_exception_key: 'exception-1', receive_job_status: 'closed',
  unit_status: 'held', receive_custody_verified: true,
});

it('shows one listing and resolves exactly the unit that is selected', async () => {
  const onResolve = jest.fn().mockResolvedValue(undefined);
  render(
    <ProblemCenterModuleFT2
      data={{ tasks: [unit(1), unit(2)], total_unresolved: 2 }}
      isLoading={false} isError={false} onResolve={onResolve} onRefresh={jest.fn()} canResolve canDecideLoss
    />,
  );
  expect(screen.getAllByRole('option')).toHaveLength(1);

  const detail = within(screen.getByRole('region', { name: 'Exception detail' }));
  fireEvent.click(detail.getByRole('button', { name: /LSU-2/ }));
  expect(detail.getByRole('button', { name: /LSU-2/ })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(detail.getByRole('button', { name: 'Write off' }));
  fireEvent.click(within(detail.getByRole('group', { name: 'Confirm action' })).getByRole('button', { name: 'Write off' }));

  await waitFor(() => expect(onResolve).toHaveBeenCalledTimes(1));
  expect(onResolve).toHaveBeenCalledWith(unit(2).problem_task_id, 'write_off', '');
});
