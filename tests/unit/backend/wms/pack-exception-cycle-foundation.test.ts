import { packEvidenceFingerprint, packSourceSet, validatePackOrderResolutionEvidence, type PackLineResolutionEvidence } from 'api-src/services/wms/packExceptionEvidence.service';
import { appendPackExceptionSource } from 'api-src/services/wms/packExceptionCycle.service';
import { getBatchPackEligibility } from 'api-src/services/wms/packEligibility.service';
import { assertPackSessionWrite } from 'api-src/services/wms/packOrderSession.service';
import { anchorPackOrders } from 'api-src/services/wms/packOrderAnchor.service';
import type { Knex } from 'knex';

jest.mock('@lasyncro/backend-core/db.js', () => {
  const unexpectedDatabaseAccess = () => {
    throw new Error('UNEXPECTED_DATABASE_ACCESS_IN_PACK_UNIT_TEST');
  };
  return {
    __esModule: true,
    default: jest.fn(unexpectedDatabaseAccess),
    systemQuery: jest.fn(unexpectedDatabaseAccess),
    withTenant: jest.fn(unexpectedDatabaseAccess),
  };
});
jest.mock('api-src/services/wms/packOrderAnchor.service', () => ({ anchorPackOrders: jest.fn().mockResolvedValue(true), enterPackBatchPhase: jest.fn() }));
jest.mock('api-src/services/wms/packOrderSession.service', () => ({ assertPackSessionWrite: jest.fn().mockResolvedValue({ id: 'session' }) }));
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const input = { shopId: 1, actorId: 2, batchId: id(1), orderId: id(2), lineId: id(3), sourceExceptionId: id(4), deviceEventId: id(5), packSessionId: 'session' };
const evidence = (over: Partial<PackLineResolutionEvidence> = {}): PackLineResolutionEvidence => ({
  version: 1, outcome: 'full', device_event_id: id(10), payload_fingerprint: 'a'.repeat(64), operation_id: id(11), cycle_id: id(12),
  source_exception_ids: [id(4)], ordered_quantity: 2, original_pick_refs: ['pick'], affected_quantity: 1, present_unit_refs: ['unit1','unit2'],
  damaged_unit_refs: [], missing_quantity: 0, usable_refs: ['unit1','unit2'], acquisition_refs: [], disposition_refs: [], reservation_settlement_refs: [],
  approved_target: 2, remaining_deficit: 0, requester_id: 1, resolver_id: 2, resolved_at: '2026-11-30T12:00:00.000Z', ...over,
});
afterEach(() => { jest.clearAllMocks(); });
it('canonical replay fingerprints ignore object order but preserve evidence array order', () => {
  expect(packEvidenceFingerprint({ b: 2, a: [1,2] })).toBe(packEvidenceFingerprint({ a: [1,2], b: 2 }));
  expect(packEvidenceFingerprint([1,2])).not.toBe(packEvidenceFingerprint([2,1]));
  expect(() => packEvidenceFingerprint({ actor: undefined })).toThrow('PACK_EXCEPTION_EVIDENCE_INVALID');
});
it('normalizes source sets without losing sources', () => expect(packSourceSet([id(8),id(4),id(8)])).toEqual([id(4),id(8)]));
it('accepts structurally complete full and explicit partial order evidence without claiming physical authority', () => {
  expect(() => validatePackOrderResolutionEvidence([evidence()])).not.toThrow();
  expect(() => validatePackOrderResolutionEvidence([evidence({ outcome: 'partial', approved_target: 1, remaining_deficit: 1 })])).not.toThrow();
});
// SF-PACK-REPLACEMENT-RECOVERY-001 (owner-ratified): requester === resolver is
// structurally valid; separation is enforced only where inventory loss is booked
// (service + SQL guards), so it is no longer a structural refusal here.
it.each([
  { requester_id: 0 }, { approved_target: 3 }, { approved_target: 1 }, { affected_quantity: -1 }, { missing_quantity: 2 },
  { source_exception_ids: [id(4),id(4)] }, { usable_refs: ['unit1','unit1'] }, { damaged_unit_refs: ['unit1'] },
  { disposition_refs: ['unit2'] }, { outcome: 'partial', approved_target: 2 }, { ordered_quantity: 0, affected_quantity: 0, approved_target: 0 },
] as Partial<PackLineResolutionEvidence>[])('rejects malformed or contradictory evidence: %j', over => {
  expect(() => validatePackOrderResolutionEvidence([evidence(over)])).toThrow();
});
it('rejects a mixed operation, cycle or reused per-line event in an order confirmation', () => {
  expect(() => validatePackOrderResolutionEvidence([evidence(),evidence({ operation_id:id(99),device_event_id:id(98) })])).toThrow();
  expect(() => validatePackOrderResolutionEvidence([evidence(),evidence({ cycle_id:id(99),device_event_id:id(98) })])).toThrow();
  expect(() => validatePackOrderResolutionEvidence([evidence(),evidence()])).toThrow();
});

// Scripted query boundary: verifies service composition/replay, not SQL/DB invariants.
function creationHarness() {
  let request: any; let epoch: string | null = null; let prior: any;
  const events: any[] = [];
  const trx: any = jest.fn((table: string) => {
    let payload: any;
    const q: any = {
      where: jest.fn(() => q), whereRaw: jest.fn(() => q), forUpdate: jest.fn(() => q), join: jest.fn(() => q),
      first: jest.fn(async () => table === 'pick_batches' ? { status:'packing' } : table === 'operator_audit_log' ? prior :
        table === 'order_warehouse_status' ? { status:'packing',pack_verification_epoch:epoch } :
        table === 'pick_exceptions as pe' ? { exception_type:'short_pick' } : request),
      insert: jest.fn((p: any) => { payload=p; if(table === 'operator_audit_log') events.push(JSON.parse(p.metadata)); return q; }),
      update: jest.fn((p: any) => { payload=p; if(table === 'order_warehouse_status') epoch=p.pack_verification_epoch; return q; }),
      returning: jest.fn(async () => { request={ ...request,...payload,id:id(20),status:'pending' }; return [structuredClone(request)]; }),
      then: (resolve: any) => Promise.resolve(undefined).then(resolve),
    }; return q;
  }); trx.fn={now:()=>new Date()};
  return { trx, events, replay: (event: any) => { prior={metadata:event}; }, current:()=>request };
}
it('preserves each extension event response and replays the original snapshot after later extension', async () => {

  const h=creationHarness();
  const first=await appendPackExceptionSource(h.trx,input);
  const second=await appendPackExceptionSource(h.trx,{...input,deviceEventId:id(6),sourceExceptionId:id(7)});
  expect(first.source_exception_ids).toEqual([id(4)]);
  expect(second.source_exception_ids).toEqual([id(4),id(7)]);
  expect(h.events).toHaveLength(2);
  expect(h.events[0].result.source_exception_ids).toEqual([id(4)]);
  h.replay(h.events[0]);
  await expect(appendPackExceptionSource(h.trx,input)).resolves.toEqual({...first,replayed:true});
  expect(h.events).toHaveLength(2);
  await expect(appendPackExceptionSource(h.trx,{...input,sourceExceptionId:id(9)})).rejects.toMatchObject({code:'PACK_EXCEPTION_REPLAY_CONFLICT'});
});
it('current session authority precedes an otherwise valid replay', async () => {

  const h=creationHarness(); await appendPackExceptionSource(h.trx,input);h.replay(h.events[0]);
  (assertPackSessionWrite as jest.Mock).mockRejectedValueOnce(new Error('PACK_SESSION_SUPERSEDED'));
  await expect(appendPackExceptionSource(h.trx,input)).rejects.toThrow('PACK_SESSION_SUPERSEDED');
  expect(h.events).toHaveLength(1);
});
it('refuses a terminal per-line request instead of extending frozen evidence', async () => {

  const h=creationHarness();await appendPackExceptionSource(h.trx,input);h.current().status='approved';
  await expect(appendPackExceptionSource(h.trx,{...input,deviceEventId:id(6)})).rejects.toMatchObject({code:'PACK_EXCEPTION_RESOLUTION_DEPENDENCIES_REQUIRED'});
  expect(h.events).toHaveLength(1);
});
it('refuses unknown order anchors before any cycle query', async () => {
  (anchorPackOrders as jest.Mock).mockResolvedValueOnce(false);
  const h=creationHarness();await expect(appendPackExceptionSource(h.trx,input)).rejects.toMatchObject({code:'PACK_EXCEPTION_ORDER_NOT_FOUND'});
  expect(h.trx).not.toHaveBeenCalled();
});
it.each([null,id(12)])('legacy full Pick evidence with epoch %s cannot bypass new-cycle closure gate', async epoch => {
  const row={ lasyncro_order_id:id(2),lasyncro_line_item_id:id(3),lasyncro_variant_id:id(9),ordered_quantity:2,
    picked_quantity:2,packed_quantity:2,has_fulfillment_exception:false,lsu_required_quantity:0,lsu_verified_quantity:0,
    exact_other_quantity:0,generic_packed_quantity:2,pack_exception_epoch:epoch };
  const resolutionSelect = jest.fn(async () => []);
  const resolutionWhereRaw = jest.fn(() => ({
    select: resolutionSelect,
  }));
  const resolutionWhereIn = jest.fn(() => ({
    whereRaw: resolutionWhereRaw,
  }));

  const trx: any = jest.fn((table: string) => {
    if (table === 'pack_order_resolution_events as e') {
      return {
        where: () => ({ whereIn: resolutionWhereIn }),
      };
    }

    return {
      where: () => ({
        select: async () => [{
          lasyncro_order_id: id(2),
          status: 'approved',
          partial_shipment: true,
        }],
      }),
    };
  });
  trx.raw=jest.fn(async()=>({rows:[row]}));
  const result=await getBatchPackEligibility(trx,{shopId:1,pickBatchId:id(1)});
  expect(result.get(id(2))?.packable).toBe(epoch===null);
  expect(result.get(id(2))?.packEvidenceComplete).toBe(epoch===null);
  if (epoch === null) {
    expect(resolutionWhereIn).not.toHaveBeenCalled();
    expect(resolutionSelect).not.toHaveBeenCalled();
  } else {
    expect(resolutionWhereIn).toHaveBeenCalledWith(
      'e.lasyncro_order_id', [id(2)]
    );
    expect(resolutionSelect).toHaveBeenCalledTimes(1);
  }
});
