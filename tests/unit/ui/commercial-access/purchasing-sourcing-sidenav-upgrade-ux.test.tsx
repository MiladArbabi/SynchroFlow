import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import {
  CAPABILITY_REQUIREMENTS, evaluateAccess, modulesForTier, flagsForTier,
} from '@lasyncro/commercial-policy';
import type { CapabilityId } from '@lasyncro/commercial-policy';
import type { UpgradePromptProps } from 'components/UpgradePrompt';

const mockNavigate = jest.fn();
const mockPrompt = jest.fn();
let mockGroups: unknown[] = [];
const mockDecide = (capabilityId: CapabilityId) => evaluateAccess(
  CAPABILITY_REQUIREMENTS[capabilityId],
  { tier: 'core', modules: new Set(modulesForTier('core')), flags: new Set(flagsForTier('core')) },
);
const mockSourcingDecision = mockDecide('purchasing.sourcing');
const mockAnalyticsDecision = mockDecide('warehouse.analytics');
const mockProblemCenterDecision = evaluateAccess(
  CAPABILITY_REQUIREMENTS['warehouse.problem_center'],
  { tier: 'starter', modules: new Set(modulesForTier('starter')), flags: new Set(flagsForTier('starter')) },
);

jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useNavigate: () => mockNavigate,
}));
jest.mock('hooks/useAppTheme', () => ({ useAppTheme: () => ({}) }));
jest.mock('hooks/usePlanEntitlement', () => ({
  usePlanEntitlement: () => ({ tier: 'core', can: () => true }),
}));
jest.mock('runtime/commercialContext', () => ({
  useCommercialAccess: () => ({
    context: {
      tier: 'core',
      modules: new Set(),
      flags: new Set(),
    },
    isResolved: true,
    decide: mockDecide,
  }),
}));
jest.mock('runtime/useResolvedNavigation', () => ({
  useResolvedNavigation: () => ({ groups: mockGroups }),
}));
jest.mock('runtime/useModuleHealth', () => ({ useModuleHealth: () => new Map() }));
jest.mock('pages/alerts/useAlerts', () => ({ useAlerts: () => ({}) }));
jest.mock('contexts/AuthContext', () => ({ useAuth: () => ({ user: null, logout: jest.fn() }) }));
// SidenavContent reads billing-setup truth from EntitlementsContext. Neutral
// resolved paid-billing state keeps the Billing setup card out of this suite.
jest.mock('contexts/EntitlementsContext', () => ({
  useEntitlements: () => ({
    subscriptionStatus: 'active',
    billingProvider: 'shopify',
    hasResolved: true,
    error: null,
  }),
}));
jest.mock('api/axiosConfig', () => ({ axiosInstance: { post: jest.fn() } }));
jest.mock('ui-component/third-party/SimpleBar', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
jest.mock('components/UpgradePrompt', () => ({
  UpgradePrompt: (props: UpgradePromptProps) => {
    mockPrompt(props);
    return props.open ? <div data-testid="upgrade-prompt" /> : null;
  },
}));

import { ModuleTabBar } from 'components/ModuleTabBar';
import SidenavContent from '../../../../apps/frontend/src/layouts/AppLayout/SidenavContent';
import type { ModuleTab } from 'components/ModuleTabBar';

// INV-04B removed the Sourcing menu item. A locked item elsewhere must still behave this way.
const LOCKED_TABS: ModuleTab[] = [{ id: 'locked', label: 'Sourcing', path: '/locked', capabilityId: 'purchasing.sourcing' }];

function latestPrompt(): UpgradePromptProps {
  return mockPrompt.mock.calls[mockPrompt.mock.calls.length - 1][0];
}

function renderSidenav() {
  return render(
    <MemoryRouter initialEntries={['/suppliers-portal']}>
      <SidenavContent brandName="laSyncro" routes={[]} sidenavState="EXPANDED" isConnected isFt2Ready={false} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mockNavigate.mockReset();
  mockPrompt.mockReset();
  mockGroups = [{
    id: 'operations', label: 'Operations', items: [{
      id: 'purchasing', title: 'Purchasing', path: '/suppliers-portal', disabled: false,
      children: [{
        id: 'sourcing', title: 'Sourcing', path: '/locked',
        capabilityId: 'purchasing.sourcing', disabled: true,
        decision: mockSourcingDecision,
      }, {
        id: 'analytics', title: 'Warehouse analytics', path: '/wms/analytics',
        capabilityId: 'warehouse.analytics', disabled: true,
        decision: mockAnalyticsDecision,
      }, {
        id: 'problem-center', title: 'Problem Center', path: '/problem-center',
        capabilityId: 'warehouse.problem_center', disabled: !mockProblemCenterDecision.allowed,
        decision: mockProblemCenterDecision,
      }],
    }],
  }];
});

it('locked Sourcing Sidenav matches the tab presentation and preserves the canonical decision without navigation', () => {
  const tab = render(
    <MemoryRouter initialEntries={['/suppliers-portal']}>
      <ModuleTabBar tabs={LOCKED_TABS} />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByText('Sourcing'));
  const tabPrompt = latestPrompt();
  tab.unmount();

  renderSidenav();
  fireEvent.click(screen.getByText('Sourcing'));
  const sidenavPrompt = latestPrompt();

  expect(mockNavigate).not.toHaveBeenCalled();
  expect(sidenavPrompt.open).toBe(true);
  expect(sidenavPrompt.mode).toBe('modal');
  expect(sidenavPrompt.decision).toBe(mockSourcingDecision);
  expect(sidenavPrompt.decision).toEqual(tabPrompt.decision);
  expect(sidenavPrompt.requiredTier).toBeUndefined();
  expect(sidenavPrompt.featureName).toBe('Supplier planning');
  expect(sidenavPrompt.benefits).toEqual([
    'Sort what to buy by what waiting orders need',
    'Compare suppliers for each item',
    'Set a first choice and a backup supplier',
    'Plan orders until the supplier minimum is reached',
  ]);
  expect(sidenavPrompt.benefits).toEqual(tabPrompt.benefits);
});

it('Warehouse Analytics uses its approved rich presentation after Sourcing without changing the canonical decision', () => {
  renderSidenav();
  fireEvent.click(screen.getByText('Sourcing'));
  fireEvent.click(screen.getByText('Warehouse analytics'));
  const prompt = latestPrompt();

  expect(prompt.featureName).toBe('Warehouse Analytics');
  expect(prompt.benefits).toEqual([
    'Track operator pace and accuracy across pick and pack',
    'Monitor pipeline velocity, throughput, and aging work in progress',
    'Identify exception-heavy operators and SKUs',
    'Understand warehouse cost and capacity signals',
  ]);
  expect(prompt.decision).toBe(mockAnalyticsDecision);
  expect(prompt.requiredTier).toBeUndefined();
  expect(mockNavigate).not.toHaveBeenCalled();
});

it('Problem Center without presentation metadata retains its generic prompt after Sourcing', () => {
  expect(mockProblemCenterDecision.allowed).toBe(false);
  renderSidenav();
  fireEvent.click(screen.getByText('Sourcing'));
  fireEvent.click(screen.getByText('Problem Center'));
  const prompt = latestPrompt();

  expect(prompt.featureName).toBe('Problem Center');
  expect(prompt.benefits).toBeUndefined();
  expect(prompt.decision).toBe(mockProblemCenterDecision);
  expect(prompt.requiredTier).toBeUndefined();
  expect(mockNavigate).not.toHaveBeenCalled();
});
