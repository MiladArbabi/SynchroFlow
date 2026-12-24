import type { RecountRecovery } from '../recountPendingRecovery.js';
import type { FreeStowRecovery } from '../freeStowPendingRecovery.js';
import type { StowQuantityRecovery } from '../stowQuantityPendingRecovery.js';
import type { ProblemBinRecovery, ProblemBinReason } from '../problemBinPendingRecovery.js';
import type { PendingPickOperation, PickReceipt } from '../pickPendingRecovery.js';
// modules/wms/src/ui/pages/WmsModuleFT2.tsx
import { useState, memo, useCallback, useEffect, useId, useMemo, useRef, type ReactNode } from 'react';
import {
  Box,
  Typography,
  CircularProgress,
  Alert,
  TextField,
  Button,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Menu,
  MenuItem,
  Collapse,
  IconButton,
} from '@mui/material';
import { ScanBarcode, Package, ChevronDown, ChevronUp, MoreVertical } from 'lucide-react';
import { WmsConnectionBadge } from '../components/WmsConnectionBadge.js';
import PickSessionPage, {
  type LineItem,
  type ConfirmScanParams,
  type VerifyLocationParams,
  type ReportExceptionParams,
  type ReportPackExceptionParams,
  type CreateProblemTaskParams,
} from './PickSessionPage.js';
import PackSessionPage, {
  type PackLabelPrintOutcome,
  type PackOrder,
  type PackLineProgressUpdate,
  type PackInvoicePrintOutcome,
  type PackOutboundRegistrationParams,
  type PackOutboundRegistrationResult,
  type PackCarriedWarning,
} from './PackSessionPage.js';
import PackOrderPicker from '../components/PackOrderPicker.js';
import PackedOrdersAccess, { type PackedOrderSummary, type PackedLabelStatus } from '../components/PackedOrdersAccess.js';
import type { PackSession, PackRegistrationRecovery, ReadPackRecovery, PackQueueOrder } from '../packSession.js';
import ReceiveSessionPage, {
type ReceiveJobLine,
type ReceiveProblemBin,
type ReceiveReconciliationEvidence,
type ReceiveReconciliationDraftPayload,
type ReceiveReconciliationFinalizePayload,
type ReceiveReconciliationRevisionResult,
type ReceiveRefreshResult,
type ReceiveSessionMode,
resolveReceiveSessionMode,
} from './ReceiveSessionPage.js';
import StowSessionPage, { type StowLocationAdvice, type StowPlacement } from './StowSessionPage.js';
import CountingSessionPage, {
  type CountingLine,
  type CountingSkipReason,
  type CountingTask,
  type CountingFinding,
  type CountingFindingType,
  type CountingSessionPageProps,
  WMS_TIER1_ACTION_SX,
} from './CountingSessionPage.js';
import { RECEIVE_JOB_OPEN_STATUSES, orderReference } from '@lasyncro/shared';
import { EntityDetailModal, ModuleErrorBoundary, SpotlightCoachMark } from '@lasyncro/shared/ui';
import {
  warehouseLocationToZone,
  type RecountPreviewBin,
} from './recountSelection.js';
import type { PhysicalPresenceAdapter } from '../components/ProblemBinPresenceFlow.js';
import FreeScanModeDialog, { type FreeScanMode } from '../components/FreeScanModeDialog.js';
import ScanInfoDialog, { ScanEntityPresentation, scanMatchKindLabel, scanMatchName, type ScanEntityRenderer, type ScanInfoResponse } from '../components/ScanInfoDialog.js';
import CountSetupDialog, { type CountSetupDialogProps } from '../components/CountSetupDialog.js';
import RecountReviewPanel, { type RecountReviewPanelProps } from '../components/RecountReviewPanel.js';

export {
  mapRecountPreviewBinsToCanvas,
} from './recountSelection.js';
export type {
  RecountBinCanvasSelection,
  RecountPreviewBin,
} from './recountSelection.js';
import type { WarehouseLocation } from '@lasyncro/shared/ui';
import ReturnSessionPage, { AddReturnLineInput, CompleteReturnJobInput, ReturnJobDetail, UpdateReturnLineInput } from './ReturnSessionPage.js';
import { isAllClear, type WorkTallyCounts } from '../components/WorkTally.js';
import {
  OpeningInventoryCutoverCard,
  type OpeningInventoryCutoverView,
} from '../components/OpeningInventoryCutoverCard.js';

/**
 * WMS MODULE — FT2 SURFACE
 * -------------------------
 * Mobile-optimized pick/pack operator interface.
 *
 * Zones:
 * - Active pick session → PickSessionPage
 * - Active pack session → PackSessionPage
 * - Available/pick_complete batches → action buttons
 * - Empty state → no batches released
 *
 * All API callbacks injected via props — module stays decoupled
 * from apps/frontend HTTP layer.
 *
 * Theme-aware: Paper, theme.palette tokens, no hardcoded colors.
 */

export type WmsBatch = {
  pick_batch_id: string;
  status: string;
  total_line_items: number;
  total_units: number;
  units_picked: number;
  units_packed: number;
  picked_by: number | null;
  packed_by: number | null;
  released_at: string;
  picker_name?: string | null;
  packer_name?: string | null;
  pick_completed_at?: string | null;
  // SF-PICK-ASSIGN-01 — assignment and idle-recovery state (GET /batches).
  assigned_operator_id?: number | null;
  assigned_operator_name?: string | null;
  pick_assigned_at?: string | null;
  pick_custody_ack_required?: boolean;
  /** Only ever present for the batch's current owner. */
  pick_claim_generation?: string | null;
  idle_minutes?: number | null;
  recovery_threshold_minutes?: number;
  recovery_eligible?: boolean;
};

/** SF-PICK-ASSIGN-01 — POST /batch/:id/claim response. */
export type PickClaimResult = {
  pick_batch_id: string;
  status: 'picking';
  pick_claim_generation: string;
  custody_ack_required: boolean;
  units_picked: number;
  takeover: { previous_picked_by: number; idle_minutes: number; threshold_minutes: number } | null;
};

/** GH-1392 — an open Pick or Count session, as the host needs it to offer or follow a phone. */
export type TaskDeviceSlot = {
  type: 'pick' | 'count';
  id: string;
  label: string;
  progress: string;
  /** The person at this computer has started this task. */
  inProgress: boolean;
  /** What is in the task, read again each time. Never a quantity: a count may be blind. */
  loadLines: () => Promise<{ id: string; name: string; where: string | null; state: string | null }[]>;
  /** Reads what is saved into the session before it is used here again. */
  reload: () => Promise<void>;
  /** Back to the board. Changes nothing in the task. */
  leave: () => void;
};

export type WmsData = {
  batches: WmsBatch[];
} | null;

export type WmsStowTask = {
  stow_task_id: string;
  lasyncro_variant_id: string;
  quantity: number;

  // STOW-SPLIT-01 — cumulative committed progress comes from stow_tasks.
  // Resume/refresh must reconstruct remaining work from persisted warehouse
  // state rather than assuming the original task quantity is still outstanding.
  quantity_placed: number;
  quantity_excepted?: number;
  quarantine_enabled?: boolean;

  location_code: string | null;
  status: 'pending' | 'in_progress';
  trigger: string;
  // STOW-LIFECYCLE-02 — optional owner/admin dispatch. null means
  // "first one to claim"; narrows claim eligibility when set.
  assigned_operator_id: number | null;
  assigned_operator_name: string | null;
  claimed_by: number | null;
  claimed_at: string | null;
  created_at: string;
  variant_title: string | null;
  sku: string | null;
  product_title: string | null;
  image_url: string | null;       // WEB-STOW-UNIT-01: product image for item scan confirmation
  /**
   * SF-STOW-UX-REFINEMENT-01 — the external product barcode, present only when
   * a Stow scan of it would place this variant (see httpGetStowTasks). Never
   * an SKU or LSP- identity. Optional: older payloads omit it.
   */
  barcode?: string | null;
  /** GH-1396 — laSyncro product code (LSP-) confirmed at Receive; null when counted Stow does not apply. */
  product_code?: string | null;
  /** GH-1396 — outstanding units that may be placed by count with that code. */
  counted_stow_quantity?: number;
  unit_ids: string[] | null;      // WEB-STOW-UNIT-01: LSU- IDs for units assigned to this task
};

export type ProblemBinQuarantineResult = {
  problem_task_id: string;
  lasyncro_unit_id: string;
  problem_bin_location: string;
  source_location: string;
  replayed: boolean;
};

export type WmsStowConfirmResult = {
  stow_task_id: string;
  status: 'in_progress' | 'completed' | 'finished_with_exceptions';
  is_fully_placed: boolean;
  quantity_placed: number;
  quantity_excepted?: number;
  quarantine_enabled?: boolean;
  quantity_total: number;
  placed_now: number;
};


/** WMS-OPS-NEEDS-ATTENTION-01 — presentation-only row; no alert authority. */
export type WmsNeedsAttentionRow = {
  id: string;
  title: string;
  actionLabel: string;
  tone: 'critical' | 'warning' | 'info';
  a11yLabel?: string;
};

/** `total` is the full canonical actionable count; `rows` are already bounded and ordered. */
export type WmsNeedsAttention = {
  total: number;
  rows: WmsNeedsAttentionRow[];
  /** PARITY-05 — app-derived (canonical NOW count − visible rows); >0 renders "{n} more". */
  overflowCount?: number;
};

export type WmsModuleFT2Props = {
  data: WmsData;
  isLoading: boolean;
  isError: boolean;
  gridLocations?: WarehouseLocation[];

  onCreateReceiveJob?: (poId: string) => Promise<{ receive_job_id: string }>;
  onFetchReceiveJob?: (jobId: string) => Promise<{
    job: {
      po_id: string;
      po_number?: number | null;
      supplier_name: string;
      status?: string;
      assigned_operator_id?: number | null;
      closed_at?: string | null;
      actual_delivery_date?: string | null;
      /** GH-1241 S3C-M1 — receive_jobs.delivery_accounting_version (1 legacy, 2 delivery-scoped). */
      delivery_accounting_version?: number | null;
    };
    lines: ReceiveJobLine[];
  }>;
  /**
   * GH-1241 S3C-M1 — GET /receive-jobs/:jobId/reconciliation. Required for v2
   * sessions: when absent the session fails closed (no per-line fallback).
   */
  onFetchReceiveReconciliation?: (jobId: string) => Promise<ReceiveReconciliationEvidence>;
  /** GH-1241 S3C-M3 — PUT /reconciliation/draft; the host owns the idempotency event. */
  onSaveReceiveReconciliationDraft?: (jobId: string, payload: ReceiveReconciliationDraftPayload) => Promise<ReceiveReconciliationRevisionResult>;
  /** GH-1241 S3C-M3 — POST /reconciliation/finalize; the host owns the idempotency event. */
  onFinalizeReceiveReconciliation?: (jobId: string, payload: ReceiveReconciliationFinalizePayload) => Promise<unknown>;
  onClaimReceiveJob?: (jobId: string) => Promise<void>;
  onInspectReceiveLine?: (jobId: string, params: { lasyncro_variant_id: string | null; receive_job_line_id: string; quantity_accepted: number; quantity_rejected: number; quantity_missing?: number; quantity_deferred?: number }) => Promise<void>;
  onPersistReceiveLineProgress?: (jobId: string, lineId: string, params: { quantity_sellable_provisional: number; reconciliation_required?: boolean; quantity_deferred?: number }) => Promise<void>;
  /** GH-1241 S3-A1 — operator physical-count confirmation; absent → Receive lines fail closed. */
  onConfirmReceiveLineCount?: (jobId: string, lineId: string, params: { quantity_confirmed: number }) => Promise<void>;
  /** S8-C5 — per-line Recount before inspection (supersedes the line's shortfall allocations). */
  onRecountReceiveLine?: (jobId: string, lineId: string) => Promise<void>;
  onReportReceiveException?: (jobId: string, params: { lasyncro_variant_id: string | null; receive_job_line_id: string; exception_type: string; quantity_affected: number; accounting_role?: string; notes?: string }) => Promise<void>;
  /**
   * GH-1108 / RECEIVE-OVERCOUNT-01 — REQUIRED, deliberately not optional,
   * same reasoning as onConfirmUnitLabelsPrinted below. This module is a
   * pure pass-through between WmsOperationsPage and ReceiveSessionPage; an
   * optional prop dropped here fails OPEN — ReceiveSessionPage would treat a
   * missing callback as "approval unavailable" only if it guards for
   * undefined, but the whole point of this seam is that the canonical
   * overage-approval persistence (extra_item / accounting_role=overage)
   * must always actually happen before an over-expected line can be
   * inspected. Requiring it here means a dropped wire is a compile error,
   * not a silent no-op that lets "Accept extra" look like it worked.
   */
  onApproveOverDelivery: (jobId: string, params: { lasyncro_variant_id: string | null; receive_job_line_id: string; quantity_affected: number; notes: string }) => Promise<void>;
  onCloseReceiveJob?: (jobId: string, params: { actual_delivery_date?: string }) => Promise<void>;
  /**
   * WAREHOUSE-FOCUS-SHELL-01A — ReceiveSessionPage reports whether the
   * operator is actively executing (sessionPhase !== 'brief') for the
   * named job; the parent (WmsOperationsPage) uses this to add/remove
   * warehouseFocus in the URL without removing receiveJobId.
   */
  onReceiveSessionFocusChange?: (jobId: string, focused: boolean) => void;
  onPrintUnitLabels?: (receiveJobLineId: string, scope?: 'held') => Promise<void>;
  /** GH-1396 — product-code route for barcode-less stock (pass-through; both or neither). */
  onPrintProductCode?: (receiveJobLineId: string) => Promise<void>;
  onConfirmProductCode?: (receiveJobLineId: string) => Promise<{ held_labels_outstanding: number }>;
  /**
   * GH-1085 — REQUIRED, deliberately not optional. This module is a pure
   * pass-through between WmsOperationsPage and ReceiveSessionPage, and an
   * optional prop dropped here fails OPEN: the operator's "labels printed &
   * attached" confirmation would silently no-op and barcode-less stock would
   * be treated as ready with nothing recorded in the backend.
   */
  onConfirmUnitLabelsPrinted: (receiveJobLineId: string, scope?: 'held') => Promise<void>;
  /** S4-4C — Receive-scoped problem-bin scan resolution (pass-through to ReceiveSessionPage). */
  onResolveReceiveProblemBin?: (jobId: string, scannedValue: string) => Promise<ReceiveProblemBin>;
  /** S4-4C — held LSU → problem bin custody (pass-through; the host owns the device event). */
  onPlaceReceiveHeldUnit?: (jobId: string, params: { lasyncro_unit_id: string; location_code: string }) => Promise<{ replayed: boolean }>;

  /** Resolves with the claim result (SF-PICK-ASSIGN-01); older hosts may resolve void. */
  onClaimBatch: (batchId: string) => Promise<void | PickClaimResult>;
  /** SF-PICK-ASSIGN-01 — owner/admin assignment (advisory gate; backend wms:pick:assign decides). */
  canAssignPick?: boolean;
  onAssignPickBatch?: (batchId: string, assignedOperatorId: number | null) => Promise<void>;
  /** Eligible assignees; defaults to onFetchStowAssignees (same team list). */
  onFetchPickAssignees?: () => Promise<Array<{
    user_id: number; first_name: string | null; last_name: string | null; role: string;
  }>>;
  /** SF-PICK-ASSIGN-01 — replacement operator confirms custody of already-picked items. */
  onAcknowledgePickCustody?: (batchId: string) => Promise<void>;
  /**
   * SF-PICK-ASSIGN-01 C008 — re-read Pick ownership after a lost connection
   * (read-only; never claims). Rejects without an HTTP answer while still
   * disconnected, or with the server's ownership refusal.
   */
  onRevalidatePickOwnership?: (batchId: string) => Promise<PickReceipt | void>;
  onReadPendingPick?: (batchId: string) => PendingPickOperation | null;
  onClearPendingPick?: (batchId: string, receipt: PickReceipt) => void;
  /**
   * SF-PICK-RESUME-GENERATION-001 — opening an already-owned, in-progress
   * batch: the host verifies ownership and obtains the current generation
   * through the resume-only claim (never claims or takes over).
   */
  onResumePickSession?: (batchId: string) => Promise<void | PickClaimResult>;
  onFetchLineItems: (batchId: string) => Promise<LineItem[]>;
  onResolveBarcode: (scannedValue: string) => Promise<{ lasyncro_variant_id: string } | null>;
  onConfirmScan: (batchId: string, params: ConfirmScanParams) => Promise<void>;
  /** SF-PICK-LOCATION-TRUTH-01 — server confirmation of a Pick location scan. */
  onVerifyPickLocation?: (batchId: string, params: VerifyLocationParams) => Promise<{ location_code: string }>;
  onReportException: (batchId: string, params: ReportExceptionParams) => Promise<{ pick_exception_id: string }>;
  onCreateProblemTask: (params: CreateProblemTaskParams) => Promise<void>;
  onPickComplete: (batchId: string) => Promise<void>;

  /** Retired callback retained only for source compatibility; never invoked. */
  onClaimPack?: (batchId: string) => Promise<void>;
  onFetchPackQueue?: () => Promise<PackQueueOrder[]>;
  /** C2-005: read-only packed-order discovery for explicit invoice reprint. Absent → no entry. */
  onFetchPackedOrders?: () => Promise<PackedOrderSummary[]>;
  /** SAFE-CUTOVER-009 — Packed Orders label recovery (read status, explicit generate, lookup-only reconcile). */
  onFetchLabelStatus?: (orderId: string) => Promise<PackedLabelStatus>;
  onGeneratePackedLabel?: (orderId: string) => Promise<{ labelUrl?: string | null } | void>;
  onReconcilePackedLabel?: (orderId: string) => Promise<unknown>;
  onOpenCarrierSettings?: () => void;
  onTakeOverPackOrder?: (batchId: string, orderId: string, expectedSessionId: string) => Promise<PackSession>;
  onAuthorizePackTakeover?: (batchId: string, orderId: string, expectedSessionId: string, operatorId: number, reason: string) => Promise<void>;
  onAcknowledgePackCustody?: (batchId: string, orderId: string) => Promise<PackSession>;
  onReleasePackOrder?: (batchId: string, orderId: string) => Promise<void>;
  canAssignPack?: boolean;
  onFetchPackAssignees?: () => Promise<Array<{ user_id: number; first_name: string | null; last_name: string | null; role: string }>>;
  onFetchPackOrders: (batchId: string) => Promise<PackOrder[]>;
  /**
   * WEB-PACK-02 — consequential Pack execution scanner (may auto-claim and
   * record Pack evidence). Used only inside Pack execution, never by the
   * Operations overview Quick Scan.
   */
  onPackFreeScan: (scannedValue: string, expectedOrderId?: string, returnJobId?: string) => Promise<PackFreeScanApiResponse>;
  /**
   * WMS-OPS-LIFECYCLE-IA-02 — read-only Operations overview Quick Scan
   * (POST /api/v1/wms/scan/resolve). Identifies, never mutates. Kept separate
   * from onPackFreeScan so the two authorities cannot be confused.
   */
  onOperationsScanResolve?: (scannedValue: string) => Promise<OperationsScanResolution>;
  /**
   * Dedicated read-only Scan Info (GET /api/v1/wms/scan-info), reached from
   * Scan & Act's Free Scan. Same narrow projection for every tier. Identifies,
   * never mutates.
   */
  onScanInfoLookup?: (scannedValue: string) => Promise<ScanInfoResponse>;
  /**
   * SF-INTEGRATION-SCAN-INFO-UNIFICATION — Quick Scan's ambiguity-aware opt-in
   * on the same shared identification (POST /wms/scan/resolve, identify:true).
   * Every match is returned; LSU matches carry only the authorized action.
   */
  onQuickScanIdentify?: (scannedValue: string) => Promise<ScanInfoResponse>;
  /** Host-rendered canonical entity detail for both Quick Scan and Scan Info. */
  renderScanEntity?: ScanEntityRenderer;
  scanInfoScopeKey?: string;
  isScanInfoContextCurrent?: () => boolean;
  /**
   * Role-derived Operations shell. 'management' (owner/admin, the default) is
   * the five-stage pipeline overview; 'operator' is the task-focused shell.
   * Presentation only — backend action checks remain authoritative.
   */
  operationsShell?: 'management' | 'operator';
  /**
   * SF-PACK-LSU-ENFORCEMENT-01 / UQ-07 — generic Pack verification
   * (POST /pack/scan): a server-resolved product barcode, or an owner/admin
   * manual fallback with a reason. Never an LSU-required unit.
   */
  onConfirmPackScan: (batchId: string, params: {
    lasyncro_order_id: string;
    lasyncro_line_item_id?: string;
    lasyncro_variant_id?: string;
    quantity_confirmed: number;
    scanned_value?: string;
    verification_method?: 'product_barcode' | 'manual_fallback';
    manual_reason?: string;
    client_event_id?: string;
  }) => Promise<{ order_complete: boolean; order_packed?: boolean; lines?: PackLineProgressUpdate[] }>;
  onReportPackException: (batchId: string, params: ReportPackExceptionParams) => Promise<{ pick_exception_id: string }>;
  /** SF-PACK-UI-INTEGRATION-001 — outbound Problem Bin registration for a reported defective unit. */
  packShopId?: number;
  onReadPackRecovery?: ReadPackRecovery;
  onRegisterPackOutbound?: (params: PackOutboundRegistrationParams) => Promise<PackOutboundRegistrationResult>;
  onPrintLabel: (orderId: string) => Promise<void | PackLabelPrintOutcome>;
  /** S3-3: record a package's actual weight / size (asked only when a label is refused for missing measurements). */
  onRecordParcelMeasurement?: (orderId: string, parcelId: string,
    m: { weight_g?: number; length_mm?: number; width_mm?: number; height_mm?: number }) => Promise<void>;
  /** S3 C04: print the stored label document of one shipment (never buys). */
  onOpenLabel?: (orderId: string, shipmentTrackingId: string) => Promise<unknown>;
  /** S4: attach a label bought outside SynchroFlow to a package (never buys). */
  onAttachExternalLabel?: (orderId: string, parcelId: string, body: import('../components/PackedOrdersAccess').ExternalLabelInput) => Promise<unknown>;
  /** S5.2: manual carrier handover of packages (individual or bulk). */
  onConfirmHandover?: (items: import('../components/PackedOrdersAccess').HandoverItem[]) => Promise<import('../components/PackedOrdersAccess').HandoverResult[]>;
  /** UX-CORRECTION-029: server-reported availability of new label purchases (027 switch). Absent → disabled. */
  labelPurchasingEnabled?: boolean;
  onPrintInvoice: (orderId: string, options?: { explicit?: boolean }) => Promise<PackInvoicePrintOutcome | void>;
  onPackComplete: (batchId: string) => Promise<void>;

  onConfirmShipment: (batchId: string, orderId: string, partial?: boolean) => Promise<void>;
  onRaisePackDecision: (batchId: string, params: {
    pick_batch_id: string;
    lasyncro_order_id: string;
    lasyncro_line_item_id: string;
    exception_type: 'item_missing' | 'short_pick';
    question: 'ship_partial';
  }) => Promise<{ id: string }>;
  onPollPackDecision: (requestId: string) => Promise<{
    status: 'pending' | 'approved' | 'rejected';
    partial_shipment: boolean | null;
    note: string | null;
  }>;
  onRefresh: () => void;
  onSessionExit?: () => void;
  onCountFinished?: (label: string) => void;
  /** Stow tasks — pending stock that needs to be put away after receive or cancelled pick */
  stowTasks?: WmsStowTask[];
  onClaimStowTask?: (taskId: string) => Promise<void>;
  onQuarantineStow?: (taskId: string, lsu: string, bin: string, eventId: string) => Promise<WmsStowConfirmResult>;
  /** SF-PROBLEM-BIN Phase A — shared Problem Bin quarantine (server-gated). */
  problemBinEnabled?: boolean;
  freeStowRecovery?: FreeStowRecovery;
  problemBinRecovery?: ProblemBinRecovery;
  physicalPresence?: PhysicalPresenceAdapter;
  onResolveProblemBin?: (scan: string) => Promise<{ location_code: string }>;
  onQuarantineProblemBin?: (lsu: string, bin: string, eventId: string, reason: ProblemBinReason) => Promise<ProblemBinQuarantineResult>;
  onConfirmStow?: (
    taskId: string,
    quantityPlaced?: number,
    lasyncroUnitId?: string
  ) => Promise<WmsStowConfirmResult>;
  // STOW-SPLIT-01 — the per-unit scanner commits each successful physical scan
  // directly. The retired bulk-shortfall exception callback is no longer part
  // of the stow session contract.
  onFetchStowTasks?: () => Promise<WmsStowTask[]>;
  onResolveLocation?: (scannedValue: string) => Promise<{ location_code: string } | null>;
  onAssignStowLocation?: (taskId: string, locationCode: string) => Promise<void | StowLocationAdvice>;
  /** GH-1396 — retry-safe counted Stow (pass-through to StowSessionPage). */
  countedStow?: StowQuantityRecovery<WmsStowConfirmResult>;
  // STOW-UX-SCAN-RAIL-01 — canonical current-bin activity trace, task-scoped.
  onFetchStowPlacements?: (taskId: string) => Promise<StowPlacement[]>;
  // STOW-LIFECYCLE-02 — owner/admin optional dispatch. UI gating here is
  // advisory only; wms:stow:assign remains backend-authoritative (see J).
  canAssignStow?: boolean;
  onFetchStowAssignees?: () => Promise<Array<{
    user_id: number;
    first_name: string | null;
    last_name: string | null;
    role: string;
  }>>;
  onAssignStowTask?: (taskId: string, assignedOperatorId: number | null) => Promise<void>;
  isOnline: boolean;
  queuedCount: number;
  /** App-owned Ops Console state. Presentation only; this module does not own Console state. */
  isOpsConsoleOpen?: boolean;
  hideLocalFreeScan?: boolean;
  requestedFreeScanMode?: string | null;
  freeStowRecoveryReady?: boolean;
  onScannerBusyChange?: (busy: boolean) => void;
  /**
   * L1.3 FS-D36/D41 — Free Stow and Problem Bin execute in the persistent
   * shell host shared with global Free Scan. This module only requests it.
   */
  onStartFreeScanExecution?: (kind: 'free_stow' | 'problem_bin') => void;
  /** L1.3 FS-D47 — the shell host currently owns the scanner. */
  externalExecutionActive?: boolean;
  onFreeScanRequestHandled?: () => void;
  /**
   * WMS-OPS-NEEDS-ATTENTION-01 — app-derived, read-only projection of canonical
   * Ops Console NOW. The app owns eligibility, order, count and routes; this
   * module only renders what it is given (management shell only). null/absent
   * = no strip.
   */
  needsAttention?: WmsNeedsAttention | null;
  /** Row action — the app resolves the row id to its canonical destination. */
  onNeedsAttentionAction?: (rowId: string) => void;
  /**
   * PARITY-03 — Needs attention trailing action: opens the app-owned,
   * read-only canonical History (never the Ops Console).
   */
  onOpenHistory?: () => void;
  /**
   * PARITY-05 — "{n} more": opens the app-owned, read-only full Needs
   * attention list (never the Ops Console, never History).
   */
  onOpenAllAttention?: () => void;
  /**
   * PARITY-02 — page-owned navigation to carrier setup (/settings/carriers).
   * Ship renders its "Configure carriers" setup action only when provided.
   */
  onConnectCarrier?: () => void;
  /** Pre-fetched receive job from URL handoff (Suppliers → WMS). Auto-enters receive session on mount. */
  pendingReceiveSession?: {
    receiveJobId: string;
    poId: string;
    poNumber?: number | null;
    supplierName: string;
    jobStatus?: string;
    assignedOperatorId?: number | null;
    closedAt?: string | null;
    actualDeliveryDate?: string | null;
    deliveryAccountingVersion?: number | null;
    lines: ReceiveJobLine[];
  } | null;
  /** Stow task ID from URL param — auto-enters stow session on mount. */
  pendingStowTaskId?: string | null;
  pendingStowStep?: 'location' | null;
  /** Return job ID from URL param — auto-enters the existing return session on mount. */
  pendingReturnJobId?: string | null;
  pendingHandoverOrderId?: string | null;
  pendingHandoverParcelId?: string | null;
  /** Called when operator claims a stow task — parent sets URL param for refresh recovery. */
  onStowSessionEnter?: (taskId: string) => void;
  onStowSessionStepChange?: (taskId: string, step: 'location' | null) => void;
  /** Pick batch ID from URL param — auto-enters pick session on mount. */
  pendingPickBatchId?: string | null;
  /** Called when operator enters a pick session — parent sets URL param for refresh recovery. */
  onPickSessionEnter?: (batchId: string) => void;
  /** Pack batch ID from URL param — auto-enters pack session on mount. */
  pendingPackBatchId?: string | null;
  /** SF-PACK-GENERIC-ENTRY-01 — persisted Pack order context (refresh recovery). */
  pendingPackOrderId?: string | null;
  /** SF-PACK-GENERIC-ENTRY-01 — the server opened this order; persist it for refresh. */
  onPackOrderEnter?: (batchId: string, orderId: string) => void;
  /**
   * SF-PACK-GENERIC-ENTRY-01 — open an eligible order of the batch by
   * selection (POST /batch/:batchId/pack/orders/:orderId/open). Rejects with
   * the server's refusal.
   */
  onOpenPackOrder?: (batchId: string, orderId: string) => Promise<PackFreeScanResult>;
  /** SF-SHIP-S2 — "New package" for the active Pack order (idempotent per client event id). */
  onNextPackParcel?: (batchId: string, orderId: string, clientEventId: string) => Promise<{ parcels: PackParcelView }>;
  /** SF-SHIP-S2 — optional packaging of the open package. */
  onSetPackParcelPackaging?: (batchId: string, orderId: string, parcelId: string, profileId: string | null) => Promise<{ parcels: PackParcelView }>;
  /** SF-SHIP-S2 — the merchant's active packaging profiles. */
  onLoadPackagingProfiles?: () => Promise<PackPackagingProfile[]>;
  /** Called when operator enters a pack session — parent sets URL param for refresh recovery. */
  onPackSessionEnter?: (batchId: string) => void;

  onFetchReturnJob: (returnJobId: string) => Promise<ReturnJobDetail>;
  onAddReturnLine: (returnJobId: string, input: AddReturnLineInput) => Promise<void>;
  onProcessReturnLine: (returnJobId: string, input: UpdateReturnLineInput) => Promise<void>;
  onCompleteReturnJob: (returnJobId: string, input: CompleteReturnJobInput) => Promise<void>;
  /**
   * Orders sitting in pick_complete batches — picked, no pack claim yet.
   * Powers the "X orders ready to be packed" summary + expandable list,
   * so operators can see which LSU- barcodes to scan without already
   * being mid pack-session. See wms_qa_findings_2026_07_24.md.
   */
  readyToPackOrders?: {
    pick_batch_id: string;
    lasyncro_order_id: string;
    external_order_id: string;
    external_order_name?: string | null;
    wms_barcode: string | null;
    line_items: {
      lasyncro_line_item_id: string;
      product_title: string;
      variant_title: string | null;
      sku: string | null;
      quantity: number;
      unit_barcode: string | null;
    }[];
  }[];
  readyToPackCount?: number;

  /**
   * Work tally sources. Passed through rather than fetched here — this
   * component receives all data by prop (no context, no hooks of its own),
   * matching readyToPackOrders/readyToPackCount.
   */
  openReceiveJobCount?: number;
  /** Canonical open Receive jobs projected by useWms(). */
  openReceiveJobs?: Array<{
    receive_job_id: string;
    status: string;
    assigned_operator_id: number | null;
    /** GH-1143 — assignee identity for another-operator's management card. */
    assigned_operator_name?: string | null;
    started_at?: string | null;
    closed_at?: string | null;
    supplier_name: string;
    po_id: string;
    po_number?: number | null;
    total_units: number;
    total_variants: number;
  }>;
  /** Persists Receive session identity in the URL for refresh recovery. */
  onReceiveSessionEnter?: (jobId: string) => void;
  /**
   * GH-1143 RECEIVE-REASSIGN-UI-01 — owner/admin advisory dispatch gate,
   * same pattern as canAssignStow/canReassignCount. Backend re-validates
   * pending/unstarted state on the assignment PATCH regardless of this
   * prop's value.
   */
  canReassignReceive?: boolean;
  onFetchReceiveAssignees?: () => Promise<Array<{
    user_id: number;
    first_name: string | null;
    last_name: string | null;
    role: string;
  }>>;
  onReassignReceiveJob?: (jobId: string, targetOperatorId: number) => Promise<void>;
  /** True when the count routes returned 403 — Core tier required. */
  recountLocked?: boolean;
  onRecountUpgrade?: () => void;

  /** Count execution — operator-facing tasks only. */
  recountTasks?: CountingTask[];
  /**
   * #1164 — true once recountTasks/recountLocked are definitive (not loading
   * or refetching). Only then may an unresolvable countTaskId fail open.
   */
  recountTasksSettled?: boolean;
  onFetchCountingPreview: () => Promise<RecountPreviewBin[]>;
  onFetchCountingAssignees: () => Promise<Array<{
    user_id: number;
    first_name: string | null;
    last_name: string | null;
    role: string;
  }>>;
  onCreateCountingTask: (input: {
    scope: 'location' | 'locations' | 'suggested';
    location_code?: string;
    location_codes?: string[];
    assigned_to?: number | null;
    notes?: string;
  }) => Promise<void>;
  onFetchCountingLines: (taskId: string) => Promise<CountingLine[]>;
  onFetchCountingFindings: (taskId: string) => Promise<CountingFinding[]>;
  onCreateCountingFinding: (
    taskId: string,
    params: {
      client_event_id: string;
      recount_line_id?: string | null;
      lasyncro_variant_id: string;
      location_code: string;
      finding_type: CountingFindingType;
      quantity: number;
      notes?: string;
    }
  ) => Promise<CountingFinding>;
  recountRecovery?: RecountRecovery;
  recountRecoveryReadable?: boolean;
  onClaimCountingTask: (taskId: string) => Promise<void>;
  /**
   * RECOUNT-CLAIM-ABANDONED-131: owner/admin explicit recovery for an
   * abandoned claimed/counting task. Backend re-validates the target and the
   * acting user's own privilege regardless of what canReassignCount renders.
   */
  onReassignCountingTask?: (taskId: string, targetUserId: number) => Promise<void>;
  onRecordCountingLine: (
    taskId: string,
    lineId: string,
    params: {
      counted_quantity: number;
      count_method: 'unit_scan' | 'bin_quantity';
    }
  ) => Promise<void>;
  onSkipCountingLine: (
    taskId: string,
    lineId: string,
    params: {
      skip_reason: CountingSkipReason;
      notes?: string;
    }
  ) => Promise<void>;
  onCloseCountingTask: (taskId: string) => Promise<void>;
  /**
   * RC04-A — owner/admin review of counts with discrepancies, inside Reconcile
   * inventory. Omitted means no review entry (fail closed). Backend
   * wms:recount:review / wms:recount:commit remain the authority.
   */
  onFetchRecountReview?: RecountReviewPanelProps['onFetchReview'];
  onReviewRecountLine?: RecountReviewPanelProps['onReviewLine'];
  onCommitRecount?: RecountReviewPanelProps['onCommit'];
  /** D6: compare an unsent correction with Shopify (read-only). */
  onCheckShopifyQuantity?: RecountReviewPanelProps['onCheckShopify'];
  /** D6: a count to open for review from a link, finished ones included; `onReviewCountClosed` drops the link. */
  pendingReviewCountId?: string | null;
  onReviewCountClosed?: () => void;
  /**
   * #1164 / L2.8: opening_inventory discovery — the countable catalogue of the
   * active opening task. The server anchors any chosen line to the task bin.
   */
  onSearchCountingProducts?: (
    query: string,
    taskId: string
  ) => ReturnType<NonNullable<CountingSessionPageProps['onSearchProducts']>>;
  onCreateOpeningLine: CountingSessionPageProps['onCreateOpeningLine'];
  onRemoveOpeningLine?: CountingSessionPageProps['onRemoveOpeningLine'];
  /** #1164: opening_inventory bin settlement — never the generic close. */
  onCompleteOpening: CountingSessionPageProps['onCompleteOpening'];
  onScanIdentity?: CountingSessionPageProps['onScanIdentity'];
  onSealIdentity?: CountingSessionPageProps['onSealIdentity'];

  /** Authenticated user ID used to enforce recount claimant ownership in UI. */
  currentUserId?: number | null;
  /**
   * RECOUNT-CLAIM-ABANDONED-131: advisory UI gate only, derived from the
   * single-role AuthContext exposure — same pattern as the existing
   * canReleaseBatch check in WmsOperationsPage. Backend requireAction is the
   * real authority regardless of this prop's value.
   */
  canReassignCount?: boolean;
  /**
   * GH-1222: advisory role gate for recount MANAGEMENT entry ("Reconcile
   * inventory" create flow, and with it "Set up bins"). Omitted means hidden
   * (fail closed). Evaluated BEFORE the commercial recountLocked upsell, so a
   * role-ineligible user never sees the Core badge or prompt. Does NOT gate
   * recount execution (claim/count). Backend recount create/review/commit
   * actions remain authoritative.
   */
  canManageRecount?: boolean;
  /** Count task ID from URL param — restores an active counting session. */
  pendingCountTaskId?: string | null;
  /**
   * GH-1188 — the URL requested protected count focus (warehouseFocus=count).
   * Holds the ordinary body only while that task is still resolving; it never
   * authorizes a session on its own once count-task state has settled.
   */
  countFocusRequested?: boolean;
  /** Called when an operator enters a counting session. */
  onCountSessionEnter?: (taskId: string) => void;
  /**
   * #1164 / WAREHOUSE-FOCUS-SHELL — reports protected-shell focus for the
   * named count task: focused from its Brief onward, and unfocused when a
   * requested task cannot produce a usable session (fail open). Parent owns
   * URL persistence.
   */
  onCountSessionFocusChange?: (taskId: string, focused: boolean) => void;
  /**
   * RECOUNT-FRESH-NOBINS-40: Reconcile Inventory's zero-bin empty state.
   * Navigation ownership stays at the page level (WmsOperationsPage), not
   * in this presentational module — same division already used for the
   * create-count API call.
   */
  onSetupBinsClick: () => void;

  /**
   * GH-1109 residual: onboarding coach mark teaching an assigned operator
   * that assignment reserves the work — claim/start is a separate step.
   * Rendered inline above the Receiving cards, never as a modal.
   */
  receiveAssignedWorkSpotlight?: { isDismissed: boolean; dismiss: () => void };
  /** #1164: first-time Opening Inventory count coaching (useSpotlight in the app layer). */
  openingInventorySpotlight?: { isDismissed: boolean; dismiss: () => void };

  /**
   * 4b-2b GRILL-04: canonical opening inventory view from
   * GET /api/v1/wms/opening-inventory/progress. HTTP stays in
   * WmsOperationsPage; this module only renders it.
   */
  openingInventory?: OpeningInventoryCutoverView | null;
  /** Advisory owner/admin gate — the backend cutover service is the authority. */
  canApproveOpeningInventoryCutover?: boolean;
  openingInventoryCutoverSubmitting?: boolean;
  openingInventoryCutoverError?: string | null;
  /** MI-D03/MI-D04: host-supplied Reconcile setup (stock truth, opening guidance). */
  renderCountSetup?: (props: CountSetupDialogProps) => ReactNode;
  /** GH-1392: wraps a Pick or Count session so the host can move it to a phone and back. Not for opening inventory. */
  renderTaskDevice?: (task: TaskDeviceSlot, session: ReactNode) => ReactNode;
  onRefreshOpeningInventory?: () => void | Promise<void>;
  onApproveOpeningInventoryCutover?: (acceptPhysicalTruth: boolean, comparisonToken?: string) => Promise<void>;
  /** GH-1372: start a pre-sync correction count for one opening bin. */
  onCorrectOpeningInventoryBin?: (selection: string | string[]) => Promise<void>;
  /**
   * GH-1372 consolidation: the bins of the correction the merchant started
   * (from the URL, so it survives refresh). Execution walks only these bins and
   * progress is shown for this scope; everything else is untouched.
   */
  correctionScopeLocations?: string[];
};

const STATUS_LABELS: Record<string, {
  label: string;
  color: 'default' | 'primary' | 'success' | 'warning' | 'error';
}> = {
  pending:       { label: 'Available',   color: 'primary' },
  picking:       { label: 'In Progress', color: 'warning' },
  pick_complete: { label: 'Ready to Pack', color: 'success' },
  packing:       { label: 'Packing',     color: 'warning' },
  pack_complete: { label: 'Complete',    color: 'success' },
  cancelled:     { label: 'Cancelled',   color: 'error'   },
};


/**
 * WMS-OPS-OWNER-1A-VISUAL-PARITY-02 — one overview work-card family for the
 * management pipeline board: flex column (content → status → action), same
 * padding/gap/min-height, CTA pinned to the bottom, nothing absolutely placed.
 * minHeight is a shared floor, never a clip: longer content grows.
 */
const OVERVIEW_WORK_CARD_SX = {
  display: 'flex',
  flexDirection: 'column',
  gap: 1,
  minWidth: 0,
  minHeight: 112,
  boxSizing: 'border-box',
  p: '12px 14px',
  m: 0,
  borderRadius: '10px',
  borderWidth: '1px',
  borderStyle: 'solid',
} as const;
const OVERVIEW_WORK_DATA = { 'data-layout': 'compact-work', 'data-size': 'overview-work' } as const;
/** Title wraps safely to at most two lines and never collides with the action row. */
const OVERVIEW_WORK_TITLE_SX = {
  display: '-webkit-box',
  WebkitLineClamp: 2,
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
  overflowWrap: 'anywhere',
} as const;
/** Bottom action row: own row, available card width, wraps rather than squeezes. */
const OVERVIEW_WORK_ACTION_SX = {
  mt: 'auto',
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: 0.5,
  minWidth: 0,
} as const;

/** Shared sizing only for clickable board work-task actions. */
const OVERVIEW_WORK_CTA_SX = {
  minHeight: '36px',
  maxWidth: '100%',
  minWidth: 0,
  px: 1.5,
  py: 0.75,
  fontSize: 11,
  lineHeight: 1.5,
  whiteSpace: 'normal',
  overflowWrap: 'anywhere',
  boxSizing: 'border-box',
  position: 'static',
  flexShrink: 0,
} as const;

/**
 * PARITY-04 — task-CTA hierarchy by lifecycle state: ongoing/resumable work is
 * the filled primary action; fresh (not started) work is the orange ghost.
 * Same 1px border on both so the shared sizing family is unchanged.
 */
type OverviewWorkCtaEmphasis = 'primary' | 'secondary';
const OVERVIEW_WORK_CTA_EMPHASIS_SX = {
  primary: { ...WMS_TIER1_ACTION_SX, border: '1px solid var(--accent)' },
  secondary: { bgcolor: 'transparent', color: 'var(--accent-text)', border: '1px solid var(--accent-border)' },
} as const;

/**
 * PARITY-02 addendum — persisted completion for ONGOING Put away / Pick / Pack
 * only. One anatomy for all three grains: thin neutral track, accent fill,
 * compact label, inside the content region. Fresh/ready work renders none —
 * the absence of a rail is part of the fresh-work state (no empty 0% bar).
 */
function OverviewWorkProgress({ completed, total, verb }: { completed: number; total: number; verb: string }) {
  const label = `${completed} of ${total} ${verb}`;
  const percent = total > 0 ? Math.min(100, Math.max(0, (completed / total) * 100)) : 0;
  return (
    <Box
      role="progressbar"
      data-progress="active"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={completed}
      aria-valuetext={label}
      sx={{ mt: 0.75, display: 'grid', gap: 0.5, minWidth: 0 }}
    >
      <Box aria-hidden="true" sx={{ height: 4, borderRadius: '100px', bgcolor: 'var(--rule)', overflow: 'hidden' }}>
        <Box sx={{ height: '100%', width: `${percent}%`, borderRadius: '100px', bgcolor: 'var(--accent)' }} />
      </Box>
      <Typography sx={{ fontSize: 11.5, fontWeight: 400, color: 'var(--ink-2)', fontVariantNumeric: 'tabular-nums' }}>
        {label}
      </Typography>
    </Box>
  );
}

/**
 * SF-PICK-ASSIGN-01 — Pick assignment / recovery status copy. Mirrors
 * describeStowAssignment; the backend claim and assignment routes remain the
 * authority for every action this copy implies.
 */
export function describePickAssignment(batch: WmsBatch, currentUserId?: number | null): string | null {
  const assignee = batch.assigned_operator_id ?? null;
  const assigneeLabel = assignee !== null && assignee === currentUserId
    ? 'you'
    : batch.assigned_operator_name ?? 'operator';
  if (batch.status === 'pending') {
    if (assignee === null) return 'First one to claim';
    return assignee === currentUserId ? 'Assigned to you' : `Assigned to ${assigneeLabel}`;
  }
  if (batch.status === 'picking') {
    if (assignee !== null && assignee !== batch.picked_by) {
      return `Reassigned to ${assigneeLabel} — transfers when claimed`;
    }
    if (batch.recovery_eligible) {
      return `Idle ${batch.idle_minutes ?? batch.recovery_threshold_minutes ?? ''} min — open to take over`;
    }
  }
  return null;
}

const BatchCard = memo(function BatchCard({
  batch, onOpenPick, onOpenPack, currentUserId, orderCount, board = false,
  canAssignPick, onAssignRequest, onMakeFirstToClaim,
}: {
  batch: WmsBatch;
  /** Opens the Pick Brief; the Brief's Start Picking owns any claim. */
  onOpenPick: (batchId: string) => void;
  /** Navigation only; Pack execution owns claim and evidence. */
  onOpenPack: (batchId: string) => void;
  currentUserId?: number | null;
  orderCount?: number;
  /** PARITY-02: rendered inside the management pipeline board. */
  board?: boolean;
  /** SF-PICK-ASSIGN-01: advisory only — backend wms:pick:assign is the authority. */
  canAssignPick?: boolean;
  onAssignRequest?: (batch: WmsBatch) => void;
  onMakeFirstToClaim?: (batch: WmsBatch) => void;
}) {
  const isPending = batch.status === 'pending';
  const isPicking = batch.status === 'picking';
  const isPickComplete = batch.status === 'pick_complete';
  const isPacking = batch.status === 'packing';
  // Batch packed_by is analytics only. The queue decides ownership per order.
  const ownsPack = false;
  // SF-PICK-ASSIGN-01 — nobody enters another operator's Pick session. A
  // claimed batch is offered to someone else only as an explicit, idle-gated
  // "Take over", and pending work reserved for someone else has no Start.
  const assignee = batch.assigned_operator_id ?? null;
  const ownsPick = isPicking && currentUserId != null && batch.picked_by === currentUserId;
  const pendingReservedForOther = isPending && assignee !== null && assignee !== currentUserId;
  const reservedForOther = assignee !== null && assignee !== currentUserId && assignee !== batch.picked_by;
  const canTakeOver = isPicking && !ownsPick && batch.recovery_eligible === true && !reservedForOther;
  const ctaLabel = isPending ? (pendingReservedForOther ? null : 'Start picking →')
    : isPicking ? (ownsPick ? 'Continue picking →' : canTakeOver ? 'Take over →' : null)
    : isPickComplete ? 'Start packing →'
    : isPacking ? 'Choose Pack order →'
    : null;
  const assignmentLine = describePickAssignment(batch, currentUserId);
  const showAssignMenu = Boolean(canAssignPick) && (isPending || (isPicking && batch.recovery_eligible === true));
  const [assignMenuAnchor, setAssignMenuAnchor] = useState<HTMLElement | null>(null);
  const assignMenu = showAssignMenu ? (
    <>
      <IconButton
        size="small"
        aria-label="Pick batch options"
        data-testid={`pick-batch-menu-${batch.pick_batch_id}`}
        onClick={(e) => setAssignMenuAnchor(e.currentTarget)}
        sx={{ flexShrink: 0, ml: 0.5 }}
      >
        <MoreVertical size={16} />
      </IconButton>
      <Menu anchorEl={assignMenuAnchor} open={Boolean(assignMenuAnchor)} onClose={() => setAssignMenuAnchor(null)}>
        <MenuItem onClick={() => { setAssignMenuAnchor(null); onAssignRequest?.(batch); }}>
          {assignee === null && isPending ? 'Assign to…' : isPicking ? 'Reassign idle batch…' : 'Reassign…'}
        </MenuItem>
        {(assignee !== null || isPicking) && (
          <MenuItem onClick={() => { setAssignMenuAnchor(null); onMakeFirstToClaim?.(batch); }}>
            Make first one to claim
          </MenuItem>
        )}
      </Menu>
    </>
  ) : null;
  const ctaEmphasis: OverviewWorkCtaEmphasis = ownsPick || ownsPack ? 'primary' : 'secondary';
  const workload = orderCount != null
    ? `${orderCount} ${orderCount === 1 ? 'order' : 'orders'}`
    : `${batch.total_line_items} ${batch.total_line_items === 1 ? 'line' : 'lines'}`;
  const progress = isPacking ? `${batch.units_packed}/${batch.total_units} packed`
    : isPickComplete ? (batch.pick_completed_at
      ? `Picked ${new Date(batch.pick_completed_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
      : 'Picked')
    : `${batch.units_picked}/${batch.total_units} picked`;
  const owner = isPacking ? batch.packer_name : isPicking ? batch.picker_name : null;
  // PARITY-02 — current-user active work: own Pick custody (picking +
  // picked_by) or own Pack custody (packing + packed_by). Nothing else.
  const isCurrent = board && currentUserId != null && (
    (isPicking && batch.picked_by === currentUserId) || ownsPack
  );
  const openFromCta = () => {
    if (isPending || isPicking) onOpenPick(batch.pick_batch_id);
    else if (isPickComplete || isPacking) onOpenPack(batch.pick_batch_id);
  };

  if (board) {
    return (
      <Box component="article" aria-label={`Batch ${batch.pick_batch_id.slice(0, 8).toUpperCase()}`}
        data-surface="raised"
        data-emphasis={isCurrent ? 'current' : undefined}
        data-work-state={isPicking || isPacking ? 'ongoing' : 'fresh'}
        {...OVERVIEW_WORK_DATA}
        sx={{
          ...OVERVIEW_WORK_CARD_SX,
          bgcolor: isCurrent ? 'var(--accent-ghost)' : 'var(--surface)',
          borderColor: isCurrent ? 'var(--accent-border)' : 'var(--rule)',
        }}
      >
        <Box sx={{ minWidth: 0 }}>
          <Typography sx={{ ...OVERVIEW_WORK_TITLE_SX, fontSize: 13, fontWeight: 500, color: 'var(--ink)' }}>
            Batch <Box component="span">{batch.pick_batch_id.slice(0, 8).toUpperCase()}</Box>
          </Typography>
          <Typography sx={{ mt: 0.5, fontSize: 12, fontWeight: 400, color: 'var(--ink-3)', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }}>
            {workload} · {batch.total_units} {batch.total_units === 1 ? 'unit' : 'units'}
            {isPickComplete && ` · ${progress}`}
          </Typography>
          {owner && (
            <Typography sx={{ mt: 0.25, fontSize: 12, fontWeight: 400, color: 'var(--ink-3)', overflowWrap: 'anywhere' }}>
              {isPacking ? 'Packer' : 'Picker'}: {owner}
            </Typography>
          )}
          {assignmentLine && (
            <Typography data-testid={`pick-assignment-${batch.pick_batch_id}`}
              sx={{ mt: 0.25, fontSize: 12, fontWeight: 400, color: 'var(--ink-3)', overflowWrap: 'anywhere' }}>
              {assignmentLine}
            </Typography>
          )}
          {isPicking && <OverviewWorkProgress completed={batch.units_picked} total={batch.total_units} verb="picked" />}
          {isPacking && <OverviewWorkProgress completed={batch.units_packed} total={batch.total_units} verb="packed" />}
        </Box>
        {ctaLabel ? (
          <Box sx={OVERVIEW_WORK_ACTION_SX}>
            <Box component="button" type="button" onClick={openFromCta}
              data-size="overview-work-action"
              data-emphasis={ctaEmphasis}
              sx={{
                ...OVERVIEW_WORK_CTA_EMPHASIS_SX[ctaEmphasis], fontFamily: 'inherit',
                fontWeight: 600, borderRadius: '6px',
                cursor: 'pointer',
                ...OVERVIEW_WORK_CTA_SX,
                '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: 2 },
                '&:hover': { opacity: 0.88 },
              }}
            >{ctaLabel}</Box>
            {assignMenu}
          </Box>
        ) : isPacking ? (
          <Box sx={OVERVIEW_WORK_ACTION_SX}>
            <Typography sx={{ fontSize: 12, fontWeight: 400, color: 'var(--ink-2)' }}>
              Packing in progress
            </Typography>
          </Box>
        ) : assignMenu ? (
          <Box sx={OVERVIEW_WORK_ACTION_SX}>{assignMenu}</Box>
        ) : null}
      </Box>
    );
  }

  return (
    <Box component="article" aria-label={`Batch ${batch.pick_batch_id.slice(0, 8).toUpperCase()}`}
      data-surface="raised"
      sx={{
      bgcolor: 'var(--surface)', border: '1px solid var(--rule)', borderRadius: '10px',
      px: 2, py: 1.5, mb: 1,
      display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1.5,
    }}>
      <Box sx={{ flex: '1 1 220px', minWidth: 0 }}>
        <Typography sx={{ fontSize: 13, fontWeight: 500, color: 'var(--ink)' }}>
          Batch <Box component="span">{batch.pick_batch_id.slice(0, 8).toUpperCase()}</Box>
        </Typography>
        <Typography sx={{ mt: 0.5, fontSize: 12, fontWeight: 400, color: 'var(--ink-3)', fontVariantNumeric: 'tabular-nums' }}>
          {workload} · {batch.total_units} {batch.total_units === 1 ? 'unit' : 'units'} · {progress}
        </Typography>
        {owner && (
          <Typography sx={{ mt: 0.5, fontSize: 12, fontWeight: 400, color: 'var(--ink-3)' }}>
            {isPacking ? 'Packer' : 'Picker'}: {owner}
          </Typography>
        )}
        {assignmentLine && (
          <Typography data-testid={`pick-assignment-${batch.pick_batch_id}`}
            sx={{ mt: 0.25, fontSize: 12, fontWeight: 400, color: 'var(--ink-3)', overflowWrap: 'anywhere' }}>
            {assignmentLine}
          </Typography>
        )}
      </Box>
      {ctaLabel ? (
        <Box component="button" type="button"
          onClick={openFromCta}
          sx={{
            ...WMS_TIER1_ACTION_SX, fontFamily: 'inherit',
            fontSize: 11, fontWeight: 600, border: 'none', borderRadius: '6px',
            px: 1.25, py: 0.5, cursor: 'pointer',
            '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: 2 },
            '&:hover': { opacity: 0.88 },
          }}
        >{ctaLabel}</Box>
      ) : isPacking ? (
        <Typography sx={{ fontSize: 12, fontWeight: 400, color: 'var(--ink-2)' }}>
          Packing in progress
        </Typography>
      ) : null}
      {assignMenu}
    </Box>
  );
});

/**
 * STOW TASK CARD
 * --------------
 * Displays a pending stow task — stock that needs to be put away.
 * Triggered by: inbound receive close, cancelled order mid-pick.
 */
/**
 * STOW-LIFECYCLE-02 — assignment status copy.
 * Visibility filtering (WmsModuleFT2Inner) already ensures an operator only
 * ever receives a card they may act on; this only decides the exact wording.
 */
function describeStowAssignment(task: WmsStowTask, currentUserId?: number | null): string {
  if (task.status === 'in_progress') return 'In progress';
  if (task.assigned_operator_id === null) return 'First one to claim';
  if (task.assigned_operator_id === currentUserId) return 'Assigned to you';
  return `Assigned to ${task.assigned_operator_name ?? 'operator'}`;
}

const StowTaskCard = memo(function StowTaskCard({
  task,
  currentUserId,
  canAssignStow,
  onOpen,
  onAssignRequest,
  onMakeFirstToClaim,
  board = false,
}: {
  task: WmsStowTask;
  currentUserId?: number | null;
  /** Advisory only — backend wms:stow:assign remains authoritative (see J). */
  canAssignStow?: boolean;
  onOpen: (taskId: string) => void;
  onAssignRequest?: (task: WmsStowTask) => void;
  onMakeFirstToClaim?: (task: WmsStowTask) => void;
  /** PARITY-02: rendered inside the management pipeline board. */
  board?: boolean;
}) {
  const triggerLabel = task.trigger === 'order_cancelled_mid_pick' ? 'Cancelled pick' : 'Inbound receive';

  // STOW-CARD-CTA-01 — the card is an entry point, never a confirm.
  //
  // Previously an in_progress task took a direct onConfirmStow(id) branch
  // that passed neither quantity nor LSU. Inbound stow survived it only via
  // the legacy no-LSU fallback in confirmStow; order_cancelled_mid_pick
  // hard-requires an LSU scan (stow.service.ts) and could never complete.
  // Once claimed, a task had no route back into the scan session at all.
  //
  // StowSessionPage already loads both pending and in_progress tasks, and
  // the session-entry callback only writes a URL param, so a single route
  // is safe for every status. The claim fires inside the session at the
  // location-scan step, which is why the old 'Claim & stow' label was
  // describing the session, not this button.
  const isClaimed = task.status === 'in_progress';

  // STOW-LIFECYCLE-02 — an operator must never see a Start button for a task
  // assigned to somebody else. Visibility filtering keeps this card off an
  // operator's list entirely for that case; owner/admin may still see it (to
  // manage assignment) but gets no execution CTA either — assignment is not
  // a takeover path.
  const assignedToOther =
    task.status === 'pending' &&
    task.assigned_operator_id !== null &&
    task.assigned_operator_id !== currentUserId;

  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const showMenu = Boolean(canAssignStow) && task.status === 'pending';
  // PARITY-02 — current-user active work: own claimed in-progress stow. On the
  // board, accent marks only that; elsewhere the card keeps its prior styling.
  const isCurrent = board && currentUserId != null && isClaimed && task.claimed_by === currentUserId;
  const accentOn = !board || isCurrent;
  const menuNode = showMenu ? (
      <>
        <IconButton
          size="small"
          aria-label="Stow task options"
          data-testid={`stow-task-menu-${task.stow_task_id}`}
          onClick={(e) => setMenuAnchor(e.currentTarget)}
          sx={{ flexShrink: 0, ml: 0.5 }}
        >
          <MoreVertical size={16} />
        </IconButton>
        <Menu
          anchorEl={menuAnchor}
          open={Boolean(menuAnchor)}
          onClose={() => setMenuAnchor(null)}
        >
          {task.assigned_operator_id === null ? (
            <MenuItem
              onClick={() => {
                setMenuAnchor(null);
                onAssignRequest?.(task);
              }}
            >
              Assign to…
            </MenuItem>
          ) : [
            <MenuItem
              key="reassign"
              onClick={() => {
                setMenuAnchor(null);
                onAssignRequest?.(task);
              }}
            >
              Reassign…
            </MenuItem>,
            <MenuItem
              key="unassign"
              onClick={() => {
                setMenuAnchor(null);
                onMakeFirstToClaim?.(task);
              }}
            >
              Make first one to claim
            </MenuItem>,
          ]}
        </Menu>
      </>
  ) : null;

  if (board) {
    return (
      <Box
        data-surface="raised"
        data-emphasis={isCurrent ? 'current' : undefined}
        data-work-state={isClaimed ? 'ongoing' : 'fresh'}
        {...OVERVIEW_WORK_DATA}
        sx={{
          ...OVERVIEW_WORK_CARD_SX,
          bgcolor: isCurrent ? 'var(--accent-ghost)' : 'var(--surface)',
          borderColor: isCurrent ? 'var(--accent-border)' : 'var(--rule)',
        }}
      >
        <Box sx={{ minWidth: 0 }}>
          <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.5, minWidth: 0 }}>
            <Typography sx={{ ...OVERVIEW_WORK_TITLE_SX, flex: 1, minWidth: 0, fontSize: 13, fontWeight: 500, color: 'var(--ink)' }}>
              {task.product_title ?? task.variant_title ?? task.sku ?? task.lasyncro_variant_id.slice(0, 8).toUpperCase()}
            </Typography>
            {menuNode}
          </Box>
          <Typography sx={{ mt: 0.5, fontSize: 12, fontWeight: 400, color: 'var(--ink-3)', overflowWrap: 'anywhere' }}>
            {[task.sku, `Qty ${task.quantity}`, task.location_code ?? 'No location', triggerLabel].filter(Boolean).join(' · ')}
          </Typography>
          {isClaimed && <OverviewWorkProgress completed={task.quantity_placed} total={task.quantity} verb="put away" />}
          <Box sx={{ mt: 0.75, display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
            <Box sx={{ px: 1, py: 0.25, bgcolor: accentOn ? 'var(--accent-ghost)' : 'var(--bg)', border: '0.5px solid', borderColor: accentOn ? 'var(--accent-border)' : 'var(--rule-2)', borderRadius: '100px' }}>
              <Typography sx={{ fontSize: 10.5, fontWeight: 600, color: accentOn ? 'var(--accent)' : 'var(--ink-2)', letterSpacing: '0.04em' }}>
                {describeStowAssignment(task, currentUserId)}
              </Typography>
            </Box>
          </Box>
        </Box>
        {!assignedToOther && (
          <Box sx={OVERVIEW_WORK_ACTION_SX}>
            <Box
              component="button"
              onClick={() => onOpen(task.stow_task_id)}
              data-size="overview-work-action"
              data-emphasis={isClaimed ? 'primary' : 'secondary'}
              sx={{
                ...OVERVIEW_WORK_CTA_EMPHASIS_SX[isClaimed ? 'primary' : 'secondary'], fontFamily: 'inherit',
                fontWeight: 600, borderRadius: '6px',
                cursor: 'pointer',
                ...OVERVIEW_WORK_CTA_SX,
                '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: 2 },
                '&:hover': { opacity: 0.88 },
              }}
            >
              {isClaimed ? 'Resume stow →' : 'Start stow →'}
            </Box>
          </Box>
        )}
      </Box>
    );
  }

  return (
    <Box
      data-surface="raised"
      sx={{
      bgcolor: 'var(--surface)',
      border: '1px solid',
      borderColor: 'var(--accent-border)',
      borderRadius: '14px',
      p: '18px 20px',
      mb: 1.5,
    }}>
      {/* HEADER */}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mb: 1.25 }}>
        {task.image_url ? (
          <Box component="img" src={task.image_url} alt="" sx={{ width: 40, height: 40, objectFit: 'cover', borderRadius: '8px', flexShrink: 0 }} />
        ) : (
          <Box sx={{ width: 40, height: 40, borderRadius: '8px', bgcolor: accentOn ? 'var(--accent-ghost)' : 'var(--bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <Package size={18} color={accentOn ? 'var(--accent)' : 'var(--ink-3)'} />
          </Box>
        )}
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography sx={{ fontSize: 13.5, fontWeight: 500, color: 'var(--ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {task.product_title ?? task.variant_title ?? task.sku ?? task.lasyncro_variant_id.slice(0, 8).toUpperCase()}
          </Typography>
          {task.sku && (
            <Typography sx={{ fontSize: 11.5, fontWeight: 400, color: 'var(--ink-3)', mt: 0.25 }}>{task.sku}</Typography>
          )}
        </Box>
        <Box sx={{ px: 1, py: 0.375, bgcolor: accentOn ? 'var(--accent-ghost)' : 'var(--bg)', border: '0.5px solid', borderColor: accentOn ? 'var(--accent-border)' : 'var(--rule-2)', borderRadius: '100px', flexShrink: 0 }}>
          <Typography sx={{ fontSize: 10.5, fontWeight: 600, color: accentOn ? 'var(--accent)' : 'var(--ink-2)', letterSpacing: '0.04em' }}>
            {describeStowAssignment(task, currentUserId)}
          </Typography>
        </Box>

        {menuNode}
      </Box>

      {/* METADATA */}
      <Box sx={{ display: 'flex', gap: 2, mb: 2, flexWrap: 'wrap' }}>
        <Typography sx={{ fontSize: 12, fontWeight: 400, color: 'var(--ink-3)' }}>Qty: {task.quantity}</Typography>
        <Typography sx={{ fontSize: 12, fontWeight: 400, color: 'var(--ink-3)' }}>Location: {task.location_code ?? 'Unassigned'}</Typography>
        <Typography sx={{ fontSize: 12, fontWeight: 400, color: 'var(--ink-3)' }}>Source: {triggerLabel}</Typography>
      </Box>

      {/* CTA — withheld for a task assigned to somebody else (see J: never a
          silent takeover path). Owner/admin manage such a task only via ⋮. */}
      {!assignedToOther && (
        <Box
          component="button"
          onClick={() => onOpen(task.stow_task_id)}
          sx={{
            width: '100%', fontSize: 12, fontWeight: 600,
            color: 'var(--accent-ink)', bgcolor: 'var(--accent)',
            border: 'none', borderRadius: '6px',
            py: 1.25, cursor: 'pointer',
            '&:hover': { opacity: 0.88 },
            transition: 'opacity 0.15s ease',
          }}
        >
          {isClaimed ? 'Resume stow →' : 'Start stow →'}
        </Box>
      )}
    </Box>
  );
});

export type WmsOpenReceiveJob = {
  receive_job_id: string;
  status: string;
  assigned_operator_id: number | null;
  assigned_operator_name?: string | null;
  started_at?: string | null;
  closed_at?: string | null;
  supplier_name: string;
  po_id: string;
  po_number?: number | null;
  total_units: number;
  total_variants: number;
};

/**
 * RECEIVE WORK CARD
 * -----------------
 * GH-1143 RECEIVE-REASSIGN-UI-01 — own assigned work keeps the existing
 * Open/Resume execution CTA unchanged. A pending/unstarted job assigned to
 * another operator (visible only when canReassignReceive, via the
 * visibility projection in WmsModuleFT2Inner) gets no execution CTA at all
 * — only a contextual ⋮ → Reassign… management affordance, mirroring
 * STOW-LIFECYCLE-02's StowTaskCard menu.
 */
const ReceiveWorkCard = memo(function ReceiveWorkCard({
  job,
  isOwnJob,
  canManageAssignment,
  onOpen,
  onReassignRequest,
  board = false,
}: {
  job: WmsOpenReceiveJob;
  isOwnJob: boolean;
  canManageAssignment: boolean;
  onOpen: (jobId: string) => void;
  onReassignRequest?: (job: WmsOpenReceiveJob) => void;
  /** PARITY-02: rendered inside the management pipeline board. */
  board?: boolean;
}) {
  const started = job.status === 'in_progress' || Boolean(job.started_at);
  // PARITY-02 — current-user active work: started_at != null on a job assigned
  // to the current user (isOwnJob; an unassigned job is never "own").
  const isCurrent = board && isOwnJob && job.assigned_operator_id !== null && job.started_at != null;
  const showAssignmentMenu =
    canManageAssignment &&
    job.status === 'pending' &&
    !job.started_at &&
    !job.closed_at;
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const menuNode = showAssignmentMenu ? (
      <>
        <IconButton
          size="small"
          aria-label="Receive job options"
          data-testid={`receive-job-menu-${job.receive_job_id}`}
          onClick={(e) => setMenuAnchor(e.currentTarget)}
          sx={{ flexShrink: 0 }}
        >
          <MoreVertical size={16} />
        </IconButton>
        <Menu
          anchorEl={menuAnchor}
          open={Boolean(menuAnchor)}
          onClose={() => setMenuAnchor(null)}
        >
          <MenuItem
            onClick={() => {
              setMenuAnchor(null);
              onReassignRequest?.(job);
            }}
          >
            Reassign…
          </MenuItem>
        </Menu>
      </>
  ) : null;
  if (board) {
    const ownership = isOwnJob ? 'Assigned to you' : `Assigned to ${job.assigned_operator_name ?? 'another operator'}`;
    const lifecycle = isOwnJob && started ? 'In progress' : 'Not started';
    // PARITY-02 compact card: identity → one metadata line → ownership/state →
    // one action. "Continue receiving shipment" is dropped: it restated the
    // Resume receive CTA. The not-started guidance is kept (claim is a
    // distinct step from assignment, GH-1109).
    return (
      <Box
        data-testid={`receive-work-card-${job.receive_job_id}`}
        data-surface="raised"
        data-emphasis={isCurrent ? 'current' : undefined}
        {...OVERVIEW_WORK_DATA}
        sx={{
          ...OVERVIEW_WORK_CARD_SX,
          bgcolor: isCurrent ? 'var(--accent-ghost)' : 'var(--surface)',
          borderColor: isCurrent ? 'var(--accent-border)' : 'var(--rule)',
        }}
      >
        <Box sx={{ minWidth: 0 }}>
          {/* WMS-OPS-MODAL-PARITY-01 — ⋮ sits top-right of the identity row,
              matching the Put away card; the CTA stays in the action row. */}
          <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.5, minWidth: 0 }}>
            <Typography sx={{ ...OVERVIEW_WORK_TITLE_SX, flex: 1, minWidth: 0, fontSize: 13, fontWeight: 600, color: 'var(--ink)' }}>
              {job.supplier_name}
            </Typography>
            {menuNode}
          </Box>
          <Typography sx={{ mt: 0.25, fontSize: 12, color: 'var(--ink-3)', overflowWrap: 'anywhere' }}>
            {job.po_number == null ? 'PO reference unavailable' : `PO-${job.po_number}`}
            {' · '}
            {job.total_variants} {job.total_variants === 1 ? 'product' : 'products'}
            {' · '}
            {job.total_units} {job.total_units === 1 ? 'unit' : 'units'}
          </Typography>
          <Box sx={{ mt: 0.5, display: 'flex', flexWrap: 'wrap', gap: 0.5, minWidth: 0 }}>
            {[ownership, lifecycle].map((label) => (
              <Box component="span" key={label} sx={{
                px: 0.75, py: 0.25, borderRadius: '6px',
                border: '1px solid var(--rule-2)', bgcolor: 'var(--bg)',
                fontSize: 11.5, fontWeight: 500, color: 'var(--ink-2)', overflowWrap: 'anywhere',
              }}>
                {label}
              </Box>
            ))}
          </Box>
          {!(isOwnJob && started) && (
            <Typography sx={{ mt: 0.25, fontSize: 11.5, color: 'var(--ink-4)', overflowWrap: 'anywhere' }}>
              {isOwnJob ? 'Review shipment and claim Receive' : 'Pending — manage assignment'}
            </Typography>
          )}
        </Box>
        {isOwnJob && (
          <Box sx={OVERVIEW_WORK_ACTION_SX}>
            <Button
              variant={started ? 'contained' : 'outlined'}
              disableElevation
              size="small"
              onClick={() => onOpen(job.receive_job_id)}
              data-size="overview-work-action"
              data-emphasis={started ? 'primary' : 'secondary'}
              sx={{
                ...OVERVIEW_WORK_CTA_SX,
                ...(started
                  ? OVERVIEW_WORK_CTA_EMPHASIS_SX.primary
                  : { borderColor: 'var(--rule)', color: 'var(--accent-text)' }),
                borderRadius: '6px',
                fontWeight: 600,
              }}
            >
              {started ? 'Resume receive →' : 'Open receive →'}
            </Button>
          </Box>
        )}
      </Box>
    );
  }

  return (
    <Box
      data-testid={`receive-work-card-${job.receive_job_id}`}
      data-surface="raised"
      sx={{
        border: '1px solid var(--rule)',
        borderRadius: '10px',
        bgcolor: 'var(--surface)',
        px: 2,
        py: 1.5,
        mb: 1,
        '&:last-child': { mb: 0 },
      }}
    >
      <Box
        sx={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 2,
        }}
      >
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Typography sx={{ fontSize: 14, fontWeight: 600, color: 'var(--ink)' }}>
            {job.supplier_name}
          </Typography>

          <Typography sx={{ mt: 0.25, fontSize: 12, color: 'var(--ink-3)' }}>
            {job.po_number == null ? 'PO reference unavailable' : `PO-${job.po_number}`}
            {' · '}
            {job.total_variants} {job.total_variants === 1 ? 'product' : 'products'}
            {' · '}
            {job.total_units} {job.total_units === 1 ? 'unit' : 'units'}
          </Typography>

          <Typography sx={{ mt: 0.75, fontSize: 11.5, fontWeight: 500, color: 'var(--ink-2)' }}>
            {isOwnJob
              ? (started ? 'Assigned to you · In progress' : 'Assigned to you · Not started')
              : `Assigned to ${job.assigned_operator_name ?? 'another operator'} · Not started`}
          </Typography>

          <Typography sx={{ mt: 0.25, fontSize: 11.5, color: 'var(--ink-4)' }}>
            {isOwnJob
              ? (started ? 'Continue receiving shipment' : 'Review shipment and claim Receive')
              : 'Pending — manage assignment'}
          </Typography>
        </Box>

        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 0.5,
            flexShrink: 0,
          }}
        >
          {isOwnJob && (
            <Button
              variant="outlined"
              size="small"
              onClick={() => onOpen(job.receive_job_id)}
              sx={{
                flexShrink: 0,
                borderColor: 'var(--rule)',
                color: 'var(--accent-text)',
                borderRadius: '6px',
                fontWeight: 600,
              }}
            >
              {started ? 'Resume receive' : 'Open receive'}
            </Button>
          )}

          {menuNode}
        </Box>
      </Box>
    </Box>
  );
});

export interface PackFreeScanLineItem {
  lasyncro_line_item_id: string;
  lasyncro_variant_id: string;
  product_title: string;
  quantity: number;
  image_url: string | null;
  sku: string | null;
  packed_quantity: number;
  packable_quantity: number;
  pack_scanned: boolean;
  has_tracked_unit: boolean;
  lsu_required_quantity?: number;
  lsu_outstanding_quantity?: number;
  generic_remaining_quantity?: number;
}

/** SF-SHIP-S2 — the order's server-authoritative parcel view (S1 readOrderParcels). */
export interface PackParcelView {
  mode: 'parcel' | 'legacy';
  active_parcel: { id: string; sequence: number } | null;
  parcels: Array<{
    id: string; sequence: number; status: 'open' | 'closed' | 'discarded' | string; closure_basis: string | null;
    packaging_profile_id?: string | null;
    lines: Array<{ lasyncro_line_item_id: string; quantity: number; exact_units: string[] }>;
  }>;
  readiness?: unknown;
  /** Deployment switch: "New package" is offered only when the server would accept it. */
  multi_parcel_enabled?: boolean;
}

/** SF-SHIP-S2 — a merchant packaging profile (S1 packaging_profiles API, read-only here). */
export interface PackPackagingProfile {
  id: string; name: string; packaging_type: string; active: boolean;
  /** S3 C02: the shop's default packaging (new packages start with it). */
  is_default?: boolean;
  length_mm?: number | null; width_mm?: number | null; height_mm?: number | null;
}

/**
 * Shape of POST /wms/pack/free-scan LSU- happy-path response (WEB-PACK-02),
 * and of POST /wms/batch/:batchId/pack/orders/:orderId/open
 * (SF-PACK-GENERIC-ENTRY-01: 'order_opened', no unit).
 */
export interface PackFreeScanResult {
  registration_recovery?: PackRegistrationRecovery;
  type: 'unit_resolved' | 'order_opened';
  pack_session?: PackSession | null;
  session_started?: boolean;
  decision_only?: boolean;
  pick_batch_id: string;
  lasyncro_unit_id: string | null;
  /** SF-PACK-GENERIC-ENTRY-01 — the order's invoice already printed (resume). */
  invoice_printed?: boolean;
  lasyncro_order_id: string;
  order_complete: boolean;
  /** SF-PACK-UX-01 — server-authoritative: the order is now `packed`. */
  order_packed?: boolean;
  batch_complete?: boolean;
  auto_claimed: boolean;
  has_carrier_label: boolean;
  variant: { variant_title: string; sku: string | null; image_url: string | null } | null;
  order: {
    lasyncro_order_id: string;
    external_order_id: string;
    external_order_name?: string | null;
    wms_barcode: string | null;
    total_price: number;
    currency: string;
    shipping_name: string | null;
    shipping_address1: string | null;
    shipping_city: string | null;
    shipping_zip: string | null;
    shipping_country_code: string | null;
  } | null;
  line_items: {
    lasyncro_line_item_id: string;
    lasyncro_variant_id: string;
    product_title: string;
    /** SF-PACK-INTEGRATION-F10: catalog variant title; absent on older payloads. */
    variant_title?: string | null;
    quantity: number;
    image_url: string | null;
    sku: string | null;
    /** S8.4 D05: display-only vetted product barcode; null when absent or ambiguous. Never sent as evidence. */
    barcode?: string | null;
    packed_quantity: number;
    packable_quantity: number;
    pack_scanned: boolean;
    has_tracked_unit: boolean;
    /** Option D (SF-PACK-LSU-ENFORCEMENT-01): server-confirmed requirements. */
    lsu_required_quantity?: number;
    lsu_outstanding_quantity?: number;
    generic_remaining_quantity?: number;
    /** SF-PACK-UI-INTEGRATION-001 — unresolved Pick shortages linkable into the recovery cycle. */
    open_shortages?: { source_exception_id: string; exception_type: string; deficit: number }[];
  }[];
  /** SF-PACK-UI-INTEGRATION-001 — the order's open Pack exception cycle, if any. */
  exception_cycle_id?: string | null;
  /** SF-SHIP-S2 — parcel view (open/resume and every committed scan); absent on older payloads. */
  parcels?: PackParcelView | null;
}

export type PackFreeScanApiResponse =
  | PackFreeScanResult
  | { type: 'packed'; lasyncro_order_id: string; external_order_id: string; external_order_name?: string | null; pick_batch_id: string; batch_complete: boolean }
  /**
   * SF-SHIP-S7 — `returnJobId` is null only when `ambiguous` is true: the order has several packages
   * expected back from the carrier and the server resolved none of them. The operator names the
   * package in their hands and the same scan is sent again with that `returnJobId`.
   */
  | { type: 'return'; lasyncro_order_id: string; returnJobId: string | null; status: string; isNew: boolean; claimedByOther: boolean;
      ambiguous?: boolean; candidates?: Array<{ returnJobId: string; parcelSequence: number | null }> }
  | { error: string; message: string };

const CountingTaskCard = memo(function CountingTaskCard({
  task,
  onOpen,
  currentUserId,
  canReassignCount,
  onReassignRequest,
}: {
  task: CountingTask;
  onOpen: (task: CountingTask) => void;
  currentUserId?: number | null;
  /** RECOUNT-CLAIM-ABANDONED-131: advisory only — backend is authoritative. */
  canReassignCount?: boolean;
  onReassignRequest?: (task: CountingTask) => void;
}) {
  const continuing =
    task.status === 'claimed' || task.status === 'counting';

  // RECOUNT-RESUME-POSITION-72: operators may only start/resume work they own.
  // Owner/admin takeover or reassignment must be explicit.
  const assignedToOther =
    task.status === 'dispatched' &&
    task.assigned_to !== null &&
    task.assigned_to !== currentUserId;

  const claimedByOther =
    continuing &&
    task.claimed_by !== null &&
    task.claimed_by !== currentUserId;

  const blockedByOwnership = assignedToOther || claimedByOther;

  // RECOUNT-CLAIM-ABANDONED-131: only on another operator's active
  // (claimed/counting) claim — never dispatched, never the viewer's own
  // task, never manual_review/committed (both fall outside `continuing`).
  const showReassign = Boolean(canReassignCount) && claimedByOther;

  return (
    <Box sx={{
      bgcolor: 'var(--surface)',
      border: '1px solid var(--rule)',
      borderRadius: '12px',
      p: '16px 18px',
      mb: 1.25,
      display: 'flex',
      alignItems: 'center',
      gap: 2,
    }}>
      <Box sx={{ minWidth: 0, flex: 1 }}>
        <Typography sx={{
          fontSize: 14,
          fontWeight: 600,
          color: 'var(--ink)',
        }}>
          {task.label}
        </Typography>

        <Typography sx={{
          fontSize: 12,
          fontWeight: 400,
          color: 'var(--ink-3)',
          mt: 0.375,
        }}>
          {/* GH-1341: name the work instead of an unexplained "checks" count. */}
          {task.purpose === 'opening_inventory'
            ? 'Opening inventory'
            : `${task.line_count} ${task.line_count === 1 ? 'item' : 'items'} to count`}
          {task.counted_count > 0
            ? ` · ${task.counted_count} counted`
            : ''}
        </Typography>
      </Box>

      <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 0.5, flexShrink: 0 }}>
        <Button
          variant="contained"
          size="small"
          disabled={blockedByOwnership}
          onClick={() => onOpen(task)}
          sx={{ ...WMS_TIER1_ACTION_SX, flexShrink: 0 }}
        >
          {assignedToOther
            ? 'Assigned'
            : claimedByOther
            ? 'Claimed'
            : continuing
            ? 'Continue'
            : 'Start count'}
        </Button>

        {showReassign && (
          <Button
            variant="outlined"
            size="small"
            onClick={() => onReassignRequest?.(task)}
            sx={{
              borderColor: 'var(--rule)',
              color: 'var(--ink)',
              borderRadius: '6px',
              fontWeight: 600,
              fontSize: 11,
              px: 1,
              py: 0.25,
              minWidth: 'auto',
            }}
          >
            Reassign count
          </Button>
        )}
      </Box>
    </Box>
  );
});

function WorkQueueFamily({
  title,
  summary,
  expanded,
  onToggle,
  children,
  regionLabel,
  sectionId,
}: {
  title: string;
  summary: string;
  expanded: boolean;
  onToggle: () => void;
  children: ReactNode;
  regionLabel?: string;
  sectionId?: string;
}) {
  return (
    <Box
      id={sectionId}
      component={regionLabel ? 'section' : 'div'}
      aria-label={regionLabel}
      sx={{ border: '1px solid var(--rule)', borderRadius: '8px', overflow: 'hidden' }}
    >
      <Box
        component="button"
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        sx={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          gap: 1.5,
          px: 2,
          py: 1.5,
          border: 0,
          bgcolor: 'transparent',
          color: 'var(--ink)',
          font: 'inherit',
          textAlign: 'left',
          cursor: 'pointer',
          '&:hover': { bgcolor: 'var(--bg-2)' },
          '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: -2 },
        }}
      >
        <Typography sx={{ fontSize: 14, fontWeight: 600, color: 'var(--ink)' }}>
          {title}
        </Typography>
        <Typography sx={{ fontSize: 12, fontWeight: 300, color: 'var(--ink-4)' }}>
          {summary}
        </Typography>
        <Box sx={{ flex: 1 }} />
        <ChevronDown
          size={16}
          color="var(--ink-4)"
          style={{
            transform: expanded ? 'rotate(180deg)' : 'none',
            transition: 'transform 150ms ease',
          }}
        />
      </Box>
      <Collapse in={expanded}>
        <Box sx={{ px: 2, pb: 2 }}>
          {children}
        </Box>
      </Collapse>
    </Box>
  );
}

export type OperationsLifecycleStage =
  | 'receive'
  | 'put-away'
  | 'pick'
  | 'pack'
  | 'ship';

/**
 * WMS-OPS-LIFECYCLE-IA-02 — the lifecycle stage IS the queue. One physical
 * lifecycle representation: no separate flow navigation, no separate Work
 * Queue, no scroll-derived active stage. Order is physical order.
 */
const OPERATIONS_LIFECYCLE_STAGES: ReadonlyArray<{
  stage: OperationsLifecycleStage;
  label: string;
}> = [
  { stage: 'receive', label: 'Receive' },
  { stage: 'put-away', label: 'Put away' },
  { stage: 'pick', label: 'Pick' },
  { stage: 'pack', label: 'Pack' },
  { stage: 'ship', label: 'Ship' },
];

/** Overview stages show a bounded preview; View all N opens the full stage list in a modal. */
const STAGE_PREVIEW_LIMIT = 3;
/** WMS-OPS-MODAL-PARITY-01 — full stage task-list modal titles (Ship has no work list). */
const STAGE_LIST_COPY: Record<
  Exclude<OperationsLifecycleStage, 'ship'>,
  { title: string; singular: string; plural: string }
> = {
  receive: {
    title: 'Receive',
    singular: 'receive job',
    plural: 'receive jobs',
  },
  'put-away': {
    title: 'Put away',
    singular: 'put-away task',
    plural: 'put-away tasks',
  },
  pick: {
    title: 'Pick',
    singular: 'pick batch',
    plural: 'pick batches',
  },
  pack: {
    title: 'Pack',
    singular: 'pack batch',
    plural: 'pack batches',
  },
};
/** Operator Up next is a short list of the next actionable work, not a queue. */
const OPERATOR_UP_NEXT_LIMIT = 5;

/**
 * Stage count grain (the region's accessible description is the count seam):
 * Receive counts jobs, Put away stow tasks, Pick batches, and Pack batch/group
 * contexts — never contained orders. This is overview grouping only; Pack
 * execution remains order/parcel authority. Ship is structural: no count.
 */
function describeStageCount(stage: OperationsLifecycleStage, count: number): string {
  switch (stage) {
    case 'receive': return `${count} receive ${count === 1 ? 'job' : 'jobs'}`;
    case 'put-away': return `${count} put-away ${count === 1 ? 'task' : 'tasks'}`;
    case 'pick': return `${count} pick ${count === 1 ? 'batch' : 'batches'}`;
    case 'pack': return `${count} pack ${count === 1 ? 'batch' : 'batches'}`;
    case 'ship': return 'Not tracked in Operations yet';
  }
}

/** WMS-OPS-OWNER-1A-VISUAL-PARITY-02 — canonical SR-only text (px strings: MUI reads numeric 1 as 100%). */
const SR_ONLY_SX = {
  position: 'absolute',
  width: '1px',
  height: '1px',
  p: 0,
  m: '-1px',
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  clipPath: 'inset(50%)',
  whiteSpace: 'nowrap',
  border: 0,
} as const;

const VISUALLY_HIDDEN_SX = {
  position: 'absolute',
  width: 1,
  height: 1,
  p: 0,
  m: '-1px',
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
  border: 0,
} as const;

const STAGE_TEXT_ACTION_SX = {
  border: 0,
  bgcolor: 'transparent',
  color: 'var(--accent-text)',
  font: 'inherit',
  fontSize: 12,
  fontWeight: 600,
  p: 0,
  cursor: 'pointer',
  '&:hover': { opacity: 0.75 },
  '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: 2 },
} as const;

/**
 * One lifecycle stage. Module-level so its DOM node survives parent renders
 * (Ops Console open/close, task-list modal) — never remounted to change state.
 * Stages never own a scroll container; the page owns ordinary scrolling.
 */
function LifecycleStageRegion({
  label,
  count,
  description,
  lead,
  items,
  empty,
  onViewAll,
}: {
  label: string;
  /** null = structural stage (Ship): visible "—", no numeric work count. */
  count: number | null;
  description: string;
  /** Stage-scoped guidance shown above the work (not counted as work). */
  lead?: ReactNode;
  items: ReactNode[];
  empty?: ReactNode;
  onViewAll?: () => void;
}) {
  const descriptionId = useId();
  const visibleItems = items.slice(0, STAGE_PREVIEW_LIMIT);
  const canViewAll = items.length > STAGE_PREVIEW_LIMIT && onViewAll;

  return (
    <Box
      component="section"
      role="region"
      aria-label={label}
      aria-describedby={descriptionId}
      data-surface="canvas"
      sx={{
        // WMS-OPS-OWNER-1A-ALIGNMENT — a column of the shared pipeline board,
        // not a floating card: the board owns surface/border/radius; stages
        // are divided by internal rules only.
        position: 'relative',
        minWidth: 0,
        // PARITY-04: flex column so the stage body (Ship empty state) can fill it.
        display: 'flex',
        flexDirection: 'column',
        p: '14px',
        '&:not(:last-of-type)': { borderRight: '1px solid var(--rule)' },
      }}
    >
      <Box component="span" id={descriptionId} sx={VISUALLY_HIDDEN_SX}>
        {description}
      </Box>

      {/* PARITY-02 — [STAGE NAME] … [COUNT]: compact uppercase name, dominant
          32px count opposite it; 0 and Ship's "—" keep the size but recede. */}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.25 }}>
        <Typography
          component="h2"
          sx={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--ink-3)', whiteSpace: 'nowrap' }}
        >
          {label}
        </Typography>
        <Box sx={{ flex: 1 }} />
        <Typography
          component="span"
          aria-hidden="true"
          sx={{
            fontSize: 32,
            fontWeight: 500,
            lineHeight: 1,
            letterSpacing: '-0.02em',
            color: count === null || count === 0 ? 'var(--ink-4)' : 'var(--ink)',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {count === null ? '—' : count}
        </Typography>
      </Box>

      {lead}

      {visibleItems.length > 0 ? (
        <Box sx={{ display: 'grid', rowGap: 1, minWidth: 0 }}>
          {visibleItems}
        </Box>
      ) : empty}

      {canViewAll && (
        <Box component="button" type="button" onClick={onViewAll} sx={{ ...STAGE_TEXT_ACTION_SX, mt: 0.5, alignSelf: 'flex-start' }}>
          {`View all ${items.length}`}
        </Box>
      )}
    </Box>
  );
}

const NEEDS_ATTENTION_TONE_INK: Record<WmsNeedsAttentionRow['tone'], string> = {
  critical: 'var(--critical-ink)',
  warning: 'var(--warning-ink)',
  info: 'var(--accent)',
};

/** Visually hidden but announced (px strings: MUI reads numeric 1 as 100%). */
const NEEDS_ATTENTION_SR_ONLY_SX = {
  position: 'absolute',
  width: '1px',
  height: '1px',
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
} as const;

/** Rail cell: 18px gutter, separators are CSS borders (never DOM nodes). */
const NEEDS_ATTENTION_CELL_SX = {
  display: 'flex',
  alignItems: 'center',
  gap: 1.25,
  minWidth: 0,
  px: '18px',
  py: { xs: 1.25, md: 0 },
} as const;

/**
 * WMS-OPS-NEEDS-ATTENTION-01 — bounded overview rail (Owner/Admin 1a). Renders
 * the app-supplied canonical NOW projection verbatim: no allowlist, ranking,
 * grouping, routes, alert lifecycle controls or local alert state live here.
 * Each alert cell has one explicit action control; no cell is clickable.
 *
 * md+: one 48px row — [label + count] [alert]×≤3 [History].
 * <md: two-column grid — [label + count | History], then one full-width
 * row per alert. Never horizontally overflows; no cell is hidden for layout.
 */
function NeedsAttentionStrip({
  attention,
  onAction,
  onOpenHistory,
  onOpenAll,
}: {
  attention: WmsNeedsAttention;
  onAction?: (rowId: string) => void;
  onOpenHistory?: () => void;
  onOpenAll?: () => void;
}) {
  const headingId = useId();
  const separator = '1px solid var(--rule)';
  const overflowCount = attention.overflowCount ?? 0;
  const showMore = overflowCount > 0 && !!onOpenAll;
  return (
    <Box
      component="section"
      role="region"
      aria-labelledby={headingId}
      sx={{
        display: 'grid',
        gridTemplateColumns: {
          xs: 'minmax(0, 1fr) auto',
          md: `auto repeat(${attention.rows.length}, minmax(0, 1fr))${showMore ? ' auto' : ''} auto`,
        },
        alignItems: 'stretch',
        minHeight: { md: 48 },
        border: separator,
        borderRadius: '12px',
        bgcolor: 'var(--surface)',
        overflow: 'hidden',
      }}
    >
      <Box sx={{ ...NEEDS_ATTENTION_CELL_SX, gap: 1, gridRow: { xs: 1, md: 'auto' }, gridColumn: { xs: 1, md: 'auto' }, borderRight: { md: separator } }}>
        <Typography
          id={headingId}
          component="h2"
          sx={{ fontSize: 11, fontWeight: 500, lineHeight: 1, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--accent-text)', whiteSpace: 'nowrap' }}
        >
          Needs attention
        </Typography>
        <Typography component="span" sx={{ fontSize: 11, fontWeight: 500, lineHeight: 1, color: 'var(--ink-3)', fontVariantNumeric: 'tabular-nums' }}>
          {attention.total}
        </Typography>
      </Box>

      <Box component="ul" role="list" sx={{ display: 'contents', listStyle: 'none', m: 0, p: 0 }}>
        {attention.rows.map((row, index) => (
          <Box
            component="li"
            key={row.id}
            sx={{
              ...NEEDS_ATTENTION_CELL_SX,
              justifyContent: 'space-between',
              gridColumn: { xs: '1 / -1', md: 'auto' },
              borderTop: { xs: separator, md: 0 },
              borderRight: { md: index < attention.rows.length - 1 || showMore || onOpenHistory ? separator : 0 },
            }}
          >
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.125, minWidth: 0 }}>
              <Box
                component="span"
                aria-hidden="true"
                sx={{ width: 7, height: 7, borderRadius: '50%', flexShrink: 0, bgcolor: NEEDS_ATTENTION_TONE_INK[row.tone] }}
              />
              <Typography sx={{ minWidth: 0, fontSize: 13, lineHeight: 1.2, color: 'var(--ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {row.title}
              </Typography>
              {row.a11yLabel && <Box component="span" sx={NEEDS_ATTENTION_SR_ONLY_SX}>{row.a11yLabel}</Box>}
            </Box>
            <Box
              component="button"
              type="button"
              onClick={() => onAction?.(row.id)}
              sx={{ ...STAGE_TEXT_ACTION_SX, fontWeight: 500, lineHeight: 1, flexShrink: 0, whiteSpace: 'nowrap' }}
            >
              {row.actionLabel} <span aria-hidden="true">→</span>
            </Box>
          </Box>
        ))}
      </Box>

      {/* PARITY-05 — ghost "{n} more" between the last visible row and History. */}
      {showMore && (
        <Box
          sx={{
            ...NEEDS_ATTENTION_CELL_SX,
            gridColumn: { xs: '1 / -1', md: 'auto' },
            borderTop: { xs: separator, md: 0 },
            borderRight: { md: onOpenHistory ? separator : 0 },
          }}
        >
          <Box
            component="button"
            type="button"
            data-emphasis="secondary"
            onClick={onOpenAll}
            sx={{
              ...STAGE_TEXT_ACTION_SX,
              fontWeight: 500,
              lineHeight: 1,
              whiteSpace: 'nowrap',
              px: 1,
              py: 0.5,
              border: '1px solid var(--accent-border)',
              borderRadius: '6px',
              '&:hover': { bgcolor: 'var(--accent-ghost)' },
            }}
          >
            {`${overflowCount} more`}
          </Box>
        </Box>
      )}

      {onOpenHistory && (
        <Box sx={{ ...NEEDS_ATTENTION_CELL_SX, gridRow: { xs: 1, md: 'auto' }, gridColumn: { xs: 2, md: 'auto' } }}>
          <Box
            component="button"
            type="button"
            onClick={onOpenHistory}
            sx={{ ...STAGE_TEXT_ACTION_SX, fontWeight: 500, lineHeight: 1, color: 'var(--ink-3)', whiteSpace: 'nowrap' }}
          >
            History
          </Box>
        </Box>
      )}
    </Box>
  );
}

/** Small empty-state line inside a stage; never a teaching panel. */
function StageEmpty({ children }: { children: ReactNode }) {
  return (
    <Typography sx={{ fontSize: 12, fontWeight: 300, color: 'var(--ink-4)' }}>
      {children}
    </Typography>
  );
}

/**
 * Operations overview Quick Scan resolution — POST /api/v1/wms/scan/resolve.
 * Read-only: it identifies what was scanned and never creates warehouse
 * evidence. Shapes mirror the resolver's response branches.
 */
export type OperationsScanResolution =
  | { type: 'location'; location_code: string; total_variants: number; total_units: number; pending_stow_tasks: number }
  | { type: 'product'; variant_title: string | null; sku: string | null; stage: string; total_on_hand: number; total_available: number }
  | { type: 'invoice_scan' | 'order'; external_order_id: string; external_order_name?: string | null; active_batch: { pick_batch_id: string; status: string } | null }
  | { type: 'unresolved' }
  | { type: 'identified'; result: ScanInfoResponse }
  | QuickScanUnit;

type QuickScanUnit = {
  type: 'unit';
  lasyncro_unit_id: string;
  lasyncro_variant_id: string;
  lasyncro_product_id: string | null;
  product_title: string | null;
  variant_title: string | null;
  sku: string | null;
  image_url: string | null;
  status: string;
  current_location_code: string | null;
  receive: { receive_job_id: string; status: string } | null;
  order: { lasyncro_order_id: string; external_order_id: string | null; external_order_name?: string | null; pick_batch_id: string } | null;
  action: { type: 'stow'; task_id: string } | { type: 'pack'; batch_id: string; order_id: string } | null;
};

const UNIT_STATUS_LABELS: Record<string, string> = {
  received: 'Received', stowed: 'In stock', picked: 'Picked', packed: 'Packed', shipped: 'Shipped',
  held: 'On hold', quarantined: 'In Problem Bin', lost: 'Missing', discarded: 'Discarded', written_off: 'Written off',
};

const SCAN_STAGE_LABELS: Record<string, string> = {
  receiving: 'Receive',
  received: 'Received',
  stow_pending: 'Waiting to put away',
  stowing: 'Putting away',
  picking: 'Pick',
  pick_complete: 'Ready to pack',
  packing: 'Pack',
  stowed: 'In stock',
};

// SF-QUICK-SCAN-ENTITY-MODAL-001 — Quick Scan results are presented in the
// shared EntityDetailModal shell. Shopify's placeholder "Default Title" is
// never product identity, and internal ids (batch UUIDs) stay hidden.
function meaningfulVariantTitle(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.toLowerCase() !== 'default title' ? trimmed : null;
}

function QuickScanRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 2, py: 1, borderBottom: '1px solid var(--rule)', '&:last-of-type': { borderBottom: 'none' } }}>
      <Typography sx={{ fontSize: 12, fontWeight: 300, color: 'var(--ink-3)', flexShrink: 0 }}>{label}</Typography>
      <Typography sx={{ fontSize: 13, fontWeight: 500, color: 'var(--ink-2)', textAlign: 'right', minWidth: 0, overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' }}>
        {children}
      </Typography>
    </Box>
  );
}

function quickScanHeader(result: OperationsScanResolution, selected: number | null = null): { title: string; subtitle?: string } {
  switch (result.type) {
    case 'unit': {
      const status = UNIT_STATUS_LABELS[result.status] ?? result.status.replace(/_/g, ' ');
      return {
        title: result.product_title ?? meaningfulVariantTitle(result.variant_title) ?? 'Unit',
        subtitle: `${result.lasyncro_unit_id} · ${status}`,
      };
    }
    case 'product': {
      const stage = SCAN_STAGE_LABELS[result.stage];
      return { title: meaningfulVariantTitle(result.variant_title) ?? result.sku ?? 'Product', subtitle: stage };
    }
    case 'location':
      return { title: `Bin ${result.location_code}`, subtitle: 'Location' };
    case 'invoice_scan':
    case 'order':
      return { title: `Order ${orderReference(result.external_order_name, result.external_order_id, null)}`, subtitle: 'Order' };
    case 'identified': {
      const match = result.result.matches.length === 1 ? result.result.matches[0] : selected != null ? result.result.matches[selected] : undefined;
      return match
        ? { title: scanMatchName(match), subtitle: scanMatchKindLabel(match) }
        : { title: `${result.result.matches.length} matches`, subtitle: 'Choose one' };
    }
    default:
      return { title: 'No match' };
  }
}

function QuickScanResultBody({ result }: { result: OperationsScanResolution }) {
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  switch (result.type) {
    case 'unit': {
      const variant = meaningfulVariantTitle(result.variant_title);
      const details = [result.product_title && variant !== result.product_title ? variant : null, result.sku]
        .filter(Boolean).join(' · ');
      return (
        <Box role="status" sx={{ display: 'flex', alignItems: 'flex-start', gap: 2, flexWrap: 'wrap' }}>
          {result.image_url && (
            <Box component="img" src={result.image_url} alt="" sx={{ width: 64, height: 64, objectFit: 'cover', borderRadius: '10px', border: '1px solid var(--rule)', flexShrink: 0 }} />
          )}
          <Box sx={{ flex: '1 1 220px', minWidth: 0 }}>
            {details && <Typography sx={{ fontSize: 13, fontWeight: 500, color: 'var(--ink-2)', mb: 0.5 }}>{details}</Typography>}
            <QuickScanRow label="Location">
              {result.current_location_code ? `Location ${result.current_location_code}` : 'No location recorded'}
            </QuickScanRow>
            {result.order?.external_order_id && <QuickScanRow label="Order">{`Order ${orderReference(result.order.external_order_name, result.order.external_order_id, null)}`}</QuickScanRow>}
          </Box>
        </Box>
      );
    }
    case 'product':
      return (
        <Box role="status">
          {result.sku && <QuickScanRow label="SKU">{result.sku}</QuickScanRow>}
          <QuickScanRow label="On hand">{result.total_on_hand}</QuickScanRow>
          <QuickScanRow label="Available">{result.total_available}</QuickScanRow>
        </Box>
      );
    case 'location':
      return (
        <Box role="status">
          <QuickScanRow label="Units">{plural(result.total_units, 'unit', 'units')}</QuickScanRow>
          <QuickScanRow label="Products">{plural(result.total_variants, 'product', 'products')}</QuickScanRow>
          {result.pending_stow_tasks > 0 && <QuickScanRow label="Waiting to put away">{result.pending_stow_tasks}</QuickScanRow>}
        </Box>
      );
    case 'invoice_scan':
    case 'order': {
      const batch = result.active_batch;
      return (
        <Box role="status">
          <QuickScanRow label="Batch">{batch ? STATUS_LABELS[batch.status]?.label ?? batch.status : 'No active batch'}</QuickScanRow>
        </Box>
      );
    }
    default:
      return (
        <Typography role="status" sx={{ fontSize: 13, fontWeight: 300, color: 'var(--ink-2)' }}>
          Scanned — no warehouse details available.
        </Typography>
      );
  }
}

/**
 * The count task this user may open from a countTaskId: dispatched to them
 * (or unassigned), or already claimed by them. Shared by the session-resolution
 * effect and the GH-1188 render hold so both apply the same usability rule.
 */
function findUsableCountTask(
  recountTasks: CountingTask[] | undefined,
  taskId: string,
  currentUserId: number | null | undefined
): CountingTask | undefined {
  return (recountTasks ?? []).find(
    (candidate) =>
      candidate.recount_task_id === taskId &&
      (
        (
          candidate.status === 'dispatched' &&
          (
            candidate.assigned_to === null ||
            candidate.assigned_to === currentUserId
          )
        ) ||
        (
          (candidate.status === 'claimed' || candidate.status === 'counting') &&
          candidate.claimed_by === currentUserId
        )
      )
  );
}

type ActiveSession =
  | { type: 'pick'; batchId: string; lineItems: LineItem[] }
  | { type: 'pack'; freeScanResult: PackFreeScanResult }
  | {
      type: 'receive';
      receiveJobId: string;
      poId: string;
      poNumber?: number | null;
      supplierName: string;
      jobStatus?: string;
      assignedOperatorId?: number | null;
      closedAt?: string | null;
      actualDeliveryDate?: string | null;
      deliveryAccountingVersion?: number | null;
      lines: ReceiveJobLine[];
    }
  | { type: 'stow'; taskId: string }
  | { type: 'count'; task: CountingTask; /** SF-L2.8 UX-11: entered by continuous counting. */ autoClaim?: boolean }
  | { type: 'return'; returnJobId: string }
  | null;

function WmsModuleFT2Inner({
  data,
  isLoading,
  isError,
  isOpsConsoleOpen = false,
  hideLocalFreeScan = false,
  requestedFreeScanMode,
  freeStowRecoveryReady = true,
  onScannerBusyChange,
  onStartFreeScanExecution,
  externalExecutionActive = false,
  onFreeScanRequestHandled,
  needsAttention = null,
  onNeedsAttentionAction,
  onOpenHistory,
  onOpenAllAttention,
  onConnectCarrier,

  onCreateReceiveJob,
  onFetchReceiveJob,
  onFetchReceiveReconciliation,
  onSaveReceiveReconciliationDraft,
  onFinalizeReceiveReconciliation,
  onClaimReceiveJob,
  onInspectReceiveLine,
  onPersistReceiveLineProgress,
  onConfirmReceiveLineCount,
  onRecountReceiveLine,
  onReportReceiveException,
  onApproveOverDelivery,
  onCloseReceiveJob,
  onReceiveSessionFocusChange,
  onPrintUnitLabels,
  onPrintProductCode,
  onConfirmProductCode,
  onConfirmUnitLabelsPrinted,
  onResolveReceiveProblemBin,
  onPlaceReceiveHeldUnit,

  onClaimBatch,
  canAssignPick,
  onAssignPickBatch,
  onFetchPickAssignees,
  onAcknowledgePickCustody,
  onRevalidatePickOwnership,
  onReadPendingPick,
  onClearPendingPick,
  onResumePickSession,
  onFetchLineItems,
  onResolveBarcode,
  onConfirmScan,
  onVerifyPickLocation,
  onReportException,
  onCreateProblemTask,
  onPickComplete,
  onFetchPackQueue, onFetchPackedOrders, onTakeOverPackOrder, onAuthorizePackTakeover,
  onFetchLabelStatus, onGeneratePackedLabel, onReconcilePackedLabel, onOpenCarrierSettings,
  onAcknowledgePackCustody, onReleasePackOrder, canAssignPack, onFetchPackAssignees,
  onFetchPackOrders,
  onPackFreeScan,
  onOperationsScanResolve,
  onScanInfoLookup,
  onQuickScanIdentify,
  renderScanEntity,
  scanInfoScopeKey = 'scan-info',
  isScanInfoContextCurrent = () => true,
  operationsShell = 'management',
  onConfirmPackScan,
  onReportPackException,
  packShopId, onReadPackRecovery, onRegisterPackOutbound,
  onPrintLabel,
  onRecordParcelMeasurement,
  onOpenLabel,
  onAttachExternalLabel,
  onConfirmHandover,
  labelPurchasingEnabled = false,
  onPrintInvoice,
  onPackComplete,
  onConfirmShipment,
  onRefresh,
  onSessionExit,
  onCountFinished,
  isOnline,
  queuedCount,
  stowTasks,
  onClaimStowTask,
  onConfirmStow,
  onQuarantineStow,
  problemBinEnabled = false,
  problemBinRecovery,
  physicalPresence,
  freeStowRecovery,
  onResolveProblemBin,
  onQuarantineProblemBin,
  onFetchStowTasks,
  onResolveLocation,
  onAssignStowLocation,
  countedStow,
  onFetchStowPlacements,
  canAssignStow,
  onFetchStowAssignees,
  onAssignStowTask,
  gridLocations,
  pendingReceiveSession,
  pendingStowTaskId,
  pendingStowStep,
  pendingReturnJobId,
  pendingHandoverOrderId,
  pendingHandoverParcelId,
  onStowSessionEnter,
  onStowSessionStepChange,
  pendingPickBatchId,
  onPickSessionEnter,
  pendingPackBatchId,
  pendingPackOrderId,
  onPackOrderEnter,
  onOpenPackOrder,
  onNextPackParcel,
  onSetPackParcelPackaging,
  onLoadPackagingProfiles,
  onPackSessionEnter,
  onRaisePackDecision,
  onPollPackDecision,

  onFetchReturnJob,
  onAddReturnLine,
  onProcessReturnLine,
  onCompleteReturnJob,
  readyToPackOrders,
  openReceiveJobCount,
  openReceiveJobs,
  onReceiveSessionEnter,
  canReassignReceive,
  onFetchReceiveAssignees,
  onReassignReceiveJob,
  recountLocked,
  recountTasks,
  recountTasksSettled,
  onRecountUpgrade,
  onFetchCountingPreview,
  onFetchCountingAssignees,
  onCreateCountingTask,
  onFetchCountingLines,
  onFetchCountingFindings,
  onCreateCountingFinding,
  recountRecovery,
  recountRecoveryReadable=false,
  onClaimCountingTask,
  onReassignCountingTask,
  onRecordCountingLine,
  onSkipCountingLine,
  onCloseCountingTask,
  onFetchRecountReview,
  onReviewRecountLine,
  onCommitRecount,
  onCheckShopifyQuantity,
  pendingReviewCountId,
  onReviewCountClosed,
  onCreateOpeningLine,
  onRemoveOpeningLine,
  onSearchCountingProducts,
  onCompleteOpening,
  onScanIdentity,
  onSealIdentity,
  currentUserId,
  canReassignCount,
  canManageRecount = false,
  pendingCountTaskId,
  countFocusRequested,
  onCountSessionEnter,
  onCountSessionFocusChange,
  onSetupBinsClick,
  receiveAssignedWorkSpotlight,
  openingInventorySpotlight,
  openingInventory,
  canApproveOpeningInventoryCutover,
  openingInventoryCutoverSubmitting,
  openingInventoryCutoverError,
  renderCountSetup,
  renderTaskDevice,
  onApproveOpeningInventoryCutover,
  onCorrectOpeningInventoryBin,
  correctionScopeLocations,
  onRefreshOpeningInventory,
}: WmsModuleFT2Props) {
  const [countDialogOpen, setCountDialogOpen] = useState(false);

  // RECOUNT-CLAIM-ABANDONED-131
  const [reassignTask, setReassignTask] = useState<CountingTask | null>(null);
  const [reassignTargets, setReassignTargets] = useState<Array<{
    user_id: number;
    first_name: string | null;
    last_name: string | null;
    role: string;
  }>>([]);
  const [reassignLoading, setReassignLoading] = useState(false);
  const [reassignError, setReassignError] = useState<string | null>(null);
  const [reassignTargetId, setReassignTargetId] = useState<number | ''>('');
  const [reassignSubmitting, setReassignSubmitting] = useState(false);

  const openReassignDialog = async (task: CountingTask) => {
    setReassignTask(task);
    setReassignTargetId('');
    setReassignError(null);
    setReassignLoading(true);
    try {
      const targets = await onFetchCountingAssignees();
      setReassignTargets(targets);
    } catch (error) {
      setReassignError(
        error instanceof Error ? error.message : 'Failed to load team operators.'
      );
    } finally {
      setReassignLoading(false);
    }
  };

  const closeReassignDialog = () => {
    setReassignTask(null);
    setReassignTargetId('');
    setReassignError(null);
  };

  const submitReassign = async () => {
    if (!reassignTask || reassignTargetId === '') return;
    setReassignSubmitting(true);
    setReassignError(null);
    try {
      await onReassignCountingTask?.(reassignTask.recount_task_id, reassignTargetId);
      onRefresh();
      closeReassignDialog();
    } catch (error) {
      setReassignError(
        error instanceof Error ? error.message : 'Reassignment failed. Try again.'
      );
    } finally {
      setReassignSubmitting(false);
    }
  };

  // STOW-LIFECYCLE-02 — owner/admin optional dispatch. Mirrors the recount
  // reassign dialog above; assignment is separate from claim/execution.
  const [stowAssignTask, setStowAssignTask] = useState<WmsStowTask | null>(null);
  const [stowAssignees, setStowAssignees] = useState<Array<{
    user_id: number;
    first_name: string | null;
    last_name: string | null;
    role: string;
  }>>([]);
  const [stowAssignLoading, setStowAssignLoading] = useState(false);
  const [stowAssignError, setStowAssignError] = useState<string | null>(null);
  const [stowAssignTargetId, setStowAssignTargetId] = useState<number | ''>('');
  const [stowAssignSubmitting, setStowAssignSubmitting] = useState(false);

  const openStowAssignDialog = async (task: WmsStowTask) => {
    setStowAssignTask(task);
    setStowAssignTargetId('');
    setStowAssignError(null);
    setStowAssignLoading(true);
    try {
      const targets = (await onFetchStowAssignees?.()) ?? [];
      setStowAssignees(targets);
    } catch (error) {
      setStowAssignError(
        error instanceof Error ? error.message : 'Failed to load team operators.'
      );
    } finally {
      setStowAssignLoading(false);
    }
  };

  const closeStowAssignDialog = () => {
    setStowAssignTask(null);
    setStowAssignTargetId('');
    setStowAssignError(null);
  };

  const submitStowAssign = async () => {
    if (!stowAssignTask || stowAssignTargetId === '') return;
    setStowAssignSubmitting(true);
    setStowAssignError(null);
    try {
      await onAssignStowTask?.(stowAssignTask.stow_task_id, stowAssignTargetId);
      onRefresh();
      closeStowAssignDialog();
    } catch (error: any) {
      // H — a 409 means the task was claimed concurrently: no stale
      // assignment UI, refresh so the card reflects the real current state.
      const status = error?.response?.status;
      if (status === 409) {
        setStowAssignError(
          'This task was just claimed by an operator and can no longer be assigned.'
        );
        onRefresh();
      } else {
        setStowAssignError(
          error instanceof Error ? error.message : 'Assignment failed. Try again.'
        );
      }
    } finally {
      setStowAssignSubmitting(false);
    }
  };

  const makeStowFirstToClaim = async (task: WmsStowTask) => {
    try {
      await onAssignStowTask?.(task.stow_task_id, null);
      onRefresh();
    } catch (error: any) {
      if (error?.response?.status === 409) {
        onRefresh();
      }
      // Advisory-only UI action (see J) — the card re-renders from the
      // refreshed list either way; no separate error surface needed here.
    }
  };

  // GH-1143 RECEIVE-REASSIGN-UI-01 — owner/admin reassignment of a
  // pending/unstarted Receive job assigned to another operator. Mirrors the
  // Stow/Recount reassign dialogs above; no "Pool"/unassign action exists
  // for Receive (contract: no Receive Pool/unassigned semantics).
  const [receiveReassignJob, setReceiveReassignJob] = useState<WmsOpenReceiveJob | null>(null);
  const [receiveReassignTargets, setReceiveReassignTargets] = useState<Array<{
    user_id: number;
    first_name: string | null;
    last_name: string | null;
    role: string;
  }>>([]);
  const [receiveReassignLoading, setReceiveReassignLoading] = useState(false);
  const [receiveReassignError, setReceiveReassignError] = useState<string | null>(null);
  const [receiveReassignTargetId, setReceiveReassignTargetId] = useState<number | ''>('');
  const [receiveReassignSubmitting, setReceiveReassignSubmitting] = useState(false);

  const openReceiveReassignDialog = async (job: WmsOpenReceiveJob) => {
    setReceiveReassignJob(job);
    // Current assignee represented/preselected, when present.
    setReceiveReassignTargetId(job.assigned_operator_id ?? '');
    setReceiveReassignError(null);
    setReceiveReassignLoading(true);
    try {
      const targets = (await onFetchReceiveAssignees?.()) ?? [];
      setReceiveReassignTargets(targets);
    } catch (error) {
      setReceiveReassignError(
        error instanceof Error ? error.message : 'Failed to load team operators.'
      );
    } finally {
      setReceiveReassignLoading(false);
    }
  };

  const closeReceiveReassignDialog = () => {
    setReceiveReassignJob(null);
    setReceiveReassignTargetId('');
    setReceiveReassignError(null);
  };

  const submitReceiveReassign = async () => {
    if (!receiveReassignJob || receiveReassignTargetId === '') return;
    setReceiveReassignSubmitting(true);
    setReceiveReassignError(null);
    try {
      await onReassignReceiveJob?.(receiveReassignJob.receive_job_id, receiveReassignTargetId);
      onRefresh();
      closeReceiveReassignDialog();
    } catch (error: any) {
      // A 409 means the job was claimed/started concurrently — no stale
      // reassignment UI, refresh so the card reflects real current state.
      const status = error?.response?.status;
      if (status === 409) {
        setReceiveReassignError(
          'This Receive job has already started and can no longer be reassigned.'
        );
        onRefresh();
      } else {
        setReceiveReassignError(
          error instanceof Error ? error.message : 'Reassignment failed. Try again.'
        );
      }
    } finally {
      setReceiveReassignSubmitting(false);
    }
  };

  const openCountDialog = () => {
    setCountDialogOpen(true);
  };

  // Auto-enter receive session if handed off from Suppliers portal via URL param
  const [activeSession, setActiveSession] = useState<ActiveSession>(
    pendingReceiveSession
      ? { type: 'receive', ...pendingReceiveSession }
      : pendingReturnJobId
      ? { type: 'return', returnJobId: pendingReturnJobId }
      : pendingStowTaskId
      ? { type: 'stow', taskId: pendingStowTaskId }
      : null
  );
  // GH-1241 S3C-E1 — Receive exit is authoritative over in-flight Receive
  // reads. Every entry attempt takes a new generation; exit (and any later
  // entry) supersedes it, so an older response never touches the session,
  // its error or the loading state. The exited job is also fenced against a
  // handoff that resolves before the router commits the cleared URL; the
  // fence lifts once the host stops handing that job off.
  const receiveEntryGenerationRef = useRef(0);
  const receiveEntryInFlightRef = useRef(false);
  const exitedReceiveJobIdRef = useRef<string | null>(null);
  // GH-1241 S3C-M2 — the latest in-session refresh; an older one never lands.
  const receiveRefreshSequenceRef = useRef(0);
  useEffect(() => {
    if (!pendingReceiveSession) {
      exitedReceiveJobIdRef.current = null;
      return;
    }
    if (pendingReceiveSession.receiveJobId === exitedReceiveJobIdRef.current) return;
    setActiveSession({ type: 'receive', ...pendingReceiveSession });
  }, [pendingReceiveSession]);

  // GH-1241 S3C-M1 — the Receive session mode is resolved from canonical job
  // data plus GET /reconciliation every time the session is (re)built: entry,
  // URL handoff and canonical refresh. A refresh of the same job keeps its
  // resolved mode until new evidence arrives (no remount mid-work); a newer
  // request or another job always supersedes an older response.
  const [receiveMode, setReceiveMode] = useState<{
    receiveJobId: string;
    mode: ReceiveSessionMode;
    reconciliation: ReceiveReconciliationEvidence | null;
  } | null>(null);
  const receiveModeRequestRef = useRef(0);
  const onFetchReceiveReconciliationRef = useRef(onFetchReceiveReconciliation);
  onFetchReceiveReconciliationRef.current = onFetchReceiveReconciliation;
  useEffect(() => {
    const requestId = ++receiveModeRequestRef.current;
    if (activeSession?.type !== 'receive') {
      setReceiveMode(null);
      return;
    }
    const { receiveJobId, deliveryAccountingVersion, lines } = activeSession;
    const settle = (mode: ReceiveSessionMode, reconciliation: ReceiveReconciliationEvidence | null) => {
      if (requestId !== receiveModeRequestRef.current) return;
      setReceiveMode({ receiveJobId, mode, reconciliation });
    };
    const version = deliveryAccountingVersion == null ? null : Number(deliveryAccountingVersion);
    if (version !== 2) {
      settle(resolveReceiveSessionMode({ receiveJobId, deliveryAccountingVersion, lines, reconciliation: null }), null);
      return;
    }
    const fetchReconciliation = onFetchReceiveReconciliationRef.current;
    if (!fetchReconciliation) {
      settle('unavailable', null);
      return;
    }
    setReceiveMode((previous) => (
      previous?.receiveJobId === receiveJobId ? previous : { receiveJobId, mode: 'resolving', reconciliation: null }
    ));
    fetchReconciliation(receiveJobId)
      .then((evidence) => settle(
        resolveReceiveSessionMode({ receiveJobId, deliveryAccountingVersion, lines, reconciliation: evidence }),
        evidence ?? null,
      ))
      .catch(() => settle('unavailable', null));
  }, [activeSession]);

  // RECEIVE-FOCUS-EXIT-02 — ReceiveSessionPage's execution-focus effect
  // (WAREHOUSE-FOCUS-SHELL-01A) is keyed on
  // [sessionPhase, onExecutionFocusChange]. The `onExecutionFocusChange`
  // prop passed to <ReceiveSessionPage> below used to be a fresh inline
  // arrow function on EVERY WmsModuleFT2 render — including renders
  // triggered by the exit sequence itself (setActiveSession(null),
  // onSessionExit's setSearchParams, onRefresh's refetch). Because that
  // identity changed even though sessionPhase hadn't, the child effect
  // could re-fire and re-report focused=true for the just-exited session,
  // racing with (and landing after) onSessionExit's URL cleanup and
  // rewriting warehouseFocus/receiveJobId back into the URL.
  //
  // Fix is two-layered, matching "stabilize callback identity AND make
  // parent/session-exit state authoritative":
  //   1. activeSessionRef/onReceiveSessionFocusChangeRef track the latest
  //      values without being useCallback dependencies, so the callback
  //      handed to ReceiveSessionPage has a STABLE identity for the whole
  //      lifetime of this component — the child effect then only re-fires
  //      when sessionPhase itself genuinely changes, never merely because
  //      this parent re-rendered.
  //   2. handleReceiveExecutionFocusChange reads activeSessionRef live at
  //      call time and no-ops unless the CURRENT active session is still
  //      the receive session being reported for — exitSession's
  //      setActiveSession(null) is synchronous and always the first thing
  //      it does, so by the time any stale/delayed report could arrive,
  //      activeSessionRef.current is already not 'receive' and the report
  //      is dropped instead of reaching the URL.
  const activeSessionRef = useRef(activeSession);
  useEffect(() => {
    activeSessionRef.current = activeSession;
  }, [activeSession]);

  // GH-1191 — the count task whose session explicitly began exit. Until the
  // URL stops naming that task, the exit is authoritative over stale
  // recountTasks: the restore effect must not re-create the session while the
  // router's URL cleanup and the post-exit refetch are still in flight.
  const exitedCountTaskIdRef = useRef<string | null>(null);

  const onReceiveSessionFocusChangeRef = useRef(onReceiveSessionFocusChange);
  useEffect(() => {
    onReceiveSessionFocusChangeRef.current = onReceiveSessionFocusChange;
  }, [onReceiveSessionFocusChange]);

  const onCountSessionFocusChangeRef = useRef(onCountSessionFocusChange);
  useEffect(() => {
    onCountSessionFocusChangeRef.current = onCountSessionFocusChange;
  }, [onCountSessionFocusChange]);

  // #1164 — same exit-race protection as Receive: stable callback identity,
  // and only the CURRENT active count session is allowed to update the URL.
  const handleCountExecutionFocusChange = useCallback((focused: boolean) => {
    const current = activeSessionRef.current;
    if (current?.type !== 'count') return;
    onCountSessionFocusChangeRef.current?.(
      current.task.recount_task_id,
      focused
    );
  }, []);

  const handleReceiveExecutionFocusChange = useCallback((focused: boolean) => {
    const current = activeSessionRef.current;
    if (current?.type !== 'receive') return;
    onReceiveSessionFocusChangeRef.current?.(current.receiveJobId, focused);
  }, []);

  useEffect(() => {
    if (pendingStowTaskId) {
      setActiveSession({ type: 'stow', taskId: pendingStowTaskId });
    }
  }, [pendingStowTaskId]);

  useEffect(() => {
    if (pendingReturnJobId) {
      setActiveSession({ type: 'return', returnJobId: pendingReturnJobId });
    }
  }, [pendingReturnJobId]);

  // #1164 — fail open. A focused count URL must not hide app chrome for a
  // session that is not there: once count-task state has settled and the
  // requested task cannot produce a usable session for this user (missing,
  // another user's, locked, or the read failed), report it unfocused through
  // the existing count-focus boundary, which keeps countTaskId and drops
  // warehouseFocus. Loading never fails open; a live session never does.
  const failOpenCountFocus = (taskId: string) => {
    if (!recountTasksSettled) return;
    const current = activeSessionRef.current;
    if (current?.type === 'count' && current.task.recount_task_id === taskId) return;
    onCountSessionFocusChangeRef.current?.(taskId, false);
  };

  useEffect(() => {
    // GH-1191 — the exit fence lasts only while the URL still names the
    // exited task; once countTaskId is gone or names another task, clear it.
    // It tracks URL ownership, not entitlement, so it clears even while locked.
    const exitedTaskId = exitedCountTaskIdRef.current;
    if (exitedTaskId && pendingCountTaskId !== exitedTaskId) {
      exitedCountTaskIdRef.current = null;
    }

    if (recountLocked) {
      setActiveSession((session) =>
        session?.type==='count'
        &&!(recountRecovery&&recountRecoveryReadable
          &&session.task.purpose!=='opening_inventory')
          ?null:session
      );
      if (pendingCountTaskId) failOpenCountFocus(pendingCountTaskId);
      return;
    }

    if (!pendingCountTaskId) return;

    if (exitedCountTaskIdRef.current === pendingCountTaskId) return;

    const task = findUsableCountTask(recountTasks, pendingCountTaskId, currentUserId);
    const requested = openingInventory?.progress?.bins.find(bin => bin.recount_task_id === pendingCountTaskId);
    if (!task && recountTasksSettled
      && openingInventory?.progress?.bins
      && (!requested || requested.status === 'committed')
      && (correctionScopeLocations?.length ?? 0) > 0) {
      const bins = openingInventory?.progress?.bins;
      if (!bins) return;
      const selected = correctionScopeLocations!;
      const scoped = bins.filter(bin => selected.includes(bin.location_code));
      if (selected.some(code => !scoped.some(bin => bin.location_code === code))) {
        setSessionError('Some selected correction locations could not be resolved. Refresh and try again.');
        failOpenCountFocus(pendingCountTaskId);
        return;
      }
      const unfinished = scoped.filter(bin => bin.status !== 'committed');
      if (!unfinished.length) {
        exitedCountTaskIdRef.current = pendingCountTaskId;
        onSessionExit?.();
        return;
      }
      const next = unfinished.map(bin => findUsableCountTask(recountTasks, bin.recount_task_id, currentUserId)).find(Boolean);
      if (!next) {
        setSessionError('A selected correction location is unavailable or belongs to another operator. Resolve the assignment before continuing.');
        failOpenCountFocus(pendingCountTaskId);
        return;
      }
      exitedCountTaskIdRef.current = pendingCountTaskId;
      onCountSessionEnter?.(next.recount_task_id);
      setActiveSession({ type: 'count', task: next, autoClaim: next.status === 'dispatched' });
      onCountSessionFocusChangeRef.current?.(next.recount_task_id, true);
      return;
    }

    if (task) {
      // A merchant-started correction claims through the same verified claim
      // path on entry (the server re-checks assignment and ownership).
      const correctionEntry = task.purpose === 'opening_inventory'
        && (correctionScopeLocations?.length ?? 0) > 0
        && task.status === 'dispatched';
      setActiveSession((session) => ({
        type: 'count', task,
        autoClaim: correctionEntry || (session?.type === 'count'
          && session.task.recount_task_id === task.recount_task_id
          && session.autoClaim === true),
      }));
      // #1164 — the module owns the positive focus handoff for a resolved
      // Opening Inventory session: protection begins at the Brief even when
      // the URL arrived without warehouseFocus=count (e.g. after a fail-open).
      // CountingSessionPage's own mount report can run before activeSessionRef
      // syncs and be dropped; the parent's focus handler is idempotent.
      if (task.purpose === 'opening_inventory') {
        onCountSessionFocusChangeRef.current?.(task.recount_task_id, true);
      }
      return;
    }

    failOpenCountFocus(pendingCountTaskId);
  }, [pendingCountTaskId, recountTasks, currentUserId, recountLocked, recountTasksSettled, recountRecovery, recountRecoveryReadable, correctionScopeLocations, openingInventory]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (pendingPickBatchId) {
      enterPickSession(pendingPickBatchId).catch(() => {});
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const [loadingSession, setLoadingSession] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);

  const batches = data?.batches ?? [];
  // SF-PICK-ASSIGN-01 — the operator floor shows only Pick work the operator
  // may act on: open or own pending work, own picking work, and idle work
  // open to take over. Owner/admin keep the full board for management.
  const pickVisibleToOperator = (batch: WmsBatch) => {
    const assignee = batch.assigned_operator_id ?? null;
    if (batch.status === 'pending') return assignee === null || assignee === currentUserId;
    if (batch.picked_by === currentUserId) return true;
    const reservedForOther = assignee !== null && assignee !== currentUserId && assignee !== batch.picked_by;
    return batch.recovery_eligible === true && !reservedForOther;
  };
  const pickingBatches = batches.filter((batch) =>
    (batch.status === 'pending' || batch.status === 'picking') &&
    (operationsShell !== 'operator' || pickVisibleToOperator(batch)));
  const readyPackBatches = batches.filter((batch) => batch.status === 'pick_complete');
  const packingBatches = batches.filter((batch) => batch.status === 'packing');

  // PICK-EXECUTION-SPATIAL-01B — canonical warehouse geometry for the Pick
  // execution map, via the shared WMS adapter. undefined (grid not resolved)
  // stays undefined: missing geometry is never turned into an empty floor.
  const pickFloorZones = useMemo(
    () => gridLocations?.map(warehouseLocationToZone),
    [gridLocations],
  );

  // GH-1109 — Operations is an assigned-work queue, never an unassigned pool.
  // Derive cards and tally from this exact same projection so the two cannot
  // drift. Owner/admin broader API visibility does not broaden floor work:
  // this surface still shows only work assigned to the authenticated operator.
  const ownReceiveWorkJobs = (openReceiveJobs ?? []).filter(
    (job) =>
      job.assigned_operator_id === currentUserId &&
      // S4-4D F2 — the shared open-status contract, not a local subset: a
      // finalized-but-unclosed job (inspection/barcode_assignment/stow_ready)
      // must stay visible and resumable for its assigned operator.
      (RECEIVE_JOB_OPEN_STATUSES as readonly string[]).includes(job.status) &&
      !job.closed_at
  );

  // GH-1143 RECEIVE-REASSIGN-UI-01 — owner/admin additionally sees PENDING/
  // UNSTARTED work assigned to someone else, solely for reassignment
  // management. Never in_progress/started, closed, or cancelled work — no
  // takeover path (mirrors STOW-LIFECYCLE-02's canAssignStow visibility).
  const otherPendingReceiveJobsForManagement = canReassignReceive
    ? (openReceiveJobs ?? []).filter(
        (job) =>
          job.assigned_operator_id !== null &&
          job.assigned_operator_id !== currentUserId &&
          job.status === 'pending' &&
          !job.started_at &&
          !job.closed_at
      )
    : [];

  const receiveWorkJobs = [...ownReceiveWorkJobs, ...otherPendingReceiveJobsForManagement];

  // STOW-LIFECYCLE-02 (Part E) — an operator sees only unassigned pending
  // work, work assigned to them, and work they themselves claimed.
  // Owner/admin additionally sees pending work assigned to someone else, so
  // the ⋮ menu has something to manage — never another operator's active
  // in_progress claim (no takeover path here; out of scope for this slice).
  // Tally and rendered cards both read this one array so they cannot drift.
  const visibleStowTasks = (stowTasks ?? []).filter((task) => {
    if (task.status === 'pending') {
      return (
        task.assigned_operator_id === null ||
        task.assigned_operator_id === currentUserId ||
        Boolean(canAssignStow)
      );
    }
    if (task.status === 'in_progress') {
      return task.claimed_by === currentUserId;
    }
    return false;
  });

  // Warehouse execution owns only physical counting work.
  // manual_review belongs to the owner decision surface, not this floor list.
  const countingTasks = (recountTasks ?? []).filter(
    (task) =>
      task.status === 'dispatched' ||
      task.status === 'claimed' ||
      task.status === 'counting'
  );

  const enterReceiveSession = async (jobId: string) => {
    if (!onFetchReceiveJob) {
      setSessionError(
        'Receive work is unavailable. Refresh Operations and try again.'
      );
      return;
    }

    // GH-1241 S3C-E1 — this attempt supersedes any earlier one; a deliberate
    // (re)open lifts the exit fence for this job.
    const generation = ++receiveEntryGenerationRef.current;
    const isCurrentEntry = () => generation === receiveEntryGenerationRef.current;
    receiveEntryInFlightRef.current = true;
    exitedReceiveJobIdRef.current = null;

    setLoadingSession(true);
    setSessionError(null);

    // Persist identity before the fetch so a refresh/retry reconstructs the
    // same canonical Receive session instead of dropping the operator's work.
    onReceiveSessionEnter?.(jobId);

    try {
      const result = await onFetchReceiveJob(jobId);
      if (!isCurrentEntry()) return;

      setActiveSession({
        type: 'receive',
        receiveJobId: jobId,
        poId: result.job.po_id,
        poNumber: result.job.po_number ?? null,
        supplierName: result.job.supplier_name,
        jobStatus: result.job.status,
        assignedOperatorId: result.job.assigned_operator_id ?? null,
        closedAt: result.job.closed_at ?? null,
        actualDeliveryDate: result.job.actual_delivery_date ?? null,
        deliveryAccountingVersion: result.job.delivery_accounting_version ?? null,
        lines: result.lines,
      });
    } catch (error) {
      if (!isCurrentEntry()) return;
      setSessionError(
        error instanceof Error
          ? error.message
          : 'Failed to open Receive work.'
      );
    } finally {
      if (isCurrentEntry()) {
        receiveEntryInFlightRef.current = false;
        setLoadingSession(false);
      }
    }
  };

  // BATCH-DETAIL-HANDOFF-01 — opening pick work (Operations card or
  // /wms?batchId= restore) only enters the Pick Brief. It never claims.
  const enterPickSession = async (batchId: string) => {
    setLoadingSession(true);
    setSessionError(null);

    // WAREHOUSE-SESSION-FOCUS-02B — report identity before the fetch (same
    // precedent as enterReceiveSession) so the host lands on the focused Pick
    // URL immediately instead of leaving ordinary chrome up while line items
    // load. Reporting is non-mutating; Start Picking still owns the claim.
    onPickSessionEnter?.(batchId);

    try {
      const items = await onFetchLineItems(batchId);
      setActiveSession({ type: 'pick', batchId, lineItems: items });
    } catch (err: any) {
      setSessionError(err?.message ?? 'Failed to start pick session.');
    } finally {
      setLoadingSession(false);
    }
  };

  // The Brief's Start Picking is the claim boundary. SF-PICK-ASSIGN-01: it
  // always goes through the canonical claim — idempotent for the current
  // owner (returns the current ownership generation), first-to-claim or
  // assignee-only for pending work, and an idle-gated takeover otherwise. The
  // backend arbitrates; a rejection propagates so the Brief stays put.
  const [pickCustodyAck, setPickCustodyAck] = useState<Record<string, { required: boolean; unitsPicked: number }>>({});
  const startPickBatch = async (batchId: string) => {
    const result = await onClaimBatch(batchId);
    if (result && typeof result === 'object') {
      setPickCustodyAck((prev) => ({
        ...prev,
        [batchId]: { required: Boolean(result.custody_ack_required), unitsPicked: result.units_picked ?? 0 },
      }));
    }
    onRefresh();
  };
  // SF-PICK-RESUME-GENERATION-001 — resume verification; the server's custody
  // answer applies exactly as it does for Start.
  const resumePickBatch = async (batchId: string) => {
    const result = await onResumePickSession?.(batchId);
    if (result && typeof result === 'object') {
      setPickCustodyAck((prev) => ({
        ...prev,
        [batchId]: { required: Boolean(result.custody_ack_required), unitsPicked: result.units_picked ?? 0 },
      }));
    }
  };
  const acknowledgePickCustody = async (batchId: string) => {
    await onAcknowledgePickCustody?.(batchId);
    setPickCustodyAck((prev) => ({ ...prev, [batchId]: { ...(prev[batchId] ?? { unitsPicked: 0 }), required: false } }));
    onRefresh();
  };

  // SF-PICK-ASSIGN-01 — owner/admin Pick assignment dialog (Stow pattern).
  const [pickAssignBatch, setPickAssignBatch] = useState<WmsBatch | null>(null);
  const [pickAssignees, setPickAssignees] = useState<Array<{
    user_id: number; first_name: string | null; last_name: string | null; role: string;
  }>>([]);
  const [pickAssignLoading, setPickAssignLoading] = useState(false);
  const [pickAssignError, setPickAssignError] = useState<string | null>(null);
  const [pickAssignTargetId, setPickAssignTargetId] = useState<number | ''>('');
  const [pickAssignSubmitting, setPickAssignSubmitting] = useState(false);

  const pickAssignErrorMessage = (error: any): string => {
    const code = error?.response?.data?.code;
    if (code === 'PICK_NOT_IDLE') {
      return 'The picker is active again, so this batch cannot be reassigned yet.';
    }
    if (code === 'PICK_NOT_REASSIGNABLE' || code === 'PICK_ALREADY_CLAIMED') {
      return 'This batch was just claimed and can no longer be reassigned.';
    }
    if (code === 'INVALID_PICK_ASSIGNEE') return 'That operator cannot pick in this warehouse.';
    return error instanceof Error ? error.message : 'Assignment failed. Try again.';
  };

  const openPickAssignDialog = async (batch: WmsBatch) => {
    setPickAssignBatch(batch);
    setPickAssignTargetId('');
    setPickAssignError(null);
    setPickAssignLoading(true);
    try {
      const fetchAssignees = onFetchPickAssignees ?? onFetchStowAssignees;
      setPickAssignees((await fetchAssignees?.()) ?? []);
    } catch (error) {
      setPickAssignError(error instanceof Error ? error.message : 'Failed to load team operators.');
    } finally {
      setPickAssignLoading(false);
    }
  };
  const closePickAssignDialog = () => {
    setPickAssignBatch(null);
    setPickAssignTargetId('');
    setPickAssignError(null);
  };
  const submitPickAssign = async () => {
    if (!pickAssignBatch || pickAssignTargetId === '') return;
    setPickAssignSubmitting(true);
    setPickAssignError(null);
    try {
      await onAssignPickBatch?.(pickAssignBatch.pick_batch_id, pickAssignTargetId);
      onRefresh();
      closePickAssignDialog();
    } catch (error: any) {
      setPickAssignError(pickAssignErrorMessage(error));
      if (error?.response?.status === 409) onRefresh();
    } finally {
      setPickAssignSubmitting(false);
    }
  };
  const makePickFirstToClaim = async (batch: WmsBatch) => {
    try {
      await onAssignPickBatch?.(batch.pick_batch_id, null);
    } catch {
      // Advisory UI action — the refreshed board shows the real state.
    }
    onRefresh();
  };

  // Pack execution entry scanner (consequential, onPackFreeScan).
  const [packScanLoading, setPackScanLoading] = useState(false);
  const packEntryInFlightRef = useRef(false);
  const [packScanError, setPackScanError] = useState<string | null>(null);
  // SF-PACK-UX-1337 (A) — invoice/label attention of completed orders survives order transitions.
  const [packCarried, setPackCarried] = useState<PackCarriedWarning[]>([]);
  const carryPackWarning = useCallback((w: PackCarriedWarning) =>
    setPackCarried((prev) => [...prev.filter((p) => p.orderId !== w.orderId), w]), []);
  const dismissPackWarning = useCallback((orderId: string) =>
    setPackCarried((prev) => prev.filter((p) => p.orderId !== orderId)), []);
  // SF-PACK-UX-1337-C02 — the order that just left the workspace on completion; cleared when the next order opens.
  const [packCompleted, setPackCompleted] =
    useState<null | { orderId: string; orderRef: string; reprint: 'idle' | 'printing' | 'sent' | 'failed' }>(null);
  const reprintCompletedInvoice = async (orderId: string) => {
    setPackCompleted((c) => (c && c.orderId === orderId ? { ...c, reprint: 'printing' } : c));
    let ok = true;
    try { await onPrintInvoice(orderId, { explicit: true }); } catch { ok = false; }
    setPackCompleted((c) => (c && c.orderId === orderId ? { ...c, reprint: ok ? 'sent' : 'failed' } : c));
  };
  // SF-SHIP-S7 RC05 — several packages of this order are expected back; the operator says which one
  // they are holding. One prompt, no arbitrary pick, and the scan continues from their answer.
  const [returnChoice, setReturnChoice] =
    useState<null | { scannedValue: string; candidates: Array<{ returnJobId: string; parcelSequence: number | null }> }>(null);
  // SF-PACK-INTEGRATION-F04 G1 — a session-free scan whose outcome is unknown (no HTTP response).
  const [packEntryUncertain, setPackEntryUncertain] =
    useState<null | { value: string; phase: 'offline' | 'checking' | 'failed' }>(null);
  const [packPickerEpoch, setPackPickerEpoch] = useState(0);
  // Operations overview Quick Scan (read-only, onOperationsScanResolve).
  const [quickScanLoading, setQuickScanLoading] = useState(false);
  const [quickScanError, setQuickScanError] = useState<string | null>(null);
  const [quickScanResult, setQuickScanResult] = useState<OperationsScanResolution | null>(null);
  const [quickScanSelected, setQuickScanSelected] = useState<number | null>(null);
  const [inventoryChecksExpanded, setInventoryChecksExpanded] = useState(false);
  const [showAllInventoryChecks, setShowAllInventoryChecks] = useState(false);
  // RC04-A — the count under owner review (EntityDetailModal), if any.
  const [reviewTaskId, setReviewTaskId] = useState<string | null>(null);
  useEffect(() => {
    if (pendingReviewCountId) setReviewTaskId(pendingReviewCountId);
  }, [pendingReviewCountId]);
  const closeReview = () => { setReviewTaskId(null); onReviewCountClosed?.(); };
  // WMS-OPS-MODAL-PARITY-01 — View all N opens the stage's full task list in
  // the shared EntityDetailModal; the five-stage board never recomposes.
  // null = no task-list modal open.
  const [stageListStage, setStageListStage] = useState<Exclude<OperationsLifecycleStage, 'ship'> | null>(null);
  // Card CTAs inside the modal hand off to their existing workflow/dialog only
  // after the list modal closes (never stacked). No-op when it is not open.
  const closeStageList = () => setStageListStage(null);
  // WMS-OPS-OWNER-1A-ALIGNMENT — management header / Reconcile description seams.
  const managementHeadingId = useId();
  const managementSummaryId = useId();
  const freeScanTriggerRef = useRef<HTMLButtonElement>(null);
  const [freeScanOpen, setFreeScanOpen] = useState(false);
  const [scanInfoOpen, setScanInfoOpen] = useState(false);
  const [stowRecoveryState, setStowRecoveryState] = useState<'none' | 'pending' | 'unavailable'>('none');
  const [problemRecoveryState, setProblemRecoveryState] = useState<'none' | 'pending' | 'unavailable'>('none');
  const restoreFreeScanFocus = useRef(false);

  useEffect(() => {
    if (!freeScanOpen) return;
    const refresh = () => {
      try { setStowRecoveryState(freeStowRecovery?.read() ? 'pending' : 'none'); }
      catch { setStowRecoveryState('unavailable'); }
      try { setProblemRecoveryState(problemBinRecovery?.read() ? 'pending' : 'none'); }
      catch { setProblemRecoveryState('unavailable'); }
    };
    refresh();
    window.addEventListener('storage', refresh);
    window.addEventListener('focus', refresh);
    return () => { window.removeEventListener('storage', refresh); window.removeEventListener('focus', refresh); };
  }, [freeScanOpen, problemBinRecovery, freeStowRecovery]);

  useEffect(() => {
    if (restoreFreeScanFocus.current && !freeScanOpen && !scanInfoOpen && !countDialogOpen && !activeSession && !isOpsConsoleOpen && !externalExecutionActive) {
      restoreFreeScanFocus.current = false;
      (freeScanTriggerRef.current ?? document.getElementById('global-free-scan-trigger'))?.focus();
    }
  }, [freeScanOpen, scanInfoOpen, countDialogOpen, activeSession, isOpsConsoleOpen, externalExecutionActive]);
  const handleReconcile = () => {
    if (recountLocked) {
      onRecountUpgrade?.();
      return;
    }
    void openCountDialog();
  };

  const selectFreeScanMode = (mode: FreeScanMode) => {
    // Unmount the launcher before a child mounts; never stack modal surfaces.
    setFreeScanOpen(false);
    restoreFreeScanFocus.current = true;
    if (mode === 'stow' && freeStowRecovery) {
      onStartFreeScanExecution?.('free_stow');
    } else if (mode === 'problem') {
      if (physicalPresence || (onResolveProblemBin && onQuarantineProblemBin && problemBinRecovery)) onStartFreeScanExecution?.('problem_bin');
    } else if (mode === 'reconcile') {
      if (operationsShell !== 'operator' && canManageRecount) handleReconcile();
    } else if (mode === 'info' && onScanInfoLookup) {
      setScanInfoOpen(true);
    }
  };


  const ownScannerBusy = Boolean(
    activeSession || loadingSession || pendingPackBatchId ||
    pendingReturnJobId || pendingPickBatchId || pendingReceiveSession ||
    pendingStowTaskId || pendingCountTaskId ||
    freeScanOpen || scanInfoOpen || countDialogOpen ||
    packEntryUncertain || quickScanResult || stageListStage || reviewTaskId
  );
  // FS-D47: the shell host's execution blocks this module's scanner, but is
  // never re-published as Warehouse ownership (no self-suspension).
  const scannerBusy = ownScannerBusy || externalExecutionActive;
  useEffect(() => {
    onScannerBusyChange?.(ownScannerBusy || Boolean(requestedFreeScanMode));
  }, [ownScannerBusy, requestedFreeScanMode, onScannerBusyChange]);

  useEffect(() => () => onScannerBusyChange?.(false), [onScannerBusyChange]);

  const consumedFreeScanMode = useRef<string | null>(null);
  useEffect(() => {
    const mode = requestedFreeScanMode;
    if (!mode) {
      consumedFreeScanMode.current = null;
      return;
    }
    if (consumedFreeScanMode.current === mode ||
        isLoading || loadingSession || isOpsConsoleOpen) return;

    const consume = () => {
      consumedFreeScanMode.current = mode;
      onFreeScanRequestHandled?.();
    };

    if (scannerBusy) { consume(); return; }

    let stow: 'none' | 'pending' | 'unavailable' = 'none';
    let problem: 'none' | 'pending' | 'unavailable' = 'none';
    try { if (freeStowRecovery?.read()) stow = 'pending'; }
    catch { stow = 'unavailable'; }
    try { if (problemBinRecovery?.read()) problem = 'pending'; }
    catch { problem = 'unavailable'; }

    if (mode === 'stow' && !freeStowRecoveryReady &&
        isOnline && stow === 'none') return;

    setStowRecoveryState(stow);
    setProblemRecoveryState(problem);
    consume();

    const available =
      mode === 'stow'
        ? Boolean(freeStowRecovery && (freeStowRecovery.writesEnabled || stow !== 'none'))
      : mode === 'problem'
        ? Boolean(physicalPresence || (onResolveProblemBin && problemBinRecovery &&
            ((problemBinEnabled && onQuarantineProblemBin && problemBinRecovery.writesEnabled)
              || problem !== 'none')))
      : mode === 'reconcile'
        ? operationsShell !== 'operator' && canManageRecount
      : mode === 'info'
        ? Boolean(onScanInfoLookup)
      : false;

    if (available) selectFreeScanMode(mode as FreeScanMode);
    else setFreeScanOpen(true);
  }, [requestedFreeScanMode, scannerBusy, isLoading, loadingSession,
      isOpsConsoleOpen, freeStowRecoveryReady, freeStowRecovery,
      problemBinRecovery, selectFreeScanMode, onFreeScanRequestHandled]);

  const packEntryInputRef = useRef<HTMLInputElement>(null);
  const packErrorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Operations overview Quick Scan (Pack) — coexists with Scan & Act's Free
  // Scan entry; each owns its own focus restoration.
  const quickScanLabelId = useId();
  const quickScanInputRef = useRef<HTMLInputElement>(null);
  const scannerFocusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scannerOwnedFocusBeforeConsoleRef = useRef(false);
  const previousOpsConsoleOpenRef = useRef(Boolean(isOpsConsoleOpen));

  // Quick Scan focus belongs to the Operations surface, but an open Ops
  // Console temporarily owns interaction. Preserve scanner focus ownership
  // across that transition without unmounting the scanner or stealing focus
  // from another control.
  useEffect(() => {
    if (scannerFocusTimerRef.current) {
      clearTimeout(scannerFocusTimerRef.current);
      scannerFocusTimerRef.current = null;
    }

    const consoleOpen = Boolean(isOpsConsoleOpen);
    const wasConsoleOpen = previousOpsConsoleOpenRef.current;
    const scanner = quickScanInputRef.current;

    previousOpsConsoleOpenRef.current = consoleOpen;

    if (consoleOpen) {
      // Capture ownership only on the closed -> open transition. Subsequent
      // renders while open must not erase the fact that the scanner owned focus.
      if (!wasConsoleOpen) {
        const scannerOwnedFocus =
          scanner !== null && document.activeElement === scanner;

        scannerOwnedFocusBeforeConsoleRef.current = scannerOwnedFocus;

        if (scannerOwnedFocus) scanner.blur();
      }
      return;
    }

    // FS-D47: the shell host's execution owns the scanner; never steal focus.
    if (activeSession || externalExecutionActive) return;

    // Initial Operations entry keeps the existing scanner autofocus.
    // Console close restores focus only when the scanner owned it before open.
    const shouldFocus =
      !wasConsoleOpen || scannerOwnedFocusBeforeConsoleRef.current;

    if (!shouldFocus) return;

    scannerFocusTimerRef.current = setTimeout(() => {
      // Only claim focus nobody owns: Scan & Act's Free Scan restoration and
      // any open dialog keep theirs.
      const unowned = document.activeElement === null || document.activeElement === document.body;
      if (!activeSession && !externalExecutionActive && !isOpsConsoleOpen && unowned) {
        quickScanInputRef.current?.focus();
      }

      scannerOwnedFocusBeforeConsoleRef.current = false;
      scannerFocusTimerRef.current = null;
    }, 100);

    return () => {
      if (scannerFocusTimerRef.current) {
        clearTimeout(scannerFocusTimerRef.current);
        scannerFocusTimerRef.current = null;
      }
    };
  }, [activeSession, isOpsConsoleOpen, externalExecutionActive]);

  useEffect(() => {
    if (!pendingPackBatchId || activeSession || packScanLoading || packEntryUncertain || !isOnline || isOpsConsoleOpen) return;
    if (document.activeElement === document.body) packEntryInputRef.current?.focus();
  }, [pendingPackBatchId, activeSession, packScanLoading, packEntryUncertain, isOnline, isOpsConsoleOpen]);

  const handlePackFreeScan = async (scannedValue: string, chosenReturnJobId?: string) => {
    if (packEntryInFlightRef.current) return;
    packEntryInFlightRef.current = true;
    if (packErrorTimerRef.current) clearTimeout(packErrorTimerRef.current);
    setPackScanLoading(true);
    setPackScanError(null);
    try {
      const result = await onPackFreeScan(scannedValue, undefined, chosenReturnJobId);
      if ('error' in result) {
        setPackScanError(result.message);
        packErrorTimerRef.current = setTimeout(() => setPackScanError(null), 3500);
        return;
      }
      if (result.type === 'unit_resolved') {
        setPackCompleted(null);
        setActiveSession({ type: 'pack', freeScanResult: result });
        onPackOrderEnter?.(result.pick_batch_id, result.lasyncro_order_id);
      }
      if (result.type === 'return') {
        if (result.claimedByOther) {
          setPackScanError('This return is already claimed by another operator.');
          packErrorTimerRef.current = setTimeout(() => setPackScanError(null), 3500);
          return;
        }
        // RC05: never open a return session for an unresolved package. Ask, then continue.
        if (result.ambiguous || !result.returnJobId) {
          setReturnChoice({ scannedValue, candidates: result.candidates ?? [] });
          return;
        }
        setReturnChoice(null);
        setActiveSession({ type: 'return', returnJobId: result.returnJobId });
      }
    } catch (err: any) {
      // SF-PACK-INTEGRATION-F04 G1 — no HTTP response: the server may have committed this scan
      // (session started, unit verified, even the order packed) without this page knowing.
      // Never replay it: pause scanning, re-read authoritative state, keep an actionable warning.
      if (!err?.response) {
        setPackEntryUncertain({ value: scannedValue, phase: isOnline ? 'checking' : 'offline' });
        return;
      }
      const code = err?.response?.data?.error ?? err?.response?.data?.code;
      const msg: string = code === 'already_packed' && scannedValue.startsWith('LSU-')
        ? `${scannedValue} is already verified. If its order is still open, resume it below; if that item completed its order, the order is in Packed orders for invoice reprint.`
        : err?.response?.data?.message ?? err?.message ?? 'Scan failed — try again';
      setPackScanError(msg);
      packErrorTimerRef.current = setTimeout(() => setPackScanError(null), code === 'already_packed' ? 10000 : 3500);
    } finally {
      packEntryInFlightRef.current = false;
      setPackScanLoading(false);
      if (packEntryInputRef.current) packEntryInputRef.current.value = '';
    }
  };

  // F04 G1 — reconcile an uncertain session-free scan once connectivity is back. Read-only only:
  // the operator's Pack queue (authoritative in-progress orders) is re-read and the order picker
  // reloaded. No read-only API maps an LSU to its order, so no order is ever opened automatically.
  useEffect(() => {
    const u = packEntryUncertain;
    if (!u) return;
    if (u.phase === 'offline') {
      if (isOnline) setPackEntryUncertain({ ...u, phase: 'checking' });
      return;
    }
    if (u.phase !== 'checking') return;
    let live = true;
    (async () => {
      try {
        if (onFetchPackQueue) await onFetchPackQueue();
        if (!live) return;
        carryPackWarning({ orderId: `lost-scan:${u.value}`, orderRef: `of item ${u.value}`,
          message: 'The scan may have been recorded, but its reply was lost. Resume the order below if it is still open; if this item completed it, its invoice was not printed.' });
        setPackPickerEpoch((n) => n + 1);
        setPackEntryUncertain(null);
      } catch {
        if (live) setPackEntryUncertain({ ...u, phase: 'failed' });
      }
    })();
    return () => { live = false; };
  }, [packEntryUncertain, isOnline, onFetchPackQueue, carryPackWarning]);

  // WMS-OPS-LIFECYCLE-IA-02 — the Operations overview Quick Scan only
  // resolves (POST /wms/scan/resolve). It never enters Pack, claims, scans or
  // completes anything; consequential scanning lives inside Pack execution.
  const handleQuickScanResolve = async (scannedValue: string) => {
    if (quickScanLoading || quickScanResult || (!onOperationsScanResolve && !onQuickScanIdentify)) return;
    setQuickScanLoading(true);
    setQuickScanError(null);
    setQuickScanResult(null);
    setQuickScanSelected(null);
    try {
      if (onQuickScanIdentify) {
        const identified = await onQuickScanIdentify(scannedValue);
        if (!identified || identified.status === 'not_found' || identified.matches.length === 0) {
          setQuickScanError(`Nothing in the warehouse matches ${scannedValue}.`);
        } else {
          setQuickScanResult({ type: 'identified', result: identified });
        }
        return;
      }
      const result = await onOperationsScanResolve!(scannedValue);
      setQuickScanResult(result ?? { type: 'unresolved' });
    } catch (err: any) {
      setQuickScanError(
        err?.response?.status === 404
          ? `Nothing in the warehouse matches ${scannedValue}.`
          : err?.response?.data?.error ?? err?.message ?? 'Scan failed — try again'
      );
    } finally {
      setQuickScanLoading(false);
      if (quickScanInputRef.current) quickScanInputRef.current.value = '';
    }
  };

  // SF-QUICK-SCAN-ENTITY-MODAL-001 — dismissing the result modal hands focus
  // back to the scanner; entering a workflow closes it without refocusing.
  const dismissQuickScanResult = () => {
    setQuickScanResult(null);
    setQuickScanSelected(null);
    setTimeout(() => {
      if (!activeSessionRef.current && !isOpsConsoleOpen) quickScanInputRef.current?.focus();
    }, 0);
  };

  // Only the explicitly selected (or sole) match's authorized action is offered.
  const identifiedMatch = quickScanResult?.type === 'identified'
    ? (quickScanResult.result.matches.length === 1 ? quickScanResult.result.matches[0]
      : quickScanSelected != null ? quickScanResult.result.matches[quickScanSelected] : undefined)
    : undefined;
  const quickScanAction = quickScanResult?.type === 'unit' ? quickScanResult.action
    : identifiedMatch?.kind === 'lsu' ? identifiedMatch.action ?? null : null;
  let openQuickScanUnit: (() => void) | undefined;
  if (quickScanAction?.type === 'stow' && onStowSessionEnter) {
    openQuickScanUnit = () => {
      setQuickScanResult(null);
      onStowSessionEnter(quickScanAction.task_id);
    };
  }
  if (quickScanAction?.type === 'pack' && onPackOrderEnter) {
    openQuickScanUnit = () => {
      setQuickScanResult(null);
      onPackOrderEnter(quickScanAction.batch_id, quickScanAction.order_id);
    };
  }

  // L2.8 OC-05: continue from a confirmed opening location to the next one
  // through the same usability rule as any count entry. The session's claim
  // step stays the authority; an unusable task falls back to a normal exit.
  // L2.8: stable per task, so the session's catalogue read does not refire on
  // unrelated module renders.
  const activeCountTaskId = activeSession?.type === 'count' ? activeSession.task.recount_task_id : null;
  const searchActiveCountingProducts = useMemo(
    () => (onSearchCountingProducts && activeCountTaskId
      ? (query: string) => onSearchCountingProducts(query, activeCountTaskId)
      : undefined),
    [onSearchCountingProducts, activeCountTaskId]
  );

  const continueOpeningLocation = (taskId: string) => {
    const next = findUsableCountTask(recountTasks, taskId, currentUserId);
    if (!next) {
      exitSession();
      return;
    }
    // GH-1191 exit fence: the completed task stays usable in the task list
    // until the refresh lands, and the URL still names it until the handoff
    // commits. Without the fence the resolution effect re-opens it and the two
    // sessions alternate URL ownership indefinitely.
    const current = activeSessionRef.current;
    if (current?.type === 'count') {
      exitedCountTaskIdRef.current = current.task.recount_task_id;
    }
    onCountSessionEnter?.(taskId);
    setActiveSession({ type: 'count', task: next, autoClaim: true });
    onRefresh();
  };

  const exitSession = (finishedLabel?: string) => {
    const current = activeSessionRef.current;
    if (current?.type === 'count') {
      exitedCountTaskIdRef.current = current.task.recount_task_id;
    }
    // GH-1241 S3C-E1 — exit supersedes every outstanding Receive entry read
    // and fences the exited job against an obsolete URL handoff.
    receiveEntryGenerationRef.current += 1;
    if (receiveEntryInFlightRef.current) {
      receiveEntryInFlightRef.current = false;
      setLoadingSession(false);
    }
    if (current?.type === 'receive') {
      exitedReceiveJobIdRef.current = current.receiveJobId;
    }
    setActiveSession(null);
    onRefresh();
    onSessionExit?.();
    // RECEIVE-COMPLETE-EXIT-01 — exitSession is passed directly as
    // `onComplete` to every session page (Pick/Pack/Receive/Stow/Return),
    // several of which wire it straight to a Button's onClick. A bare
    // `onClick={onComplete}` at any of those call sites makes React invoke
    // this function with a SyntheticEvent, not a string — `if (finishedLabel)`
    // alone treated that as truthy and forwarded the event object into
    // onCountFinished -> setFinishedCountLabel -> rendered as a child,
    // crashing the page. Require an actual non-empty string so any such
    // call-site mistake, present or future, can never leak a MouseEvent (or
    // any other non-string value) into session-exit state.
    if (typeof finishedLabel === 'string' && finishedLabel) {
      onCountFinished?.(finishedLabel);
    }
  };

  // Navigation-only seam. Do not use exitSession: it would clear the Pack
  // target. Pack orientation/restoration belongs to the next slice.
  const enterPackHandoff = (batchId: string) => {
    setActiveSession(null);
    onPackSessionEnter?.(batchId);
  };

  // GH-1392 — a warehouse without bins keeps stock at its root, which is not a place to name.
  const lineList = (lines: Array<{ id: string; product: string | null; where: string; done?: string }>) => {
    const next = lines.find((l) => !l.done)?.id;
    return lines.map((l) => ({ id: l.id, name: l.product ?? 'Product', where: /^WH-\d+-ROOT$/.test(l.where) ? null : l.where,
      state: l.done ?? (l.id === next ? 'Next' : null) }));
  };

  // Active pick session
  if (activeSession?.type === 'pick') {
    let pendingOperation: PendingPickOperation | null = null;
    try { pendingOperation = onReadPendingPick?.(activeSession.batchId) ?? null; }
    catch { return <Alert severity="error">Pick is paused: this browser could not read its pending confirmation. Do not scan.</Alert>; }
    const session = (
      <PickSessionPage
        key={`${activeSession.batchId}:${currentUserId}`}
        pendingOperation={pendingOperation}
        onRecoveryConfirmed={receipt => onClearPendingPick?.(activeSession.batchId, receipt)}
        onCheckPendingPick={onReadPendingPick ? () => onReadPendingPick(activeSession.batchId) : undefined}
        pickBatchId={activeSession.batchId}
        lineItems={activeSession.lineItems}
        onComplete={exitSession}
        onStartPacking={enterPackHandoff}
        onResolveBarcode={onResolveBarcode}
        onConfirmScan={(params) => onConfirmScan(activeSession.batchId, params)}
        onVerifyLocation={onVerifyPickLocation ? (params) => onVerifyPickLocation(activeSession.batchId, params) : undefined}
        onReportException={(params) => onReportException(activeSession.batchId, params)}
        onPickComplete={() => onPickComplete(activeSession.batchId)}
        onStartPicking={() => startPickBatch(activeSession.batchId)}
        // PICK-RESUME-SEMANTICS-01 — only exact canonical `picking` resumes
        // execution; unknown/unresolved status keeps the Brief. Derived per
        // render so status resolving after the session still applies.
        // SF-PICK-ASSIGN-01 — and only for the batch's current owner; anyone
        // else stays on the Brief, whose Start goes through the claim.
        resumePicking={(() => {
          const batch = batches.find((b) => b.pick_batch_id === activeSession.batchId);
          return batch?.status === 'picking' && currentUserId != null && batch.picked_by === currentUserId;
        })()}
        custodyAckRequired={(() => {
          const local = pickCustodyAck[activeSession.batchId];
          if (local) return local.required;
          return Boolean(batches.find((b) => b.pick_batch_id === activeSession.batchId)?.pick_custody_ack_required);
        })()}
        unitsPickedBeforeTakeover={
          pickCustodyAck[activeSession.batchId]?.unitsPicked
          ?? batches.find((b) => b.pick_batch_id === activeSession.batchId)?.units_picked
          ?? 0
        }
        onAcknowledgeCustody={() => acknowledgePickCustody(activeSession.batchId)}
        // SF-PICK-ASSIGN-01 C008 — resume after a lost connection: ownership
        // first (read-only), then the authoritative remaining work.
        onRevalidateSession={onRevalidatePickOwnership ? async () => {
          const batchId = activeSession.batchId;
          const outcome = await onRevalidatePickOwnership(batchId);
          const items = await onFetchLineItems(batchId);
          setActiveSession((s) => (s?.type === 'pick' && s.batchId === batchId ? { ...s, lineItems: items } : s));
          return { lineItems: items, outcome: outcome || undefined };
        } : undefined}
        onVerifyResume={onResumePickSession ? () => resumePickBatch(activeSession.batchId) : undefined}
        floorZones={pickFloorZones}
        isOnline={isOnline}
        queuedCount={queuedCount}
      />
    );
    if (!renderTaskDevice) return session;
    const { batchId } = activeSession;
    const batch = batches.find((b) => b.pick_batch_id === batchId);
    return renderTaskDevice({
      type: 'pick', id: batchId, label: `Batch ${batchId.slice(0, 8).toUpperCase()}`,
      progress: batch ? `${batch.units_picked} of ${batch.total_units} units picked` : '',
      inProgress: batch?.status === 'picking' && currentUserId != null && batch.picked_by === currentUserId,
      // Only what is left: picked lines leave this list, and the progress above counts them.
      loadLines: async () => lineList((await onFetchLineItems(batchId)).map((l) => ({
        id: l.reservation_allocation_id ?? `${l.lasyncro_line_item_id}:${l.location_code}`, product: l.product_title, where: l.location_code }))),
      reload: async () => {
        const items = await onFetchLineItems(batchId);
        setActiveSession((s) => (s?.type === 'pick' && s.batchId === batchId ? { ...s, lineItems: items } : s));
        onRefresh();
      },
      leave: () => exitSession(),
    }, session);
  }

  // Active pack session (WEB-PACK-02 — item-centric free-scan)
  if (activeSession?.type === 'pack') {
    const returnToListening = () => {
      enterPackHandoff(activeSession.freeScanResult.pick_batch_id);
      onRefresh();
    };
    return (
      <PackSessionPage
        key={[packShopId,currentUserId,activeSession.freeScanResult.lasyncro_order_id,activeSession.freeScanResult.pack_session?.id].join('/')}
        shopId={packShopId} readRecovery={onReadPackRecovery}
        initialFreeScanResult={activeSession.freeScanResult}
        onRefreshOrder={onOpenPackOrder ? () => onOpenPackOrder(activeSession.freeScanResult.pick_batch_id, activeSession.freeScanResult.lasyncro_order_id) : undefined}
        onAcknowledgeCustody={onAcknowledgePackCustody ? () => onAcknowledgePackCustody(activeSession.freeScanResult.pick_batch_id, activeSession.freeScanResult.lasyncro_order_id) : undefined}
        onRelease={onReleasePackOrder ? () => onReleasePackOrder(activeSession.freeScanResult.pick_batch_id, activeSession.freeScanResult.lasyncro_order_id) : undefined}
        onRequestDecision={(lineId) => onRaisePackDecision(activeSession.freeScanResult.pick_batch_id, {
          pick_batch_id: activeSession.freeScanResult.pick_batch_id,
          lasyncro_order_id: activeSession.freeScanResult.lasyncro_order_id,
          lasyncro_line_item_id: lineId, exception_type: 'short_pick', question: 'ship_partial',
        })}
        onReportPackProblem={(line, exceptionType, notes, extra) => onReportPackException(activeSession.freeScanResult.pick_batch_id, {
          lasyncro_line_item_id: line.lasyncro_line_item_id, lasyncro_variant_id: line.lasyncro_variant_id,
          // An exact-LSU defect is one unit not packable (server contract: 1 required, 0 found).
          ...(extra?.lasyncro_unit_id
            ? { quantity_required: 1, quantity_found: 0 }
            : { quantity_required: line.quantity, quantity_found: line.packed_quantity }),
          exception_type: exceptionType, notes, ...extra,
        })}
        onRegisterOutbound={onRegisterPackOutbound}
        onPackFreeScan={onPackFreeScan}
        onPackCountConfirm={async (params) => {
          return onConfirmPackScan(activeSession.freeScanResult.pick_batch_id, {
            lasyncro_order_id: activeSession.freeScanResult.lasyncro_order_id,
            ...params,
          });
        }}
        onPrintInvoice={onPrintInvoice}
        onPrintLabel={onPrintLabel}
        onRecordParcelMeasurement={onRecordParcelMeasurement}
        labelPurchasingEnabled={labelPurchasingEnabled}
        onCreateProblemTask={onCreateProblemTask}
        onComplete={exitSession}
        // SF-PACK-UX-1337 (A): the completed order hands the next scan over once; the listening-state entry
        // (same free-scan request, same in-flight guard and error surface) opens/resumes that order with it.
        onReturnToListening={returnToListening}
        onScanNext={(value) => { returnToListening(); void handlePackFreeScan(value); }}
        onCarryWarning={carryPackWarning}
        onPackCompleted={(c) => setPackCompleted({ ...c, reprint: 'idle' })}
        carriedWarnings={packCarried}
        onDismissCarriedWarning={dismissPackWarning}
        onNextParcel={onNextPackParcel ? (eventId) => onNextPackParcel(activeSession.freeScanResult.pick_batch_id, activeSession.freeScanResult.lasyncro_order_id, eventId) : undefined}
        onSetParcelPackaging={onSetPackParcelPackaging ? (parcelId, profileId) => onSetPackParcelPackaging(activeSession.freeScanResult.pick_batch_id, activeSession.freeScanResult.lasyncro_order_id, parcelId, profileId) : undefined}
        loadPackagingProfiles={onLoadPackagingProfiles}
      />
    );
  }

  // Active receive session
  if (activeSession?.type === 'receive') {
    // WS-UX-RECEIVE-D4R S8-C3 — reports whether this read was applied, so a
    // close outcome is decided only by a canonical read that actually landed.
    const refreshReceiveSession = async (): Promise<ReceiveRefreshResult> => {
      if (!onFetchReceiveJob) return { applied: false };
      // GH-1241 S3C-M2 — same authority as E1 entry reads: a refresh started
      // before exit, before a (re)open, or before a newer refresh never lands.
      const generation = receiveEntryGenerationRef.current;
      const sequence = ++receiveRefreshSequenceRef.current;
      const receiveJobId = activeSession.receiveJobId;
      const latest = await onFetchReceiveJob(receiveJobId);
      const current = activeSessionRef.current;
      if (
        generation !== receiveEntryGenerationRef.current
        || sequence !== receiveRefreshSequenceRef.current
        || current?.type !== 'receive'
        || current.receiveJobId !== receiveJobId
      ) {
        return { applied: false };
      }
      setActiveSession({
        type: 'receive',
        receiveJobId: activeSession.receiveJobId,
        poId: latest.job.po_id,
        poNumber: latest.job.po_number ?? activeSession.poNumber ?? null,
        supplierName: latest.job.supplier_name,
        jobStatus: latest.job.status,
        assignedOperatorId: latest.job.assigned_operator_id ?? null,
        closedAt: latest.job.closed_at ?? null,
        actualDeliveryDate: latest.job.actual_delivery_date ?? null,
        deliveryAccountingVersion: latest.job.delivery_accounting_version ?? null,
        lines: latest.lines,
      });
      return { applied: true, jobStatus: latest.job.status ?? null, closedAt: latest.job.closed_at ?? null };
    };
    const resolvedReceiveMode = receiveMode?.receiveJobId === activeSession.receiveJobId ? receiveMode : null;
    // Missing host writers fail closed rather than reporting a write that never happened.
    const unavailableReceiveWrite = (what: string) =>
      Promise.reject(new Error(`${what} is unavailable. Return to Operations and try again.`));

    return (
      <ReceiveSessionPage
        receiveJobId={activeSession.receiveJobId}
        poId={activeSession.poId}
        poNumber={activeSession.poNumber}
        supplierName={activeSession.supplierName}
        jobStatus={activeSession.jobStatus}
        assignedOperatorId={activeSession.assignedOperatorId}
        currentUserId={currentUserId}
        closedAt={activeSession.closedAt}
        actualDeliveryDate={activeSession.actualDeliveryDate}
        lines={activeSession.lines}
        onClaimJob={() =>
          onClaimReceiveJob?.(activeSession.receiveJobId) ??
          Promise.reject(
            new Error('Receive claim is unavailable. Return to Operations and try again.')
          )
        }
        onInspectLine={(params) => onInspectReceiveLine?.(activeSession.receiveJobId, params) ?? unavailableReceiveWrite('Finishing a line')}
        onPersistLineProgress={(lineId, params) => onPersistReceiveLineProgress?.(activeSession.receiveJobId, lineId, params) ?? unavailableReceiveWrite('Saving count progress')}
        onConfirmLineCount={onConfirmReceiveLineCount
          ? (lineId, params) => onConfirmReceiveLineCount(activeSession.receiveJobId, lineId, params)
          : undefined}
        onRecountLine={onRecountReceiveLine
          ? (lineId) => onRecountReceiveLine(activeSession.receiveJobId, lineId)
          : undefined}
        onReportException={(params) => onReportReceiveException?.(activeSession.receiveJobId, params) ?? unavailableReceiveWrite('Reporting a problem')}
        onApproveOverDelivery={(params) => onApproveOverDelivery(activeSession.receiveJobId, params)}
        onCloseJob={(params) => onCloseReceiveJob?.(activeSession.receiveJobId, params) ?? unavailableReceiveWrite('Closing this Receive')}
        onComplete={exitSession}
        onResolveBarcode={onResolveBarcode}
        onPrintUnitLabels={onPrintUnitLabels}
        onPrintProductCode={onPrintProductCode}
        onConfirmProductCode={onConfirmProductCode}
        onConfirmUnitLabelsPrinted={onConfirmUnitLabelsPrinted}
        onResolveProblemBin={onResolveReceiveProblemBin ? (value) => onResolveReceiveProblemBin(activeSession.receiveJobId, value) : undefined}
        onPlaceHeldUnit={onPlaceReceiveHeldUnit ? (params) => onPlaceReceiveHeldUnit(activeSession.receiveJobId, params) : undefined}
        onRefresh={refreshReceiveSession}
        onExecutionFocusChange={handleReceiveExecutionFocusChange}
        sessionMode={resolvedReceiveMode?.mode ?? 'resolving'}
        reconciliation={resolvedReceiveMode?.reconciliation ?? null}
        onSaveReconciliationDraft={onSaveReceiveReconciliationDraft
          ? (payload) => onSaveReceiveReconciliationDraft(activeSession.receiveJobId, payload)
          : undefined}
        onFinalizeReconciliation={onFinalizeReceiveReconciliation
          ? (payload) => onFinalizeReceiveReconciliation(activeSession.receiveJobId, payload)
          : undefined}
      />
    );
  }

  // L1.3: Free Stow and Problem Bin execution render in the shell host.

  // Active stow session
  if (activeSession?.type === 'stow') {
    return (
      <StowSessionPage
        initialTaskId={activeSession.taskId}
        initialStep={pendingStowStep}
        currentUserId={currentUserId}
        onComplete={exitSession}
        // STOW-SESSION-TRANSITION-01 — the child reports its OWN current task
        // ID with every call (same-task step change, or an automatic
        // advance to a different task). Never derive taskId from the
        // activeSession closure captured when this element was created —
        // that was the root cause of the stale-URL/stale-parent-session
        // defect: activeSession.taskId still pointed at a just-completed
        // task after StowSessionPage silently advanced to the next one.
        // Both the local session identity and the persisted URL must move
        // together to the task the child actually reports.
        onActiveTaskChange={(taskId, step) => {
          setActiveSession((session) =>
            session?.type === 'stow' && session.taskId !== taskId
              ? { type: 'stow', taskId }
              : session
          );
          onStowSessionStepChange?.(taskId, step);
        }}
        onFetchTasks={onFetchStowTasks ?? (() => Promise.resolve([]))}
        onResolveLocation={onResolveLocation ?? (() => Promise.resolve(null))}
        onAssignLocation={(taskId, locationCode) =>
          onAssignStowLocation?.(taskId, locationCode) ?? Promise.resolve()
        }
        onClaimTask={(taskId) =>
          onClaimStowTask?.(taskId) ?? Promise.resolve()
        }
        onResolveBarcode={onResolveBarcode}
        countedStow={countedStow}
        onConfirmStow={(taskId, qty, lasyncroUnitId) =>
          onConfirmStow?.(taskId, qty, lasyncroUnitId) ??
          // STOW-SPLIT-01 — StowSession requires the authoritative committed
          // server result. Never silently resolve when the confirm adapter is absent,
          // because that would let the scanner advance without a warehouse mutation.
          Promise.reject(
            new Error(
              'Stow confirmation is unavailable. Return to Operations and try again.'
            )
          )
        }
        onQuarantineStow={onQuarantineStow}
        onResolveProblemBin={onResolveProblemBin}
        onFetchPlacements={(taskId) =>
          onFetchStowPlacements?.(taskId) ?? Promise.resolve([])
        }
        // STOW-UX-01 — the same warehouse.operations + wms:read geometry the
        // Pick map uses (GH-1222). Stow acquires nothing of its own, so it can
        // never reach the Growth-gated /layout or /grid/occupancy.
        floorZones={pickFloorZones}
      />
    );
  }

  if (activeSession?.type === 'count'
    &&(!recountLocked||(recountRecovery&&recountRecoveryReadable
       &&activeSession.task.purpose!=='opening_inventory'))) {
    const session = (
      <CountingSessionPage
        // L2.8 OC-05: each opening location is its own session state.
        key={activeSession.task.recount_task_id}
        task={activeSession.task}
        onComplete={exitSession}
        onFetchLines={onFetchCountingLines}
        onFetchFindings={onFetchCountingFindings}
        onCreateFinding={onCreateCountingFinding}
        recountRecovery={recountRecovery}
        onClaimTask={onClaimCountingTask}
        onResolveBarcode={onResolveBarcode}
        onRecordCount={onRecordCountingLine}
        onSkipLine={onSkipCountingLine}
        onCloseTask={onCloseCountingTask}
        onSearchProducts={searchActiveCountingProducts}
        onCreateOpeningLine={onCreateOpeningLine}
        onRemoveOpeningLine={onRemoveOpeningLine}
        onScanIdentity={onScanIdentity}
        onSealIdentity={onSealIdentity}
        onCompleteOpening={async (taskId, claimGeneration) => {
          const outcome = await onCompleteOpening(taskId, claimGeneration);
          // L2.8 OC-06 / UX-11: re-read authoritative progress before continuing,
          // so the completed bin is green and the next one current. A failed
          // refresh never undoes the completed bin.
          try { await onRefreshOpeningInventory?.(); } catch { /* progress re-reads on entry */ }
          return outcome;
        }}
        openingInventoryProgress={activeSession.task.purpose === 'opening_inventory'
          ? scopeOpeningProgress(openingInventory?.progress ?? null, correctionScopeLocations)
          : null}
        onContinueOpeningLocation={activeSession.task.purpose === 'opening_inventory'
          ? continueOpeningLocation
          : undefined}
        autoClaimOnEntry={activeSession.task.purpose === 'opening_inventory' && activeSession.autoClaim === true}
        openingInventorySpotlight={openingInventorySpotlight}
        onExecutionFocusChange={handleCountExecutionFocusChange}
        suspended={isOpsConsoleOpen}
        floorZones={pickFloorZones}
      />
    );
    const { task } = activeSession;
    if (!renderTaskDevice || task.purpose === 'opening_inventory') return session;
    const latest = recountTasks?.find((t) => t.recount_task_id === task.recount_task_id) ?? task;
    return renderTaskDevice({
      type: 'count', id: task.recount_task_id, label: task.label, progress: `${latest.counted_count} of ${latest.line_count} items counted`,
      // Unclaimed counts pass too: the header appears only after the claim, which this list may not show yet.
      inProgress: ['dispatched', 'claimed', 'counting'].includes(latest.status)
        && (latest.claimed_by == null || latest.claimed_by === currentUserId),
      loadLines: async () => lineList((await onFetchCountingLines(task.recount_task_id)).map((l) => ({
        id: l.recount_line_id, product: l.product_title ?? l.variant_title, where: l.location_code,
        done: l.counted_at ? 'Counted' : l.skipped_at ? 'Skipped' : undefined }))),
      // The session reads its own lines when it opens.
      reload: async () => onRefresh(),
      leave: () => exitSession(),
    }, session);
  }

  if (activeSession?.type === 'return') {
    return (
      <ReturnSessionPage
        returnJobId={activeSession.returnJobId}
        onFetchReturnJob={onFetchReturnJob}
        onAddReturnLine={onAddReturnLine}
        onProcessReturnLine={onProcessReturnLine}
        onCompleteReturnJob={onCompleteReturnJob}
        onComplete={exitSession}
      />
    );
  }

  // WMS-OPS-LIFECYCLE-IA-02 — Pack execution entry. Operations hands off only
  // the batch identity (packBatchId); nothing is claimed or recorded until the
  // operator scans here. This is the consequential Pack scanner
  // (onPackFreeScan) that previously sat on the Operations overview; the
  // overview Quick Scan is now read-only resolution. Pack execution stays
  // order/parcel authority: the first scan resolves the order to pack.
  if (pendingPackBatchId) {
    const packBatch = batches.find((batch) => batch.pick_batch_id === pendingPackBatchId);
    const packOrderCount = new Set(
      (readyToPackOrders ?? [])
        .filter((order) => order.pick_batch_id === pendingPackBatchId)
        .map((order) => order.lasyncro_order_id)
    ).size;

    return (
      <Box sx={{ p: { xs: '20px 16px', md: '24px' }, maxWidth: 640, mx: 'auto', width: '100%', boxSizing: 'border-box' }}>
        <Button
          variant="text"
          size="small"
          onClick={() => exitSession()}
          sx={{ minWidth: 'auto', px: 0, mb: 1.5, fontSize: 12, textTransform: 'none', color: 'var(--accent-text)' }}
        >
          Return to Operations
        </Button>
        <Typography component="h1" sx={{ fontSize: 22, fontWeight: 700, color: 'var(--ink)', letterSpacing: '-0.01em' }}>
          Pack batch {pendingPackBatchId.slice(0, 8).toUpperCase()}
        </Typography>
        {packBatch && (
          <Typography sx={{ mt: 0.5, fontSize: 13, fontWeight: 400, color: 'var(--ink-3)', fontVariantNumeric: 'tabular-nums' }}>
            {packOrderCount > 0 ? `${packOrderCount} ${packOrderCount === 1 ? 'order' : 'orders'} · ` : ''}
            {packBatch.total_units} {packBatch.total_units === 1 ? 'unit' : 'units'}
          </Typography>
        )}

        <Box sx={{
          mt: 2.5, display: 'flex', alignItems: 'center', gap: 1.25,
          bgcolor: 'var(--surface)', border: '1.5px solid',
          borderColor: packScanError ? 'var(--critical-border)' : 'var(--accent-border)',
          borderRadius: '10px', px: 1.5, py: 1,
        }}>
          {packScanLoading
            ? <CircularProgress size={16} sx={{ color: 'var(--accent-text)' }} />
            : <ScanBarcode size={18} color={packScanError ? 'var(--critical-ink)' : 'var(--accent)'} />}
          <TextField
            inputRef={packEntryInputRef}
            autoFocus
            fullWidth
            variant="standard"
            placeholder={packEntryUncertain || !isOnline ? 'Scanning paused — reconnecting…' : 'Scan an item or invoice barcode to begin packing'}
            disabled={packScanLoading || !!packEntryUncertain || !isOnline}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                const val = packEntryInputRef.current?.value.trim();
                if (val) void handlePackFreeScan(val);
              }
            }}
            autoComplete="off"
            InputProps={{ disableUnderline: true }}
            sx={{ '& .MuiInputBase-input': { fontFamily: 'inherit', fontSize: 15, color: 'var(--ink-3)' } }}
          />
        </Box>
        {packScanError && (
          <Alert severity="error" sx={{ mt: 1, py: 0.5, fontSize: 13, borderRadius: '8px' }}>
            {packScanError}
          </Alert>
        )}
        {returnChoice && (
          <Alert severity="info" role="status" data-testid="return-package-choice" onClose={() => setReturnChoice(null)}
            sx={{ mt: 1, py: 0.5, fontSize: 13, borderRadius: '8px',
              '& .MuiAlert-message': { display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', minWidth: 0 } }}>
            <span>This order has more than one package coming back. Which package are you holding?</span>
            {returnChoice.candidates.map((candidate, index) => (
              <Button
                key={candidate.returnJobId}
                size="small"
                variant="text"
                disabled={packScanLoading}
                data-testid={`return-package-choice-${candidate.returnJobId}`}
                onClick={() => void handlePackFreeScan(returnChoice.scannedValue, candidate.returnJobId)}
                sx={{ minHeight: 32, py: 0 }}
              >
                {candidate.parcelSequence ? `Package ${candidate.parcelSequence}` : `Return ${index + 1}`}
              </Button>
            ))}
          </Alert>
        )}
        {packEntryUncertain && (
          <Alert severity="warning" role="status" data-testid="pack-entry-uncertain" sx={{ mt: 1, py: 0.5, fontSize: 13, borderRadius: '8px' }}
            action={packEntryUncertain.phase === 'failed' ? (
              <Button size="small" color="inherit" onClick={() => setPackEntryUncertain({ ...packEntryUncertain, phase: 'checking' })}>
                Check again
              </Button>
            ) : undefined}>
            {packEntryUncertain.phase === 'offline'
              ? `Connection lost while scanning ${packEntryUncertain.value}. Scanning is paused until the connection is back.`
              : packEntryUncertain.phase === 'checking'
                ? `Checking what was recorded for ${packEntryUncertain.value}…`
                : `Could not reach SynchroFlow to check ${packEntryUncertain.value}. Scanning stays paused.`}
          </Alert>
        )}
        {packCompleted && (
          <Alert severity="success" role="status" data-testid="pack-completed-notice" onClose={() => setPackCompleted(null)}
            sx={{ mt: 1, py: 0.25, fontSize: 13, borderRadius: '8px', '& .MuiAlert-message': { display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', minWidth: 0 } }}>
            <span>Order {packCompleted.orderRef} packed. Scan the next order.</span>
            <Button size="small" variant="text" disabled={packCompleted.reprint === 'printing'}
              onClick={() => void reprintCompletedInvoice(packCompleted.orderId)} sx={{ minHeight: 32, py: 0 }}>
              {packCompleted.reprint === 'printing' ? 'Reprinting…' : packCompleted.reprint === 'failed' ? 'Retry invoice' : 'Reprint invoice'}
            </Button>
            {packCompleted.reprint === 'sent' && <span>Invoice requested.</span>}
            {packCompleted.reprint === 'failed' && <span>Invoice reprint failed.</span>}
          </Alert>
        )}
        {packCarried.map((w) => (
          <Alert key={w.orderId} severity="warning" data-testid="pack-carried-warning" onClose={() => dismissPackWarning(w.orderId)}
            sx={{ mt: 1, py: 0.25, fontSize: 12, borderRadius: '8px' }}>
            Order {w.orderRef}: {w.message} Reprint or check it from Packed orders.
          </Alert>
        ))}
        {/* F04 G1: Packed orders + Reprint stays one click away while any document warning is open. */}
        {packCarried.length > 0 && onFetchPackedOrders && (
          <Box sx={{ mt: 1 }} data-testid="pack-carried-packed-orders">
            <PackedOrdersAccess
              onFetchPackedOrders={onFetchPackedOrders}
              onReprintInvoice={(orderId) => onPrintInvoice(orderId, { explicit: true })}
              onFetchLabelStatus={onFetchLabelStatus}
              onGenerateLabel={onGeneratePackedLabel}
              onReconcileLabel={onReconcilePackedLabel}
              onOpenCarrierSettings={onOpenCarrierSettings}
              onRecordParcelMeasurement={onRecordParcelMeasurement}
              onOpenLabel={onOpenLabel}
              onAttachExternalLabel={onAttachExternalLabel} onConfirmHandover={onConfirmHandover}
            />
          </Box>
        )}
        {/* SF-PACK-GENERIC-ENTRY-01 — generic-only orders have no LSU: select the order. */}
        {onOpenPackOrder && (
          <PackOrderPicker
            key={`${pendingPackBatchId}:${packPickerEpoch}`}
            batchId={pendingPackBatchId}
            onFetchOrders={onFetchPackOrders}
            onFetchQueue={onFetchPackQueue}
            onTakeover={onTakeOverPackOrder ? (order, expected) => onTakeOverPackOrder(pendingPackBatchId, order, expected) : undefined}
            onAuthorize={onAuthorizePackTakeover ? (order, expected, operator, reason) => onAuthorizePackTakeover(pendingPackBatchId, order, expected, operator, reason) : undefined}
            canAssign={canAssignPack}
            onFetchAssignees={onFetchPackAssignees}
            resumeOrderId={pendingPackOrderId === packCompleted?.orderId ? null : pendingPackOrderId ?? null}
            disabled={packScanLoading}
            onOpenOrder={async (orderId) => {
              const result = await onOpenPackOrder(pendingPackBatchId, orderId);
              setPackCompleted(null);
              setActiveSession({ type: 'pack', freeScanResult: result });
              onPackOrderEnter?.(pendingPackBatchId, orderId);
            }}
          />
        )}
      </Box>
    );
  }

  // BATCH-DETAIL-HANDOFF-01 — protected Pick URL first paint.
  //
  // A targeted ?batchId= URL already declares which workflow the merchant
  // intends to enter. enterPickSession() resolves from a passive effect, so
  // without this synchronous render guard the ordinary Warehouse body can
  // commit for one frame before the Pick Brief exists.
  //
  // Match the existing Counting precedent: hold the ordinary body while the
  // requested session resolves, then render either the Pick Brief or an
  // explicit target-specific failure. Navigation/restoration remains
  // non-mutating; Start Picking is still the claim boundary.
  if (pendingPickBatchId) {
    if (sessionError) {
      // WAREHOUSE-SESSION-FOCUS-02B — a focused Pick hides all navigation, so
      // the failure carries its own non-mutating exit through the existing
      // session exit (clears batchId + focus). No claim, no fabricated Brief.
      return (
        <Box
          sx={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 2,
            px: 2,
            py: 8,
          }}
        >
          <Alert
            severity="error"
            sx={{
              width: '100%',
              maxWidth: 560,
              borderRadius: '10px',
            }}
          >
            {sessionError}
          </Alert>
          <Button
            variant="text"
            size="small"
            onClick={() => {
              setSessionError(null);
              exitSession();
            }}
            sx={{ minWidth: 'auto', px: 0, fontSize: 11, textTransform: 'none' }}
          >
            Leave pick
          </Button>
        </Box>
      );
    }

    return (
      <Box
        role="status"
        aria-label="Loading pick session"
        sx={{
          display: 'flex',
          justifyContent: 'center',
          py: 8,
        }}
      >
        <CircularProgress size={24} />
      </Box>
    );
  }

  // GH-1188 — protected count mode begins at the Brief. While a focused count
  // URL is still resolving (task read pending, or a usable task whose session
  // the resolution effect has not committed yet) the ordinary Warehouse body
  // must not paint. Once settled with no usable task this hold releases and
  // the existing fail-open path proceeds; loading never fails open.
  if (
    countFocusRequested &&
    pendingCountTaskId &&
    activeSession?.type !== 'count' &&
    (
      !recountTasksSettled ||
      (
        !recountLocked &&
        findUsableCountTask(recountTasks, pendingCountTaskId, currentUserId) !== undefined
      )
    )
  ) {
    return (
      <Box
        role="status"
        aria-label="Loading count session"
        sx={{ display: 'flex', justifyContent: 'center', py: 8 }}
      >
        <CircularProgress size={24} />
      </Box>
    );
  }

  // Lifecycle tallies count batches, not order rows or physical quantities.
  const workCounts: WorkTallyCounts = {
    picking: pickingBatches.length,
    readyToPack: readyPackBatches.length,
    packing: packingBatches.length,
    puttingAway: visibleStowTasks.length,
    receiving: receiveWorkJobs.length,
    counting: recountLocked ? 0 : countingTasks.length,
  };

  const isOperatorShell = operationsShell === 'operator';

  const readyOrderCount = (batchId: string) => {
    const orderIds = (readyToPackOrders ?? [])
      .filter((order) => order.pick_batch_id === batchId)
      .map((order) => order.lasyncro_order_id);
    return orderIds.length > 0 ? new Set(orderIds).size : undefined;
  };

  const renderBatchCard = (batch: WmsBatch) => (
    <BatchCard
      key={batch.pick_batch_id}
      batch={batch}
      currentUserId={currentUserId}
      onOpenPick={(id) => { closeStageList(); void enterPickSession(id); }}
      onOpenPack={(id) => { closeStageList(); enterPackHandoff(id); }}
      orderCount={readyOrderCount(batch.pick_batch_id)}
      board={!isOperatorShell}
      canAssignPick={!isOperatorShell && Boolean(canAssignPick)}
      onAssignRequest={(b) => { closeStageList(); void openPickAssignDialog(b); }}
      onMakeFirstToClaim={(b) => void makePickFirstToClaim(b)}
    />
  );

  const renderReceiveCard = (job: WmsOpenReceiveJob) => (
    <ReceiveWorkCard
      key={job.receive_job_id}
      job={job}
      isOwnJob={job.assigned_operator_id === currentUserId}
      canManageAssignment={!isOperatorShell && Boolean(canReassignReceive)}
      onOpen={(jobId) => { closeStageList(); void enterReceiveSession(jobId); }}
      onReassignRequest={(j) => { closeStageList(); void openReceiveReassignDialog(j); }}
      board={!isOperatorShell}
    />
  );

  const renderStowCard = (task: WmsStowTask) => (
    <StowTaskCard
      key={task.stow_task_id}
      task={task}
      currentUserId={currentUserId}
      canAssignStow={!isOperatorShell && canAssignStow}
      onOpen={(id) => { closeStageList(); onStowSessionEnter?.(id); setActiveSession({ type: 'stow', taskId: id }); }}
      onAssignRequest={(t) => { closeStageList(); void openStowAssignDialog(t); }}
      onMakeFirstToClaim={(t) => void makeStowFirstToClaim(t)}
      board={!isOperatorShell}
    />
  );

  const renderCountCard = (task: CountingTask) => (
    <CountingTaskCard
      key={task.recount_task_id}
      task={task}
      currentUserId={currentUserId}
      onOpen={(selectedTask) => {
        onCountSessionEnter?.(selectedTask.recount_task_id);
        setActiveSession({ type: 'count', task: selectedTask });
      }}
    />
  );

  // Owner/Admin pipeline: each lifecycle stage directly owns its work.
  // Every batch has exactly one lifecycle home; pack_complete has none here.
  // C2-005 — explicit reprint only; never opens Pack or prints on browse.
  const packedOrdersEntry = onFetchPackedOrders ? (
    <PackedOrdersAccess
      requestedOrderId={pendingHandoverOrderId}
      requestedParcelId={pendingHandoverParcelId}
      onFetchPackedOrders={onFetchPackedOrders}
      onReprintInvoice={(orderId) => onPrintInvoice(orderId, { explicit: true })}
      onFetchLabelStatus={onFetchLabelStatus}
      onGenerateLabel={onGeneratePackedLabel}
      onReconcileLabel={onReconcilePackedLabel}
      onOpenCarrierSettings={onOpenCarrierSettings}
      onRecordParcelMeasurement={onRecordParcelMeasurement}
      onOpenLabel={onOpenLabel}
      onAttachExternalLabel={onAttachExternalLabel} onConfirmHandover={onConfirmHandover}
    />
  ) : null;

  const stageWork: Record<OperationsLifecycleStage, {
    count: number | null;
    lead?: ReactNode;
    items: ReactNode[];
    empty?: ReactNode;
  }> = {
    receive: {
      count: receiveWorkJobs.length,
      lead: receiveWorkJobs.length > 0 &&
        receiveAssignedWorkSpotlight &&
        !receiveAssignedWorkSpotlight.isDismissed ? (
          <SpotlightCoachMark
            title="Receive work assigned to you"
            body="Open a shipment to review the Receive Brief, then Claim & Start Receive. Assignment reserves the work for you; it does not start the job."
            isDismissed={receiveAssignedWorkSpotlight.isDismissed}
            onDismiss={receiveAssignedWorkSpotlight.dismiss}
          />
        ) : undefined,
      items: receiveWorkJobs.map(renderReceiveCard),
      empty: <StageEmpty>No shipments to receive.</StageEmpty>,
    },
    'put-away': {
      count: visibleStowTasks.length,
      items: visibleStowTasks.map(renderStowCard),
      empty: <StageEmpty>Received stock appears here when it needs a warehouse location.</StageEmpty>,
    },
    pick: {
      count: pickingBatches.length,
      items: pickingBatches.map(renderBatchCard),
      empty: <StageEmpty>No batches to pick.</StageEmpty>,
    },
    pack: {
      // Batch/group grain: a ready batch of N orders is one Pack context.
      count: readyPackBatches.length + packingBatches.length,
      lead: packedOrdersEntry ?? undefined,
      items: [...readyPackBatches, ...packingBatches].map(renderBatchCard),
      empty: <StageEmpty>Picked batches appear here ready to pack.</StageEmpty>,
    },
    ship: {
      count: null,
      items: [],
      empty: (
        <Box
          data-layout="ship-empty-state"
          sx={{
            // PARITY-04: one centered empty-state group filling the stage body.
            flexGrow: 1,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            alignItems: 'center',
            textAlign: 'center',
            gap: 0.5,
          }}
        >
          {/* Status-neutral: Operations has no canonical carrier status. */}
          <Typography sx={{ fontSize: 12.5, fontWeight: 500, color: 'var(--ink-2)' }}>Carrier setup</Typography>
          <Typography sx={{ fontSize: 12, fontWeight: 300, color: 'var(--ink-4)' }}>
            Packed orders queue here for label and handoff.
          </Typography>
          {onConnectCarrier && (
            <Box component="button" type="button" onClick={onConnectCarrier} sx={{ ...STAGE_TEXT_ACTION_SX, mt: 0.5 }}>
              Configure carriers <span aria-hidden="true">→</span>
            </Box>
          )}
        </Box>
      ),
    },
  };

  // WMS-OPS-OWNER-1A-ALIGNMENT — header summary reads the same stage grain the
  // board reports (jobs, stow tasks, pick batches, Pack contexts). Ship is
  // structural (null) and Count work is not lifecycle work: neither contributes.
  const lifecycleStageCounts = OPERATIONS_LIFECYCLE_STAGES
    .map(({ stage }) => stageWork[stage].count)
    .filter((count): count is number => count !== null);
  const openLifecycleWork = lifecycleStageCounts.reduce((sum, count) => sum + count, 0);
  const activeLifecycleStages = lifecycleStageCounts.filter((count) => count > 0).length;
  const lifecycleSummary =
    `${openLifecycleWork} open ${openLifecycleWork === 1 ? 'task' : 'tasks'} across ` +
    `${activeLifecycleStages} ${activeLifecycleStages === 1 ? 'stage' : 'stages'}`;

  // Reconcile inventory — the single management inventory-maintenance entry.
  // Due = canonical open Count tasks, shown even while recount is locked.
  // RC04-A — counts waiting for an owner decision live in the same Reconcile
  // reveal. Management only, entitled only, and only when wired (fail closed).
  const reviewTasks = !isOperatorShell && canManageRecount && !recountLocked && onFetchRecountReview && onReviewRecountLine && onCommitRecount
    ? (recountTasks ?? []).filter((task) => task.status === 'manual_review')
    : [];
  const reconcileDueCount = countingTasks.length + reviewTasks.length;
  const reconcileOpensCountReveal = !recountLocked && reconcileDueCount > 0;
  // Operator shell — Current work (claimed / in progress, resumable by this
  // operator) and Up next (assigned, then available). Ordering is a total
  // order over current data, never input-array order: tier, then oldest,
  // then lifecycle position, then identity.
  type OperatorWorkItem = { key: string; tier: number; at: number; stageOrder: number; node: ReactNode };
  const timeOf = (value?: string | null) => {
    const parsed = value ? Date.parse(value) : Number.NaN;
    return Number.isNaN(parsed) ? Number.MAX_SAFE_INTEGER : parsed;
  };
  const compareOperatorWork = (a: OperatorWorkItem, b: OperatorWorkItem) =>
    a.tier - b.tier || a.at - b.at || a.stageOrder - b.stageOrder || a.key.localeCompare(b.key);

  const operatorCurrentWork: OperatorWorkItem[] = [];
  const operatorUpNext: OperatorWorkItem[] = [];
  if (isOperatorShell) {
    for (const job of ownReceiveWorkJobs) {
      const started = job.status === 'in_progress' || Boolean(job.started_at);
      (started ? operatorCurrentWork : operatorUpNext).push({
        key: `receive:${job.receive_job_id}`, tier: started ? 0 : 1,
        at: timeOf(job.started_at), stageOrder: 0, node: renderReceiveCard(job),
      });
    }
    for (const task of visibleStowTasks) {
      const claimed = task.status === 'in_progress';
      (claimed ? operatorCurrentWork : operatorUpNext).push({
        key: `stow:${task.stow_task_id}`,
        tier: claimed ? 0 : task.assigned_operator_id === currentUserId ? 1 : 2,
        at: timeOf(claimed ? task.claimed_at ?? task.created_at : task.created_at),
        stageOrder: 1, node: renderStowCard(task),
      });
    }
    // SF-PICK-ASSIGN-01 — pickingBatches is already narrowed to work this
    // operator may act on (pickVisibleToOperator): own picking work is current,
    // idle work open to take over joins Up next beside open pending work.
    for (const batch of pickingBatches) {
      const resuming = batch.status === 'picking' && batch.picked_by === currentUserId;
      (resuming ? operatorCurrentWork : operatorUpNext).push({
        key: `pick:${batch.pick_batch_id}`, tier: resuming ? 0 : 2,
        at: timeOf(batch.released_at), stageOrder: 2, node: renderBatchCard(batch),
      });
    }
    for (const batch of readyPackBatches) {
      operatorUpNext.push({
        key: `pack:${batch.pick_batch_id}`, tier: 2,
        at: timeOf(batch.pick_completed_at ?? batch.released_at), stageOrder: 3, node: renderBatchCard(batch),
      });
    }
    for (const batch of packingBatches) {
      operatorUpNext.push({
        key: `pack:${batch.pick_batch_id}`, tier: 0,
        at: timeOf(batch.pick_completed_at ?? batch.released_at), stageOrder: 3, node: renderBatchCard(batch),
      });
    }
    if (!recountLocked) {
      for (const task of countingTasks) {
        const continuing = task.status === 'claimed' || task.status === 'counting';
        if (continuing ? task.claimed_by !== currentUserId
          : task.assigned_to !== null && task.assigned_to !== currentUserId) continue;
        (continuing ? operatorCurrentWork : operatorUpNext).push({
          key: `count:${task.recount_task_id}`,
          tier: continuing ? 0 : task.assigned_to === currentUserId ? 1 : 2,
          at: timeOf(continuing ? task.claimed_at ?? task.created_at : task.created_at),
          stageOrder: 4, node: renderCountCard(task),
        });
      }
    }
    operatorCurrentWork.sort(compareOperatorWork);
    operatorUpNext.sort(compareOperatorWork);
  }

  return (
    <Box
      sx={{
        p: { xs: '20px 16px', md: '24px' },
        width: '100%',
        maxWidth: 'none',
        // Management grows with work; AppLayout owns vertical page scrolling.
        // Preserve the operator execution shell's existing scroll behavior.
        height: isOperatorShell ? '100%' : 'auto',
        minHeight: 0,
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        overflowY: isOperatorShell ? 'auto' : 'visible',
        bgcolor: 'var(--bg)',
      }}
    >

      {/* PAGE HEADER — operator shell (frozen). Management uses the 1a
          Warehouse header region inside the always-mounted composition. */}
      {isOperatorShell && (
      <Box
        sx={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 2,
          mb: { xs: 2, lg: 2.5 },
          flexShrink: 0,
        }}
      >
        <Box>
          <Typography sx={{ fontSize: 26, fontWeight: 700, color: 'var(--ink)', lineHeight: 1.1, letterSpacing: '-0.02em', mb: 0.375 }}>
            Warehouse
          </Typography>
            <Typography sx={{ fontSize: 14, fontWeight: 300, color: 'var(--ink-3)', mt: 0.75 }}>
            {isAllClear(workCounts)
              ? 'All clear — nothing waiting.'
              : 'Work waiting to be done.'}
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, flexShrink: 0 }}>
          {/*<WmsConnectionBadge isOnline={isOnline} queuedCount={queuedCount} /> */}
          {/* {isOnline && (
            <Box sx={{
              display: 'flex', alignItems: 'center', gap: 0.875,
              border: '1px solid rgba(76,175,122,0.3)',
              borderRadius: '100px', px: 1.375, py: 0.625,
            }}>
              <Box sx={{
                width: 6, height: 6, borderRadius: '50%', bgcolor: 'var(--good-ink)',
                '@keyframes wmsOnlinePulse': { '0%,100%': { opacity: 1 }, '50%': { opacity: 0.4 } },
                animation: 'wmsOnlinePulse 2.4s ease-in-out infinite',
              }} />
              <Typography sx={{ fontSize: 12, fontWeight: 500, color: 'var(--good-ink)' }}>Online</Typography>
            </Box>
          )} */}
        </Box>
      </Box>
      )}

      {/* WORK TALLY — everything waiting on the floor, above the fold */}

      {!isOperatorShell && onApproveOpeningInventoryCutover && (
        <OpeningInventoryCutoverCard
          view={openingInventory ?? null}
          canApprove={Boolean(canApproveOpeningInventoryCutover)}
          submitting={Boolean(openingInventoryCutoverSubmitting)}
          error={openingInventoryCutoverError ?? null}
          onApprove={onApproveOpeningInventoryCutover}
          onCorrectBin={onCorrectOpeningInventoryBin}
          onRefresh={onRefreshOpeningInventory}
          shopId={packShopId}
        />
      )}

      {countDialogOpen && (() => {
        const countSetupProps: CountSetupDialogProps = { gridLocations,
          onFetchPreview: onFetchCountingPreview, onFetchAssignees: onFetchCountingAssignees,
          onCreate: onCreateCountingTask, onSetupBinsClick,
          onClose: () => setCountDialogOpen(false) };
        // MI-D03/MI-D04: the host supplies stock truth and opening guidance.
        return renderCountSetup ? renderCountSetup(countSetupProps) : <CountSetupDialog {...countSetupProps} />;
      })()}

      {/* RECOUNT-CLAIM-ABANDONED-131: small, focused — pick a target, explicit
          confirm, no one-click takeover. Not a redesign of the task card. */}
      <Dialog
        open={reassignTask !== null}
        onClose={reassignSubmitting ? undefined : closeReassignDialog}
        fullWidth
        maxWidth="xs"
      >
        <DialogTitle>Reassign count</DialogTitle>

        <DialogContent>
          {reassignTask && (
            <Typography sx={{ fontSize: 13, color: 'var(--ink-3)', mb: 2 }}>
              {reassignTask.label} is currently claimed by another operator.
              Choose who should take it over.
            </Typography>
          )}

          {reassignError && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {reassignError}
            </Alert>
          )}

          <TextField
            select
            fullWidth
            size="small"
            label="Reassign to"
            value={reassignTargetId}
            disabled={reassignLoading || reassignSubmitting}
            onChange={(event) => {
              const value = event.target.value;
              setReassignTargetId(value === '' ? '' : Number(value));
            }}
          >
            <MenuItem value="" disabled>
              {reassignLoading ? 'Loading operators…' : 'Select an operator'}
            </MenuItem>
            {reassignTargets
              .filter((operator) => operator.user_id !== reassignTask?.claimed_by)
              .map((operator) => {
                const name =
                  `${operator.first_name ?? ''} ${operator.last_name ?? ''}`.trim() ||
                  `Operator ${operator.user_id}`;

                return (
                  <MenuItem key={operator.user_id} value={operator.user_id}>
                    {name} · {operator.role}
                  </MenuItem>
                );
              })}
          </TextField>
        </DialogContent>

        <DialogActions>
          <Button
            onClick={closeReassignDialog}
            disabled={reassignSubmitting}
            sx={{ color: 'var(--accent-text)' }}
          >
            Cancel
          </Button>

          <Button
            variant="contained"
            onClick={() => void submitReassign()}
            disabled={reassignTargetId === '' || reassignSubmitting}
            sx={{
              bgcolor: 'var(--accent)',
              color: 'var(--accent-ink)',
              borderRadius: '6px',
              fontWeight: 600,
              '&:hover': { bgcolor: 'var(--accent-hover)' },
            }}
          >
            {reassignSubmitting ? 'Reassigning…' : 'Reassign count'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* STOW-LIFECYCLE-02 — Assign / Reassign Stow task. Owner/admin only
          (advisory gate; wms:stow:assign is backend-authoritative). Mirrors
          the recount reassign dialog above: explicit operator choice, no
          silent takeover. "Make first one to claim" skips this dialog
          entirely — it PATCHes { assigned_operator_id: null } directly. */}
      <Dialog
        open={stowAssignTask !== null}
        onClose={stowAssignSubmitting ? undefined : closeStowAssignDialog}
        fullWidth
        maxWidth="xs"
      >
        <DialogTitle>
          {stowAssignTask?.assigned_operator_id === null ? 'Assign Stow task' : 'Reassign Stow task'}
        </DialogTitle>

        <DialogContent>
          {stowAssignError && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {stowAssignError}
            </Alert>
          )}

          <TextField
            select
            fullWidth
            size="small"
            label="Assign to"
            value={stowAssignTargetId}
            disabled={stowAssignLoading || stowAssignSubmitting}
            onChange={(event) => {
              const value = event.target.value;
              setStowAssignTargetId(value === '' ? '' : Number(value));
            }}
          >
            <MenuItem value="" disabled>
              {stowAssignLoading ? 'Loading operators…' : 'Select an operator'}
            </MenuItem>
            {stowAssignees.map((operator) => {
              const name =
                `${operator.first_name ?? ''} ${operator.last_name ?? ''}`.trim() ||
                `Operator ${operator.user_id}`;

              return (
                <MenuItem key={operator.user_id} value={operator.user_id}>
                  {name} · {operator.role}
                </MenuItem>
              );
            })}
          </TextField>
        </DialogContent>

        <DialogActions>
          <Button
            onClick={closeStowAssignDialog}
            disabled={stowAssignSubmitting}
            sx={{ color: 'var(--accent-text)' }}
          >
            Cancel
          </Button>

          <Button
            variant="contained"
            onClick={() => void submitStowAssign()}
            disabled={stowAssignTargetId === '' || stowAssignSubmitting}
            sx={{
              bgcolor: 'var(--accent)',
              color: 'var(--accent-ink)',
              borderRadius: '6px',
              fontWeight: 600,
              '&:hover': { bgcolor: 'var(--accent-hover)' },
            }}
          >
            {stowAssignSubmitting
              ? 'Saving…'
              : stowAssignTask?.assigned_operator_id === null
                ? 'Assign'
                : 'Reassign'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* SF-PICK-ASSIGN-01 — Assign / reassign Pick. Owner/admin only (advisory
          gate; PATCH /batch/:id/assignment re-validates). An idle claimed batch
          keeps its picker until the new assignee claims it. */}
      <Dialog
        open={pickAssignBatch !== null}
        onClose={pickAssignSubmitting ? undefined : closePickAssignDialog}
        fullWidth
        maxWidth="xs"
      >
        <DialogTitle>
          {pickAssignBatch?.status === 'picking'
            ? 'Reassign idle Pick batch'
            : pickAssignBatch?.assigned_operator_id == null ? 'Assign Pick batch' : 'Reassign Pick batch'}
        </DialogTitle>
        <DialogContent>
          {pickAssignBatch?.status === 'picking' && (
            <Typography sx={{ fontSize: 13, color: 'var(--ink-2)', mb: 2 }}>
              {pickAssignBatch.picker_name ?? 'The current picker'} has been idle for {pickAssignBatch.idle_minutes ?? '—'} min.
              They keep the batch until the new picker claims it. Confirmed picks are kept, and the new picker confirms
              they have the picked items before continuing.
            </Typography>
          )}
          {pickAssignError && (
            <Alert severity="error" sx={{ mb: 2 }}>{pickAssignError}</Alert>
          )}
          <TextField
            select
            fullWidth
            size="small"
            label="Assign to"
            value={pickAssignTargetId}
            disabled={pickAssignLoading || pickAssignSubmitting}
            onChange={(event) => {
              const value = event.target.value;
              setPickAssignTargetId(value === '' ? '' : Number(value));
            }}
          >
            <MenuItem value="" disabled>
              {pickAssignLoading ? 'Loading operators…' : 'Select an operator'}
            </MenuItem>
            {pickAssignees
              .filter((operator) => operator.user_id !== pickAssignBatch?.picked_by)
              .map((operator) => {
                const name = `${operator.first_name ?? ''} ${operator.last_name ?? ''}`.trim() || `Operator ${operator.user_id}`;
                return (
                  <MenuItem key={operator.user_id} value={operator.user_id}>
                    {name} · {operator.role}
                  </MenuItem>
                );
              })}
          </TextField>
        </DialogContent>
        <DialogActions>
          <Button onClick={closePickAssignDialog} disabled={pickAssignSubmitting} sx={{ color: 'var(--accent-text)' }}>
            Cancel
          </Button>
          <Button
            variant="contained"
            onClick={() => void submitPickAssign()}
            disabled={pickAssignTargetId === '' || pickAssignSubmitting}
            sx={{
              bgcolor: 'var(--accent)',
              color: 'var(--accent-ink)',
              borderRadius: '6px',
              fontWeight: 600,
              '&:hover': { bgcolor: 'var(--accent-hover)' },
            }}
          >
            {pickAssignSubmitting ? 'Saving…' : pickAssignBatch?.assigned_operator_id == null && pickAssignBatch?.status !== 'picking' ? 'Assign' : 'Reassign'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* GH-1143 RECEIVE-REASSIGN-UI-01 — Reassign Receive. Owner/admin only
          (advisory gate; the backend assignment PATCH re-validates
          pending/unstarted state atomically). No "Pool"/unassign action —
          Receive reassignment always targets a specific operator. */}
      <Dialog
        open={receiveReassignJob !== null}
        onClose={receiveReassignSubmitting ? undefined : closeReceiveReassignDialog}
        fullWidth
        maxWidth="xs"
      >
        <DialogTitle>Reassign Receive</DialogTitle>

        <DialogContent>
          {receiveReassignJob && (
            <Typography sx={{ fontSize: 13, color: 'var(--ink-3)', mb: 1.5 }}>
              {receiveReassignJob.supplier_name}
            </Typography>
          )}

          {receiveReassignError && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {receiveReassignError}
            </Alert>
          )}

          <Box role="radiogroup" aria-label="Reassign Receive to" sx={{ display: 'grid', gap: 0.5 }}>
            {receiveReassignLoading && (
              <Typography sx={{ fontSize: 12, color: 'var(--ink-4)' }}>
                Loading operators…
              </Typography>
            )}
            {receiveReassignTargets.map((operator) => {
              const name =
                `${operator.first_name ?? ''} ${operator.last_name ?? ''}`.trim() ||
                `Operator ${operator.user_id}`;
              const isSelected = receiveReassignTargetId === operator.user_id;

              return (
                <Box
                  key={operator.user_id}
                  role="radio"
                  aria-checked={isSelected}
                  tabIndex={0}
                  onClick={() => setReceiveReassignTargetId(operator.user_id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      setReceiveReassignTargetId(operator.user_id);
                    }
                  }}
                  sx={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 1,
                    px: 1,
                    py: 0.75,
                    border: '1px solid',
                    borderColor: isSelected ? 'var(--accent)' : 'var(--rule)',
                    borderRadius: 1,
                    cursor: 'pointer',
                  }}
                >
                  <Typography sx={{ fontSize: 13 }}>{name}</Typography>
                </Box>
              );
            })}
          </Box>
        </DialogContent>

        <DialogActions>
          <Button
            onClick={closeReceiveReassignDialog}
            disabled={receiveReassignSubmitting}
            sx={{ color: 'var(--accent-text)' }}
          >
            Cancel
          </Button>

          <Button
            variant="contained"
            onClick={() => void submitReceiveReassign()}
            disabled={receiveReassignTargetId === '' || receiveReassignSubmitting}
            sx={{
              bgcolor: 'var(--accent)',
              color: 'var(--accent-ink)',
              borderRadius: '6px',
              fontWeight: 600,
              '&:hover': { bgcolor: 'var(--accent-hover)' },
            }}
          >
            {receiveReassignSubmitting ? 'Reassigning…' : 'Reassign'}
          </Button>
        </DialogActions>
      </Dialog>

      {freeScanOpen && <FreeScanModeDialog suspended={isOpsConsoleOpen}
        onClose={() => { restoreFreeScanFocus.current = true; setFreeScanOpen(false); }}
        onSelect={selectFreeScanMode}
        stowAvailable={Boolean(freeStowRecovery && (freeStowRecovery.writesEnabled || stowRecoveryState !== 'none'))}
        reportAvailable={Boolean(physicalPresence || (onResolveProblemBin && problemBinRecovery &&
          ((problemBinEnabled && onQuarantineProblemBin && problemBinRecovery.writesEnabled) || problemRecoveryState !== 'none')))}
        recoveryState={problemRecoveryState}
        canReconcile={!isOperatorShell && canManageRecount}
        recountLocked={Boolean(recountLocked)}
      />}
      {scanInfoOpen && onScanInfoLookup && <ScanInfoDialog open suspended={isOpsConsoleOpen}
        contextKey={scanInfoScopeKey} isContextCurrent={isScanInfoContextCurrent} lookup={onScanInfoLookup}
        renderEntity={renderScanEntity}
        onClose={() => { restoreFreeScanFocus.current = true; setScanInfoOpen(false); }} />}


      {/* LOADING */}
      {(isLoading || loadingSession) && (
        <Box sx={{ display: 'flex', justifyContent: 'center', pt: 6 }}>
          <CircularProgress size={24} />
        </Box>
      )}

      {/* ERROR */}
      {(isError || sessionError) && (
        <Alert severity="error" sx={{ mb: 3, borderRadius: '10px' }}>
          {sessionError ?? 'Failed to load warehouse data. Please refresh.'}
        </Alert>
      )}

      {/* WMS-OPS-LIFECYCLE-IA-02 — one composition, always mounted. An open
          Ops Console makes it inert in place — still visible underneath the
          overlay (no unmount, no remount, no reflow); the page owns ordinary
          vertical scrolling. */}
      <Box
        aria-hidden={isOpsConsoleOpen ? true : undefined}
        inert={isOpsConsoleOpen ? true : undefined}
        sx={{
          // Management grows with visible work; the operator keeps its grid.
          ...(isOperatorShell
            ? { display: 'grid', alignContent: 'start' }
            : { display: 'flex', flexDirection: 'column', flex: '1 0 auto', minHeight: 'auto' }),
          gap: 2,
          // VISUAL-PARITY-02: Operations stays visibly present (same nodes,
          // same geometry) under the Console overlay; inert + aria-hidden +
          // no pointer events withdraw interaction and focus only.
          pointerEvents: isOpsConsoleOpen ? 'none' : 'auto',
        }}
      >
        {/* One Free Scan entry in either Operations shell. Child modes retain their existing authority. */}
        <Box
          component={isOperatorShell ? 'div' : 'section'}
          role={isOperatorShell ? undefined : 'region'}
          aria-labelledby={isOperatorShell ? undefined : managementHeadingId}
          aria-describedby={!isOperatorShell && !isLoading && !loadingSession ? managementSummaryId : undefined}
          sx={isOperatorShell
            ? {
              display: 'grid',
              gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 1fr)' },
              gap: 1.5,
              alignItems: 'start',
            }
            : {
              display: 'grid',
              gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 1fr) auto' },
              columnGap: 2.5,
              rowGap: 1.25,
              alignItems: 'center',
              flexShrink: 0,
            }}
        >
      {!isOperatorShell && (
        <Box sx={{ minWidth: 0 }}>
          <Typography
            id={managementHeadingId}
            component="h1"
            sx={{ fontSize: 24, fontWeight: 700, color: 'var(--ink)', lineHeight: 1.1, letterSpacing: '-0.02em' }}
          >
            Warehouse
          </Typography>
          {!isLoading && !loadingSession && (
            <Typography
              id={managementSummaryId}
              sx={{ mt: 0.5, fontSize: 13, fontWeight: 400, color: 'var(--ink-3)', fontVariantNumeric: 'tabular-nums' }}
            >
              {lifecycleSummary}
            </Typography>
          )}
        </Box>
      )}

      <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap',
        justifySelf: { xs: 'stretch', md: 'end' } }}>
        {!isOperatorShell && canManageRecount && reconcileOpensCountReveal && (
          <Button
            variant="outlined"
            aria-expanded={inventoryChecksExpanded}
            onClick={() => {
              if (inventoryChecksExpanded) setShowAllInventoryChecks(false);
              setInventoryChecksExpanded(value => !value);
            }}
            sx={{ minHeight: 44 }}
          >
            Count tasks ({reconcileDueCount})
          </Button>
        )}
      {(!hideLocalFreeScan || isOperatorShell) && (
      <Button ref={freeScanTriggerRef} variant="contained" startIcon={<ScanBarcode size={20} />}
        disabled={isLoading || loadingSession || externalExecutionActive} aria-haspopup="dialog" aria-expanded={freeScanOpen}
        onClick={() => setFreeScanOpen(true)}
        sx={{ minHeight: 44, justifySelf: { xs: 'stretch', md: 'end' }, bgcolor: 'var(--accent)', color: 'var(--accent-ink)', fontWeight: 500 }}>
        Free Scan
      </Button>
      )}
      </Box>

      {/* Operations overview Quick Scan (Pack) — read-only identification next to
          Scan & Act's Free Scan entry (Scan Info lives inside Free Scan). */}
      <Box sx={{ gridColumn: '1 / -1', minWidth: 0 }}>
      {/* QUICK SCAN — read-only identifier resolution (POST /wms/scan/resolve).
          Stage-neutral: Operations spans the whole lifecycle. Consequential
          Pack scanning lives inside Pack execution, never here. */}
      {/* Operator: the Quick Scan card (unchanged). Management (1a): one 44px
          group — [icon] [textbox] [Listening] — named by a real, SR-only
          "Quick scan" label; no visible title, helper or card anatomy. */}
      <Box
        sx={isOperatorShell
          ? {
            bgcolor: 'var(--surface)',
            border: '1px solid var(--rule)',
            borderRadius: '14px',
            p: '12px 14px',
            minWidth: 0,
          }
          : { minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: { xs: 'stretch', md: 'flex-end' } }}
      >
        <Box
          role={isOperatorShell ? undefined : 'group'}
          aria-labelledby={isOperatorShell ? undefined : quickScanLabelId}
          sx={isOperatorShell
            ? { display: 'flex', alignItems: 'center', gap: 1.25, flexWrap: { xs: 'wrap', md: 'nowrap' } }
            : {
              display: 'flex',
              alignItems: 'center',
              gap: 1,
              height: 44,
              width: '100%',
              maxWidth: 460,
              boxSizing: 'border-box',
              pl: 1.25,
              pr: 0.75,
              bgcolor: 'var(--surface)',
              border: '1px solid',
              borderColor: quickScanError ? 'var(--critical-border)' : 'var(--rule)',
              borderRadius: '10px',
              minWidth: 0,
            }}
        >
          <Box sx={{
            width: isOperatorShell ? 32 : 28, height: isOperatorShell ? 32 : 28, borderRadius: '8px',
            bgcolor: quickScanError ? 'var(--critical-ghost)' : 'var(--accent-ghost)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            flexShrink: 0,
          }}>
            {quickScanLoading
              ? <CircularProgress size={16} sx={{ color: 'var(--accent-text)' }} />
              : <ScanBarcode size={18} color={quickScanError ? 'var(--critical-ink)' : 'var(--accent)'} />}
          </Box>
          <Typography
            id={quickScanLabelId}
            sx={isOperatorShell ? { fontSize: 14, fontWeight: 500, color: 'var(--ink)', flexShrink: 0 } : SR_ONLY_SX}
          >
            Quick scan
          </Typography>

          <Box sx={isOperatorShell
            ? {
              flex: '1 1 280px',
              minWidth: 0,
              bgcolor: 'var(--bg)',
              border: '1.5px solid',
              borderColor: quickScanError ? 'var(--critical-border)' : 'var(--accent-border)',
              borderRadius: '8px',
              px: 1.5, py: 0.75,
            }
            : { flex: '1 1 auto', minWidth: 0 }}>
            <TextField
              inputRef={quickScanInputRef}
              fullWidth
              variant="standard"
              placeholder={isOperatorShell
                ? 'Scan an item or invoice barcode, bin or order number'
                : 'Scan an item or invoice barcode'}
              inputProps={isOperatorShell ? undefined : { 'aria-labelledby': quickScanLabelId }}
              disabled={quickScanLoading || quickScanResult !== null}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  const val = quickScanInputRef.current?.value.trim();
                  if (val) void handleQuickScanResolve(val);
                }
              }}
              autoComplete="off"
              InputProps={{ disableUnderline: true }}
              sx={{
                '& .MuiInputBase-input': {
                  fontFamily: 'inherit',
                  fontSize: 15, color: 'var(--ink-3)',
                  '&::placeholder': { color: 'var(--ink-4)' },
                },
              }}
            />
          </Box>

          <Box sx={{
            display: 'flex', alignItems: 'center', gap: 0.75, flexShrink: 0, flexGrow: 0,
            border: `1px solid ${quickScanError ? 'var(--critical-border)' : 'var(--accent-border)'}`,
            borderRadius: '100px', px: 1.375, py: 0.5,
          }}>
            <Box sx={{
              width: 5, height: 5, borderRadius: '50%',
              bgcolor: quickScanError ? 'var(--critical-ink)' : 'var(--accent)',
              ...(!quickScanError && !quickScanLoading && {
                '@keyframes wmsListenPulse': { '0%,100%': { opacity: 1 }, '50%': { opacity: 0.4 } },
                animation: 'wmsListenPulse 1.6s ease-in-out infinite',
              }),
            }} />
            <Typography sx={{ fontSize: 11.5, fontWeight: 500, color: quickScanError ? 'var(--critical-ink)' : 'var(--accent)' }}>
              {quickScanLoading ? 'Resolving…' : quickScanError ? 'Hold' : 'Listening'}
            </Typography>
          </Box>
        </Box>

        {quickScanError && (
          <Alert severity="error" sx={{ mt: 1, py: 0.5, fontSize: 13, borderRadius: '8px' }}>
            {quickScanError}
          </Alert>
        )}

        {/* SF-QUICK-SCAN-ENTITY-MODAL-001 — no inline result: every resolution
            opens the shared EntityDetailModal; workflow entry is explicit. */}
        <EntityDetailModal
          entityId={quickScanResult ? 'quick-scan-result' : null}
          onClose={dismissQuickScanResult}
          maxWidth="md"
          title={quickScanResult ? quickScanHeader(quickScanResult, quickScanSelected).title : ''}
          subtitle={quickScanResult ? quickScanHeader(quickScanResult, quickScanSelected).subtitle : undefined}
          footerActions={openQuickScanUnit && quickScanAction ? (
            <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button variant="contained" disableElevation onClick={openQuickScanUnit} sx={{ textTransform: 'none', minHeight: 44 }}>
                {quickScanAction.type === 'stow' ? 'Open put-away task' : 'Open order in Pack'}
              </Button>
            </Box>
          ) : undefined}
        >
          {quickScanResult?.type === 'identified'
            ? <ScanEntityPresentation result={quickScanResult.result} selected={quickScanSelected}
              onSelect={setQuickScanSelected} renderEntity={renderScanEntity} mode="action" />
            : quickScanResult && <QuickScanResultBody result={quickScanResult} />}
        </EntityDetailModal>

        {isOperatorShell && (
          <Typography sx={{ mt: 0.75, fontSize: 11, fontWeight: 300, color: 'var(--ink-4)' }}>
            Look up anything in the warehouse · scanner auto-submits · manual entry: press Enter
          </Typography>
        )}
      </Box>
      </Box>

      {/* Existing Count-task reveal, independently accessible. */}
      {!isOperatorShell && !isLoading && !loadingSession && reconcileOpensCountReveal && inventoryChecksExpanded && (
        <Box
          sx={{
            gridColumn: '1 / -1',
            border: '1px solid var(--rule)',
            borderRadius: '10px',
            bgcolor: 'var(--surface)',
            overflow: 'hidden',
          }}
        >
          {reviewTasks.map((task) => (
            <Box
              key={task.recount_task_id}
              data-testid={`recount-review-entry-${task.recount_task_id}`}
              sx={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap',
                px: 2.5, py: 1.25, borderBottom: '1px solid var(--rule)',
              }}
            >
              <Box sx={{ minWidth: 0 }}>
                <Typography sx={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)' }}>{task.label}</Typography>
                <Typography sx={{ fontSize: 12, color: 'var(--ink-3)' }}>Count needs review</Typography>
              </Box>
              <Button
                variant="contained"
                disableElevation
                onClick={() => setReviewTaskId(task.recount_task_id)}
                sx={{ ...WMS_TIER1_ACTION_SX, minHeight: 44, textTransform: 'none', borderRadius: '6px', fontWeight: 600 }}
              >
                Review
              </Button>
            </Box>
          ))}

          {(showAllInventoryChecks ? countingTasks : countingTasks.slice(0, 4)).map((task) => (
            <CountingTaskCard
              key={task.recount_task_id}
              task={task}
              currentUserId={currentUserId}
              canReassignCount={canReassignCount}
              onReassignRequest={(t) => void openReassignDialog(t)}
              onOpen={(selectedTask) => {
                onCountSessionEnter?.(selectedTask.recount_task_id);
                setActiveSession({
                  type: 'count',
                  task: selectedTask,
                });
              }}
            />
          ))}

          {countingTasks.length > 4 && (
            <Box
              onClick={() => setShowAllInventoryChecks((value) => !value)}
              sx={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 0.5,
                px: 2.5,
                py: 1.125,
                borderTop: '1px solid var(--rule)',
                color: 'var(--accent-text)',
                cursor: 'pointer',
                '&:hover': { opacity: 0.75 },
              }}
            >
              <Typography sx={{ fontSize: 11, fontWeight: 500 }}>
                {showAllInventoryChecks
                  ? 'Show less'
                  : `See ${countingTasks.length - 4} more`}
              </Typography>
              {showAllInventoryChecks
                ? <ChevronUp size={13} />
                : <ChevronDown size={13} />}
            </Box>
          )}
        </Box>
      )}
        </Box>

      {/* WMS-OPS-NEEDS-ATTENTION-01 — overview level, outside every lifecycle stage. */}
      {!isLoading && !loadingSession && !isOperatorShell && needsAttention && needsAttention.rows.length > 0 && (
        <NeedsAttentionStrip
          attention={needsAttention}
          onAction={onNeedsAttentionAction}
          onOpenHistory={onOpenHistory}
          onOpenAll={onOpenAllAttention}
        />
      )}

      {/* WMS-OPS-OWNER-1A-ALIGNMENT — one pipeline board. The five stages are
          its direct children on one continuous surface; one stable track
          definition (no 1/2/5 wrapping). The page scrolls vertically when
          work exceeds the viewport. Below lg the BOARD also scrolls
          horizontally — a stage never scrolls. */}
      {!isLoading && !loadingSession && !isOperatorShell && (
        <Box
          component="section"
          role="region"
          aria-label="Warehouse pipeline"
          sx={{
            flex: '1 0 auto',
            // Keep the horizontal scroll container at least as tall as its work.
            minHeight: 'min-content',
            display: 'grid',
            alignItems: 'stretch',
            gridTemplateColumns: `repeat(${OPERATIONS_LIFECYCLE_STAGES.length}, minmax(0, 1fr))`,
            // Below lg five usable tracks no longer fit: tracks get a minimum
            // width and the BOARD alone scrolls horizontally (never a stage).
            '@media (max-width: 1199.95px)': {
              gridTemplateColumns: `repeat(${OPERATIONS_LIFECYCLE_STAGES.length}, minmax(180px, 1fr))`,
              overflowX: 'auto',
              overflowY: 'hidden',
            },
            // Desktop: no scroll container on either axis (visible on both, so
            // the browser never promotes one axis to auto).
            overflowX: 'visible',
            overflowY: 'visible',
            // Finite board edge: one outer boundary and radius, longhand so
            // every side/corner (incl. the bottom) is explicit.
            borderWidth: '1px',
            borderStyle: 'solid',
            borderColor: 'var(--rule)',
            borderTopLeftRadius: '12px',
            borderTopRightRadius: '12px',
            borderBottomLeftRadius: '12px',
            borderBottomRightRadius: '12px',
            // PARITY-02: the board is page canvas; only work cards are raised.
            bgcolor: 'var(--bg)',
          }}
        >
          {OPERATIONS_LIFECYCLE_STAGES.map(({ stage, label }) => {
            const work = stageWork[stage];
            return (
              <LifecycleStageRegion
                key={stage}
                label={label}
                count={work.count}
                description={describeStageCount(stage, work.count ?? 0)}
                lead={work.lead}
                items={work.items}
                empty={work.empty}
                onViewAll={stage === 'ship' ? undefined : () => setStageListStage(stage)}
              />
            );
          })}
        </Box>
      )}

      {/* RC04-A — owner/admin review of a count with discrepancies, inside the
          Reconcile inventory experience (shared EntityDetailModal). */}
      {!isLoading && !loadingSession && !isOperatorShell && onFetchRecountReview && onReviewRecountLine && onCommitRecount && (
        <EntityDetailModal
          entityId={reviewTaskId}
          onClose={closeReview}
          title="Review count"
          subtitle={reviewTasks.find((task) => task.recount_task_id === reviewTaskId)?.label}
        >
          {reviewTaskId && (
            <RecountReviewPanel
              key={reviewTaskId}
              taskId={reviewTaskId}
              onFetchReview={onFetchRecountReview}
              onReviewLine={onReviewRecountLine}
              onCommit={onCommitRecount}
              onCheckShopify={onCheckShopifyQuantity}
              onDone={closeReview}
              floorZones={pickFloorZones}
            />
          )}
        </EntityDetailModal>
      )}

      {/* WMS-OPS-MODAL-PARITY-01 — full stage task list: the same work-card
          nodes in the same canonical order, inspection framing only. */}
      {!isLoading && !loadingSession && !isOperatorShell && (
        <EntityDetailModal
          entityId={stageListStage}
          onClose={closeStageList}
          title={stageListStage ? STAGE_LIST_COPY[stageListStage].title : ''}
          subtitle={stageListStage
            ? `${stageWork[stageListStage].items.length} ${
                stageWork[stageListStage].items.length === 1
                  ? STAGE_LIST_COPY[stageListStage].singular
                  : STAGE_LIST_COPY[stageListStage].plural
              }`
            : undefined}
        >
          {stageListStage && (
            <Box
              sx={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 280px), 1fr))',
                gap: 1.5,
                minWidth: 0,
              }}
            >
              {stageWork[stageListStage].items}
            </Box>
          )}
        </EntityDetailModal>
      )}

      {!isLoading && !loadingSession && isOperatorShell && (
        <Box sx={{ display: 'grid', gap: 1.5, maxWidth: 760 }}>
          {/* Lifecycle orientation only — not five management work regions. */}
          <Box
            component="ol"
            aria-label="Warehouse lifecycle"
            sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, listStyle: 'none', m: 0, p: 0 }}
          >
            {OPERATIONS_LIFECYCLE_STAGES.map(({ stage, label }, index) => (
              <Box component="li" key={stage} sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
                {index > 0 && <Box component="span" aria-hidden="true" sx={{ color: 'var(--ink-4)', fontSize: 11 }}>→</Box>}
                <Typography component="span" sx={{ fontSize: 11.5, fontWeight: 500, color: 'var(--ink-3)' }}>
                  {label}
                </Typography>
              </Box>
            ))}
          </Box>

          {packedOrdersEntry}

          {[
            { title: 'Current work', work: operatorCurrentWork, empty: 'Nothing in progress.', more: 0 },
            { title: 'Up next', work: operatorUpNext.slice(0, OPERATOR_UP_NEXT_LIMIT), empty: 'No work waiting.', more: Math.max(0, operatorUpNext.length - OPERATOR_UP_NEXT_LIMIT) },
          ].map(({ title, work, empty, more }) => (
            <Box
              key={title}
              component="section"
              role="region"
              aria-label={title}
              sx={{ bgcolor: 'var(--surface)', border: '1px solid var(--rule)', borderRadius: '10px', p: '12px' }}
            >
              <Typography component="h2" sx={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)', mb: 1.25 }}>
                {title}
              </Typography>
              {work.length > 0 ? work.map((item) => item.node) : <StageEmpty>{empty}</StageEmpty>}
              {more > 0 && (
                <Typography sx={{ mt: 0.5, fontSize: 11.5, fontWeight: 300, color: 'var(--ink-4)' }}>
                  {`+${more} more waiting`}
                </Typography>
              )}
            </Box>
          ))}
        </Box>
      )}
      </Box>
    </Box>
  );
}

/**
 * Selected-scope view of opening progress: only the bins the merchant chose to
 * correct, so execution advances through and counts exactly that scope.
 */
function scopeOpeningProgress<
  P extends { total_bins: number; complete_bins: number; bins: Array<{ location_code: string; status: string }> }
>(progress: P | null, scope: string[] | undefined): P | null {
  if (!progress || !scope || scope.length === 0) return progress;
  const bins = progress.bins.filter((bin) => scope.includes(bin.location_code));
  return {
    ...progress,
    total_bins: bins.length,
    complete_bins: bins.filter((bin) => bin.status === 'committed').length,
    bins,
  };
}

export default function WmsModuleFT2(props: WmsModuleFT2Props) {
  return <ModuleErrorBoundary moduleName="wms"><WmsModuleFT2Inner {...props} /></ModuleErrorBoundary>;
}
