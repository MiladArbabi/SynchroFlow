import { enqueueShopSnapshotJob } from '../shop-snapshot/enqueueShopSnapshotJob.js';
import type { Knex } from 'knex';
import { v5 as uuidv5 } from 'uuid';
import { anchorPackOrders, enterPackBatchPhase } from './packOrderAnchor.service.js';
import { inspectPackResidualReservation, type PackResidualScope } from './packReservationSettlement.service.js';
import { assertPackEventId, packEvidenceFingerprint, packExceptionError } from './packExceptionEvidence.service.js';
import { requirePickResidualAuthority } from './pickResidualSettlementAuthority.service.js';
import { rootLocationCode } from '../inventory/problemBinQuarantine.service.js';

export interface MissingResidualBalances { onHand: number; reserved: number; available: number; residual: number; counted: number; alreadyAccounted: boolean; liveStockUnitIds: string[]; }
/** Quantity-only paths never guess which exact LSU went missing. */
export function planMissingResidualSettlement(i: MissingResidualBalances) {
  const refuse=()=>{throw packExceptionError('PICK_RESIDUAL_EVIDENCE_INVALID');};
  if ([i.onHand,i.reserved,i.available,i.residual,i.counted].some(n=>!Number.isSafeInteger(n)||n<0)
    || i.residual<=0 || i.reserved<i.residual || i.onHand<i.reserved
    || i.available!==Math.max(0,i.onHand-i.reserved) || i.liveStockUnitIds.length) refuse();
  const lossDebit=i.alreadyAccounted?0:i.residual;
  const onHand=i.onHand-lossDebit,reserved=i.reserved-i.residual;
  if(onHand<0 || onHand!==i.counted) refuse();
  return {onHand,reserved,available:Math.max(0,onHand-reserved),lossDebit,reservationRelease:i.residual};
}
const NS='821cd813-9f20-44ad-9964-f9f230db3ec6';
export interface SettleMissingResidualInput extends PackResidualScope {
  actorId:number; deviceEventId:string; recountLineId:string; cycleId?:string; operationId?:string;
}
/** Caller-owned transaction. No route enables this staged writer. Authority integration is closed.
 * Supports ONLY full homogeneous missing residual with exclusive reviewed recount evidence
 * and no live stock LSU records at source. Original Pick and recount evidence are not rewritten.
 */
export async function settleConfirmedMissingResidual(trx: Knex.Transaction,input:SettleMissingResidualInput) {
  if(!trx.isTransaction) throw packExceptionError('PICK_RESIDUAL_TRANSACTION_REQUIRED');
  const {shopId,actorId,batchId,orderId,lineId,sourceExceptionId,deviceEventId,recountLineId}=input;
  const authority=await requirePickResidualAuthority(trx,shopId,actorId); // before EVERY replay lookup
  if(authority!=='management')throw packExceptionError('PICK_RESIDUAL_MANAGEMENT_REQUIRED');
  const allowed=['shopId','actorId','batchId','orderId','lineId','sourceExceptionId','deviceEventId','recountLineId','cycleId','operationId'];
  if(Object.keys(input).some(key=>!allowed.includes(key)))throw packExceptionError('PICK_RESIDUAL_UNSUPPORTED_DISPOSITION');
  [batchId,orderId,lineId,sourceExceptionId,deviceEventId,recountLineId,...(input.cycleId?[input.cycleId]:[]),...(input.operationId?[input.operationId]:[])].forEach(assertPackEventId);
  const fingerprint=packEvidenceFingerprint({...input,cycleId:input.cycleId??null,operationId:input.operationId??deviceEventId});
  const replay=async()=>{
    const prior=await trx('pick_residual_settlement_events').where({shop_id:shopId,device_event_id:deviceEventId}).first();
    if(!prior)return null;
    if(prior.payload_fingerprint!==fingerprint)throw packExceptionError('PICK_RESIDUAL_REPLAY_CONFLICT');
    return {...prior.result,replayed:true};
  };
  const isolation=await trx.raw('SHOW transaction_isolation');
  if(isolation.rows[0].transaction_isolation!=='read committed')throw packExceptionError('PICK_RESIDUAL_ISOLATION_UNSUPPORTED');
  const previous=await replay();if(previous)return previous;
  if(!await anchorPackOrders(trx,shopId,[orderId]))throw packExceptionError('PICK_RESIDUAL_SCOPE_INVALID');
  enterPackBatchPhase(trx);
  const batch=await trx('pick_batches').where({shop_id:shopId,pick_batch_id:batchId}).forUpdate().first('status');
  if(!batch||!['pick_complete','packing'].includes(batch.status))throw packExceptionError('PICK_RESIDUAL_SCOPE_INVALID');
  await trx('pack_order_sessions').where({shop_id:shopId,lasyncro_order_id:orderId,status:'active'}).forUpdate().select('id');
  const concurrent=await replay();if(concurrent)return concurrent;
  const orderState=await trx('order_warehouse_status').where({lasyncro_order_id:orderId}).forUpdate().first();
  if(!orderState||!['picked','packing'].includes(orderState.status)||(input.cycleId&&orderState.pack_verification_epoch!==input.cycleId))throw packExceptionError('PICK_RESIDUAL_SCOPE_INVALID');
  const source=await trx('pick_exceptions').where({shop_id:shopId,pick_batch_id:batchId,lasyncro_line_item_id:lineId,pick_exception_id:sourceExceptionId}).forUpdate().first();
  if(!source||source.resolved||!['item_missing','short_pick'].includes(source.exception_type)||source.raised_by===actorId)throw packExceptionError('PICK_RESIDUAL_SCOPE_INVALID');
  const balance=await inspectPackResidualReservation(trx,input);
  if(!balance.settlement_required||Number(source.quantity_required)-Number(source.quantity_found)!==balance.residual_quantity)throw packExceptionError('PICK_RESIDUAL_UNSUPPORTED_DISPOSITION');
  if(await trx('pick_residual_settlement_events').where({shop_id:shopId,allocation_id:balance.allocation_id}).first())throw packExceptionError('PICK_RESIDUAL_ALREADY_SETTLED');
  const allocation=await trx('pick_reservation_allocations').where({shop_id:shopId,allocation_id:balance.allocation_id}).first();
  if(!allocation)throw packExceptionError('PICK_RESIDUAL_SCOPE_INVALID');
  const peek=await trx('inventory_recount_lines').where({shop_id:shopId,recount_line_id:recountLineId}).first('recount_task_id');
  if(!peek)throw packExceptionError('PICK_RESIDUAL_EVIDENCE_INVALID');
  const task=await trx('inventory_recount_tasks').where({shop_id:shopId,recount_task_id:peek.recount_task_id}).forUpdate().first();
  const count=await trx('inventory_recount_lines').where({shop_id:shopId,recount_line_id:recountLineId,recount_task_id:peek.recount_task_id}).forUpdate().first();
  const q=balance.residual_quantity;
  if(!task||!count||!['manual_review','committed'].includes(task.status)||!task.reviewed_by||task.reviewed_by===count.counted_by
    || count.counted_by===actorId || count.variance_reason!=='shrinkage'||Number(count.variance)!==-q
    || count.lasyncro_variant_id!==allocation.lasyncro_variant_id||count.location_code!==allocation.location_code
    || !count.counted_at || !count.window_computed_at || Number(count.window_delta)!==0
    || new Date(count.counted_at).getTime()<new Date(source.raised_at).getTime())throw packExceptionError('PICK_RESIDUAL_EVIDENCE_INVALID');
  if(await trx('inventory_recount_lines').where({shop_id:shopId,recount_of_line_id:recountLineId}).first('recount_line_id'))throw packExceptionError('PICK_RESIDUAL_EVIDENCE_INVALID');
  const accounted=!!count.inventory_movement_id;
  if(!accounted) {
    // Existing commitRecount excludes every escalated count line. Require that
    // transfer of correction ownership; never race or duplicate its correction.
    const owners=await trx('problem_center_tasks').where({shop_id:shopId,source:'count',source_exception_id:recountLineId}).forUpdate().select('problem_task_id','status','quantity');
    if(task.status!=='manual_review'||owners.length!==1||!['open','investigating'].includes(owners[0].status)||Number(owners[0].quantity)!==q)throw packExceptionError('PICK_RESIDUAL_CORRECTION_OWNERSHIP_REQUIRED');
  } else {
    const correction=await trx('inventory_movements').where({shop_id:shopId,lasyncro_inventory_movement_id:count.inventory_movement_id,
      lasyncro_variant_id:allocation.lasyncro_variant_id,location_code:allocation.location_code,movement_type:'reconciliation_correction',
      reference_type:'recount_line',reference_id:recountLineId,quantity_delta:-q}).first('lasyncro_inventory_movement_id');
    if(task.status!=='committed'||!correction)throw packExceptionError('PICK_RESIDUAL_EVIDENCE_INVALID');
  }
  // Existing downstream order: exact units (sorted) before inventory truth.
  const units=await trx('inventory_units').where({shop_id:shopId,lasyncro_variant_id:allocation.lasyncro_variant_id})
    .whereIn('status',['received','stowed']).where((u:Knex.QueryBuilder)=>{
      u.where('current_location_code',allocation.location_code);
      if(allocation.location_code===rootLocationCode(shopId))u.orWhere((v:Knex.QueryBuilder)=>v.where({status:'received'}).whereNull('current_location_code'));
    }).orderBy('lasyncro_unit_id').forUpdate().pluck('lasyncro_unit_id');
  const truth=await trx('inventory_truth').where({shop_id:shopId,lasyncro_variant_id:allocation.lasyncro_variant_id,location_code:allocation.location_code}).forUpdate().first();
  if(!truth)throw packExceptionError('PICK_RESIDUAL_EVIDENCE_INVALID');
  // Aggregate counts do not attribute a shared deficit among allocations.
  // Source truth is locked, so canonical reservation creation cannot introduce
  // another committed owner while this exclusive-source proof is consumed.
  const competingAllocations=await trx('pick_reservation_allocations').where({shop_id:shopId,
    lasyncro_variant_id:allocation.lasyncro_variant_id,location_code:allocation.location_code})
    .whereNot('allocation_id',balance.allocation_id).select('allocation_id');
  if(competingAllocations.length)throw packExceptionError('PICK_RESIDUAL_SHARED_DEFICIT_UNSUPPORTED');
  const movements=trx('inventory_movements').where({shop_id:shopId,lasyncro_variant_id:allocation.lasyncro_variant_id,location_code:allocation.location_code})
    .where('occurred_at','>=',count.counted_at).whereNotIn('movement_type',['reservation_hold','reservation_release','sale']);
  if(accounted)movements.whereNot('lasyncro_inventory_movement_id',count.inventory_movement_id);
  if(await movements.first('lasyncro_inventory_movement_id'))throw packExceptionError('PICK_RESIDUAL_STALE_PHYSICAL_EVIDENCE');
  const plan=planMissingResidualSettlement({onHand:Number(truth.on_hand_quantity),reserved:Number(truth.reserved_quantity),available:Number(truth.available_quantity),
    residual:q,counted:Number(count.counted_quantity),alreadyAccounted:accounted,liveStockUnitIds:units});
  const lossId=accounted?count.inventory_movement_id:uuidv5(`${shopId}:${balance.allocation_id}:missing-loss`,NS);
  const releaseId=uuidv5(`${shopId}:${balance.allocation_id}:residual-release`,NS);
  const now=new Date();
  await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
  const common={shop_id:shopId,lasyncro_variant_id:allocation.lasyncro_variant_id,location_code:allocation.location_code,
    platform:'wms',occurred_at:now,operator_id:actorId,triggered_by:'pick_residual_settlement'};
  if(plan.lossDebit)await trx('inventory_movements').insert({...common,lasyncro_inventory_movement_id:lossId,device_event_id:lossId,
    movement_type:'shrinkage',quantity_delta:-q,reference_type:'pick_residual_settlement',reference_id:deviceEventId});
  // Reuse allocation-scoped release identity so canonical residual readers and
  // competing cancellation/full-Pick writers cannot release it a second time.
  await trx('inventory_movements').insert({...common,lasyncro_inventory_movement_id:releaseId,device_event_id:releaseId,
    movement_type:'reservation_release',quantity_delta:-q,reference_type:'pick_reservation_allocation',reference_id:balance.allocation_id});
  const changed=await trx('inventory_truth').where({shop_id:shopId,lasyncro_variant_id:allocation.lasyncro_variant_id,location_code:allocation.location_code,
    on_hand_quantity:truth.on_hand_quantity,reserved_quantity:truth.reserved_quantity,available_quantity:truth.available_quantity})
    .update({on_hand_quantity:plan.onHand,reserved_quantity:plan.reserved,available_quantity:plan.available,updated_at:now,last_evaluated_at:now});
  if(changed!==1)throw packExceptionError('PICK_RESIDUAL_CONCURRENT_CHANGE');
  const result={allocation_id:balance.allocation_id,residual_before:q,residual_after:0,loss_movement_id:lossId,reservation_release_movement_id:releaseId,
    loss_already_accounted:accounted,on_hand:plan.onHand,reserved:plan.reserved,available:plan.available};
  await trx('pick_residual_settlement_events').insert({shop_id:shopId,device_event_id:deviceEventId,payload_fingerprint:fingerprint,
    allocation_id:balance.allocation_id,operation_id:input.operationId??deviceEventId,source_exception_id:sourceExceptionId,cycle_id:input.cycleId??null,recount_line_id:recountLineId,
    lasyncro_order_id:orderId,pick_batch_id:batchId,lasyncro_line_item_id:lineId,lasyncro_variant_id:allocation.lasyncro_variant_id,
    source_location:allocation.location_code,disposition:'confirmed_missing',quantity:q,residual_before:q,residual_after:0,
    requester_id:source.raised_by,resolver_id:actorId,authority,loss_movement_id:lossId,reservation_release_movement_id:releaseId,
    loss_already_accounted:accounted,evidence:JSON.stringify({version:1,request:input,allocation,source,count,recount_task:task,balance,stock_unit_ids:units,truth_before:truth}),result:JSON.stringify(result)});
  // Settling a loss that was already counted can free stock for waiting orders.
  await enqueueShopSnapshotJob(trx,shopId);
  return {...result,replayed:false};
}
