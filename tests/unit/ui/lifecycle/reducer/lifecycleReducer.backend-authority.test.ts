// tests/unit/ui/lifecycle/reducer/lifecycleReducer.backend-authority.test.ts
//
// Consolidated guarantees for the backend-authority lifecycle model
// (SF-CI-EFFICIENCY-002 D3). Supersedes the retired frontend FT0/FT1/FT2
// promotion, dwell and reset suites; the reducer accepts phase only from
// BACKEND_PHASE_SYNC, and initial hydration never reads browser storage.

import { lifecycleReducer } from 'lifecycle/lifecycleReducer';
import { deriveInitialLifecycleState } from 'lifecycle/deriveInitialLifecycleState';
import { initialLifecycleState, LifecycleState } from 'lifecycle/lifecycleTypes';

const sync = (state: LifecycleState, phase: any) =>
  lifecycleReducer(state, { type: 'BACKEND_PHASE_SYNC', phase } as any);

describe('lifecycle — backend authority', () => {
  beforeEach(() => jest.spyOn(console, 'warn').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it('promotes FT0 → FT1 → FT2 only through backend phase sync', () => {
    const ft0 = sync(initialLifecycleState, 'FT0_PREPARING');
    expect(ft0).toMatchObject({ phase: 'FT0_PREPARING', integrationExists: true });
    const ft1 = sync(ft0, 'FT1_READY');
    expect(ft1.phase).toBe('FT1_READY');
    expect(sync(ft1, 'FT2_READY').phase).toBe('FT2_READY');
  });

  it('backend FT_MINUS_ONE means no integration', () => {
    expect(sync(sync(initialLifecycleState, 'FT1_READY'), 'FT_MINUS_ONE'))
      .toMatchObject({ phase: 'FT_MINUS_ONE', integrationExists: false });
  });

  it.each([
    'BOOT_RESOLVED',
    'BOOT_UNRESOLVED',
    'INTEGRATION_CREATED',
    'INTEGRATION_DELETED',
    'FT1_BACKEND_COMPLETE',
    'FT2_BACKEND_COMPLETE',
  ])('frontend event %s never promotes, resets or regresses the phase', (type) => {
    for (const phase of ['FT_MINUS_ONE', 'FT1_READY', 'FT2_READY']) {
      const state = sync(initialLifecycleState, phase);
      expect(lifecycleReducer(state, { type } as any)).toBe(state);
    }
  });

  it('FT0 dwell is UX-only and never changes the phase', () => {
    const state = sync(initialLifecycleState, 'FT0_PREPARING');
    const next = lifecycleReducer(state, { type: 'FT0_DWELL_ELAPSED' } as any);
    expect(next).toMatchObject({ phase: 'FT0_PREPARING', ft0DwellCompleted: true });
  });

  it('hydration is unknown until backend lifecycle resolves, even with a persisted FT2 seal', () => {
    localStorage.setItem('shop:1:ft2-seen', 'true');
    try {
      expect(deriveInitialLifecycleState(1)).toEqual(initialLifecycleState);
      expect(deriveInitialLifecycleState(null).phase).toBe('FT_MINUS_ONE');
    } finally {
      localStorage.clear();
    }
  });
});
