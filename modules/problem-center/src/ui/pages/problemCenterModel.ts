// modules/problem-center/src/ui/pages/problemCenterModel.ts
//
// PROBLEM CENTER V2 (S4-5 I5) — pure queue model.
//
// Derives each exception's operational state, urgency bucket and offered
// actions from the persisted projection (GET /wms/problem-center). Nothing
// here is authoritative: the resolve endpoint re-checks eligibility under its
// own locks and answers 409. The model only refuses to OFFER what the backend
// is known not to support, and never invents a state the rows do not prove.

import { orderReference } from '@lasyncro/shared';
export type ProblemTaskStatus = 'open' | 'investigating' | 'resolved' | 'discarded' | 'returned_to_supplier';
export type ProblemSource = 'pick' | 'pack' | 'stow' | 'receive' | 'returns' | 'reconciliation' | 'count';

export type ProblemTask = {
  problem_task_id: string;
  lasyncro_variant_id: string;
  exception_type: string;
  source: ProblemSource;
  quantity: number;
  prob_label: string | null;
  problem_bin_location: string | null;
  registered_problem_bin_location?: string | null;
  status: ProblemTaskStatus;
  created_at: string;
  variant_title?: string | null;
  sku?: string | null;
  // ── V2 projection (optional: older responses omit them) ──
  product_title?: string | null;
  lasyncro_unit_id?: string | null;
  assigned_operator_id?: number | null;
  resolution_action?: string | null;
  resolution_notes?: string | null;
  resolved_at?: string | null;
  /** Status of the count a recount transfer handed this problem to. */
  /** D4-B: the verified pick or receive exception this task belongs to. */
  source_exception_id?: string | null;
  pick_batch_id?: string | null;
  source_exception_key?: string | null;
  transfer_count_status?: string | null;
  unit_status?: string | null;
  unit_location_code?: string | null;
  receive_custody_verified?: boolean | null;
  /** The held unit's originating Receive job (unit → line → job). */
  receive_job_id?: string | null;
  receive_job_status?: string | null;
  recovery_stow_task_id?: string | null;
  recovery_stow_status?: 'pending' | 'in_progress' | 'completed' | null;
  recovery_stow_location_code?: string | null;
  recovery_stow_created_at?: string | null;
  // ── SAFETY-015 (optional: older responses omit them) ──
  /** The variant has a Shopify inventory item (variant half of recovery eligibility). */
  variant_sync_mapped?: boolean | null;
  /** The recovered credit's I4 Shopify sync row status, if one exists. */
  recovery_sync_status?: string | null;
  // ── D6 (optional: older responses omit them) ──
  /** The stock review behind this task, and the bins it names. */
  review_id?: string | null;
  review_bins?: string[] | null;
};

/**
 * SAFETY-015 shop-scoped recovery eligibility (GET /wms/problem-center
 * `recovery_sync`). Display only: the resolve endpoint re-checks under locks.
 */
export type RecoverySync = {
  available: boolean;
  reason: string | null;
};

/** Operator copy per refusal reason (receiveRecoverySyncEligibility.service). */
export function recoveryUnavailableText(reason: string | null | undefined): string {
  switch (reason) {
    case 'SHOPIFY_NOT_CONNECTED':
    case 'SHOPIFY_DISCONNECTED':
      return 'Reconnect Shopify to return this item to stock. It stays in the problem bin; you can still discard or write it off.';
    case 'VARIANT_NOT_MAPPED':
      return "This product isn't linked to a Shopify inventory item, so it can't be returned to stock yet. It stays in the problem bin.";
    default:
      return 'Return to stock is unavailable until Shopify inventory sync for recovered items is active. The item stays in the problem bin; you can keep investigating, or discard or write it off.';
  }
}

/** Why a held unit cannot be recovered right now, or null when it can. */
export function recoveryUnavailableReason(t: ProblemTask, sync: RecoverySync | null | undefined): string | null {
  if (!sync) return null;
  if (!sync.available) return sync.reason ?? 'SYNC_DISABLED';
  if (t.variant_sync_mapped === false) return 'VARIANT_NOT_MAPPED';
  return null;
}

/** I4 states in which Shopify has (or by cutover already had) the recovered unit. */
const SHOPIFY_SETTLED = ['succeeded', 'skipped_included'];

/** An existing pack decision request (GET /wms/pack/decision-requests). */
export type PackDecisionItem = {
  id: string;
  exception_type: string;
  order_ref: string;
  item_label: string;
  sku: string | null;
  batch_ref: string;
  raised_at: string;
};

/**
 * GH-1086: the pack decision copy is a protected product contract owned by the
 * host page (tests/contract/pack-decision-hold-semantics-1086). The module
 * renders it verbatim and never substitutes its own wording.
 */
export type PackDecisionCopy = {
  approveLabel: string;
  approveConfirm: (orderRef: string) => string;
  holdLabel: string;
  holdConfirm: (orderRef: string) => string;
};

// ── Pack exception cycles (SF-PACK-PROBLEM-CENTER-UNIFICATION-001) ─────────────

/** One affected order line of a Pack exception cycle (GET /wms/problem-center pack_cycles). */
export type PackCycleLine = {
  lasyncro_line_item_id: string;
  exception_type: string;
  product_title: string | null;
  variant_title: string | null;
  sku: string | null;
  quantity: number;
  source_exception_ids?: string[];
  problem_task_ids?: string[];
  /** The exact LSUs reported defective on this line. */
  defect_units?: string[];
  replacement_required?: number;
  replacement_acquired?: number;
};

export type PackCycleRegistration = {
  registration_id: string;
  lasyncro_unit_id: string;
  problem_bin_location: string;
  lasyncro_line_item_id?: string | null;
};

/**
 * An outstanding Pack exception cycle: one canonical queue entry. Display only —
 * the host's Resolve / Confirm and Replacement Finder stay authoritative.
 */
export type PackCycle = {
  exception_cycle_id: string;
  lasyncro_order_id: string;
  external_order_id: string | null;
  external_order_name?: string | null;
  pick_batch_id: string;
  raised_at: string;
  cancelled?: boolean;
  /** Problem tasks owned by this cycle; only these are folded into the entry. */
  claimed_problem_task_ids?: string[];
  outbound_registrations?: PackCycleRegistration[];
  recount_candidates?: { source_exception_id: string; recount_line_id: string; recount_task_id: string; location_code: string; variance: number; counted_at: string }[];
  lines: PackCycleLine[];
  /** Host-held receipt: Confirm succeeded and the cycle left the projection. */
  resolved_locally?: boolean;
};

// ── Shipping exceptions (SF-SHIP-S6) ──────────────────────────────────────────

/**
 * One shipping exception from the EXISTING endpoint
 * GET /wms/problem-center/shipping. The list is derived server-side from
 * current state, so an entry disappears by itself once its condition is gone —
 * there is no shipping lifecycle to track here and nothing is ever assigned.
 */
export type ShippingProblem = {
  kind: 'writeback_uncertain' | 'shopify_not_fulfilled' | 'handover_ambiguous' | 'carrier_attention';
  severity?: 'warning' | 'error';
  lasyncro_order_id: string;
  external_order_id: string | null;
  external_order_name?: string | null;
  attempt_id?: string;
  exception_keys?: string[];
  parcel_ids?: string[];
  since: string;
  title: string;
  message: string;
  actions: Array<'authorize_resend' | 'reconcile' | 'acknowledge' | 'handover' | 'outbound'>;
};

export const shippingOrderLabel = (p: Pick<ShippingProblem, 'external_order_id' | 'external_order_name' | 'lasyncro_order_id'>) =>
  `Order ${orderReference(p.external_order_name, p.external_order_id, p.lasyncro_order_id)}`;

/** Short problem type per shipping condition — the server's own title stays the detail copy. */
export const SHIPPING_TYPE_LABEL: Record<ShippingProblem['kind'], string> = {
  writeback_uncertain: 'Shopify outcome unknown',
  shopify_not_fulfilled: 'Not fulfilled in Shopify',
  handover_ambiguous: 'Unmatched carrier pickup',
  carrier_attention: 'Shipment needs attention',
};

export const packOrderRef = (c: Pick<PackCycle, 'external_order_id' | 'external_order_name' | 'lasyncro_order_id'>) =>
  orderReference(c.external_order_name, c.external_order_id, c.lasyncro_order_id);

/** Product name with a meaningful variant ("Default Title" is not one). */
export function lineName(l: Pick<PackCycleLine, 'product_title' | 'variant_title' | 'sku'>): string {
  const variant = l.variant_title && l.variant_title !== 'Default Title' ? l.variant_title : null;
  if (l.product_title && variant) return `${l.product_title} — ${variant}`;
  return l.product_title ?? variant ?? l.sku ?? 'Item';
}

export const PACK_PROBLEM_LABEL: Record<string, string> = {
  item_missing: 'Missing item', short_pick: 'Missing item',
  product_defect: 'Damaged product', packaging_defect: 'Damaged packaging',
};

/** The single next step for a cycle, from projected facts only. */
export function packCycleNext(c: PackCycle): string {
  if (c.resolved_locally) return 'Resolved · back in the Pack queue';
  if (c.cancelled) return 'Next: recover the set-aside item';
  if ((c.outbound_registrations ?? []).length > 0) return 'Next: check the item’s condition';
  const short = c.lines.some((l) => (l.replacement_acquired ?? 0) < (l.replacement_required ?? 0));
  return short ? 'Next: find the item or a replacement' : 'Next: check and resolve';
}

export type OperationalState =
  | 'pack_blocked'
  | 'order_cancelled'
  | 'needs_decision'
  | 'awaiting_pack_decision'
  | 'awaiting_stow'
  | 'awaiting_receive_close'
  | 'stow_in_progress'
  | 'needs_investigation'
  | 'investigating'
  | 'transferred'
  | 'recovered'
  | 'resolved';

export type Bucket = 'decision' | 'awaiting' | 'progress' | 'resolved';

export const BUCKET_OF: Record<OperationalState, Bucket> = {
  pack_blocked: 'decision',
  order_cancelled: 'decision',
  needs_decision: 'decision',
  awaiting_pack_decision: 'decision',
  awaiting_stow: 'awaiting',
  awaiting_receive_close: 'awaiting',
  needs_investigation: 'awaiting',
  stow_in_progress: 'progress',
  investigating: 'progress',
  transferred: 'awaiting',
  recovered: 'resolved',
  resolved: 'resolved',
};

export const STATE_LABEL: Record<OperationalState, string> = {
  pack_blocked: 'Pack blocked',
  order_cancelled: 'Order cancelled',
  needs_decision: 'Needs decision',
  awaiting_pack_decision: 'Awaiting pack decision',
  awaiting_stow: 'Awaiting Stow',
  awaiting_receive_close: 'Awaiting Receive close',
  stow_in_progress: 'Stow in progress',
  needs_investigation: 'Needs investigation',
  investigating: 'Investigating',
  transferred: 'Transferred to count',
  recovered: 'Recovered',
  resolved: 'Completed',
};

const BUCKET_ORDER: Record<Bucket, number> = { decision: 0, awaiting: 1, progress: 2, resolved: 3 };

export type StageKey = 'receive' | 'stow' | 'pick' | 'pack' | 'shipping' | 'returns' | 'inventory';

export const STAGES: { key: StageKey; label: string }[] = [
  { key: 'receive', label: 'Receive' },
  { key: 'stow', label: 'Stow' },
  { key: 'pick', label: 'Pick' },
  { key: 'pack', label: 'Pack' },
  { key: 'shipping', label: 'Shipping' },
  { key: 'returns', label: 'Returns' },
  { key: 'inventory', label: 'Inventory' },
];

const STAGE_OF_SOURCE: Record<string, StageKey> = {
  receive: 'receive',
  stow: 'stow',
  pick: 'pick',
  pack: 'pack',
  returns: 'returns',
  count: 'inventory',
  reconciliation: 'inventory',
};

export const EXCEPTION_TYPE_LABELS: Record<string, string> = {
  item_missing: 'Item missing',
  missing_item: 'Item missing',
  short_pick: 'Short pick',
  product_defect: 'Product defect',
  packaging_defect: 'Packaging defect',
  order_cancelled: 'Order cancelled',
  order_amended: 'Cancelled items',
  wrong_item: 'Wrong item',
  stow_failure: 'Stow failure',
  receive_rejection: 'Receive rejection',
  defect: 'Defect',
  packaging_damage: 'Packaging damage',
  bin_over_capacity: 'Bin over capacity',
  repackaging_required: 'Repackaging required',
  return_shortfall: 'Return shortfall',
  recount_variance: 'Recount variance',
  fulfillment_after_stock_count: 'Shipped, counted since',
  fulfillment_location_ambiguous: 'Shipped, bin unclear',
  fulfillment_location_not_found: 'Shipped, no bin found',
  fulfillment_partial_allocation: 'Partly shipped, bin unclear',
  fulfillment_cancelled_after_removal: 'Shipment cancelled',
  refulfilled_after_reconciliation: 'Shipped again',
  fulfillment_overfulfilled: 'Shipped more than ordered',
};

export const typeLabel = (t: string): string =>
  EXCEPTION_TYPE_LABELS[t] ?? t.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

// ── Actions ─────────────────────────────────────────────────────────────────

export type ResolutionAction = 'start_shortage_recovery' | 're_stow' | 'find_replacement' | 'discard' | 'write_off' | 'quarantine';

export type ItemAction =
  | {
      kind: 'resolve';
      action: ResolutionAction;
      label: string;
      tone: 'primary' | 'secondary' | 'destructive';
      hint?: string;
      /** Destructive or irreversible: requires an explicit second confirmation. */
      confirm?: string;
      /** SAFETY-015: shown disabled with this reason; never submitted. */
      unavailable?: string;
    }
  | {
      kind: 'pack_decision';
      status: 'approved' | 'rejected';
      label: string;
      tone: 'primary' | 'secondary' | 'destructive';
      hint?: string;
      confirm: string;
    }
  | { kind: 'open_stow'; stowTaskId: string; label: string; tone: 'primary'; hint?: string }
  /** D6: start (or reopen) the count that settles a stock review. */
  | { kind: 'count_bins'; reviewId: string; label: string; tone: 'primary'; hint?: string }
  /**
   * SF-SHIP-S6: the EXISTING shipping writeback resolution endpoint
   * (POST /wms/orders/:id/shopify-writeback/:attemptId/resolve). No new engine.
   */
  | {
      kind: 'shipping_resolve';
      action: 'authorize_resend' | 'reconcile' | 'acknowledge';
      label: string;
      tone: 'primary' | 'secondary' | 'destructive';
      hint?: string;
      confirm?: string;
      /** Acknowledge records what the owner verified in Shopify — never blank. */
      noteRequired?: true;
      noteLabel?: string;
    }
  /** Navigation into the existing surface that resolves the condition. */
  | { kind: 'shipping_open'; target: 'handover' | 'outbound'; label: string; tone: 'primary' | 'secondary'; hint?: string };

/** I2 (receiveHeldResolution.service RECOVERABLE_HELD_EXCEPTION_TYPES). */
export const RECOVERABLE_HELD_TYPES = ['defect', 'packaging_damage'];

const OPEN_STATUSES: ProblemTaskStatus[] = ['open', 'investigating'];
const isOpen = (t: ProblemTask) => OPEN_STATUSES.includes(t.status);

/** A held Receive unit task — resolved only by the dedicated I2 service. */
export const isReceiveUnitTask = (t: ProblemTask) => t.source === 'receive' && !!t.lasyncro_unit_id;

const LIVE_STOW = ['pending', 'in_progress'];

/**
 * M1-CORRECT-006: the I2 service refuses every held-unit decision until the
 * unit's Receive job is closed (receive_not_closed). These are the job's
 * not-yet-closed states; 'closed' is the only state that allows a decision,
 * and anything else — absent, cancelled, unknown — fails closed.
 */
export const RECEIVE_JOB_OPEN_STATUSES = ['pending', 'in_progress', 'inspection', 'barcode_assignment', 'stow_ready'];
const receiveJobClosed = (t: ProblemTask) => t.receive_job_status === 'closed';
export const receiveJobOpen = (t: ProblemTask) => RECEIVE_JOB_OPEN_STATUSES.includes(t.receive_job_status ?? '');
const hasLiveRecoveryStow = (t: ProblemTask) =>
  !!t.recovery_stow_task_id && LIVE_STOW.includes(t.recovery_stow_status ?? '');

/**
 * GH-1238: generic (non-Receive-unit) resolution choices mirror the backend's
 * default-deny policy (apps/backend/src/services/wms/problemCenterResolutionPolicy.ts).
 * Ordered: the first is the primary action.
 */
export function genericResolutionActions(source: string, exceptionType: string): ResolutionAction[] {
  if (source === 'pick' && exceptionType === 'order_amended') {
    return ['re_stow'];
  }
  if (
    (source === 'pick' && exceptionType === 'order_cancelled') ||
    (source === 'returns' && exceptionType === 'repackaging_required')
  ) {
    return ['re_stow', 'quarantine', 'discard', 'write_off'];
  }
  // Ordinary Pick incidents: investigation only. Their units stay reserved at
  // the allocation location and no path settles that reservation yet
  // (GH-1240), so Write Off / Discard are not offered.
  if (
    (source === 'pick' && (exceptionType === 'item_missing' || exceptionType === 'short_pick')) ||
    ((source === 'pick' || source === 'pack') && (exceptionType === 'wrong_item' || exceptionType === 'missing_item'))
  ) {
    return ['find_replacement'];
  }
  return [];
}

/**
 * Receive held-unit decisions offered only when the persisted facts the I2
 * service re-checks are all visible: unit still held, custody verified in the
 * problem bin, a recoverable classification and no live recovery Stow.
 */
export function receiveUnitActions(t: ProblemTask): ResolutionAction[] {
  if (!isReceiveUnitTask(t) || !isOpen(t) || hasLiveRecoveryStow(t)) return [];
  if (t.recovery_stow_status === 'completed') return [];
  if (!receiveJobClosed(t)) return [];
  if (t.unit_status !== 'held' || t.receive_custody_verified !== true) return [];
  if (!RECOVERABLE_HELD_TYPES.includes(t.exception_type)) return [];
  return ['re_stow', 'discard', 'write_off'];
}

function resolveActionSpec(
  t: ProblemTask,
  action: ResolutionAction,
  index: number,
  recoverySync?: RecoverySync | null
): ItemAction {
  const qty = t.quantity;
  const units = `${qty} unit${qty === 1 ? '' : 's'}`;
  if (isReceiveUnitTask(t)) {
    if (action === 're_stow') {
      const blocked = recoveryUnavailableReason(t, recoverySync);
      return {
        kind: 'resolve', action, tone: 'primary', label: 'Approve recovery',
        hint: 'Creates one recovery Stow task. Inventory is not credited until an operator scans this exact unit into a storage bin.',
        ...(blocked ? { unavailable: recoveryUnavailableText(blocked) } : {}),
      };
    }
    if (action === 'discard') {
      return {
        kind: 'resolve', action, tone: 'secondary', label: 'Discard',
        confirm: 'Discard this unit? It leaves the problem bin and is never added to inventory.',
      };
    }
    return {
      kind: 'resolve', action: 'write_off', tone: 'destructive', label: 'Write off',
      confirm: 'Write off this unit? It is recorded as a loss and is never added to inventory.',
    };
  }
  const tone: ItemAction['tone'] = index === 0 ? 'primary' : action === 'write_off' ? 'destructive' : 'secondary';
  switch (action) {
    case 're_stow':
      return { kind: 'resolve', action, tone, label: 'Re-stow', hint: 'The unit is sellable — creates a recovery Stow task to place it in a bin.' };
    case 'start_shortage_recovery':
      return { kind: 'resolve', action, tone, label: 'Find replacement', hint: 'Locate and collect the missing items or replacements for this order.' };
    case 'find_replacement':
      return { kind: 'resolve', action, tone, label: 'Find replacement', hint: 'Look for the same SKU at another bin. The exception stays open for investigation.' };
    case 'quarantine':
      return { kind: 'resolve', action, tone, label: 'Quarantine', confirm: `Quarantine ${units}? They are held in the problem bin as problem-bin stock.` };
    case 'discard':
      return { kind: 'resolve', action, tone, label: 'Discard', confirm: `Discard ${units}? They are damaged beyond use and disposed of.` };
    case 'write_off':
      return { kind: 'resolve', action, tone, label: 'Write off', confirm: `Write off ${units}? They are unaccounted for and recorded as a loss.` };
  }
}

// ── Queue items ─────────────────────────────────────────────────────────────

export type InventoryNote = {
  text: string;
  tone: 'muted' | 'pending' | 'credited';
  /** Recovery track: approved → Stow scanned → inventory credited. */
  track?: { label: string; done: boolean }[];
};

export type QueueItem = {
  key: string;
  kind: 'task' | 'pack_decision' | 'pack_cycle' | 'shipping';
  task?: ProblemTask;
  decision?: PackDecisionItem;
  cycle?: PackCycle;
  shipping?: ShippingProblem;
  name: string;
  sku: string | null;
  stage: StageKey;
  stageLabel: string;
  type: string;
  /** Units affected. 0 for order-level exceptions that count no units (shipping). */
  qty: number;
  location: string | null;
  createdAt: string;
  state: OperationalState;
  bucket: Bucket;
  /** Management decisions (role-filtered) plus allowed navigation. */
  actions: ItemAction[];
  /** Management decisions exist but this role may not make them. */
  awaitingManager: boolean;
  next: string;
  mine: boolean;
  inventory: InventoryNote | null;
  searchText: string;
  /** D4-B: the separate obligations of one source exception, each with its own actions. */
  members?: QueueItem[];
};

function taskName(t: ProblemTask): string {
  const variant = t.variant_title && t.variant_title !== 'Default Title' ? t.variant_title : null;
  if (t.product_title && variant) return `${t.product_title} — ${variant}`;
  return t.product_title ?? variant ?? t.sku ?? `Variant ${t.lasyncro_variant_id.slice(0, 8).toUpperCase()}`;
}

function taskState(t: ProblemTask, offered: ResolutionAction[]): OperationalState {
  if (!isOpen(t)) {
    if (t.resolution_action === 'transfer_to_recount' && t.transfer_count_status !== 'committed') return 'transferred';
    return isReceiveUnitTask(t) && t.resolution_action === 're_stow' && t.recovery_stow_status === 'completed'
      ? 'recovered'
      : 'resolved';
  }
  if (isReceiveUnitTask(t) && hasLiveRecoveryStow(t)) {
    return t.recovery_stow_status === 'in_progress' ? 'stow_in_progress' : 'awaiting_stow';
  }
  if (isReceiveUnitTask(t) && receiveJobOpen(t)) return 'awaiting_receive_close';
  if (t.status === 'investigating') return 'investigating';
  return offered.length > 0 ? 'needs_decision' : 'needs_investigation';
}

function receiveInventory(t: ProblemTask, state: OperationalState): InventoryNote | null {
  if (!isReceiveUnitTask(t)) return null;
  const track = (approved: boolean, scanned: boolean) => [
    { label: 'Recovery approved', done: approved },
    { label: 'Stow scanned', done: scanned },
    { label: 'Inventory credited', done: scanned },
  ];
  if (state === 'recovered') {
    // SAFETY-015 / D1: the LaSyncro credit is final; Shopify is claimed only
    // when its I4 row proves it. No row = not yet discovered by I4.
    const where = t.recovery_stow_location_code ?? 'the Stow destination';
    const shopify = t.recovery_sync_status && SHOPIFY_SETTLED.includes(t.recovery_sync_status)
      ? ' · Shopify updated'
      : ' · Shopify update pending';
    return {
      text: `+1 credited at ${where}${shopify}`,
      tone: 'credited',
      track: track(true, true),
    };
  }
  if (state === 'awaiting_stow' || state === 'stow_in_progress') {
    return { text: 'Not credited — credits on the confirmed Stow scan', tone: 'pending', track: track(true, false) };
  }
  if (state === 'resolved') {
    if (t.resolution_action === 'discard') return { text: 'Discarded · never added to inventory', tone: 'muted' };
    if (t.resolution_action === 'write_off') return { text: 'Written off · never added to inventory', tone: 'muted' };
    return { text: 'Closed · no inventory credit recorded here', tone: 'muted' };
  }
  return { text: 'Held · not in inventory', tone: 'muted', track: track(false, false) };
}

/**
 * canResolve: ordinary Problem Center resolution (owner/admin or a granted operator).
 * canDecideLoss: owner/admin loss decisions (discard, write off). Omitted means
 * hidden (fail closed); the backend's 403 ACTION_FORBIDDEN stays authoritative.
 */
export type BuildOptions = { canStartShortageRecovery?: boolean; canResolve: boolean; canDecideLoss?: boolean; currentUserId?: number | null; recoverySync?: RecoverySync | null;
  /** SF-SHIP-S6: GET /wms/problem-center/shipping can_resolve (wms:writeback:resolve). */
  canResolveShipping?: boolean;
  /** D6: owner/admin may start the count that settles a stock review. */
  canCountReviews?: boolean };

/** Reviews a count of their bins settles. Overfulfilment is about the order, not the shelf. */
export const countableReview = (t: ProblemTask): boolean =>
  isOpen(t) && t.source === 'reconciliation' && Boolean(t.review_id) && (t.review_bins?.length ?? 0) > 0
  && t.exception_type !== 'fulfillment_overfulfilled';

/** A stock review of a product LaSyncro records nowhere: there is no bin to count yet. */
export const reviewWithoutBins = (t: ProblemTask): boolean =>
  isOpen(t) && t.source === 'reconciliation' && Boolean(t.review_id) && (t.review_bins?.length ?? 0) === 0
  && t.exception_type !== 'fulfillment_overfulfilled';

/** Loss decisions reserved to owner/admin. */
export const LOSS_DECISION_ACTIONS: readonly ResolutionAction[] = ['discard', 'write_off'];

export function taskToItem(t: ProblemTask, opts: BuildOptions): QueueItem {
  const offered = isReceiveUnitTask(t)
    ? receiveUnitActions(t)
    : isOpen(t)
      ? genericResolutionActions(t.source, t.exception_type)
      : [];
  const startShortage = opts.canStartShortageRecovery === true &&
    isOpen(t) && t.source === 'pick' &&
    ['item_missing', 'short_pick'].includes(t.exception_type);

  const countable = countableReview(t);
  const state = countable ? 'needs_decision' : taskState(t, offered);
  const stage = STAGE_OF_SOURCE[t.source] ?? 'inventory';
  // Ordinary resolution needs canResolve; a loss decision additionally needs canDecideLoss.
  const permitted = opts.canResolve
    ? offered.filter((a) => opts.canDecideLoss === true || !LOSS_DECISION_ACTIONS.includes(a))
    : [];
  const decisionActions = startShortage
    ? [resolveActionSpec(t, 'start_shortage_recovery', 0)]
    : permitted.map((a, i) => resolveActionSpec(t, a, i, opts.recoverySync));
  const actions: ItemAction[] = [...decisionActions];
  if ((state === 'awaiting_stow' || state === 'stow_in_progress') && t.recovery_stow_task_id) {
    actions.unshift({
      kind: 'open_stow',
      stowTaskId: t.recovery_stow_task_id,
      label: 'Open Stow task',
      tone: 'primary',
      hint: 'Scan an eligible storage bin, then this exact unit. A generic product barcode is not accepted.',
    });
  }
  if (countable && opts.canCountReviews === true) {
    actions.unshift({
      kind: 'count_bins',
      reviewId: t.review_id!,
      label: t.review_bins!.length === 1 ? 'Count this bin' : 'Count these bins',
      tone: 'primary',
      hint: `${t.review_bins!.join(', ')}. The finished count closes this problem.`,
    });
  }
  const awaitingManager = countable ? opts.canCountReviews !== true
    : !startShortage && offered.length > 0 && permitted.length === 0;
  const first = actions.find((a) => !(a.kind === 'resolve' && a.unavailable));
  const next =
    state === 'recovered' ? `Recovered at ${t.recovery_stow_location_code ?? 'storage'}`
      : state === 'resolved' ? resolutionLabel(t.resolution_action)
        : state === 'transferred' ? 'Waiting on the count'
        : state === 'awaiting_stow' ? 'Next: scan the exact unit into a storage bin'
          : state === 'stow_in_progress' ? 'Stow claimed by an operator'
            : state === 'awaiting_receive_close' ? 'Waiting for the Receive to close'
            : awaitingManager ? 'Waiting on owner/admin decision'
              : actions[0]?.kind === 'resolve' && actions[0].unavailable ? 'Return to stock unavailable · item stays held'
              : first ? `Next: ${first.label}`
                : state === 'investigating' ? 'Replacement search underway'
                  : 'No safe automatic resolution';
  const name = taskName(t);
  return {
    key: `task:${t.problem_task_id}`,
    kind: 'task',
    task: t,
    name,
    sku: t.sku ?? null,
    stage,
    stageLabel: STAGES.find((s) => s.key === stage)?.label ?? t.source,
    type: typeLabel(t.exception_type),
    qty: t.quantity,
    location: t.source === 'pick' &&
      ['item_missing', 'short_pick'].includes(t.exception_type)
      ? null
      : t.unit_location_code ?? t.problem_bin_location ?? null,
    createdAt: t.created_at,
    state,
    bucket: BUCKET_OF[state],
    actions,
    awaitingManager,
    next,
    mine: opts.currentUserId != null && t.assigned_operator_id === opts.currentUserId,
    inventory: receiveInventory(t, state),
    searchText: [
      name, t.sku, t.prob_label, t.problem_bin_location, t.unit_location_code, t.lasyncro_unit_id,
      t.recovery_stow_task_id, t.problem_task_id, typeLabel(t.exception_type), t.source,
    ].filter(Boolean).join(' ').toLowerCase(),
  };
}

export function resolutionLabel(action: string | null | undefined): string {
  switch (action) {
    case 'discard': return 'Discarded';
    case 'write_off': return 'Written off';
    case 'quarantine': return 'Quarantined';
    case 're_stow': return 'Re-stowed';
    case 'transfer_to_recount': return 'Closed by count';
    default: return 'Completed';
  }
}

export function decisionToItem(d: PackDecisionItem, opts: BuildOptions, copy?: PackDecisionCopy): QueueItem {
  // Without the host's contractual copy no decision is offered (fail closed).
  const actions: ItemAction[] = opts.canResolve && copy
    ? [
        {
          kind: 'pack_decision', status: 'approved', tone: 'primary', label: copy.approveLabel,
          confirm: copy.approveConfirm(d.order_ref),
        },
        {
          kind: 'pack_decision', status: 'rejected', tone: 'destructive', label: copy.holdLabel,
          confirm: copy.holdConfirm(d.order_ref),
        },
      ]
    : [];
  return {
    key: `pack:${d.id}`,
    kind: 'pack_decision',
    decision: d,
    name: d.item_label,
    sku: d.sku,
    stage: 'pack',
    stageLabel: 'Pack',
    type: typeLabel(d.exception_type),
    qty: 1,
    location: null,
    createdAt: d.raised_at,
    state: 'awaiting_pack_decision',
    bucket: 'decision',
    actions,
    awaitingManager: !opts.canResolve,
    next: actions.length > 0 ? `Next: ${copy!.approveLabel} or ${copy!.holdLabel.toLowerCase()}` : 'Waiting on owner/admin decision',
    mine: false,
    inventory: null,
    searchText: [d.item_label, d.sku, d.order_ref, d.batch_ref, typeLabel(d.exception_type)]
      .filter(Boolean).join(' ').toLowerCase(),
  };
}

/**
 * One queue entry per Pack exception cycle. It never carries generic actions:
 * the cycle is changed only through the host's Pack resolution journey (the
 * backend also refuses generic resolution of cycle-owned tasks).
 */
export function cycleToItem(c: PackCycle): QueueItem {
  const first = c.lines[0];
  const name = first ? lineName(first) : `Order ${packOrderRef(c)}`;
  const extra = c.lines.length > 1 ? ` +${c.lines.length - 1} more` : '';
  const types = [...new Set(c.lines.map((l) => PACK_PROBLEM_LABEL[l.exception_type] ?? typeLabel(l.exception_type)))];
  const qty = c.lines.reduce((n, l) => n + (l.replacement_required ?? 0), 0) || c.lines.length;
  const regs = c.outbound_registrations ?? [];
  const state: OperationalState = c.resolved_locally ? 'resolved' : c.cancelled ? 'order_cancelled' : 'pack_blocked';
  return {
    key: `pack-cycle:${c.exception_cycle_id}`,
    kind: 'pack_cycle',
    cycle: c,
    name: `${name}${extra}`,
    sku: first?.sku ?? null,
    stage: 'pack',
    stageLabel: 'Pack',
    type: types.length === 1 ? types[0] : 'Several problems',
    qty,
    location: regs[0]?.problem_bin_location ?? null,
    createdAt: c.raised_at,
    state,
    bucket: BUCKET_OF[state],
    actions: [],
    awaitingManager: false,
    next: packCycleNext(c),
    mine: false,
    inventory: null,
    searchText: [
      name, packOrderRef(c), c.external_order_id, c.external_order_name, ...c.lines.flatMap((l) => [lineName(l), l.sku, ...(l.defect_units ?? [])]),
      ...regs.flatMap((r) => [r.lasyncro_unit_id, r.problem_bin_location]), ...types, 'pack',
    ].filter(Boolean).join(' ').toLowerCase(),
  };
}

/**
 * One queue entry per shipping exception. Only the actions the endpoint itself
 * offered are built, and resolution goes to the existing writeback endpoint.
 * Shipping exceptions carry no assignment and no lifecycle of their own: the
 * state is derived from whether a decision is actually offered, using the
 * existing operational states only.
 */
export function shippingToItem(p: ShippingProblem, opts: Pick<BuildOptions, 'canResolve'>): QueueItem {
  const offered = new Set(p.actions);
  const actions: ItemAction[] = [];

  // reconcile / acknowledge are gated by the shipping endpoint's own
  // can_resolve (wms:writeback:resolve) — passed in as canResolve.
  if (opts.canResolve && offered.has('authorize_resend')) {
    actions.push({
      kind: 'shipping_resolve', action: 'authorize_resend', tone: 'primary', label: 'Authorize resend',
      confirm: 'Authorize one resend? Shopify is checked again first; the shipment is sent only if Shopify still shows no fulfillment.',
      noteRequired: true, noteLabel: 'What you checked in Shopify',
    });
  }
  if (opts.canResolve && offered.has('reconcile')) {
    actions.push({
      kind: 'shipping_resolve', action: 'reconcile', tone: offered.has('authorize_resend') ? 'secondary' : 'primary', label: 'Check Shopify',
      hint: 'Asks Shopify whether the fulfillment exists. Nothing is sent to Shopify.',
    });
  }
  if (opts.canResolve && offered.has('acknowledge')) {
    actions.push({
      kind: 'shipping_resolve', action: 'acknowledge', tone: 'secondary', label: 'Acknowledge',
      confirm: 'Acknowledge this attempt? Record what you confirmed in Shopify — SynchroFlow will not send it again.',
      noteRequired: true, noteLabel: 'What you confirmed in Shopify',
    });
  }
  if (offered.has('handover')) {
    actions.push({
      kind: 'shipping_open', target: 'handover', tone: actions.length === 0 ? 'primary' : 'secondary',
      label: 'Open Packed orders', hint: 'Confirm the carrier handover for the packages that are still waiting.',
    });
  }
  if (offered.has('outbound')) {
    actions.push({
      kind: 'shipping_open', target: 'outbound', tone: actions.length === 0 ? 'primary' : 'secondary',
      label: 'Open Outbound', hint: 'Check the shipment and its tracking in the Outbound ledger.',
    });
  }

  const decides = actions.some((a) => a.kind === 'shipping_resolve');
  const state: OperationalState = decides ? 'needs_decision' : 'needs_investigation';
  const name = shippingOrderLabel(p);
  const first = actions[0];
  return {
    key: `shipping:${p.kind}:${p.lasyncro_order_id}`,
    kind: 'shipping',
    shipping: p,
    name,
    sku: null,
    stage: 'shipping',
    stageLabel: 'Shipping',
    type: SHIPPING_TYPE_LABEL[p.kind],
    // Order-level: no unit count is recorded for a shipping exception.
    qty: 0,
    location: null,
    createdAt: p.since,
    state,
    bucket: BUCKET_OF[state],
    actions,
    // Not a management hold: the condition is resolved outside this queue.
    awaitingManager: false,
    next: first ? `Next: ${first.label}` : 'Next: fix the order in Shopify',
    // Shipping exceptions are never assigned to an operator.
    mine: false,
    inventory: null,
    searchText: [
      name, p.external_order_name, p.external_order_id, p.lasyncro_order_id, p.kind, p.title, p.message,
      SHIPPING_TYPE_LABEL[p.kind], 'shipping',
    ].filter(Boolean).join(' ').toLowerCase(),
  };
}

/**
 * The unified queue. A task is folded into its cycle ONLY when the cycle
 * claims its exact problem_task_id and the task is still open; nothing is
 * hidden by source or type. Without cycle data (no Problem Center access) the
 * plain tasks remain.
 */
/**
 * One listing for the tasks of one source exception. It offers no action of its
 * own: each obligation keeps its identity, evidence and decisions, and the
 * listing stays open until the last one is settled.
 */
function sharedItem(members: QueueItem[]): QueueItem {
  const open = members.filter((m) => m.bucket !== 'resolved');
  const counted = open.length > 0 ? open : members;
  const lead = [...counted].sort((a, b) => BUCKET_ORDER[a.bucket] - BUCKET_ORDER[b.bucket])[0];
  return {
    ...lead,
    key: `exception:${lead.task!.source_exception_key}`,
    qty: counted.reduce((sum, m) => sum + m.qty, 0),
    createdAt: counted.map((m) => m.createdAt).sort()[0],
    mine: members.some((m) => m.mine),
    actions: [],
    inventory: null,
    next: open.length > 0 ? `${open.length} of ${members.length} still open` : lead.next,
    searchText: members.map((m) => m.searchText).join(' '),
    members,
  };
}

function bySourceException(items: QueueItem[]): QueueItem[] {
  // Only a verified source key groups; an unlinked task is never merged.
  const groups = new Map<string | QueueItem, QueueItem[]>();
  for (const item of items) {
    const key = item.task?.source_exception_key || item;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups.values()].map((members) => (members.length > 1 ? sharedItem(members) : members[0]));
}

export function buildQueue(
  tasks: ProblemTask[], cycles: PackCycle[], decisions: PackDecisionItem[],
  opts: BuildOptions, copy?: PackDecisionCopy, shipping: ShippingProblem[] = [],
): QueueItem[] {
  const claimed = new Set(cycles.filter((c) => !c.resolved_locally).flatMap((c) => c.claimed_problem_task_ids ?? []));
  return [
    ...cycles.map(cycleToItem),
    ...bySourceException(tasks.filter((t) => !(claimed.has(t.problem_task_id) && isOpen(t))).map((t) => taskToItem(t, opts))),
    ...decisions.map((d) => decisionToItem(d, opts, copy)),
    // Shipping resolution authority is the shipping endpoint's own can_resolve.
    ...shipping.map((p) => shippingToItem(p, { canResolve: opts.canResolveShipping === true })),
  ];
}

// ── Filtering / sorting ─────────────────────────────────────────────────────

export type StatusFilter = 'open' | Bucket;
export type Filters = { q: string; stage: 'all' | StageKey; status: StatusFilter; mine: boolean };

export function filterAndSort(items: QueueItem[], f: Filters): QueueItem[] {
  const q = f.q.trim().toLowerCase();
  return items
    .filter((it) => (f.status === 'open' ? it.bucket !== 'resolved' : it.bucket === f.status))
    .filter((it) => f.stage === 'all' || it.stage === f.stage)
    .filter((it) => !f.mine || it.mine)
    .filter((it) => !q || it.searchText.includes(q))
    .sort((a, b) =>
      BUCKET_ORDER[a.bucket] - BUCKET_ORDER[b.bucket] ||
      new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() ||
      a.key.localeCompare(b.key));
}

export function fmtAge(iso: string, now = Date.now()): string {
  const m = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000));
  if (m < 60) return `${m}m`;
  if (m < 1440) return `${Math.floor(m / 60)}h ${m % 60}m`;
  return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
}

/** Map a resolve failure to operator copy. The server's own message wins when present. */
export function actionErrorMessage(err: unknown): string {
  const data = (err as { response?: { status?: number; data?: { error?: unknown; code?: unknown; reason?: unknown } } })?.response;
  const reason = typeof data?.data?.reason === 'string' ? data.data.reason : null;
  // SAFETY-015: the server refused a new recovery; nothing was approved.
  if (data?.data?.code === 'RECEIVE_RECOVERY_SYNC_UNAVAILABLE') {
    return `${recoveryUnavailableText(reason)} Nothing was approved. The queue has been refreshed.`;
  }
  const REASONS: Record<string, string> = {
    receive_not_closed: 'The Receive job must be closed before this unit can be recovered.',
    custody_not_verified: 'The unit\'s problem-bin placement is not verified.',
    unit_not_held: 'This unit is no longer held — the queue has been refreshed.',
    live_recovery_stow: 'A recovery Stow task is already open for this unit.',
    classification_not_recoverable: 'This classification cannot be recovered.',
  };
  if (reason && REASONS[reason]) return REASONS[reason];
  if (data?.data?.error === 'WRITEBACK_RESEND_NOT_PROVEN') {
    return 'Shopify could not confirm that nothing was created, so no resend was authorized. Try again later.';
  }
  if (data?.status === 409 && typeof data.data?.error === 'string') {
    return `${data.data.error}. The queue has been refreshed.`;
  }
  if (typeof data?.data?.error === 'string') return data.data.error;
  return 'The action could not be confirmed. The queue has been refreshed — check its state before retrying.';
}
