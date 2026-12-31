// Release D, D3 — what the plan lets the Suppliers workspace show and ask for.
// Delivery figures are purchasing.sourcing (the API blanks them without it);
// return rates are returns.analysis, and are not requested without it.
import type { SupplierReturnsState } from '@lasyncro/suppliers-portal';
import type { AccessDecision } from '@lasyncro/commercial-policy';
import { useCommercialAccess } from '../../runtime/commercialContext';
import { useReturnsCorrelation } from '../returns/useReturnsCorrelation';

const PLAN_NAMES: Record<string, string> = { starter: 'Basic', core: 'Core', growth: 'Growth', scale: 'Scale' };

const lockedMessage = (subject: string, decision: AccessDecision) => {
  const plan = 'requiredTier' in decision && decision.requiredTier ? PLAN_NAMES[decision.requiredTier] : null;
  return plan ? `${subject} included in the ${plan} plan.` : `${subject} not included in your plan.`;
};

export function useSupplierPerformance() {
  const { decide, isResolved } = useCommercialAccess();
  const delivery = decide('purchasing.sourcing');
  const analysis = decide('returns.analysis');
  const allowed = isResolved && analysis.allowed;
  const { data, isError } = useReturnsCorrelation(allowed);

  const supplierReturns: SupplierReturnsState = !isResolved ? { status: 'loading' }
    : !analysis.allowed ? { status: 'locked', message: lockedMessage('Return rates are', analysis) }
    : data ? { status: 'ready', batches: data.data, suppliers: data.suppliers ?? [] }
    : isError ? { status: 'error' } : { status: 'loading' };

  return {
    deliveryPending: !isResolved,
    deliveryLock: isResolved && !delivery.allowed
      ? lockedMessage('Delivery performance is', delivery) : undefined,
    supplierReturns,
  };
}
