// L1.3 OD-1 — Count setup transports, shared by the Warehouse Reconcile entry
// and the global Free Scan Count setup. Count execution is unchanged.
import { axiosInstance } from 'api/axiosConfig';

export interface CreateRecountTaskInput {
  scope: 'location' | 'locations' | 'suggested' | 'variant_set';
  location_code?: string;
  location_codes?: string[];
  /** With scope 'variant_set': count these items wherever they have recorded stock. */
  variant_ids?: string[];
  /** With scope 'location': items found in this bin although no stock is recorded there. */
  discovered_variant_ids?: string[];
  assigned_to?: number | null;
  notes?: string;
}

export async function fetchRecountPreview() {
  const { data } = await axiosInstance.get('/api/v1/wms/recount-tasks/preview');
  return data.bins ?? [];
}

export async function fetchRecountAssignees() {
  const { data } = await axiosInstance.get('/api/v1/operators/team');
  return data.operators ?? [];
}

/** Returns the server-issued task id, or null when the response carries none. */
export async function createRecountTask(input: CreateRecountTaskInput): Promise<string | null> {
  const response = await axiosInstance.post('/api/v1/wms/recount-tasks', input);
  const id: unknown = response?.data?.task?.recount_task_id;
  return typeof id === 'string' && id ? id : null;
}
