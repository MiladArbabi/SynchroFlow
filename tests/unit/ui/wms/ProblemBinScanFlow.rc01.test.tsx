import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ProblemBinScanFlow from '../../../../modules/wms/src/ui/components/ProblemBinScanFlow';
const pending = { version: 1, shopId: 7, userId: 9, context: 'free_scan', body: { device_event_id: 'event', lasyncro_unit_id: 'LSU-a', problem_bin_location: 'PROBLEM', quarantine_reason: 'damaged' } };
async function scan(value: string) {
  const field = screen.getByRole('textbox'); fireEvent.change(field, { target: { value } }); fireEvent.keyDown(field, { key: 'Enter' });
}
test('explicit reason required; rapid duplicate entry submits once', async () => {
  const submit = jest.fn(() => new Promise(() => {}));
  render(<ProblemBinScanFlow onResolveBin={async () => ({ location_code: 'PROBLEM' })} onQuarantine={jest.fn()} recovery={{ scopeKey: '7:9', read: () => null, submit, check: jest.fn(), writesEnabled: true }} />);
  await scan('PB'); await screen.findByPlaceholderText('Scan exact LSU label');
  await scan('LSU-a'); expect(submit).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'damaged' } });
  await scan('LSU-a'); await scan('LSU-a');
  expect(submit).toHaveBeenCalledTimes(1); expect(submit).toHaveBeenCalledWith('LSU-a', 'PROBLEM', 'damaged');
});
test('refresh/navigation restores pending with flag OFF; exit preserves it; checks never submit', async () => {
  const read = jest.fn(() => pending); const submit = jest.fn(); const check = jest.fn().mockRejectedValue(new Error('Still unresolved'));
  const exit = jest.fn();
  const props = { onResolveBin: jest.fn(), onQuarantine: jest.fn(), onExit: exit, recovery: { scopeKey: '7:9', read, submit, check, writesEnabled: false } };
  const view = render(<ProblemBinScanFlow {...props} />);
  expect(await screen.findByText(/LSU-a.*PROBLEM/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Done' })); expect(exit).toHaveBeenCalledTimes(1); expect(read()).toBe(pending);
  view.unmount(); render(<ProblemBinScanFlow {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Check again' })); await screen.findByText('Still unresolved');
  expect(submit).not.toHaveBeenCalled(); expect(props.onQuarantine).not.toHaveBeenCalled();
});
test('failed submission fences scanning and new actor cannot see old recovery', async () => {
  let saved: any = null;
  const submit = jest.fn(async () => { saved = pending; throw new Error('Connection lost'); });
  const props = { onResolveBin: jest.fn().mockResolvedValue({ location_code: 'PROBLEM' }), onQuarantine: jest.fn(), recovery: { scopeKey: '7:9', read: () => saved, submit, check: jest.fn(), writesEnabled: true } };
  const view = render(<ProblemBinScanFlow {...props} />); await scan('PB'); await screen.findByPlaceholderText('Scan exact LSU label');
  fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'damaged' } }); await scan('LSU-a');
  await screen.findByRole('button', { name: 'Check again' }); expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  view.rerender(<ProblemBinScanFlow {...props} recovery={{ ...props.recovery, scopeKey: '8:10', read: () => null }} />);
  await waitFor(() => expect(screen.queryByText(/LSU-a.*PROBLEM/)).not.toBeInTheDocument());
});

test('I1 exact scanning retains the bin, omits classification and suspends under Console',async()=>{
 const preview=jest.fn(async(lsu:string)=>({lasyncro_unit_id:lsu,custody_version:'v1',source_location:'A',product_title:'Cap'}));
 const submit=jest.fn().mockResolvedValue(undefined);const bin=jest.fn().mockResolvedValue({location_code:'PROBLEM'});
 const recovery={scopeKey:'i1',writesEnabled:true,read:()=>null,submit:jest.fn(),check:jest.fn(),registration:{preview,submit}};
 const view=render(<ProblemBinScanFlow onResolveBin={bin} onQuarantine={jest.fn()} recovery={recovery}/>);
 const enter=async(value:string)=>{const field=screen.getByRole('textbox');fireEvent.change(field,{target:{value}});fireEvent.keyDown(field,{key:'Enter'});};
 await enter('PB');await screen.findByLabelText('Scan exact LSU label');expect(screen.queryByLabelText('Reason')).toBeNull();
 await enter('LSU-a');await screen.findByText('Registered: 1',{selector:'[role="status"]'});
 expect(submit).toHaveBeenCalledWith(expect.objectContaining({mode:'exact',lasyncro_unit_id:'LSU-a',problem_bin_location:'PROBLEM'}));
 await enter('LSU-b');await screen.findByText('Registered: 2',{selector:'[role="status"]'});expect(bin).toHaveBeenCalledTimes(1);
 view.rerender(<ProblemBinScanFlow onResolveBin={bin} onQuarantine={jest.fn()} recovery={recovery} disabled/>);
 expect(screen.getByLabelText('Scan exact LSU label')).toBeDisabled();expect(submit).toHaveBeenCalledTimes(2);
});

test('I2C counted product requires source verification, starts Q=0 and retains bin after receipt',async()=>{
 const identify=jest.fn().mockResolvedValue({variant_id:'22345678-1234-4234-8234-123456789abc',product_title:'Counted cap',image_url:'/cap.png'});
 const previewQuantity=jest.fn().mockResolvedValue({mode:'quantity',representation:'aggregate_counted',variant_id:'22345678-1234-4234-8234-123456789abc',source_location:'A',problem_bin_location:'PROBLEM',custody_version:'a'.repeat(64),quantity_max:5,product_title:'Counted cap',image_url:'/cap.png'});
 const submit=jest.fn().mockResolvedValue(undefined),bin=jest.fn().mockResolvedValue({location_code:'PROBLEM'});
 const recovery:any={scopeKey:'i2c',writesEnabled:true,read:()=>null,submit:jest.fn(),check:jest.fn(),registration:{preview:jest.fn(),submit,aggregate:{identify,preview:previewQuantity}}};
 render(<ProblemBinScanFlow onResolveBin={bin} onQuarantine={jest.fn()} recovery={recovery}/>);
 const enter=async(label:string,value:string)=>{const field=await screen.findByLabelText(label);fireEvent.change(field,{target:{value}});fireEvent.keyDown(field,{key:'Enter'});};
 await enter('Scan Problem Bin barcode','PB');await enter('Scan product or exact LSU label','SKU');await screen.findByText('Counted cap');expect(submit).not.toHaveBeenCalled();
 await enter('Scan source location','A-BARCODE');const quantity=await screen.findByLabelText('Registration quantity');expect(quantity).toHaveValue(0);expect(screen.getByRole('button',{name:'Confirm registration'})).toBeDisabled();
 fireEvent.change(quantity,{target:{value:'3'}});expect(submit).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'Confirm registration'}));
 await screen.findByText('Registered: 3',{selector:'[role="status"]'});expect(submit).toHaveBeenCalledWith(expect.objectContaining({mode:'quantity',representation:'aggregate_counted',product_scan:'SKU',source_location:'A',quantity:3,problem_bin_location:'PROBLEM'}));
 expect(await screen.findByLabelText('Scan product or exact LSU label')).toHaveFocus();expect(bin).toHaveBeenCalledTimes(1);expect(previewQuantity).toHaveBeenCalledWith('SKU','A-BARCODE','PROBLEM');
});

test('I2C Console suspension preserves counted selection and prevents confirmation before restoring quantity focus',async()=>{
 const preview=jest.fn().mockResolvedValue({mode:'quantity',representation:'aggregate_counted',variant_id:'variant',source_location:'A',problem_bin_location:'PROBLEM',custody_version:'proof',quantity_max:5});const submit=jest.fn();
 const recovery:any={scopeKey:'console',writesEnabled:true,read:()=>null,submit:jest.fn(),check:jest.fn(),registration:{preview:jest.fn(),submit,aggregate:{identify:async()=>({variant_id:'variant',product_title:'Cap'}),preview}}};
 const props={onResolveBin:async()=>({location_code:'PROBLEM'}),onQuarantine:jest.fn(),recovery};const view=render(<ProblemBinScanFlow {...props}/>);
 const enter=async(label:string,value:string)=>{const field=await screen.findByLabelText(label);fireEvent.change(field,{target:{value}});fireEvent.keyDown(field,{key:'Enter'});};
 await enter('Scan Problem Bin barcode','PB');await enter('Scan product or exact LSU label','SKU');await enter('Scan source location','A');const quantity=await screen.findByLabelText('Registration quantity');fireEvent.change(quantity,{target:{value:'2'}});
 view.rerender(<ProblemBinScanFlow {...props} disabled/>);expect(screen.getByLabelText('Registration quantity')).toBeDisabled();expect(screen.getByRole('button',{name:'Confirm registration',hidden:true})).toBeDisabled();expect(submit).not.toHaveBeenCalled();
 view.rerender(<ProblemBinScanFlow {...props}/>);await waitFor(()=>expect(screen.getByLabelText('Registration quantity')).toHaveFocus());expect(screen.getByLabelText('Registration quantity')).toHaveValue(2);expect(preview).toHaveBeenCalledTimes(1);
});

test('I3C whole cohort requires zero-start complete confirmation and retains bin until authoritative receipt',async()=>{
 const ids=['12345678-1234-4234-8234-123456789abc','22345678-1234-4234-8234-123456789abc'];let done!:()=>void;
 const submit=jest.fn(()=>new Promise<void>(resolve=>{done=resolve;}));const preview=jest.fn().mockResolvedValue({mode:'quantity',representation:'whole_cohort',variant_id:'32345678-1234-4234-8234-123456789abc',source_location:'A',problem_bin_location:'PB',custody_version:'a'.repeat(64),member_ids:ids,cohort_fingerprint:'c'.repeat(64),quantity:2,quantity_required:2,quantity_max:2});
 const recovery:any={scopeKey:'i3c',writesEnabled:true,read:()=>null,submit:jest.fn(),check:jest.fn(),registration:{preview:jest.fn(),submit,aggregate:{identify:async()=>({variant_id:'32345678-1234-4234-8234-123456789abc',product_title:'Trusted cap',image_url:'/cap.png'}),preview}}};
 const bin=jest.fn().mockResolvedValue({location_code:'PB'});render(<ProblemBinScanFlow onResolveBin={bin} onQuarantine={jest.fn()} recovery={recovery}/>);
 const enter=async(label:string,value:string)=>{const el=await screen.findByLabelText(label);fireEvent.change(el,{target:{value}});fireEvent.keyDown(el,{key:'Enter'});};
 await enter('Scan Problem Bin barcode','PB');await enter('Scan product or exact LSU label','SKU');expect(await screen.findByText('Trusted cap')).toBeInTheDocument();expect(screen.getByAltText('')).toHaveAttribute('src','/cap.png');await enter('Scan source location','A');
 const q=await screen.findByLabelText('Registration quantity');expect(q).toHaveValue(0);expect(screen.getByText(/Complete cohort required: 2/)).toBeInTheDocument();
 fireEvent.change(q,{target:{value:'1'}});expect(screen.getByRole('button',{name:'Confirm complete cohort registration'})).toBeDisabled();expect(submit).not.toHaveBeenCalled();
 fireEvent.change(q,{target:{value:'2'}});fireEvent.click(screen.getByRole('button',{name:'Confirm complete cohort registration'}));await waitFor(()=>expect(submit).toHaveBeenCalledTimes(1));expect(screen.queryByText('Registered: 2',{selector:'[role="status"]'})).toBeNull();expect(screen.getByLabelText('Registration quantity')).toBeDisabled();
 expect(submit).toHaveBeenCalledWith(expect.objectContaining({representation:'whole_cohort',quantity:2,member_ids:ids,cohort_fingerprint:'c'.repeat(64),problem_bin_location:'PB'}));done();await screen.findByText('Registered: 2',{selector:'[role="status"]'});expect(await screen.findByLabelText('Scan product or exact LSU label')).toHaveFocus();expect(bin).toHaveBeenCalledTimes(1);
});

test('I3C changed membership gives guidance and preserves a GET-only registration fence',async()=>{
 const ids=['12345678-1234-4234-8234-123456789abc','22345678-1234-4234-8234-123456789abc'];let saved:any=null;
 const submit=jest.fn(async body=>{saved={version:2,body};throw {response:{data:{code:'PROBLEM_BIN_COHORT_CHANGED',error:'Changed'}}};});const check=jest.fn().mockRejectedValue(new Error('Still pending'));
 const recovery:any={scopeKey:'changed-cohort',writesEnabled:true,read:()=>saved,submit:jest.fn(),check,registration:{preview:jest.fn(),submit,aggregate:{identify:async()=>({variant_id:'variant',product_title:'Cap'}),preview:async()=>({mode:'quantity',representation:'whole_cohort',variant_id:'variant',source_location:'A',problem_bin_location:'PB',custody_version:'a'.repeat(64),member_ids:ids,cohort_fingerprint:'c'.repeat(64),quantity:2,quantity_required:2,quantity_max:2})}}};
 render(<ProblemBinScanFlow onResolveBin={async()=>({location_code:'PB'})} onQuarantine={jest.fn()} recovery={recovery}/>);
 const enter=async(label:string,value:string)=>{const field=await screen.findByLabelText(label);fireEvent.change(field,{target:{value}});fireEvent.keyDown(field,{key:'Enter'});};
 await enter('Scan Problem Bin barcode','PB');await enter('Scan product or exact LSU label','SKU');await enter('Scan source location','A');fireEvent.change(await screen.findByLabelText('Registration quantity'),{target:{value:'2'}});fireEvent.click(screen.getByRole('button',{name:'Confirm complete cohort registration'}));
 await screen.findByText(/Cohort membership or custody changed/);expect(screen.getByLabelText('Registration quantity')).toBeDisabled();fireEvent.click(screen.getByRole('button',{name:'Check again'}));await screen.findByText('Still pending');expect(submit).toHaveBeenCalledTimes(1);expect(check).toHaveBeenCalledTimes(1);expect(saved.body.member_ids).toEqual(ids);
});

test.each([
 ['FREE_STOW_ASSIGNED_STOW_REQUIRED','Use the assigned Stow task for this stock.'],
 ['FREE_STOW_LOCATION_INELIGIBLE','Scan an active warehouse or pick-bin source location.'],
])('RC03 translates %s and clears obsolete source errors when returning to products',async(code,message)=>{
 const recovery:any={scopeKey:code,writesEnabled:true,read:()=>null,submit:jest.fn(),check:jest.fn(),registration:{preview:jest.fn(),submit:jest.fn(),aggregate:{identify:async()=>({variant_id:'variant'}),preview:jest.fn().mockRejectedValue({response:{data:{error:code}}})}}};
 render(<ProblemBinScanFlow onResolveBin={async()=>({location_code:'PB'})} onQuarantine={jest.fn()} recovery={recovery}/>);
 const enter=async(label:string,value:string)=>{const field=await screen.findByLabelText(label);fireEvent.change(field,{target:{value}});fireEvent.keyDown(field,{key:'Enter'});};
 await enter('Scan Problem Bin barcode','PB');await enter('Scan product or exact LSU label','SKU');await enter('Scan source location','A');
 expect(await screen.findByText(message)).toBeInTheDocument();expect(screen.queryByText(code)).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Scan a different product'}));
 expect(screen.queryByRole('alert')).toBeNull();expect(await screen.findByLabelText('Scan product or exact LSU label')).toHaveFocus();
 expect(recovery.registration.submit).not.toHaveBeenCalled();
});

test('RC03 registration controls keep natural height through bin, product, source, quantity, receipt and recovery stages',async()=>{
 let saved:any=null;const submit=jest.fn(async()=>{});const check=jest.fn().mockRejectedValue(new Error('Still unresolved'));
 const recovery:any={scopeKey:'rc03-dimensions',writesEnabled:true,read:()=>saved,submit:jest.fn(),check,registration:{preview:async(lsu:string)=>({lasyncro_unit_id:lsu,custody_version:'proof'}),submit,aggregate:{identify:async()=>({variant_id:'v'}),preview:async()=>({mode:'quantity',representation:'aggregate_counted',variant_id:'v',source_location:'A',problem_bin_location:'PB',custody_version:'proof',quantity_max:5})}}};
 render(<ProblemBinScanFlow onResolveBin={async()=>({location_code:'PB'})} onQuarantine={jest.fn()} recovery={recovery} floorZones={[{id:'zone',name:'Zone',type:'pick',locations:[]} as any]}/>);
 const enter=async(label:string,value:string)=>{const field=await screen.findByLabelText(label);fireEvent.change(field,{target:{value}});fireEvent.keyDown(field,{key:'Enter'});};
 const responsive=(button:HTMLElement)=>{
  const classes=Array.from(button.classList).filter(c=>c.startsWith('css-'));
  const rules=Array.from(document.styleSheets).flatMap(sheet=>Array.from(sheet.cssRules)).map(rule=>rule.cssText).filter(text=>classes.some(c=>text.includes('.'+c)));
  expect(rules.some(text=>/min-width:\s*0px/.test(text)&&/width:\s*100%/.test(text))).toBe(true);
  expect(rules.some(text=>/min-width:\s*900px/.test(text)&&/width:\s*auto/.test(text))).toBe(true);
 };
 const compact=async()=>{const button=await screen.findByRole('button',{name:'Change Problem Bin'});responsive(button);expect(button).toHaveStyle({height:'38px',fontSize:'13px',alignSelf:'start'});expect(button.parentElement).toHaveStyle({alignContent:'start',alignItems:'start'});};
 await enter('Scan Problem Bin barcode','PB');await compact();
 await enter('Scan product or exact LSU label','SKU');await compact();expect(screen.getByRole('button',{name:'Scan a different product'})).toHaveStyle({height:'38px'});
 await enter('Scan source location','A');await compact();const quantity=await screen.findByLabelText('Registration quantity');responsive(screen.getByRole('button',{name:'Confirm registration'}));expect(screen.getByRole('button',{name:'Confirm registration'})).toHaveStyle({alignSelf:'start'});
 fireEvent.change(quantity,{target:{value:'2'}});fireEvent.click(screen.getByRole('button',{name:'Confirm registration'}));await screen.findByText('Registered: 2',{selector:'[role="status"]'});await compact();
 submit.mockImplementation(async(body:any)=>{saved={version:2,body};throw new Error('Connection lost');});
 await enter('Scan product or exact LSU label','LSU-a');await screen.findByText('Confirmation pending. Do not repeat the registration.');
 const retry=screen.getByRole('button',{name:'Check again'});responsive(retry);expect(retry).toHaveStyle({height:'38px',fontSize:'13px',alignSelf:'start'});expect(screen.getByRole('button',{name:'Change Problem Bin'})).toBeDisabled();
 fireEvent.click(retry);await screen.findByText('Still unresolved');expect(check).toHaveBeenCalledTimes(1);expect(submit).toHaveBeenCalledTimes(2);expect(saved).not.toBeNull();
});


import RC1330RegistrationFlow from '../../../../modules/wms/src/ui/components/ProblemBinScanFlow';
import {
 render as renderRecovery,
 screen as recoveryScreen,
 fireEvent as recoveryEvent,
 waitFor as waitRecovery,
 act as recoveryAct
} from '@testing-library/react';

const recoveryId='12345678-1234-4234-8234-123456789abc';

const interruptedExact={
 version:2 as const,shopId:7,userId:9,
 context:'free_scan' as const,
 body:{
  operation_id:recoveryId,mode:'exact' as const,
  lasyncro_unit_id:'LSU-a',problem_bin_location:'PB',
  custody_version:'v1'
 }
};

function registrationRecovery(initial:any){
 let durable=initial;

 const adapter={
  scopeKey:'7:9:1',
  writesEnabled:true,
  read:jest.fn(()=>durable),
  check:jest.fn(),
  submit:jest.fn(),
  resolve:jest.fn().mockResolvedValue({
   status:'not_committed',pending:initial
  }),
  registration:{
   preview:jest.fn().mockResolvedValue({
    lasyncro_unit_id:'LSU-a',custody_version:'v1',
    source_location:'SRC',product_title:'Cup'
   }),
   submit:jest.fn(async()=>{durable=null;})
  }
 };

 return {
  adapter,
  clear:()=>{durable=null;}
 };
}

test('RC1330 exact closure restores unit and bin without replay or success',async()=>{
 const {adapter}=registrationRecovery(interruptedExact);

 renderRecovery(<RC1330RegistrationFlow
  recovery={adapter}
  onResolveBin={jest.fn()}
  onQuarantine={jest.fn()}
 />);

 const input=await recoveryScreen.findByRole('textbox',{
  name:'Scan exact LSU label'
 });

 await waitRecovery(()=>expect(input).toBeEnabled());

 expect(input).toHaveValue('LSU-a');
 expect(adapter.registration.submit).not.toHaveBeenCalled();
 expect(adapter.check).not.toHaveBeenCalled();
 expect(adapter.read()).toEqual(interruptedExact);
 expect(recoveryScreen.queryByRole('button',{
  name:'Check again'
 })).not.toBeInTheDocument();

 recoveryEvent.keyDown(input,{key:'Enter'});

 await waitRecovery(()=>expect(
  adapter.registration.submit
 ).toHaveBeenCalledTimes(1));

 expect(adapter.registration.submit).toHaveBeenCalledWith(
  expect.objectContaining({
   mode:'exact',lasyncro_unit_id:'LSU-a',
   problem_bin_location:'PB',custody_version:'v1'
  }),
  interruptedExact,expect.any(Function)
 );

 expect(
  adapter.registration.submit.mock.calls[0][0].operation_id
 ).not.toBe(recoveryId);
});

test.each(['aggregate_counted','whole_cohort'])(
 'RC1330 restores %s quantity only after fresh custody proof',
 async representation=>{
  const body={
   operation_id:recoveryId,mode:'quantity' as const,
   representation,variant_id:recoveryId,
   product_scan:'SKU',source_location:'SRC',
   problem_bin_location:'PB',quantity:2,
   custody_version:'a'.repeat(64),
   ...(representation==='whole_cohort'?{
    member_ids:[
     recoveryId,'22345678-1234-4234-8234-123456789abc'
    ],
    cohort_fingerprint:'c'.repeat(64)
   }:{})
  };

  const pending={...interruptedExact,body};
  const {adapter}=registrationRecovery(pending);

  const aggregate={
   identify:jest.fn().mockResolvedValue({
    variant_id:recoveryId,product_title:'Cup'
   }),
   preview:jest.fn().mockResolvedValue({
    ...body,quantity_max:2,quantity_required:2
   })
  };

  const recovery={
   ...adapter,
   registration:{...adapter.registration,aggregate}
  };

  renderRecovery(<RC1330RegistrationFlow
   recovery={recovery}
   onResolveBin={jest.fn()}
   onQuarantine={jest.fn()}
  />);

  const count=await recoveryScreen.findByRole('spinbutton',{
   name:'Registration quantity'
  });

  await waitRecovery(()=>expect(count).toBeEnabled());

  expect(count).toHaveValue(2);
  expect(aggregate.preview).toHaveBeenCalledWith('SKU','SRC','PB');
  expect(adapter.registration.submit).not.toHaveBeenCalled();

  const button=recoveryScreen.getByRole('button',{
   name:representation==='whole_cohort'
    ?'Confirm complete cohort registration'
    :'Confirm registration'
  });

  recoveryEvent.click(button);

  await waitRecovery(()=>expect(
   adapter.registration.submit
  ).toHaveBeenCalledTimes(1));

  expect(adapter.registration.submit).toHaveBeenCalledWith(
   expect.objectContaining({representation,quantity:2}),
   pending,expect.any(Function)
  );
 }
);

test('RC1330 cross-tab clearance verifies observed registration before reporting success',async()=>{
 const {adapter,clear}=registrationRecovery(interruptedExact);

 adapter.resolve.mockRejectedValue(new Error('locked'));

 renderRecovery(<RC1330RegistrationFlow
  recovery={adapter}
  onResolveBin={jest.fn()}
  onQuarantine={jest.fn()}
 />);

 await recoveryScreen.findByText(
  'Confirmation remains pending. Do not repeat the registration.'
 );

 clear();

 adapter.resolve.mockResolvedValue({
  status:'recorded',pending:interruptedExact
 });

 recoveryEvent(window,new Event('storage'));
 recoveryEvent(window,new Event('online'));

 await waitRecovery(()=>expect(
  recoveryScreen.getAllByText('Registered: 1').length
 ).toBeGreaterThan(0));

 expect(adapter.resolve).toHaveBeenLastCalledWith({
  observed:interruptedExact
 });

 expect(adapter.registration.submit).not.toHaveBeenCalled();
 expect(adapter.check).not.toHaveBeenCalled();
});


test('RC1330 delayed exact preview cannot dispatch across a connection interruption',async()=>{
 let online=true;

 const descriptor=Object.getOwnPropertyDescriptor(navigator,'onLine');

 Object.defineProperty(navigator,'onLine',{
  configurable:true,get:()=>online
 });

 const {adapter}=registrationRecovery(null);

 const recovery={
  ...adapter,
  probeConnection:jest.fn().mockResolvedValue(undefined)
 };

 const view=renderRecovery(<RC1330RegistrationFlow
  recovery={recovery}
  onResolveBin={jest.fn().mockResolvedValue({location_code:'PB'})}
  onQuarantine={jest.fn()}
 />);

 try{
  const bin=recoveryScreen.getByRole('textbox',{
   name:'Scan Problem Bin barcode'
  });

  recoveryEvent.change(bin,{target:{value:'PB'}});
  recoveryEvent.keyDown(bin,{key:'Enter'});

  const input=await recoveryScreen.findByRole('textbox',{
   name:'Scan exact LSU label'
  });

  const proof={
   lasyncro_unit_id:'LSU-a',custody_version:'v1',
   source_location:'SRC',product_title:'Cup'
  };

  let release!:()=>void;

  recovery.registration.preview.mockImplementation(
   ()=>new Promise(resolve=>{release=()=>resolve(proof);})
  );

  recoveryEvent.change(input,{target:{value:'LSU-a'}});
  recoveryEvent.keyDown(input,{key:'Enter'});

  await waitRecovery(()=>expect(release).toBeDefined());

  online=false;
  recoveryEvent(window,new Event('offline'));

  await recoveryAct(async()=>{release();});

  expect(recovery.registration.submit).not.toHaveBeenCalled();
  expect(input).toBeDisabled();

  recovery.registration.preview.mockResolvedValue(proof);

  online=true;
  recoveryEvent(window,new Event('online'));

  await waitRecovery(()=>expect(input).toBeEnabled());

  expect(input).toHaveValue('LSU-a');
  expect(recovery.registration.submit).not.toHaveBeenCalled();

  recoveryEvent.keyDown(input,{key:'Enter'});

  await waitRecovery(()=>expect(
   recovery.registration.submit
  ).toHaveBeenCalledTimes(1));
 }finally{
  view.unmount();

  if(descriptor)Object.defineProperty(navigator,'onLine',descriptor);
  else Reflect.deleteProperty(navigator,'onLine');
 }
});

test('RC1330 counted registration retains quantity and revalidates custody before reconnect',async()=>{
 let online=true;
 const descriptor=Object.getOwnPropertyDescriptor(navigator,'onLine');

 Object.defineProperty(navigator,'onLine',{
  configurable:true,get:()=>online
 });

 const {adapter}=registrationRecovery(null);

 const proof={
  mode:'quantity' as const,
  representation:'aggregate_counted' as const,
  variant_id:recoveryId,
  source_location:'SRC',problem_bin_location:'PB',
  quantity_max:5,custody_version:'a'.repeat(64)
 };

 const aggregate={
  identify:jest.fn().mockResolvedValue({variant_id:recoveryId}),
  preview:jest.fn().mockResolvedValue(proof)
 };

 const recovery={
  ...adapter,
  registration:{...adapter.registration,aggregate},
  probeConnection:jest.fn().mockResolvedValue(undefined)
 };

 const view=renderRecovery(<RC1330RegistrationFlow
  recovery={recovery}
  onResolveBin={jest.fn().mockResolvedValue({location_code:'PB'})}
  onQuarantine={jest.fn()}
 />);

 const scan=async(label:string,value:string)=>{
  const input=await recoveryScreen.findByRole('textbox',{name:label});
  recoveryEvent.change(input,{target:{value}});
  recoveryEvent.keyDown(input,{key:'Enter'});
 };

 try{
  await scan('Scan Problem Bin barcode','PB');
  await scan('Scan product or exact LSU label','SKU');
  await scan('Scan source location','SRC');

  const count=await recoveryScreen.findByRole('spinbutton',{
   name:'Registration quantity'
  });

  recoveryEvent.change(count,{target:{value:'2'}});

  const button=recoveryScreen.getByRole('button',{
   name:'Confirm registration'
  });

  online=false;
  recoveryEvent(window,new Event('offline'));

  expect(count).toBeDisabled();
  expect(button).toBeDisabled();

  recoveryEvent.click(button);
  expect(adapter.registration.submit).not.toHaveBeenCalled();

  online=true;
  recoveryEvent(window,new Event('online'));

  await waitRecovery(()=>expect(button).toBeEnabled());

  expect(count).toHaveValue(2);
  expect(aggregate.preview).toHaveBeenCalledTimes(2);
  expect(adapter.registration.submit).not.toHaveBeenCalled();

  recoveryEvent.click(button);

  await waitRecovery(()=>expect(
   adapter.registration.submit
  ).toHaveBeenCalledTimes(1));

  expect(adapter.registration.submit).toHaveBeenCalledWith(
   expect.objectContaining({quantity:2,representation:'aggregate_counted'}),
   undefined,expect.any(Function)
  );
 }finally{
  view.unmount();

  if(descriptor)Object.defineProperty(navigator,'onLine',descriptor);
  else Reflect.deleteProperty(navigator,'onLine');
 }
});


test('RC1330 terminal closure with ineligible custody restores product verification without replay',async()=>{
 const pending={
  ...interruptedExact,
  body:{
   operation_id:recoveryId,
   mode:'quantity' as const,
   representation:'aggregate_counted' as const,
   variant_id:recoveryId,
   product_scan:'SKU',
   source_location:'SRC',
   problem_bin_location:'PB',
   quantity:2,
   custody_version:'a'.repeat(64)
  }
 };

 const {adapter}=registrationRecovery(pending);

 const aggregate={
  identify:jest.fn().mockResolvedValue({
   variant_id:recoveryId
  }),
  preview:jest.fn().mockRejectedValue({
   response:{status:409,data:{code:'SOURCE_CHANGED'}}
  })
 };

 const recovery={
  ...adapter,
  registration:{...adapter.registration,aggregate}
 };

 renderRecovery(<RC1330RegistrationFlow
  recovery={recovery}
  onResolveBin={jest.fn()}
  onQuarantine={jest.fn()}
 />);

 await recoveryScreen.findByText(
  'Stock changed. Verify the product and source again.'
 );

 const input=recoveryScreen.getByRole('textbox',{
  name:'Scan product or exact LSU label'
 });

 await waitRecovery(()=>expect(input).toBeEnabled());

 expect(input).toHaveValue('SKU');
 expect(recoveryScreen.queryByRole('spinbutton')).not.toBeInTheDocument();
 expect(adapter.read()).toEqual(pending);
 expect(adapter.registration.submit).not.toHaveBeenCalled();
 expect(adapter.check).not.toHaveBeenCalled();
 expect(recoveryScreen.queryByText('Registered: 2')).not.toBeInTheDocument();
});

test('RC1330 changed counted custody during reconnect requires source verification again',async()=>{
 let online=true;

 const descriptor=Object.getOwnPropertyDescriptor(navigator,'onLine');

 Object.defineProperty(navigator,'onLine',{
  configurable:true,get:()=>online
 });

 const {adapter}=registrationRecovery(null);

 const proof={
  mode:'quantity' as const,
  representation:'aggregate_counted' as const,
  variant_id:recoveryId,
  source_location:'SRC',
  problem_bin_location:'PB',
  quantity_max:5,
  custody_version:'a'.repeat(64)
 };

 const aggregate={
  identify:jest.fn().mockResolvedValue({variant_id:recoveryId}),
  preview:jest.fn().mockResolvedValue(proof)
 };

 const recovery={
  ...adapter,
  registration:{...adapter.registration,aggregate},
  probeConnection:jest.fn().mockResolvedValue(undefined)
 };

 const view=renderRecovery(<RC1330RegistrationFlow
  recovery={recovery}
  onResolveBin={jest.fn().mockResolvedValue({location_code:'PB'})}
  onQuarantine={jest.fn()}
 />);

 const scan=async(label:string,value:string)=>{
  const input=await recoveryScreen.findByRole('textbox',{name:label});
  await waitRecovery(()=>expect(input).toBeEnabled());
  recoveryEvent.change(input,{target:{value}});
  recoveryEvent.keyDown(input,{key:'Enter'});
 };

 try{
  await scan('Scan Problem Bin barcode','PB');
  await scan('Scan product or exact LSU label','SKU');
  await scan('Scan source location','SRC');

  const count=await recoveryScreen.findByRole('spinbutton',{
   name:'Registration quantity'
  });

  recoveryEvent.change(count,{target:{value:'2'}});

  online=false;
  recoveryEvent(window,new Event('offline'));

  expect(count).toBeDisabled();

  aggregate.preview.mockResolvedValue({
   ...proof,custody_version:'b'.repeat(64)
  });

  online=true;
  recoveryEvent(window,new Event('online'));

  await recoveryScreen.findByText(
   'Stock changed. Verify the source again.'
  );

  const source=await recoveryScreen.findByRole('textbox',{
   name:'Scan source location'
  });

  await waitRecovery(()=>expect(source).toBeEnabled());

  expect(recoveryScreen.queryByRole('spinbutton')).not.toBeInTheDocument();
  expect(adapter.registration.submit).not.toHaveBeenCalled();
  expect(aggregate.preview).toHaveBeenCalledTimes(2);
 }finally{
  view.unmount();

  if(descriptor)Object.defineProperty(navigator,'onLine',descriptor);
  else Reflect.deleteProperty(navigator,'onLine');
 }
});

// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 MI-D05 — geometry without placement
// (the bootstrapped root alone) never opens an empty map panel.
test('MI-D05 registration map requires placed geometry', () => {
 const recovery={scopeKey:'mi',writesEnabled:true,read:()=>null,submit:jest.fn(),check:jest.fn(),registration:{preview:jest.fn(),submit:jest.fn()}};
 const root={location_code:'WH-1-ROOT',type:'warehouse',position_x:null,position_y:null} as any;
 const view=render(<ProblemBinScanFlow onResolveBin={jest.fn()} onQuarantine={jest.fn()} recovery={recovery} floorZones={[root]}/>);
 expect(screen.queryByLabelText('Warehouse map')).toBeNull();
 view.rerender(<ProblemBinScanFlow onResolveBin={jest.fn()} onQuarantine={jest.fn()} recovery={recovery} floorZones={[root,{location_code:'PB-1',type:'bin',zone_type:'problem',position_x:1,position_y:1} as any]}/>);
 expect(screen.getByLabelText('Warehouse map')).toBeInTheDocument();
});
