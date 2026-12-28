import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

type Tier = 'starter' | 'core' | 'growth' | 'scale';

let mockTier: Tier = 'core';
const mockNav = jest.fn();
const mockPromptProps = jest.fn();

jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useNavigate: () => mockNav,
}));

jest.mock('hooks/useAppTheme', () => ({
  useAppTheme: () => ({}),
}));

// ModuleTabBar reads the role via useAuth() (GH-1222). Neutral owner identity:
// this suite is about commercial parity, not role visibility.
jest.mock('contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 1, shop_id: 1, role: 'owner' } }),
}));
jest.mock('hooks/usePlanEntitlement', () => ({
  usePlanEntitlement: () => ({
    tier: mockTier,
    can: () => true,
  }),
}));

jest.mock('runtime/commercialContext', () => ({
  useCommercialAccess: () => ({
    isResolved: true,
    decide: (capabilityId: string) => {
      if (capabilityId === 'purchasing.core') {
        const allowed = mockTier !== 'starter';
        return allowed
          ? { allowed: true, reason: 'ALLOWED' }
          : { allowed: false, reason: 'TIER_TOO_LOW', requiredTier: 'core' };
      }

      if (capabilityId === 'purchasing.sourcing') {
        const allowed = mockTier === 'growth' || mockTier === 'scale';
        return allowed
          ? { allowed: true, reason: 'ALLOWED' }
          : { allowed: false, reason: 'TIER_TOO_LOW', requiredTier: 'growth' };
      }

      return { allowed: true, reason: 'ALLOWED' };
    },
  }),
}));

jest.mock('components/UpgradePrompt', () => {
  const ReactActual = jest.requireActual('react');

  const MockUpgradePrompt = (props: any) => {
    mockPromptProps(props);

    if (!props.open) return null;

    return ReactActual.createElement(
      'div',
      {
        'data-testid': 'upgrade-prompt',
        'data-mode': props.mode ?? '',
        'data-feature': props.featureName ?? '',
        'data-required-tier':
          props.decision?.requiredTier ?? props.requiredTier ?? '',
      },
      (props.benefits ?? []).join(' | '),
    );
  };

  return {
    __esModule: true,
    UpgradePrompt: MockUpgradePrompt,
    default: MockUpgradePrompt,
  };
});

import { ModuleTabBar } from 'components/ModuleTabBar';
import type { ModuleTab } from 'components/ModuleTabBar';

// INV-04B removed the Sourcing menu item. A locked item elsewhere must still behave this way.
const LOCKED_TABS: ModuleTab[] = [{ id: 'locked', label: 'Sourcing', path: '/locked', capabilityId: 'purchasing.sourcing' }];

beforeEach(() => {
  mockTier = 'core';
  mockNav.mockReset();
  mockPromptProps.mockReset();
});

describe('PUR-COMM-UX-01 — locked Sourcing tab upgrade UX', () => {
  it('EXPECTED RED: Core keeps Sourcing visible, does not navigate, and opens a Growth modal with Sourcing-specific benefits', () => {
    render(
      <MemoryRouter initialEntries={['/suppliers-portal']}>
        <ModuleTabBar tabs={LOCKED_TABS} />
      </MemoryRouter>,
    );

    expect(screen.getByText('Sourcing')).not.toBeNull();
    expect(screen.getByText('Growth')).not.toBeNull();

    fireEvent.click(screen.getByText('Sourcing'));

    expect(mockNav).not.toHaveBeenCalled();

    const prompt = screen.getByTestId('upgrade-prompt');

    expect(prompt.getAttribute('data-mode')).toBe('modal');
    expect(prompt.getAttribute('data-feature')).toBe('Supplier planning');
    expect(prompt.getAttribute('data-required-tier')).toBe('growth');

    expect(prompt.textContent).toContain(
      'Sort what to buy by what waiting orders need',
    );
    expect(prompt.textContent).toContain(
      'Compare suppliers for each item',
    );
    expect(prompt.textContent).toContain(
      'Set a first choice and a backup supplier',
    );
    expect(prompt.textContent).toContain(
      'Plan orders until the supplier minimum is reached',
    );
  });

  it('GREEN CONTROL: Growth Sourcing click navigates normally and does not open an upgrade modal', () => {
    mockTier = 'growth';

    render(
      <MemoryRouter initialEntries={['/suppliers-portal']}>
        <ModuleTabBar tabs={LOCKED_TABS} />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByText('Sourcing'));

    expect(mockNav).toHaveBeenCalledWith('/locked');
    expect(screen.queryByTestId('upgrade-prompt')).toBeNull();
  });
});
