import { httpRecountOperationOutcome, httpResolveRecountOperation } from './inventoryRecount.controller.js';
import { httpInspectPhysicalPresence, httpPhysicalPresenceOutcome, httpWritePhysicalPresence } from './problemBinPhysicalPresence.controller.js';
import { requireProblemCenterRoute, httpProblemCenterAccess, httpProblemCenterMembers, httpChangeProblemCenterAccess, httpSettleExact, httpRegistrationOutcome, httpResolveRegistrationSettlementOutcome, httpResolveLegacySettlementOutcome, httpResolveRegistrationOutcome } from './problemBinRegistration.controller.js';
import { httpPreviewFreeStow, httpMoveFreeStow, httpFreeStowOutcome, httpResolveFreeStowOutcome } from './freeStow.controller.js';
import { httpGetScanInfo } from './scanInfo.controller.js';
import { httpGetShippingRules, httpPutShippingRules, httpRecordParcelMeasurement, httpGetLabelDocument, httpAssociateExternalLabel, httpGetShopifyShippingPermission } from './shipping.controller.js';
// apps/backend/src/api/wms/wms.routes.ts
import { Router } from 'express';
import { authenticateToken } from '@lasyncro/backend-core/middleware/auth.middleware.js';
import { requireFt2 } from '../../middleware/require-ft2.middleware.js';
import { requireWorkSeat, orderInBody, orderInPath, ordersHandedOver, ordersInBody, stowTaskInPath } from '../../middleware/require-work-seat.middleware.js';
import { requireAction } from '../../middleware/require-action.middleware.js';
import { requireReceiveJobOwnerFromLine } from '../../middleware/require-receive-job-owner.middleware.js';
import { requireCapability } from '../../middleware/require-entitlement.middleware.js';
import {
  httpGetBatches,
  httpGetBatchLineItems,
  httpReleaseBatch,
  httpCancelBatch,
  httpClaimBatch,
  httpAssignPickBatch,
  httpAcknowledgePickCustody,
  httpGetPickSession,
  httpCompletePick,
  httpReportPickException,
  httpReviewUnconfirmedPickScan,
  httpResolveBarcode,
  httpConfirmPickScan,
  httpVerifyPickLocation,
  httpClaimPack,
  httpGetBatchOrders,
  httpGetReadyToPack,
  httpConfirmPackScan,
  httpCompletePack,
  httpGetProblemCenterExceptions,
  httpRetiredPickExceptionResolve,
  httpConfirmShipment,
  httpGetStowTasks,
  httpClaimStowTask,
  httpConfirmStow,
  httpQuarantineStow,
  httpReleaseProblemBinUnit,
  httpWriteOffProblemBinUnit,
  httpListProblemSolvers,
  httpGrantProblemSolver,
  httpRevokeProblemSolver,
  httpGetProblemBinStatus,
  httpResolveProblemBin,
  httpGetProblemBinOperationOutcome, httpResolveQuarantineOutcome,
  httpGetStowTaskPlacements,
  httpAssignStowTask,
  httpAssignStowLocation,
  httpGetPackingSlipUrl,
  httpGetOrderInvoice,
  httpResolveLocation,
  httpGetOrderPool,
  httpScanResolve,
  httpCreateProblemTask,
  httpGetProblemTasks,
  httpFindReplacementForTask,
  httpStartPackShortageRecovery,
  httpReportStowException,
  httpGetWmsSettings,
  httpUpsertCarrierSettings,
  httpGetCarrierSettings,
  httpDeleteCarrierSettings,
  httpGenerateShippingLabel,
  httpGetLabelPurchaseStatus,
  httpResolveLabelPurchase,
  httpResolveShopifyWriteback,
  httpReconcileLabelPurchase,
  httpGetUnitLabels,
  httpIssueUnitLabels, httpGetIssuedUnitLabels, httpListPendingUnitLabels, httpGetUnitLabelStock, httpGetUnitLabelHistory, httpGetIssuedUnitLabelsPdf,
  httpAcknowledgeUnitLabelsPrinted,
  httpPrintReceiveLineProductCode,
  httpConfirmReceiveLineProductCode,
  httpGetUnitLabelCoverage,
  httpResolveProblemTask,
  httpResolvePackExceptionCycle,
  httpDiscoverPackReplacement,
  httpDiscoverReplacementContexts,
  httpAcquirePackReplacement,
  httpRecoverCancelledPackOutbound,
  httpRegisterPackOutboundProblemBin,
  httpPatchWmsSettings,
  httpSetOrderPriority,
  httpRaisePackDecision,
  httpGetPackDecision,
  httpResolvePackDecision,
  httpListPackDecisions,
  httpPackFreeScan,
  httpPackRegistrationRecovery,
  httpOpenPackOrder,
  httpTakeOverPackOrder,
  httpOpenNextPackParcel,
  httpSetPackParcelPackaging,
  httpAuthorizePackTakeover,
  httpAcknowledgePackCustody,
  httpReleasePackOrder,
  httpGetPackQueue,
  httpBulkGenerateShippingLabels,
  httpGetLiveActivity,
  httpGetOrdersLiveActivity,
  httpGetRecoverableShortages,
} from './wms.controller.js';
import { httpGetPackedHandoffQueue, httpConfirmParcelHandover, httpGetShippingProblems } from './wms.handoff.controller.js';
import {
  httpGetPickAnalytics,
  httpGetLiveCapacity,
  httpGetOperatorPerformance,
  httpGetPipelineVelocity,
  httpGetExceptionIntelligence,
  httpGetCostStory,
  httpGetActivityStream,
  httpGetDisplayData,
  httpDisplayHeartbeat,
  httpCreateDisplayToken,
  httpListDisplayTokens,
  httpPatchDisplayToken,
  httpRotateDisplayToken,
  httpRevokeDisplayToken,
} from './wms.analytics.controller.js';
import { 
  httpListPrinters, 
  httpCreatePrinter, 
  httpUpdatePrinter, 
  httpDeletePrinter, 
  httpGetDefaultPrinter 
} from './printers.controller.js';
import {
  httpCreateCarrierWebhookToken,
  httpGetCarrierWebhookToken,
  httpRotateCarrierWebhookToken,
  httpRevokeCarrierWebhookToken,
  httpSetCarrierWebhookSecret,
} from './carrierWebhookToken.controller.js';
import {
  httpCreatePackagingProfile,
  httpListPackagingProfiles,
  httpUpdatePackagingProfile,
} from './packagingProfiles.controller.js';
import {
  httpListSenderAddresses,
  httpCreateSenderAddress,
  httpUpdateSenderAddress,
  httpDeleteSenderAddress,
} from './senderAddress.controller.js';
import {
  httpCreateRecountTask,
  httpClaimRecountTask,
  httpReassignRecountTask,
  httpGetRecountLines,
  httpGetRecountReviewLines,
  httpCountReconciliationReview,
  httpCheckRecountShopifyQuantity,
  httpRecordRecountLine,
  httpCloseRecountTask,
  httpReviewRecountLine,
  httpCommitRecountTask,
  httpListRecountTasks,
  httpSkipRecountLine,
  httpCreateRecountFinding,
  httpListRecountFindings,
  httpPreviewSuggestedBins,
  httpAddOpeningInventoryLine,
  httpRemoveOpeningInventoryLine,
  httpCompleteOpeningInventoryBin,
  httpRecordOpeningIdentityScan,
  httpSealOpeningIdentityCapture,
  httpGetOpeningInventoryCatalogue,
} from './inventoryRecount.controller.js';
import {
  httpGetOpeningInventoryProgress,
  httpApproveOpeningInventoryCutover,
  httpCreateOpeningInventorySupplement,
  httpStartOpeningInventoryReconciliation,
} from './openingInventoryCutover.controller.js';

/**
 * WMS ROUTES (WM-03)
 * -------------------
 * All routes require FT2 lifecycle and authenticated user.
 *
 * Role guards (temporary until WM-19 entitlements sprint):
 * - batch/release — owner, admin only
 * - barcode/resolve — all roles (operator needs this)
 * - pick/scan — operator, owner, admin
 */

// WMS routes — all gated at Core tier minimum (MON-03).
// Tier enforcement: authenticateToken → requireFt2 → requireCapability → requireAction
// Seat limit is the natural Scale differentiator — no Scale-only routes needed.
const router = Router();
router.get('/scan-info', authenticateToken, requireFt2,
  requireCapability('warehouse.free_scan'), requireAction('wms:read'), httpGetScanInfo);
router.get(
  '/batches',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:read'),
  httpGetBatches
);
router.get(
  '/batch/:batchId/line-items',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:read'),
  httpGetBatchLineItems
);
router.post(
  '/batch/release',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:batch:release'),
  httpReleaseBatch
);
router.post(
  '/batch/:batchId/cancel',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:batch:release'),
  httpCancelBatch
);

router.post(
  '/batch/:batchId/claim',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:batch:claim'),
  httpClaimBatch
);

// SF-PICK-ASSIGN-01 — owner/admin Pick assignment and idle recovery
// (wms:pick:assign is LOCKED). The assignee's own eligibility is validated in
// the service, since middleware only sees the requesting user.
router.patch(
  '/batch/:batchId/assignment',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:pick:assign'),
  httpAssignPickBatch
);

// SF-PICK-ASSIGN-01 C003 — read-only resume of the caller's own Pick session
// (current generation). Never claims or takes over.
router.get(
  '/batch/:batchId/pick-session',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:pick:scan'),
  httpGetPickSession
);

// SF-PICK-ASSIGN-01 — replacement operator acknowledges physical custody of
// already-picked items after a takeover. Same authority as a Pick scan.
router.post(
  '/batch/:batchId/custody-ack',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:pick:scan'),
  httpAcknowledgePickCustody
);

router.post(
  '/batch/:batchId/pick-complete',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:pick:scan'),
  httpCompletePick
);
router.post(
  '/batch/:batchId/pack/claim',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:pack:scan'),
  httpClaimPack
);
router.post(
  '/batch/:batchId/pack/orders/:orderId/open',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:pack:scan'),
  httpOpenPackOrder
);
router.get('/batch/:batchId/pack/orders/:orderId/registration-recovery', authenticateToken, requireFt2,
  requireCapability('warehouse.operations'), requireAction('wms:pack:scan'), httpPackRegistrationRecovery);
// SF-PACK-B2-1-ORDER-SESSION (contract r6 §L2.11) — order-scoped Pack sessions.
// SF-SHIP-OPERATIONS-S1 — "New package" (deployment-gated; see packParcel.service.ts).
router.post(
  '/batch/:batchId/pack/orders/:orderId/parcels/next',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:pack:scan'),
  httpOpenNextPackParcel
);
// SF-SHIP-S2 (D03A) — optional packaging of the open parcel; same authority as scanning into it.
router.patch(
  '/batch/:batchId/pack/orders/:orderId/parcels/:parcelId/packaging',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:pack:scan'),
  httpSetPackParcelPackaging
);
// SF-SHIP-OPERATIONS-S1 (F3) — packaging profiles: read for operators, write for owner/admin.
router.get('/packaging-profiles', authenticateToken, requireFt2, requireCapability('warehouse.operations'),
  requireAction('wms:read'), httpListPackagingProfiles);
router.post('/packaging-profiles', authenticateToken, requireFt2, requireCapability('warehouse.operations'),
  requireAction('wms:settings:write'), httpCreatePackagingProfile);
router.patch('/packaging-profiles/:profileId', authenticateToken, requireFt2, requireCapability('warehouse.operations'),
  requireAction('wms:settings:write'), httpUpdatePackagingProfile);
router.post(
  '/batch/:batchId/pack/orders/:orderId/takeover',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:pack:scan'),
  httpTakeOverPackOrder
);
// OD-2 / OD-4: authorization only (never a transfer) — owner/admin, LOCKED.
router.patch(
  '/batch/:batchId/pack/orders/:orderId/takeover-authorization',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:pack:assign'),
  httpAuthorizePackTakeover
);
router.post(
  '/batch/:batchId/pack/orders/:orderId/custody-ack',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:pack:scan'),
  httpAcknowledgePackCustody
);
router.post(
  '/batch/:batchId/pack/orders/:orderId/release',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:pack:scan'),
  httpReleasePackOrder
);
router.get(
  '/pack/queue',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:pack:scan'),
  httpGetPackQueue
);
router.get(
  '/batch/:batchId/orders',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:read'),
  httpGetBatchOrders
);
router.get(
  '/batches/ready-to-pack',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:read'),
  httpGetReadyToPack
);

router.get(
  '/problem-center/pick-exceptions',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireProblemCenterRoute(),
  httpGetProblemCenterExceptions
);

// Free Stow has its own operation namespace; assigned Stow routes stay intact.
router.get('/free-stow/preview', authenticateToken, requireFt2, requireCapability('warehouse.operations'), requireAction('wms:stow:confirm'), httpPreviewFreeStow);
router.post('/free-stow/placements', authenticateToken, requireFt2, requireCapability('warehouse.operations'), requireAction('wms:stow:confirm'), httpMoveFreeStow);
router.get('/free-stow/operations/:operationId/outcome', authenticateToken, requireAction('wms:read'), httpFreeStowOutcome);
router.post('/free-stow/operations/:operationId/resolve-outcome', authenticateToken, requireAction('wms:read'), httpResolveFreeStowOutcome);

router.get(
  '/stow-tasks',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:read'),
  httpGetStowTasks
);
// STOW-UX-SCAN-RAIL-01 — read-only canonical placement trace for the active
// Stow session's current-bin activity panel.
router.get(
  '/stow-tasks/:taskId/placements',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:read'),
  httpGetStowTaskPlacements
);
router.post(
  '/pack/scan',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:pack:scan'),
  httpConfirmPackScan
);
router.post(
  '/pack/free-scan',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:pack:scan'),
  httpPackFreeScan
);
router.post(
  '/batch/:batchId/pack-complete',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:pack:scan'),
  httpCompletePack
);
router.post(
  '/batch/:batchId/exception',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:exception:report'),
  httpReportPickException
);
router.post(
  '/barcode/resolve',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:read'),
  httpResolveBarcode
);
router.post(
  '/pick/scan',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:pick:scan'),
  httpConfirmPickScan
);

// SF-PICK-LOCATION-TRUTH-01 — read-only confirmation that a scanned label is
// the allocation's pick bin. Same permission as the scan it precedes.
router.post(
  '/pick/location/verify',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:pick:scan'),
  httpVerifyPickLocation
);

// SF-PICK-ASSIGN-01 C010 (F2) — audited review of a historical web Pick scan
// that cannot be confirmed (no generation). No Pick effect.
router.post(
  '/pick/unconfirmed-scan-review',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:pick:scan'),
  httpReviewUnconfirmedPickScan
);
// GH-1238 / PC-SAFE-01 W4 — retired. This route closed a pick exception and
// its paired Problem Center task from a note alone. It now answers 410 and
// writes nothing; closure is POST /problem-center/:taskId/resolve
// (wms:problem:resolve). Authenticated so the retirement is not an
// unauthenticated probe surface.
router.post(
  '/problem-center/pick-exceptions/:exceptionId/resolve',
  authenticateToken,
  httpRetiredPickExceptionResolve
);

// Resolve a problem_center_tasks row (re_stow / discard / return / write_off)
//
// PC-TIER-GATE-01: starter, not core. cancellationUnwind.service.ts runs in
// the projection worker with no entitlement middleware, so it raises
// problem_center_tasks rows for any tenant whose batch release (starter) and
// pick scan (starter) are entitled. Gating resolution above the tier that
// generates the row strands the physical unit permanently — the reservation
// is already released and no stow task can ever be created to recover it.
// The recovery path this hands off to (/stow-tasks/:taskId/claim|confirm) is
// starter, so this is the only gate on the chain.
//
// Problem Center access (owner/admin, or an operator with a current grant)
// resolves ordinary incidents. The loss decisions discard / write_off are
// owner/admin only, enforced inside the resolution transaction (403
// ACTION_FORBIDDEN) — SF-INTEGRATION-RESOLUTION-AUTHORIZATION-IMPLEMENT-001.
router.post(
  '/problem-center/:taskId/resolve',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireProblemCenterRoute(),
  requireWorkSeat(),
  httpResolveProblemTask
);

// SF-PACK-EXCEPTION-RECOVERY-001 — Pack exception cycle Resolve → Confirm.
// The route admits exception-reporting roles; the service enforces the real
// authority (Problem Center grant, or management for reduced shipment and
// missing-stock accounting) under lock, inside the transaction.
router.post(
  '/problem-center/pack-orders/:orderId/resolve',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:exception:report'),
  requireWorkSeat(orderInPath),
  httpResolvePackExceptionCycle
);

// SF-S8-FIND-REPLACEMENT-001 — global Free Scan entry: resolve a scan to the
// operator's open Pick/Pack exception contexts. Read-only and Core+
// (warehouse.operations); the service re-checks Problem Center authority.
router.get(
  '/problem-center/replacement-contexts',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:exception:report'),
  httpDiscoverReplacementContexts
);

// SF-PACK-REPLACEMENT-RECOVERY-001 — replacement discovery (read-only) and
// acquisition for Pack exception recovery. Service enforces Problem Center
// authority, tenant scope, locks and exactly-once accounting.
router.get(
  '/problem-center/pack-orders/:orderId/lines/:lineId/replacement',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:exception:report'),
  httpDiscoverPackReplacement
);
router.post(
  '/problem-center/pack-orders/:orderId/lines/:lineId/replacement',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:exception:report'),
  requireWorkSeat(orderInPath),
  httpAcquirePackReplacement
);

// SF-PACK-CANCELLATION-CLOSURE-001 — diverted unit of a cancelled order.
// Service enforces authoritative cancellation, Problem Center authority
// (management for damaged), exact custody and exactly-once credit.
router.post(
  '/problem-center/pack-outbound/:registrationId/recover-cancelled',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:exception:report'),
  requireWorkSeat(),
  httpRecoverCancelledPackOutbound
);

// SF-PACK-UI-INTEGRATION-001 — Pack-accessible outbound Problem Bin
// registration (certified registration service; outbound custody only).
// confirm:false inspects (no write); confirm:true registers one exact LSU.
router.post(
  '/problem-bin/pack-outbound/register',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:exception:report'),
  httpRegisterPackOutboundProblemBin
);

router.get(
  '/outbound/handoff-queue',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:read'),
  httpGetPackedHandoffQueue
);

// SF-SHIP-S5.5: shipping problems (writeback recovery, Shopify mismatch, unmatched carrier pickup). Read-only.
router.get(
  '/problem-center/shipping',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:read'),
  httpGetShippingProblems
);

// SF-SHIP-S5 (D1): manual package handover — individual or bulk; same permission as order-level ship confirmation.
router.post(
  '/outbound/handover',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:ship:confirm'),
  requireWorkSeat(ordersHandedOver),
  httpConfirmParcelHandover
);

router.post(
  '/batch/:batchId/ship',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:ship:confirm'),
  requireWorkSeat(orderInBody),
  httpConfirmShipment
);
router.post(
  '/stow-tasks/:taskId/claim',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:stow:claim'),
  httpClaimStowTask
);
router.post(
  '/stow-tasks/:taskId/confirm',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:stow:confirm'),
  httpConfirmStow
);

// SF-PROBLEM-BIN Phase A — reporting a problem (wms:exception:report) never
// grants resolution (wms:problem:resolve, unchanged). Server flag default OFF.
router.get('/problem-center/access', authenticateToken, requireFt2, requireCapability('warehouse.free_scan'), httpProblemCenterAccess);
router.get('/problem-center/access/members', authenticateToken, requireFt2, requireCapability('warehouse.operations'), httpProblemCenterMembers);
router.post('/problem-center/access/:userId', authenticateToken, requireFt2, requireCapability('warehouse.operations'), httpChangeProblemCenterAccess);
router.delete('/problem-center/access/:userId', authenticateToken, requireFt2, requireCapability('warehouse.operations'), httpChangeProblemCenterAccess);
router.get('/problem-bin/physical-presence', authenticateToken, requireFt2, requireCapability('warehouse.operations'), requireAction('wms:exception:report'), httpInspectPhysicalPresence);
router.get('/problem-bin/physical-presence/:operationId/outcome', authenticateToken, requireFt2, requireCapability('warehouse.free_scan'), requireAction('wms:exception:report'), httpPhysicalPresenceOutcome);
router.post('/problem-bin/physical-presence', authenticateToken, requireFt2, requireCapability('warehouse.operations'), requireAction('wms:exception:report'), requireWorkSeat(), httpWritePhysicalPresence);
router.get('/problem-bin/:kind(registrations|registration-resolutions|resolution-operations)/:operationId/outcome', authenticateToken, requireFt2, requireCapability('warehouse.free_scan'), requireAction('wms:exception:report'), httpRegistrationOutcome);
router.post('/problem-bin/registration-resolutions/:operationId/resolve-outcome', authenticateToken, requireFt2, requireCapability('warehouse.free_scan'), requireAction('wms:exception:report'), httpResolveRegistrationSettlementOutcome);
router.post('/problem-bin/resolution-operations/:operationId/resolve-outcome', authenticateToken, requireFt2, requireCapability('warehouse.free_scan'), requireAction('wms:exception:report'), httpResolveLegacySettlementOutcome);
router.post('/problem-bin/registrations/:operationId/resolve-outcome', authenticateToken, requireFt2, requireCapability('warehouse.free_scan'), requireAction('wms:exception:report'), httpResolveRegistrationOutcome);
router.post('/problem-bin/registrations/:registrationId/:action(release|write-off)', authenticateToken, requireFt2, requireCapability('warehouse.operations'), requireProblemCenterRoute(), requireWorkSeat(), httpSettleExact);
router.get('/problem-bin/status', authenticateToken, requireFt2,
  requireCapability('warehouse.operations'), requireAction('wms:exception:report'), httpGetProblemBinStatus);
router.get('/problem-bin/resolve', authenticateToken, requireFt2,
  requireCapability('warehouse.operations'), requireAction('wms:exception:report'), httpResolveProblemBin);
// SCAN-ACT-01 RC-01 (#1328) — read-only outcome of the caller's own Free Scan
// quarantine; available regardless of the write flag.
router.get('/problem-bin/operations/:deviceEventId/outcome', authenticateToken, requireFt2,
  requireCapability('warehouse.free_scan'), requireAction('wms:exception:report'), httpGetProblemBinOperationOutcome);
router.post('/problem-bin/operations/:deviceEventId/resolve-outcome', authenticateToken, requireFt2,
  requireCapability('warehouse.free_scan'), requireAction('wms:exception:report'), httpResolveQuarantineOutcome);
// Stow adapter: task accounting with ordinary placement authorization.
router.post('/stow-tasks/:taskId/quarantine', authenticateToken, requireFt2,
  requireCapability('warehouse.operations'), requireAction('wms:stow:confirm'), requireWorkSeat(stowTaskInPath), httpQuarantineStow);

// SF-PROBLEM-BIN Phase B S2 — barcode-verified resolution. Release admits
// owner/admin and operators with a current Problem Center grant; write-off is
// owner/admin only, enforced in the service (403 ACTION_FORBIDDEN). Designation
// management keeps the LOCKED wms:problem:resolve boundary (owner/admin).
router.post('/problem-bin/incidents/:taskId/release', authenticateToken, requireFt2,
  requireCapability('warehouse.operations'), requireProblemCenterRoute(), requireWorkSeat(), httpReleaseProblemBinUnit);
router.post('/problem-bin/incidents/:taskId/write-off', authenticateToken, requireFt2,
  requireCapability('warehouse.operations'), requireProblemCenterRoute(), requireWorkSeat(), httpWriteOffProblemBinUnit);
router.get('/problem-solvers', authenticateToken, requireFt2,
  requireCapability('warehouse.operations'), requireAction('wms:problem:resolve'), httpListProblemSolvers);
router.post('/problem-solvers', authenticateToken, requireFt2,
  requireCapability('warehouse.operations'), requireAction('wms:problem:resolve'), httpGrantProblemSolver);
router.delete('/problem-solvers/:userId', authenticateToken, requireFt2,
  requireCapability('warehouse.operations'), requireAction('wms:problem:resolve'), httpRevokeProblemSolver);

router.patch(
  '/stow-tasks/:taskId/assignment',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:stow:assign'),
  httpAssignStowTask
);

router.patch(
  '/stow-tasks/:taskId/location',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:stow:location'),
  requireWorkSeat(stowTaskInPath),
  httpAssignStowLocation
);

router.get(
  '/orders/:orderId/packing-slip',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:read'),
  httpGetPackingSlipUrl
);

router.get(
  '/orders/:orderId/invoice',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:read'),
  httpGetOrderInvoice
);

router.post(
  '/orders/:orderId/priority',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:batch:release'),
  httpSetOrderPriority
);

router.post(
  '/location/resolve',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:read'),
  httpResolveLocation
);

router.get(
  '/order-pool',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:read'),
  httpGetOrderPool
);

router.post(
  '/scan/resolve',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:read'),
  httpScanResolve
);

router.post(
  '/problem-center',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.problem_center'),
  requireAction('wms:exception:report'),
  httpCreateProblemTask
);

// PC-TIER-GATE-01: starter. A tenant must be able to SEE work the system
// generated on its behalf. Resolving a task it cannot list is an API-only
// fix — the merchant surface stays broken. Discretionary creation
// (POST /problem-center) and the replacement finder keep
// warehouse.problem_center. Pick exceptions, shown on the order, follow
// Operations since PLAN-ACCESS-01 B3.
router.get(
  '/problem-center',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireProblemCenterRoute(),
  httpGetProblemTasks
);

router.post(
  '/problem-center/:taskId/start-shortage-recovery',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:exception:report'),
  requireWorkSeat(),
  httpStartPackShortageRecovery
);

router.get(
  '/problem-center/:taskId/replacement',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.problem_center'),
  requireProblemCenterRoute(),
  httpFindReplacementForTask
);

router.post(
  '/stow-tasks/:taskId/exception',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:exception:report'),
  requireWorkSeat(stowTaskInPath),
  httpReportStowException
);

router.patch(
  '/settings',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:settings:write'),
  httpPatchWmsSettings
);

router.get(
  '/settings',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:read'),
  httpGetWmsSettings
);

/**
 * @route   GET /api/v1/wms/analytics
 * @desc    Pick analytics — accuracy, velocity, error rate by SKU, batch times
 * @access  Private — FT2, warehouse.analytics, wms:analytics:read (owner/admin, GH-1222)
 */
router.get(
  '/analytics',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.analytics'),
  requireAction('wms:analytics:read'),
  httpGetPickAnalytics
);

router.get(
  '/analytics/live',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.analytics'),
  requireAction('wms:analytics:read'),
  httpGetLiveCapacity
);

router.get(
  '/analytics/operators',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.analytics'),
  requireAction('wms:analytics:read'),
  httpGetOperatorPerformance
);

router.get(
  '/analytics/pipeline',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.analytics'),
  requireAction('wms:analytics:read'),
  httpGetPipelineVelocity
);

router.get(
  '/analytics/exceptions',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.analytics'),
  requireAction('wms:analytics:read'),
  httpGetExceptionIntelligence
);

router.get(
  '/analytics/cost',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.analytics'),
  requireAction('wms:analytics:read'),
  httpGetCostStory
);

router.get(
  '/analytics/activity-stream',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.analytics'),
  requireAction('wms:analytics:read'),
  httpGetActivityStream
);

router.get('/analytics/display', httpGetDisplayData);
router.post('/analytics/display/heartbeat', httpDisplayHeartbeat);

router.post(
  '/analytics/display-tokens',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.analytics'),
  requireAction('wms:analytics:display:write'),
  httpCreateDisplayToken
);
router.get(
  '/analytics/display-tokens',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.analytics'),
  requireAction('wms:analytics:read'),
  httpListDisplayTokens
);
router.patch(
  '/analytics/display-tokens/:id',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.analytics'),
  requireAction('wms:analytics:display:write'),
  httpPatchDisplayToken
);
router.post(
  '/analytics/display-tokens/:id/rotate',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.analytics'),
  requireAction('wms:analytics:display:write'),
  httpRotateDisplayToken
);
router.delete(
  '/analytics/display-tokens/:id',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.analytics'),
  requireAction('wms:analytics:display:write'),
  httpRevokeDisplayToken
);

// ─── PACK DECISION REQUESTS ───────────────────────────────────────────────────
// Operator raises blocking decision → owner resolves → packer proceeds.
router.post(
  '/pack/decision-request',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:pack:scan'),
  httpRaisePackDecision
);
router.get(
  '/pack/decision-request/:requestId',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:read'),
  httpGetPackDecision
);
router.post(
  '/pack/decision-request/:requestId/resolve',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:batch:release'),
  // wms:batch:release is the existing owner-only action gate
  httpResolvePackDecision
);

router.get(
  '/pack/decision-requests',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:batch:release'),
  httpListPackDecisions
);
router.put(
  '/carrier-settings',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:batch:release'),
  httpUpsertCarrierSettings
);
router.get(
  '/carrier-settings',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:read'),
  httpGetCarrierSettings
);
router.delete(
  '/carrier-settings/:carrierCode',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:batch:release'),
  httpDeleteCarrierSettings
);
router.post(
  '/orders/:orderId/generate-label',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:pack:scan'),
  requireWorkSeat(orderInPath),
  httpGenerateShippingLabel
);
// SF-SHIP-S3-LABEL-INTELLIGENCE-001: merchant label rules (owner/admin edit), actual parcel measurements (Pack
// operators) and the stored label document for printing / reprinting. None of these buys a label.
router.get(
  '/shipping-rules',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:read'),
  httpGetShippingRules
);
router.get(
  '/shopify-shipping/permission',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:batch:release'),
  httpGetShopifyShippingPermission
);
router.put(
  '/shipping-rules',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:batch:release'),
  httpPutShippingRules
);
router.post(
  '/orders/:orderId/parcels/:parcelId/measurement',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:pack:scan'),
  requireWorkSeat(orderInPath),
  httpRecordParcelMeasurement
);
router.get(
  '/orders/:orderId/labels/:shipmentTrackingId/document',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:read'),
  httpGetLabelDocument
);
// SF-PACK-B2-1-LABEL-SAFETY (0236): purchase-attempt status (read) and owner/admin manual reconciliation.
router.get(
  '/orders/:orderId/label-purchase',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:read'),
  httpGetLabelPurchaseStatus
);
// SAFE-CUTOVER-009: purchase-free reconciliation — carrier lookups only, never a purchase.
router.post(
  '/orders/:orderId/label-purchase/reconcile',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:pack:scan'),
  requireWorkSeat(orderInPath),
  httpReconcileLabelPurchase
);
// SF-SHIP-S4: attach an externally generated label to one closed package (owner/admin, same boundary as resolution).
router.post(
  '/orders/:orderId/parcels/:parcelId/external-label',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:label:reconcile'),
  httpAssociateExternalLabel
);
router.post(
  '/orders/:orderId/label-purchase/:attemptId/resolve',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:label:reconcile'),
  httpResolveLabelPurchase
);
// SF-PACK-B2-1 H1: resolve an uncertain Shopify fulfillment writeback (evidence reconcile | audited acknowledge).
router.post(
  '/orders/:orderId/shopify-writeback/:attemptId/resolve',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:writeback:resolve'),
  httpResolveShopifyWriteback
);
router.post('/unit-label-issuances', authenticateToken, requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('receive-job:inspect'),
  requireWorkSeat(),
  httpIssueUnitLabels);
router.get('/unit-label-issuances/pending', authenticateToken, requireFt2,
  requireCapability('warehouse.operations'), requireAction('wms:read'), httpListPendingUnitLabels);
router.get('/unit-label-issuances/stock', authenticateToken, requireFt2,
  requireCapability('warehouse.operations'), requireAction('wms:read'), httpGetUnitLabelStock);
router.get('/unit-label-issuances/history', authenticateToken, requireFt2,
  requireCapability('warehouse.operations'), requireAction('wms:read'), httpGetUnitLabelHistory);
router.get('/unit-label-issuances/:operationId', authenticateToken, requireFt2,
  requireCapability('warehouse.operations'), requireAction('wms:read'), httpGetIssuedUnitLabels);
router.get('/unit-label-issuances/:operationId/pdf', authenticateToken, requireFt2,
  requireCapability('warehouse.operations'), requireAction('wms:read'), httpGetIssuedUnitLabelsPdf);
router.get(
  '/receive-job-lines/:lineId/unit-labels',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:read'),
  httpGetUnitLabels
);
// GH-1085 — explicit operator acknowledgement that this line's LSU- labels
// were printed and attached. Mutating sibling of the GET PDF route above; the
// GET must never record acknowledgement.
router.post(
  '/receive-job-lines/:lineId/unit-labels/printed',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('receive-job:inspect'),
  requireReceiveJobOwnerFromLine,
  httpAcknowledgeUnitLabelsPrinted
);
// GH-1396 — product code for barcode-less stock: print it, then confirm it is in place.
router.post('/receive-job-lines/:lineId/product-code/labels', authenticateToken, requireFt2,
  requireCapability('warehouse.operations'), requireAction('receive-job:inspect'),
  requireReceiveJobOwnerFromLine, httpPrintReceiveLineProductCode);
router.post('/receive-job-lines/:lineId/product-code/confirmed', authenticateToken, requireFt2,
  requireCapability('warehouse.operations'), requireAction('receive-job:inspect'),
  requireReceiveJobOwnerFromLine, httpConfirmReceiveLineProductCode);
router.get(
  '/coverage',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:read'),
  httpGetUnitLabelCoverage
);

router.get(
  '/printers', 
  authenticateToken, 
  requireFt2, 
  requireCapability('warehouse.operations'),
  requireAction('wms:read'), 
  httpListPrinters
);

router.post(
  '/printers', 
  authenticateToken, 
  requireFt2, 
  requireCapability('warehouse.operations'),
  requireAction('wms:settings:write'), 
  httpCreatePrinter
);

router.patch(
  '/printers/:printerId', 
  authenticateToken, 
  requireFt2, 
  requireCapability('warehouse.operations'),
  requireAction('wms:settings:write'), 
  httpUpdatePrinter
);

router.delete(
  '/printers/:printerId', 
  authenticateToken, 
  requireFt2, 
  requireCapability('warehouse.operations'),
  requireAction('wms:settings:write'), 
  httpDeletePrinter
);

router.get(
  '/printers/default/:role', 
  authenticateToken, 
  requireFt2, 
  requireCapability('warehouse.operations'),
  requireAction('wms:read'), 
  httpGetDefaultPrinter
);

// PLAN-ACCESS-01 B3: carrier updates belong to shipping, so they follow Operations, not analytics.
router.put(
  '/carrier-webhook-tokens',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:batch:release'),
  httpCreateCarrierWebhookToken
);
router.get(
  '/carrier-webhook-tokens',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:read'),
  httpGetCarrierWebhookToken
);
router.post(
  '/carrier-webhook-tokens/:id/rotate',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:batch:release'),
  httpRotateCarrierWebhookToken
);
router.delete(
  '/carrier-webhook-tokens/:id',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:batch:release'),
  httpRevokeCarrierWebhookToken
);
router.patch(
  '/carrier-settings/:carrierCode/webhook-secret',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:batch:release'),
  httpSetCarrierWebhookSecret
);

router.post(
  '/orders/bulk-generate-label',
  authenticateToken,
  requireFt2,
  requireCapability('warehouse.operations'),
  requireAction('wms:pack:scan'),
  requireWorkSeat(ordersInBody),
  httpBulkGenerateShippingLabels
);

router.get(
  '/sender-addresses',
  authenticateToken, requireFt2, requireCapability('warehouse.operations'), requireAction('wms:read'),
  httpListSenderAddresses
);
router.post(
  '/sender-addresses',
  authenticateToken, requireFt2, requireCapability('warehouse.operations'), requireAction('wms:batch:release'),
  httpCreateSenderAddress
);
router.patch(
  '/sender-addresses/:id',
  authenticateToken, requireFt2, requireCapability('warehouse.operations'), requireAction('wms:batch:release'),
  httpUpdateSenderAddress
);
router.delete(
  '/sender-addresses/:id',
  authenticateToken, requireFt2, requireCapability('warehouse.operations'), requireAction('wms:batch:release'),
  httpDeleteSenderAddress
);

// Same-actor evidence survives entitlement/action changes. Active membership is
// enforced by the service; these routes cannot execute counting mutations.
router.get('/recount-tasks/:taskId/operations/:operationId', authenticateToken, httpRecountOperationOutcome);
router.post('/recount-tasks/:taskId/operations/:operationId/resolve', authenticateToken, httpResolveRecountOperation);

// Inventory recount is Core inventory correctness, not an advanced analytics feature.
// P0-A3-4: the commercial half is the canonical `inventory.core` capability
// (module `products` + Core+), replacing the legacy raw tier gate.
// requireFt2 and the per-route requireAction RBAC are unchanged — commercial
// entitlement and role permission remain two separate, both-required axes.
router.post(
  '/recount-tasks',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:create'),
  httpCreateRecountTask
);

router.get(
  '/recount-tasks',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:read'),
  httpListRecountTasks
);

router.get(
  '/recount-tasks/preview',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:read'),
  httpPreviewSuggestedBins
);

router.get(
  '/recount-tasks/:taskId/lines',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:read'),
  httpGetRecountLines
);

// RC04-A — owner/admin review data. Same commercial gates; the review action
// keeps the operator line read (above) blind.
router.get(
  '/recount-tasks/:taskId/review-lines',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:review'),
  httpGetRecountReviewLines
);
// D6 — settling a stock review: count its bins; then compare an unsent correction with Shopify (read-only).
router.post(
  '/reconciliation-reviews/:conflictId/count',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:create'),
  requireWorkSeat(),
  httpCountReconciliationReview
);
router.post(
  '/recount-tasks/:taskId/lines/:lineId/shopify-check',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:review'),
  httpCheckRecountShopifyQuantity
);
router.get(
  '/recount-tasks/:taskId/findings',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:read'),
  httpListRecountFindings
);

router.post(
  '/recount-tasks/:taskId/findings',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:count'),
  httpCreateRecountFinding
);

router.post(
  '/recount-tasks/:taskId/claim',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:claim'),
  httpClaimRecountTask
);

// RECOUNT-CLAIM-ABANDONED-131: explicit owner/admin recovery for an
// abandoned claimed/counting task. requireAction enforces the ACTING user is
// owner/admin; the target operator's own eligibility is validated inside
// reassignRecountTask (service layer), since middleware can only check the
// requesting user, not an arbitrary target.
router.post(
  '/recount-tasks/:taskId/reassign',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:reassign'),
  httpReassignRecountTask
);

router.post(
  '/recount-tasks/:taskId/lines/:lineId/count',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:count'),
  httpRecordRecountLine
);

router.post(
  '/recount-tasks/:taskId/lines/:lineId/skip',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:count'),
  httpSkipRecountLine
);

router.post(
  '/recount-tasks/:taskId/close',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:count'),
  httpCloseRecountTask
);

// #1164: opening_inventory counting actions. Same recount count RBAC as
// /lines/:lineId/count; claimant ownership is enforced in the service.
router.post(
  '/recount-tasks/:taskId/opening-lines',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:count'),
  httpAddOpeningInventoryLine
);

// SF-L2.8 QTY-03: remove an unsaved opening selection (never a recorded count).
router.delete(
  '/recount-tasks/:taskId/opening-lines/:lineId',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:count'),
  httpRemoveOpeningInventoryLine
);

// L2.8: opening count catalogue. Same count RBAC; the service enforces
// opening purpose, countable status and claimant ownership.
router.get(
  '/recount-tasks/:taskId/opening-catalogue',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:count'),
  httpGetOpeningInventoryCatalogue
);

// GH-1372: identity capture for a labelled opening correction.
router.post(
  '/recount-tasks/:taskId/lines/:lineId/identity-scans',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:count'),
  httpRecordOpeningIdentityScan
);

router.post(
  '/recount-tasks/:taskId/lines/:lineId/identity-seal',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:count'),
  httpSealOpeningIdentityCapture
);

router.post(
  '/recount-tasks/:taskId/opening-complete',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:count'),
  httpCompleteOpeningInventoryBin
);

router.post(
  '/recount-tasks/:taskId/lines/:lineId/review',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:review'),
  httpReviewRecountLine
);

router.post(
  '/recount-tasks/:taskId/commit',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:commit'),
  httpCommitRecountTask
);

// 4b-2b GRILL-03: opening inventory cutover joins the recount family.
// Read uses recount read RBAC; approval uses recount commit RBAC. The
// service additionally re-checks active owner/admin membership, readiness
// and physical-truth acceptance.
router.get(
  '/opening-inventory/progress',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:read'),
  httpGetOpeningInventoryProgress
);

// GH-1156: merchant start of the shop-wide opening count. Uses recount
// create RBAC; the canonical start service owns the cohort and replay.
router.post(
  '/opening-inventory/start',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:create'),
  requireWorkSeat(),
  httpStartOpeningInventoryReconciliation
);

// GH-1372: merchant correction of an already-settled opening bin, or scope
// extension for a bin mapped after the cohort froze. Uses recount create RBAC;
// the service owns owner/admin authorization, the pre-sync boundary, in-flight
// refusals, tenancy and replay.
router.post(
  '/opening-inventory/supplements',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:create'),
  requireWorkSeat(),
  httpCreateOpeningInventorySupplement
);

router.post(
  '/opening-inventory/cutover',
  authenticateToken,
  requireFt2,
  requireCapability('inventory.core'),
  requireCapability('warehouse.operations'),
  requireAction('wms:recount:commit'),
  httpApproveOpeningInventoryCutover
);

router.get(
  '/live-activity',
  authenticateToken, requireFt2, requireCapability('overview.live_map'), requireAction('wms:read'),
  httpGetLiveActivity
);

router.get(
  /**
   * ORD-UX-01 — Orders live operational map.
   *
   * Deliberately a SEPARATE route rather than a second capability on
   * `/live-activity`: that route's overview.live_map ownership is asserted by
   * existing Overview contracts and must not be widened or weakened. This one
   * reuses the SAME controller (httpGetLiveActivity) — identical payload, no
   * duplicated controller or service logic — behind the Orders capability.
   *
   * The comment lives inside the registration on purpose: the route-contract
   * tests bound each registration by the blank line before the next
   * `router.` call, so an intervening top-level comment would silently merge
   * this route into the Overview route's asserted chunk.
   */
  '/orders-live-activity',
  authenticateToken, requireFt2, requireCapability('orders.live_map'), requireAction('wms:read'),
  httpGetOrdersLiveActivity
);

router.get(
  '/recoverable-shortages',
  authenticateToken, requireFt2, requireCapability('overview.live_map'), requireAction('wms:read'), requireProblemCenterRoute(),
  httpGetRecoverableShortages
);

export default router;
