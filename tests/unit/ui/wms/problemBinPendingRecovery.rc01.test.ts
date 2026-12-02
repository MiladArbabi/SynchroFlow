import { resolvePendingProblemBinOperation, readPendingProblemBin, savePendingProblemBin, submitProblemBinOperation, recoverProblemBinOperation } from '../../../../modules/wms/src/ui/problemBinPendingRecovery';
const scope = { shopId: 7, userId: 9 };
const id = '12345678-1234-4234-8234-123456789abc';
const body = { device_event_id: id, lasyncro_unit_id: 'LSU-a', problem_bin_location: 'PROBLEM', quarantine_reason: 'damaged' as const };
const pending = { version: 1 as const, ...scope, context: 'free_scan' as const, body };
const recorded = { status: 'recorded', operation_identity: id, operator_id: 9, result: { context: 'free_scan', ...body, problem_task_id: '22345678-1234-4234-8234-123456789abc', source_location: 'BIN-1', source_status: 'stowed' } };
let held = false;
beforeEach(() => {
  localStorage.clear(); held = false;
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: jest.fn(async (_key, _opts, fn) => {
    if (held) return fn(null); held = true; try { return await fn({}); } finally { held = false; }
  }) } });
});
test('write-ahead persists exact immutable payload before POST; matching GET clears', async () => {
  const post = jest.fn(async () => { expect(readPendingProblemBin(scope)).toEqual(pending); });
  const get = jest.fn().mockResolvedValue(recorded);
  await submitProblemBinOperation(pending, post, get, () => true);
  expect(post).toHaveBeenCalledWith(body); expect(get).toHaveBeenCalledWith(id);
  expect(readPendingProblemBin(scope)).toBeNull();
});
test('overlapping submissions cannot replace pending or transmit twice', async () => {
  let release!: () => void;
  const post = jest.fn(() => new Promise<void>(r => { release = r; }));
  const first = submitProblemBinOperation(pending, post, jest.fn().mockResolvedValue(recorded), () => true);
  await expect(submitProblemBinOperation(pending, post, jest.fn(), () => true)).rejects.toThrow();
  expect(post).toHaveBeenCalledTimes(1); release(); await first;
});
test('failed POST preserves pending; repeated unresolved checks never POST', async () => {
  const post = jest.fn().mockRejectedValue(new Error('lost response'));
  await expect(submitProblemBinOperation(pending, post, jest.fn(), () => true)).rejects.toThrow();
  const get = jest.fn().mockResolvedValue({ status: 'unresolved', operation_identity: id });
  await expect(recoverProblemBinOperation(scope, get, () => true)).rejects.toThrow();
  await expect(recoverProblemBinOperation(scope, get, () => true)).rejects.toThrow();
  expect(post).toHaveBeenCalledTimes(1); expect(readPendingProblemBin(scope)).toEqual(pending);
});
test('storage failure and unavailable locks prevent HTTP', async () => {
  const post = jest.fn();
  const spy = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  await expect(submitProblemBinOperation(pending, post, jest.fn(), () => true)).rejects.toThrow();
  spy.mockRestore(); Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
  await expect(submitProblemBinOperation(pending, post, jest.fn(), () => true)).rejects.toThrow();
  expect(post).not.toHaveBeenCalled();
});
test('mismatched receipt and unauthorized GET preserve exact pending', async () => {
  savePendingProblemBin(pending);
  for (const out of [null, { ...recorded, operation_identity: 'wrong' }, { ...recorded, operator_id: 10 }, { ...recorded, result: { ...recorded.result, quarantine_reason: 'routine' } }, { ...recorded, result: { ...recorded.result, lasyncro_unit_id: 'LSU-other' } }, { ...recorded, result: { ...recorded.result, problem_bin_location: 'OTHER' } }, { ...recorded, result: { ...recorded.result, context: 'stow' } }, { ...recorded, result: { ...recorded.result, problem_task_id: '' } }, { ...recorded, result: { ...recorded.result, source_location: '' } }]) {
    await expect(recoverProblemBinOperation(scope, jest.fn().mockResolvedValue(out), () => true)).rejects.toThrow();
    expect(readPendingProblemBin(scope)).toEqual(pending);
  }
  await expect(recoverProblemBinOperation(scope, jest.fn().mockRejectedValue({ response: { status: 403 } }), () => true)).rejects.toBeDefined();
  expect(readPendingProblemBin(scope)).toEqual(pending);
});
test('account changes during GET cannot clear or disclose another scoped record', async () => {
  savePendingProblemBin(pending); let current = true;
  const get = jest.fn(async () => { current = false; return recorded; });
  await expect(recoverProblemBinOperation(scope, get, () => current)).rejects.toThrow();
  expect(readPendingProblemBin(scope)).toEqual(pending);
  expect(readPendingProblemBin({ shopId: 8, userId: 9 })).toBeNull();
  expect(readPendingProblemBin({ shopId: 7, userId: 10 })).toBeNull();
});
test('failed removal remains fenced and a saved but unsent operation stays unresolved', async () => {
  savePendingProblemBin(pending);
  const spy = jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {});
  await expect(recoverProblemBinOperation(scope, jest.fn().mockResolvedValue(recorded), () => true)).rejects.toThrow();
  expect(readPendingProblemBin(scope)).toEqual(pending); spy.mockRestore();
  await expect(recoverProblemBinOperation(scope, jest.fn().mockResolvedValue({ status: 'unresolved' }), () => true)).rejects.toThrow();
});

// I1: the v2 receipt shares the v1 fence and never creates an incident.
test('v2 exact registration persists without classification and requires its full receipt', async () => {
 const v2 = { version: 2 as const, ...scope, context: 'free_scan' as const, body: {
  operation_id: id, mode: 'exact' as const, lasyncro_unit_id: 'LSU-a', problem_bin_location: 'PROBLEM', custody_version: '2026-11-26 10:00:00+00',
 } };
 const receipt = { status: 'recorded', operation_identity: id, operator_id: scope.userId, request: v2.body,
  result: { context: 'problem_bin_registration', registration_id: id, operation_id: id, lasyncro_unit_id: 'LSU-a', problem_bin_location: 'PROBLEM', quantity: 1, source_location: 'BIN-1', source_status: 'stowed' } };
 const post = jest.fn(async () => { expect(readPendingProblemBin(scope)).toEqual(v2); });
 await submitProblemBinOperation(v2 as any, post, jest.fn().mockResolvedValue({ ...receipt, request: { ...v2.body, lasyncro_unit_id: 'LSU-other' } }), () => true).catch(() => undefined);
 expect(post).toHaveBeenCalledTimes(1);
 expect(readPendingProblemBin(scope)).toEqual(v2);
 await expect(submitProblemBinOperation(pending, post, jest.fn(), () => true)).rejects.toThrow();
 await recoverProblemBinOperation(scope, jest.fn().mockResolvedValue(receipt), () => true);
 expect(readPendingProblemBin(scope)).toBeNull();
});

// I2 aggregate receipt is independent of a representative LSU.
test('I2 aggregate saves before POST and recovers only the complete quantity receipt', async () => {
 const b = {operation_id:id,mode:'quantity',representation:'aggregate_counted',product_scan:'SKU-1',variant_id:'22345678-1234-4234-8234-123456789abc',source_location:'BIN-1',problem_bin_location:'PROBLEM',quantity:3,custody_version:'count-proof'};
 const p = {version:2,...scope,context:'free_scan',body:b} as any;
 const result = {context:'problem_bin_registration',operation_id:id,registration_id:id,mode:'quantity',representation:'aggregate_counted',variant_id:b.variant_id,source_location:b.source_location,problem_bin_location:b.problem_bin_location,quantity:3,custody_version:b.custody_version,count_anchor:'32345678-1234-4234-8234-123456789abc',movement_ids:['42345678-1234-4234-8234-123456789abc','52345678-1234-4234-8234-123456789abc']};
 const receipt = {status:'recorded',operation_identity:id,operator_id:scope.userId,request:b,result};
 const post=jest.fn(async()=>{expect(readPendingProblemBin(scope)).toEqual(p);throw new Error('lost response');});
 await expect(submitProblemBinOperation(p,post,jest.fn(),()=>true)).rejects.toThrow();
 expect(post).toHaveBeenCalledTimes(1);
 expect(readPendingProblemBin(scope)).toEqual(p);
 await expect(submitProblemBinOperation(pending,jest.fn(),jest.fn(),()=>true)).rejects.toThrow();
 for(const bad of [{...result,quantity:2},{...result,representation:'whole_cohort'},{...result,variant_id:id},{...result,count_anchor:undefined},{...result,movement_ids:[]}]) {
  await expect(recoverProblemBinOperation(scope,jest.fn().mockResolvedValue({...receipt,result:bad}),()=>true)).rejects.toThrow();
  expect(readPendingProblemBin(scope)).toEqual(p);
 }
 await recoverProblemBinOperation(scope,jest.fn().mockResolvedValue(receipt),()=>true);
 expect(readPendingProblemBin(scope)).toBeNull();expect(post).toHaveBeenCalledTimes(1);
});

test('I3C cohort receipt requires immutable full member set and GET-only recovery under the shared fence',async()=>{
 const ids=[id,'22345678-1234-4234-8234-123456789abc'];const cohort:any={version:2,...scope,context:'free_scan',body:{operation_id:id,mode:'quantity',representation:'whole_cohort',variant_id:'32345678-1234-4234-8234-123456789abc',product_scan:'SKU',source_location:'SRC',problem_bin_location:'PB',quantity:2,custody_version:'a'.repeat(64),member_ids:ids,cohort_fingerprint:'c'.repeat(64)}};
 const expected=JSON.parse(JSON.stringify(cohort));const out={status:'recorded',operation_identity:id,operator_id:9,request:expected.body,result:{context:'problem_bin_registration',operation_id:id,registration_id:id,mode:'quantity',representation:'whole_cohort',variant_id:cohort.body.variant_id,quantity:2,quantity_required:2,quantity_max:2,member_ids:[...ids],cohort_fingerprint:'c'.repeat(64),source_location:'SRC',source_status:'stowed',problem_bin_location:'PB',custody_version:'a'.repeat(64),movement_ids:[id,'42345678-1234-4234-8234-123456789abc']}};
 const post=jest.fn(async(body:any)=>{body.member_ids.pop();throw new Error('lost');});await expect(submitProblemBinOperation(cohort,post,async()=>out,()=>true)).rejects.toThrow();expect(readPendingProblemBin(scope)).toEqual(expected);
 for(const bad of [{...out,result:{...out.result,member_ids:ids.slice(0,1)}},{...out,result:{...out.result,cohort_fingerprint:'d'.repeat(64)}},{...out,request:{...out.request,member_ids:[...ids].reverse()}}]){await expect(recoverProblemBinOperation(scope,async()=>bad,()=>true)).rejects.toThrow();expect(readPendingProblemBin(scope)).toEqual(expected);}
 await expect(submitProblemBinOperation(pending,post,async()=>out,()=>true)).rejects.toThrow();expect(post).toHaveBeenCalledTimes(1);await recoverProblemBinOperation(scope,async()=>JSON.parse(JSON.stringify(out)),()=>true);expect(readPendingProblemBin(scope)).toBeNull();expect(post).toHaveBeenCalledTimes(1);
});


test('RC1330 terminal closure restores legacy and exact registration intents', async () => {
  const exact = {
    version:2 as const,...scope,context:'free_scan' as const,
    body:{
      operation_id:id,mode:'exact' as const,lasyncro_unit_id:'LSU-a',
      problem_bin_location:'PROBLEM',custody_version:'v1'
    }
  };

  for (const p of [pending,exact]) {
    savePendingProblemBin(p);

    const resolve = jest.fn().mockResolvedValue({
      status:'not_committed',operator_id:9,operation_identity:id,request:p.body
    });

    await expect(resolvePendingProblemBinOperation(scope,resolve,()=>true))
      .resolves.toEqual({status:'not_committed',pending:p});

    expect(resolve).toHaveBeenCalledWith(p);
    expect(readPendingProblemBin(scope)).toBeNull();
  }
});

test('RC1330 terminal resolution preserves exact cohort request identity', async () => {
  const p = {
    version:2 as const,...scope,context:'free_scan' as const,
    body:{
      operation_id:id,mode:'quantity' as const,
      representation:'whole_cohort' as const,
      variant_id:'32345678-1234-4234-8234-123456789abc',
      product_scan:'SKU',source_location:'SRC',problem_bin_location:'PB',
      quantity:2,custody_version:'a'.repeat(64),
      member_ids:[id,'22345678-1234-4234-8234-123456789abc'],
      cohort_fingerprint:'c'.repeat(64)
    }
  };

  savePendingProblemBin(p);

  const closure={
    status:'not_committed',operator_id:9,operation_identity:id,request:p.body
  };

  for (const bad of [
    {...closure,operator_id:10},
    {...closure,operation_identity:'wrong'},
    {...closure,request:{...p.body,quantity:1}},
    {...closure,request:{...p.body,member_ids:[...p.body.member_ids].reverse()}},
    {status:'unresolved'}
  ]) {
    await expect(resolvePendingProblemBinOperation(scope,async()=>bad,()=>true)).rejects.toThrow();
    expect(readPendingProblemBin(scope)).toEqual(p);
  }

  let current=true;
  await expect(resolvePendingProblemBinOperation(scope,async()=>{
    current=false;return closure;
  },()=>current)).rejects.toThrow();

  expect(readPendingProblemBin(scope)).toEqual(p);

  await expect(resolvePendingProblemBinOperation(scope,async()=>closure,()=>true))
    .resolves.toEqual({status:'not_committed',pending:p});
});

test('RC1330 recorded legacy outcome remains a distinct successful result', async () => {
  savePendingProblemBin(pending);
  const resolve=jest.fn().mockResolvedValue(recorded);

  await expect(resolvePendingProblemBinOperation(scope,resolve,()=>true))
    .resolves.toEqual({status:'recorded',pending});

  expect(readPendingProblemBin(scope)).toBeNull();

  await expect(resolvePendingProblemBinOperation(scope,resolve,()=>true)).rejects.toThrow();
  expect(resolve).toHaveBeenCalledTimes(1);
});


const exactPending={
  version:2 as const,...scope,context:'free_scan' as const,
  body:{
    operation_id:id,mode:'exact' as const,
    lasyncro_unit_id:'LSU-a',problem_bin_location:'PROBLEM',
    custody_version:'v1'
  }
};

const aggregatePending={
  version:2 as const,...scope,context:'free_scan' as const,
  body:{
    operation_id:id,mode:'quantity' as const,
    representation:'aggregate_counted' as const,
    variant_id:'32345678-1234-4234-8234-123456789abc',
    product_scan:'SKU',source_location:'SRC',
    problem_bin_location:'PROBLEM',quantity:2,
    custody_version:'a'.repeat(64)
  }
};

const cohortPending={
  ...aggregatePending,
  body:{
    ...aggregatePending.body,representation:'whole_cohort' as const,
    member_ids:[id,'22345678-1234-4234-8234-123456789abc'],
    cohort_fingerprint:'c'.repeat(64)
  }
};

const closureFor=(p:typeof pending|typeof exactPending|
  typeof aggregatePending|typeof cohortPending)=>({
    status:'not_committed',operator_id:9,
    operation_identity:p.version===2?p.body.operation_id:p.body.device_event_id,
    request:p.body
  });

test('RC1330 durable closure retains all four representations through repeated recovery',async()=>{
  for(const p of [pending,exactPending,aggregatePending,cohortPending]){
    localStorage.clear();
    savePendingProblemBin(p);

    for(let i=0;i<2;i++){
      await expect(resolvePendingProblemBinOperation(
        scope,async()=>closureFor(p),()=>true,
        {retainNoncommitment:true}
      )).resolves.toEqual({status:'not_committed',pending:p});

      expect(readPendingProblemBin(scope)).toEqual(p);
    }
  }
});

test('RC1330 cross-tab clearance requires the exact observed authoritative receipt',async()=>{
  savePendingProblemBin(pending);
  const observed=readPendingProblemBin(scope)!;

  await recoverProblemBinOperation(scope,async()=>recorded,()=>true);
  expect(readPendingProblemBin(scope)).toBeNull();

  const resolve=jest.fn().mockResolvedValue(recorded);

  await expect(resolvePendingProblemBinOperation(
    scope,resolve,()=>true,{observed,retainNoncommitment:true}
  )).resolves.toEqual({status:'recorded',pending});

  expect(resolve).toHaveBeenCalledWith(pending);
  expect(readPendingProblemBin(scope)).toBeNull();
});

test('RC1330 observed identity cannot replace newer pending work or accept foreign evidence',async()=>{
  savePendingProblemBin(pending);
  const resolve=jest.fn().mockResolvedValue(recorded);

  await expect(resolvePendingProblemBinOperation(
    scope,resolve,()=>true,{observed:exactPending}
  )).rejects.toThrow();

  expect(resolve).not.toHaveBeenCalled();

  for(const bad of [
    {...recorded,shop_id:8},
    {...recorded,request:{...body,quarantine_reason:'routine'}},
    {...closureFor(pending),shop_id:8},
    {...closureFor(pending),result:{}}
  ]){
    await expect(resolvePendingProblemBinOperation(
      scope,async()=>bad,()=>true,{retainNoncommitment:true}
    )).rejects.toThrow();

    expect(readPendingProblemBin(scope)).toEqual(pending);
  }
});

test('RC1330 fresh registration replaces a closed legacy or registration envelope atomically',async()=>{
  const nextId='42345678-1234-4234-8234-123456789abc';

  const next={
    ...exactPending,
    body:{...exactPending.body,operation_id:nextId}
  };

  const receipt={
    status:'recorded',operation_identity:nextId,operator_id:9,
    request:next.body,
    result:{
      context:'problem_bin_registration',
      registration_id:nextId,operation_id:nextId,
      lasyncro_unit_id:'LSU-a',problem_bin_location:'PROBLEM',
      quantity:1,source_location:'BIN-1',source_status:'stowed'
    }
  };

  for(const previous of [pending,exactPending,aggregatePending,cohortPending]){
    localStorage.clear();
    savePendingProblemBin(previous);

    const post=jest.fn(async()=>{
      expect(readPendingProblemBin(scope)).toEqual(next);
    });

    await expect(submitProblemBinOperation(
      next,post,async()=>receipt,()=>true,
      {pending:previous,resolve:async()=>({status:'unresolved'})}
    )).rejects.toThrow();

    expect(post).not.toHaveBeenCalled();
    expect(readPendingProblemBin(scope)).toEqual(previous);

    const resolve=jest.fn(async()=>{
      expect(readPendingProblemBin(scope)).toEqual(previous);
      return closureFor(previous);
    });

    await submitProblemBinOperation(
      next,post,async()=>receipt,()=>true,
      {pending:previous,resolve}
    );

    expect(resolve).toHaveBeenCalledWith(previous);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith(next.body);
    expect(readPendingProblemBin(scope)).toBeNull();
  }
});

test('RC1330 replacement failures preserve the old fence without dispatch',async()=>{
  savePendingProblemBin(pending);
  const post=jest.fn();

  await expect(submitProblemBinOperation(
    pending,post,jest.fn(),()=>true,
    {pending,resolve:async()=>closureFor(pending)}
  )).rejects.toThrow();

  const next={
    ...exactPending,
    body:{
      ...exactPending.body,
      operation_id:'42345678-1234-4234-8234-123456789abc'
    }
  };

  let current=true;

  await expect(submitProblemBinOperation(
    next,post,jest.fn(),()=>current,{
      pending,
      resolve:async()=>{current=false;return closureFor(pending);}
    }
  )).rejects.toThrow();

  const storage=jest.spyOn(Storage.prototype,'setItem')
    .mockImplementation(()=>{throw new Error('quota');});

  try{
    await expect(submitProblemBinOperation(
      next,post,jest.fn(),()=>true,
      {pending,resolve:async()=>closureFor(pending)}
    )).rejects.toThrow();
  }finally{storage.mockRestore();}

  expect(post).not.toHaveBeenCalled();
  expect(readPendingProblemBin(scope)).toEqual(pending);
});


test('RC1330 cleared terminal operation never resurrects', async()=>{
  savePendingProblemBin(pending);
  const observed=readPendingProblemBin(scope)!;

  await resolvePendingProblemBinOperation(
    scope,async()=>closureFor(pending),()=>true,
    {retainNoncommitment:true}
  );

  localStorage.clear();

  await resolvePendingProblemBinOperation(
    scope,async()=>closureFor(pending),()=>true,
    {observed,retainNoncommitment:true}
  );

  expect(readPendingProblemBin(scope)).toBeNull();
});
