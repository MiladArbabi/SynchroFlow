// MAP-05 P6-C C4: Cmd (macOS) or Ctrl (Windows, Linux) + Shift shortcuts of the app shell.
import { useEffect, useRef } from 'react';
import { useMediaQuery } from '@mui/material';

export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } })
    .userAgentData?.platform ?? navigator.platform ?? '';
  return /mac|iphone|ipad|ipod/i.test(platform);
}

export function shortcutHint(key: string): string {
  return isMacPlatform() ? `\u2318\u21e7${key.toUpperCase()}` : `Ctrl+Shift+${key.toUpperCase()}`;
}

/** Tooltip text with the keys, without them on touch-only devices. */
export function useShortcutTitle(label: string, key: string): string {
  const touchOnly = useMediaQuery('(hover: none) and (pointer: coarse)');
  return touchOnly ? label : `${label} (${shortcutHint(key)})`;
}

const TYPING = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

/** Stands down while typing, scanning (`suspended`), on key repeat and behind a modal other than `ownModalId`. */
export function useShellShortcut(key: string, handler: () => void, suspended: boolean, ownModalId?: string): void {
  const state = useRef({ handler, suspended });
  state.current = { handler, suspended };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== key || !event.shiftKey || event.altKey) return;
      const mac = isMacPlatform();
      if (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) return;
      if (event.repeat || state.current.suspended) return;
      if (event.target instanceof Element && event.target.closest(TYPING)) return;
      if (Array.from(document.querySelectorAll('[aria-modal="true"]')).some((modal) => !ownModalId || modal.id !== ownModalId)) return;
      event.preventDefault();
      state.current.handler();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [key, ownModalId]);
}
