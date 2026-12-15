// L1.3 FS-D28 — the Free Scan owner's context, kept dependency-light so
// triggers, Warehouse pages and handoff destinations can read it without
// importing the host's surfaces.
import { createContext, useContext } from 'react';
import type { FreeScanOperationalAuthorities } from './useFreeScanOperationalAuthorities';

export type FreeScanExecutionKind = 'free_stow' | 'problem_bin';

export interface FreeScanExecutionContextValue {
  authorities: FreeScanOperationalAuthorities;
  /** Owner identity; the session generation is always read live. */
  identity: { shopId: unknown; userId: unknown };
  /** Any Free Scan surface or execution is open (FS-D47). */
  active: boolean;
  /** An operational execution owns the scanner. */
  executionActive: boolean;
  /** FS-D47: any Free Scan surface (entry modal or execution) owns the scanner. */
  scannerOwned: boolean;
  /** 2C FS-D48: current shell pathname, so origin screens stay router-agnostic. */
  pathname: string;
  /** Trigger state for the global entry. */
  triggerDisabled: boolean;
  openLauncher: () => void;
  start: (kind: FreeScanExecutionKind) => void;
  /** Warehouse pages that show Free Scan availability need readiness probing. */
  registerConsumer: () => () => void;
}

export const FreeScanExecutionContext = createContext<FreeScanExecutionContextValue | null>(null);

export function useFreeScanExecution(): FreeScanExecutionContextValue | null {
  return useContext(FreeScanExecutionContext);
}
