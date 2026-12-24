/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable @typescript-eslint/no-unused-vars */
// apps/frontend/src/main.tsx
// First on purpose: it takes a phone code out of the address before anything else runs (GH-1392).
import { onPhonePage } from './phone/phoneLinkSecret';
import PhoneApp from './phone/PhoneApp';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.tsx';

// --- OUR CONTEXTS ---
import { UserProvider } from './contexts/UserContext.tsx';
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { lazy, Suspense } from 'react';

// --- BERRY THEME IMPORTS ---
import { ConfigProvider } from './contexts/ConfigContext.tsx';

// --- REACT-INTL IMPORT ---
import { IntlProvider } from 'react-intl';
import './debug/lasyncro-module-debug';

// style + assets
import './assets/scss/style.scss'; // Import Berry's global styles
import 'simplebar-react/dist/simplebar.min.css'; // Import Simplebar styles

// Primary UI font loaded via Google Fonts in index.html (Plus Jakarta Sans)
// @fontsource packages removed — no longer primary fonts
// Inter kept as fallback via system stack in index.css
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';

// --- CSS / STYLING ---
/* import "assets/css/nucleo-icons.css";
import "assets/css/nucleo-svg.css"; */
import "./index.css";
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';

import { loadAllModules } from 'runtime/moduleLoader';
import { bootstrapNavGroups } from 'runtime/navBootstrap';

// --- [POSTHOG INITIALIZATION - SINGLE SOURCE OF TRUTH] ---
import posthog from 'posthog-js';
import { PostHogProvider } from 'posthog-js/react';
import { PostHogPageView } from './analytics/PostHogPageView';
import { shouldEnableFrontendAnalytics } from './analytics/environment';
import { GoogleAnalyticsPageView } from './analytics/GoogleAnalyticsPageView';
import { getAnalyticsConsent } from './analytics/googleAnalytics';
import { AnalyticsConsentBanner } from './analytics/AnalyticsConsentBanner';

const posthogKey = import.meta.env.VITE_PUBLIC_POSTHOG_KEY;
const posthogHost = import.meta.env.VITE_PUBLIC_POSTHOG_HOST || 'https://app.posthog.com';
const analyticsEnabled = shouldEnableFrontendAnalytics({
  hostname: window.location.hostname,
  mode: import.meta.env.MODE,
});

const ReactQueryDevtools = import.meta.env.DEV
  ? lazy(() =>
      import('@tanstack/react-query-devtools').then((mod) => ({
        default: mod.ReactQueryDevtools,
      }))
    )
  : null;

let posthogInitialized = false;
(window as any).__LASYNCRO_POSTHOG_READY__ = false;

function initializePostHog(): void {
  if (getAnalyticsConsent() !== 'granted') return;
  if (posthogInitialized) return;

// HARD GUARD: production build + production app host only (AN-ENV-01)
if (!analyticsEnabled) {
  console.info('[POSTHOG] Disabled outside production analytics runtime.');
} else if (!posthogKey) {
  console.error('[POSTHOG] Missing API key. Analytics disabled.');
} else {
  console.log('[ENV CHECK]', {
    key: import.meta.env.VITE_PUBLIC_POSTHOG_KEY,
    mode: import.meta.env.MODE
  });

  posthog.init(posthogKey, {
    api_host: posthogHost,
    capture_pageview: false,   // handled manually — SPA controls its own pageviews
    capture_exceptions: true,
    autocapture: false,        // explicit events only — prevents noisy garbage
    // Surface tag per event (not PostHog super-properties): registered properties
    // persist in the shared .lasyncro.com cookie and would cross surfaces.
    before_send: (event) => {
      if (!event) return event;
      event.properties = { ...event.properties, surface: 'app' };
      return event;
    },

    /**
     * CROSS-DOMAIN IDENTITY (CRITICAL)
     * ─────────────────────────────────
     * www.lasyncro.com and app.lasyncro.com share the same PostHog project.
     * Without these three options, PostHog scopes the identity cookie to each
     * specific subdomain, creating two anonymous users for every signup journey.
     *
     * cookie_domain: '.lasyncro.com'   — cookie readable by all subdomains
     * cross_subdomain_cookie: true     — explicitly enables cross-subdomain sharing
     * persistence: 'localStorage+cookie' — localStorage for SPA speed,
     *                                      cookie for cross-subdomain handoff
     *
     * INVARIANT: these three options must be identical on www and app.
     * Any drift breaks funnel attribution silently.
     */
    /**
     * CROSS-DOMAIN IDENTITY (CRITICAL)
     * ─────────────────────────────────
     * cookie_domain and cross_subdomain_cookie are valid PostHog v1 runtime
     * config options but are missing from the TypeScript type definitions in
     * posthog-js@1.373.4. Cast via unknown to bypass the stale type check.
     * Do NOT remove — these are required for www ↔ app identity stitching.
     * INVARIANT: must match identical options in packages/landing-page/index.html
     */
    ...({
      cookie_domain: '.lasyncro.com',
      cross_subdomain_cookie: true,
      persistence: 'localStorage+cookie',
    } as unknown as object),
  });

  posthogInitialized = true;
  (window as any).__LASYNCRO_POSTHOG_READY__ = true;
  window.dispatchEvent(new CustomEvent('lasyncro:posthog-ready'));

  // --- [DEBUG EXPOSURE - REMOVE IN PROD IF NEEDED] ---
  if (typeof window !== 'undefined') {
    (window as any).posthog = posthog;
  }

  console.info('[POSTHOG] Initialized', {
    key_present: !!posthogKey,
    host: posthogHost
  });
}
}

// The phone app is separate: no analytics, no computer sign-in, no modules.
const phonePage = onPhonePage();
if (!phonePage) {
  initializePostHog();
  window.addEventListener('lasyncro:analytics-consent', initializePostHog);
}

const container = document.getElementById("root");

/**
 * CRITICAL: HARD DOM RESET BEFORE REACT BOOT
 * -----------------------------------------
 * Prevents browser from reusing previous frame DOM (FT_MINUS_ONE flash).
 */
if (container) {
  container.innerHTML = '';
  console.warn('[ROOT_DOM_CLEARED_BEFORE_BOOT]');
}

if (!container) throw new Error("Failed to find the root element");
const root = createRoot(container);

// --- BASIC INTL CONFIG ---
const messages = {}; // No translations yet
const defaultLocale = 'en';

// Check if we are in the Playwright E2E test environment
const isE2ETest = import.meta.env.MODE === 'e2e';

/**
 * WMS SERVICE WORKER (WM-24)
 * --------------------------
 * Registers sw.js for Background Sync (offline pick scan queue).
 * Skipped in E2E test mode — SW interferes with Playwright request interception.
 */
if ('serviceWorker' in navigator && !isE2ETest && !phonePage) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.warn('[SW] Registration failed:', err);
    });
  });
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: true,
      // Disable retries in E2E tests for faster, more predictable failure
      retry: isE2ETest ? false : 3,
    },
  },
});

root.render(phonePage ? <PhoneApp /> : (
  <PostHogProvider client={posthog}>
      {/* 2. ConfigProvider (Berry Theme) */}
      <ConfigProvider>
        {/* 3. React Query (Data Fetching) */}
        <QueryClientProvider client={queryClient}>
            <UserProvider>
            {/* 5. React Router */}
            <BrowserRouter>
              {/* PH-02: fires $pageview on every route change — must be inside BrowserRouter */}
              <PostHogPageView />
              <GoogleAnalyticsPageView />
              <AnalyticsConsentBanner />
              {/* 6. IntlProvider (Localization) */}
              <IntlProvider
                locale={defaultLocale}
                defaultLocale={defaultLocale}
                messages={messages}
                onError={(err) => {
                  if (err.code === 'MISSING_TRANSLATION') {
                    return; // Suppress missing translation warnings
                  }
                  console.error(err);
                }}
              >
                {/* The App itself */}
                <App />

              </IntlProvider>
            </BrowserRouter>
           </UserProvider>
          
        </QueryClientProvider>
      </ConfigProvider>
    </PostHogProvider>
));

(window as any)._lasyncroHost = {
  addNavItem: (n: any) => console.debug('[lasyncro-host] addNavItem', n),
  addRoute: (r: any) => console.debug('[lasyncro-host] addRoute', r),
  // ...other host functions modules expect
};

if (!phonePage) {
  bootstrapNavGroups();

  loadAllModules()
    .then((loaded) => {
      /* console.info('[lasyncro] loaded modules:', Object.keys(loaded)); */
    })
    .catch((err) => {
      /* console.error('[lasyncro] failed to load modules', err); */
    });
}
