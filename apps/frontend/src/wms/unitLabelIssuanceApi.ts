import { axiosInstance } from '../api/axiosConfig';

export interface IssuedUnit { lasyncro_unit_id: string; acknowledged: boolean }
export interface Issuance {
  operation_id: string; variant_id: string; location_code: string; quantity: number; units: IssuedUnit[];
}
export interface LabelStock { total_stock: number; physically_labeled: number; identified_units: number; issued_units: number; awaiting_attachment: number }
export interface LabelHistoryItem {
  operation_id: string; operator_id: number; operator_name: string | null;
  product_name: string | null; variant_name: string | null; variant_id: string;
  location_code: string; quantity: number; issued_at: string; last_attachment_at: string | null;
  attached_count: number; issued_count: number;
  lifecycle_stage: 'stored_inventory';
  stage: 'awaiting_attachment' | 'partially_attached' | 'attached';
}
export interface LabelHistoryPage { total: number; page: number; page_size: number;
  operators: Array<{ id: number; name: string | null }>; items: LabelHistoryItem[] }
const root = '/api/v1/wms/unit-label-issuances';

export async function listPendingUnitLabels() {
  const { data } = await axiosInstance.get<{ operations: Array<{
    operation_id: string; variant_id: string; location_code: string; pending_count: string;
  }> }>(`${root}/pending`);
  return data.operations;
}

export async function getUnitLabelStock(variantId: string, locationCode: string) {
  const { data } = await axiosInstance.get<LabelStock>(`${root}/stock`, {
    params: { variant_id: variantId, location_code: locationCode },
  });
  return data;
}

export async function getUnitLabelHistory(params: {
  page: number; q?: string; stage?: string; operator_id?: number; from?: string; to?: string; variant_id?: string;
}) {
  const { data } = await axiosInstance.get<LabelHistoryPage>(`${root}/history`, { params });
  return data;
}

export async function getUnitLabelIssuance(id: string): Promise<Issuance> {
  const { data } = await axiosInstance.get<Issuance>(`${root}/${encodeURIComponent(id)}`);
  return data;
}

export async function issueUnitLabels(input: {
  operation_id: string; variant_id?: string; scan?: string; location_code: string; quantity: number;
}): Promise<Issuance> {
  await axiosInstance.post(`${root}`, input);
  return getUnitLabelIssuance(input.operation_id);
}

export async function getUnitLabelsPdf(id: string): Promise<Blob> {
  const { data } = await axiosInstance.get<Blob>(`${root}/${encodeURIComponent(id)}/pdf`, { responseType: 'blob' });
  return data;
}

export async function attachUnitLabel(id: string, unitId: string): Promise<void> {
  await axiosInstance.post(`${root}/${encodeURIComponent(id)}/attach`, { lasyncro_unit_id: unitId });
}
