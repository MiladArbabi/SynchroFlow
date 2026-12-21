// tests/unit/ui/lifecycle/LifecycleProvider.polling-contract.test.tsx
//
// SF-PERF — bounded lifecycle/readiness polling contract (P1-P6).
// On-demand readiness at confirm time is owned by tests/unit/ui/ft1/AhaMomentPage.test.tsx.

import React from 'react';
import { act, render, screen } from '@testing-library/react';

import { LifecycleProvider } from 'lifecycle/LifecycleProvider';
import { ShopLifecycleContext } from 'lifecycle/ShopLifecycleContext';
import { axiosInstance } from 'api/axiosConfig';

let mockShopId: number | null = 1;

jest.mock('contexts/AuthContext', () => ({
  useAuth: () => ({
    user: mockShopId == null ? null : { shop_id: mockShopId },
    isLoading: false,
  }),
}));

jest.mock('contexts/integration', () => ({
  useIntegration: () => ({ bootResolved: true, hasIntegration: true }),
}));

jest.mock('api/axiosConfig', () => ({ axiosInstance: { get: jest.fn() } }));

const LIFECYCLE = '/api/v1/lifecycle';
const READINESS = '/api/v1/lifecycle/ft2/readiness';

type Reply = { data: { phase: string } };
type Held = { resolve: (phase: string) => void };

const get = axiosInstance.get as jest.Mock;

/** Backend double: `phase` answers immediately; `hold` leaves requests in flight. */
let server: { phase: string; hold: boolean; fail: boolean; held: Held[] };
let observedPhase: string | null;
let renderedPhases: string[];
let visibility: DocumentVisibilityState;

const calls = (url: string) => get.mock.calls.filter(([u]) => u === url).length;
const lifecycleCalls = () => calls(LIFECYCLE);

const advance = (ms: number) =>
  act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });

const setVisibility = (next: DocumentVisibilityState) =>
  act(async () => {
    visibility = next;
    document.dispatchEvent(new Event('visibilitychange'));
    await jest.advanceTimersByTimeAsync(0);
  });

function tree() {
  return (
    <LifecycleProvider>
      <ShopLifecycleContext.Consumer>
        {(ctx) => {
          observedPhase = ctx.phase;
          renderedPhases.push(ctx.phase);
          return null;
        }}
      </ShopLifecycleContext.Consumer>
    </LifecycleProvider>
  );
}

async function mount(phase: string) {
  server.phase = phase;
  const view = render(tree());
  await advance(100);
  return view;
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, 'info').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'debug').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});

  mockShopId = 1;
  observedPhase = null;
  renderedPhases = [];
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility,
  });
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get: () => visibility === 'hidden',
  });

  server = { phase: 'FT_MINUS_ONE', hold: false, fail: false, held: [] };
  get.mockReset();
  get.mockImplementation((url: string) => {
    if (url === READINESS) return Promise.resolve({ data: { ready: false } });
    if (server.fail) return Promise.reject(new Error('lifecycle unavailable'));
    if (server.hold) {
      return new Promise<Reply>((resolve) => {
        server.held.push({ resolve: (phase) => resolve({ data: { phase } }) });
      });
    }
    return Promise.resolve({ data: { phase: server.phase } });
  });
});

afterEach(() => {
  delete (document as unknown as Record<string, unknown>).visibilityState;
  delete (document as unknown as Record<string, unknown>).hidden;
  localStorage.clear();
  jest.useRealTimers();
});

describe('P1 — no recurring readiness requests', () => {
  it.each(['FT_MINUS_ONE', 'FT1', 'FT2_READY'])('%s', async (phase) => {
    await mount(phase);
    const before = calls(READINESS);

    await advance(30_000);

    expect(calls(READINESS) - before).toBe(0);
  });
});

describe('P2 — FT2 is terminal', () => {
  it('hydrates FT2_READY from the backend on mount', async () => {
    await mount('FT2_READY');

    expect(observedPhase).toBe('FT2_READY');
    expect(lifecycleCalls()).toBeGreaterThanOrEqual(1);
  });

  it('sends no further lifecycle requests once hydrated as FT2_READY', async () => {
    await mount('FT2_READY');
    const before = lifecycleCalls();

    await advance(30_000);

    expect(lifecycleCalls() - before).toBe(0);
  });

  it('stops after observing FT1 -> FT2_READY', async () => {
    await mount('FT1');
    server.phase = 'FT2_READY';
    await advance(3_000);
    expect(observedPhase).toBe('FT2_READY');
    await advance(100);
    const before = lifecycleCalls();

    await advance(30_000);

    expect(lifecycleCalls() - before).toBe(0);
  });

  it('retries a failed initial hydration until the backend answers', async () => {
    server.fail = true;
    await mount('FT2_READY');

    server.fail = false;
    await advance(3_000);

    expect(observedPhase).toBe('FT2_READY');
  });
});

describe('P3 — nonterminal phases poll every 3 seconds', () => {
  it.each(['FT_MINUS_ONE', 'FT0', 'FT1'])('%s', async (phase) => {
    await mount(phase);
    const before = lifecycleCalls();

    await advance(9_000);

    expect(lifecycleCalls() - before).toBe(3);
  });
});

describe('P4 — lifecycle requests never overlap for one provider and shop', () => {
  it('issues one request while initial hydration is still in flight', async () => {
    server.hold = true;
    render(tree());

    await advance(10_000);

    expect(lifecycleCalls()).toBe(1);
  });

  it('does not stack polls behind a slow poll', async () => {
    await mount('FT1');
    server.hold = true;
    const before = lifecycleCalls();

    await advance(12_000);

    expect(lifecycleCalls() - before).toBe(1);
  });

  it('resumes polling after a slow request settles', async () => {
    await mount('FT1');
    server.hold = true;
    await advance(3_000);

    server.hold = false;
    await act(async () => server.held.forEach((h) => h.resolve('FT1')));
    const before = lifecycleCalls();
    await advance(3_000);

    expect(lifecycleCalls() - before).toBe(1);
  });

  it('keeps polling after failed requests', async () => {
    await mount('FT1');
    server.fail = true;
    const before = lifecycleCalls();

    await advance(9_000);

    expect(lifecycleCalls() - before).toBe(3);
  });
});

describe('P5 — hidden tabs', () => {
  it.each(['FT_MINUS_ONE', 'FT1'])('%s: sends nothing while hidden', async (phase) => {
    await mount(phase);
    await setVisibility('hidden');
    const before = lifecycleCalls();

    await advance(30_000);

    expect(lifecycleCalls() - before).toBe(0);
  });

  it('fetches fresh state immediately on return, then every 3 seconds', async () => {
    await mount('FT1');
    await setVisibility('hidden');
    await advance(30_000);
    server.phase = 'FT2_READY';
    const before = lifecycleCalls();

    await setVisibility('visible');

    expect(lifecycleCalls() - before).toBe(1);
    expect(observedPhase).toBe('FT2_READY');
  });

  it('resumes the 3 second cadence on return', async () => {
    await mount('FT1');
    await setVisibility('hidden');
    await advance(30_000);
    await setVisibility('visible');
    const before = lifecycleCalls();

    await advance(9_000);

    expect(lifecycleCalls() - before).toBe(3);
  });

  it('still boots when mounted in a hidden tab, without recurring requests', async () => {
    visibility = 'hidden';
    await mount('FT1');
    expect(observedPhase).toBe('FT1');
    const before = lifecycleCalls();

    await advance(30_000);

    expect(lifecycleCalls() - before).toBe(0);
  });
});

describe('P6 — preserved behaviour', () => {
  it('follows each onboarding transition within 3 seconds', async () => {
    await mount('FT_MINUS_ONE');
    expect(observedPhase).toBe('FT_MINUS_ONE');

    for (const next of ['FT0', 'FT1', 'FT2_READY']) {
      server.phase = next;
      await advance(3_000);
      expect(observedPhase).toBe(next);
    }
  });

  it('hydrates and polls the new shop after switching away from a terminal shop', async () => {
    const view = await mount('FT2_READY');

    mockShopId = 2;
    server.phase = 'FT1';
    view.rerender(tree());
    await advance(100);
    expect(observedPhase).toBe('FT1');
    const before = lifecycleCalls();
    await advance(3_000);

    expect(lifecycleCalls() - before).toBe(1);
  });

  it('does not let the previous shop in-flight request block or overwrite the new shop', async () => {
    server.hold = true;
    const view = render(tree());
    await advance(100);
    const previousShop = [...server.held];

    mockShopId = 2;
    server.hold = false;
    server.phase = 'FT1';
    view.rerender(tree());
    await advance(100);
    expect(observedPhase).toBe('FT1');

    renderedPhases = [];

    await act(async () => previousShop.forEach((h) => h.resolve('FT2_READY')));

    expect(renderedPhases).not.toContain('FT2_READY');
    expect(observedPhase).toBe('FT1');
  });

  it.each(['logout', 'unmount'])('stops polling on %s', async (how) => {
    const view = await mount('FT1');

    if (how === 'logout') {
      mockShopId = null;
      view.rerender(tree());
    } else {
      view.unmount();
    }
    const before = lifecycleCalls();
    await advance(30_000);

    expect(lifecycleCalls() - before).toBe(0);
  });
});

describe('Request timeout and recovery', () => {
  const lastSignal = (): AbortSignal =>
    get.mock.calls.filter(([u]) => u === LIFECYCLE).slice(-1)[0][1].signal;

  it('makes no readiness request at mount or afterwards', async () => {
    await mount('FT1');
    await advance(30_000);

    expect(calls(READINESS)).toBe(0);
  });

  it('aborts a hung poll at 10 seconds, not before, then resumes 3 seconds later', async () => {
    await mount('FT1');
    server.hold = true;
    await advance(3_000);
    const signal = lastSignal();
    const sent = lifecycleCalls();

    await advance(9_800);
    expect(signal.aborted).toBe(false);
    await advance(200);
    expect(signal.aborted).toBe(true);
    expect(lifecycleCalls()).toBe(sent);

    server.hold = false;
    server.phase = 'FT2_READY';
    await advance(3_000);

    expect(lifecycleCalls()).toBe(sent + 1);
    expect(observedPhase).toBe('FT2_READY');
  });

  it('stays unknown, then recovers, when the initial hydration hangs', async () => {
    server.hold = true;
    render(tree());
    await advance(10_000);
    expect(observedPhase).toBeNull();

    server.hold = false;
    server.phase = 'FT1';
    await advance(3_000);

    expect(observedPhase).toBe('FT1');
    expect(lifecycleCalls()).toBe(2);
  });

  it('ignores a reply that arrives after its request timed out', async () => {
    await mount('FT1');
    server.hold = true;
    await advance(3_000);
    const [late] = server.held;
    await advance(10_000);
    renderedPhases = [];

    await act(async () => late.resolve('FT2_READY'));

    expect(renderedPhases).not.toContain('FT2_READY');
    expect(observedPhase).toBe('FT1');
  });

  it.each(['logout', 'unmount'])('aborts and discards the in-flight request on %s', async (how) => {
    await mount('FT1').then(async (view) => {
      server.hold = true;
      await advance(3_000);
      const signal = lastSignal();
      const [pending] = server.held;

      if (how === 'logout') {
        mockShopId = null;
        view.rerender(tree());
      } else {
        view.unmount();
      }
      renderedPhases = [];
      const before = lifecycleCalls();

      await act(async () => pending.resolve('FT2_READY'));
      await advance(30_000);

      expect(signal.aborted).toBe(true);
      expect(renderedPhases).not.toContain('FT2_READY');
      expect(lifecycleCalls()).toBe(before);
    });
  });

  it('does not reschedule when a request times out in a hidden tab', async () => {
    await mount('FT1');
    server.hold = true;
    await advance(3_000);
    await setVisibility('hidden');
    const before = lifecycleCalls();

    await advance(30_000);

    expect(lifecycleCalls()).toBe(before);
  });

  it('does not add a second request when the tab returns while one is in flight', async () => {
    await mount('FT1');
    server.hold = true;
    await advance(3_000);
    const before = lifecycleCalls();

    await setVisibility('hidden');
    await setVisibility('visible');

    expect(lifecycleCalls()).toBe(before);
  });

  it('stays silent after a hidden and visible cycle in FT2_READY', async () => {
    await mount('FT2_READY');
    const before = lifecycleCalls();

    await setVisibility('hidden');
    await setVisibility('visible');
    await advance(30_000);

    expect(lifecycleCalls()).toBe(before);
    expect(before).toBe(1);
  });
});

describe('Unknown lifecycle', () => {
  const loader = () => screen.queryByRole('progressbar');

  it.each(['failure', 'timeout', 'reply without a phase'])(
    'publishes no phase after an initial %s, then recovers automatically',
    async (how) => {
      server.fail = how === 'failure';
      server.hold = how === 'timeout';
      server.phase = how === 'reply without a phase' ? '' : 'FT2_READY';
      render(tree());
      await advance(12_000);

      expect(renderedPhases).toEqual([]);
      expect(loader()).not.toBeNull();

      server.fail = false;
      server.hold = false;
      server.phase = 'FT2_READY';
      await advance(3_000);

      expect(observedPhase).toBe('FT2_READY');
      expect(renderedPhases).not.toContain('FT_MINUS_ONE');
      expect(loader()).toBeNull();
    }
  );

  it.each(['failure', 'timeout'])('keeps the last verified phase on a later %s', async (how) => {
    await mount('FT1');
    renderedPhases = [];
    server.fail = how === 'failure';
    server.hold = how === 'timeout';

    await advance(30_000);

    expect(observedPhase).toBe('FT1');
    expect(renderedPhases.filter((p) => p !== 'FT1')).toEqual([]);
    expect(loader()).toBeNull();
  });

  it('never shows the previous shop phase while the new shop is unknown', async () => {
    const view = await mount('FT2_READY');

    mockShopId = 2;
    server.fail = true;
    renderedPhases = [];
    view.rerender(tree());
    await advance(10_000);

    expect(renderedPhases).toEqual([]);
    expect(loader()).not.toBeNull();

    server.fail = false;
    server.phase = 'FT1';
    await advance(3_000);

    expect(observedPhase).toBe('FT1');
  });
});
