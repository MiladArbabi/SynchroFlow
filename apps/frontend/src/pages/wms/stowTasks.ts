// The stow list as every web surface reads it: one shape, because surfaces that share a query key share its cached answer.
import type { WmsStowTask } from '@lasyncro/wms';
import { axiosInstance } from 'api/axiosConfig';

export const STOW_TASKS_KEY = ['wms', 'stow-tasks'] as const;

export const readStowTasks = async (): Promise<WmsStowTask[]> =>
  (await axiosInstance.get('/api/v1/wms/stow-tasks')).data.stow_tasks;

type StowQuantities = Pick<WmsStowTask, 'quantity' | 'quantity_placed' | 'quantity_excepted'>;

/** Units still to place: what is placed has a location, what is excepted belongs to Problem Center. Same rule as STOW_REMAINING_SQL. */
export const stowUnitsToPlace = (tasks: readonly StowQuantities[]): number =>
  tasks.reduce((sum, t) => sum + Math.max(0, t.quantity - (t.quantity_placed ?? 0) - (t.quantity_excepted ?? 0)), 0);
