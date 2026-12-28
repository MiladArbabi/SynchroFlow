// apps/backend/src/api/products/products.item-stock.controller.ts
//
// GET /api/v1/modules/products/items/:variantId/stock[?orderId=…]
// INV-02: one item's figures and next step for the item panel, on every plan.
// The service leaves out what this role or plan may not see.

import type { Request, Response } from 'express';
import { withTenant } from '@lasyncro/backend-core/db.js';
import { readItemStock } from '../../services/inventory/itemStock.service.js';
import { isStockFilter, isStockSort, readStockPage, STOCK_VIEWS, type StockView } from '../../services/inventory/stockSupply.service.js';
import { stockViewerOf } from '../../services/inventory/stockViewer.js';

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export async function httpGetItemStock(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });
  const variantId = String(req.params.variantId ?? '');
  const orderId = typeof req.query.orderId === 'string' && UUID.test(req.query.orderId) ? req.query.orderId : undefined;
  if (!UUID.test(variantId)) return res.status(404).json({ error: 'Item not found' });
  try {
    const item = await withTenant(shopId, (trx) => readItemStock(trx, { shopId, variantId, orderId, viewer: stockViewerOf(req) }));
    if (!item) return res.status(404).json({ error: 'Item not found' });
    return res.status(200).json({ item });
  } catch (error) {
    console.error('[ITEM_STOCK_FAILED]', { error: error instanceof Error ? error.message : 'Unknown error' });
    return res.status(500).json({ error: 'Stock could not be loaded' });
  }
}

export async function httpGetStockPage(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });
  const { view = 'needs', page = '1', limit = '50', search = '', filter = '', sort = '' } = req.query;
  // INV-04B: several filters are joined with commas; an item must match all of them.
  const filters = typeof filter === 'string' ? filter.split(',').filter(Boolean) : [];
  if (typeof view !== 'string' || !(STOCK_VIEWS as readonly string[]).includes(view)
    || typeof filter !== 'string' || !filters.every(isStockFilter)
    || typeof sort !== 'string' || (sort !== '' && !isStockSort(sort))
    || typeof search !== 'string' || search.length > 200
    || typeof page !== 'string' || !Number.isSafeInteger(Number(page)) || Number(page) < 1
    || typeof limit !== 'string' || !Number.isSafeInteger(Number(limit)) || Number(limit) < 1) {
    return res.status(400).json({ error: 'Check the stock filters and try again.' });
  }
  try {
    const result = await withTenant(shopId, trx => readStockPage(trx, {
      shopId, viewer: stockViewerOf(req), view: view as StockView, search: search.trim(),
      filters: filters.filter(isStockFilter), ...(sort !== '' && isStockSort(sort) ? { sort } : {}),
      page: Number(page), limit: Math.min(50, Number(limit)),
    }));
    return res.json(result);
  } catch (error) {
    console.error('[STOCK_PAGE_FAILED]', { error: error instanceof Error ? error.message : 'Unknown error' });
    return res.status(500).json({ error: 'Stock could not be loaded' });
  }
}
