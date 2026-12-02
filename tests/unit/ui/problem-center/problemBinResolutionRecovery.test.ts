import {resolvePendingSettlement,submitSettlement,readSettlement,recoverSettlement,type PendingSettlement} from '../../../../modules/problem-center/src/ui/problemBinResolutionRecovery';
const id='12345678-1234-4234-8234-123456789abc';
const p:PendingSettlement={version:1,shopId:7,userId:9,expectedBin:'PB',kind:'registration',request:{operation_id:id,registration_id:id,action:'write_off',lasyncro_unit_id:'LSU-a',problem_bin_scan:'PB',write_off_reason:'damaged'}};
const receipt={status:'recorded',operation_identity:id,operator_id:9,request:p.request,result:{registration_id:id,quantity:1,remaining_quantity:0,lasyncro_unit_id:'LSU-a',problem_bin_location:'PB',outcome:'written_off'}};
beforeEach(()=>{localStorage.clear();Object.defineProperty(navigator,'locks',{configurable:true,value:{request:async(_k:any,_o:any,fn:any)=>fn({})}});});
test('request is persisted before POST and only full matching receipt clears it',async()=>{const post=jest.fn(async()=>{expect(readSettlement(p)).toEqual(p);});await submitSettlement(p,post,async()=>receipt,()=>true);expect(post).toHaveBeenCalledTimes(1);expect(readSettlement(p)).toBeNull();});
test('lost response fences every new action and GET recovery never resends',async()=>{const post=jest.fn().mockRejectedValue(new Error('lost'));await expect(submitSettlement(p,post,async()=>receipt,()=>true)).rejects.toThrow();await expect(submitSettlement({...p,request:{...p.request,operation_id:'22345678-1234-4234-8234-123456789abc'}},post,async()=>receipt,()=>true)).rejects.toThrow();expect(post).toHaveBeenCalledTimes(1);await recoverSettlement(p,async()=>receipt,()=>true);expect(readSettlement(p)).toBeNull();});
test('foreign, changed, unresolved and late-context outcomes retain custody fence',async()=>{await expect(submitSettlement(p,async()=>{},async()=>({status:'unresolved'}),()=>true)).rejects.toThrow();for(const r of [{...receipt,operator_id:10},{...receipt,request:{...p.request,write_off_reason:'defective'}},{...receipt,result:{...receipt.result,registration_id:'other'}},{status:'unresolved'}]){await expect(recoverSettlement(p,async()=>r,()=>true)).rejects.toThrow();expect(readSettlement(p)).toEqual(p);}await expect(recoverSettlement(p,async()=>receipt,()=>false)).rejects.toThrow();expect(readSettlement(p)).toEqual(p);});
test('unavailable storage or lock prevents settlement HTTP',async()=>{const post=jest.fn();Object.defineProperty(navigator,'locks',{configurable:true,value:undefined});await expect(submitSettlement(p,post,async()=>receipt,()=>true)).rejects.toThrow();expect(post).not.toHaveBeenCalled();});

test('legacy receipt shape supports scanned bin aliases and binds the original incident',async()=>{
 const legacy:PendingSettlement={version:1,shopId:7,userId:9,expectedBin:'PB',kind:'legacy',request:{operation_id:id,problem_task_id:'22345678-1234-4234-8234-123456789abc',action:'release',problem_bin_scan:'PB-BARCODE',lasyncro_unit_id:'LSU-a',destination_scan:'DEST-BARCODE'}};
 const out={status:'recorded',operation_identity:id,operator_id:9,request:legacy.request,result:{problem_task_id:legacy.request.problem_task_id,lasyncro_unit_id:'LSU-a',problem_bin_location:'PB',outcome:'released',destination_location:'DEST'}};
 await expect(submitSettlement(legacy,async()=>{},async()=>({...out,result:{...out.result,problem_task_id:'other'}}),()=>true)).rejects.toThrow();expect(readSettlement(legacy)).toEqual(legacy);
 await recoverSettlement(legacy,async()=>out,()=>true);expect(readSettlement(legacy)).toBeNull();
});

test('I2C aggregate pending binds the prior counters and historical receipt under the shared fence',async()=>{
 const request={operation_id:id,registration_id:id,mode:'quantity',representation:'aggregate_counted',variant_id:'22345678-1234-4234-8234-123456789abc',action:'write_off',product_scan:'SKU',problem_bin_scan:'PB-BARCODE',quantity:2,expected_version:2,write_off_reason:'damaged'};
 const aggregate:any={version:1,shopId:7,userId:9,kind:'registration',expectedBin:'PB',request,expectedBalance:{original_quantity:5,remaining_quantity:3,released_quantity:1,written_off_quantity:1,expected_version:2}};
 const result={context:'problem_bin_registration_resolution',operation_id:id,registration_id:id,mode:'quantity',representation:'aggregate_counted',variant_id:request.variant_id,problem_bin_location:'PB',destination_location:null,outcome:'written_off',quantity:2,expected_version:2,balance_version:3,original_quantity:5,remaining_quantity:1,released_quantity:1,written_off_quantity:3,count_anchor:'32345678-1234-4234-8234-123456789abc',authority:'problem_center',movement_ids:['42345678-1234-4234-8234-123456789abc']};
 const out={status:'recorded',operation_identity:id,operator_id:9,request,result};
 const post=jest.fn(async()=>{expect(readSettlement(aggregate)).toEqual(aggregate);throw new Error('lost');});await expect(submitSettlement(aggregate,post,async()=>out,()=>true)).rejects.toThrow();expect(post).toHaveBeenCalledTimes(1);
 await expect(submitSettlement(p,post,async()=>receipt,()=>true)).rejects.toThrow();
 await expect(recoverSettlement(aggregate,async()=>({...out,result:{...result,balance_version:4}}),()=>true)).rejects.toThrow();expect(readSettlement(aggregate)).toEqual(aggregate);
 await recoverSettlement(aggregate,async()=>out,()=>true);expect(readSettlement(aggregate)).toBeNull();expect(post).toHaveBeenCalledTimes(1);
});

test('I2C aggregate counter, actor, identity and late-context mismatches never clear pending',async()=>{
 const request={operation_id:id,registration_id:id,mode:'quantity',representation:'aggregate_counted',variant_id:'22345678-1234-4234-8234-123456789abc',action:'release',product_scan:'SKU',problem_bin_scan:'PB',quantity:2,expected_version:0,destination_scan:'DEST-BARCODE'};
 const pending:any={version:1,shopId:7,userId:9,kind:'registration',expectedBin:'PB',request,expectedBalance:{original_quantity:5,remaining_quantity:5,released_quantity:0,written_off_quantity:0,expected_version:0}};
 const result={context:'problem_bin_registration_resolution',operation_id:id,registration_id:id,mode:'quantity',representation:'aggregate_counted',variant_id:request.variant_id,problem_bin_location:'PB',destination_location:'DEST',outcome:'released',quantity:2,expected_version:0,balance_version:1,original_quantity:5,remaining_quantity:3,released_quantity:2,written_off_quantity:0,count_anchor:'32345678-1234-4234-8234-123456789abc',authority:'management',movement_ids:['42345678-1234-4234-8234-123456789abc','52345678-1234-4234-8234-123456789abc']};
 const out={status:'recorded',operation_identity:id,operator_id:9,request,result};
 const post=jest.fn().mockRejectedValue(new Error('lost'));await expect(submitSettlement(pending,post,async()=>out,()=>true)).rejects.toThrow();
 for(const bad of [{...out,operator_id:10},{...out,request:{...request,quantity:1}},{...out,result:{...result,remaining_quantity:2,released_quantity:3}},{...out,result:{...result,variant_id:id}},{...out,result:{...result,movement_ids:[]}},{status:'unresolved'}]){
  await expect(recoverSettlement(pending,async()=>bad,()=>true)).rejects.toThrow();expect(readSettlement(pending)).toEqual(pending);
 }
 let current=true;await expect(recoverSettlement(pending,async()=>{current=false;return out;},()=>current)).rejects.toThrow();expect(readSettlement(pending)).toEqual(pending);expect(post).toHaveBeenCalledTimes(1);
 await recoverSettlement(pending,async()=>out,()=>true);expect(readSettlement(pending)).toBeNull();
});

test('I3C whole-cohort settlement binds immutable members and historical counters; GET never resubmits',async()=>{
 const ids=[id,'22345678-1234-4234-8234-123456789abc'];const cohort:any={version:1,shopId:7,userId:9,expectedBin:'PB',kind:'registration',expectedBalance:{original_quantity:2,remaining_quantity:2,released_quantity:0,written_off_quantity:0,expected_version:0},request:{operation_id:id,registration_id:id,mode:'quantity',representation:'whole_cohort',variant_id:'32345678-1234-4234-8234-123456789abc',action:'write_off',problem_bin_scan:'PB',product_scan:'SKU',quantity:2,expected_version:0,member_ids:ids,cohort_fingerprint:'c'.repeat(64),write_off_reason:'damaged'}};
 const expected=JSON.parse(JSON.stringify(cohort)),out={status:'recorded',operation_identity:id,operator_id:9,request:expected.request,result:{context:'problem_bin_registration_resolution',operation_id:id,registration_id:id,mode:'quantity',representation:'whole_cohort',variant_id:cohort.request.variant_id,member_ids:[...ids],cohort_fingerprint:'c'.repeat(64),problem_bin_location:'PB',destination_location:null,outcome:'written_off',quantity:2,original_quantity:2,remaining_quantity:0,released_quantity:0,written_off_quantity:2,expected_version:0,balance_version:1,authority:'problem_center',movement_ids:['42345678-1234-4234-8234-123456789abc']}};
 const post=jest.fn(async(value:any)=>{value.request.member_ids.pop();throw new Error('lost');});await expect(submitSettlement(cohort,post,async()=>out,()=>true)).rejects.toThrow();expect(readSettlement(cohort)).toEqual(expected);
 for(const bad of [{...out,result:{...out.result,member_ids:ids.slice(0,1)}},{...out,result:{...out.result,cohort_fingerprint:'d'.repeat(64)}},{...out,result:{...out.result,remaining_quantity:1}},{...out,request:{...out.request,quantity:1}}]){await expect(recoverSettlement(cohort,async()=>bad,()=>true)).rejects.toThrow();expect(readSettlement(cohort)).toEqual(expected);}
 await expect(submitSettlement(p,post,async()=>receipt,()=>true)).rejects.toThrow();expect(post).toHaveBeenCalledTimes(1);await recoverSettlement(cohort,async()=>JSON.parse(JSON.stringify(out)),()=>true);expect(readSettlement(cohort)).toBeNull();expect(post).toHaveBeenCalledTimes(1);
 const partial={...expected,request:{...expected.request,quantity:1,member_ids:[ids[0]]}};await expect(submitSettlement(partial,post,async()=>out,()=>true)).rejects.toThrow();expect(post).toHaveBeenCalledTimes(1);
});


test('RC1330 terminal closure distinguishes legacy and registration from committed settlement',async()=>{
  const legacy:PendingSettlement={
    ...p,kind:'legacy',
    request:{
      operation_id:id,problem_task_id:id,action:'release',
      problem_bin_scan:'PB',lasyncro_unit_id:'LSU-a',destination_scan:'DEST'
    }
  };

  for(const pending of [p,legacy]){
    const post=jest.fn().mockRejectedValue(new Error('lost'));
    await expect(submitSettlement(pending,post,jest.fn(),()=>true)).rejects.toThrow();

    const resolve=jest.fn().mockResolvedValue({
      status:'not_committed',operation_identity:id,operator_id:9,
      request:pending.request
    });

    await expect(resolvePendingSettlement(pending,resolve,()=>true))
      .resolves.toEqual({status:'not_committed',pending});

    expect(readSettlement(pending)).toBeNull();
    expect(resolve).toHaveBeenCalledWith(pending);
    expect(post).toHaveBeenCalledTimes(1);
  }
});

test('RC1330 aggregate and cohort terminal closure preserves exact request and balance intent',async()=>{
  const aggregate:PendingSettlement={
    ...p,
    request:{
      operation_id:id,registration_id:id,mode:'quantity',
      representation:'aggregate_counted',variant_id:id,
      action:'write_off',problem_bin_scan:'PB',product_scan:'SKU',
      quantity:2,expected_version:0,write_off_reason:'damaged'
    },
    expectedBalance:{
      original_quantity:2,remaining_quantity:2,released_quantity:0,
      written_off_quantity:0,expected_version:0
    }
  };

  const cohort:PendingSettlement={
    ...aggregate,
    request:{
      ...aggregate.request,
      mode:'quantity',representation:'whole_cohort',
      member_ids:[id,'22345678-1234-4234-8234-123456789abc'],
      cohort_fingerprint:'c'.repeat(64)
    } as PendingSettlement['request']
  };

  for(const pending of [aggregate,cohort]){
    await expect(submitSettlement(pending,
      jest.fn().mockRejectedValue(new Error('lost')),jest.fn(),()=>true
    )).rejects.toThrow();

    const closure={
      status:'not_committed',operation_identity:id,operator_id:9,
      request:pending.request
    };

    for(const bad of [
      {...closure,operator_id:10},
      {...closure,shop_id:8},
      {...closure,operation_identity:'wrong'},
      {...closure,request:{...pending.request,quantity:1}},
      {...closure,result:{}},
      {status:'unresolved'}
    ]){
      await expect(resolvePendingSettlement(pending,async()=>bad,()=>true)).rejects.toThrow();
      expect(readSettlement(pending)).toEqual(pending);
    }

    let current=true;
    await expect(resolvePendingSettlement(pending,async()=>{
      current=false;return closure;
    },()=>current)).rejects.toThrow();

    expect(readSettlement(pending)).toEqual(pending);

    await expect(resolvePendingSettlement(pending,async()=>closure,()=>true))
      .resolves.toEqual({status:'not_committed',pending});

    expect(readSettlement(pending)).toBeNull();
  }
});

test('RC1330 recorded settlement retains full committed receipt validation',async()=>{
  await expect(submitSettlement(p,jest.fn().mockRejectedValue(new Error('lost')),
    jest.fn(),()=>true)).rejects.toThrow();

  await expect(resolvePendingSettlement(p,async()=>({
    ...receipt,result:{...receipt.result,remaining_quantity:1}
  }),()=>true)).rejects.toThrow();

  expect(readSettlement(p)).toEqual(p);

  const resolve=jest.fn().mockResolvedValue(receipt);
  await expect(resolvePendingSettlement(p,resolve,()=>true))
    .resolves.toEqual({status:'recorded',pending:p});

  expect(readSettlement(p)).toBeNull();
  await expect(resolvePendingSettlement(p,resolve,()=>true)).rejects.toThrow();
  expect(resolve).toHaveBeenCalledTimes(1);
});


const rc1330Id='12345678-1234-4234-8234-123456789abc';
const rc1330NextId='42345678-1234-4234-8234-123456789abc';
const rc1330Scope={shopId:7,userId:9};

const rc1330Exact:PendingSettlement={
 version:1,...rc1330Scope,
 kind:'registration',expectedBin:'PB',
 request:{
  operation_id:rc1330Id,
  registration_id:rc1330Id,
  action:'write_off',
  problem_bin_scan:'PB',
  lasyncro_unit_id:'LSU-a',
  write_off_reason:'damaged'
 }
};

const rc1330Legacy:PendingSettlement={
 ...rc1330Exact,kind:'legacy',
 request:{
  operation_id:rc1330Id,
  problem_task_id:rc1330Id,
  action:'release',
  problem_bin_scan:'PB',
  lasyncro_unit_id:'LSU-a',
  destination_scan:'DEST'
 }
};

const rc1330Aggregate:PendingSettlement={
 ...rc1330Exact,
 expectedBalance:{
  original_quantity:2,remaining_quantity:2,
  released_quantity:0,written_off_quantity:0,
  expected_version:0
 },
 request:{
  operation_id:rc1330Id,registration_id:rc1330Id,
  mode:'quantity',representation:'aggregate_counted',
  variant_id:rc1330Id,action:'release',
  problem_bin_scan:'PB',product_scan:'SKU',
  quantity:2,expected_version:0,destination_scan:'DEST'
 }
};

const rc1330Cohort:PendingSettlement={
 ...rc1330Aggregate,
 request:{
  operation_id:rc1330Id,registration_id:rc1330Id,
  mode:'quantity',representation:'whole_cohort',
  variant_id:rc1330Id,action:'release',
  problem_bin_scan:'PB',product_scan:'SKU',
  quantity:2,expected_version:0,destination_scan:'DEST',
  member_ids:[
   rc1330Id,'22345678-1234-4234-8234-123456789abc'
  ],
  cohort_fingerprint:'c'.repeat(64)
 }
};

const rc1330Fixtures=[
 rc1330Legacy,rc1330Exact,rc1330Aggregate,rc1330Cohort
];

const rc1330Closure=(p:PendingSettlement)=>({
 status:'not_committed',
 operation_identity:p.request.operation_id,
 operator_id:p.userId,
 request:p.request
});

const rc1330Recorded=(p:PendingSettlement)=>({
 status:'recorded',
 operation_identity:p.request.operation_id,
 operator_id:p.userId,
 request:p.request,
 result:{
  registration_id:rc1330Id,
  quantity:1,remaining_quantity:0,
  lasyncro_unit_id:'LSU-a',
  problem_bin_location:'PB',
  outcome:'written_off'
 }
});

async function retainRC1330(p:PendingSettlement){
 await expect(submitSettlement(
  p,async()=>{throw new Error('lost response');},
  jest.fn(),()=>true
 )).rejects.toThrow();

 expect(readSettlement(p)).toEqual(p);
}

test('RC1330 retains terminal settlement closure across all four representations',async()=>{
 for(const p of rc1330Fixtures){
  localStorage.clear();
  await retainRC1330(p);

  for(let i=0;i<2;i++){
   await expect(resolvePendingSettlement(
    rc1330Scope,async()=>rc1330Closure(p),()=>true,
    {retainNoncommitment:true}
   )).resolves.toEqual({status:'not_committed',pending:p});

   expect(readSettlement(p)).toEqual(p);
  }
 }
});

test('RC1330 accepts exact observed recorded receipt after another tab clears its fence',async()=>{
 await retainRC1330(rc1330Exact);

 const observed=readSettlement(rc1330Scope)!;

 await recoverSettlement(
  rc1330Scope,async()=>rc1330Recorded(rc1330Exact),()=>true
 );

 expect(readSettlement(rc1330Scope)).toBeNull();

 await expect(resolvePendingSettlement(
  rc1330Scope,async()=>rc1330Recorded(observed),()=>true,
  {observed,retainNoncommitment:true}
 )).resolves.toEqual({status:'recorded',pending:observed});

 expect(readSettlement(rc1330Scope)).toBeNull();
});

test('RC1330 obsolete closed settlement never recreates a disappeared fence',async()=>{
 await retainRC1330(rc1330Exact);

 const observed=readSettlement(rc1330Scope)!;

 await resolvePendingSettlement(
  rc1330Scope,async()=>rc1330Closure(observed),()=>true
 );

 expect(readSettlement(rc1330Scope)).toBeNull();

 const persist=jest.spyOn(Storage.prototype,'setItem');

 try{
  await expect(resolvePendingSettlement(
   rc1330Scope,async()=>rc1330Closure(observed),()=>true,
   {observed,retainNoncommitment:true}
  )).resolves.toEqual({status:'not_committed',pending:observed});

  expect(persist).not.toHaveBeenCalled();
  expect(readSettlement(rc1330Scope)).toBeNull();
 }finally{persist.mockRestore();}
});

test('RC1330 atomically replaces a closed settlement with a fresh operation',async()=>{
 const next:PendingSettlement={
  ...rc1330Exact,
  request:{
   ...rc1330Exact.request,operation_id:rc1330NextId
  }
 };

 for(const previous of rc1330Fixtures){
  localStorage.clear();
  await retainRC1330(previous);

  const post=jest.fn(async()=>{
   expect(readSettlement(rc1330Scope)).toEqual(next);
  });

  await expect(submitSettlement(
   next,post,async()=>rc1330Recorded(next),()=>true,
   {pending:previous,resolve:async()=>({status:'unresolved'})}
  )).rejects.toThrow();

  expect(post).not.toHaveBeenCalled();
  expect(readSettlement(rc1330Scope)).toEqual(previous);

  const resolve=jest.fn(async()=>{
   expect(readSettlement(rc1330Scope)).toEqual(previous);
   return rc1330Closure(previous);
  });

  await submitSettlement(
   next,post,async()=>rc1330Recorded(next),()=>true,
   {pending:previous,resolve}
  );

  expect(resolve).toHaveBeenCalledWith(previous);
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith(next);
  expect(readSettlement(rc1330Scope)).toBeNull();
 }
});

test('RC1330 rejects superseded identities and foreign terminal evidence',async()=>{
 await retainRC1330(rc1330Exact);

 const resolve=jest.fn();

 await expect(resolvePendingSettlement(
  rc1330Scope,resolve,()=>true,
  {observed:rc1330Aggregate,retainNoncommitment:true}
 )).rejects.toThrow();

 expect(resolve).not.toHaveBeenCalled();

 for(const bad of [
  {...rc1330Closure(rc1330Exact),shop_id:8},
  {...rc1330Closure(rc1330Exact),operator_id:10},
  {...rc1330Closure(rc1330Exact),result:{}},
  {
   ...rc1330Closure(rc1330Exact),
   request:{...rc1330Exact.request,write_off_reason:'defective'}
  },
  {...rc1330Recorded(rc1330Exact),shop_id:8}
 ]){
  await expect(resolvePendingSettlement(
   rc1330Scope,async()=>bad,()=>true,
   {retainNoncommitment:true}
  )).rejects.toThrow();

  expect(readSettlement(rc1330Scope)).toEqual(rc1330Exact);
 }
});

test('RC1330 failed settlement replacement preserves the previous fence',async()=>{
 await retainRC1330(rc1330Exact);

 const post=jest.fn();

 await expect(submitSettlement(
  rc1330Exact,post,jest.fn(),()=>true,
  {pending:rc1330Exact,resolve:async()=>rc1330Closure(rc1330Exact)}
 )).rejects.toThrow();

 const next:PendingSettlement={
  ...rc1330Exact,
  request:{
   ...rc1330Exact.request,operation_id:rc1330NextId
  }
 };

 let current=true;

 await expect(submitSettlement(
  next,post,jest.fn(),()=>current,{
   pending:rc1330Exact,
   resolve:async()=>{
    current=false;
    return rc1330Closure(rc1330Exact);
   }
  }
 )).rejects.toThrow();

 const storage=jest.spyOn(Storage.prototype,'setItem')
  .mockImplementation(()=>{throw new Error('quota');});

 try{
  await expect(submitSettlement(
   next,post,jest.fn(),()=>true,
   {
    pending:rc1330Exact,
    resolve:async()=>rc1330Closure(rc1330Exact)
   }
  )).rejects.toThrow();
 }finally{storage.mockRestore();}

 expect(post).not.toHaveBeenCalled();
 expect(readSettlement(rc1330Scope)).toEqual(rc1330Exact);
});
