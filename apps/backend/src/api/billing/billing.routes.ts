// apps/backend/src/api/billing/billing.routes.ts
//
// Billing routes (MON-08)
// -----------------------
// All routes require authentication. Access controlled via requireAction.
// Stripe webhook is registered separately in express.ts (no JWT auth).

import { Router } from 'express';
import { authenticateToken } from '@lasyncro/backend-core/middleware/auth.middleware.js';
import { requireAction } from '../../middleware/require-action.middleware.js';
import {
  manageShopifyBilling,
  reconcileShopifyBilling,
  getSubscription,
  getUsage,
} from './billing.controller.js';

const router = Router();

// Shopify-first MVP: keep Stripe primitives intact but unavailable to merchant
// requests. This guard runs before any provider invocation or business write.
const refuseMerchantStripe: import('express').RequestHandler = (_req, res) => {
  res.status(409).json({ error: 'SHOPIFY_BILLING_REQUIRED' });
};
router.post('/manage', authenticateToken, requireAction('billing:write'), manageShopifyBilling);

// GET  /api/v1/billing/subscription — current subscription state
router.get('/subscription', authenticateToken, requireAction('billing:read'), getSubscription);

router.get('/usage', authenticateToken, requireAction('billing:read'), getUsage);

// Legacy Stripe checkout — unavailable to merchant requests.
router.post('/checkout', authenticateToken, requireAction('billing:write'), refuseMerchantStripe);

// POST /api/v1/billing/portal — owner-only; merchant Stripe route unavailable
router.post('/portal', authenticateToken, requireAction('billing:write'), refuseMerchantStripe);

// POST /api/v1/billing/shopify/reconcile — reconcile Shopify App Pricing return
router.post('/shopify/reconcile', authenticateToken, requireAction('billing:write'), reconcileShopifyBilling);

// Legacy Stripe card setup — unavailable to merchant requests.
router.post('/setup-payment-method', authenticateToken, requireAction('billing:write'), refuseMerchantStripe);

// Legacy Stripe seat purchase — unavailable to merchant requests.
router.post('/add-seats', authenticateToken, requireAction('billing:write'), refuseMerchantStripe);

export default router;
