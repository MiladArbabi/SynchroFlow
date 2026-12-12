// tests/unit/ui/__fixtures__/shellStubs.tsx
//
// Shared stubs for application-shell children that were added after many
// shell/page suites were written (SF-CI-EFFICIENCY-002, group F). Each stub
// isolates a self-contained child whose own contract is covered elsewhere, so
// the consuming suite keeps asserting only its own guarantee:
//
// - ShopifyConnectionBadge  → tests/unit/ui/lifecycle/TopnavbarContent.shopify-connection.test.tsx
// - GlobalFreeScanButton    → tests/unit/ui/ops-console/ops-console-global-search.test.tsx
// - useProblemCenterAccess  → tests/unit/ui/problem-center/ProblemCenterAccess.rc03.test.tsx
// - useActivationChecklist  → tests/unit/ui/settings/ShopSettingsWarehousePage.onboarding-continuity.test.tsx
//
// Usage (factory must be inline for jest hoisting):
//   jest.mock('components/ShopifyConnectionBadge/ShopifyConnectionBadge',
//     () => require('../__fixtures__/shellStubs').shopifyConnectionBadge);

export const shopifyConnectionBadge = { ShopifyConnectionBadge: () => null };

export const globalFreeScanButton = { __esModule: true, default: () => null };

/** Resolved, no Problem Center access: the fail-closed shell default. */
export const problemCenterAccess = {
  useProblemCenterAccess: () => ({
    resolved: true,
    canAccess: false,
    canResolve: false,
    canManageAccess: false,
    enabled: false,
  }),
};

/** Activation checklist with no first-entry or location-mapping work pending. */
export const activationChecklist = {
  ...jest.requireActual('hooks/useActivationChecklist'),
  useActivationChecklist: () => ({ firstEntry: null, firstEntryItems: [], externalLocationMapped: false }),
};

/**
 * Full-shape `useEntitlements()` value. `useCommercialAccess` reads
 * `snapshot`, `hasResolved` and `error`; older suites mocked only tier fields.
 * Pass the suite's own fields as overrides; the snapshot grants nothing beyond
 * the tier floor unless a suite says so.
 */
export function entitlements(overrides: Record<string, unknown> = {}) {
  return {
    tier: 'starter',
    snapshot: { modules: new Set<string>(), flags: new Set<string>() },
    hasResolved: true,
    error: null,
    displayCurrency: 'USD',
    locale: 'en-US',
    trialEndsAt: null,
    ...overrides,
  };
}
