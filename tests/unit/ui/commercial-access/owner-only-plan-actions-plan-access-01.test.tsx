// PLAN-ACCESS-01: only the owner manages the plan. Upgrade guidance must not
// give anyone else a plan action; it tells them who to contact.
import React from 'react';
import { render, screen } from '@testing-library/react';

let mockRole = 'owner';
jest.mock('contexts/EntitlementsContext', () => ({
  useEntitlements: () => ({ tier: 'starter', billingCurrency: 'USD' }),
}));
jest.mock('contexts/AuthContext', () => ({ useAuth: () => ({ user: { role: mockRole } }) }));
jest.mock('../../../../apps/frontend/src/analytics/adapter', () => ({ sendEvent: jest.fn() }));
jest.mock('@lasyncro/shared/ui', () => ({ IsometricCanvas: () => null }));

import { UpgradePrompt } from 'components/UpgradePrompt';
import { LiveMapTeaser } from 'components/LiveMapTeaser';

const CONTACT = 'Contact your shop owner to change the plan or payment.';
const PLAN_ACTION = /upgrade|plan options|plan features|maybe later/i;
const tier = { allowed: false, reason: 'TIER_TOO_LOW', requiredTier: 'growth' };
const moduleDenial = { allowed: false, reason: 'MODULE_NOT_INCLUDED' };

const prompt = (decision: unknown, mode: string) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const props: any = { decision, mode, open: true, onClose: () => {} };
  return <UpgradePrompt {...props} />;
};

const surfaces: Array<[string, () => React.ReactElement, RegExp]> = [
  ['teased prompt', () => prompt(tier, 'teased'), /Upgrade to Growth/],
  ['locked prompt', () => prompt(tier, 'locked'), /^Upgrade to Growth$/],
  ['upgrade dialog', () => prompt(tier, 'modal'), /Upgrade to Growth/],
  ['module dialog', () => prompt(moduleDenial, 'modal'), /See plan options/],
  ['live-map teaser', () => (
    <LiveMapTeaser requiredTier="growth" onUpgrade={() => {}} canManagePlan={mockRole === 'owner'} />
  ), /Upgrade to Growth/],
];

describe.each(surfaces)('%s', (_name, element, ownerAction) => {
  it('gives the owner the plan action', () => {
    mockRole = 'owner';
    render(element());
    expect(screen.getByRole('button', { name: ownerAction })).toBeInTheDocument();
    expect(screen.queryByText(CONTACT)).not.toBeInTheDocument();
  });

  it.each(['admin', 'operator'])('tells %s to contact the owner, without a plan action', (role) => {
    mockRole = role;
    const { baseElement } = render(element());
    expect(screen.getByText(CONTACT)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: PLAN_ACTION })).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(baseElement).not.toHaveTextContent(/Upgrade to|Contact billing/);
  });
});
