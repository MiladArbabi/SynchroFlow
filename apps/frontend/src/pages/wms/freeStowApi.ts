import type { AxiosRequestConfig } from 'axios';
import { getSessionGeneration } from 'utils/authStore';
import { axiosInstance } from 'api/axiosConfig';
import type { FreeStowBody, FreeStowPreview } from '../../../../../modules/wms/src/ui/freeStowPendingRecovery';
const config = (): AxiosRequestConfig & { _retry: boolean; _sessionGeneration: number } => ({ _retry: true, _sessionGeneration: getSessionGeneration() });
export async function previewFreeStow(params: { source_scan?: string; destination_scan?: string; lasyncro_unit_id?: string; product_scan?: string } = {}): Promise<FreeStowPreview & { enabled?: boolean }> {
  const { data } = await axiosInstance.get('/api/v1/wms/free-stow/preview', { ...config(), params }); return data;
}
export async function placeFreeStow(body: FreeStowBody): Promise<unknown> {
  const { data } = await axiosInstance.post('/api/v1/wms/free-stow/placements', { ...body }, config()); return data;
}
export async function getFreeStowOutcome(id: string): Promise<unknown> {
  const { data } = await axiosInstance.get(`/api/v1/wms/free-stow/operations/${encodeURIComponent(id)}/outcome`, config()); return data;
}


export async function resolveFreeStowOutcome(body: FreeStowBody): Promise<unknown> {
  const { data } = await axiosInstance.post(
    `/api/v1/wms/free-stow/operations/${encodeURIComponent(body.operation_id)}/resolve-outcome`,
    body, config()
  );
  return data;
}
