/** Certified order-session wire contracts. Session ids are operator-bound server fences. */
export interface PackSession {
  id: string;
  generation: number;
  operator_id: number;
  custody_ack_required: boolean;
  pick_batch_id: string;
  lasyncro_order_id: string;
  status?: string;
}
export interface PackQueueOrder {
  pick_batch_id: string;
  lasyncro_order_id: string;
  external_order_id: string | null;
  external_order_name?: string | null;
  warehouse_status: string;
  pack_state: 'ready' | 'decision_required' | 'held';
  packable: boolean;
  session_state: 'available' | 'mine' | 'held_by_other' | 'takeover_eligible';
  session: (Omit<PackSession, 'id' | 'generation' | 'custody_ack_required'> & {
    id: string | null; generation: number | null; custody_ack_required?: boolean;
    idle_minutes: number; threshold_minutes: number; legacy?: boolean;
  }) | null;
}
const messages: Record<string, string> = {
  PACK_SESSION_REQUIRED: 'Start or resume this order before packing.',
  PACK_SESSION_SUPERSEDED: 'This session changed. Return to the Pack queue and resume the order.',
  PACK_SESSION_HELD_BY_OTHER: 'Another operator is currently packing this order.',
  PACK_CUSTODY_ACK_REQUIRED: 'Confirm physical custody before continuing.',
  PACK_ORDER_ALREADY_PACKED: 'Order already packed. Return to the Pack queue.',
  PACK_ORDER_NOT_STARTABLE: 'This order cannot be packed in its current state.',
  PACK_ORDER_NOT_AUTHORIZED: 'This order needs an owner decision before packing.',
  PACK_DECISION_LINE_NOT_IN_ORDER: 'This line is no longer part of this order. Refresh the order before requesting a decision.',
  PACK_RETRYABLE_CONFLICT: 'Pack work changed. Refresh the order and check its progress before scanning again.',
  PACK_BATCH_CLAIM_RETIRED: 'Pack is started per order. Choose an order from the Pack queue.',
};
export function packErrorCode(err: unknown): string | undefined {
  const e = err as { response?: { data?: { code?: string; error?: string } }; code?: string };
  return e?.response?.data?.code ?? e?.response?.data?.error ?? e?.code;
}
export function packErrorMessage(err: unknown): string {
  const e = err as { response?: { data?: { message?: string }; status?: number }; message?: string };
  const code = packErrorCode(err);
  return (code === 'PACK_RETRYABLE_CONFLICT' ? messages[code] : e?.response?.data?.message) || (code && messages[code]) || (e?.response?.status === 410 ? messages.PACK_BATCH_CLAIM_RETIRED : undefined)
    || e?.response?.data?.message || e?.message || 'Pack could not be updated. Check the order before trying again.';
}
export const packNeedsRecovery = (err: unknown): boolean => {
  const e = err as { response?: unknown; code?: string; isAxiosError?: boolean };
  // No HTTP response means the server outcome is unknown: refresh, never replay. Axios always
  // sets a transport code (ERR_NETWORK, ECONNREFUSED, ECONNABORTED…), so `code` alone is not a server answer.
  if (!e?.response && (e?.isAxiosError === true || !e?.code)) return true;
  return [
  'PACK_SESSION_REQUIRED', 'PACK_SESSION_SUPERSEDED', 'PACK_SESSION_HELD_BY_OTHER',
  'PACK_CUSTODY_ACK_REQUIRED', 'PACK_ORDER_ALREADY_PACKED', 'PACK_ORDER_NOT_STARTABLE',
  'PACK_RETRYABLE_CONFLICT',
].includes(packErrorCode(err) ?? '');
};

export interface PackRegistrationRecovery {
  shop_id: number; operator_id: number; pick_batch_id: string; lasyncro_order_id: string;
  pack_session_id: string; session_generation: number; pack_verification_epoch: string | null;
  cycle_state: 'none' | 'open' | 'resolved'; exception_cycle_id: string | null;
  pack_gate: 'fresh_verification_allowed' | 'blocked' | 'unavailable';
  reports: Array<{ source_exception_id: string | null; lasyncro_line_item_id: string;
    exception_type: string | null; lasyncro_unit_id: string | null;
    registration_state: 'not_applicable' | 'not_registered' | 'registered' | 'registration_resolved' | 'evidence_conflict';
    receipt: { operation_id: string; problem_bin_location: string } | null }>;
  report_event?: { device_event_id: string; state: 'committed' | 'not_observed' };
}
export type ReadPackRecovery = (batch: string, order: string, session: string, event?: string) => Promise<PackRegistrationRecovery>;
