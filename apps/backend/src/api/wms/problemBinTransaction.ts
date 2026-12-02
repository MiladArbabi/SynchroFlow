import { lossDecisionErrorResponse } from './lossDecisionError.js';
import type { Request, Response } from 'express';
import type { Knex } from 'knex';
import db from '@lasyncro/backend-core/db.js';

export async function inProblemBinTransaction(req: Request, work: (trx: Knex.Transaction, shop: number, actor: number) => Promise<unknown>, readonly = false) {
 const shop=req.user?.shopId, actor=req.user?.userId;
 if (!shop || !actor) throw Object.assign(new Error('UNAUTHENTICATED'),{statusCode:401});
 return db.transaction(async trx=> {
  if (readonly) await trx.raw('SET TRANSACTION READ ONLY');
  await trx.raw("SELECT set_config('app.current_tenant',?,true)",[String(shop)]);
  if (!readonly) await trx.raw("SET LOCAL \"synchroflow.projection\" = 'true'");
  const value=await work(trx,shop,actor);
  // A best-effort legacy audit helper must never turn an aborted transaction into HTTP success.
  if(!readonly)await trx.raw('SELECT 1');
  return value;
 });
}
export async function respond(req: Request,res: Response,work: (trx:Knex.Transaction,s:number,a:number)=>Promise<unknown>,readonly=false) {
 res.set('Cache-Control','no-store');
 try { return res.json(await inProblemBinTransaction(req,work,readonly)); }
 catch(e:any) { const loss = lossDecisionErrorResponse(e); if (loss) return res.status(403).json(loss); return res.status(e.statusCode ?? (['P0001','23505','55P03'].includes(e.code)?409:500)).json({code:e.errorCode ?? 'PROBLEM_BIN_OPERATION_REFUSED',error:e.statusCode?e.message:'Operation could not be confirmed. Do not repeat it; check its outcome.'}); }
}
