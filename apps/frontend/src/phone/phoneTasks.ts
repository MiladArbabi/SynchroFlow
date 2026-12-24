/** GH-1392 — the work a phone can find and take over, from the same Pick and Count routes the computer uses. */
import type { PhoneRequest, PhoneScope, PhoneSession } from './phoneApi';
import { PhoneError } from './phoneApi';

export type PhoneTaskType = 'pick' | 'count';
export interface PhoneTask { type: PhoneTaskType; id: string; title: string; detail: string; mine: boolean }
export interface PhoneTaskLine { id: string; name: string; where: string }
/** What a task screen (Slice 3) is given. `request` already explains a task that moved, ended or lost its session. */
export interface PhoneWorkflowProps {
  session: PhoneSession;
  task: PhoneTask;
  generation: string | null;
  request: PhoneRequest;
  onFinished: (summary: { title: string; detail: string }) => void;
  onLeave: () => void;
}

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

interface Batch { pick_batch_id: string; status: string; total_units: number }
const pickTask = (b: Batch): PhoneTask => ({ type: 'pick', id: b.pick_batch_id, title: `Pick ${many(b.total_units, 'unit')}`,
  detail: `Batch ${b.pick_batch_id.slice(0, 8).toUpperCase()}`, mine: b.status === 'picking' });

interface Count { recount_task_id: string; label: string; line_count: number; scope_location_code: string | null; claimed_by: number | null }
const countTask = (c: Count): PhoneTask => ({ type: 'count', id: c.recount_task_id, detail: c.label, mine: c.claimed_by !== null,
  title: c.scope_location_code ? `Count bin ${c.scope_location_code}` : `Count ${many(c.line_count, 'product')}` });

/** The server decides which tasks a phone may see. Work this worker's role or plan does not include is left out. */
export async function findTasks(request: PhoneRequest, scope: PhoneScope): Promise<PhoneTask[]> {
  const wanted = (type: PhoneTaskType) => scope.type === 'all' || scope.taskType === type;
  const unlessNotAllowed = async (load: () => Promise<PhoneTask[]>) => {
    try { return await load(); }
    catch (error) { if (error instanceof PhoneError && error.status === 403) return []; throw error; }
  };
  const [picks, counts] = await Promise.all([
    wanted('pick') ? unlessNotAllowed(async () =>
      (await request<{ batches: Batch[] }>({ method: 'get', url: '/wms/batches' })).batches.map(pickTask)) : [],
    wanted('count') ? unlessNotAllowed(async () => (await request<{ tasks: Count[] }>({ method: 'get', url: '/wms/recount-tasks',
      params: { status: 'dispatched,claimed,counting' } })).tasks.map(countTask)) : [],
  ]);
  return [...picks, ...counts].sort((a, b) => Number(b.mine) - Number(a.mine));
}

export async function taskLines(request: PhoneRequest, task: PhoneTask): Promise<PhoneTaskLine[]> {
  if (task.type === 'pick') {
    const { line_items } = await request<{ line_items: Array<{ lasyncro_line_item_id: string; reservation_allocation_id?: string | null;
      product_title: string; quantity: number; location_code: string }> }>({ method: 'get', url: `/wms/batch/${task.id}/line-items` });
    return line_items.map(line => ({ id: line.reservation_allocation_id ?? `${line.lasyncro_line_item_id}:${line.location_code}`,
      name: line.product_title, where: `${line.quantity} from ${line.location_code}` }));
  }
  const { lines } = await request<{ lines: Array<{ recount_line_id: string; product_title: string | null; variant_title: string | null;
    location_code: string }> }>({ method: 'get', url: `/wms/recount-tasks/${task.id}/lines` });
  return lines.map(line => ({ id: line.recount_line_id, name: line.product_title ?? line.variant_title ?? 'Product',
    where: `in ${line.location_code}` }));
}

/**
 * The one step that moves a task from the computer to this phone. Both requests may be repeated after a lost answer:
 * claiming names its operation, and activating a task this phone already holds changes nothing.
 */
export async function takeOver(request: PhoneRequest, task: PhoneTask, operationId: string): Promise<string | null> {
  if (!task.mine) {
    await request(task.type === 'pick' ? { method: 'post', url: `/wms/batch/${task.id}/claim`, data: {} }
      : { method: 'post', url: `/wms/recount-tasks/${task.id}/claim`, data: { operation_id: operationId, claim_generation: null } });
  }
  const active = await request<{ claimGeneration: string | null }>({ method: 'post', url: '/phone/tasks/activate',
    data: { taskType: task.type, taskId: task.id } });
  return active.claimGeneration;
}

/** The phone no longer holds this task. A cancelled Pick says so; otherwise the computer took it back. */
export async function whyTaskLeft(request: PhoneRequest, task: PhoneTask, generation: string | null): Promise<'moved' | 'cancelled'> {
  if (task.type !== 'pick' || !generation) return 'moved';
  try {
    await request({ method: 'get', url: `/wms/batch/${task.id}/pick-session`, headers: { 'X-Pick-Claim-Generation': generation } });
  } catch (error) {
    if (error instanceof PhoneError && error.code === 'PICK_BATCH_NOT_PICKING' && error.details.status === 'cancelled') return 'cancelled';
  }
  return 'moved';
}
