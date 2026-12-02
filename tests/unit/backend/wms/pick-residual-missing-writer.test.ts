import { settleConfirmedMissingResidual } from 'api-src/services/wms/pickResidualSettlement.service';
import { requirePickResidualAuthority } from 'api-src/services/wms/pickResidualSettlementAuthority.service';
import { inspectPackResidualReservation } from 'api-src/services/wms/packReservationSettlement.service';
jest.mock('api-src/services/wms/pickResidualSettlementAuthority.service',()=>({requirePickResidualAuthority:jest.fn()}));
jest.mock('api-src/services/wms/packOrderAnchor.service',()=>({anchorPackOrders:jest.fn().mockResolvedValue(true),enterPackBatchPhase:jest.fn()}));
jest.mock('api-src/services/wms/packReservationSettlement.service',()=>({inspectPackResidualReservation:jest.fn()}));
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const input={shopId:1,actorId:2,batchId:id(1),orderId:id(2),lineId:id(3),sourceExceptionId:id(4),deviceEventId:id(5),recountLineId:id(6)};
beforeEach(()=>{
  (requirePickResidualAuthority as jest.Mock).mockResolvedValue('management');
  (inspectPackResidualReservation as jest.Mock).mockResolvedValue({allocation_id:id(7),residual_quantity:3,settlement_required:true});
});
afterEach(()=>jest.clearAllMocks());
// Scripted adapter, not a PostgreSQL fixture. It verifies the real service's writes/refusals;
// rollback below is the caller-owned transaction model, not database concurrency proof.
function harness(accounted=false) {
 const state:any={events:[],movements:[],truth:{on_hand_quantity:accounted?7:10,reserved_quantity:3,available_quantity:accounted?4:7},units:[],otherAllocations:[],owner:true,failEvent:false};
 const calls:any[]=[]; const locks:string[]=[];
 const trx:any=jest.fn((table:string)=>{
  let predicate:any={};const q:any={
   where:jest.fn((p:any)=>{if(typeof p==='object')predicate={...predicate,...p};return q;}),whereIn:jest.fn(()=>q),whereNull:jest.fn(()=>q),whereNot:jest.fn(()=>q),whereNotIn:jest.fn(()=>q),orderBy:jest.fn(()=>q),forUpdate:jest.fn(()=>{locks.push(table);return q;}),
   first:jest.fn(async()=>{
    if(table==='pick_residual_settlement_events')return state.events.find((e:any)=>predicate.device_event_id?e.device_event_id===predicate.device_event_id:e.allocation_id===predicate.allocation_id);
    if(table==='pick_batches'||table==='order_warehouse_status')return {status:'packing'};
    if(table==='pick_exceptions')return {raised_by:1,resolved:false,exception_type:'short_pick',quantity_required:5,quantity_found:2,raised_at:'2026-11-29T00:00:00.000Z'};
    if(table==='pick_reservation_allocations')return {allocation_id:id(7),location_code:'BIN',lasyncro_variant_id:id(8)};
    if(table==='inventory_recount_lines')return predicate.recount_of_line_id?undefined:{recount_task_id:id(9),recount_line_id:id(6),counted_quantity:7,variance:-3,variance_reason:'shrinkage',counted_by:1,counted_at:'2026-11-30T00:00:00.000Z',window_computed_at:'2026-11-30T00:00:00.000Z',window_delta:0,location_code:'BIN',lasyncro_variant_id:id(8),inventory_movement_id:accounted?id(10):null};
    if(table==='inventory_recount_tasks')return {recount_task_id:id(9),status:accounted?'committed':'manual_review',reviewed_by:3};
    if(table==='inventory_truth')return {...state.truth};
    if(table==='inventory_movements')return predicate.lasyncro_inventory_movement_id?{lasyncro_inventory_movement_id:id(10)}:undefined;
    return undefined;
   }),
   select:jest.fn(async()=>table==='pick_reservation_allocations'?state.otherAllocations:table==='problem_center_tasks'?(state.owner?[{problem_task_id:id(11),status:'investigating',quantity:3}]:[]):[]),
   pluck:jest.fn(async()=>state.units),
   insert:jest.fn(async(p:any)=>{calls.push({table,p});if(table==='inventory_movements')state.movements.push(p);if(table==='pick_residual_settlement_events'){if(state.failEvent)throw new Error('EVIDENCE_FAILURE');state.events.push({...p,result:JSON.parse(p.result)});}}),
   update:jest.fn(async(p:any)=>{calls.push({table,p});Object.assign(state.truth,p);return 1;}),
  };return q;
 });trx.isTransaction=true;trx.raw=jest.fn(async()=>({rows:[{transaction_isolation:'read committed'}]}));
 async function transaction(fn:()=>Promise<any>){const before=structuredClone(state);try{return await fn();}catch(e){Object.keys(state).forEach(k=>delete state[k]);Object.assign(state,before);throw e;}}
 return {trx,state,calls,locks,transaction};
}
it.each(['owner', 'admin', 'operator', null])(
  'canonical residual accounting authority: role=%s',
  async role => {
    const actual = jest.requireActual(
      'api-src/services/wms/pickResidualSettlementAuthority.service'
    );

    const query: any = {
      where: jest.fn().mockReturnThis(),
      whereNull: jest.fn().mockReturnThis(),
      forShare: jest.fn().mockReturnThis(),
      first: jest.fn().mockResolvedValue(
        role ? { role } : undefined
      )
    };

    const trx: any = jest.fn(() => query);

    if (role === 'owner' || role === 'admin') {
      await expect(
        actual.requirePickResidualAuthority(trx, 1, 2)
      ).resolves.toBe('management');
    } else {
      await expect(
        actual.requirePickResidualAuthority(trx, 1, 2)
      ).rejects.toThrow('PROBLEM_CENTER_ACCESS_FORBIDDEN');
    }

    expect(trx).toHaveBeenCalledTimes(1);
    expect(trx).toHaveBeenCalledWith('shop_memberships');

    expect(query.where).toHaveBeenCalledWith({
      shop_id: 1,
      user_id: 2
    });

    expect(query.whereNull).toHaveBeenCalledWith('revoked_at');
    expect(query.forShare).toHaveBeenCalled();
  }
);
it.each([false,true])('stages the correct economic legs and durable evidence, already accounted=%s',async accounted=>{
 const h=harness(accounted);const result=await settleConfirmedMissingResidual(h.trx,input);
 expect(result).toMatchObject({residual_before:3,residual_after:0,on_hand:7,reserved:0,available:7,loss_already_accounted:accounted,replayed:false});
 expect(h.state.movements.map((m:any)=>[m.movement_type,m.quantity_delta])).toEqual(accounted?[['reservation_release',-3]]:[['shrinkage',-3],['reservation_release',-3]]);
 expect(h.state.events).toHaveLength(1);
 expect(h.calls.some(c=>['pick_scan_log','pick_scan_unit_lineage','pick_exceptions','inventory_units'].includes(c.table))).toBe(false);
});
it('same event replays the frozen result and changed payload refuses with no new movements',async()=>{
 const h=harness();const first=await settleConfirmedMissingResidual(h.trx,input);
 await expect(settleConfirmedMissingResidual(h.trx,input)).resolves.toEqual({...first,replayed:true});
 await expect(settleConfirmedMissingResidual(h.trx,{...input,recountLineId:id(99)})).rejects.toMatchObject({code:'PICK_RESIDUAL_REPLAY_CONFLICT'});
 expect(h.state.movements).toHaveLength(2);expect(h.state.events).toHaveLength(1);
});
it('a distinct event cannot settle the same allocation again',async()=>{
 const h=harness();await settleConfirmedMissingResidual(h.trx,input);
 await expect(settleConfirmedMissingResidual(h.trx,{...input,deviceEventId:id(99)})).rejects.toMatchObject({code:'PICK_RESIDUAL_ALREADY_SETTLED'});
 expect(h.state.movements).toHaveLength(2);
});
it('revoked authority refuses before replay or database lookup',async()=>{
 const h=harness();await settleConfirmedMissingResidual(h.trx,input);const calls=h.trx.mock.calls.length;
 (requirePickResidualAuthority as jest.Mock).mockRejectedValueOnce(new Error('REVOKED'));
 await expect(settleConfirmedMissingResidual(h.trx,input)).rejects.toThrow('REVOKED');expect(h.trx).toHaveBeenCalledTimes(calls);
});
it('fails closed for live stock LSU records without identifying an arbitrary missing unit',async()=>{
 const h=harness();h.state.units=['LSU-STILL-RECORDED'];await expect(settleConfirmedMissingResidual(h.trx,input)).rejects.toMatchObject({code:'PICK_RESIDUAL_EVIDENCE_INVALID'});expect(h.calls).toHaveLength(0);
});
it('refuses an unaccounted count still owned by the recount correction writer',async()=>{
 const h=harness();h.state.owner=false;await expect(settleConfirmedMissingResidual(h.trx,input)).rejects.toMatchObject({code:'PICK_RESIDUAL_CORRECTION_OWNERSHIP_REQUIRED'});expect(h.calls).toHaveLength(0);
});
it('evidence insertion failure propagates and the caller transaction rolls back both legs and projection in the adapter model',async()=>{
 const h=harness();h.state.failEvent=true;
 await expect(h.transaction(()=>settleConfirmedMissingResidual(h.trx,input))).rejects.toThrow('EVIDENCE_FAILURE');
 expect(h.state.movements).toEqual([]);expect(h.state.events).toEqual([]);expect(h.state.truth).toEqual({on_hand_quantity:10,reserved_quantity:3,available_quantity:7});
});
it('rejects calls without a caller-owned transaction',async()=>{
 const h=harness();h.trx.isTransaction=false;await expect(settleConfirmedMissingResidual(h.trx,input)).rejects.toMatchObject({code:'PICK_RESIDUAL_TRANSACTION_REQUIRED'});expect(h.trx).not.toHaveBeenCalled();
});

it('Problem Center approval alone cannot grant inventory settlement authority',async()=>{
 const h=harness();(requirePickResidualAuthority as jest.Mock).mockResolvedValueOnce('problem_center');
 await expect(settleConfirmedMissingResidual(h.trx,input)).rejects.toMatchObject({code:'PICK_RESIDUAL_MANAGEMENT_REQUIRED'});expect(h.trx).not.toHaveBeenCalled();
});

it.each([{quantity:1},{dispositions:['confirmed_missing','damaged']},{allocationQuantity:2}])('refuses unsupported partial/mixed client inputs %j',async extra=>{
 const h=harness();await expect(settleConfirmedMissingResidual(h.trx,{...input,...extra} as any)).rejects.toMatchObject({code:'PICK_RESIDUAL_UNSUPPORTED_DISPOSITION'});expect(h.trx).not.toHaveBeenCalled();
});

it('uses unit-before-truth locking compatible with canonical custody writers',async()=>{
 const h=harness();await settleConfirmedMissingResidual(h.trx,input);
 expect(h.locks.indexOf('inventory_units')).toBeGreaterThanOrEqual(0);
 expect(h.locks.indexOf('inventory_units')).toBeLessThan(h.locks.indexOf('inventory_truth'));
});

it('does not attribute a shared source count deficit to one of several allocations',async()=>{
 const h=harness();h.state.otherAllocations=[{allocation_id:id(99)}];
 await expect(settleConfirmedMissingResidual(h.trx,input)).rejects.toMatchObject({code:'PICK_RESIDUAL_SHARED_DEFICIT_UNSUPPORTED'});expect(h.calls).toHaveLength(0);
});
