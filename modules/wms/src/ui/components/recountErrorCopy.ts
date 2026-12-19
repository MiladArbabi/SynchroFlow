// modules/wms/src/ui/components/recountErrorCopy.ts
//
// SF-SCAN-ACT-01 RC04-A — contextual copy for recount refusals (F14).
// Matched on the stable `code` the recount API returns, never on the
// engineering message. Unknown codes fall back to the caller's context copy;
// a bracketed engineering message ("[RECOUNT_…] …") is never shown.

export const RECOUNT_ERROR_COPY: Record<string, string> = {
  RECOUNT_OWNERSHIP_CHANGED: 'This count was reassigned. Your session is no longer active.',
  RECOUNT_LINE_ALREADY_RESOLVED: 'This item was already counted.',
  RECOUNT_TASK_NOT_CLAIMABLE: 'Someone else already started this count.',
  RECOUNT_TASK_NOT_COUNTABLE: 'This count is no longer open for counting.',
  RECOUNT_TASK_NOT_CLOSABLE: 'This count can’t be finished right now. Refresh and try again.',
  RECOUNT_LINES_UNRESOLVED: 'Count or skip every item before finishing.',
  RECOUNT_TASK_NOT_IN_REVIEW: 'This count is no longer waiting for review.',
  RECOUNT_TASK_NOT_COMMITTABLE: 'This count is no longer waiting for review.',
  RECOUNT_REASON_REQUIRED: 'Choose a reason first.',
  RECOUNT_NOT_FOUND: 'This count no longer exists.',
  RECOUNT_LOCATION_PROTECTED: 'Stock in a Problem Bin or quarantine can’t be corrected here. Send it to Problem Center.',
  RECOUNT_LOCATION_INELIGIBLE: 'This location is no longer active.',
  PROBLEM_BIN_NOT_CONFIGURED: 'Set up a Problem Bin before sending items to Problem Center.',
  RECOUNT_LINE_SUPERSEDED: 'This item was recounted. Review the newer count.',
  RECOUNT_LINE_ESCALATED: 'This item is already with Problem Center.',
  RECOUNT_LINE_NO_DISCREPANCY: 'This item matched. Nothing to decide.',
  RECOUNT_COUNT_CONTESTED: 'Stock moved while this was counted. Recount it or send it to Problem Center.',
  RECOUNT_SKIPPED_LINE_NOT_ESCALATABLE: 'A skipped item has no count to investigate. Recount it or record why it was skipped.',
  RECOUNT_ESCALATION_NOTHING_TO_INVESTIGATE: 'Nothing was counted here, so there is nothing to investigate. Recount it.',
  RECOUNT_EXACT_UNIT_INVESTIGATION_REQUIRED: 'These items have unit labels. Send the difference to Problem Center to check each unit.',
  RECOUNT_REPRESENTATION_UNCERTAIN: 'Labelled and unlabelled stock may be mixed here. Send it to Problem Center.',
  RECOUNT_AGGREGATE_UNVERIFIED: 'This count can’t confirm unlabelled stock. Send it to Problem Center.',
  RECOUNT_REVIEW_INCOMPLETE: 'Decide every highlighted item before applying corrections.',
  OPENING_CORRECTION_SETTLEMENT_REQUIRED: 'Opening count corrections are finished from the counting screen. Choose Count again.',
  RECOUNT_COMMIT_REFUSED: 'Some items can’t be corrected yet. Review the highlighted items.',
  RECOUNT_CUSTODY_ACTIVE_STOW: 'Put-away is still open for this product. Finish it, then apply.',
  RECOUNT_CUSTODY_ACTIVE_PICK: 'Orders are reserved from this bin. Finish picking, then apply.',
  RECOUNT_CUSTODY_ACTIVE_PROBLEM: 'Problem Center is already handling this product.',
  RECOUNT_CUSTODY_BUSY: 'This stock is being changed right now. Try again in a moment.',
  RECOUNT_COMPETING_CORRECTION: 'Another count already corrected this bin. Recount it.',
};

type ApiError = { response?: { status?: number; data?: { error?: string; code?: string; lines?: { recount_line_id: string; code: string }[] } } };

export function recountErrorCode(error: unknown): string | null {
  return (error as ApiError)?.response?.data?.code ?? null;
}

export function recountErrorLines(error: unknown): { recount_line_id: string; code: string }[] {
  return (error as ApiError)?.response?.data?.lines ?? [];
}

export function recountCopyForCode(code: string | null | undefined, fallback: string): string {
  return (code && RECOUNT_ERROR_COPY[code]) || fallback;
}

/** Contextual copy for any recount failure. Engineering prose never reaches the operator. */
export function recountErrorMessage(error: unknown, fallback: string): string {
  const code = recountErrorCode(error);
  if (code && RECOUNT_ERROR_COPY[code]) return RECOUNT_ERROR_COPY[code];
  const raw = (error as ApiError)?.response?.data?.error;
  if (raw && !/^\s*\[|RECOUNT_|failed:/.test(raw) && (error as ApiError)?.response?.status !== 500) return raw;
  return fallback;
}
