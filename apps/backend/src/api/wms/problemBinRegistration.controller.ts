import { inProblemBinTransaction, respond } from './problemBinTransaction.js';
import { lockStowDestinationHierarchy } from '../../services/wms/stowDestinationEligibility.service.js';
import {
  assertScanActRecoveryRequest,
  recordScanActNoncommitment
} from '../../services/inventory/scanActTerminalNoncommitment.service.js';
import type { Request, Response, NextFunction } from 'express';
import { registrationEnabled, parseRegistrationBody } from '../../services/inventory/problemBinRegistration.service.js';
import { settleExactRegistration, settleAggregateRegistration, parseAggregateSettlement, parseCohortSettlement, settleCohortRegistration, type ExactSettlementBody } from '../../services/inventory/problemBinRegistrationResolution.service.js';
import { requireProblemCenterAccess, changeProblemCenterAccess } from '../../services/permissions/problemCenterAccess.service.js';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const scan = (x: unknown): x is string => typeof x === 'string' && x.length > 0 && x.length <= 255 && x.trim() === x;
/**
 * Route admission: owner/admin, or an operator with a current Problem Center
 * grant. Takes no action argument: it never checked one, and passing e.g.
 * 'wms:problem:resolve' misread as a management-only gate. Loss decisions
 * (write-off, discard) are enforced in the consequential transaction by
 * assertLossDecisionAuthority (problemBinResolution.service.ts).
 */
export function requireProblemCenterRoute() {
 return async(req:Request,res:Response,next:NextFunction)=>{
  try { await inProblemBinTransaction(req,(trx,s,a)=>requireProblemCenterAccess(trx,s,a)); return next(); }
  catch { return res.status(403).json({code:'PROBLEM_CENTER_ACCESS_FORBIDDEN'}); }
 };
}
export const httpProblemCenterAccess = (req:Request,res:Response)=>respond(req,res,async(trx,s,a)=>{
 try {const authority=await requireProblemCenterAccess(trx,s,a);return {enabled:registrationEnabled(),can_access:true,can_resolve:true,can_manage_access:authority==='management'};}
 catch(e:any){if(e.statusCode===403)return {enabled:true,can_access:false,can_resolve:false,can_manage_access:false};throw e;}
});
export const httpProblemCenterMembers = (req:Request,res:Response)=>respond(req,res,async(trx,s,a)=>{
 await requireProblemCenterAccess(trx,s,a,true);
 return {members:await trx('shop_memberships as m').join('users as u',function(this:any){this.on('u.id','m.user_id').andOn('u.shop_id','m.shop_id');}).leftJoin('problem_center_access_grants as g',function(this:any){this.on('g.shop_id','m.shop_id').andOn('g.user_id','m.user_id').andOnNull('g.revoked_at');}).where({'m.shop_id':s,'m.role':'operator'}).whereNull('m.revoked_at').select('m.user_id','g.grant_id',trx.raw("COALESCE(NULLIF(trim(concat_ws(' ',u.first_name,u.last_name)),''),u.email) AS display_name"))};
});
export const httpChangeProblemCenterAccess = (req:Request,res:Response)=>respond(req,res,async(trx,s,a)=>{
 if(!registrationEnabled() && req.method==='POST') throw Object.assign(new Error('PROBLEM_BIN_REGISTRATION_DISABLED'),{statusCode:409});
 const target=Number(req.params.userId); if(!Number.isSafeInteger(target)||target<=0)throw Object.assign(new Error('INVALID_MEMBER'),{statusCode:400});
 return changeProblemCenterAccess(trx,s,a,target,req.method==='POST');
});
export const httpSettleExact = (req:Request,res:Response)=>respond(req,res,async(trx,s,a)=>{
 const b=req.body;const action=req.params.action;
 if(b?.mode==='quantity') {
  const expected=action==='release'?'destination_scan,expected_version,mode,operation_id,problem_bin_scan,product_scan,quantity,representation,variant_id':'expected_version,mode,operation_id,problem_bin_scan,product_scan,quantity,representation,variant_id,write_off_reason';
  const cohort=b.representation==='whole_cohort';
  const actual=cohort?Object.keys(b).filter(k=>!['member_ids','cohort_fingerprint'].includes(k)).sort().join(','):Object.keys(b).sort().join(',');
  if(actual!==expected||!['release','write-off'].includes(String(action)))throw Object.assign(new Error('INVALID_AGGREGATE_SETTLEMENT'),{statusCode:400});
  const body=(cohort?parseCohortSettlement:parseAggregateSettlement)({...b,registration_id:String(req.params.registrationId),action:action==='release'?'release':'write_off'});
  if(!body)throw Object.assign(new Error('INVALID_AGGREGATE_SETTLEMENT'),{statusCode:400});
  return body.representation==='whole_cohort'?settleCohortRegistration(trx,s,a,body):settleAggregateRegistration(trx,s,a,body);
 }
 const keys=action==='release'?'destination_scan,lasyncro_unit_id,operation_id,problem_bin_scan':'lasyncro_unit_id,operation_id,problem_bin_scan,write_off_reason';
 if(!b || Object.keys(b).sort().join(',')!==keys || !uuid.test(String(req.params.registrationId)) || (typeof b.operation_id!=='string'||!uuid.test(b.operation_id)) || typeof b.lasyncro_unit_id!=='string' || !/^LSU-[A-Za-z0-9-]{1,16}$/.test(b.lasyncro_unit_id) || !scan(b.problem_bin_scan)
  || (action==='release'?!scan(b.destination_scan):action!=='write-off'||!['damaged','defective'].includes(b.write_off_reason))) throw Object.assign(new Error('INVALID_SETTLEMENT'),{statusCode:400});
 return settleExactRegistration(trx,s,a,{...b,registration_id:String(req.params.registrationId),action:action==='release'?'release':'write_off'} as ExactSettlementBody);
});
export const httpRegistrationOutcome = (req:Request,res:Response)=>respond(req,res,async(trx,s,a)=>{
 const id=String(req.params.operationId);if(!uuid.test(id))throw Object.assign(new Error('INVALID_OPERATION'),{statusCode:400});
 const kind=req.params.kind;
 const table=kind==='registration-resolutions'?'problem_bin_registration_resolutions':kind==='resolution-operations'?'problem_bin_resolution_events':'problem_bin_registration_operations';
 const column=kind==='resolution-operations'?'device_event_id':'operation_id';
 const r=await trx(table).where({shop_id:s,operator_id:a,[column]:id}).first();
 if(!r)return {status:'unresolved',operation_identity:id};
 const request=kind==='resolution-operations'?{operation_id:id,problem_task_id:r.problem_task_id,action:r.outcome==='released'?'release':'write_off',problem_bin_scan:r.problem_bin_scan,lasyncro_unit_id:r.unit_scan,...(r.destination_scan?{destination_scan:r.destination_scan}:{write_off_reason:r.write_off_reason})}:r.request;
 return {status:'recorded',operation_identity:id,operator_id:a,request,result:r.result};
},true);


/** RC1330 — resolve uncertainty without changing inventory. */
export const httpResolveRegistrationOutcome = (
  req: Request,
  res: Response
) => respond(req, res, async (trx, shopId, actorId) => {
  const id = String(req.params.operationId);
  const body = parseRegistrationBody(req.body);

  if (!uuid.test(id) || !body || body.operation_id !== id) {
    throw Object.assign(new Error('INVALID_RECOVERY_REQUEST'), {
      statusCode: 400,
      errorCode: 'INVALID_RECOVERY_REQUEST'
    });
  }

  // Serializes against every registration representation.
  await lockStowDestinationHierarchy(trx, shopId);

  const membership = await trx('shop_memberships')
    .where({ shop_id: shopId, user_id: actorId })
    .whereNull('revoked_at')
    .forShare()
    .first('role');

  if (!membership ||
      !['owner', 'admin', 'operator'].includes(membership.role)) {
    throw Object.assign(new Error('RECOVERY_FORBIDDEN'), {
      statusCode: 403,
      errorCode: 'RECOVERY_FORBIDDEN'
    });
  }

  const recorded = await trx('problem_bin_registration_operations')
    .where({
      shop_id: shopId,
      operator_id: actorId,
      operation_id: id
    })
    .first();

  if (recorded) {
    assertScanActRecoveryRequest(recorded.request, body);

    return {
      status: 'recorded',
      operation_identity: id,
      operator_id: actorId,
      request: recorded.request,
      result: recorded.result
    };
  }

  await recordScanActNoncommitment(
    trx,
    shopId,
    actorId,
    'problem-bin-registration',
    id,
    body
  );

  return {
    status: 'not_committed',
    operation_identity: id,
    operator_id: actorId,
    request: body
  };
});


/** RC1330 — resolve uncertainty without settling inventory custody. */
export const httpResolveLegacySettlementOutcome = (
  req: Request,
  res: Response
) => respond(req, res, async (trx, shopId, actorId) => {
  const id = String(req.params.operationId);
  const body = req.body;

  const release = body?.action === 'release';
  const expected = release
    ? 'action,destination_scan,lasyncro_unit_id,operation_id,problem_bin_scan,problem_task_id'
    : 'action,lasyncro_unit_id,operation_id,problem_bin_scan,problem_task_id,write_off_reason';

  if (!body || !uuid.test(id) ||
      body.operation_id !== id ||
      Object.keys(body).sort().join(',') !== expected ||
      typeof body.problem_task_id !== 'string' ||
      !uuid.test(body.problem_task_id) ||
      typeof body.lasyncro_unit_id !== 'string' ||
      !/^LSU-[A-Za-z0-9-]{1,16}$/.test(body.lasyncro_unit_id) ||
      !scan(body.problem_bin_scan) ||
      (release
        ? !scan(body.destination_scan)
        : body.action !== 'write_off' ||
          !['damaged', 'defective'].includes(body.write_off_reason))) {
    throw Object.assign(new Error('INVALID_RECOVERY_REQUEST'), {
      statusCode: 400,
      errorCode: 'INVALID_RECOVERY_REQUEST'
    });
  }

  await lockStowDestinationHierarchy(trx, shopId);

  const member = await trx('shop_memberships')
    .where({ shop_id: shopId, user_id: actorId })
    .whereNull('revoked_at')
    .forShare().first('role');

  if (!member ||
      !['owner', 'admin', 'operator'].includes(member.role)) {
    throw Object.assign(new Error('RECOVERY_FORBIDDEN'), {
      statusCode: 403,
      errorCode: 'RECOVERY_FORBIDDEN'
    });
  }

  // Own-outcome recovery does not confer settlement authority.
  const recorded = await trx('problem_bin_resolution_events')
    .where({
      shop_id: shopId,
      operator_id: actorId,
      device_event_id: id
    }).first();

  if (recorded) {
    const request = {
      operation_id: id,
      problem_task_id: recorded.problem_task_id,
      action: recorded.outcome === 'released' ? 'release' : 'write_off',
      problem_bin_scan: recorded.problem_bin_scan,
      lasyncro_unit_id: recorded.unit_scan,
      ...(recorded.destination_scan
        ? { destination_scan: recorded.destination_scan }
        : { write_off_reason: recorded.write_off_reason })
    };

    assertScanActRecoveryRequest(request, body);

    return {
      status: 'recorded',
      operation_identity: id,
      operator_id: actorId,
      request,
      result: recorded.result
    };
  }

  await recordScanActNoncommitment(
    trx, shopId, actorId,
    'problem-bin-legacy-settlement', id, body
  );

  return {
    status: 'not_committed',
    operation_identity: id,
    operator_id: actorId,
    request: body
  };
});


/** RC1330 — resolve a registration settlement without changing custody. */
export const httpResolveRegistrationSettlementOutcome = (
  req: Request,
  res: Response
) => respond(req, res, async (trx, shopId, actorId) => {
  const id = String(req.params.operationId);
  const b = req.body;

  const invalid = () => Object.assign(
    new Error('INVALID_RECOVERY_REQUEST'),
    { statusCode: 400, errorCode: 'INVALID_RECOVERY_REQUEST' }
  );

  if (!b || !uuid.test(id) || b.operation_id !== id ||
      typeof b.registration_id !== 'string' ||
      !uuid.test(b.registration_id) ||
      !['release', 'write_off'].includes(b.action)) {
    throw invalid();
  }

  const release = b.action === 'release';
  const disposition = release ? 'destination_scan' : 'write_off_reason';

  let body: unknown;

  if (b.mode === 'quantity') {
    const keys = [
      'action', 'registration_id', 'mode', 'representation',
      'operation_id', 'variant_id', 'problem_bin_scan',
      'product_scan', 'quantity', 'expected_version',
      disposition
    ];

    const cohort = b.representation === 'whole_cohort';

    if (cohort) keys.push('member_ids', 'cohort_fingerprint');

    if (Object.keys(b).sort().join(',') !== keys.sort().join(',')) {
      throw invalid();
    }

    body = cohort
      ? parseCohortSettlement(b)
      : parseAggregateSettlement(b);

  } else {
    const keys = [
      'action', 'registration_id', 'operation_id',
      'problem_bin_scan', 'lasyncro_unit_id', disposition
    ];

    if (Object.keys(b).sort().join(',') !== keys.sort().join(',') ||
        typeof b.lasyncro_unit_id !== 'string' ||
        !/^LSU-[A-Za-z0-9-]{1,16}$/.test(b.lasyncro_unit_id) ||
        !scan(b.problem_bin_scan) ||
        (release
          ? !scan(b.destination_scan)
          : !['damaged', 'defective'].includes(b.write_off_reason))) {
      throw invalid();
    }

    body = b as ExactSettlementBody;
  }

  if (!body) throw invalid();

  await lockStowDestinationHierarchy(trx, shopId);

  const member = await trx('shop_memberships')
    .where({ shop_id: shopId, user_id: actorId })
    .whereNull('revoked_at')
    .forShare().first('role');

  if (!member ||
      !['owner', 'admin', 'operator'].includes(member.role)) {
    throw Object.assign(new Error('RECOVERY_FORBIDDEN'), {
      statusCode: 403,
      errorCode: 'RECOVERY_FORBIDDEN'
    });
  }

  const recorded = await trx('problem_bin_registration_resolutions')
    .where({
      shop_id: shopId,
      operator_id: actorId,
      operation_id: id
    }).first();

  if (recorded) {
    assertScanActRecoveryRequest(recorded.request, body);

    return {
      status: 'recorded',
      operation_identity: id,
      operator_id: actorId,
      request: recorded.request,
      result: recorded.result
    };
  }

  await recordScanActNoncommitment(
    trx, shopId, actorId,
    'problem-bin-registration-settlement',
    id, body as Record<string, unknown>
  );

  return {
    status: 'not_committed',
    operation_identity: id,
    operator_id: actorId,
    request: body
  };
});
