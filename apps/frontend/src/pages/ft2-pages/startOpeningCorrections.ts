/**
 * GH-1372 consolidation — start a correction for several opening bins.
 *
 * Orchestration only: every create is the existing idempotent supplement
 * authority, so a retry (after a partial failure or a lost response) replays
 * the same open task and never duplicates one. Ownership is read back from the
 * server and never changed here; typed server refusals are surfaced verbatim.
 * The URL scope this feeds is navigation context, never authorization.
 */
export type SupplementTask = {
  recount_task_id: string;
  location_code: string;
  status: string;
  assigned_to: number | null;
  claimed_by: number | null;
  replayed?: boolean;
};

export type CorrectionFailure = {
  locationCode: string;
  kind: 'refused' | 'ownership' | 'review' | 'unconfirmed';
  message: string;
};

export type StartCorrectionsOutcome = {
  started: SupplementTask[];
  failures: CorrectionFailure[];
  /** Present only when every selected bin is ready for this user to count. */
  enter: { firstTaskId: string; locationCodes: string[] } | null;
};

export type CreateSupplement = (locationCode: string, assignedTo: number) => Promise<SupplementTask>;

type ErrorShape = { response?: { data?: { code?: unknown; error?: unknown } } };

export async function startOpeningCorrections(input: {
  locationCodes: string[];
  currentUserId: number | null | undefined;
  create: CreateSupplement;
}): Promise<StartCorrectionsOutcome> {
  const { currentUserId, create } = input;
  const locationCodes = [...new Set(input.locationCodes.map((code) => String(code).trim()).filter(Boolean))];
  const started: SupplementTask[] = [];
  const failures: CorrectionFailure[] = [];

  if (typeof currentUserId !== 'number' || currentUserId <= 0) {
    return {
      started,
      enter: null,
      failures: locationCodes.map((locationCode) => ({
        locationCode,
        kind: 'refused',
        message: 'Your account could not be identified. Sign in again, then retry.',
      })),
    };
  }

  for (const locationCode of locationCodes) {
    let task: SupplementTask;
    try {
      task = await create(locationCode, currentUserId);
    } catch (err) {
      const data = (err as ErrorShape)?.response?.data;
      if (data && typeof data.error === 'string' && data.error) {
        failures.push({ locationCode, kind: 'refused', message: data.error });
      } else {
        failures.push({
          locationCode,
          kind: 'unconfirmed',
          message: 'The server did not confirm this bin. Retry; a retry never creates a second correction.',
        });
      }
      continue;
    }

    const heldByOther = task.claimed_by !== null && task.claimed_by !== currentUserId;
    const assignedToOther = task.assigned_to !== null && task.assigned_to !== currentUserId;
    if (heldByOther || assignedToOther) {
      failures.push({
        locationCode,
        kind: 'ownership',
        message: 'already has an open correction held by another operator. An owner or admin can reassign it, or it can be finished, then retry.',
      });
      continue;
    }
    const usable = task.status === 'dispatched'
      || ((task.status === 'claimed' || task.status === 'counting') && task.claimed_by === currentUserId);
    if (!usable) {
      failures.push({
        locationCode,
        kind: 'review',
        message: `has a correction that is ${task.status.replace(/_/g, ' ')} and needs review before it can be counted.`,
      });
      continue;
    }
    started.push(task);
  }

  return {
    started,
    failures,
    enter: failures.length === 0 && started.length > 0
      ? { firstTaskId: started[0].recount_task_id, locationCodes: started.map((task) => task.location_code) }
      : null,
  };
}

export function describeCorrectionFailures(outcome: StartCorrectionsOutcome, requested: number): string {
  const head = outcome.started.length > 0
    ? `${outcome.started.length} of ${requested} ${requested === 1 ? 'bin is' : 'bins are'} ready. `
    : '';
  const detail = outcome.failures
    .map((failure) => failure.kind === 'refused' || failure.kind === 'unconfirmed'
      ? `${failure.locationCode}: ${failure.message}`
      : `${failure.locationCode} ${failure.message}`)
    .join(' ');
  return `${head}${detail} Nothing was changed for the bins that are ready; retry to continue.`;
}
