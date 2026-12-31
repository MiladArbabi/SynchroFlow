/* apps/frontend/src/runtime/navBootstrap.ts
 *
 * PLATFORM NAVIGATION BOOTSTRAP
 * --------------------------------
 * Single "WORKSPACE" group — 8 top-level items, children define submodules.
 *
 * RULES:
 * - One group: 'workspace'. No sub-groups ever.
 * - Max 8 top-level items. Product sign-off required to add more.
 * - Children array → compact mode renders hover popover to the right.
 *                  → expanded mode renders inline accordion below parent.
 * - Parents with no children navigate directly on click in both modes.
 * - Icons: lucide-react only, monochrome.
 * - Tier gating: requiredTier shows upgrade badge, never hides the item.
 * - Never add business logic here — nav structure only.
 */
import {
  LayoutDashboard,
  ShoppingBag,
  Warehouse,
  RotateCcw,
  Box,
  Truck,
  /* DollarSign, */
} from 'lucide-react';
import { registerNavGroup, registerNavItem } from './registerNav';

export function bootstrapNavGroups() {

  // ── SINGLE GROUP ──────────────────────────────────────────────────────────
  registerNavGroup({ id: 'workspace', label: 'Workspace', order: 10 });

  // ── ITEMS — ordered by daily-use frequency ────────────────────────────────
  // Do not reorder without product sign-off.

  registerNavItem({
    id: 'overview',
    title: 'Overview',
    path: '/overview',
    group: 'workspace',
    order: 10,
    icon: LayoutDashboard,
    requiredModuleId: 'overview',
    // No children — navigates directly in both compact and expanded modes.
  });

  registerNavItem({
    id: 'orders',
    title: 'Orders',
    path: '/orders',
    group: 'workspace',
    order: 20,
    icon: ShoppingBag,
    requiredModuleId: 'order-nexus',
    children: [
      { id: 'order-flow',      title: 'Order Flow', path: '/orders/flow'   },
      { id: 'outbound',        title: 'Outbound',   path: '/orders/outbound' },
    ],
  });

    registerNavItem({
    id: 'inventory',
    title: 'Inventory',
    path: '/inventory',
    group: 'workspace',
    order: 30,
    icon: Box,
    // P0-A3-4: Inventory's commercial boundary is the canonical `inventory.core`
    // capability (module `products` + Core+), replacing a raw requiredModuleId.
    // That raw module gate was satisfiable by an ADDITIVE persisted `products`
    // grant, which would have unlocked Inventory for a Starter shop; the
    // capability keeps the tier wall.
    //
    // Children declare no capability of their own and inherit this boundary.
    capabilityId: 'inventory.core',
    children: [
      { id: 'products-stock', title: 'Stock', path: '/inventory' },
      { id: 'products-items',         title: 'Items',          path: '/inventory/items'          },
    ],
  });

  // COMMERCIAL-ACCESS-ARCH-01 P0-A2B: Warehouse and every child migrated to
  // capabilityId — the shared commercial adapter is authoritative. `wms-lite`
  // was never a valid canonical entitlement id; requiredModuleId/requiredTier
  // are no longer set here.
  registerNavItem({
    id: 'warehouse',
    title: 'Warehouse',
    path: '/warehouse',
    group: 'workspace',
    order: 40,
    icon: Warehouse,
    capabilityId: 'warehouse.free_scan',
    children: [
      { id: 'wms-free-scan', title: 'Free Scan', path: '/warehouse/free-scan', capabilityId: 'warehouse.free_scan' },
      { id: 'wms-operations',  title: 'Operations',     path: '/warehouse/operations', capabilityId: 'warehouse.operations' },
      // UNIFIED-MAP-01: temporarily out of the menu, Overview is the warehouse map. Remove `hidden` to restore the entry.
      { id: 'floor-planning',  title: 'Floor Planning', path: '/warehouse/floor-planning', capabilityId: 'warehouse.floor_map', parentId: 'warehouse', hidden: true },
      { id: 'wms-analytics',   title: 'Analytics',      path: '/warehouse/analytics', capabilityId: 'warehouse.analytics' },
      // DEC-01/DEC-03: relocated from returns-resolution — Problem Center is a warehouse-floor exception queue (pick/pack/stow/receive), not a customer-returns screen. parentId set explicitly since path (/problem-center) is not URL-nested under /wms.
      // GH-1222: BASE navigation is operational (warehouse.operations); warehouse.problem_center gates Growth-only functions inside the page, not entry.
      { id: 'product-issues', title: 'Problem Center', path: '/warehouse/problem-center', capabilityId: 'warehouse.operations', parentId: 'warehouse' },
    ],
  });

  registerNavItem({
    id: 'returns-resolution',
    title: 'Returns',
    path: '/returns',
    group: 'workspace',
    order: 50,
    icon: RotateCcw,
    // COMMERCIAL-ACCESS-ARCH-01 P0-A3-3: Returns and every child migrated to
    // capabilityId — the decision comes from the shared commercial adapter,
    // never a raw tier compare and never inherited from a parent.
    capabilityId: 'returns.intake',
    children: [
      // product-issues moved to warehouse.children[] — DEC-01/DEC-03 (2026-07-08)
      { id: 'returns',   title: 'Overview',   path: '/returns',   capabilityId: 'returns.core' },
      { id: 'return-items',   title: 'Items',   path: '/returns/items',   capabilityId: 'returns.intake' },
    ],
  });

  // COMMERCIAL-ACCESS-ARCH-01 P0-A2B / P0-A3-5: Purchasing and every child are
  // capabilityId-driven — the decision comes from the shared commercial
  // adapter, never a raw tier/module compare and never inherited from a parent.
  //
  // COMMERCIAL-REMODEL-ALIGN-01 ratified the Purchasing split:
  //   purchasing.core     (every plan)  Purchase orders / Suppliers
  //   purchasing.sourcing (Growth+)     parts inside those pages and Stock, no menu item
  registerNavItem({
    id: 'purchasing',
    title: 'Purchasing',
    path: '/suppliers-portal',
    group: 'workspace',
    order: 60,
    icon: Truck,
    capabilityId: 'purchasing.core',
    children: [
      { id: 'open-pos',               title: 'Purchase orders', path: '/suppliers-portal',            capabilityId: 'purchasing.core' },
      { id: 'suppliers',              title: 'Suppliers',        path: '/suppliers-portal/suppliers', capabilityId: 'purchasing.core' },
    ],
  });

  /* registerNavItem({
    id: 'finances',
    title: 'Finances',
    path: '/finances',
    group: 'workspace',
    order: 70,
    icon: DollarSign,
    requiredModuleId: 'cashflow',
    requiredTier: 'growth',
    children: [
      { id: 'finances-main',   title: 'Finances',  path: '/finances'        },
      { id: 'cashflow',        title: 'Cash Flow', path: '/cashflow'        },
      { id: 'finances-margin', title: 'Margin',    path: '/finances/margin' },
    ],
  }); */
}
