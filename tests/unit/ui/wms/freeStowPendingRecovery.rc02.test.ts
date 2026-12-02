import { resolvePendingFreeStowOperation, readPendingFreeStow, submitFreeStowOperation, recoverFreeStowOperation } from '../../../../modules/wms/src/ui/freeStowPendingRecovery';
const scope = { shopId: 7, userId: 9 };
const body = { operation_id: '12345678-1234-4234-8234-123456789abc', source_scan: 'A', destination_scan: 'B', lasyncro_unit_id: 'LSU-a', custody_version: 'v1' };
const pending = { version: 1 as const, ...scope, body };
const receipt = { status: 'recorded', shop_id: 7, operator_id: 9, operation_identity: body.operation_id, request: body,
  result: { operation_id: body.operation_id, context: 'free_stow', quantity: 1, source_location: 'A', destination_location: 'B', lasyncro_unit_id: 'LSU-a', custody_version: 'v1' } };
let held = false;
beforeEach(() => { localStorage.clear(); held = false; Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: jest.fn(async (_k, _o, fn) => {
  if (held) return fn(null); held = true; try { return await fn({}); } finally { held = false; }
}) } }); });
test('persists immutable identity before a single POST and clears only matching authoritative GET', async () => {
  const post = jest.fn(async () => { expect(readPendingFreeStow(scope)).toEqual(pending); });
  const get = jest.fn().mockResolvedValue(receipt);
  await submitFreeStowOperation(pending, post, get, () => true);
  expect(post).toHaveBeenCalledWith(body); expect(get).toHaveBeenCalledWith(body.operation_id); expect(readPendingFreeStow(scope)).toBeNull();
});
test('lost response survives remount/repeated GET checks and prevents another POST', async () => {
  const post = jest.fn().mockRejectedValue(new Error('network'));
  await expect(submitFreeStowOperation(pending, post, jest.fn(), () => true)).rejects.toThrow();
  for (let i = 0; i < 2; i++) await expect(recoverFreeStowOperation(scope, jest.fn().mockResolvedValue({ status: 'unresolved' }), () => true)).rejects.toThrow();
  await expect(submitFreeStowOperation(pending, post, jest.fn(), () => true)).rejects.toThrow();
  expect(post).toHaveBeenCalledTimes(1); expect(readPendingFreeStow(scope)).toEqual(pending);
  await recoverFreeStowOperation(scope, jest.fn().mockResolvedValue(receipt), () => true);
  expect(readPendingFreeStow(scope)).toBeNull();
});
test('receipt tenant/actor/request/result mismatches and context switches cannot clear pending', async () => {
  await expect(submitFreeStowOperation(pending, jest.fn().mockRejectedValue(new Error()), jest.fn(), () => true)).rejects.toThrow();
  for (const value of [null, { ...receipt, shop_id: 8 }, { ...receipt, operator_id: 10 }, { ...receipt, request: { ...body, destination_scan: 'C' } },
    { ...receipt, result: { ...receipt.result, quantity: 2 } }, { ...receipt, result: { ...receipt.result, lasyncro_unit_id: 'LSU-other' } }]) {
    await expect(recoverFreeStowOperation(scope, jest.fn().mockResolvedValue(value), () => true)).rejects.toThrow();
    expect(readPendingFreeStow(scope)).toEqual(pending);
  }
  let current = true;
  await expect(recoverFreeStowOperation(scope, async () => { current = false; return receipt; }, () => current)).rejects.toThrow();
  expect(readPendingFreeStow({ shopId: 8, userId: 9 })).toBeNull(); expect(readPendingFreeStow({ shopId: 7, userId: 10 })).toBeNull();
  expect(readPendingFreeStow(scope)).toEqual(pending);
});
test('storage/lock failures fail before dispatch and concurrent tabs cannot transmit twice', async () => {
  const post = jest.fn(); const spy = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  await expect(submitFreeStowOperation(pending, post, jest.fn(), () => true)).rejects.toThrow(); spy.mockRestore();
  let release!: () => void; post.mockImplementation(() => new Promise(r => { release = r; }));
  const first = submitFreeStowOperation(pending, post, jest.fn().mockResolvedValue(receipt), () => true);
  await expect(submitFreeStowOperation(pending, post, jest.fn(), () => true)).rejects.toThrow();
  expect(post).toHaveBeenCalledTimes(1); release(); await first;
  Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
  await expect(submitFreeStowOperation(pending, post, jest.fn(), () => true)).rejects.toThrow(); expect(post).toHaveBeenCalledTimes(1);
});

const quantityBody={operation_id:'22345678-1234-4234-8234-123456789abc',mode:'quantity' as const,representation:'aggregate_counted' as const,source_scan:'A',destination_scan:'B',product_scan:'EAN',variant_id:'11111111-1111-4111-8111-111111111111',quantity:3,custody_version:'a'.repeat(64)};
const quantityPending={version:2 as const,...scope,body:quantityBody};
const quantityReceipt={status:'recorded',shop_id:7,operator_id:9,operation_identity:quantityBody.operation_id,request:quantityBody,result:{context:'free_stow',operation_id:quantityBody.operation_id,mode:'quantity',representation:'aggregate_counted',variant_id:quantityBody.variant_id,quantity:3,custody_version:quantityBody.custody_version,source_location:'A',destination_location:'B',verification:'aggregate_count',scanned_unit_ids:[]}};
test('RC02B quantity v2 uses the same write-ahead fence and exact authoritative quantity receipt',async()=>{
 const post=jest.fn(async()=>{expect(readPendingFreeStow(scope)).toEqual(quantityPending);});
 await submitFreeStowOperation(quantityPending,post,jest.fn().mockResolvedValue(quantityReceipt),()=>true);
 expect(post).toHaveBeenCalledWith(quantityBody);expect(readPendingFreeStow(scope)).toBeNull();
});
test('RC02B unresolved v2 fences v1 and mismatched quantity/mode/size receipts cannot clear it',async()=>{
 await expect(submitFreeStowOperation(quantityPending,jest.fn().mockRejectedValue(new Error('lost')),jest.fn(),()=>true)).rejects.toThrow();
 const post=jest.fn();await expect(submitFreeStowOperation(pending,post,jest.fn(),()=>true)).rejects.toThrow();expect(post).not.toHaveBeenCalled();
 for(const value of [{...quantityReceipt,result:{...quantityReceipt.result,quantity:2}},{...quantityReceipt,result:{...quantityReceipt.result,representation:'whole_cohort'}},{...quantityReceipt,padding:'x'.repeat(16384)}]){
  await expect(recoverFreeStowOperation(scope,jest.fn().mockResolvedValue(value),()=>true)).rejects.toThrow();expect(readPendingFreeStow(scope)).toEqual(quantityPending);
 }
 await recoverFreeStowOperation(scope,jest.fn().mockResolvedValue(quantityReceipt),()=>true);expect(readPendingFreeStow(scope)).toBeNull();
});
test('RC02B actual serialized pending size and invalid quantity prevent dispatch',async()=>{
 const post=jest.fn();for(const q of [0,-1,1.5,2147483648])await expect(submitFreeStowOperation({...quantityPending,body:{...quantityBody,quantity:q}},post,jest.fn(),()=>true)).rejects.toThrow();
 await expect(submitFreeStowOperation({...quantityPending,padding:'x'.repeat(8192)} as any,post,jest.fn(),()=>true)).rejects.toThrow();expect(post).not.toHaveBeenCalled();
});
test('RC02B whole receipt binds all unique members without claiming a scanned LSU',async()=>{
 const p={...quantityPending,body:{...quantityBody,representation:'whole_cohort' as const,quantity:2}};
 const result={...quantityReceipt.result,representation:'whole_cohort',quantity:2,verification:'whole_cohort_count',member_ids:['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222']};
 const r={...quantityReceipt,request:p.body,result};
 await expect(submitFreeStowOperation(p,jest.fn().mockRejectedValue(new Error('lost')),jest.fn(),()=>true)).rejects.toThrow();
 await expect(recoverFreeStowOperation(scope,jest.fn().mockResolvedValue({...r,result:{...result,member_ids:[result.member_ids[0],result.member_ids[0]]}}),()=>true)).rejects.toThrow();
 expect(readPendingFreeStow(scope)).toEqual(p);await expect(recoverFreeStowOperation(scope,jest.fn().mockResolvedValue(r),()=>true)).resolves.toEqual({quantity:2});
});
test('RC02B serialized 8 KiB envelope and 16 KiB outcome boundaries are inclusive; one byte over cannot clear',async()=>{
 const size=(v:unknown)=>new TextEncoder().encode(JSON.stringify(v)).byteLength;
 const p={...quantityPending,padding:''};p.padding='x'.repeat(8192-size(p));expect(size(p)).toBe(8192);
 await expect(submitFreeStowOperation(p,jest.fn().mockRejectedValue(new Error('lost')),jest.fn(),()=>true)).rejects.toThrow();expect(size(readPendingFreeStow(scope))).toBe(8192);
 const r={...quantityReceipt,padding:''};r.padding='x'.repeat(16384-size(r));expect(size(r)).toBe(16384);
 await expect(recoverFreeStowOperation(scope,jest.fn().mockResolvedValue({...r,padding:r.padding+'x'}),()=>true)).rejects.toThrow();expect(readPendingFreeStow(scope)).not.toBeNull();
 await expect(recoverFreeStowOperation(scope,jest.fn().mockResolvedValue(r),()=>true)).resolves.toEqual({quantity:3});
 const post=jest.fn();await expect(submitFreeStowOperation({...p,padding:p.padding+'x'},post,jest.fn(),()=>true)).rejects.toThrow();expect(post).not.toHaveBeenCalled();
});


test('RC1330 terminal closure restores exact and quantity intents without success', async () => {
  const cohort = {
    ...quantityPending,
    body: {...quantityBody, representation:'whole_cohort' as const}
  };

  for (const p of [pending, quantityPending, cohort]) {
    const post = jest.fn().mockRejectedValue(new Error('lost'));
    await expect(submitFreeStowOperation(p, post, jest.fn(), () => true)).rejects.toThrow();

    const resolve = jest.fn().mockResolvedValue({
      status:'not_committed', shop_id:scope.shopId,
      operator_id:scope.userId, operation_identity:p.body.operation_id,
      request:p.body
    });

    await expect(resolvePendingFreeStowOperation(scope, resolve, () => true))
      .resolves.toEqual({status:'not_committed', pending:p});

    expect(resolve).toHaveBeenCalledWith(p.body);
    expect(readPendingFreeStow(scope)).toBeNull();
    expect(post).toHaveBeenCalledTimes(1);
  }
});

test('RC1330 recorded terminal resolution confirms exactly once', async () => {
  await expect(submitFreeStowOperation(pending,
    jest.fn().mockRejectedValue(new Error('lost')), jest.fn(), () => true
  )).rejects.toThrow();

  const resolve = jest.fn().mockResolvedValue(receipt);
  await expect(resolvePendingFreeStowOperation(scope, resolve, () => true))
    .resolves.toEqual({status:'recorded',pending,quantity:1});

  await expect(resolvePendingFreeStowOperation(scope, resolve, () => true)).rejects.toThrow();
  expect(resolve).toHaveBeenCalledTimes(1);
});

test('RC1330 invalid closure and stale session preserve movement fence', async () => {
  await expect(submitFreeStowOperation(pending,
    jest.fn().mockRejectedValue(new Error('lost')), jest.fn(), () => true
  )).rejects.toThrow();

  const closure = {
    status:'not_committed',shop_id:7,operator_id:9,
    operation_identity:body.operation_id,request:body
  };

  for (const bad of [
    {...closure,shop_id:8},
    {...closure,operator_id:10},
    {...closure,operation_identity:'wrong'},
    {...closure,request:{...body,destination_scan:'C'}},
    {...closure,request:{...body,extra:true}},
    {status:'unresolved'}
  ]) {
    await expect(resolvePendingFreeStowOperation(scope, async()=>bad, ()=>true)).rejects.toThrow();
    expect(readPendingFreeStow(scope)).toEqual(pending);
  }

  let current = true;
  await expect(resolvePendingFreeStowOperation(scope, async()=>{
    current=false; return closure;
  }, ()=>current)).rejects.toThrow();

  expect(readPendingFreeStow(scope)).toEqual(pending);
});


const terminalClosure = {
  status:'not_committed',shop_id:7,operator_id:9,
  operation_identity:body.operation_id,request:body
};

async function saveInterruptedMovement() {
  await expect(submitFreeStowOperation(
    pending,jest.fn().mockRejectedValue(new Error('lost')),
    jest.fn(),()=>true
  )).rejects.toThrow();
}

test('RC1330 terminal noncommitment remains durable through repeated recovery and remount',async()=>{
  await saveInterruptedMovement();

  for(let i=0;i<2;i++){
    await expect(resolvePendingFreeStowOperation(
      scope,async()=>terminalClosure,()=>true,
      {retainNoncommitment:true}
    )).resolves.toEqual({status:'not_committed',pending});

    expect(readPendingFreeStow(scope)).toEqual(pending);
  }
});

test('RC1330 another tab clearing storage requires exact authoritative outcome verification',async()=>{
  await saveInterruptedMovement();

  const observed=readPendingFreeStow(scope)!;

  await recoverFreeStowOperation(scope,async()=>receipt,()=>true);
  expect(readPendingFreeStow(scope)).toBeNull();

  const resolve=jest.fn().mockResolvedValue(receipt);

  await expect(resolvePendingFreeStowOperation(
    scope,resolve,()=>true,{observed,retainNoncommitment:true}
  )).resolves.toEqual({status:'recorded',pending,quantity:1});

  expect(resolve).toHaveBeenCalledWith(body);
  expect(readPendingFreeStow(scope)).toBeNull();
});

test('RC1330 observed old operation cannot clear a newer durable operation',async()=>{
  await saveInterruptedMovement();

  const resolve=jest.fn().mockResolvedValue(receipt);

  await expect(resolvePendingFreeStowOperation(
    scope,resolve,()=>true,{observed:quantityPending}
  )).rejects.toThrow();

  expect(resolve).not.toHaveBeenCalled();
  expect(readPendingFreeStow(scope)).toEqual(pending);
});

test('RC1330 fresh movement atomically replaces only a verified terminally closed envelope',async()=>{
  await saveInterruptedMovement();

  const next={
    ...pending,
    body:{...body,operation_id:'32345678-1234-4234-8234-123456789abc'}
  };

  const nextReceipt={
    ...receipt,
    operation_identity:next.body.operation_id,
    request:next.body,
    result:{...receipt.result,operation_id:next.body.operation_id}
  };

  const post=jest.fn(async()=>{
    expect(readPendingFreeStow(scope)).toEqual(next);
  });

  await expect(submitFreeStowOperation(
    next,post,async()=>nextReceipt,()=>true,
    {pending,resolve:async()=>receipt}
  )).rejects.toThrow();

  expect(post).not.toHaveBeenCalled();
  expect(readPendingFreeStow(scope)).toEqual(pending);

  await expect(submitFreeStowOperation(
    pending,post,async()=>receipt,()=>true,
    {pending,resolve:async()=>terminalClosure}
  )).rejects.toThrow();

  expect(post).not.toHaveBeenCalled();

  const resolve=jest.fn(async()=>{
    expect(readPendingFreeStow(scope)).toEqual(pending);
    return terminalClosure;
  });

  await submitFreeStowOperation(
    next,post,async()=>nextReceipt,()=>true,{pending,resolve}
  );

  expect(resolve).toHaveBeenCalledWith(body);
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith(next.body);
  expect(readPendingFreeStow(scope)).toBeNull();
});

test('RC1330 failed closure replacement preserves the original durable fence',async()=>{
  await saveInterruptedMovement();

  const post=jest.fn();
  const next={
    ...pending,
    body:{...body,operation_id:'32345678-1234-4234-8234-123456789abc'}
  };

  let current=true;

  await expect(submitFreeStowOperation(
    next,post,jest.fn(),()=>current,{
      pending,
      resolve:async()=>{current=false;return terminalClosure;}
    }
  )).rejects.toThrow();

  expect(post).not.toHaveBeenCalled();
  expect(readPendingFreeStow(scope)).toEqual(pending);

  const storage=jest.spyOn(Storage.prototype,'setItem')
    .mockImplementation(()=>{throw new Error('quota');});

  try{
    await expect(submitFreeStowOperation(
      next,post,jest.fn(),()=>true,
      {pending,resolve:async()=>terminalClosure}
    )).rejects.toThrow();
  }finally{storage.mockRestore();}

  expect(post).not.toHaveBeenCalled();
  expect(readPendingFreeStow(scope)).toEqual(pending);
});


test('RC1330 cleared terminal operation never resurrects', async()=>{
  await saveInterruptedMovement();
  const observed=readPendingFreeStow(scope)!;

  await resolvePendingFreeStowOperation(
    scope,async()=>terminalClosure,()=>true,
    {retainNoncommitment:true}
  );

  localStorage.clear();

  await resolvePendingFreeStowOperation(
    scope,async()=>terminalClosure,()=>true,
    {observed,retainNoncommitment:true}
  );

  expect(readPendingFreeStow(scope)).toBeNull();
});
