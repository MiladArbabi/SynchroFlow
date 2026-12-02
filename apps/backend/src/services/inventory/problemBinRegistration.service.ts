import { createHash } from 'node:crypto';
import type { Knex } from 'knex';
import { v5 as uuidv5 } from 'uuid';
import { inspectProblemBinRegistrationSource, inspectProblemBinRegistrationQuantity, FREE_STOW_INT_MAX, FREE_STOW_REQUEST_BYTES, FREE_STOW_RECEIPT_BYTES, quantityRestrictions } from '../wms/freeStow.service.js';
import { resolveActiveProblemBin } from '../wms/receiveHeldCustody.service.js';
import { lockStowDestinationHierarchy, assertStowDestinationEligible } from '../wms/stowDestinationEligibility.service.js';
import { resolveLocationIdentity } from '../wms/locationIdentity.service.js';
import { problemBinError } from './problemBinQuarantine.service.js';
import { assertScanActOperationOpen } from './scanActTerminalNoncommitment.service.js';
import { writeAuditLog } from '../audit/operatorAudit.service.js';
export const registrationEnabled = () => process.env.PROBLEM_BIN_REGISTRATION_ENABLED === 'true';
const NS = '27bf2eb0-6084-45e4-8fab-383cc6ed92cb';
export interface ExactRegistrationBody { operation_id: string; mode: 'exact'; lasyncro_unit_id: string; problem_bin_location: string; custody_version: string }
export function parseExactRegistration(body: unknown): ExactRegistrationBody | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as ExactRegistrationBody;
  return Object.keys(b).sort().join(',') === 'custody_version,lasyncro_unit_id,mode,operation_id,problem_bin_location'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(b.operation_id)
    && b.mode === 'exact' && /^LSU-[A-Za-z0-9-]{1,16}$/.test(b.lasyncro_unit_id)
    && typeof b.problem_bin_location === 'string' && b.problem_bin_location.trim() === b.problem_bin_location && b.problem_bin_location.length > 0 && b.problem_bin_location.length <= 255
    && typeof b.custody_version === 'string' && b.custody_version.length > 0 && b.custody_version.length <= 255 ? b : null;
}
export async function assertRegistrationHierarchy(trx:Knex.Transaction,shopId:number,code:string) {
 const leaf=await trx('warehouse_locations').where({shop_id:shopId,location_code:code}).first();
 if(!leaf?.warehouse_id)throw problemBinError('PROBLEM_BIN_HIERARCHY_UNPROVEN');
 const warehouse=await trx('warehouses').where({shop_id:shopId,warehouse_id:leaf.warehouse_id,active:true}).forShare().first();
 if(!warehouse)throw problemBinError('PROBLEM_BIN_HIERARCHY_UNPROVEN');
 let node=leaf;const seen=new Set<string>();
 while(node){if(!node.active||node.warehouse_id!==leaf.warehouse_id||seen.has(node.location_code))throw problemBinError('PROBLEM_BIN_HIERARCHY_UNPROVEN');seen.add(node.location_code);
  if(!node.parent_location_code){if(node.type!=='warehouse'||node.location_code!==warehouse.root_location_code)throw problemBinError('PROBLEM_BIN_HIERARCHY_UNPROVEN');break;}
  node=await trx('warehouse_locations').where({shop_id:shopId,location_code:node.parent_location_code}).first();if(!node)throw problemBinError('PROBLEM_BIN_HIERARCHY_UNPROVEN');
 }
}
export async function assertProblemBinBacking(trx:Knex.Transaction,shopId:number,variantId:string,bin:string) {
 const stock=await trx('inventory_truth').where({shop_id:shopId,lasyncro_variant_id:variantId,location_code:bin}).forUpdate().first();
 const q=Number(stock?.on_hand_quantity??0);
 if(!Number.isSafeInteger(q)||q<0||Number(stock?.reserved_quantity??0)!==0||Number(stock?.committed_quantity??0)!==0||Number(stock?.available_quantity??0)!==q)throw problemBinError('PROBLEM_BIN_STOCK_INCONSISTENT');
 const ledger=await trx('inventory_movements').where({shop_id:shopId,lasyncro_variant_id:variantId,location_code:bin})
  .where(x=>x.whereIn('movement_type',['inbound_purchase','refund_return','manual_adjustment','opening_balance','opening_inventory_reconcile','location_transfer','pick_removal','fulfillment_removal','damage','shrinkage']).orWhere({movement_type:'sale',triggered_by:'pick_scan'}).orWhere(x=>x.where('movement_type','reconciliation_correction').whereRaw("COALESCE(reference_type,'') <> 'canonical_repair'").whereRaw("NOT (COALESCE(triggered_by,'')='inv_sale_backfill_01' AND reference_type='inventory_movement')"))).sum({q:'quantity_delta'}).first();
 if(Number(ledger?.q??0)!==q)throw problemBinError('PROBLEM_BIN_STOCK_INCONSISTENT');
 const units=await trx('inventory_units as u').where({'u.shop_id':shopId,'u.lasyncro_variant_id':variantId,'u.current_location_code':bin,'u.status':'quarantined'}).whereNull('u.held_placed_at').where(x=>x.whereExists(trx('problem_bin_registration_operations as r').select(trx.raw('1')).whereRaw('r.shop_id=u.shop_id AND r.lasyncro_unit_id=u.lasyncro_unit_id').whereRaw("r.result->>'problem_bin_location'=u.current_location_code").whereNotExists(trx('problem_bin_registration_resolutions as z').select(trx.raw('1')).whereRaw('z.shop_id=r.shop_id AND z.registration_id=r.operation_id'))).orWhereExists(trx('problem_bin_custody_events as e').join('problem_center_tasks as t',function(){this.on('t.shop_id','e.shop_id').andOn('t.problem_task_id','e.problem_task_id');}).select(trx.raw('1')).whereRaw('e.shop_id=u.shop_id AND e.lasyncro_unit_id=u.lasyncro_unit_id AND e.problem_bin_location=u.current_location_code').whereIn('t.status',['open','investigating'])))
  .whereNotExists(
    trx('problem_bin_registration_operations as outbound')
      .select(trx.raw('1'))
      .whereRaw('outbound.shop_id=u.shop_id')
      .whereRaw('outbound.lasyncro_unit_id=u.lasyncro_unit_id')
      .whereRaw("outbound.result->>'custody_basis'='outbound'")
      .whereRaw("outbound.result->>'problem_bin_location'=u.current_location_code")
      .whereNotExists(
        trx('problem_bin_registration_resolutions as settled')
          .select(trx.raw('1'))
          .whereRaw('settled.shop_id=outbound.shop_id')
          .whereRaw('settled.registration_id=outbound.operation_id')
      )
  ).count({q:'u.id'}).first();
 if(Number(units?.q??0)!==q)throw problemBinError('PROBLEM_BIN_BACKING_UNEXPLAINED');
}
interface OutboundPickProof {
  pick_scan_id: string;
  pick_batch_id: string;
  allocation_id: string;
  order_id: string;
  line_item_id: string;
  variant_id: string;
  movement_id: string;
  source_location: string;
  source_status: string;
  custody_version: string;
  exception_cycle_id: string;
}

async function inspectOutboundRegistration(
  trx: Knex.Transaction,
  shopId: number,
  lsu: string,
  bin: string,
  version?: string
) {
  // Retain existing exact-barcode ambiguity protection.
  const productAlias = await trx('variants')
    .where({ shop_id: shopId })
    .where(q => q.where('sku', lsu)
      .orWhere('barcode', lsu)
      .orWhere('lasyncro_barcode', lsu))
    .first('lasyncro_variant_id');

  const externalAlias = await trx('external_product_identity_map')
    .where({ shop_id: shopId })
    .where(q => q.where('barcode', lsu)
      .orWhere('external_sku', lsu))
    .first('lasyncro_variant_id');

  const printAlias = await trx('barcode_print_jobs')
    .where({ shop_id: shopId, barcode_value: lsu })
    .first('lasyncro_variant_id');

  if (
    productAlias || externalAlias || printAlias ||
    await resolveLocationIdentity(trx, shopId, lsu)
  ) {
    throw problemBinError('FREE_STOW_IDENTITY_AMBIGUOUS');
  }

  const evidence = await trx.raw(
    'SELECT public.lock_pack_outbound_pick_evidence(?, ?) AS proof',
    [shopId, lsu]
  );

  const proof = evidence.rows[0]?.proof as
    OutboundPickProof | undefined;

  if (!proof || !proof.exception_cycle_id) {
    throw problemBinError('PACK_OUTBOUND_CUSTODY_UNPROVEN');
  }

  if (version !== undefined && version !== proof.custody_version) {
    throw problemBinError('FREE_STOW_CUSTODY_CHANGED');
  }

  if (proof.source_location === bin) {
    throw problemBinError('PROBLEM_BIN_CUSTODY_INELIGIBLE');
  }

  await assertRegistrationHierarchy(
    trx, shopId, proof.source_location
  );

  const source = await trx('warehouse_locations')
    .where({
      shop_id: shopId,
      location_code: proof.source_location
    }).first('warehouse_id');

  const destination = await trx('warehouse_locations')
    .where({
      shop_id: shopId,
      location_code: bin
    }).first('warehouse_id');

  if (!source?.warehouse_id ||
      source.warehouse_id !== destination?.warehouse_id) {
    throw problemBinError('PROBLEM_BIN_WAREHOUSE_MISMATCH');
  }

  const recount = await trx('inventory_recount_lines as l')
    .join('inventory_recount_tasks as t',
      't.recount_task_id', 'l.recount_task_id')
    .where({
      't.shop_id': shopId,
      'l.lasyncro_variant_id': proof.variant_id
    })
    .whereIn('l.location_code', [proof.source_location, bin])
    .whereIn('t.status',
      ['dispatched','claimed','counting','manual_review'])
    .first();

  if (recount) {
    throw problemBinError('PROBLEM_BIN_UNDER_RECOUNT');
  }

  const product = await trx('variants as v')
    .join('products as p', function () {
      this.on('p.lasyncro_product_id', 'v.lasyncro_product_id')
        .andOn('p.shop_id', 'v.shop_id');
    })
    .where({
      'v.shop_id': shopId,
      'v.lasyncro_variant_id': proof.variant_id
    })
    .first(
      'p.title as product_title',
      'v.title as variant_title',
      'v.image_url',
      'v.sku'
    );

  return {
    ...product,
    ...proof,
    lasyncro_unit_id: lsu,
    problem_bin_location: bin,
    custody_basis: 'outbound' as const
  };
}

export async function inspectRegistration(trx: Knex.Transaction, shopId: number, lsu: string, binScan: string, version?: string) {
  await lockStowDestinationHierarchy(trx, shopId);
  const bin = await resolveActiveProblemBin(trx, shopId, binScan);
  await assertStowDestinationEligible(trx, shopId, bin.location_code);
  await assertRegistrationHierarchy(trx,shopId,bin.location_code);
  const unit = await trx('inventory_units').where({ shop_id: shopId, lasyncro_unit_id: lsu }).first('status','current_location_code');
  if (!unit) throw problemBinError('PROBLEM_BIN_UNIT_NOT_FOUND',404);
  if (['picked', 'packed'].includes(unit.status)) {
    return inspectOutboundRegistration(
      trx, shopId, lsu, bin.location_code, version
    );
  }

  const source = unit.status === 'received' && unit.current_location_code == null ? `WH-${shopId}-ROOT` : unit.current_location_code;
  if (!source || source === bin.location_code) throw problemBinError('PROBLEM_BIN_CUSTODY_INELIGIBLE');
  const proof = await inspectProblemBinRegistrationSource(trx, shopId, source, lsu, version);
  const sourceLocation = await trx('warehouse_locations').where({ shop_id: shopId, location_code: source }).first('warehouse_id');
  if (!sourceLocation?.warehouse_id || sourceLocation.warehouse_id !== (await trx('warehouse_locations').where({ shop_id: shopId, location_code: bin.location_code }).first('warehouse_id'))?.warehouse_id) throw problemBinError('PROBLEM_BIN_WAREHOUSE_MISMATCH');
  const labelled = await trx('inventory_units').where({ shop_id: shopId, lasyncro_unit_id: lsu }).first('label_printed_at');
  if (!labelled?.label_printed_at) throw problemBinError('PROBLEM_BIN_LABEL_REQUIRED');
  return { ...proof, problem_bin_location: bin.location_code as string, source_status: unit.status as string };
}
export async function registerExactUnit(trx: Knex.Transaction, shopId: number, actorId: number, body: ExactRegistrationBody) {
  if (!registrationEnabled()) throw problemBinError('PROBLEM_BIN_REGISTRATION_DISABLED');
  await lockStowDestinationHierarchy(trx,shopId);
  const membership = await trx('shop_memberships').where({ shop_id: shopId, user_id: actorId }).whereNull('revoked_at').forShare().first('role');
  if (!membership || !['owner','admin','operator'].includes(membership.role)) throw problemBinError('PROBLEM_BIN_REGISTRATION_FORBIDDEN',403);
  await assertScanActOperationOpen(trx,shopId,actorId,'problem-bin-registration',body.operation_id);
  const prior = await trx('problem_bin_registration_operations').where({ shop_id: shopId, operation_id: body.operation_id }).first();
  if (prior) {
    if (prior.operator_id !== actorId || Object.keys(prior.request).length !== Object.keys(body).length || Object.entries(body).some(([k,v]) => prior.request[k] !== v)) throw problemBinError('PROBLEM_BIN_REPLAY_CONFLICT');
    return prior.result;
  }
  const proof = await inspectRegistration(trx,shopId,body.lasyncro_unit_id,body.problem_bin_location,body.custody_version);
  // Canonicalize preview, never silently adopt a changed bin identity.
  if (proof.problem_bin_location !== body.problem_bin_location) throw problemBinError('PROBLEM_BIN_SCAN_MISMATCH');
  if ('custody_basis' in proof &&
      proof.custody_basis === 'outbound') {
    // The original Pick movement has already deducted stock.
    // Registration changes physical custody, not inventory truth.
    const now = new Date();

    const result = {
      ...proof,
      context: 'problem_bin_registration',
      operation_id: body.operation_id,
      registration_id: body.operation_id,
      quantity: 1,
      movement_ids: []
    };

    await trx('problem_bin_registration_operations').insert({
      shop_id: shopId,
      operation_id: body.operation_id,
      operator_id: actorId,
      lasyncro_unit_id: body.lasyncro_unit_id,
      request: body,
      result
    });

    const moved = await trx('inventory_units')
      .where({
        shop_id: shopId,
        lasyncro_unit_id: body.lasyncro_unit_id,
        lasyncro_variant_id: proof.variant_id,
        status: proof.source_status
      })
      .whereRaw('updated_at::text = ?', [proof.custody_version])
      .whereNull('current_location_code')
      .update({
        status: 'quarantined',
        current_location_code: proof.problem_bin_location,
        quarantined_from_location: proof.source_location,
        quarantined_from_status: proof.source_status,
        updated_at: now
      });

    if (moved !== 1) {
      throw problemBinError('PACK_OUTBOUND_CUSTODY_CHANGED');
    }

    await writeAuditLog(trx, {
      shopId,
      operatorId: actorId,
      actionType: 'problem_bin_quarantine',
      entityType: 'inventory_unit',
      entityId: body.lasyncro_unit_id,
      metadata: result
    });

    return result;
  }

  const variantId = proof.variant_id!;
  await trx('inventory_truth').where({ shop_id: shopId, lasyncro_variant_id: variantId }).whereIn('location_code',[proof.source_location,proof.problem_bin_location]).orderBy('location_code').forUpdate().select('*');
  await assertProblemBinBacking(trx,shopId,variantId,proof.problem_bin_location);
  const now = new Date();
  const debit = await trx('inventory_truth').where({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: proof.source_location }).where('reserved_quantity',0).where('committed_quantity',0).where('available_quantity','>=',1).where('on_hand_quantity','>=',1).update({ on_hand_quantity: trx.raw('on_hand_quantity - 1'), available_quantity: trx.raw('available_quantity - 1'), updated_at: now, last_evaluated_at: now });
  if (debit !== 1) throw problemBinError('PROBLEM_BIN_SOURCE_CHANGED');
  await trx('inventory_truth').insert({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: proof.problem_bin_location, on_hand_quantity: 1, available_quantity: 1, reserved_quantity: 0, committed_quantity: 0, last_evaluated_at: now }).onConflict(['shop_id','lasyncro_variant_id','location_code']).merge({ on_hand_quantity: trx.raw('inventory_truth.on_hand_quantity + 1'), available_quantity: trx.raw('GREATEST(0, inventory_truth.on_hand_quantity + 1 - inventory_truth.reserved_quantity)'), updated_at: now, last_evaluated_at: now });
  const movementIds: string[] = [];
  for (const [leg,code,delta] of [['debit',proof.source_location,-1],['credit',proof.problem_bin_location,1]] as const) {
    const id = uuidv5(`${shopId}:${body.operation_id}:${leg}`,NS); movementIds.push(id);
    await trx('inventory_movements').insert({ lasyncro_inventory_movement_id:id, device_event_id:uuidv5(`${id}:device`,NS), shop_id:shopId, lasyncro_variant_id:variantId, movement_type:'location_transfer', quantity_delta:delta, location_code:code, reference_type:'problem_bin_registration', reference_id:body.operation_id, platform:'wms', triggered_by:'problem_bin', operator_id:actorId, occurred_at:now });
  }
  const result = { ...proof, context:'problem_bin_registration', operation_id:body.operation_id, registration_id:body.operation_id, quantity:1, movement_ids:movementIds };
  await trx('problem_bin_registration_operations').insert({ shop_id:shopId, operation_id:body.operation_id, operator_id:actorId, lasyncro_unit_id:body.lasyncro_unit_id, request:body, result });
  await trx('inventory_units').where({shop_id:shopId,lasyncro_unit_id:body.lasyncro_unit_id}).update({ status:'quarantined', current_location_code:proof.problem_bin_location, quarantined_from_location:proof.source_location, quarantined_from_status:proof.source_status, updated_at:now });
  await writeAuditLog(trx,{shopId,operatorId:actorId,actionType:'problem_bin_quarantine',entityType:'inventory_unit',entityId:body.lasyncro_unit_id,metadata:result});
  return result;
}

/** Only positively counted aggregate stock; a product scan never selects an LSU. */
export interface AggregateRegistrationBody {
 operation_id:string; mode:'quantity'; representation:'aggregate_counted'; product_scan:string;
 variant_id:string; source_location:string; problem_bin_location:string; quantity:number; custody_version:string;
}
export type RegistrationBody = ExactRegistrationBody | AggregateRegistrationBody | CohortRegistrationBody;
const registrationUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const registrationScan = (v:unknown):v is string => typeof v==='string' && v.length>0 && v.length<=255 && v===v.trim() && !/[\u0000-\u001f\u007f]/.test(v);
export function parseRegistrationBody(value:unknown):RegistrationBody|null {
 if(!value || typeof value!=='object' || Array.isArray(value))return null;
 if((value as {mode?:unknown}).mode==='exact')return parseExactRegistration(value);
 if((value as {representation?:unknown}).representation==='whole_cohort')return parseCohortRegistration(value);
 const b=value as AggregateRegistrationBody;
 return Object.keys(b).sort().join(',')==='custody_version,mode,operation_id,problem_bin_location,product_scan,quantity,representation,source_location,variant_id'
  && b.mode==='quantity' && b.representation==='aggregate_counted' && typeof b.operation_id==='string' && registrationUuid.test(b.operation_id)
  && typeof b.variant_id==='string' && registrationUuid.test(b.variant_id) && registrationScan(b.product_scan) && !/^(LSU|LSO)-/.test(b.product_scan)
  && registrationScan(b.source_location) && registrationScan(b.problem_bin_location) && b.source_location!==b.problem_bin_location
  && typeof b.custody_version==='string' && /^[0-9a-f]{64}$/.test(b.custody_version)
  && Number.isSafeInteger(b.quantity) && b.quantity>0 && b.quantity<=FREE_STOW_INT_MAX ? b:null;
}
async function aggregateBinBacking(trx:Knex.Transaction,shopId:number,variantId:string,bin:string,countAnchor:string) {
 const stock=await trx('inventory_truth').where({shop_id:shopId,lasyncro_variant_id:variantId,location_code:bin}).first();
 const q=Number(stock?.on_hand_quantity??0);
 if(!Number.isSafeInteger(q)||q<0||q>FREE_STOW_INT_MAX||Number(stock?.available_quantity??0)!==q||Number(stock?.reserved_quantity??0)!==0||Number(stock?.committed_quantity??0)!==0)throw problemBinError('PROBLEM_BIN_STOCK_INCONSISTENT');
 const lots=await trx('problem_bin_registration_balances as b').join('problem_bin_registration_operations as r',function(){this.on('r.shop_id','b.shop_id').andOn('r.operation_id','b.registration_id');})
  .where({'b.shop_id':shopId}).whereRaw("r.result->>'variant_id'=? AND r.result->>'problem_bin_location'=?",[variantId,bin]).select('b.remaining_quantity','r.result');
 if(lots.reduce((sum,r)=>sum+Number(r.remaining_quantity),0)!==q||lots.some(r=>Number(r.remaining_quantity)>0&&r.result.count_anchor!==countAnchor))throw problemBinError('PROBLEM_BIN_BACKING_UNEXPLAINED');
 // This DB-owned proof binds every physical leg to the immutable lot receipt.
 await trx.raw('SELECT assert_problem_bin_aggregate_backing(?,?::uuid,?)',[shopId,variantId,bin]);
 return q;
}
export async function inspectAggregateRegistration(trx:Knex.Transaction,shopId:number,actorId:number,productScan:string,sourceScan:string,binScan:string) {
 await lockStowDestinationHierarchy(trx,shopId);
 const bin=await resolveActiveProblemBin(trx,shopId,binScan);
 await assertStowDestinationEligible(trx,shopId,bin.location_code);
 await assertRegistrationHierarchy(trx,shopId,bin.location_code);
 const proof=await inspectProblemBinRegistrationQuantity(trx,shopId,sourceScan,productScan,actorId,[bin.location_code]);
 if(proof.representation!=='aggregate_counted'||proof.members.length!==0||!proof.countAnchor)throw problemBinError('PROBLEM_BIN_AGGREGATE_ONLY');
 const source=await trx('warehouse_locations').where({shop_id:shopId,location_code:proof.source_location}).first();
 const target=await trx('warehouse_locations').where({shop_id:shopId,location_code:bin.location_code}).first();
 if(!source?.active||source.type!=='bin'||!['pick','storage'].includes(source.zone_type)||source.location_code===bin.location_code)throw problemBinError('PROBLEM_BIN_SOURCE_INELIGIBLE');
 if(!source.warehouse_id||source.warehouse_id!==target?.warehouse_id)throw problemBinError('PROBLEM_BIN_WAREHOUSE_MISMATCH');
 await assertStowDestinationEligible(trx,shopId,source.location_code);
 await assertRegistrationHierarchy(trx,shopId,source.location_code);
 const binQuantity=await aggregateBinBacking(trx,shopId,proof.variant_id,bin.location_code,proof.countAnchor);
 const quantityMax=Math.min(proof.quantity_max,FREE_STOW_INT_MAX-binQuantity);
 if(quantityMax<1)throw problemBinError('PROBLEM_BIN_QUANTITY_EXCEEDED');
 return {mode:'quantity' as const,representation:'aggregate_counted' as const,variant_id:proof.variant_id,source_location:proof.source_location,
  problem_bin_location:bin.location_code,custody_version:proof.source_custody_version,count_anchor:proof.countAnchor,
  quantity_max:quantityMax,source_quantity_before:proof.before[0],problem_bin_quantity_before:binQuantity,
  product_title:proof.product_title,variant_title:proof.variant_title,image_url:proof.image_url,sku:proof.sku};
}
export async function registerAggregateStock(trx:Knex.Transaction,shopId:number,actorId:number,body:AggregateRegistrationBody) {
 if(!registrationEnabled())throw problemBinError('PROBLEM_BIN_REGISTRATION_DISABLED');
 if(!parseRegistrationBody(body))throw problemBinError('INVALID_AGGREGATE_REGISTRATION',400);
 await lockStowDestinationHierarchy(trx,shopId);
 const member=await trx('shop_memberships').where({shop_id:shopId,user_id:actorId}).whereNull('revoked_at').forShare().first('role');
 if(!member||!['owner','admin','operator'].includes(member.role))throw problemBinError('PROBLEM_BIN_REGISTRATION_FORBIDDEN',403);
 await assertScanActOperationOpen(trx,shopId,actorId,'problem-bin-registration',body.operation_id);
 const prior=await trx('problem_bin_registration_operations').where({shop_id:shopId,operation_id:body.operation_id}).first();
 if(prior){if(prior.operator_id!==actorId||Object.keys(prior.request).length!==Object.keys(body).length||Object.entries(body).some(([k,v])=>prior.request[k]!==v))throw problemBinError('PROBLEM_BIN_REPLAY_CONFLICT');return prior.result;}
 const proof=await inspectAggregateRegistration(trx,shopId,actorId,body.product_scan,body.source_location,body.problem_bin_location);
 if(proof.variant_id!==body.variant_id||proof.source_location!==body.source_location||proof.problem_bin_location!==body.problem_bin_location||proof.custody_version!==body.custody_version)throw problemBinError('PROBLEM_BIN_SOURCE_CHANGED');
 if(body.quantity>proof.quantity_max)throw problemBinError('PROBLEM_BIN_QUANTITY_EXCEEDED');
 const now=new Date(),q=body.quantity;
 const debit=await trx('inventory_truth').where({shop_id:shopId,lasyncro_variant_id:body.variant_id,location_code:body.source_location,reserved_quantity:0,committed_quantity:0,on_hand_quantity:proof.source_quantity_before,available_quantity:proof.source_quantity_before})
  .update({on_hand_quantity:trx.raw('on_hand_quantity - ?',[q]),available_quantity:trx.raw('available_quantity - ?',[q]),updated_at:now,last_evaluated_at:now});
 if(debit!==1)throw problemBinError('PROBLEM_BIN_SOURCE_CHANGED');
 await trx('inventory_truth').insert({shop_id:shopId,lasyncro_variant_id:body.variant_id,location_code:body.problem_bin_location,on_hand_quantity:q,available_quantity:q,reserved_quantity:0,committed_quantity:0,last_evaluated_at:now})
  .onConflict(['shop_id','lasyncro_variant_id','location_code']).merge({on_hand_quantity:trx.raw('inventory_truth.on_hand_quantity + ?',[q]),available_quantity:trx.raw('inventory_truth.available_quantity + ?',[q]),updated_at:now,last_evaluated_at:now});
 const movementIds:string[]=[];
 for(const [leg,location,delta] of [['debit',body.source_location,-q],['credit',body.problem_bin_location,q]] as const){
  const id=uuidv5(`${shopId}:${body.operation_id}:${leg}`,NS);movementIds.push(id);
  await trx('inventory_movements').insert({lasyncro_inventory_movement_id:id,device_event_id:uuidv5(`${id}:device`,NS),shop_id:shopId,lasyncro_variant_id:body.variant_id,movement_type:'location_transfer',quantity_delta:delta,location_code:location,reference_type:'problem_bin_registration',reference_id:body.operation_id,platform:'wms',triggered_by:'problem_bin',operator_id:actorId,occurred_at:now});
 }
 const result={...proof,context:'problem_bin_registration',operation_id:body.operation_id,registration_id:body.operation_id,quantity:q,movement_ids:movementIds};
 // 0237 validates the transfer and atomically creates the guarded lot balance.
 await trx('problem_bin_registration_operations').insert({shop_id:shopId,operation_id:body.operation_id,operator_id:actorId,lasyncro_unit_id:null,request:body,result});
 await writeAuditLog(trx,{shopId,operatorId:actorId,actionType:'problem_bin_quarantine',entityType:'variant',entityId:body.variant_id,metadata:result});
 return result;
}

export interface CohortRegistrationBody extends Omit<AggregateRegistrationBody,'representation'> {
 representation:'whole_cohort';member_ids:string[];cohort_fingerprint:string;
}
export function cohortMembershipFingerprint(ids:readonly string[]):string {
 return createHash('sha256').update([...ids].sort().join(',')).digest('hex');
}
export function parseCohortRegistration(value:unknown):CohortRegistrationBody|null {
 if(!value||typeof value!=='object'||Array.isArray(value))return null;
 const b=value as CohortRegistrationBody;
 if(Object.keys(b).sort().join(',')!=='cohort_fingerprint,custody_version,member_ids,mode,operation_id,problem_bin_location,product_scan,quantity,representation,source_location,variant_id'
  ||b.mode!=='quantity'||b.representation!=='whole_cohort'||typeof b.operation_id!=='string'||!registrationUuid.test(b.operation_id)||typeof b.variant_id!=='string'||!registrationUuid.test(b.variant_id)
  ||!registrationScan(b.product_scan)||/^(LSU|LSO)-/.test(b.product_scan)||!registrationScan(b.source_location)||!registrationScan(b.problem_bin_location)||b.source_location===b.problem_bin_location
  ||typeof b.custody_version!=='string'||!/^[0-9a-f]{64}$/.test(b.custody_version)||!Array.isArray(b.member_ids)||!Number.isSafeInteger(b.quantity)||b.quantity<=0||b.quantity>FREE_STOW_INT_MAX
  ||b.quantity!==b.member_ids.length||b.member_ids.some(id=>typeof id!=='string'||!registrationUuid.test(id))||new Set(b.member_ids).size!==b.member_ids.length
  ||JSON.stringify(b.member_ids)!==JSON.stringify([...b.member_ids].sort())||b.cohort_fingerprint!==cohortMembershipFingerprint(b.member_ids)
  ||Buffer.byteLength(JSON.stringify(b),'utf8')>FREE_STOW_REQUEST_BYTES)return null;
 return b;
}
interface CohortProofMember {id:string;lasyncro_unit_id:string;identity_unverified:boolean;label_printed_at:unknown;reprint_count:number;held_placed_at:unknown;quarantined_from_location:unknown;status:string;current_location_code:string|null;receive_job_line_id?:string|null;recount_line_id?:string|null;version:string}
interface CohortProof {representation:string;members:CohortProofMember[];before:number[];source_location:string;source_custody_version:string}
/** RC02 remains the positive origin/history authority; never infer trust from count alone. */
export function validateCohortRegistrationProof(proof:CohortProof,body?:CohortRegistrationBody) {
 const members=proof.members,ids=members.map(m=>m.id),fingerprint=cohortMembershipFingerprint(ids);
 if(proof.representation!=='whole_cohort'||members.length===0||members.length!==proof.before[0]||new Set(ids).size!==members.length||new Set(members.map(m=>m.lasyncro_unit_id)).size!==members.length
  ||members.some(m=>!registrationUuid.test(m.id)||!/^LSU-[A-Za-z0-9-]{1,16}$/.test(m.lasyncro_unit_id)||m.identity_unverified!==false||m.label_printed_at!=null||Number(m.reprint_count)!==0||m.held_placed_at!=null||m.quarantined_from_location!=null||!m.version
   ||(m.receive_job_line_id==null)===(m.recount_line_id==null)
   ||!(m.status==='stowed'&&m.current_location_code===proof.source_location||m.status==='received'&&m.current_location_code===null&&/^WH-\d+-ROOT$/.test(proof.source_location))))throw problemBinError('PROBLEM_BIN_COHORT_UNPROVEN');
 if(body&&(body.quantity!==members.length||body.source_location!==proof.source_location||body.custody_version!==proof.source_custody_version||body.cohort_fingerprint!==fingerprint||JSON.stringify(body.member_ids)!==JSON.stringify(ids)))throw problemBinError('PROBLEM_BIN_COHORT_CHANGED');
 return {member_ids:ids,quantity:members.length,cohort_fingerprint:fingerprint};
}
export async function inspectCohortRegistration(trx:Knex.Transaction,shopId:number,actorId:number,productScan:string,sourceScan:string,binScan:string,body?:CohortRegistrationBody) {
 await lockStowDestinationHierarchy(trx,shopId);
 const bin=await resolveActiveProblemBin(trx,shopId,binScan);
 await assertStowDestinationEligible(trx,shopId,bin.location_code);await assertRegistrationHierarchy(trx,shopId,bin.location_code);
 const proof=await inspectProblemBinRegistrationQuantity(trx,shopId,sourceScan,productScan,actorId,[bin.location_code]);
 const cohort=validateCohortRegistrationProof(proof,body);
 const source=await trx('warehouse_locations').where({shop_id:shopId,location_code:proof.source_location}).first();
 const target=await trx('warehouse_locations').where({shop_id:shopId,location_code:bin.location_code}).first();
 if(!source?.active||!['bin','warehouse'].includes(source.type)||source.type==='bin'&&!['pick','storage'].includes(source.zone_type)||source.location_code===bin.location_code||!source.warehouse_id||source.warehouse_id!==target?.warehouse_id)throw problemBinError('PROBLEM_BIN_SOURCE_INELIGIBLE');
 if(source.type==='bin')await assertStowDestinationEligible(trx,shopId,source.location_code);await assertRegistrationHierarchy(trx,shopId,source.location_code);
 await quantityRestrictions(trx,shopId,proof.variant_id,[proof.source_location,bin.location_code]);
 await trx.raw('SELECT assert_problem_bin_cohort_backing(?,?::uuid,?)',[shopId,proof.variant_id,bin.location_code]);
 const stock=await trx('inventory_truth').where({shop_id:shopId,lasyncro_variant_id:proof.variant_id,location_code:bin.location_code}).first();
 const binBefore=Number(stock?.on_hand_quantity??0);
 if(!Number.isSafeInteger(binBefore)||binBefore<0||binBefore+cohort.quantity>FREE_STOW_INT_MAX)throw problemBinError('PROBLEM_BIN_STOCK_INCONSISTENT');
 const result={mode:'quantity' as const,representation:'whole_cohort' as const,variant_id:proof.variant_id,source_location:proof.source_location,source_status:source.type==='warehouse'?'received':'stowed',problem_bin_location:bin.location_code,
  custody_version:proof.source_custody_version,...cohort,quantity_required:cohort.quantity,quantity_max:cohort.quantity,source_quantity_before:proof.before[0],problem_bin_quantity_before:binBefore,
  product_title:proof.product_title,variant_title:proof.variant_title,image_url:proof.image_url,sku:proof.sku};
 const sizing={operation_id:'00000000-0000-4000-8000-000000000000',mode:'quantity',representation:'whole_cohort',variant_id:result.variant_id,source_location:result.source_location,problem_bin_location:result.problem_bin_location,product_scan:productScan,quantity:cohort.quantity,custody_version:result.custody_version,member_ids:result.member_ids,cohort_fingerprint:result.cohort_fingerprint};
 if(!parseCohortRegistration(sizing)||Buffer.byteLength(JSON.stringify({status:'recorded',operation_identity:sizing.operation_id,operator_id:actorId,request:sizing,result:{...result,context:'problem_bin_registration',operation_id:sizing.operation_id,registration_id:sizing.operation_id,movement_ids:[sizing.operation_id,sizing.operation_id]}}),'utf8')>FREE_STOW_RECEIPT_BYTES)throw problemBinError('PROBLEM_BIN_COHORT_RECEIPT_TOO_LARGE',413);
 return result;
}
export async function registerCohortStock(trx:Knex.Transaction,shopId:number,actorId:number,body:CohortRegistrationBody) {
 if(!registrationEnabled())throw problemBinError('PROBLEM_BIN_REGISTRATION_DISABLED');
 if(!parseCohortRegistration(body))throw problemBinError('INVALID_COHORT_REGISTRATION',400);
 await lockStowDestinationHierarchy(trx,shopId);
 const member=await trx('shop_memberships').where({shop_id:shopId,user_id:actorId}).whereNull('revoked_at').forShare().first('role');
 if(!member||!['owner','admin','operator'].includes(member.role))throw problemBinError('PROBLEM_BIN_REGISTRATION_FORBIDDEN',403);
 await assertScanActOperationOpen(trx,shopId,actorId,'problem-bin-registration',body.operation_id);
 const prior=await trx('problem_bin_registration_operations').where({shop_id:shopId,operation_id:body.operation_id}).first();
 if(prior){if(prior.operator_id!==actorId||JSON.stringify(Object.keys(prior.request).sort())!==JSON.stringify(Object.keys(body).sort())||Object.entries(body).some(([k,v])=>JSON.stringify(prior.request[k])!==JSON.stringify(v)))throw problemBinError('PROBLEM_BIN_REPLAY_CONFLICT');return prior.result;}
 const proof=await inspectCohortRegistration(trx,shopId,actorId,body.product_scan,body.source_location,body.problem_bin_location,body);
 if(proof.variant_id!==body.variant_id||proof.problem_bin_location!==body.problem_bin_location)throw problemBinError('PROBLEM_BIN_COHORT_CHANGED');
 const q=body.quantity,now=new Date();
 const debit=await trx('inventory_truth').where({shop_id:shopId,lasyncro_variant_id:body.variant_id,location_code:body.source_location,on_hand_quantity:q,available_quantity:q,reserved_quantity:0,committed_quantity:0}).update({on_hand_quantity:0,available_quantity:0,updated_at:now,last_evaluated_at:now});
 if(debit!==1)throw problemBinError('PROBLEM_BIN_COHORT_CHANGED');
 await trx('inventory_truth').insert({shop_id:shopId,lasyncro_variant_id:body.variant_id,location_code:body.problem_bin_location,on_hand_quantity:q,available_quantity:q,reserved_quantity:0,committed_quantity:0,last_evaluated_at:now}).onConflict(['shop_id','lasyncro_variant_id','location_code']).merge({on_hand_quantity:trx.raw('inventory_truth.on_hand_quantity + ?',[q]),available_quantity:trx.raw('inventory_truth.available_quantity + ?',[q]),updated_at:now,last_evaluated_at:now});
 const movementIds:string[]=[];
 for(const [leg,location,delta] of [['debit',body.source_location,-q],['credit',body.problem_bin_location,q]] as const){const id=uuidv5(`${shopId}:${body.operation_id}:${leg}`,NS);movementIds.push(id);
  await trx('inventory_movements').insert({lasyncro_inventory_movement_id:id,device_event_id:uuidv5(`${id}:device`,NS),shop_id:shopId,lasyncro_variant_id:body.variant_id,movement_type:'location_transfer',quantity_delta:delta,location_code:location,reference_type:'problem_bin_registration',reference_id:body.operation_id,platform:'wms',triggered_by:'problem_bin',operator_id:actorId,occurred_at:now});}
 const result={...proof,context:'problem_bin_registration',operation_id:body.operation_id,registration_id:body.operation_id,movement_ids:movementIds};
 // 0238 validates all members, stores immutable membership, transitions each
 // original unit and initializes the balance as one atomic receipt INSERT.
 await trx('problem_bin_registration_operations').insert({shop_id:shopId,operation_id:body.operation_id,operator_id:actorId,lasyncro_unit_id:null,request:body,result});
 await writeAuditLog(trx,{shopId,operatorId:actorId,actionType:'problem_bin_quarantine',entityType:'variant',entityId:body.variant_id,metadata:result});
 return result;
}
