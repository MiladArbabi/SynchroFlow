/** Only the additive loss guard's exact PostgreSQL refusal is definitive. */
export function lossDecisionErrorResponse(error: unknown): {
  error: 'ACTION_FORBIDDEN'; code: 'ACTION_FORBIDDEN'; action: 'wms:problem:resolve';
} | null {
  const e = error as { code?: unknown; message?: unknown; constraint?: unknown } | null;
  if (e?.code !== 'P0001' || (typeof e.message !== 'string' || !/(?:^| - )PROBLEM_CENTER_LOSS_MANAGEMENT_REQUIRED$/.test(e.message))
    || e.constraint !== 'problem_center_loss_management_required') return null;
  return { error: 'ACTION_FORBIDDEN', code: 'ACTION_FORBIDDEN', action: 'wms:problem:resolve' };
}
