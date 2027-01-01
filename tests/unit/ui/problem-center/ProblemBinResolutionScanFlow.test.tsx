import React from 'react';
import {render,screen,fireEvent,waitFor} from '@testing-library/react';
import Flow from '../../../../modules/problem-center/src/ui/components/ProblemBinResolutionScanFlow';
const item={id:'12345678-1234-4234-8234-123456789abc',kind:'registration' as const,lasyncro_unit_id:'LSU-a',problem_bin_location:'PB',quantity:1 as const};
test('physical unit mismatch cannot submit; valid write-off is independent and only receipt success closes',async()=>{
 const submit=jest.fn().mockResolvedValue(undefined),onExit=jest.fn(),onSettled=jest.fn();
 render(<Flow canDecideLoss item={item} recovery={{scopeKey:'7:9',read:()=>null,submit,check:jest.fn()}} onExit={onExit} onSettled={onSettled}/>);
 fireEvent.change(screen.getByLabelText('Scan Problem Bin code'),{target:{value:'PB-BARCODE'}});
 fireEvent.change(screen.getByLabelText('Scan exact unit label'),{target:{value:'LSU-other'}});
 fireEvent.click(screen.getByRole('button',{name:'Confirm write-off of verified unit'}));await screen.findByText('Verify the exact Problem Bin and unit.');expect(submit).not.toHaveBeenCalled();expect(onExit).not.toHaveBeenCalled();
 fireEvent.change(screen.getByLabelText('Scan exact unit label'),{target:{value:'LSU-a'}});fireEvent.click(screen.getByRole('button',{name:'Confirm write-off of verified unit'}));
 await waitFor(()=>expect(onSettled).toHaveBeenCalledTimes(1));expect(onExit).toHaveBeenCalledTimes(1);expect(submit).toHaveBeenCalledWith('registration',expect.objectContaining({action:'write_off',lasyncro_unit_id:'LSU-a',problem_bin_scan:'PB-BARCODE',write_off_reason:'damaged'}),'PB');
});
test('uncertain settlement remains fenced and check never submits another disposition',async()=>{
 let pending:any=null;const submit=jest.fn(async()=>{pending={request:{}};throw new Error('Lost response');}),check=jest.fn().mockRejectedValue(new Error('Unresolved')),onExit=jest.fn();
 render(<Flow canDecideLoss item={item} recovery={{scopeKey:'7:9',read:()=>pending,submit,check}} onExit={onExit} onSettled={jest.fn()}/>);
 fireEvent.change(screen.getByLabelText('Scan Problem Bin code'),{target:{value:'PB'}});fireEvent.change(screen.getByLabelText('Scan exact unit label'),{target:{value:'LSU-a'}});fireEvent.change(screen.getByLabelText('Scan release destination'),{target:{value:'DEST'}});fireEvent.click(screen.getByRole('button',{name:'Release verified unit'}));
 fireEvent.click(await screen.findByRole('button',{name:'Check settlement outcome'}));await screen.findByText('Unresolved');expect(submit).toHaveBeenCalledTimes(1);expect(check).toHaveBeenCalledTimes(1);expect(onExit).not.toHaveBeenCalled();expect(screen.queryByLabelText('Scan exact unit label')).toBeNull();
});

test('Console suspension fences scanner and disposition controls, then restores scan focus',async()=>{
 const recovery={scopeKey:'7:9',read:()=>null,submit:jest.fn(),check:jest.fn()};const props={item,recovery,onExit:jest.fn(),onSettled:jest.fn()};
 const view=render(<Flow {...props} suspended/>);expect(screen.getByLabelText('Scan Problem Bin code')).toBeDisabled();expect(screen.getByRole('button',{name:'Release verified unit',hidden:true})).toBeDisabled();
 view.rerender(<Flow {...props}/>);await waitFor(()=>expect(screen.getByLabelText('Scan Problem Bin code')).toHaveFocus());fireEvent.keyDown(screen.getByLabelText('Scan Problem Bin code'),{key:'Enter'});expect(screen.getByLabelText('Scan exact unit label')).toHaveFocus();
 expect(recovery.submit).not.toHaveBeenCalled();
});

test('I2C aggregate settlement uses selected remaining/version, explicit Q and independent dispositions',async()=>{
 const aggregate:any={id:item.id,kind:'registration',mode:'quantity',representation:'aggregate_counted',variant_id:'22345678-1234-4234-8234-123456789abc',problem_bin_location:'PB',quantity:3,original_quantity:5,remaining_quantity:3,released_quantity:1,written_off_quantity:1,expected_version:2,product_title:'Counted cap'};
 const submit=jest.fn().mockResolvedValue(undefined),onExit=jest.fn();render(<Flow canDecideLoss item={aggregate} recovery={{scopeKey:'7:9',read:()=>null,submit,check:jest.fn()}} onExit={onExit} onSettled={jest.fn()}/>);
 expect(screen.getByText(/Original: 5.*Remaining: 3.*Released: 1.*Written off: 1/)).toBeInTheDocument();
 fireEvent.change(screen.getByLabelText('Scan Problem Bin code'),{target:{value:'PB-BARCODE'}});fireEvent.change(screen.getByLabelText('Scan product label'),{target:{value:'SKU'}});
 const q=screen.getByLabelText('Settlement quantity');expect(q).toHaveValue(0);expect(screen.getByRole('button',{name:'Confirm quantity write-off'})).toBeDisabled();
 fireEvent.change(q,{target:{value:'2'}});fireEvent.click(screen.getByRole('button',{name:'Confirm quantity write-off'}));await waitFor(()=>expect(onExit).toHaveBeenCalledTimes(1));
 expect(submit).toHaveBeenCalledWith('registration',expect.objectContaining({mode:'quantity',quantity:2,expected_version:2,product_scan:'SKU',registration_id:item.id,action:'write_off'}),'PB',expect.objectContaining({original_quantity:5,remaining_quantity:3,expected_version:2}));
});

test('I2C full release uses exactly remaining custody and refuses an excessive quantity',async()=>{
 const aggregate:any={id:item.id,kind:'registration',mode:'quantity',representation:'aggregate_counted',variant_id:'22345678-1234-4234-8234-123456789abc',problem_bin_location:'PB',quantity:3,original_quantity:5,remaining_quantity:3,released_quantity:2,written_off_quantity:0,expected_version:1};
 const submit=jest.fn().mockResolvedValue(undefined);render(<Flow canDecideLoss item={aggregate} recovery={{scopeKey:'full',read:()=>null,submit,check:jest.fn()}} onExit={jest.fn()} onSettled={jest.fn()}/>);
 fireEvent.change(screen.getByLabelText('Scan Problem Bin code'),{target:{value:'PB'}});fireEvent.change(screen.getByLabelText('Scan product label'),{target:{value:'SKU'}});fireEvent.change(screen.getByLabelText('Scan release destination'),{target:{value:'DEST'}});
 fireEvent.change(screen.getByLabelText('Settlement quantity'),{target:{value:'4'}});expect(screen.getByRole('button',{name:'Release verified quantity'})).toBeDisabled();expect(submit).not.toHaveBeenCalled();
 fireEvent.change(screen.getByLabelText('Settlement quantity'),{target:{value:'3'}});fireEvent.click(screen.getByRole('button',{name:'Release verified quantity'}));
 await waitFor(()=>expect(submit).toHaveBeenCalledTimes(1));expect(submit).toHaveBeenCalledWith('registration',expect.objectContaining({action:'release',quantity:3,expected_version:1,destination_scan:'DEST'}),'PB',expect.objectContaining({remaining_quantity:3}));
});

test('I3C cohort only permits full membership and current version after physical verification',async()=>{
 const ids=['12345678-1234-4234-8234-123456789abc','22345678-1234-4234-8234-123456789abc'];const cohort:any={id:item.id,kind:'registration',mode:'quantity',representation:'whole_cohort',variant_id:'32345678-1234-4234-8234-123456789abc',member_ids:ids,cohort_fingerprint:'c'.repeat(64),problem_bin_location:'PB',quantity:2,original_quantity:2,remaining_quantity:2,released_quantity:0,written_off_quantity:0,expected_version:0};
 const submit=jest.fn().mockResolvedValue(undefined);render(<Flow canDecideLoss item={cohort} recovery={{scopeKey:'i3c',read:()=>null,submit,check:jest.fn()}} onExit={jest.fn()} onSettled={jest.fn()}/>);
 fireEvent.change(screen.getByLabelText('Scan Problem Bin code'),{target:{value:'PB'}});fireEvent.change(screen.getByLabelText('Scan product label'),{target:{value:'SKU'}});fireEvent.change(screen.getByLabelText('Scan release destination'),{target:{value:'DEST'}});
 const q=screen.getByLabelText('Settlement quantity');expect(q).toHaveValue(0);fireEvent.change(q,{target:{value:'1'}});expect(screen.getByRole('button',{name:'Release complete cohort'})).toBeDisabled();expect(screen.getByRole('button',{name:'Write off complete cohort'})).toBeDisabled();
 fireEvent.change(q,{target:{value:'2'}});fireEvent.click(screen.getByRole('button',{name:'Release complete cohort'}));await waitFor(()=>expect(submit).toHaveBeenCalledTimes(1));expect(submit).toHaveBeenCalledWith('registration',expect.objectContaining({representation:'whole_cohort',quantity:2,expected_version:0,member_ids:ids,cohort_fingerprint:'c'.repeat(64),action:'release'}),'PB',expect.objectContaining({remaining_quantity:2,expected_version:0}));
});

test('I3C whole-cohort write-off stays pending after membership refusal and checks never POST',async()=>{
 const ids=['12345678-1234-4234-8234-123456789abc','22345678-1234-4234-8234-123456789abc'];const cohort:any={id:item.id,kind:'registration',mode:'quantity',representation:'whole_cohort',variant_id:'variant',member_ids:ids,cohort_fingerprint:'c'.repeat(64),problem_bin_location:'PB',quantity:2,original_quantity:2,remaining_quantity:2,released_quantity:0,written_off_quantity:0,expected_version:0};
 let pending:any=null;const submit=jest.fn(async(_kind,r)=>{pending={request:r};throw {response:{data:{code:'PROBLEM_BIN_COHORT_MEMBERSHIP_CHANGED',error:'Changed'}}};});const check=jest.fn().mockRejectedValue(new Error('Still pending')),onExit=jest.fn();render(<Flow canDecideLoss item={cohort} recovery={{scopeKey:'cohort-write-off',read:()=>pending,submit,check}} onExit={onExit} onSettled={jest.fn()}/>);
 fireEvent.change(screen.getByLabelText('Scan Problem Bin code'),{target:{value:'PB'}});fireEvent.change(screen.getByLabelText('Scan product label'),{target:{value:'SKU'}});fireEvent.change(screen.getByLabelText('Settlement quantity'),{target:{value:'2'}});fireEvent.click(screen.getByRole('button',{name:'Write off complete cohort'}));await screen.findByText(/Cohort membership or custody changed/);expect(submit).toHaveBeenCalledWith('registration',expect.objectContaining({action:'write_off',representation:'whole_cohort',quantity:2,member_ids:ids}),'PB',expect.any(Object));expect(onExit).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'Check settlement outcome'}));await screen.findByText('Still pending');expect(submit).toHaveBeenCalledTimes(1);expect(check).toHaveBeenCalledTimes(1);
});


const interrupted={
 version:1 as const,shopId:7,userId:9,
 kind:'registration' as const,expectedBin:'PB',
 request:{
  operation_id:item.id,
  registration_id:item.id,
  action:'release' as const,
  problem_bin_scan:'PB-BARCODE',
  lasyncro_unit_id:'LSU-a',
  destination_scan:'DEST'
 }
};

function automaticSettlement(initial:any=interrupted){
 let durable=initial;
 const adapter={
  scopeKey:'7:9:1',
  read:()=>durable,
  check:jest.fn(),
  resolve:jest.fn().mockResolvedValue({
   status:'not_committed',pending:initial
  }),
  refreshCustody:jest.fn().mockResolvedValue([item]),
  submit:jest.fn(async()=>{durable=null;})
 };
 return {adapter,clear:()=>{durable=null;}};
}

test('RC1330 restores closed settlement only after fresh custody and explicit confirmation',async()=>{
 const {adapter}=automaticSettlement();

 const onExit=jest.fn(),onSettled=jest.fn();

 render(<Flow canDecideLoss item={item} recovery={adapter}
  onExit={onExit} onSettled={onSettled}/>);

 await screen.findByText(
  'Settlement was not recorded. Confirm the release again.'
 );

 expect(screen.getByLabelText('Scan Problem Bin code')).toHaveValue('PB-BARCODE');
 expect(screen.getByLabelText('Scan exact unit label')).toHaveValue('LSU-a');
 expect(screen.getByLabelText('Scan release destination')).toHaveValue('DEST');
 expect(adapter.refreshCustody).toHaveBeenCalledTimes(1);
 expect(adapter.submit).not.toHaveBeenCalled();
 expect(onSettled).not.toHaveBeenCalled();

 fireEvent.click(screen.getByRole('button',{name:'Release verified unit'}));

 await waitFor(()=>expect(onSettled).toHaveBeenCalledTimes(1));

 expect(adapter.submit).toHaveBeenCalledWith(
  'registration',
  expect.objectContaining({action:'release',destination_scan:'DEST'}),
  'PB',undefined,interrupted,expect.any(Function)
 );

 expect(adapter.submit.mock.calls[0][1].operation_id)
  .not.toBe(interrupted.request.operation_id);
 expect(onExit).toHaveBeenCalledTimes(1);
});

test('RC1330 recorded recovery confirms without resubmitting disposition',async()=>{
 const {adapter,clear}=automaticSettlement();
 const onExit=jest.fn(),onSettled=jest.fn();

 adapter.resolve.mockImplementation(async()=>{
  clear();
  return {status:'recorded',pending:interrupted};
 });

 render(<Flow canDecideLoss item={item} recovery={adapter}
  onExit={onExit} onSettled={onSettled}/>);

 await waitFor(()=>expect(onSettled).toHaveBeenCalledTimes(1));

 expect(onExit).toHaveBeenCalledTimes(1);
 expect(adapter.submit).not.toHaveBeenCalled();
 expect(adapter.check).not.toHaveBeenCalled();
});

test('RC1330 disappeared custody cannot restore a closed settlement',async()=>{
 const {adapter}=automaticSettlement();

 adapter.refreshCustody.mockResolvedValue([]);

 const onSettled=jest.fn();

 render(<Flow canDecideLoss item={item} recovery={adapter}
  onExit={jest.fn()} onSettled={onSettled}/>);

 await screen.findByText(
  'Custody changed. Return to Problem Center and select the current stock.'
 );

 expect(screen.queryByRole('button',{name:'Release verified unit'})).toBeNull();
 expect(adapter.read()).toEqual(interrupted);
 expect(adapter.submit).not.toHaveBeenCalled();
 expect(onSettled).not.toHaveBeenCalled();
});

test('RC1330 obsolete cross-tab closure resets rather than restores old inputs',async()=>{
 const {adapter,clear}=automaticSettlement();

 adapter.resolve.mockImplementation(async()=>{
  clear();
  return {status:'not_committed',pending:interrupted};
 });

 render(<Flow canDecideLoss item={item} recovery={adapter}
  onExit={jest.fn()} onSettled={jest.fn()}/>);

 await screen.findByText('Custody refreshed. Verify the current stock.');

 expect(screen.getByLabelText('Scan Problem Bin code')).toHaveValue('');
 expect(screen.getByLabelText('Scan exact unit label')).toHaveValue('');
 expect(screen.getByLabelText('Scan release destination')).toHaveValue('');
 expect(adapter.submit).not.toHaveBeenCalled();
});

test('RC1330 offline settlement resumes only after fresh server custody',async()=>{
 const descriptor=Object.getOwnPropertyDescriptor(navigator,'onLine');
 let online=true;

 Object.defineProperty(navigator,'onLine',{
  configurable:true,get:()=>online
 });

 const {adapter}=automaticSettlement(null);

 const view=render(<Flow canDecideLoss item={item} recovery={adapter}
  onExit={jest.fn()} onSettled={jest.fn()}/>);

 try{
  fireEvent.change(screen.getByLabelText('Scan Problem Bin code'),
   {target:{value:'PB'}});

  fireEvent.change(screen.getByLabelText('Scan exact unit label'),
   {target:{value:'LSU-a'}});

  fireEvent.change(screen.getByLabelText('Scan release destination'),
   {target:{value:'DEST'}});

  online=false;
  fireEvent(window,new Event('offline'));

  expect(screen.queryByRole('button',{name:'Release verified unit'})).toBeNull();
  expect(adapter.submit).not.toHaveBeenCalled();

  online=true;
  fireEvent(window,new Event('online'));

  const release=await screen.findByRole('button',{
   name:'Release verified unit'
  });

  expect(adapter.refreshCustody).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('Scan release destination')).toHaveValue('DEST');
  expect(adapter.submit).not.toHaveBeenCalled();

  fireEvent.click(release);

  await waitFor(()=>expect(adapter.submit).toHaveBeenCalledTimes(1));
 }finally{
  view.unmount();

  if(descriptor)Object.defineProperty(navigator,'onLine',descriptor);
  else Reflect.deleteProperty(navigator,'onLine');
 }
});


const recoveryMembers=[
 '12345678-1234-4234-8234-123456789abc',
 '22345678-1234-4234-8234-123456789abc'
];

function countedRecovery(cohort:boolean){
 const custody:any={
  id:item.id,kind:'registration',mode:'quantity',
  representation:cohort?'whole_cohort':'aggregate_counted',
  variant_id:'32345678-1234-4234-8234-123456789abc',
  problem_bin_location:'PB',quantity:2,
  original_quantity:2,remaining_quantity:2,
  released_quantity:0,written_off_quantity:0,
  expected_version:0,
  ...(cohort?{
   member_ids:recoveryMembers,
   cohort_fingerprint:'c'.repeat(64),
   settlement_scope:'whole_cohort'
  }:{})
 };

 const pending={
  ...interrupted,
  expectedBalance:{
   original_quantity:2,remaining_quantity:2,
   released_quantity:0,written_off_quantity:0,
   expected_version:0
  },
  request:{
   operation_id:item.id,
   registration_id:item.id,
   mode:'quantity',
   representation:custody.representation,
   variant_id:custody.variant_id,
   action:'write_off',
   problem_bin_scan:'PB',
   product_scan:'SKU',
   quantity:2,expected_version:0,
   write_off_reason:'defective',
   ...(cohort?{
    member_ids:recoveryMembers,
    cohort_fingerprint:'c'.repeat(64)
   }:{})
  }
 };

 const {adapter}=automaticSettlement(pending);
 adapter.refreshCustody.mockResolvedValue([custody]);

 return {custody,pending,adapter};
}

test.each([false,true])(
 'RC1330 restores counted settlement with current custody, cohort=%s',
 async cohort=>{
  const {custody,pending,adapter}=countedRecovery(cohort);

  render(<Flow canDecideLoss item={custody} recovery={adapter}
   onExit={jest.fn()} onSettled={jest.fn()}/>);

  await screen.findByText(
   'Settlement was not recorded. Confirm the write-off again.'
  );

  expect(screen.getByLabelText('Scan product label')).toHaveValue('SKU');
  expect(screen.getByLabelText('Settlement quantity')).toHaveValue(2);
  expect(screen.getByLabelText('Write-off reason')).toHaveValue('defective');

  expect(adapter.submit).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button',{
   name:cohort?'Write off complete cohort':'Confirm quantity write-off'
  }));

  await waitFor(()=>expect(adapter.submit).toHaveBeenCalledTimes(1));

  expect(adapter.submit).toHaveBeenCalledWith(
   'registration',
   expect.objectContaining({
    representation:custody.representation,
    quantity:2,action:'write_off',
    write_off_reason:'defective',
    expected_version:0
   }),
   'PB',pending.expectedBalance,pending,expect.any(Function)
  );
 }
);

test.each([false,true])(
 'RC1330 changed counted custody cannot restore obsolete inputs, cohort=%s',
 async cohort=>{
  const {custody,pending,adapter}=countedRecovery(cohort);

  const changed=cohort
   ?{...custody,cohort_fingerprint:'d'.repeat(64)}
   :{...custody,expected_version:1,quantity:1,
     remaining_quantity:1,released_quantity:1};

  adapter.refreshCustody.mockResolvedValue([changed]);

  render(<Flow canDecideLoss item={custody} recovery={adapter}
   onExit={jest.fn()} onSettled={jest.fn()}/>);

  await screen.findByText(
   'Custody changed. Return to Problem Center and select the current stock.'
  );

  expect(screen.queryByLabelText('Settlement quantity')).toBeNull();
  expect(adapter.read()).toEqual(pending);
  expect(adapter.submit).not.toHaveBeenCalled();
 }
);

describe('Release D slice 1: settlement by full address',()=>{
 const known:Record<string,{location_code:string;barcode:string|null}>={'Z-09-PB':{location_code:'PB',barcode:'PB-BARCODE'},'PB-BARCODE':{location_code:'PB',barcode:'PB-BARCODE'},'A-01-DEST':{location_code:'DEST',barcode:null}};
 const release=(bin:string,destination:string,resolveLocation:jest.Mock)=>{
  const submit=jest.fn().mockResolvedValue(undefined);
  render(<Flow canDecideLoss item={item} recovery={{scopeKey:'7:9',read:()=>null,submit,check:jest.fn(),resolveLocation}} onExit={jest.fn()} onSettled={jest.fn()}/>);
  fireEvent.change(screen.getByLabelText('Scan Problem Bin code'),{target:{value:bin}});fireEvent.change(screen.getByLabelText('Scan exact unit label'),{target:{value:'LSU-a'}});
  fireEvent.change(screen.getByLabelText('Scan release destination'),{target:{value:destination}});fireEvent.click(screen.getByRole('button',{name:'Release verified unit'}));
  return submit;
 };
 test('addresses are stored as internal codes; a scanned override stays the recorded proof',async()=>{
  const lookup=jest.fn(async(scan:string)=>known[scan]??null);
  const byAddress=release('Z-09-PB','A-01-DEST',lookup);
  await waitFor(()=>expect(byAddress).toHaveBeenCalledWith('registration',expect.objectContaining({problem_bin_scan:'PB',destination_scan:'DEST'}),'PB'));
 });
 test('an override and an unknown value are sent as scanned, for the server to judge',async()=>{
  const submit=release('PB-BARCODE','NOWHERE',jest.fn(async(scan:string)=>known[scan]??null));
  await waitFor(()=>expect(submit).toHaveBeenCalledWith('registration',expect.objectContaining({problem_bin_scan:'PB-BARCODE',destination_scan:'NOWHERE'}),'PB'));
 });
 test('an ambiguous label settles nothing',async()=>{
  const submit=release('Z-09-PB','TWICE',jest.fn(async(scan:string)=>{if(scan==='TWICE')throw {response:{status:409,data:{error:'This label matches more than one location.'}}};return known[scan]??null;}));
  await screen.findByText('This label matches more than one location.');expect(submit).not.toHaveBeenCalled();
 });
});
