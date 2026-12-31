/** UX-COMPLIANCE-02 — a closed bin log holds nothing to lay out or focus. */
import { render, screen } from '@testing-library/react';
import { BinLogDrawer } from '../../../../modules/floor-planning/src/ui/components/BinLogDrawer';

const props = { locationCode: 'A-01', events: [], isLoading: false, onClose: jest.fn() };

it('renders no content or control while closed, and both when open', () => {
  const { rerender } = render(<BinLogDrawer {...props} open={false} />);
  expect(screen.queryByText('Bin Activity')).not.toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  rerender(<BinLogDrawer {...props} open />);
  expect(screen.getByText('Bin Activity')).toBeInTheDocument();
  expect(screen.getByRole('button')).toBeInTheDocument();
});
