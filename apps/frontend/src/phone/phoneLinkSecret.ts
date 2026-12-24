/**
 * GH-1392 — the code in a phone link sits after "#". main.tsx imports this module first, so the code leaves the address
 * before analytics or anything else can read it. It is held in memory only.
 */
const PHONE_PATH = '/phone';
export const onPhonePage = (): boolean =>
  window.location.pathname === PHONE_PATH || window.location.pathname.startsWith(`${PHONE_PATH}/`);

let code: string | null = null;
let onNewCode: (() => void) | null = null;

export function capturePhoneCode(): void {
  if (!onPhonePage() || !window.location.hash) return;
  const found = window.location.hash.slice(1);
  window.history.replaceState(null, '', PHONE_PATH);
  code = found || null;
  if (code) onNewCode?.();
}

/** Hands the code over once. */
export function takePhoneCode(): string | null {
  const taken = code;
  code = null;
  return taken;
}

/** A code opened in a tab that already runs the app changes only the "#" part, so the page does not reload. */
export function whenPhoneCodeArrives(listener: () => void): () => void {
  onNewCode = listener;
  return () => { onNewCode = null; };
}

capturePhoneCode();
window.addEventListener('hashchange', capturePhoneCode);
