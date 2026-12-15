import React from 'react';
import {render, screen} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import WmsDisplayPage from '../../../../apps/frontend/src/pages/display/WmsDisplayPage';

it('keeps the canonical public display token-bound and read-only without a token', () => {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/warehouse/analytics/display']}><WmsDisplayPage /></MemoryRouter></QueryClientProvider>);
  expect(screen.getByText('No display token provided.')).toBeInTheDocument();
  expect(screen.queryByText('Invalid or expired display token.')).not.toBeInTheDocument();
});
