// apps/frontend/src/api/shopSettings.ts
import { axiosInstance } from './axiosConfig';

/**
 * SRC-05a — SHOP TIMEZONE
 *
 * Shop-scoped, unlike the currency preference in members.ts which is per-user
 * and display-only. This value drives behaviour: scheduled report delivery and
 * the interpretation of daily cut-off times.
 *
 * timezone_source 'shopify' means auto-populated at install and refreshable;
 * 'manual' means the merchant chose it and OAuth will no longer overwrite it.
 */
export type ShopTimezone = {
  /** Null when it is not set or cannot be read. */
  timezone: string | null;
  timezone_source: 'shopify' | 'manual';
  timezone_status: 'configured' | 'missing' | 'invalid';
};
export type ShopTimezoneChoices = ShopTimezone & {
  options: string[];
  /** This device's timezone by its current name, offered as a suggestion. */
  device_timezone: string | null;
};

/** One read for the To do row; the settings page invalidates it after saving. */
export const SHOP_TIMEZONE_KEY = ['shop-timezone'] as const;

export async function getShopTimezone(): Promise<ShopTimezone> {
  const { data } = await axiosInstance.get('/api/v1/settings/shop/timezone');
  return data;
}

export async function getShopTimezoneChoices(): Promise<ShopTimezoneChoices> {
  const { data } = await axiosInstance.get('/api/v1/settings/shop/timezone', {
    params: { options: 1, device: Intl.DateTimeFormat().resolvedOptions().timeZone },
  });
  return data;
}

export async function updateShopTimezone(timezone: string): Promise<ShopTimezone> {
  const { data } = await axiosInstance.patch('/api/v1/settings/shop/timezone', { timezone });
  return data;
}


/** MAP-05 P6-B — the one daily carrier cutoff, on the shop clock. Owner/admin, from Core. */
export type CarrierCutoffSetting = { daily_cpt_local: string | null; timezone: string | null };

export async function getCarrierCutoff(): Promise<CarrierCutoffSetting> {
  const { data } = await axiosInstance.get('/api/v1/settings/shop/carrier-cutoff');
  return data;
}

export async function updateCarrierCutoff(daily_cpt_local: string | null): Promise<void> {
  await axiosInstance.patch('/api/v1/settings/shop/carrier-cutoff', { daily_cpt_local });
}

/**
 * INV-SHOPIFY-LOCATION-10
 * Explicit Shopify Location ↔ laSyncro warehouse mapping.
 */
export type WarehouseShopifyMapping = {
  warehouse_id: string;
  name: string;
  is_default: boolean;
  active: boolean;
  shopify_location_id: string | null;
};

export type ShopifyWarehouseLocation = {
  shopify_location_id: string;
  name: string;
  is_active: boolean;
};

export type WarehouseShopifyLocationsResponse = {
  warehouses: WarehouseShopifyMapping[];
  shopify_locations: ShopifyWarehouseLocation[];
};

export type WarehouseShopifyLocationUpdate = {
  warehouse_id: string;
  name: string;
  shopify_location_id: string | null;
};

export async function getWarehouseShopifyLocations(): Promise<WarehouseShopifyLocationsResponse> {
  const { data } = await axiosInstance.get(
    '/api/v1/settings/shop/warehouse-shopify-locations'
  );

  return data;
}

export async function updateWarehouseShopifyLocation(
  warehouseId: string,
  shopifyLocationId: string | null
): Promise<WarehouseShopifyLocationUpdate> {
  const { data } = await axiosInstance.patch(
    `/api/v1/settings/shop/warehouses/${encodeURIComponent(warehouseId)}/shopify-location`,
    {
      shopify_location_id: shopifyLocationId,
    }
  );

  return data;
}

export type ShopifyPrivacyRequest = {
  id: string;
  topic: string;
  status: 'PENDING' | 'PROCESSING' | 'REVIEW_REQUIRED' | 'FAILED' | 'ESCALATED' | 'COMPLETED' | string;
  attempt_count: number;
  error_code: string | null;
  review_available_until: string | null;
  review_downloaded_at: string | null;
  /** Identity of the last downloaded export; receipt is confirmed for exactly this file. */
  export_sha256?: string | null;
  receipt_confirmed_at?: string | null;
  created_at: string;
  updated_at: string;
};

export async function getShopifyPrivacyRequests(): Promise<ShopifyPrivacyRequest[]> {
  const { data } = await axiosInstance.get('/api/v1/settings/shop/privacy-requests');
  return Array.isArray(data?.requests) ? data.requests : [];
}

export async function confirmShopifyPrivacyReceipt(requestId: string, exportSha256: string): Promise<void> {
  await axiosInstance.post(
    `/api/v1/settings/shop/privacy-requests/${encodeURIComponent(requestId)}/confirm-receipt`,
    { exportSha256 },
  );
}

export async function downloadShopifyPrivacyReviewExport(
  requestId: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const { data } = await axiosInstance.get(
    `/api/v1/settings/shop/privacy-requests/${encodeURIComponent(requestId)}/review-export`,
    { responseType: 'blob', signal },
  );
  return data instanceof Blob ? data : new Blob([data], { type: 'application/json' });
}
