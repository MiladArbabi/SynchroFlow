// modules/wms/src/ui/pages/PackSessionPage.tsx
import { orderReference } from '@lasyncro/shared';
import { useState, useEffect, useRef, useCallback } from 'react';
import { ExecutionSessionShell } from '../components/ExecutionSessionShell.js';
import { ScannerField } from '../components/ScannerField.js';
import { ReceiveCta, ReceiveExitSheet } from '../components/receive/ReceiveSessionShell';
import { WmsConnectionBadge } from '../components/WmsConnectionBadge.js';
import PackUnitProgress, { SHORT_HEIGHT, lineProductTitle, lineVariantLabel, progressedLine, suggestedLine, type PackLatestUnit } from '../components/PackUnitProgress.js';
import type { CreateProblemTaskParams } from './PickSessionPage.js';
import type { PackFreeScanResult, PackFreeScanApiResponse, PackParcelView, PackPackagingProfile } from './WmsModuleFT2.js';
import { PackContentsLedger, PackPackages, activePackageNumber } from '../components/PackParcelLedger.js';
import { ParcelMeasurementPrompt, type MissingMeasurement } from '../components/ParcelMeasurementPrompt.js';
import type { PackSession, PackRegistrationRecovery, ReadPackRecovery } from '../packSession.js';
import { packErrorCode, packErrorMessage, packNeedsRecovery } from '../packSession.js';
import {
  Box, Typography, Button, Alert, Drawer, useMediaQuery,
  Dialog, DialogTitle, DialogContent, DialogActions,
  CircularProgress, TextField, useTheme,
} from '@mui/material';
import {
  CheckCircle, AlertTriangle,
  Printer, Package,
  PrinterCheck,
} from 'lucide-react';

/**
 * PACK SESSION PAGE — WEB-PACK-02
 * --------------------------------
 * Item-centric free-scan surface. Opened by WmsModuleFT2 after the first
 * successful LSU- scan on the operations page.
 *
 * Flow (SF-PACK-UX-01):
 * 1. First server-accepted contents scan → print the invoice once; open/resume never print
 * 2. Multi-item orders → scan each sibling LSU- barcode (progress only)
 * 3. Final server-confirmed scan (order_packed) → Pack is complete on the
 *    server; request the shipping label once, after the invoice
 * 4. Label succeeded → onComplete (back to the pack listening state)
 * No LSO- invoice scan and no manual completion step.
 *
 * SF-PACK-LSU-ENFORCEMENT-01 (UQ-01 Option D + UQ-07) — one scanner input:
 * - LSU- → exact unit verification (free-scan); required for labelled units
 *   and units LSU-scanned at Pick.
 * - any other value → product barcode, resolved by the SERVER and verified
 *   against the order line; it can only confirm the line's generic-eligible
 *   quantity, never an LSU-required unit.
 * - Manual fallback (no product scan) is owner/admin-only, needs a reason, and
 *   is audited server-side; it is subject to the same ceilings.
 * Progress is always the server's (never optimistic).
 *
 * Guards:
 * - Back-nav: warns when leaving a partially-confirmed multi-item order
 * - LSO- mismatch: rejects wrong invoice barcode with inline error (legacy)
 * - Cross-order LSU-: rejects unit from a different order
 * - Label failure: shown as failed, never as printed; Retry is safe because
 *   the server serializes purchases per order and reuses a purchased label
 */

// ── Legacy types — kept for WmsModuleFT2Props backwards compat ────────────────
export interface PackLineItem {
  lasyncro_line_item_id: string;
  lasyncro_order_id: string;
  lasyncro_variant_id: string;
  sku: string | null;
  product_title: string;
  variant_title: string | null;
  quantity: number;
  packed_quantity: number;
  packable_quantity: number;
  pack_scanned: boolean;
  has_tracked_unit: boolean;
  /** Option D: LSU-required units still to be scanned individually. */
  lsu_outstanding_quantity?: number;
  /** Option D: quantity still confirmable by product barcode. */
  generic_remaining_quantity?: number;
}

export interface PackOrder {
  lasyncro_order_id: string;
  external_order_id: string;
  external_order_name?: string | null;
  wms_barcode: string | null;
  total_price: number;
  currency: string;
  warehouse_status: string;
  line_items: PackLineItem[];
  /** SF-PACK-GENERIC-ENTRY-01 — server order-level Pack eligibility (selection). */
  packable?: boolean;
  pack_eligibility_status?: string | null;
  pack_evidence_complete?: boolean;
}

const VISUALLY_HIDDEN = { position: 'absolute', width: '1px', height: '1px', p: 0, m: '-1px', overflow: 'hidden',
  clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0 } as const;

// ── ScanInput — same pattern as StowSessionPage ───────────────────────────────
function ScanInput({
  hint, onSubmit, disabled = false, loading = false,
}: {
  hint: string;
  onSubmit: (value: string) => void;
  disabled?: boolean;
  loading?: boolean;
}) {
  const [value, setValue] = useState('');
  // SF-SHIP-S2: the shared scanner field (Quick Scan look, no visible label). Enter / scanner suffix submits.
  return (
    <ScannerField testId="pack-scanner" ariaLabel="Item barcode" placeholder={hint} value={value} onChange={setValue}
      disabled={disabled} loading={loading}
      onSubmit={(val) => { onSubmit(val); setValue(''); }} />
  );
}

// ── PackSessionPage ───────────────────────────────────────────────────────────
export interface PackGenericConfirmParams {
  quantity_confirmed: number;
  scanned_value?: string;
  lasyncro_line_item_id?: string;
  verification_method?: 'product_barcode' | 'manual_fallback';
  manual_reason?: string;
  client_event_id?: string;
}

export interface PackLineProgressUpdate {
  lasyncro_line_item_id: string;
  packed_quantity: number;
  packable_quantity: number;
  pack_scanned: boolean;
  has_tracked_unit: boolean;
  lsu_outstanding_quantity: number;
  generic_remaining_quantity: number;
}

export interface PackGenericConfirmResult {
  order_complete?: boolean;
  order_packed?: boolean;
  lines?: PackLineProgressUpdate[];
  /** SF-SHIP-S2 — the order's parcel view after this scan (server-authoritative). */
  parcels?: PackParcelView | null;
}

type ProgressLine = PackFreeScanResult['line_items'][number];

const requiredUnits = (line: ProgressLine) => line.packable_quantity ?? line.quantity;
const packedUnits = (line: ProgressLine) =>
  Math.min(requiredUnits(line), line.packed_quantity ?? (line.pack_scanned ? requiredUnits(line) : 0));

/** Option D requirement of one line, tolerant of an older server payload. */
export function lineRequirement(li: ProgressLine): { lsu: number; generic: number } {
  const remaining = Math.max(0, (li.packable_quantity ?? li.quantity) - (li.packed_quantity ?? 0));
  if (li.pack_scanned) return { lsu: 0, generic: 0 };
  return {
    lsu: li.lsu_outstanding_quantity ?? (li.has_tracked_unit ? remaining : 0),
    generic: li.generic_remaining_quantity ?? (li.has_tracked_unit ? 0 : remaining),
  };
}

const newClientEventId = (): string =>
  globalThis.crypto?.randomUUID?.() ?? `pack-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/**
 * What the host can truthfully report about one invoice print request. None of these is
 * proof that paper was printed.
 * - dispatched: the printer system (QZ Tray) accepted the job.
 * - opened: the PDF was retrieved and opened for manual printing; dispatch is unconfirmed.
 * - skipped: an automatic attempt already exists for this order (`previous`), possibly uncertain.
 */
export type PackInvoicePrintOutcome =
  | { status: 'dispatched' }
  | { status: 'opened' }
  | { status: 'skipped'; previous: 'attempted' | 'printed' };
// `missed`: an authoritative refresh shows accepted Pack work whose response this page never received, so the
// automatic first-scan invoice never ran. Recovery is an explicit operator action (SF-PACK-B2-1-POST-SCAN-INVOICE-RECOVERY-004).
type InvoiceState = 'pending' | 'printing' | 'dispatched' | 'opened' | 'requested' | 'earlier' | 'uncertain' | 'failed' | 'missed';
const invoiceStateFor = (outcome: PackInvoicePrintOutcome | void): InvoiceState =>
  !outcome ? 'requested'
    : outcome.status === 'skipped' ? (outcome.previous === 'printed' ? 'earlier' : 'uncertain')
      : outcome.status;
const INVOICE_TEXT: Record<InvoiceState, string> = {
  pending: 'Invoice follows the first accepted item scan',
  printing: 'Requesting invoice…',
  dispatched: 'Invoice job accepted by the printer service',
  opened: 'Invoice PDF opened for printing — printer delivery not confirmed',
  requested: 'Invoice requested for printing',
  earlier: 'Invoice was requested earlier — reprint if it is missing',
  uncertain: 'An earlier invoice attempt may not have reached the printer — reprint if it is missing',
  failed: 'Invoice not delivered — retry the invoice (allow pop-ups if blocked)',
  missed: 'Invoice not printed — the response to an accepted scan was lost. Print the invoice now.',
};
const invoiceNeedsAttention = (s: InvoiceState) => s === 'failed' || s === 'uncertain' || s === 'missed';
export const LABEL_UNCONFIRMED_TEXT = 'Shipping label status unconfirmed — reconciliation required.';
/** 422 refusals made before any purchase attempt (CORRECTION-005 D7/D8). */
const LABEL_CONFIGURATION_CODES = ['LABEL_SENDER_ADDRESS_MISSING', 'LABEL_CARRIER_NOT_CONFIGURED', 'LABEL_ADDRESS_INCOMPLETE',
  'LABEL_RECIPIENT_PHONE_MISSING', 'LABEL_CARRIER_CREDENTIALS_MISSING',
  // S3: measurement, delivery commitment and merchant-rule refusals (no attempt, nothing bought).
  'LABEL_MEASUREMENTS_MISSING', 'DELIVERY_COMMITMENT_UNKNOWN', 'DELIVERY_COMMITMENT_ABSENT', 'DELIVERY_COMMITMENT_AMBIGUOUS',
  'SHIPPING_RULES_NOT_CONFIGURED', 'DELIVERY_SERVICE_UNMAPPED', 'SHIPPING_RULE_AMBIGUOUS', 'SHIPPING_RULE_CARRIER_MISMATCH',
  'PROVIDER_RULES_NOT_AUTHORIZED', 'PROVIDER_RULES_UNSUPPORTED', 'SERVICE_SELECTION_UNSUPPORTED',
  'DELIVERY_PICKUP_POINT_UNSUPPORTED'];
/** S3-5: a pre-parcel label exists that cannot be matched to one package (409, human review). */
const LABEL_BLOCKED_CONFLICT_CODES = ['LABEL_LEGACY_ASSOCIATION_AMBIGUOUS'];

/**
 * S3-6: what happened to the label document. `dispatched` = QZ Tray accepted the job (not proof of paper);
 * `opened` = browser fallback; `not_required` = the delivery method needs no carrier label.
 */
export type PackLabelPrintOutcome =
  | { status: 'dispatched'; printerName: string; count: number }
  | { status: 'opened'; count: number }
  | { status: 'not_required' };
/** UX-CORRECTION-029: label buying is switched off for this deployment (027). Not an error and not fixable here. */
const LABEL_PURCHASE_DISABLED = 'LABEL_PURCHASE_DISABLED';
export const LABEL_EXTERNAL_TEXT =
  'Order packed. Create the shipping label and fulfil the order in Shopify or your carrier’s tool.';

export interface PackSessionPageProps {
  shopId?: number;
  readRecovery?: ReadPackRecovery;
  initialFreeScanResult: PackFreeScanResult;
  onPackFreeScan: (scannedValue: string, expectedOrderId?: string, returnJobId?: string) => Promise<PackFreeScanApiResponse>;
  /**
   * Generic Pack verification (POST /pack/scan): a product barcode the server
   * resolves, or an owner/admin manual fallback with a reason (UQ-07).
   */
  onPackCountConfirm: (params: PackGenericConfirmParams) => Promise<void | PackGenericConfirmResult>;
  /** Automatic first print passes only the order id; an operator reprint passes `{ explicit: true }`. */
  onPrintInvoice: (orderId: string, options?: { explicit?: boolean }) => Promise<PackInvoicePrintOutcome | void>;
  onPrintLabel: (orderId: string) => Promise<void | PackLabelPrintOutcome>;
  /** S3-3: record a package's actual weight / size when the label is refused for missing measurements. */
  onRecordParcelMeasurement?: (orderId: string, parcelId: string,
    m: { weight_g?: number; length_mm?: number; width_mm?: number; height_mm?: number }) => Promise<void>;
  /**
   * UX-CORRECTION-029: server-reported availability of NEW label purchases (027 switch). Absent or false → no label
   * request is ever made; Pack completes into the neutral "label handled outside SynchroFlow" state.
   */
  labelPurchasingEnabled?: boolean;
  onCreateProblemTask: (params: CreateProblemTaskParams) => Promise<void>;
  onComplete: () => void;
  onReturnToListening?: () => void;
  onRefreshOrder?: () => Promise<PackFreeScanResult>;
  onAcknowledgeCustody?: () => Promise<PackSession>;
  onRelease?: () => Promise<void>;
  onRequestDecision?: (lineId: string) => Promise<{ id: string }>;
  /**
   * SF-PACK-UI-INTEGRATION-001: `extra` is present only for cycle-initiating reports
   * (exact-LSU defect, or linking a recorded Pick shortage); the legacy report passes three args.
   */
  onReportPackProblem?: (line: ProgressLine, exceptionType: string, notes: string, extra?: PackProblemExtra) => Promise<unknown>;
  /** Outbound Problem Bin registration (confirm:false inspects, confirm:true registers). */
  onRegisterOutbound?: (params: PackOutboundRegistrationParams) => Promise<PackOutboundRegistrationResult>;
  /**
   * SF-PACK-UX-1337 (A) — continuous Pack. After server-confirmed completion the scanner stays ready; the next
   * scan is handed to the host exactly once, which opens/resumes that order with it. Absent → legacy behaviour.
   */
  onScanNext?: (scannedValue: string) => void;
  /** Unresolved invoice/label attention of a completed order, reported when the operator moves on. */
  onCarryWarning?: (warning: PackCarriedWarning) => void;
  /**
   * SF-PACK-UX-1337-C02 — continuous Pack only: called once when the completed order leaves the workspace
   * automatically (immediately before onComplete), so the host can show a brief completion notice.
   */
  onPackCompleted?: (completed: { orderId: string; orderRef: string }) => void;
  /** Warnings carried from previously completed orders (shown until dismissed). */
  carriedWarnings?: PackCarriedWarning[];
  onDismissCarriedWarning?: (orderId: string) => void;
  /** SF-SHIP-S2 — "New package": closes the nonempty open package and opens the next (idempotent per event id). */
  onNextParcel?: (clientEventId: string) => Promise<{ parcels: PackParcelView }>;
  /** SF-SHIP-S2 — optional packaging of the open package (null clears). */
  onSetParcelPackaging?: (parcelId: string, profileId: string | null) => Promise<{ parcels: PackParcelView }>;
  /** SF-SHIP-S2 — the merchant's active packaging profiles; none → no packaging selector. */
  loadPackagingProfiles?: () => Promise<PackPackagingProfile[]>;
}

export interface PackCarriedWarning {
  orderId: string;
  orderRef: string;
  message: string;
}

export interface PackProblemExtra {
  device_event_id: string;
  lasyncro_unit_id?: string;
  source_exception_id?: string;
}
export interface PackOutboundRegistrationParams {
  confirm: boolean;
  batch_id?: string;
  order_id?: string;
  cycle_id?: string;
  pack_session_id?: string;
  lasyncro_unit_id: string;
  problem_bin_location: string;
  operation_id?: string;
  custody_version?: string;
}
export interface PackOutboundRegistrationResult {
  preview: boolean;
  lasyncro_unit_id: string;
  problem_bin_location: string;
  custody_version?: string;
  product_title?: string | null;
  sku?: string | null;
}

const newEventId = () => (globalThis.crypto?.randomUUID?.() ??
  'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16)));

/** Operator-facing refusal text for Pack exception / registration codes. */
export function packExceptionMessage(err: unknown): string {
  const code = packErrorCode(err) ?? '';
  const known: Record<string, string> = {
    PACK_DEFECT_IDENTITY_REQUIRED: 'Scan the exact LSU of the defective unit.',
    PACK_DEFECT_IDENTITY_INVALID: 'That is not a valid LSU. Scan the unit label again.',
    PACK_EXCEPTION_DEPENDENCIES_REQUIRED: 'Pack exception recovery is not enabled for this shop.',
    PACK_EXCEPTION_REPLAY_CONFLICT: 'This report was already sent with different details. Close and report again.',
    PACK_EXCEPTION_ORDER_NOT_ACTIVE: 'This order is no longer being packed. Return to the Pack queue.',
    PACK_EXCEPTION_SOURCE_SCOPE_INVALID: 'That shortage no longer belongs to this order line. Refresh the order.',
    PROBLEM_BIN_REGISTRATION_DISABLED: 'Problem Bin registration is not enabled for this shop.',
    PROBLEM_BIN_NOT_FOUND: 'That is not an active Problem Bin. Scan a Problem Bin location.',
    PROBLEM_BIN_SCAN_AMBIGUOUS: 'That barcode matches more than one location. Scan the Problem Bin label.',
    PROBLEM_BIN_SCAN_MISMATCH: 'The Problem Bin changed. Scan it again.',
    PROBLEM_BIN_UNIT_NOT_FOUND: 'Unknown LSU. Scan the unit label again.',
    PROBLEM_BIN_WAREHOUSE_MISMATCH: 'Use a Problem Bin in the same warehouse as this order.',
    PROBLEM_BIN_UNDER_RECOUNT: 'This product is being recounted. Ask a manager before moving it.',
    PROBLEM_BIN_REGISTRATION_FORBIDDEN: 'You are not allowed to register units in a Problem Bin.',
    PACK_OUTBOUND_CUSTODY_UNPROVEN: 'Report the defect for this unit first, then place it in the Problem Bin.',
    PACK_OUTBOUND_CUSTODY_CHANGED: 'This unit changed while you were working. Scan the Problem Bin again.',
    FREE_STOW_CUSTODY_CHANGED: 'This unit changed while you were working. Scan the Problem Bin again.',
    PACK_OUTBOUND_REGISTRATION_ONLY: 'Only picked or packed units of this order can be registered here.',
    PROBLEM_BIN_REPLAY_CONFLICT: 'This registration was already sent with different details. Start again.',
  };
  return known[code] ?? packErrorMessage(err);
}

export default function PackSessionPage({
  initialFreeScanResult,
  onPackFreeScan,
  onPackCountConfirm,
  onPrintInvoice,
  onPrintLabel,
  onRecordParcelMeasurement,
  labelPurchasingEnabled = false,
  onCreateProblemTask,
  onComplete, onRefreshOrder, onAcknowledgeCustody, onRelease, onRequestDecision, onReportPackProblem,
  onRegisterOutbound, shopId, readRecovery,
  onScanNext, onCarryWarning, carriedWarnings, onDismissCarriedWarning, onPackCompleted, onReturnToListening,
  onNextParcel, onSetParcelPackaging, loadPackagingProfiles,
}: PackSessionPageProps) {
  const theme = useTheme();
  const [currentResult, setCurrentResult] = useState<PackFreeScanResult>(initialFreeScanResult);
  const [scanLoading, setScanLoading] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  // SF-PACK-GENERIC-ENTRY-01 — a resumed order whose invoice was already requested is not
  // automatically reprinted. invoice_printed means "PDF requested", never "paper printed".
  const invoiceAlreadyPrinted = initialFreeScanResult.invoice_printed === true;
  const [invoiceState, setInvoiceStateValue] = useState<InvoiceState>(invoiceAlreadyPrinted ? 'earlier' : 'pending');
  const invoiceStateRef = useRef<InvoiceState>(invoiceState);
  const setInvoiceState = (s: InvoiceState) => { invoiceStateRef.current = s; setInvoiceStateValue(s); };
  // 'reconcile': the server holds an unresolved purchase attempt for this order (SF-PACK-B2-1-LABEL-SAFETY, 0236).
  const [labelState, setLabelState] = useState<'pending' | 'requesting' | 'done' | 'failed' | 'reconcile' | 'blocked' | 'external'>('pending');
  // CORRECTION-005 (D8): server refusal (422) for configuration/address — actionable, never an ineffective Retry.
  const [labelBlockedMessage, setLabelBlockedMessage] = useState<string | null>(null);
  // S3: the package that needs a measurement (LABEL_MEASUREMENTS_MISSING), and what the label request produced.
  const [labelMeasurementNeed, setLabelMeasurementNeed] = useState<null | { parcelId: string; sequence: number; missing: MissingMeasurement[] }>(null);
  const [labelOutcome, setLabelOutcome] = useState<PackLabelPrintOutcome | null>(null);
  // 'check': lookup still possible (uncertain / in progress) — asking again only reconciles, never repurchases.
  // 'manual': an owner/admin must resolve it; no label action is offered here.
  const [labelRecovery, setLabelRecovery] = useState<null | 'check' | 'manual'>(null);
  const [packComplete, setPackComplete] = useState(false);
  // The server packed this order but this page never received the packed response: the label request never ran
  // and must be reconciled outside this recovery path (no label purchase/retry is offered here).
  const [packedOnServer, setPackedOnServer] = useState(false);
  const [heldAfterLabel, setHeldAfterLabel] = useState(false);
  const invoicePromiseRef = useRef<Promise<void> | null>(null);
  const reprintInFlightRef = useRef(false);
  const scanInFlightRef = useRef(false);
  const [recoveryRequired, setRecoveryRequired] = useState(false);
  const [sessionBusy, setSessionBusy] = useState(false);
  const [decisionNotice, setDecisionNotice] = useState<string | null>(null);
  const custodyRequired = currentResult.pack_session?.custody_ack_required === true;
  // Each recovery condition gets a new epoch; only a reconciliation started after it may clear it.
  const recoveryEpochRef = useRef(0);
  const showPackFailure = (err: unknown) => {
    setScanError(packErrorMessage(err));
    if (packNeedsRecovery(err)) { recoveryEpochRef.current += 1; setRecoveryRequired(true); }
  };
  const finishStartedRef = useRef(false);
  const orderId = currentResult.lasyncro_order_id;
  const [backNavDialogOpen, setBackNavDialogOpen] = useState(false);
  const [problemDialogOpen, setProblemDialogOpen] = useState(false);
  // A bounded per-operator/order draft survives leaving Pack or a lost response.
  // Session authority is always taken from the newly opened server context.
  const session = currentResult.pack_session;
  const draftKey = shopId && session ? ['pack-exception-v2', shopId, session.operator_id,
    currentResult.pick_batch_id, orderId, session.id, session.generation].join(':') : null;
  const [savedDraft] = useState(() => {
    try { return draftKey ? JSON.parse(sessionStorage.getItem(draftKey) ?? 'null') : null; }
    catch { return null; }
  });
  const submitted = useRef<PackOutboundRegistrationParams | null>(savedDraft?.submitted ?? null);
  const [recovery, setRecovery] = useState(initialFreeScanResult.registration_recovery);
  const [checkState, setCheckState] = useState<'ready' | 'checking' | 'failed'>(readRecovery ? 'checking' : 'ready');
  const readSequence = useRef(0);
  const [problemType, setProblemType] = useState(savedDraft?.type ?? 'missing_item');
  const [problemNotes, setProblemNotes] = useState(savedDraft?.notes ?? '');
  const [problemLineId, setProblemLineId] = useState(savedDraft?.lineId ?? '');
  const [problemUnitId, setProblemUnitId] = useState(savedDraft?.unitId ?? '');
  const defectSelected = problemType === 'product_defect' || problemType === 'packaging_defect';
  // SF-PACK-UI-INTEGRATION-001 — one stable event id per draft, so a retried submit
  // replays the same server event instead of creating a second one.
  const problemEventRef = useRef<string>(savedDraft?.eventId ?? newEventId());
  const problemInFlightRef = useRef(false);
  const [problemUncertain, setProblemUncertain] = useState(savedDraft?.reportUncertain === true);
  const problemLine = currentResult.line_items.find((item) => item.lasyncro_line_item_id === problemLineId) ?? null;
  const problemShortage = problemLine?.open_shortages?.[0] ?? null;
  const [problemError, setProblemError] = useState<string | null>(null);
  // Problem Bin step after an accepted defect report.
  const [binStep, setBinStep] = useState<null | { lsu: string; cycleId: string }>(savedDraft?.binStep ?? null);
  const [binScan, setBinScan] = useState(savedDraft?.binScan ?? '');
  const [binPreview, setBinPreview] = useState<PackOutboundRegistrationResult | null>(savedDraft?.binPreview ?? null);
  const [binRegistered, setBinRegistered] = useState<string | null>(null);
  const binOperationRef = useRef<string>(savedDraft?.operationId ?? newEventId());
  const [cycleOpen, setCycleOpen] = useState<boolean>(!!currentResult.exception_cycle_id);
  const contentsBlocked = checkState !== 'ready' || (readRecovery && recovery?.pack_gate !== 'fresh_verification_allowed') || currentResult.decision_only === true || custodyRequired || recoveryRequired || cycleOpen;
  // A server refresh (open/resume) is authoritative for whether a cycle is outstanding.
  useEffect(() => {
    if (currentResult.exception_cycle_id !== undefined) setCycleOpen(!!currentResult.exception_cycle_id);
  }, [currentResult.exception_cycle_id]);
  const resetProblemDraft = () => {
    submitted.current = null;
    problemEventRef.current = newEventId();
    binOperationRef.current = newEventId();
    setProblemUncertain(false);
    setProblemError(null); setBinStep(null); setBinScan(''); setBinPreview(null); setBinRegistered(null);
  };

  useEffect(() => {
    if (!draftKey) return;
    try {
      if (binRegistered || (!problemLineId && !binStep)) sessionStorage.removeItem(draftKey);
      else sessionStorage.setItem(draftKey, JSON.stringify({ type: problemType, notes: problemNotes,
        lineId: problemLineId, unitId: problemUnitId, eventId: problemEventRef.current,
        operationId: binOperationRef.current, reportUncertain: problemUncertain, submitted: submitted.current, binStep, binScan, binPreview }));
    } catch { /* The current mounted draft remains usable when browser storage is unavailable. */ }
  }, [draftKey, problemType, problemNotes, problemLineId, problemUnitId, binStep, binScan, binPreview, binRegistered, problemUncertain]);

  const refreshRegistration = async (event?: string) => {
    if (!readRecovery) return;
    const seq = ++readSequence.current;
    setCheckState('checking');
    try {
      if (!session || !shopId) throw new Error();
      const next = await readRecovery(currentResult.pick_batch_id, orderId, session.id, event);
      if (seq !== readSequence.current) return;
      if (next.shop_id !== shopId || next.operator_id !== session.operator_id || next.pack_session_id !== session.id ||
          next.session_generation !== session.generation || next.lasyncro_order_id !== orderId ||
          next.pick_batch_id !== currentResult.pick_batch_id) throw new Error();
      setRecovery(next);
      setCycleOpen(next.cycle_state === 'open');
      const exact = next.reports.find(r => next.cycle_state === 'open' && next.exception_cycle_id === binStep?.cycleId &&
        r.lasyncro_line_item_id === problemLineId && r.lasyncro_unit_id === binStep?.lsu);
      if (binStep && (!exact || exact.registration_state !== 'not_registered')) {
        resetProblemDraft(); setProblemDialogOpen(false);
      } else if (binStep && !submitted.current) {
        setBinPreview(null);
      }
      if (next.report_event?.state === 'committed') {
        setProblemUncertain(false); setProblemDialogOpen(false);
      }
      setCheckState('ready');
    } catch { if (seq === readSequence.current) setCheckState('failed'); }
  };
  useEffect(() => {
    void refreshRegistration(problemUncertain ? problemEventRef.current : undefined);
    return () => { ++readSequence.current; };
  }, [draftKey, readRecovery, currentResult.exception_cycle_id, currentResult.pack_session?.custody_ack_required]);
  const continueRegistration = (row: PackRegistrationRecovery['reports'][number]) => {
    if (!row.lasyncro_unit_id || !recovery?.exception_cycle_id || row.registration_state !== 'not_registered') return;
    if (submitted.current && submitted.current.lasyncro_unit_id !== row.lasyncro_unit_id) return;
    if (binStep?.lsu !== row.lasyncro_unit_id || binStep.cycleId !== recovery.exception_cycle_id) resetProblemDraft();
    setProblemLineId(row.lasyncro_line_item_id); setProblemUnitId(row.lasyncro_unit_id);
    setBinStep({ lsu: row.lasyncro_unit_id, cycleId: recovery.exception_cycle_id });
    setProblemDialogOpen(true);
  };
  const [problemLoading, setProblemLoading] = useState(false);
  const errorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scannedCount = currentResult.line_items.reduce((sum, line) => sum + packedUnits(line), 0);
  const totalCount = currentResult.line_items.reduce((sum, line) => sum + requiredUnits(line), 0);
  const allScanned = scannedCount >= totalCount;
  // Option D — what is still owed, from server-confirmed progress only.
  const requirements = currentResult.line_items.map(lineRequirement);
  const lsuOutstanding = requirements.reduce((n, r) => n + r.lsu, 0);
  const genericOutstanding = requirements.reduce((n, r) => n + r.generic, 0);
  const manualLine = currentResult.line_items.find((li) => lineRequirement(li).generic > 0) ?? null;
  // Quantity confirmed by ONE product scan (default 1: scan each item).
  const [countQty, setCountQty] = useState(1);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualReason, setManualReason] = useState('');
  const [manualQty, setManualQty] = useState(1);
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  // SF-PACK-UX-1337 (B) — the latest server-verified unit and the order line it counted toward. Derived from
  // authoritative snapshots only (the line whose packed quantity increased), never from SKU matching.
  const [latestUnit, setLatestUnit] = useState<PackLatestUnit | null>(() => {
    if (initialFreeScanResult.type !== 'unit_resolved') return null;
    const progressed = initialFreeScanResult.line_items.filter((l) => packedUnits(l) > 0);
    return progressed.length === 1 ? { lineId: progressed[0].lasyncro_line_item_id,
      unitId: initialFreeScanResult.lasyncro_unit_id, variantTitle: initialFreeScanResult.variant?.variant_title ?? null } : null;
  });
  const lineItemsRef = useRef(currentResult.line_items);
  lineItemsRef.current = currentResult.line_items;
  // SF-PACK-UX-1337 (A) — continuous Pack: once the server has packed this order and no document request is in
  // flight, the scanner is ready for the next order. Attention states never block it; they are carried forward.
  const handedOffRef = useRef(false);
  const nextScanReady = !!onScanNext && packComplete && invoiceState !== 'printing' &&
    labelState !== 'requesting' && (labelState !== 'pending' || packedOnServer);
  const carriedWarning = (): PackCarriedWarning | null => {
    const parts: string[] = [];
    if (invoiceNeedsAttention(invoiceState)) parts.push(INVOICE_TEXT[invoiceState]);
    if (labelState === 'failed') parts.push('Shipping label failed — no label was confirmed.');
    if (labelState === 'reconcile' || (packedOnServer && labelPurchasingEnabled && labelState === 'pending')) parts.push(LABEL_UNCONFIRMED_TEXT);
    if (labelState === 'blocked') parts.push(`Shipping label not created: ${labelBlockedMessage ?? 'carrier setup is incomplete'}.`);
    if (parts.length === 0) return null;
    return { orderId, orderRef: orderRef(), message: parts.join(' ') };
  };
  const orderRef = () => currentResult.order?.external_order_name || currentResult.order?.external_order_id
    ? orderReference(currentResult.order.external_order_name, currentResult.order.external_order_id, orderId)
    : '#' + orderId.slice(0, 8).toUpperCase();
  const reportCarriedWarning = () => {
    const w = carriedWarning();
    if (w) onCarryWarning?.(w);
  };

  // Automatic invoice: at most one attempt per session; the returned promise never rejects.
  // A failure is never retried automatically — the operator uses Retry invoice.
  const ensureInvoice = useCallback(() => {
    if (!invoicePromiseRef.current && invoiceAlreadyPrinted) {
      invoicePromiseRef.current = Promise.resolve();
    }
    if (!invoicePromiseRef.current) {
      setInvoiceState('printing');
      invoicePromiseRef.current = Promise.resolve().then(() => onPrintInvoice(orderId)).then(
        (outcome) => setInvoiceState(invoiceStateFor(outcome)),
        () => setInvoiceState('failed'),
      );
    }
    return invoicePromiseRef.current;
  }, [onPrintInvoice, orderId, invoiceAlreadyPrinted]); // eslint-disable-line react-hooks/exhaustive-deps

  // Operator-initiated reprint of the order's existing invoice job (never a new job).
  const reprintInvoice = async () => {
    if (reprintInFlightRef.current || invoiceStateRef.current === 'printing') return;
    reprintInFlightRef.current = true;
    setInvoiceState('printing');
    try { setInvoiceState(invoiceStateFor(await onPrintInvoice(orderId, { explicit: true }))); }
    catch { setInvoiceState('failed'); }
    finally { reprintInFlightRef.current = false; }
  };
  const canReprintInvoice = invoiceState !== 'pending' && invoiceState !== 'printing';

  // Only while no invoice attempt exists on this page: authoritative state decides whether the automatic first-scan
  // invoice was missed. Afterwards printing is explicit only; nothing is printed automatically from a refresh.
  const reconcileMissedInvoice = (serverPrinted: boolean, serverAccepted: boolean) => {
    if (invoiceStateRef.current !== 'pending' || invoicePromiseRef.current) return;
    if (serverPrinted) { invoicePromiseRef.current = Promise.resolve(); setInvoiceState('earlier'); return; }
    if (serverAccepted) { invoicePromiseRef.current = Promise.resolve(); setInvoiceState('missed'); }
  };

  // Paid label: only after server-confirmed Pack completion. "Retry label" is offered only after a definitive
  // failure. An unresolved purchase attempt (LABEL_RECONCILIATION_REQUIRED / LABEL_PURCHASE_IN_PROGRESS) is shown
  // as unconfirmed: asking again only makes the server reconcile by lookup — it never buys a second label.
  // Label success never clears an invoice problem: the operator stays to retry or finish explicitly.
  const requestLabel = useCallback(async () => {
    setLabelState('requesting');
    setLabelMeasurementNeed(null);
    try {
      const outcome = await onPrintLabel(orderId);
      setLabelOutcome(outcome || null);
      setLabelState('done');
      setLabelRecovery(null);
      if (invoiceNeedsAttention(invoiceStateRef.current)) setHeldAfterLabel(true);
      // SF-PACK-UX-1337 (A): continuous Pack stays scanner-ready (Reprint stays reachable); the next scan moves on.
      else if (!onScanNext) onComplete();
    } catch (err) {
      const code = packErrorCode(err);
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (code === LABEL_PURCHASE_DISABLED) {
        // 029: availability changed after this page loaded. Nothing was bought; neutral state, never Retry.
        setLabelRecovery(null);
        setLabelState('external');
        return;
      }
      if ((status === 422 && code && LABEL_CONFIGURATION_CODES.includes(code))
          || (status === 409 && code && LABEL_BLOCKED_CONFLICT_CODES.includes(code))) {
        // No attempt was created and nothing was bought; asking again cannot succeed until this is corrected.
        setLabelRecovery(null);
        const detail = (err as { response?: { data?: { detail?: { parcel_id?: string; parcel_sequence?: number; missing?: MissingMeasurement[] } } } })
          ?.response?.data?.detail;
        setLabelMeasurementNeed(code === 'LABEL_MEASUREMENTS_MISSING' && detail?.parcel_id && Array.isArray(detail.missing)
          ? { parcelId: detail.parcel_id, sequence: Number(detail.parcel_sequence ?? 1), missing: detail.missing } : null);
        setLabelBlockedMessage(packErrorMessage(err));
        setLabelState('blocked');
        return;
      }
      if (code === 'LABEL_RECONCILIATION_REQUIRED' || code === 'LABEL_PURCHASE_IN_PROGRESS') {
        const state = (err as { response?: { data?: { state?: string } } })?.response?.data?.state;
        setLabelRecovery(state === 'manual_required' ? 'manual' : 'check');
        setLabelState('reconcile');
        return;
      }
      setLabelRecovery(null);
      setLabelState('failed');
    }
  }, [onPrintLabel, orderId, onComplete, onScanNext]);

  const finishPack = useCallback(async () => {
    if (finishStartedRef.current) return;
    finishStartedRef.current = true;
    setPackComplete(true);
    await ensureInvoice();
    if (!labelPurchasingEnabled) { setLabelState('external'); return; } // 029: no generate-label request at all
    await requestLabel();
  }, [ensureInvoice, requestLabel, labelPurchasingEnabled]);

  // Only the server's authoritative Pack closure (order_packed) may start
  // completion/label behaviour. order_complete is never treated as closure.
  const isServerPacked = (r: { order_packed?: boolean } | void) =>
    !!r && r.order_packed === true;

  // The first valid scan opened this session: invoice now; label only if that
  // same scan already completed the order (single-unit orders).
  useEffect(() => {
    if (initialFreeScanResult.type === 'unit_resolved' && !initialFreeScanResult.decision_only) void ensureInvoice();
    if (isServerPacked(initialFreeScanResult)) void finishPack();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // SF-PACK-UX-1337-C02 — once the order is server-packed and no document request is in flight, the completed
  // order leaves the workspace by itself: warnings are carried, the host shows a brief notice and returns to its
  // scanner-ready Pack listening state. Shares handedOffRef with the scan hand-over, so exactly one of the two
  // ever runs. No request is made here (no label purchase, no Pack write).
  useEffect(() => {
    if (!onScanNext || !nextScanReady || handedOffRef.current) return;
    handedOffRef.current = true;
    reportCarriedWarning();
    onPackCompleted?.({ orderId, orderRef: orderRef() });
    (onReturnToListening ?? onComplete)();
  }, [nextScanReady]); // eslint-disable-line react-hooks/exhaustive-deps

  const showError = (msg: string) => {
    setScanError(msg);
    if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
    errorTimerRef.current = setTimeout(() => setScanError(null), 3500);
  };

  // Merge server-confirmed line progress (never optimistic).
  const mergeProgress = (items: ProgressLine[], lines: PackLineProgressUpdate[]) => items.map((li) => {
    const p = lines.find((l) => l.lasyncro_line_item_id === li.lasyncro_line_item_id);
    return p ? { ...li, ...p } : li;
  });
  const applyServerProgress = (lines: PackLineProgressUpdate[] | undefined, scannedValue?: string) => {
    if (!lines || lines.length === 0) return;
    // 1337 (B): the generic-verified unit belongs to the line whose server-confirmed quantity increased.
    const lineId = progressedLine(lineItemsRef.current, mergeProgress(lineItemsRef.current, lines));
    // S8.4: a product-barcode verification is confirmed with the value the server resolved and accepted.
    if (lineId) setLatestUnit({ lineId, unitId: null, variantTitle: null, scannedValue: scannedValue ?? null });
    setCurrentResult((prev) => ({ ...prev, line_items: mergeProgress(prev.line_items, lines) }));
  };

  /** UQ-07 generic verification: product barcode (default) or manual fallback. */
  const confirmGeneric = useCallback(async (params: PackGenericConfirmParams) => {
    const res = await onPackCountConfirm({ client_event_id: newClientEventId(), ...params });
    if (res && 'lines' in res) applyServerProgress(res.lines,
      params.verification_method === 'manual_fallback' ? undefined : params.scanned_value);
    if (res && res.parcels) { const parcels = res.parcels; setCurrentResult((prev) => ({ ...prev, parcels })); }
    if (res) void ensureInvoice();
    setCountQty(1);
    if (isServerPacked(res)) void finishPack();
    return res;
  }, [onPackCountConfirm, finishPack, ensureInvoice]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleScan = useCallback(async (scannedValue: string) => {
    // 1337 (A): after completion the scanner belongs to the next order — handed over exactly once.
    if (packComplete) {
      if (!nextScanReady || !onScanNext || handedOffRef.current) return;
      handedOffRef.current = true;
      reportCarriedWarning();
      onPackCompleted?.({ orderId, orderRef: orderRef() });
      onScanNext(scannedValue);
      return;
    }
    if (scanInFlightRef.current || sessionBusy || contentsBlocked) return;
    scanInFlightRef.current = true;
    if (errorTimerRef.current) clearTimeout(errorTimerRef.current);
    setScanLoading(true);
    setScanError(null);
    setScanNotice(null);
    try {
      // Anything that is not an LSU-/LSO- label is a product barcode: the
      // server resolves it and verifies it against this order (UQ-07).
      if (!scannedValue.startsWith('LSU-') && !scannedValue.startsWith('LSO-')) {
        await confirmGeneric({ scanned_value: scannedValue, quantity_confirmed: countQty });
        setScanNotice(`Product verified · ${scannedValue}`);
        return;
      }
      const result = await onPackFreeScan(scannedValue, currentResult.lasyncro_order_id);

      if ('error' in result) {
        showPackFailure({ code: result.error, message: result.message });
        return;
      }

      if (result.type === 'packed') {
        // LSO mismatch guard — only the active order may close this pack session.
        if (result.lasyncro_order_id !== currentResult.lasyncro_order_id) {
          setScanError(`Wrong invoice — this barcode belongs to order ${orderReference(result.external_order_name, result.external_order_id, result.lasyncro_order_id)}. Scan the correct invoice.`);
          errorTimerRef.current = setTimeout(() => setScanError(null), 3500);
          return;
        }
        void finishPack();
        return;
      }

      if (result.type === 'unit_resolved') {
        // Cross-order LSU- guard — unit belongs to a different order
        if (result.lasyncro_order_id !== currentResult.lasyncro_order_id) {
          setScanError(`Wrong order — this item belongs to order ${orderReference(result.order?.external_order_name, result.order?.external_order_id, result.lasyncro_order_id)}. Finish this order first.`);
          errorTimerRef.current = setTimeout(() => setScanError(null), 3500);
          return;
        }
        setScanNotice('Item verified');
        const lineId = progressedLine(lineItemsRef.current, result.line_items);
        if (lineId) setLatestUnit({ lineId, unitId: result.lasyncro_unit_id, variantTitle: result.variant?.variant_title ?? null });
        setCurrentResult((prev) => ({ ...result, pack_session: result.pack_session ?? prev.pack_session }));
        void ensureInvoice();
        if (isServerPacked(result)) void finishPack();
      }
    } catch (err: any) {
      showPackFailure(err);
    } finally {
      scanInFlightRef.current = false;
      setScanLoading(false);
    }
  }, [sessionBusy, contentsBlocked, packComplete, ensureInvoice, scanLoading, onPackFreeScan, currentResult.lasyncro_order_id, onComplete, finishPack, confirmGeneric, countQty,
    nextScanReady, onScanNext, invoiceState, labelState, packedOnServer, labelBlockedMessage]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleManualConfirm = async () => {
    if (!manualLine || sessionBusy || contentsBlocked || scanInFlightRef.current || packComplete) return;
    scanInFlightRef.current = true;
    setScanLoading(true);
    setScanError(null);
    try {
      await confirmGeneric({
        verification_method: 'manual_fallback',
        manual_reason: manualReason.trim(),
        quantity_confirmed: manualQty,
        lasyncro_line_item_id: manualLine.lasyncro_line_item_id,
      });
      setManualOpen(false);
      setManualReason('');
      setManualQty(1);
      setScanNotice('Manual confirmation recorded');
    } catch (err: any) {
      showPackFailure(err);
    } finally {
      scanInFlightRef.current = false;
      setScanLoading(false);
    }
  };

  const handleBack = () => {
    const anyScanned = scannedCount > 0;
    if (anyScanned && !allScanned) {
      setBackNavDialogOpen(true);
    } else {
      if (packComplete) reportCarriedWarning();
      onComplete();
    }
  };

  const handleReportProblem = async () => {
    if (problemInFlightRef.current) return;
    problemInFlightRef.current = true;
    setProblemLoading(true);
    setProblemError(null);
    try {
      const line = problemLine;
      if (!line || !onReportPackProblem) throw new Error('Order-bound problem reporting is unavailable. Return to the Pack queue.');
      if (defectSelected) {
        if (!/^LSU-[A-Za-z0-9-]{1,16}$/.test(problemUnitId)) throw new Error('Scan the exact LSU of the defective unit.');
        setProblemUncertain(true);
        const result = await onReportPackProblem(line, problemType, problemNotes,
          { device_event_id: problemEventRef.current, lasyncro_unit_id: problemUnitId });
        setProblemUncertain(false);
        const cycleId = (result as { exception_cycle_id?: string })?.exception_cycle_id;
        if (!cycleId) throw new Error('Recovery cycle was not confirmed. Refresh before continuing.');
        setCycleOpen(true);
        setBinStep({ lsu: problemUnitId, cycleId });
        void refreshRegistration();
        return;
      }
      if (problemShortage) {
        setProblemUncertain(true);
        await onReportPackProblem(line, problemShortage.exception_type, problemNotes,
          { device_event_id: problemEventRef.current, source_exception_id: problemShortage.source_exception_id });
        setProblemUncertain(false);
        setCycleOpen(true);
      } else {
        await onReportPackProblem(line, 'item_missing', problemNotes);
        setProblemError('Report recorded for review. No recovery cycle was started: this line has no recorded Pick shortage. Ask Problem Center for help.');
        return;
      }
      setProblemDialogOpen(false);
      setProblemNotes('');
      resetProblemDraft();
    } catch (err) {
      if ((err as { response?: unknown })?.response) { setProblemUncertain(false); problemEventRef.current = newEventId(); }
      setProblemError(packExceptionMessage(err));
      void refreshRegistration(problemEventRef.current);
      if (packNeedsRecovery(err)) { recoveryEpochRef.current += 1; setRecoveryRequired(true); }
    } finally {
      problemInFlightRef.current = false;
      setProblemLoading(false);
    }
  };

  const registrationScope = () => ({ batch_id: currentResult.pick_batch_id, order_id: orderId,
    cycle_id: binStep?.cycleId, pack_session_id: currentResult.pack_session?.id });

  const handleBinPreview = async () => {
    if (!binStep || !onRegisterOutbound || problemInFlightRef.current || !binScan.trim()) return;
    problemInFlightRef.current = true; setProblemLoading(true); setProblemError(null);
    try {
      setBinPreview(await onRegisterOutbound({ ...registrationScope(), confirm: false, lasyncro_unit_id: binStep.lsu, problem_bin_location: binScan.trim() }));
    } catch (err) { setBinPreview(null); setProblemError(packExceptionMessage(err)); }
    finally { problemInFlightRef.current = false; setProblemLoading(false); }
  };

  const handleBinConfirm = async () => {
    if (!binStep || !binPreview?.custody_version || !onRegisterOutbound || problemInFlightRef.current) return;
    problemInFlightRef.current = true; setProblemLoading(true); setProblemError(null);
    try {
      const request = submitted.current ?? { ...registrationScope(), confirm: true, lasyncro_unit_id: binStep.lsu,
        problem_bin_location: binPreview.problem_bin_location, custody_version: binPreview.custody_version,
        operation_id: binOperationRef.current };
      if (readRecovery) {
        const exact = recovery?.reports.find(r => r.lasyncro_line_item_id === problemLineId && r.lasyncro_unit_id === binStep.lsu);
        if (!draftKey || checkState !== 'ready' || !exact || exact.registration_state !== 'not_registered' ||
            recovery?.cycle_state !== 'open' || recovery.exception_cycle_id !== request.cycle_id ||
            request.pack_session_id !== session?.id || request.lasyncro_unit_id !== binStep.lsu ||
            request.batch_id !== currentResult.pick_batch_id || request.order_id !== orderId) throw new Error();
        sessionStorage.setItem(draftKey, JSON.stringify({ type: problemType, lineId: problemLineId, unitId: problemUnitId,
          eventId: problemEventRef.current, operationId: request.operation_id, binStep, binScan, binPreview, submitted: request }));
      }
      submitted.current = request;
      const done = await onRegisterOutbound(request);
      setBinRegistered(done.problem_bin_location);
      void refreshRegistration();
    } catch (err) {
      setProblemError(packExceptionMessage(err));
      void refreshRegistration();
    }
    finally { problemInFlightRef.current = false; setProblemLoading(false); }
  };

  const closeProblemDialog = () => {
    if (problemInFlightRef.current) return;
    setProblemDialogOpen(false);
    if (binRegistered) { setProblemNotes(''); setProblemLineId(''); setProblemUnitId(''); resetProblemDraft(); }
  };

  // S8.4 D04: phone landscape (short and wide) reuses the two-panel workspace instead of stacking everything.
  const mdUp = useMediaQuery(theme.breakpoints.up('md'));
  const shortLandscape = !mdUp && useMediaQuery('(orientation: landscape) and (max-height: 520px) and (min-width: 640px)');
  const desktop = mdUp || shortLandscape;
  const [contentsOpen, setContentsOpen] = useState(false);

  // ── SF-SHIP-S2 — packages (D03A). Server parcel view only; nothing optimistic. ──────────────────────────
  const [profiles, setProfiles] = useState<PackPackagingProfile[]>([]);
  useEffect(() => {
    if (!loadPackagingProfiles) return;
    let live = true;
    loadPackagingProfiles().then((p) => { if (live) setProfiles(p); }, () => { /* optional: no selector */ });
    return () => { live = false; };
  }, [loadPackagingProfiles]);
  // One event id per New-package attempt, kept until the server confirms, so a lost response replays it.
  const nextParcelEventRef = useRef<string | null>(null);
  const handleNewPackage = async () => {
    if (!onNextParcel || sessionBusy || scanInFlightRef.current || contentsBlocked || packComplete) return;
    setSessionBusy(true); setScanError(null); setScanNotice(null);
    nextParcelEventRef.current ??= newClientEventId();
    try {
      const { parcels } = await onNextParcel(nextParcelEventRef.current);
      nextParcelEventRef.current = null;
      setCurrentResult((prev) => ({ ...prev, parcels }));
      const closed = parcels.parcels.find((p) => p.sequence === (parcels.active_parcel?.sequence ?? 0) - 1);
      setScanNotice(closed ? `Package ${closed.sequence} closed · scans now go to Package ${parcels.active_parcel?.sequence}` : null);
    } catch (err) {
      if ((err as { response?: unknown })?.response) nextParcelEventRef.current = null;
      showPackFailure(err);
    } finally { setSessionBusy(false); }
  };
  const [firstPackagingId, setFirstPackagingId] = useState<string | null | undefined>(undefined);
  const handleSetPackaging = async (parcelId: string, profileId: string | null) => {
    if (!onSetParcelPackaging || sessionBusy || scanInFlightRef.current || packComplete) return;
    setSessionBusy(true); setScanError(null);
    try {
      const { parcels } = await onSetParcelPackaging(parcelId, profileId);
      if (parcelId === '') { setFirstPackagingId(profileId); return; } // Package 1 not created yet (C02)
      setCurrentResult((prev) => ({ ...prev, parcels }));
    } catch (err) { showPackFailure(err); } finally { setSessionBusy(false); }
  };
  const activePackage = activePackageNumber(currentResult.parcels);
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  const scanHint = packComplete
    ? (nextScanReady ? 'Pack complete · scan an item of the next order' : 'Pack complete · every item verified')
    : lsuOutstanding > 0 && genericOutstanding > 0
      ? `Scan an item label or product barcode · ${scannedCount} of ${totalCount} confirmed`
      : genericOutstanding > 0
        ? `Scan product barcode · ${scannedCount} of ${totalCount} confirmed`
        : `Scan item label · ${scannedCount} of ${totalCount} confirmed`;

  // S8.4 D02: the ledger highlights the same next suggested product the stage shows.
  const active = suggestedLine(currentResult.line_items) ?? undefined;
  // S8.4 D01 — desktop: equal panels (Stow/Pick shell proportions). Left: persistent contents ledger + package
  // cards; right: active execution. Mobile/tablet portrait: one column, packages stay within thumb reach and
  // the ledger is one tap away in a sheet.
  const packages = (
    <PackPackages lines={currentResult.line_items} parcels={currentResult.parcels} profiles={profiles}
      complete={packComplete} busy={sessionBusy || scanLoading || contentsBlocked}
      onNewPackage={onNextParcel ? () => void handleNewPackage() : undefined}
      onSetPackaging={onSetParcelPackaging ? (id, profile) => void handleSetPackaging(id, profile) : undefined}
      firstPackagingId={firstPackagingId} compact={!desktop} />
  );
  const ledger = <PackContentsLedger lines={currentResult.line_items} parcels={currentResult.parcels} activeLineId={active?.lasyncro_line_item_id ?? null} />;
  const contents = (
    <Box data-testid="pack-contents-sheet" sx={{ p: { xs: 2, md: 3 }, width: '100%', maxWidth: 720, mx: 'auto', boxSizing: 'border-box' }}>
      {ledger}
    </Box>
  );
  // Bounded internal scrolling only for exceptionally long contents; the workspace itself stays stationary.
  // The panel is anchored to its cell (absolute inset) so a long order never grows the row — the execution panel
  // sets the height and the ledger scrolls inside its own frame.
  const ledgerPanel = desktop ? (
    <Box sx={{ flex: '1 1 auto', minHeight: 0, position: 'relative' }}>
      <Box data-testid="pack-workspace-ledger" sx={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', gap: 2,
        p: { xs: 1.5, md: 2, lg: 3 }, border: '1px solid var(--rule)', borderRadius: '12px', bgcolor: 'var(--surface)', overflowY: 'auto' }}>
        {ledger}
        {packages}
      </Box>
    </Box>
  ) : null;
  // S8.4: secondary scan controls share one row (quantity per scan · unreadable-barcode fallback). In phone
  // landscape (D04) the same row moves into the footer beside Report a problem so the task panel stays scroll-free.
  const scanControls = !packComplete && (genericOutstanding > 1 || manualLine) ? (

          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', columnGap: 2, rowGap: 0.5, mt: 0.75 }}>
            {genericOutstanding > 1 && (
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <Typography variant="caption" color="text.secondary">Quantity per scan</Typography>
                <Button size="small" variant="outlined" aria-label="Decrease quantity per scan"
                  onClick={() => setCountQty((q) => Math.max(1, q - 1))}
                  sx={{ minWidth: 44, minHeight: 44, px: 0.5 }}>−</Button>
                <Typography variant="body2" fontWeight={600} sx={{ minWidth: 24, textAlign: 'center' }}
                  data-testid="pack-count-qty">
                  {countQty}
                </Typography>
                <Button size="small" variant="outlined" aria-label="Increase quantity per scan"
                  onClick={() => setCountQty((q) => Math.min(genericOutstanding, q + 1))}
                  sx={{ minWidth: 44, minHeight: 44, px: 0.5 }}>+</Button>
              </Box>
            )}
            {manualLine && (
              <Button size="small" onClick={() => { setManualQty(1); setManualOpen(true); }}
                sx={{ minHeight: 44, px: 0, ml: 'auto', fontSize: 13, color: 'text.secondary', textTransform: 'none' }}>
                Product barcode unreadable?
              </Button>
            )}
          </Box>

  ) : null;
  // PRINT STATUS — invoice and shipping label reported separately
  const printStatus = (() => {
        const failed = invoiceNeedsAttention(invoiceState) || labelState === 'failed' || labelState === 'reconcile' || labelState === 'blocked';
        const busy = invoiceState === 'printing' || labelState === 'requesting';
        // 029: labels are handled outside SynchroFlow (purchasing disabled), also for an order found already packed.
        const external = labelState === 'external' || (packedOnServer && !labelPurchasingEnabled && labelState === 'pending');
        // 029 (AC1/AC7/AC8): the one forward action — prominent, touch-sized, focused for keyboard/scanner Enter.
        // 1337 (A): with continuous Pack there is no forward button — the next scan opens the next order.
        const nextOrder = onScanNext ? null : (
          <Button variant="contained" autoFocus data-testid="pack-next-order" disabled={invoiceState === 'printing'}
            onClick={() => onComplete()} sx={{ minHeight: 44, px: 3, width: '100%', [theme.breakpoints.up('sm')]: { width: 'auto' } }}>
            Next order
          </Button>
        );
        // 1337 (B): theme tokens keep body-ink text on a tinted surface — readable in light and dark mode.
        return (
          <Box data-testid="pack-status-banner" data-tone={failed ? 'attention' : 'ok'} sx={{
            display: 'flex', flex: '0 0 auto', alignItems: 'center', gap: 1,
            px: 1.5, py: 1, [SHORT_HEIGHT]: { py: 0.5 }, borderRadius: 1.5, flexWrap: 'wrap',
            bgcolor: failed ? 'var(--accent-ghost)' : 'var(--confirm-ghost)',
            border: '1px solid',
            borderColor: failed ? 'var(--accent-border)' : 'var(--confirm-border)',
          }}>
            {busy
              ? <CircularProgress size={14} sx={{ color: 'var(--confirm-ink)' }} />
              : failed
                ? <PrinterCheck size={14} color="var(--accent-text)" />
                : <Printer size={14} color="var(--confirm-ink)" />}
            {/* S8.4: on phones a healthy status stays one line (full text on hover/long-press); attention states stay full. */}
            <Typography variant="caption" fontWeight={500} title={failed ? undefined : 'Invoice and shipping label status'}
              sx={{ flex: 1, minWidth: 0, color: 'var(--ink)',
                ...(!failed && !busy && { whiteSpace: { xs: 'nowrap', sm: 'normal' }, overflow: { xs: 'hidden', sm: 'visible' }, textOverflow: { xs: 'ellipsis', sm: 'clip' },
                  [SHORT_HEIGHT]: { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }) }}>
              {INVOICE_TEXT[invoiceState]}
              {!packedOnServer && ' · '}
              {labelState === 'pending' && !packedOnServer &&
                (labelPurchasingEnabled ? 'Shipping label follows the last verified item' : 'Shipping label is created outside SynchroFlow')}
              {labelState === 'requesting' && 'Pack complete — getting shipping label…'}
              {labelState === 'done' && (labelOutcome?.status === 'not_required'
                ? 'No shipping label needed for this delivery method'
                : labelOutcome?.status === 'dispatched'
                  ? `Shipping label${labelOutcome.count > 1 ? `s (${labelOutcome.count})` : ''} sent to ${labelOutcome.printerName} — check the printout`
                  : labelOutcome?.status === 'opened'
                    ? `Shipping label${labelOutcome.count > 1 ? `s (${labelOutcome.count})` : ''} opened — print from the browser`
                    : 'Shipping label opened')}
              {labelState === 'failed' &&
                'Shipping label failed — no label was confirmed. Retry reuses any label already purchased for this order.'}
            </Typography>
            {canReprintInvoice && (
              <Button size="small" variant="outlined" onClick={() => void reprintInvoice()}>
                {invoiceState === 'missed' ? 'Print invoice' : invoiceNeedsAttention(invoiceState) ? 'Retry invoice' : 'Reprint invoice'}
              </Button>
            )}
            {labelState === 'blocked' && (
              <Alert severity="error" sx={{ width: '100%', py: 0.25, fontSize: 12 }}>
                {labelBlockedMessage} No label was bought.{labelMeasurementNeed ? '' : ' Fix this before requesting the label again — a retry cannot succeed until it is corrected.'}
              </Alert>
            )}
            {labelState === 'blocked' && labelMeasurementNeed && onRecordParcelMeasurement && (
              <ParcelMeasurementPrompt parcelSequence={labelMeasurementNeed.sequence} missing={labelMeasurementNeed.missing}
                onSubmit={async (m) => {
                  await onRecordParcelMeasurement(orderId, labelMeasurementNeed.parcelId, m);
                  await requestLabel();
                }} />
            )}
            {labelState === 'blocked' && nextOrder && <Box sx={{ width: '100%', display: 'flex', justifyContent: 'flex-end' }}>{nextOrder}</Box>}
            {external && (
              <Box data-testid="pack-label-external" role="status"
                sx={{ width: '100%', display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
                <Typography variant="body2" sx={{ flex: '1 1 240px', minWidth: 0 }}>{LABEL_EXTERNAL_TEXT}</Typography>
                {nextOrder}
              </Box>
            )}
            {((packedOnServer && labelPurchasingEnabled) || labelState === 'reconcile') && labelState !== 'blocked' && labelState !== 'external' && (
              <Alert severity="warning" sx={{ width: '100%', py: 0.25, fontSize: 12 }}>
                {LABEL_UNCONFIRMED_TEXT}
                {labelState === 'reconcile' && labelRecovery === 'manual' && ' An owner or admin must resolve this label purchase before another label can be bought.'}
              </Alert>
            )}
            {labelState === 'reconcile' && labelRecovery === 'check' && (
              <Button size="small" variant="outlined" onClick={() => void requestLabel()}>
                Check label status
              </Button>
            )}
            {labelState === 'failed' && (
              <Button size="small" variant="outlined" onClick={() => void requestLabel()}>
                Retry label
              </Button>
            )}
            {heldAfterLabel && (
              <Box sx={{ width: '100%', display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                <Typography variant="caption" sx={{ flex: 1, minWidth: 0 }}>
                  Order packed and shipping label done. The invoice was not confirmed — retry it, or
                  {onScanNext ? ' scan the next order (this warning stays with you).' : ' finish without it.'}
                </Typography>
                {!onScanNext && <Button size="small" variant="contained" disabled={invoiceState === 'printing'} onClick={() => onComplete()}>
                  Done
                </Button>}
              </Box>
            )}
          </Box>
        );
      })();
  return (
    <ExecutionSessionShell workflowLabel="PACK" workflowAsHeading testId="pack-session-shell"
      backAriaLabel="Pack mode" onExit={handleBack} exitDisabled={scanLoading || sessionBusy || problemLoading}
      sourceLabel={currentResult.order?.external_order_name || currentResult.order?.external_order_id
        ? orderReference(currentResult.order.external_order_name, currentResult.order.external_order_id, currentResult.lasyncro_order_id)
        : '#' + currentResult.lasyncro_order_id.slice(0, 8).toUpperCase()}
      positionLabel={currentResult.pick_batch_id ? 'Batch ' + currentResult.pick_batch_id.slice(0, 8).toUpperCase() : ''}
      progressLabel={scannedCount + ' of ' + totalCount + ' packed'}
      bars={currentResult.line_items.map(line => line.pack_scanned ? 'done' : packedUnits(line) ? 'current' : 'idle')}
      headerAccessory={<WmsConnectionBadge isOnline={online} queuedCount={0} />}
      map={ledgerPanel} desktopMapLayout={desktop} fillViewport contentMaxWidth={760}
      footer={<Box sx={{ width: '100%', maxWidth: desktop ? 1240 : 712, mx: 'auto', display: 'flex', alignItems: 'center',
        justifyContent: desktop && !shortLandscape ? 'flex-end' : 'space-between', gap: 1 }}>
        {shortLandscape && scanControls}
        {/* Secondary actions, quiet and always in reach. Desktop shows the ledger permanently, so no Contents button. */}
        {!desktop && <Button aria-label="Order contents" variant="outlined" onClick={() => setContentsOpen(true)}
          sx={{ flex: { xs: 1, sm: '0 0 auto' }, minHeight: 44, px: 2, whiteSpace: 'nowrap', borderRadius: '12px', borderColor: 'var(--rule-2)',
            color: 'var(--ink)', textTransform: 'none', fontWeight: 600 }}>
          Contents{activePackage ? ` · Package ${activePackage}` : ''}
        </Button>}
        <Button data-testid="pack-report-problem" variant="outlined" startIcon={<AlertTriangle size={16} />}
          disabled={packComplete || scanLoading || problemLoading}
          onClick={() => setProblemDialogOpen(true)}
          sx={{ flex: { xs: 1, sm: '0 0 auto' }, minHeight: 44, px: 2, whiteSpace: 'nowrap', borderRadius: '12px', textTransform: 'none', fontWeight: 600,
            color: 'var(--ink-2)', borderColor: 'var(--rule-2)', '&:hover': { borderColor: 'var(--accent)', color: 'var(--accent-text)', bgcolor: 'var(--accent-ghost)' } }}>
          Report a problem
        </Button>
      </Box>}
      overlay={<>
        <Drawer sx={{ zIndex: theme.zIndex.modal + 1 }} anchor="bottom" open={contentsOpen} onClose={() => setContentsOpen(false)}>
          {contents}
          <Button onClick={() => setContentsOpen(false)} sx={{ mb: 2, mx: 'auto', display: 'flex', textTransform: 'none' }}>Close contents</Button>
        </Drawer>
      {/* C04 — EXIT: the Stow exit pattern. Scans, package contents and packaging are committed server-side and
          resume on return; leaving does not release the order (Release order is a separate action). */}
      <ReceiveExitSheet open={backNavDialogOpen} eyebrow="Leave pack" title="Progress is" accent="saved."
        body={`${scannedCount} of ${totalCount} items are packed. Exiting keeps them, their packages and packaging; this order stays assigned to you and resumes where you left off.`}
        onDismiss={() => setBackNavDialogOpen(false)}>
        <ReceiveCta onClick={() => setBackNavDialogOpen(false)}>Keep packing</ReceiveCta>
        <ReceiveCta tier="secondary" onClick={() => { setBackNavDialogOpen(false); onComplete(); }}>Back to Warehouse</ReceiveCta>
      </ReceiveExitSheet>

      {/* MANUAL FALLBACK (UQ-07) — owner/admin only, reasoned, audited server-side */}
      <Dialog open={manualOpen} onClose={() => setManualOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>Confirm without product scan</DialogTitle>
        <DialogContent>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, pt: 1 }}>
            <Typography variant="body2">
              {manualLine?.product_title ?? 'Product'} — owner or admin only. Labelled units
              still need their LSU scanned.
            </Typography>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <Typography variant="caption" sx={{ flex: 1 }}>Quantity</Typography>
              <Button size="small" variant="outlined" onClick={() => setManualQty((q) => Math.max(1, q - 1))}
                sx={{ minWidth: 32, px: 0.5 }}>−</Button>
              <Typography variant="body2" fontWeight={600} sx={{ minWidth: 24, textAlign: 'center' }}>{manualQty}</Typography>
              <Button size="small" variant="outlined"
                onClick={() => setManualQty((q) => Math.min(manualLine ? lineRequirement(manualLine).generic : 1, q + 1))}
                sx={{ minWidth: 32, px: 0.5 }}>+</Button>
            </Box>
            <TextField label="Reason (required)" size="small" multiline rows={2}
              value={manualReason} onChange={(e) => setManualReason(e.target.value)} />
            {scanError && <Alert severity="error" sx={{ py: 0.5, fontSize: 12 }}>{scanError}</Alert>}
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setManualOpen(false)}>Cancel</Button>
          <Button variant="contained" disabled={scanLoading || manualReason.trim().length < 3}
            onClick={() => void handleManualConfirm()}
            sx={{ bgcolor: 'var(--accent)', color: 'var(--accent-ink)', '&:hover': { bgcolor: 'var(--accent)' } }}>
            {scanLoading ? <CircularProgress size={16} /> : 'Confirm'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* PROBLEM CENTER DIALOG */}
      <Dialog open={problemDialogOpen} onClose={closeProblemDialog} fullWidth maxWidth="xs">
        <DialogTitle>{binStep ? 'Place the unit in a Problem Bin' : 'Report a problem'}</DialogTitle>
        <DialogContent>
          {binStep ? (
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, pt: 1 }}>
              <Alert severity="success">Defect reported for {binStep.lsu}. This order now needs resolution in Problem Center.</Alert>
              {binRegistered ? (
                <Alert severity="success">
                  {binStep.lsu} is registered in Problem Bin {binRegistered}. Continue with other orders;
                  this order returns to Pack after it is resolved in Problem Center.
                </Alert>
              ) : !onRegisterOutbound ? (
                <Alert severity="info">Keep the unit with this order and hand it to Problem Center.</Alert>
              ) : (
                <>
                  <Typography variant="body2">Put the defective unit in a Problem Bin, then scan the Problem Bin location.</Typography>
                  <TextField label="Problem Bin location" size="small" value={binScan} autoFocus
                    disabled={problemLoading || !!binPreview}
                    onChange={(e) => setBinScan(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') void handleBinPreview(); }} />
                  {binPreview && (
                    <Alert severity="info">
                      Register {binPreview.lasyncro_unit_id}{binPreview.product_title ? ` (${binPreview.product_title})` : ''} in
                      Problem Bin {binPreview.problem_bin_location}?
                    </Alert>
                  )}
                </>
              )}
              {problemError && <Alert severity="error" sx={{ py: 0.5, fontSize: 12 }}>{problemError}</Alert>}
            </Box>
          ) : (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, pt: 1 }}>
            <TextField select label="Affected product" value={problemLineId}
              disabled={problemLoading || problemUncertain} SelectProps={{ native: true }} InputLabelProps={{ shrink: true }}
              onChange={(e) => { setProblemLineId(e.target.value); setProblemUnitId(''); setProblemError(null); }}>
              <option value="">Choose a product</option>
              {currentResult.line_items.map((line) => (
                <option key={line.lasyncro_line_item_id} value={line.lasyncro_line_item_id}>
                  {line.product_title} · {line.sku ?? line.lasyncro_variant_id} · {line.lasyncro_line_item_id}
                </option>
              ))}
            </TextField>
            {[
              { value: 'missing_item', label: 'Item missing at pack' },
              { value: 'product_defect', label: 'Product defect' },
              { value: 'packaging_defect', label: 'Packaging defect' },
            ].map((opt) => (
              <Button key={opt.value}
                variant={problemType === opt.value ? 'contained' : 'outlined'}
                size="small" disabled={problemLoading || problemUncertain} onClick={() => { setProblemType(opt.value); setProblemError(null); }}
                sx={{ justifyContent: 'flex-start', borderRadius: 1.5,
                  ...(problemType === opt.value && { bgcolor: 'var(--accent)', color: 'var(--accent-ink)', '&:hover': { bgcolor: 'var(--accent)' } }) }}>
                {opt.label}
              </Button>
            ))}
            {defectSelected && (
              <TextField label="Defective unit LSU" size="small" value={problemUnitId}
                disabled={problemLoading || problemUncertain || !problemLineId} autoFocus onChange={(e) => setProblemUnitId(e.target.value.trim())}
                helperText="Scan the LSU label of the defective unit itself, not another unit of the same product." />
            )}
            {!defectSelected && problemShortage && (
              <Alert severity="info">
                Pick recorded {problemShortage.deficit} missing for this product. Reporting links it to this order for
                resolution in Problem Center.
              </Alert>
            )}
            <Alert severity="info">
              Never register a missing unit in a Problem Bin. Reporting a problem does not authorize Pack completion.
            </Alert>
            <TextField disabled={problemLoading || problemUncertain} label="Notes (optional)" size="small" multiline rows={2}
              value={problemNotes} onChange={(e) => setProblemNotes(e.target.value)} />
            {problemError && <Alert severity="error" sx={{ py: 0.5, fontSize: 12 }}>{problemError}</Alert>}
          </Box>
          )}
        </DialogContent>
        <DialogActions>
          {binStep ? (
            binRegistered || !onRegisterOutbound ? (
              <Button variant="contained" onClick={closeProblemDialog}
                sx={{ bgcolor: 'var(--accent)', color: 'var(--accent-ink)', '&:hover': { bgcolor: 'var(--accent)' } }}>Done</Button>
            ) : binPreview ? (
              <>
                <Button disabled={problemLoading || !!submitted.current} onClick={() => { setBinPreview(null); setBinScan(''); setProblemError(null); }}>Rescan</Button>
                <Button variant="contained" disabled={problemLoading || checkState !== 'ready'} onClick={() => void handleBinConfirm()}
                  sx={{ bgcolor: 'var(--accent)', color: 'var(--accent-ink)', '&:hover': { bgcolor: 'var(--accent)' } }}>
                  {problemLoading ? <CircularProgress size={16} /> : 'Confirm registration'}
                </Button>
              </>
            ) : (
              <>
                <Button onClick={closeProblemDialog}>Later</Button>
                <Button variant="contained" disabled={problemLoading || !binScan.trim()} onClick={() => void handleBinPreview()}
                  sx={{ bgcolor: 'var(--accent)', color: 'var(--accent-ink)', '&:hover': { bgcolor: 'var(--accent)' } }}>
                  {problemLoading ? <CircularProgress size={16} /> : 'Check Problem Bin'}
                </Button>
              </>
            )
          ) : (
            <>
              <Button onClick={closeProblemDialog}>Cancel</Button>
              <Button variant="contained"
                disabled={problemLoading || !problemLineId || packComplete || scanLoading || (defectSelected && !problemUnitId)}
                onClick={() => void handleReportProblem()}
                sx={{ bgcolor: 'var(--accent)', color: 'var(--accent-ink)', '&:hover': { bgcolor: 'var(--accent)' } }}>
                {problemLoading ? <CircularProgress size={16} /> : 'Report'}
              </Button>
            </>
          )}
        </DialogActions>
      </Dialog>

      </>}>
      {/* C02: invoice / shipping-label status sits at the top of the task panel, with its reprint action. */}
      {printStatus}
      {/* S8.4: the normal "scan" prompt is already carried by the hero ("Scan next") and the scanner, so the heading is
          shown only for states that change what the operator can do; it stays in the accessibility tree otherwise. */}
      <Typography variant="h4" component="h1" sx={{ fontSize: { xs: 18, md: 20 }, fontWeight: 600, textAlign: 'center', color: 'var(--ink-2)', flex: 'none',
        ...(checkState === 'ready' && !packComplete && !contentsBlocked && online && VISUALLY_HIDDEN) }}>
        {checkState === 'checking' ? 'Checking registration' : checkState === 'failed' ? 'Registration could not be verified' : packComplete ? 'Packing complete' : contentsBlocked ? 'Packing paused' : !online ? 'Reconnect to scan' : 'Scan item label'}
      </Typography>
      {/* 1337 (A): unresolved document/label warnings of earlier orders stay visible until dismissed. */}
      {(carriedWarnings ?? []).filter((w) => w.orderId !== orderId).map((w) => (
        <Alert key={w.orderId} severity="warning" data-testid="pack-carried-warning" sx={{ mb: 1, py: 0.25, fontSize: 12 }}
          onClose={onDismissCarriedWarning ? () => onDismissCarriedWarning(w.orderId) : undefined}>
          Order {w.orderRef}: {w.message} Reprint or check it from Packed orders.
        </Alert>
      ))}
      {/* 1337 (B): per-unit progression in the main column — visible at every breakpoint, no drawer needed. */}
      {checkState === 'ready' && <PackUnitProgress lines={currentResult.line_items} latest={latestUnit} hideThumbnails={shortLandscape} />}
      {custodyRequired && <Alert severity="warning" sx={{ mb: 2 }}>
        Confirm that you physically have this order's items before continuing.
        <Button disabled={sessionBusy || !onAcknowledgeCustody} onClick={async () => {
          if (!onAcknowledgeCustody) return;
          setSessionBusy(true);
          const epoch = recoveryEpochRef.current;
          try {
            const session = await onAcknowledgeCustody(); setCurrentResult((r) => ({ ...r, pack_session: session }));
            if (epoch === recoveryEpochRef.current) setRecoveryRequired(false);
          }
          catch (err) { showPackFailure(err); } finally { setSessionBusy(false); }
        }}>I have the items</Button>
      </Alert>}
      {currentResult.decision_only && <Alert severity="warning" sx={{ mb: 2 }}>
        Owner decision required — this session does not authorize packing.
        {currentResult.line_items.map((line) => <Button key={line.lasyncro_line_item_id}
          disabled={custodyRequired || recoveryRequired || sessionBusy || !onRequestDecision}
          onClick={async () => {
            if (!onRequestDecision) return;
            setSessionBusy(true);
            try { await onRequestDecision(line.lasyncro_line_item_id); setDecisionNotice('Decision requested. An owner resolves it in Problem Center. Refresh after the decision.'); }
            catch (err) { showPackFailure(err); } finally { setSessionBusy(false); }
          }}>Request decision: {line.product_title}</Button>)}
      </Alert>}
      {decisionNotice && <Alert severity="info" sx={{ mb: 2 }}>{decisionNotice}</Alert>}
      {/* SCAN ERROR */}
      {scanError && (
        <Alert severity="error" sx={{ mb: 2, py: 0.5, fontSize: 13 }}>
          {scanError}
        </Alert>
      )}

      {/* SCAN INPUT — one scanner: LSU- (exact) or product barcode (generic) */}
      {/* One surface per panel: the scanner sits directly on the task panel (no nested bordered box). */}
      <Box data-testid="pack-scan-zone" sx={{ flex: 'none', '& > .MuiTypography-caption, & > .MuiTypography-overline': { textAlign: 'center' } }}>
        {!packComplete && activePackage !== null && !shortLandscape && (
          <Typography variant="overline" data-testid="pack-active-package"
            sx={{ display: 'block', color: 'var(--accent-text)', lineHeight: 1.4, mb: 0.75 }}>
            Scanning into Package {activePackage}
          </Typography>
        )}
        <ScanInput hint={scanHint} onSubmit={handleScan} loading={scanLoading}
          disabled={!online || contentsOpen || problemDialogOpen || manualOpen || backNavDialogOpen || (packComplete ? !nextScanReady : contentsBlocked) || sessionBusy || scanLoading || labelState === 'requesting'} />
        {!packComplete && !contentsBlocked && (lsuOutstanding > 0 || genericOutstanding > 0) && (
          <Typography variant="caption" color="text.secondary" data-testid="pack-requirement"
            sx={{ display: 'block', mt: 1, [SHORT_HEIGHT]: { display: 'none' } }}>
            To verify:
            {lsuOutstanding > 0 && ` ${lsuOutstanding} unit ${lsuOutstanding === 1 ? 'label' : 'labels'} (LSU)`}
            {lsuOutstanding > 0 && genericOutstanding > 0 && ' ·'}
            {genericOutstanding > 0 && ` ${genericOutstanding} by product barcode`}
          </Typography>
        )}
        {scanNotice && !scanError && (
          <Typography variant="caption" color="success.main" sx={{ display: 'block', mt: 0.5 }}>
            {scanNotice}
          </Typography>
        )}
        {!shortLandscape && scanControls}
      </Box>
      {!desktop && packages}
      {/* Refresh / Release are recovery tools, not part of the normal scan flow: shown only while Pack is blocked
          (lost response, custody, decision, problem cycle, registration check). Handlers and endpoints unchanged. */}
      {contentsBlocked && (
      <Box data-testid="pack-order-actions" sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', justifyContent: 'center', '& button': { color: 'var(--ink-3)', textTransform: 'none', fontSize: 13 } }}>
        {onRefreshOrder && <Button size="small" disabled={sessionBusy || scanLoading} onClick={async () => {
          setSessionBusy(true);
          const epoch = recoveryEpochRef.current;
          try {
            const next = await onRefreshOrder(); setCurrentResult(next);
            reconcileMissedInvoice(next.invoice_printed === true,
              next.line_items.some((li) => (li.packed_quantity ?? 0) > 0 || li.pack_scanned));
            if (epoch === recoveryEpochRef.current) { setRecoveryRequired(false); setScanError(null); }
          }
          catch (err) {
            if (packErrorCode(err) === 'PACK_ORDER_ALREADY_PACKED') {
              // Server truth: this order is packed. Keep its identity on screen, never run the label request from
              // here (finishStartedRef), and expose invoice recovery explicitly.
              finishStartedRef.current = true;
              setPackedOnServer(true);
              setPackComplete(true);
              reconcileMissedInvoice(false, true);
            }
            showPackFailure(err);
          } finally { setSessionBusy(false); }
        }}>Refresh order</Button>}
        {onRelease && <Button size="small" disabled={sessionBusy || scanLoading || packComplete} onClick={async () => {
          setSessionBusy(true);
          try { await onRelease(); onComplete(); } catch (err) { showPackFailure(err); } finally { setSessionBusy(false); }
        }}>Release order</Button>}
      </Box>
      )}

      {checkState === 'failed' && <Button onClick={() => void refreshRegistration()}>Check registration</Button>}
      {checkState === 'ready' && recovery?.cycle_state === 'open' && recovery.reports.map((r, i) =>
        <Box key={r.source_exception_id + '/' + i}>
          {r.lasyncro_unit_id} {r.registration_state === 'registered' && ' · Item registered in ' + r.receipt?.problem_bin_location}
          {r.registration_state === 'registration_resolved' && ' · Item disposition recorded'}
          {r.registration_state === 'evidence_conflict' && ' · Registration could not be verified'}
          {r.registration_state === 'not_registered' && <Button onClick={() => continueRegistration(r)}
            disabled={!!submitted.current && submitted.current.lasyncro_unit_id !== r.lasyncro_unit_id}>Continue registration</Button>}
        </Box>)}
      {cycleOpen && !packComplete && (
        <Alert severity="warning" sx={{ mb: 1 }}>
          This order needs resolution in Problem Center before Pack can finish. Continue with other orders;
          after resolution, reopen it here and scan the items again as shown.
        </Alert>
      )}

    </ExecutionSessionShell>
  );
}
