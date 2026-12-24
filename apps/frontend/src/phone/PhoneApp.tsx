/**
 * GH-1392 — the phone app at /phone. It shares the theme and warehouse components with the computer app, and nothing
 * else: its own sign-in, cache and routes, and no analytics. The computer offers it only for the work in phoneWorkflows.ts.
 */
import { useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GlobalStyles } from '@mui/material';
import { ThemeMode } from 'config';
import { ConfigProvider } from '../contexts/ConfigContext';
import ThemeCustomization from '../themes';
import { MobileAppLayout } from './MobileAppLayout';
import { MobileFeedbackProvider } from './mobileFeedback';
import { PhoneAuthProvider, usePhone } from './PhoneAuthProvider';
import { ListState, PhoneHomePage, PhoneYouPage } from './PhoneHomePage';
import { PhoneScanInfoPage } from './PhoneScanInfoPage';
import { PhoneSessionEnded } from './PhoneSessionEnded';
import { PhoneNeedsCode, PhoneRefused, PhoneStartPage } from './PhoneStartPage';
import { PhoneTaskPage, type PhoneWorkflows } from './PhoneTaskPage';
import { PHONE_WORKFLOWS } from './phoneWorkflows';

/** Nothing moves when the worker has asked for less motion. */
const REDUCED_MOTION = { '@media (prefers-reduced-motion: reduce)': {
  '*, *::before, *::after': { animation: 'none !important', transition: 'none !important' },
} };

function PhoneScreens({ workflows }: { workflows: PhoneWorkflows }) {
  const { stage } = usePhone();
  switch (stage.at) {
    case 'checking': return <MobileAppLayout><ListState failed={false} what="" retry={() => undefined} /></MobileAppLayout>;
    case 'needs_code': return <PhoneNeedsCode />;
    case 'refused': return <PhoneRefused why={stage.why} />;
    case 'confirm': return <PhoneStartPage preview={stage.preview} needsPassword={stage.needsPassword} />;
    case 'over': return <PhoneSessionEnded reason={stage.reason} />;
    // The router starts with the session, so a new code never opens on the last session's page.
    case 'signed_in': return (
      <BrowserRouter basename="/phone">
        {stage.session.scope.type === 'task' ? <PhoneTaskPage session={stage.session} workflows={workflows} /> : (
          <Routes>
            <Route path="/" element={<PhoneHomePage session={stage.session} />} />
            <Route path="/scan-info" element={<PhoneScanInfoPage />} />
            <Route path="/you" element={<PhoneYouPage session={stage.session} />} />
            <Route path="/tasks/:type/:id" element={<PhoneTaskPage session={stage.session} workflows={workflows} />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        )}
      </BrowserRouter>
    );
  }
}

export default function PhoneApp({ workflows = PHONE_WORKFLOWS }: { workflows?: PhoneWorkflows }) {
  // The phone client decides what to repeat, and the app decides when to look again.
  const [queries] = useState(() => new QueryClient({ defaultOptions: { queries: {
    retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false, networkMode: 'always' } } }));
  // Lets the layout keep clear of the notch and home bar.
  useEffect(() => {
    document.querySelector('meta[name="viewport"]')?.setAttribute('content', 'width=device-width, initial-scale=1.0, viewport-fit=cover');
  }, []);
  return (
    <ConfigProvider>
      <ThemeCustomization modeStorageKey="lasyncro.phone.theme" defaultMode={ThemeMode.DARK}>
        <GlobalStyles styles={REDUCED_MOTION} />
        <QueryClientProvider client={queries}>
          <MobileFeedbackProvider>
            <PhoneAuthProvider>
              <PhoneScreens workflows={workflows} />
            </PhoneAuthProvider>
          </MobileFeedbackProvider>
        </QueryClientProvider>
      </ThemeCustomization>
    </ConfigProvider>
  );
}
