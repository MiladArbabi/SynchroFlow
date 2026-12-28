// D4 uses the original UTC cutoff string as the event's activation identity.
export function activeOverageCutoff(at: Date): string | null {
  const cutoff = process.env.BILLING_OVERAGE_CHARGE_START_AT;
  if (!cutoff || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(cutoff)) return null;
  const start = new Date(cutoff);
  if (!Number.isFinite(start.getTime()) || !(start <= at)) return null;
  // Reject dates that JavaScript silently rolls into the next month.
  return start.toISOString() === (cutoff.includes('.') ? cutoff : cutoff.replace(/Z$/, '.000Z')) ? cutoff : null;
}

// Final refusals remain unpublished for audit and are never retried.
export const BILLING_OVERAGE_REFUSALS = [
  'BILLING_OVERAGE_OUTSIDE_CHARGE_WINDOW',
  'BILLING_OVERAGE_PLAN_OR_CYCLE_CHANGED',
  'BILLING_OVERAGE_STRIPE_DELIVERY_DISABLED',
] as const;
