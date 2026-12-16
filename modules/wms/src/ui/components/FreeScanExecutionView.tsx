// L1.3 FS-D03/D04/D18/D41 — the single Free Scan execution surface. It
// renders the canonical operational components (unchanged) as one modal over
// the originating screen; the screen underneath stays mounted. It owns no
// operational state: adapters and the instance identity come from the host.
import { useState, type ReactElement } from 'react';
import { Dialog } from '@mui/material';
import type { WarehouseZone } from '@lasyncro/shared/ui';
import FreeStowSessionPage from '../pages/FreeStowSessionPage.js';
import ReturnSessionPage, { type ReturnSessionPageProps } from '../pages/ReturnSessionPage.js';
import ProblemBinPresenceFlow, { type PhysicalPresenceAdapter } from './ProblemBinPresenceFlow.js';
import ProblemBinScanFlow from './ProblemBinScanFlow.js';
import type { FreeStowRecovery } from '../freeStowPendingRecovery.js';
import type { ProblemBinRecovery } from '../problemBinPendingRecovery.js';
import type { ProblemBinQuarantineResult } from '../pages/WmsModuleFT2.js';

export type FreeScanExecution =
  | { id: string; kind: 'free_stow' }
  | { id: string; kind: 'problem_bin' }
  | { id: string; kind: 'return'; returnJobId: string };

export interface FreeScanExecutionViewProps {
  execution: FreeScanExecution;
  /** Bound to execution.id by the host; a superseded instance is ignored there. */
  onExit: (id: string) => void;
  suspended?: boolean;
  floorZones?: WarehouseZone[];
  freeStowRecovery?: FreeStowRecovery;
  problemBinRecovery?: ProblemBinRecovery;
  physicalPresence?: PhysicalPresenceAdapter;
  onResolveProblemBin?: (scan: string) => Promise<{ location_code: string }>;
  returnIntake?: Omit<ReturnSessionPageProps, 'returnJobId' | 'onComplete'>;
}

const TITLES: Record<FreeScanExecution['kind'], string> = {
  free_stow: 'Free Stow',
  problem_bin: 'Register into Problem Bin',
  return: 'Return intake',
};

function ProblemBin({ props }: { props: FreeScanExecutionViewProps }) {
  const { execution, onExit, suspended, floorZones, problemBinRecovery, physicalPresence, onResolveProblemBin } = props;
  // A legacy pending registration keeps its outcome recovery (as before).
  const [legacyPending] = useState(() => {
    try { return Boolean(problemBinRecovery?.read()); } catch { return true; }
  });
  if (physicalPresence && !legacyPending) {
    return <ProblemBinPresenceFlow key={physicalPresence.session} adapter={physicalPresence}
      disabled={Boolean(suspended)} onExit={() => onExit(execution.id)} />;
  }
  if (onResolveProblemBin && problemBinRecovery) {
    return <ProblemBinScanFlow<ProblemBinQuarantineResult> onResolveBin={onResolveProblemBin} recovery={problemBinRecovery}
      disabled={suspended} floorZones={floorZones} onQuarantine={async () => { throw new Error('Use registration recovery.'); }}
      onExit={() => onExit(execution.id)} exitLabel="Exit Problem Bin" />;
  }
  return null;
}

export default function FreeScanExecutionView(props: FreeScanExecutionViewProps) {
  const { execution, onExit, suspended, floorZones, freeStowRecovery, returnIntake } = props;
  let body: ReactElement | null = null;
  if (execution.kind === 'free_stow' && freeStowRecovery) {
    body = <FreeStowSessionPage key={execution.id} recovery={freeStowRecovery} onExit={() => onExit(execution.id)}
      suspended={suspended} floorZones={floorZones} />;
  } else if (execution.kind === 'problem_bin') {
    body = <ProblemBin key={execution.id} props={props} />;
  } else if (execution.kind === 'return' && returnIntake) {
    body = <ReturnSessionPage key={execution.id} returnJobId={execution.returnJobId} {...returnIntake}
      onExit={() => onExit(execution.id)}
      onComplete={() => onExit(execution.id)} />;
  }
  if (!body) return null;
  // Keyed by instance (FS-D45): a reopened workflow never inherits state.
  // Escape and backdrop never close an operation: exit follows each
  // workflow's own canonical safeguards (FS-D24/D34).
  return (
    <Dialog open fullScreen disableEscapeKeyDown
      PaperProps={{
        'aria-label': TITLES[execution.kind],
        // FS-D47: an execution is modal, so every launcher refuses to stack.
        'aria-modal': true,
        'data-free-scan-execution': execution.kind,
        sx: { bgcolor: 'var(--bg)' },
      } as Record<string, unknown>}>
      {body}
    </Dialog>
  );
}
