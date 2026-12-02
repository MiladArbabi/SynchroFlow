/**
 * SF-INTEGRATION-RESOLUTION-AUTHORIZATION-IMPLEMENT-001 — presentation split
 * between ordinary resolution (canResolve) and owner/admin loss decisions
 * (canDecideLoss). Advisory only: the backend's 403 ACTION_FORBIDDEN is
 * authoritative.
 */
import { taskToItem, LOSS_DECISION_ACTIONS } from '../../../../modules/problem-center/src/ui/pages/problemCenterModel';

const base = {
  problem_task_id: '00000000-0000-4000-8000-000000000001', status: 'open', quantity: 1,
  created_at: '2026-12-01T00:00:00Z', product_title: 'Gadget', sku: 'G-1',
};
const cancelled = { ...base, source: 'pick', exception_type: 'order_cancelled' } as any;
const missing = { ...base, source: 'pick', exception_type: 'wrong_item' } as any;
const labels = (t: any, opts: any) => taskToItem(t, opts).actions.map((a: any) => a.label);

describe('Problem Center loss-decision presentation', () => {
  it('reserves exactly discard and write_off', () => {
    expect([...LOSS_DECISION_ACTIONS].sort()).toEqual(['discard', 'write_off']);
  });

  it('granted operator: ordinary actions only, Discard and Write off hidden, not awaiting a manager', () => {
    const item = taskToItem(cancelled, { canResolve: true, canDecideLoss: false });
    expect(item.actions.map((a: any) => a.label)).toEqual(['Re-stow', 'Quarantine']);
    expect(item.awaitingManager).toBe(false);
  });

  it('canDecideLoss omitted fails closed', () => {
    expect(labels(cancelled, { canResolve: true })).toEqual(['Re-stow', 'Quarantine']);
  });

  it('owner/admin: ordinary and loss actions', () => {
    expect(labels(cancelled, { canResolve: true, canDecideLoss: true })).toEqual(['Re-stow', 'Quarantine', 'Discard', 'Write off']);
  });

  it('granted operator keeps replacement discovery', () => {
    expect(labels(missing, { canResolve: true, canDecideLoss: false })).toEqual(['Find replacement']);
  });

  it('loss authority never substitutes for resolution access', () => {
    const item = taskToItem(cancelled, { canResolve: false, canDecideLoss: true });
    expect(item.actions).toEqual([]);
    expect(item.awaitingManager).toBe(true);
  });
});
