import React from 'react';
import { render, screen } from '@testing-library/react';
import AddSeatsModal from 'components/AddSeatsModal';
let mockRole = 'owner';
const mockPost = jest.fn();
jest.mock('contexts/AuthContext', () => ({ useAuth: () => ({ user: { role: mockRole } }) }));
jest.mock('contexts/EntitlementsContext', () => ({ useEntitlements: () => ({ tier: 'core', billingCurrency: 'USD' }) }));
jest.mock('api/axiosConfig', () => ({ axiosInstance: { post: (...args: unknown[]) => mockPost(...args) } }));
test('seat purchases are unavailable without quantity, price or purchase promises', () => {
 mockRole = 'owner'; render(<AddSeatsModal open onClose={jest.fn()} />);
 expect(screen.getByText(/Additional seat purchases are currently unavailable/i)).toBeInTheDocument();
 expect(screen.queryByRole('button', { name: /Add.*seat/i })).not.toBeInTheDocument();
 expect(screen.queryByText(/\/mo|more headroom/i)).not.toBeInTheDocument();
 expect(screen.getByRole('link', { name: /Review Shopify billing/i })).toHaveAttribute('href', '/settings/billing');
 expect(mockPost).not.toHaveBeenCalled();
});
test('non-owner gets contact-owner guidance without a plan action', () => {
 mockRole = 'admin'; render(<AddSeatsModal open onClose={jest.fn()} />);
 expect(screen.getByText(/Contact your.*owner/i)).toBeInTheDocument();
 expect(screen.queryByRole('link')).not.toBeInTheDocument();
 expect(mockPost).not.toHaveBeenCalled();
});
