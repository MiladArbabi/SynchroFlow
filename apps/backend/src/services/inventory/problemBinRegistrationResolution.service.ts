import { assertScanActOperationOpen } from './scanActTerminalNoncommitment.service.js';
import { productIdentity, quantityRestrictions } from '../wms/freeStow.service.js';
import { assertRegistrationHierarchy, assertProblemBinBacking, registrationEnabled, cohortMembershipFingerprint } from './problemBinRegistration.service.js';
import type { Knex } from 'knex';
import { v5 as uuidv5 } from 'uuid';
import { requireProblemCenterAccess } from '../permissions/problemCenterAccess.service.js';
import { assertLossDecisionAuthority } from './problemBinResolution.service.js';
import { resolveLocationIdentity } from '../wms/locationIdentity.service.js';
import { lockStowDestinationHierarchy, assertStowDestinationEligible } from '../wms/stowDestinationEligibility.service.js';
import { assertStowLocationCapacity, isLocationCapacityEnforced } from '../wms/stowLocationCapacity.service.js';
import { problemBinError } from './problemBinQuarantine.service.js';
import { writeAuditLog } from '../audit/operatorAudit.service.js';
export interface ExactSettlementBody { operation_id: string; registration_id: string; action: 'release' | 'write_off'; problem_bin_scan: string; lasyncro_unit_id: string; destination_scan?: string; write_off_reason?: 'damaged' | 'defective' }
const NS = 'b1d6c0de-5e2a-4b8f-8c3a-0f4e7d9a2c61';
export async function settleExactRegistration(trx: Knex.Transaction, shopId: number, actorId: number, body: ExactSettlementBody) {
  if (!registrationEnabled()) throw problemBinError('PROBLEM_BIN_REGISTRATION_DISABLED');
  await lockStowDestinationHierarchy(trx,shopId);
  const authority = await requireProblemCenterAccess(trx,shopId,actorId);
  await assertScanActOperationOpen(trx,shopId,actorId,'problem-bin-registration-settlement',body.operation_id);
  const prior = await trx('problem_bin_registration_resolutions').where({shop_id:shopId,operation_id:body.operation_id}).first();
  if (prior) {
    if (prior.operator_id !== actorId || Object.keys(prior.request).length !== Object.keys(body).length || Object.entries(body).some(([k,v])=>prior.request[k]!==v)) throw problemBinError('PROBLEM_BIN_REPLAY_CONFLICT');
    return prior.result;
  }
  // Replay of this actor's own receipt writes nothing; every NEW loss decision
  // needs current owner/admin authority, before any read-for-write or write.
  if (body.action === 'write_off') assertLossDecisionAuthority(authority);
  const reg = await trx('problem_bin_registration_operations').where({shop_id:shopId,operation_id:body.registration_id}).first();
  if (!reg || reg.lasyncro_unit_id !== body.lasyncro_unit_id) throw problemBinError('PROBLEM_BIN_REGISTRATION_NOT_FOUND',404);
  if (reg.result.custody_basis === 'outbound') {
    throw problemBinError('PACK_OUTBOUND_ATOMIC_RESOLUTION_REQUIRED',409);
  }
  const unit = await trx('inventory_units').where({shop_id:shopId,lasyncro_unit_id:body.lasyncro_unit_id}).forUpdate().first('*');
  if (await trx('problem_bin_registration_resolutions').where({shop_id:shopId,registration_id:body.registration_id}).first()) throw problemBinError('PROBLEM_BIN_ALREADY_SETTLED');
  const bin = reg.result.problem_bin_location;
  if (!unit || unit.status !== 'quarantined' || unit.current_location_code !== bin || unit.lasyncro_variant_id !== reg.result.variant_id || unit.held_placed_at != null) throw problemBinError('PROBLEM_BIN_CUSTODY_MISMATCH');
  if ((await resolveLocationIdentity(trx,shopId,body.problem_bin_scan))?.location_code !== bin) throw problemBinError('PROBLEM_BIN_SCAN_MISMATCH');
  let destination: string | null = null;
  if (body.action === 'release') {
    const dest = await resolveLocationIdentity(trx,shopId,body.destination_scan!);
    const settings = await trx('shop_wms_settings').where({shop_id:shopId}).first('problem_bin_location');
    if (!dest?.active || dest.type !== 'bin' || !['pick','storage'].includes(dest.zone_type) || dest.location_code === bin || settings?.problem_bin_location === dest.location_code) throw problemBinError('PROBLEM_BIN_DESTINATION_INELIGIBLE');
    const origin = await trx('warehouse_locations').where({shop_id:shopId,location_code:bin}).first('warehouse_id');
    if (!origin?.warehouse_id || origin.warehouse_id !== dest.warehouse_id) throw problemBinError('PROBLEM_BIN_WAREHOUSE_MISMATCH');
    await assertStowDestinationEligible(trx,shopId,dest.location_code);
    await assertStowLocationCapacity(trx,{shopId,locationCode:dest.location_code,incomingQuantity:1,enforced:await isLocationCapacityEnforced(trx,shopId)});
    await assertRegistrationHierarchy(trx,shopId,dest.location_code);
    destination = dest.location_code;
  }
  const variantId = unit.lasyncro_variant_id;
  const codes = destination ? [bin,destination] : [bin];
  const recount = await trx('inventory_recount_lines as l').join('inventory_recount_tasks as t','t.recount_task_id','l.recount_task_id').where({'t.shop_id':shopId,'l.lasyncro_variant_id':variantId}).whereIn('l.location_code',codes).whereIn('t.status',['dispatched','claimed','counting','manual_review']).first();
  if (recount) throw problemBinError('PROBLEM_BIN_UNDER_RECOUNT');
  await trx('inventory_truth').where({shop_id:shopId,lasyncro_variant_id:variantId}).whereIn('location_code',codes).orderBy('location_code').forUpdate().select('*');
  await assertProblemBinBacking(trx,shopId,variantId,bin);
  const now = new Date();
  const debit = await trx('inventory_truth').where({shop_id:shopId,lasyncro_variant_id:variantId,location_code:bin}).where('on_hand_quantity','>=',1).where('reserved_quantity',0).where('committed_quantity',0).update({on_hand_quantity:trx.raw('on_hand_quantity - 1'),available_quantity:trx.raw('GREATEST(0,on_hand_quantity - 1 - reserved_quantity)'),updated_at:now,last_evaluated_at:now});
  if (debit !== 1) throw problemBinError('PROBLEM_BIN_STOCK_MISSING');
  if (destination) await trx('inventory_truth').insert({shop_id:shopId,lasyncro_variant_id:variantId,location_code:destination,on_hand_quantity:1,available_quantity:1,reserved_quantity:0,committed_quantity:0,last_evaluated_at:now}).onConflict(['shop_id','lasyncro_variant_id','location_code']).merge({on_hand_quantity:trx.raw('inventory_truth.on_hand_quantity + 1'),available_quantity:trx.raw('GREATEST(0,inventory_truth.on_hand_quantity + 1 - inventory_truth.reserved_quantity)'),updated_at:now,last_evaluated_at:now});
  const legs: Array<[string,string,number]> = destination ? [['debit',bin,-1],['credit',destination,1]] : [['damage',bin,-1]];
  for (const [leg,code,delta] of legs) {
    const id = uuidv5(`${shopId}:${body.operation_id}:${leg}`,NS);
    await trx('inventory_movements').insert({lasyncro_inventory_movement_id:id,device_event_id:uuidv5(`${id}:device`,NS),shop_id:shopId,lasyncro_variant_id:variantId,movement_type:destination?'location_transfer':'damage',quantity_delta:delta,location_code:code,reference_type:destination?'problem_bin_registration_release':'problem_bin_registration_write_off',reference_id:body.operation_id,platform:'wms',triggered_by:'problem_bin',operator_id:actorId,occurred_at:now});
  }
  const result = {context:'problem_bin_registration_resolution',operation_id:body.operation_id,registration_id:body.registration_id,lasyncro_unit_id:body.lasyncro_unit_id,problem_bin_location:bin,destination_location:destination,outcome:destination?'released':'written_off',quantity:1,remaining_quantity:0,authority};
  await trx('problem_bin_registration_resolutions').insert({shop_id:shopId,operation_id:body.operation_id,registration_id:body.registration_id,operator_id:actorId,request:body,result});
  await trx('inventory_units').where({shop_id:shopId,lasyncro_unit_id:body.lasyncro_unit_id}).update({status:destination?'stowed':'written_off',current_location_code:destination,quarantined_from_location:null,quarantined_from_status:null,updated_at:now});
  await writeAuditLog(trx,{shopId,operatorId:actorId,actionType:destination?'problem_bin_release':'problem_bin_write_off',entityType:'inventory_unit',entityId:body.lasyncro_unit_id,metadata:result});
  return result;
}

export interface AggregateSettlementBody {
 operation_id:string; registration_id:string; mode:'quantity'; representation:'aggregate_counted'; variant_id:string;
 action:'release'|'write_off'; problem_bin_scan:string; product_scan:string; quantity:number; expected_version:number;
 destination_scan?:string; write_off_reason?:'damaged'|'defective';
}
export interface AggregateBalance {original_quantity:number;remaining_quantity:number;released_quantity:number;written_off_quantity:number;version:number}
const settlementUuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const settlementScan=(x:unknown):x is string=>typeof x==='string'&&x.length>0&&x.length<=255&&x===x.trim()&&!/[\u0000-\u001f\u007f]/.test(x);
export function parseAggregateSettlement(value:unknown):AggregateSettlementBody|null {
 if(!value||typeof value!=='object'||Array.isArray(value))return null;
 const b=value as AggregateSettlementBody;
 const keys=b.action==='release'?'action,destination_scan,expected_version,mode,operation_id,problem_bin_scan,product_scan,quantity,registration_id,representation,variant_id':'action,expected_version,mode,operation_id,problem_bin_scan,product_scan,quantity,registration_id,representation,variant_id,write_off_reason';
 return Object.keys(b).sort().join(',')===keys&&b.mode==='quantity'&&b.representation==='aggregate_counted'
  && [b.operation_id,b.registration_id,b.variant_id].every(x=>typeof x==='string'&&settlementUuid.test(x))
  && settlementScan(b.problem_bin_scan)&&settlementScan(b.product_scan)&&!/^(LSU|LSO)-/.test(b.product_scan)
  && Number.isSafeInteger(b.quantity)&&b.quantity>0&&b.quantity<=2147483647
  && Number.isSafeInteger(b.expected_version)&&b.expected_version>=0&&b.expected_version<2147483647
  && (b.action==='release'?settlementScan(b.destination_scan):b.action==='write_off'&&['damaged','defective'].includes(b.write_off_reason??''))?b:null;
}
/** Pure guarded transition shared by the writer and its immutable receipt. */
export function aggregateSettlementTransition(balance:AggregateBalance,body:Pick<AggregateSettlementBody,'quantity'|'expected_version'|'action'>):AggregateBalance {
 const values=[balance.original_quantity,balance.remaining_quantity,balance.released_quantity,balance.written_off_quantity,balance.version];
 if(values.some(x=>!Number.isSafeInteger(x)||x<0||x>2147483647)||balance.original_quantity<=0
  ||balance.original_quantity!==balance.remaining_quantity+balance.released_quantity+balance.written_off_quantity)throw problemBinError('PROBLEM_BIN_BALANCE_INVALID');
 if(!Number.isSafeInteger(body.quantity)||body.quantity<=0||body.quantity>2147483647||!['release','write_off'].includes(body.action))throw problemBinError('PROBLEM_BIN_QUANTITY_INVALID',400);
 if(!Number.isSafeInteger(body.expected_version)||body.expected_version!==balance.version||balance.version>=2147483647)throw problemBinError('PROBLEM_BIN_BALANCE_STALE');
 if(body.quantity>balance.remaining_quantity)throw problemBinError('PROBLEM_BIN_BALANCE_OVERDRAW');
 return {...balance,remaining_quantity:balance.remaining_quantity-body.quantity,released_quantity:balance.released_quantity+(body.action==='release'?body.quantity:0),written_off_quantity:balance.written_off_quantity+(body.action==='write_off'?body.quantity:0),version:balance.version+1};
}
export async function settleAggregateRegistration(trx:Knex.Transaction,shopId:number,actorId:number,body:AggregateSettlementBody) {
 if(!registrationEnabled())throw problemBinError('PROBLEM_BIN_REGISTRATION_DISABLED');
 if(!parseAggregateSettlement(body))throw problemBinError('INVALID_AGGREGATE_SETTLEMENT',400);
 await lockStowDestinationHierarchy(trx,shopId);
 const authority=await requireProblemCenterAccess(trx,shopId,actorId);
 await assertScanActOperationOpen(trx,shopId,actorId,'problem-bin-registration-settlement',body.operation_id);
 const prior=await trx('problem_bin_registration_resolutions').where({shop_id:shopId,operation_id:body.operation_id}).first();
 if(prior){if(prior.operator_id!==actorId||Object.keys(prior.request).length!==Object.keys(body).length||Object.entries(body).some(([k,v])=>prior.request[k]!==v))throw problemBinError('PROBLEM_BIN_REPLAY_CONFLICT');return prior.result;}
 // Replay writes nothing; a NEW loss decision needs current owner/admin authority.
 if(body.action==='write_off')assertLossDecisionAuthority(authority);
 const reg=await trx('problem_bin_registration_operations').where({shop_id:shopId,operation_id:body.registration_id}).first();
 if(!reg||reg.lasyncro_unit_id!==null||reg.request.representation!=='aggregate_counted'||reg.result.variant_id!==body.variant_id)throw problemBinError('PROBLEM_BIN_REGISTRATION_NOT_FOUND',404);
 const balance=await trx('problem_bin_registration_balances').where({shop_id:shopId,registration_id:body.registration_id}).forUpdate().first();
 if(!balance)throw problemBinError('PROBLEM_BIN_BALANCE_INVALID');
 const next=aggregateSettlementTransition(balance,body),bin=reg.result.problem_bin_location as string;
 const origin=await resolveLocationIdentity(trx,shopId,body.problem_bin_scan);
 if(!origin?.active||origin.type!=='bin'||origin.zone_type!=='problem'||origin.location_code!==bin)throw problemBinError('PROBLEM_BIN_SCAN_MISMATCH');
 await assertStowDestinationEligible(trx,shopId,bin);await assertRegistrationHierarchy(trx,shopId,bin);
 let destination:string|null=null;
 if(body.action==='release'){
  const dest=await resolveLocationIdentity(trx,shopId,body.destination_scan!);
  if(!dest?.active||dest.type!=='bin'||!['pick','storage'].includes(dest.zone_type)||dest.location_code===bin||dest.warehouse_id!==origin.warehouse_id)throw problemBinError('PROBLEM_BIN_DESTINATION_INELIGIBLE');
  await assertStowDestinationEligible(trx,shopId,dest.location_code);await assertRegistrationHierarchy(trx,shopId,dest.location_code);
  await assertStowLocationCapacity(trx,{shopId,locationCode:dest.location_code,incomingQuantity:body.quantity,enforced:await isLocationCapacityEnforced(trx,shopId)});
  destination=dest.location_code;
 }
 const codes=destination?[bin,destination]:[bin];
 await quantityRestrictions(trx,shopId,body.variant_id,codes);
 const stock=await trx('inventory_truth').where({shop_id:shopId,lasyncro_variant_id:body.variant_id}).whereIn('location_code',codes).orderBy('location_code').forUpdate().select('*');
 const variant=await trx('variants').where({shop_id:shopId,lasyncro_variant_id:body.variant_id}).forUpdate().noWait().first();
 if(!variant||await productIdentity(trx,shopId,body.product_scan)!==body.variant_id||await trx('inventory_units').where({shop_id:shopId,lasyncro_variant_id:body.variant_id}).first())throw problemBinError('PROBLEM_BIN_AGGREGATE_IDENTITY_UNPROVEN');
 // Re-read ownership after the insertion fence and any truth-lock wait.
 await quantityRestrictions(trx,shopId,body.variant_id,codes);
 await trx.raw('SELECT assert_problem_bin_aggregate_backing(?,?::uuid,?)',[shopId,body.variant_id,bin]);
 await trx.raw('SELECT assert_problem_bin_aggregate_settlement_origin(?,?::uuid,?,?::uuid)',[shopId,body.variant_id,bin,reg.result.count_anchor]);
 const binStock=stock.find(r=>r.location_code===bin),destStock=stock.find(r=>r.location_code===destination);
 if(!binStock||Number(binStock.on_hand_quantity)<body.quantity||Number(binStock.available_quantity)!==Number(binStock.on_hand_quantity)||Number(binStock.reserved_quantity)!==0||Number(binStock.committed_quantity)!==0)throw problemBinError('PROBLEM_BIN_CUSTODY_MISMATCH');
 const destBefore=Number(destStock?.on_hand_quantity??0);
 if(destination){if(!Number.isSafeInteger(destBefore)||destBefore<0||destBefore+body.quantity>2147483647)throw problemBinError('PROBLEM_BIN_DESTINATION_INELIGIBLE');
  await trx.raw('SELECT assert_problem_bin_aggregate_destination(?,?::uuid,?,?::uuid,?,NULL)',[shopId,body.variant_id,destination,reg.result.count_anchor,destBefore]);}
 const now=new Date(),q=body.quantity;
 const debit=await trx('inventory_truth').where({shop_id:shopId,lasyncro_variant_id:body.variant_id,location_code:bin,on_hand_quantity:Number(binStock.on_hand_quantity),available_quantity:Number(binStock.on_hand_quantity),reserved_quantity:0,committed_quantity:0})
  .update({on_hand_quantity:trx.raw('on_hand_quantity - ?',[q]),available_quantity:trx.raw('available_quantity - ?',[q]),updated_at:now,last_evaluated_at:now});
 if(debit!==1)throw problemBinError('PROBLEM_BIN_STOCK_CHANGED');
 if(destination)await trx('inventory_truth').insert({shop_id:shopId,lasyncro_variant_id:body.variant_id,location_code:destination,on_hand_quantity:q,available_quantity:q,reserved_quantity:0,committed_quantity:0,last_evaluated_at:now})
  .onConflict(['shop_id','lasyncro_variant_id','location_code']).merge({on_hand_quantity:trx.raw('inventory_truth.on_hand_quantity + ?',[q]),available_quantity:trx.raw('inventory_truth.available_quantity + ?',[q]),updated_at:now,last_evaluated_at:now});
 const movementIds:string[]=[];
 const legs:Array<[string,string,number]>=destination?[['debit',bin,-q],['credit',destination,q]]:[['damage',bin,-q]];
 for(const [leg,location,delta] of legs){const id=uuidv5(`${shopId}:${body.operation_id}:${leg}`,NS);movementIds.push(id);
  await trx('inventory_movements').insert({lasyncro_inventory_movement_id:id,device_event_id:uuidv5(`${id}:device`,NS),shop_id:shopId,lasyncro_variant_id:body.variant_id,movement_type:destination?'location_transfer':'damage',quantity_delta:delta,location_code:location,reference_type:destination?'problem_bin_registration_release':'problem_bin_registration_write_off',reference_id:body.operation_id,platform:'wms',triggered_by:'problem_bin',operator_id:actorId,occurred_at:now});}
 const result={context:'problem_bin_registration_resolution',operation_id:body.operation_id,registration_id:body.registration_id,mode:'quantity',representation:'aggregate_counted',variant_id:body.variant_id,count_anchor:reg.result.count_anchor,problem_bin_location:bin,destination_location:destination,
  outcome:destination?'released':'written_off',quantity:q,original_quantity:next.original_quantity,remaining_quantity:next.remaining_quantity,released_quantity:next.released_quantity,written_off_quantity:next.written_off_quantity,balance_version:next.version,expected_version:body.expected_version,authority,movement_ids:movementIds,
  problem_bin_quantity_before:Number(binStock.on_hand_quantity),destination_quantity_before:destination?destBefore:null};
 // Database validation locks this exact lot and advances only its balance in
 // the receipt INSERT's AFTER trigger. Any failure rolls back all effects.
 await trx('problem_bin_registration_resolutions').insert({shop_id:shopId,operation_id:body.operation_id,registration_id:body.registration_id,operator_id:actorId,request:body,result});
 await writeAuditLog(trx,{shopId,operatorId:actorId,actionType:destination?'problem_bin_release':'problem_bin_write_off',entityType:'variant',entityId:body.variant_id,metadata:result});
 return result;
}


/** A whole-cohort request binds the immutable registration membership, never a client-selected subset. */
export interface CohortSettlementBody extends Omit<AggregateSettlementBody,'representation'> {
 representation:'whole_cohort';member_ids:string[];cohort_fingerprint:string;
}
// A registration-bounded membership needs headroom for destination/action/version
// and the settlement counters. These limits apply only to the new cohort contract.
export const COHORT_SETTLEMENT_REQUEST_BYTES=16384;
export const COHORT_SETTLEMENT_RECEIPT_BYTES=32768;
export function parseCohortSettlement(value:unknown):CohortSettlementBody|null {
 if(!value||typeof value!=='object'||Array.isArray(value))return null;
 const b=value as CohortSettlementBody;
 const {member_ids,cohort_fingerprint,...base}=b;
 if(!parseAggregateSettlement({...base,representation:'aggregate_counted'})||b.representation!=='whole_cohort'
  ||!Array.isArray(member_ids)||member_ids.length!==b.quantity||new Set(member_ids).size!==member_ids.length
  ||member_ids.some(id=>typeof id!=='string'||!settlementUuid.test(id))||JSON.stringify(member_ids)!==JSON.stringify([...member_ids].sort())
  ||cohort_fingerprint!==cohortMembershipFingerprint(member_ids)||Buffer.byteLength(JSON.stringify(b),'utf8')>COHORT_SETTLEMENT_REQUEST_BYTES)return null;
 return b;
}
export function cohortSettlementTransition(balance:AggregateBalance,body:Pick<CohortSettlementBody,'quantity'|'expected_version'|'action'>):AggregateBalance {
 if(body.quantity!==balance.original_quantity||balance.remaining_quantity!==balance.original_quantity||balance.released_quantity!==0||balance.written_off_quantity!==0)throw problemBinError('PROBLEM_BIN_WHOLE_COHORT_REQUIRED');
 return aggregateSettlementTransition(balance,body);
}
export function validateCohortSettlementMembership(reg:any,members:any[],units:any[],body:CohortSettlementBody):void {
 const ids=members.map(m=>m.unit_id);
 if(reg.request.representation!=='whole_cohort'||reg.request.quantity!==body.quantity||JSON.stringify(ids)!==JSON.stringify(reg.request.member_ids)
  ||JSON.stringify(ids)!==JSON.stringify(body.member_ids)||cohortMembershipFingerprint(ids)!==body.cohort_fingerprint||reg.request.cohort_fingerprint!==body.cohort_fingerprint
  ||members.length!==body.quantity||units.length!==members.length||new Set(ids).size!==members.length
  ||members.some((m,i)=>{const u=units[i];return !u||u.id!==m.unit_id||u.lasyncro_unit_id!==m.lasyncro_unit_id||u.lasyncro_variant_id!==body.variant_id||m.lasyncro_variant_id!==body.variant_id
   ||m.cohort_fingerprint!==body.cohort_fingerprint||u.status!=='quarantined'||u.current_location_code!==reg.result.problem_bin_location
   ||u.quarantined_from_location!==m.source_location||u.quarantined_from_status!==m.source_status
   ||u.receive_job_line_id!==m.receive_job_line_id||u.recount_line_id!==m.recount_line_id
   ||u.identity_unverified!==false||u.label_printed_at!=null||Number(u.reprint_count)!==0||u.held_placed_at!=null;}))throw problemBinError('PROBLEM_BIN_COHORT_MEMBERSHIP_CHANGED');
}
export async function settleCohortRegistration(trx:Knex.Transaction,shopId:number,actorId:number,body:CohortSettlementBody) {
 if(!registrationEnabled())throw problemBinError('PROBLEM_BIN_REGISTRATION_DISABLED');
 if(!parseCohortSettlement(body))throw problemBinError('INVALID_COHORT_SETTLEMENT',400);
 await lockStowDestinationHierarchy(trx,shopId);
 const authority=await requireProblemCenterAccess(trx,shopId,actorId);
 await assertScanActOperationOpen(trx,shopId,actorId,'problem-bin-registration-settlement',body.operation_id);
 const prior=await trx('problem_bin_registration_resolutions').where({shop_id:shopId,operation_id:body.operation_id}).first();
 if(prior){if(prior.operator_id!==actorId||Object.keys(prior.request).length!==Object.keys(body).length||Object.entries(body).some(([k,v])=>JSON.stringify(prior.request[k])!==JSON.stringify(v)))throw problemBinError('PROBLEM_BIN_REPLAY_CONFLICT');return prior.result;}
 // Replay writes nothing; a NEW loss decision needs current owner/admin authority.
 if(body.action==='write_off')assertLossDecisionAuthority(authority);
 const reg=await trx('problem_bin_registration_operations').where({shop_id:shopId,operation_id:body.registration_id}).first();
 if(!reg||reg.lasyncro_unit_id!==null||reg.request.representation!=='whole_cohort'||reg.result.variant_id!==body.variant_id)throw problemBinError('PROBLEM_BIN_REGISTRATION_NOT_FOUND',404);
 const balance=await trx('problem_bin_registration_balances').where({shop_id:shopId,registration_id:body.registration_id}).forUpdate().first();
 if(!balance)throw problemBinError('PROBLEM_BIN_BALANCE_INVALID');
 const next=cohortSettlementTransition(balance,body),bin=reg.result.problem_bin_location as string;
 const origin=await resolveLocationIdentity(trx,shopId,body.problem_bin_scan);
 if(!origin?.active||origin.type!=='bin'||origin.zone_type!=='problem'||origin.location_code!==bin)throw problemBinError('PROBLEM_BIN_SCAN_MISMATCH');
 await assertStowDestinationEligible(trx,shopId,bin);await assertRegistrationHierarchy(trx,shopId,bin);
 let destination:string|null=null;
 if(body.action==='release'){
  const dest=await resolveLocationIdentity(trx,shopId,body.destination_scan!);
  if(!dest?.active||dest.type!=='bin'||!['pick','storage'].includes(dest.zone_type)||dest.location_code===bin||dest.warehouse_id!==origin.warehouse_id)throw problemBinError('PROBLEM_BIN_DESTINATION_INELIGIBLE');
  await assertStowDestinationEligible(trx,shopId,dest.location_code);await assertRegistrationHierarchy(trx,shopId,dest.location_code);
  try {await assertStowLocationCapacity(trx,{shopId,locationCode:dest.location_code,incomingQuantity:body.quantity,enforced:await isLocationCapacityEnforced(trx,shopId)});}
  catch(e:any){if(e.code==='LOCATION_CAPACITY_EXCEEDED')throw problemBinError('LOCATION_CAPACITY_EXCEEDED');throw e;}
  destination=dest.location_code;
 }
 const codes=destination?[bin,destination]:[bin];
 // Canonical ownership/task locks precede original units, ordered truth and the variant insertion fence.
 await quantityRestrictions(trx,shopId,body.variant_id,codes);
 const members=await trx('problem_bin_registration_members').where({shop_id:shopId,registration_id:body.registration_id}).orderBy('unit_id').select('*');
 const units=await trx('inventory_units').where({shop_id:shopId}).whereIn('id',members.map(m=>m.unit_id)).orderBy('id').forUpdate().select('*');
 validateCohortSettlementMembership(reg,members,units,body);
 const stock=await trx('inventory_truth').where({shop_id:shopId,lasyncro_variant_id:body.variant_id}).whereIn('location_code',codes).orderBy('location_code').forUpdate().select('*');
 const variant=await trx('variants').where({shop_id:shopId,lasyncro_variant_id:body.variant_id}).forUpdate().noWait().first();
 if(!variant||await productIdentity(trx,shopId,body.product_scan)!==body.variant_id)throw problemBinError('PROBLEM_BIN_COHORT_IDENTITY_UNPROVEN');
 // Re-read ownership after the insertion fence and any truth-lock wait.
 await quantityRestrictions(trx,shopId,body.variant_id,codes);
 await trx.raw('SELECT assert_problem_bin_cohort_backing(?,?::uuid,?)',[shopId,body.variant_id,bin]);
 validateCohortSettlementMembership(reg,members,units,body);
 const binStock=stock.find(r=>r.location_code===bin),destStock=stock.find(r=>r.location_code===destination);
 if(!binStock||Number(binStock.on_hand_quantity)<body.quantity||Number(binStock.available_quantity)!==Number(binStock.on_hand_quantity)||Number(binStock.reserved_quantity)!==0||Number(binStock.committed_quantity)!==0)throw problemBinError('PROBLEM_BIN_CUSTODY_MISMATCH');
 const destBefore=Number(destStock?.on_hand_quantity??0);
 if(destination){if(!Number.isSafeInteger(destBefore)||destBefore<0||destBefore+body.quantity>2147483647)throw problemBinError('PROBLEM_BIN_DESTINATION_INELIGIBLE');
  await trx.raw('SELECT assert_problem_bin_cohort_destination(?,?::uuid,?,?)',[shopId,body.variant_id,destination,destBefore]);}
 const now=new Date(),q=body.quantity;
 const debit=await trx('inventory_truth').where({shop_id:shopId,lasyncro_variant_id:body.variant_id,location_code:bin,on_hand_quantity:Number(binStock.on_hand_quantity),available_quantity:Number(binStock.on_hand_quantity),reserved_quantity:0,committed_quantity:0})
  .update({on_hand_quantity:trx.raw('on_hand_quantity - ?',[q]),available_quantity:trx.raw('available_quantity - ?',[q]),updated_at:now,last_evaluated_at:now});
 if(debit!==1)throw problemBinError('PROBLEM_BIN_STOCK_CHANGED');
 if(destination)await trx('inventory_truth').insert({shop_id:shopId,lasyncro_variant_id:body.variant_id,location_code:destination,on_hand_quantity:q,available_quantity:q,reserved_quantity:0,committed_quantity:0,last_evaluated_at:now})
  .onConflict(['shop_id','lasyncro_variant_id','location_code']).merge({on_hand_quantity:trx.raw('inventory_truth.on_hand_quantity + ?',[q]),available_quantity:trx.raw('inventory_truth.available_quantity + ?',[q]),updated_at:now,last_evaluated_at:now});
 const movementIds:string[]=[];
 const legs:Array<[string,string,number]>=destination?[['debit',bin,-q],['credit',destination,q]]:[['damage',bin,-q]];
 for(const [leg,location,delta] of legs){const id=uuidv5(`${shopId}:${body.operation_id}:${leg}`,NS);movementIds.push(id);
  await trx('inventory_movements').insert({lasyncro_inventory_movement_id:id,device_event_id:uuidv5(`${id}:device`,NS),shop_id:shopId,lasyncro_variant_id:body.variant_id,movement_type:destination?'location_transfer':'damage',quantity_delta:delta,location_code:location,reference_type:destination?'problem_bin_registration_release':'problem_bin_registration_write_off',reference_id:body.operation_id,platform:'wms',triggered_by:'problem_bin',operator_id:actorId,occurred_at:now});}
 const result={context:'problem_bin_registration_resolution',operation_id:body.operation_id,registration_id:body.registration_id,mode:'quantity',representation:'whole_cohort',variant_id:body.variant_id,member_ids:body.member_ids,cohort_fingerprint:body.cohort_fingerprint,problem_bin_location:bin,destination_location:destination,
  outcome:destination?'released':'written_off',quantity:q,original_quantity:next.original_quantity,remaining_quantity:next.remaining_quantity,released_quantity:next.released_quantity,written_off_quantity:next.written_off_quantity,balance_version:next.version,expected_version:body.expected_version,authority,movement_ids:movementIds,
  problem_bin_quantity_before:Number(binStock.on_hand_quantity),destination_quantity_before:destination?destBefore:null};
 if(Buffer.byteLength(JSON.stringify({status:'recorded',operation_identity:body.operation_id,operator_id:actorId,request:body,result}),'utf8')>COHORT_SETTLEMENT_RECEIPT_BYTES)throw problemBinError('PROBLEM_BIN_COHORT_RECEIPT_TOO_LARGE',413);
 // 0238 validates and settles every original member and this lot's balance in the receipt INSERT.
 await trx('problem_bin_registration_resolutions').insert({shop_id:shopId,operation_id:body.operation_id,registration_id:body.registration_id,operator_id:actorId,request:body,result});
 await writeAuditLog(trx,{shopId,operatorId:actorId,actionType:destination?'problem_bin_release':'problem_bin_write_off',entityType:'variant',entityId:body.variant_id,metadata:result});
 return result;
}
