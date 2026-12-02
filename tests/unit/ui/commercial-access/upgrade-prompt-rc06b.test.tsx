import React from 'react';
import { render, screen } from '@testing-library/react';
jest.mock('contexts/EntitlementsContext', () => ({ useEntitlements: () => ({ tier: 'starter', billingCurrency: 'USD' }) }));
jest.mock('contexts/AuthContext', () => ({ useAuth: () => ({ user: { role: mockRole } }) }));
jest.mock('../../../../apps/frontend/src/analytics/adapter', () => ({ sendEvent: jest.fn() }));
import { UpgradePrompt } from 'components/UpgradePrompt';
let mockRole = 'owner';
const props: any = { decision: { allowed: false, reason: 'TIER_TOO_LOW', requiredTier: 'core' }, mode: 'modal', open: true, initiationPolicy: 'free-scan-pending-shopify' };
test('owner sees Core requirement and truthful Shopify billing navigation', () => {
 mockRole = 'owner'; render(<UpgradePrompt {...props} />);
 expect(screen.queryByRole('button', { name: /Upgrade to/i })).not.toBeInTheDocument();
 expect(screen.getByRole('link', { name: /Review Shopify billing/i })).toHaveAttribute('href', '/settings/billing');
 expect(screen.getByText(/availability.*not confirmed/i)).toBeInTheDocument();
 expect(screen.queryByText(/verification|RC06/i)).not.toBeInTheDocument();
});
test('non-owner receives contact-owner guidance without billing action', () => {
 mockRole = 'admin'; render(<UpgradePrompt {...props} />);
 expect(screen.queryByRole('button', { name: /Upgrade|plan options/i })).not.toBeInTheDocument();
 expect(screen.getByText(/Contact.*owner/i)).toBeInTheDocument();
});
test('existing consumers retain their default CTA', () => {
 mockRole = 'owner';
 const { initiationPolicy, ...legacy } = props; render(<UpgradePrompt {...legacy} />);
 expect(screen.getByRole('button', { name: /Upgrade to Core/i })).toBeInTheDocument();
});
