// apps/backend/src/api/orders/orders.routes.ts
import { Router } from 'express';
import * as ordersController from './orders.controller.js';
import { httpGetDailyOperationalBrief } from './orders.decision.controller.js';
import { httpGetPriorityStack } from './orders.priority.controller.js';
import { httpGetOperationalControl }
  from './orders.operational-control.controller.js';
import { authenticateToken } from '@lasyncro/backend-core/middleware/auth.middleware.js';
import { requireCapability } from '../../middleware/require-entitlement.middleware.js';
import { requireAction } from '../../middleware/require-action.middleware.js';
import { httpGetOperationalPressure }
  from './orders.operational-pressure.controller.js';
import { httpGetConstrainedOrders }
  from './orders.constrained.controller.js';
import { httpGetAddressResolutionOrders }
  from './orders.address-resolution.controller.js';
import { httpGetFulfilledOrders }
  from './orders.fulfilled.controller.js';
import { httpGetOutboundOrders, httpGetOutboundOrder }
  from './orders.outbound.controller.js';
import { httpGetOrderDecision }
  from './orders.decision-by-order.controller.js';
import { httpExecuteOrderDecision }
  from './orders.execute.controller.js';
import { httpUpdateShippingAddress }
  from './orders.shipping-address.controller.js';

const router = Router();

/**
 * @route   GET /api/v1/orders
 * @desc    Get a list of all orders.
 * @access  Private
 */
router.get(
  '/',
  authenticateToken,
  ordersController.httpGetAllOrders
);

/**
 * Operational Control Snapshot
 */
router.get(
  '/operational-control',
  authenticateToken,
  httpGetOperationalControl
);

/**
 * Operational Pressure (v0 contract)
 */
router.get(
  '/operational-pressure',
  authenticateToken,
  httpGetOperationalPressure
);

/**
 * Decision Engine Snapshots
 * -------------------------
 * These endpoints require authenticated tenant context because
 * controllers rely on req.user.shopId for strict tenant isolation.
 *
 * Missing authenticateToken would result in:
 * - req.user undefined
 * - 401 responses from controllers
 * - frontend refresh/login loops
 */
router.get(
  '/decision/operational-brief',
  authenticateToken,
  httpGetDailyOperationalBrief
);

router.get(
  '/decision/priority-stack',
  authenticateToken,
  httpGetPriorityStack
);

/**
 * FULFILLMENT QUEUE ENDPOINTS
 * ---------------------------
 * Power the Fulfillment Queue UI control surface.
 * All routes authenticated + tenant-scoped.
 */

/**
 * @route   GET /api/v1/orders/constrained
 * @desc    Paginated list of constrained orders grouped by type.
 * @access  Private
 */
router.get(
  '/constrained',
  authenticateToken,
  httpGetConstrainedOrders
);

/**
 * @route   GET /api/v1/orders/address-resolution
 * @desc    Unelected Address Resolution Session membership: every order with an
 *          active customer/incomplete_address constraint.
 * @access  Private
 *
 * MUST stay above the '/:id' routes at the bottom of this file. Express matches
 * in registration order, so registering it later would let the generic
 * order-id route consume "address-resolution" as an order id.
 *
 * Deliberately NOT a variant of '/constrained': that endpoint elects one
 * constraint per order for Flow's mutually exclusive buckets, which hides
 * orders whose address block loses the election. See the controller header.
 */
router.get(
  '/address-resolution',
  authenticateToken,
  httpGetAddressResolutionOrders
);

/**
 * @route   GET /api/v1/orders/fulfilled
 * @desc    Shipped orders ledger for the Outbound tab.
 * @access  Private
 */
router.get(
  '/fulfilled',
  authenticateToken,
  httpGetFulfilledOrders
);

/**
 * @route   GET /api/v1/orders/outbound
 * @desc    Canonical Outbound read model: packed, partially dispatched and dispatched orders
 *          (order_warehouse_status), period-scoped summary, server-owned
 *          state/search filtering, sorting and pagination.
 * @access  Private
 *
 * MUST stay above the '/:id' routes at the bottom of this file, otherwise the
 * generic order-id route consumes "outbound" as an order id. Deliberately not
 * a variant of '/fulfilled' (commercial fulfillment). See the controller header.
 */
router.get(
  '/outbound',
  authenticateToken,
  httpGetOutboundOrders
);
router.get('/outbound/:orderId', authenticateToken, httpGetOutboundOrder);

/**
 * @route   POST /api/v1/orders/:orderId/execute
 * @desc    Queue execution of recommended decision action for an order.
 * @access  Private — orders.core (Core+), then orders:execute (owner/admin).
 *          GH-1223: commercial gate runs BEFORE the role gate; the controller
 *          additionally admits only user-executable action types.
 */
router.post(
  '/:orderId/execute',
  authenticateToken,
  requireCapability('orders.core'),
  requireAction('orders:execute'),
  httpExecuteOrderDecision
);

/**
 * @route   PATCH /api/v1/orders/:orderId/shipping-address
 * @desc    Correct an order's shipping address — primary in-app
 *          resolution path for customer/incomplete_address blocks
 *          (OF-08, 2026-07-02). See controller header for why this is
 *          a direct write, not a domain event.
 * @access  Private — orders.core (Core+), then orders:shipping-address:write
 *          (owner/admin). GH-1223: commercial gate runs BEFORE the role gate.
 */
router.patch(
  '/:orderId/shipping-address',
  authenticateToken,
  requireCapability('orders.core'),
  requireAction('orders:shipping-address:write'),
  httpUpdateShippingAddress
);

/**
 * @route   GET /api/v1/orders/:orderId/decision
 * @desc    Current decision state for a single order.
 * @access  Private
 */
router.get(
  '/:orderId/decision',
  authenticateToken,
  httpGetOrderDecision
);

/**
 * @route   GET /api/v1/orders/:id/profitability
 * @desc    Get profitability metrics for a single order.
 * @access  Private
 */
router.get(
  '/:id/profitability',
  authenticateToken,
  requireAction('finances:sensitive:read'),
  ordersController.httpGetOrderProfitability
);

/**
 * @route   GET /api/v1/orders/:id
 * @desc    Get consolidated details for a single order.
 * @access  Private
 */
router.get(
  '/:id',
  authenticateToken,
  ordersController.httpGetOrderDetails
);

export default router;
