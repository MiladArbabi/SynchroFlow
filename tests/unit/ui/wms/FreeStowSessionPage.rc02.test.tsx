import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import FreeStowSessionPage from '../../../../modules/wms/src/ui/pages/FreeStowSessionPage';
jest.mock('@lasyncro/shared/ui', () => ({ IsometricCanvas: (props: any) => <div data-testid="warehouse-canvas" data-selected={props.selectedLocationCode} data-highlight={props.destinationHighlight?.tone}>Warehouse map</div> }));
const recovery = () => ({ scopeKey: '7:9:1', writesEnabled: true, read: jest.fn(() => null),
  preview: jest.fn(async (q:any) => ({ source_location: 'A', ...(q.destination_scan ? { destination_location: 'B' } : {}), ...(q.lasyncro_unit_id ? { custody_version: 'v1', lasyncro_unit_id: q.lasyncro_unit_id } : {}) })),
  submit: jest.fn().mockResolvedValue(undefined), check: jest.fn().mockResolvedValue(undefined) });
const scan = (value:string) => { const input = screen.getByRole('textbox', { name: /Scan/ }); fireEvent.change(input, { target: { value } }); fireEvent.keyDown(input, { key: 'Enter' }); };
test('exact LSU remains one and waits for destination and authoritative completion',async()=>{
 const r=sequenceRecovery();let finish!:()=>void;r.submit.mockImplementation(()=>new Promise<void>(resolve=>{finish=resolve;}));
 render(<FreeStowSessionPage recovery={r} onExit={jest.fn()}/>);scan('A');await screen.findByRole('textbox',{name:'Scan product'});scan('LSU-a');await screen.findByRole('textbox',{name:'Scan new location'});
 expect(screen.getByTestId('scan-product-quantity')).toHaveTextContent('Quantity: 1');expect(r.submit).not.toHaveBeenCalled();scan('B');await waitFor(()=>expect(r.submit).toHaveBeenCalledTimes(1));scan('B');expect(r.submit).toHaveBeenCalledTimes(1);expect(screen.queryByText('Stock moved')).not.toBeInTheDocument();
 expect(r.submit).toHaveBeenCalledWith({source_scan:'A',destination_scan:'B',lasyncro_unit_id:'LSU-a',custody_version:'v1'});finish();await screen.findByText('Movements: 1');
});
test('pending remount permits only outcome check, suspension removes scanner, context change resets session', async () => {
 const r=recovery();r.read.mockReturnValue({body:{}} as any);const {rerender}=render(<FreeStowSessionPage recovery={r} onExit={jest.fn()}/>);
 expect(screen.queryByRole('textbox')).not.toBeInTheDocument();fireEvent.click(screen.getByRole('button',{name:'Check movement outcome'}));await waitFor(()=>expect(r.check).toHaveBeenCalledTimes(1));expect(r.submit).not.toHaveBeenCalled();
 rerender(<FreeStowSessionPage recovery={{...r,scopeKey:'8:10:2',read:()=>null}} suspended onExit={jest.fn()}/>);expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
 rerender(<FreeStowSessionPage recovery={{...r,scopeKey:'8:10:2',read:()=>null}} onExit={jest.fn()}/>);await screen.findByRole('textbox',{name:'Scan current location'});expect(screen.getByText('Movements: 0')).toBeInTheDocument();
});
test('whole cohort refuses partial count and quantity confirmation never submits',async()=>{
 const r=sequenceRecovery();const original=r.preview.getMockImplementation()!;r.preview.mockImplementation(async(q:any)=>({...await original(q),...(q.product_scan?{representation:'whole_cohort',quantity_max:2,quantity_required:2}:{})}));
 render(<FreeStowSessionPage recovery={r} onExit={jest.fn()}/>);scan('A');await screen.findByRole('textbox',{name:'Scan product'});scan('LSP-x');const count=await screen.findByRole('spinbutton',{name:'Quantity to move'});
 expect(count).toHaveValue(0);fireEvent.change(count,{target:{value:'1'}});expect(screen.getByRole('button',{name:'Confirm quantity'})).toBeDisabled();expect(r.submit).not.toHaveBeenCalled();
 fireEvent.change(count,{target:{value:'2'}});fireEvent.click(screen.getByRole('button',{name:'Confirm quantity'}));await screen.findByRole('textbox',{name:'Scan new location'});expect(r.submit).not.toHaveBeenCalled();
});
test('quantity one waits for explicit confirmation then final destination; duplicate confirmations cannot submit',async()=>{
 const r=sequenceRecovery();render(<FreeStowSessionPage recovery={r} onExit={jest.fn()}/>);scan('A');await screen.findByRole('textbox',{name:'Scan product'});scan('EAN');const count=await screen.findByRole('spinbutton',{name:'Quantity to move'});
 fireEvent.change(count,{target:{value:'1'}});fireEvent.keyDown(count,{key:'Enter'});expect(r.submit).not.toHaveBeenCalled();const button=screen.getByRole('button',{name:'Confirm quantity'});fireEvent.click(button);fireEvent.click(button);await screen.findByRole('textbox',{name:'Scan new location'});expect(r.submit).not.toHaveBeenCalled();scan('B');await screen.findByText('Units moved: 1');expect(r.submit).toHaveBeenCalledTimes(1);
});
async function selectSource(r: ReturnType<typeof recovery>) {render(<FreeStowSessionPage recovery={r} onExit={jest.fn()}/>);scan('LOC-A-3');await screen.findByRole('textbox',{name:'Scan product'});}
test('selected current location aliases retain the source and restore product focus without lookup',async()=>{
 const r=recovery();await selectSource(r);const calls=r.preview.mock.calls.length;scan('LOC-A-3');expect(await screen.findByRole('alert')).toHaveTextContent('Location already selected. Scan a product.');expect(r.preview).toHaveBeenCalledTimes(calls);expect(r.submit).not.toHaveBeenCalled();expect(screen.getByText('Current location: A')).toBeInTheDocument();await waitFor(()=>expect(screen.getByRole('textbox',{name:'Scan product'})).toHaveFocus());scan('A');expect(await screen.findByRole('alert')).toHaveTextContent('Location already selected. Scan a product.');expect(r.preview).toHaveBeenCalledTimes(calls);
});
test('recognized location after product 404 is read-only and never replaces the source',async()=>{
 const r=recovery();await selectSource(r);r.preview.mockImplementation(async(q:any)=>{if(q.product_scan)throw Object.assign(new Error('Request failed with status code 404'),{response:{status:404,data:{error:'FREE_STOW_PRODUCT_NOT_FOUND'}}});return {source_location:'C'};});
 scan('LOC-C-5');expect(await screen.findByRole('alert')).toHaveTextContent('Location already selected. Scan a product.');expect(r.preview).toHaveBeenLastCalledWith({source_scan:'LOC-C-5'});expect(r.submit).not.toHaveBeenCalled();expect(screen.getByText('Current location: A')).toBeInTheDocument();
});
test.each([
 [404,'FREE_STOW_PRODUCT_NOT_FOUND','Product not found. Scan a product barcode or unit label.'],
 [409,'FREE_STOW_STOCK_RESERVED','This stock is reserved for another task. Move available stock instead.'],
 [403,'FORBIDDEN','You do not have permission to move stock.'],
 [500,'INTERNAL_ERROR','Could not verify this scan. Try again.'],
 [409,'FREE_STOW_COHORT_INDIVIDUAL_SCAN_REQUIRED','Scan the individual unit label.'],
])('preview errors %s/%s are contextual and never submit',async(status,code,message)=>{
 const r=recovery();await selectSource(r);r.preview.mockRejectedValue(Object.assign(new Error(`Request failed with status code ${status}`),{response:{status,data:{error:code}}}));scan('UNKNOWN');expect(await screen.findByRole('alert')).toHaveTextContent(message);expect(screen.queryByText(/Request failed/)).not.toBeInTheDocument();expect(r.submit).not.toHaveBeenCalled();await waitFor(()=>expect(screen.getByRole('textbox',{name:code==='FREE_STOW_COHORT_INDIVIDUAL_SCAN_REQUIRED'?'Scan unit label':'Scan product'})).toHaveFocus());
});
test('a member without a seat reads why, not a missing permission',async()=>{
 const reason='You need a work seat to start new work. You can finish work already started.';
 const r=recovery();await selectSource(r);r.preview.mockRejectedValue(Object.assign(new Error('Request failed with status code 403'),{response:{status:403,data:{error:reason,code:'WORK_SEAT_REQUIRED',message:reason}}}));
 scan('UNKNOWN');expect(await screen.findByRole('alert')).toHaveTextContent(reason);expect(r.submit).not.toHaveBeenCalled();
});
test('plain stage prompts and explicit restart restore scanner focus',async()=>{
 const r=sequenceRecovery();await selectSource(r);expect(screen.getByRole('heading',{name:'What are you moving?'})).toBeInTheDocument();expect(screen.getByRole('list',{name:'Movement steps'}).querySelector('[aria-current="step"]')).toHaveTextContent('Product');scan('LSU-a');await screen.findByRole('textbox',{name:'Scan new location'});fireEvent.click(screen.getByRole('button',{name:'Change locations'}));await waitFor(()=>expect(screen.getByRole('textbox',{name:'Scan current location'})).toHaveFocus());expect(screen.queryByTestId('scan-product-card')).not.toBeInTheDocument();
});
test('responsive map retains source until final verified destination; one map and scanner focus',async()=>{
 const r=sequenceRecovery();// L1.3 FS-D09/D24: only a placed floor earns a map; on mobile it sits behind the canonical shell toggle.
 const zones=[{location_code:'A',barcode:'LOC-A-3',active:true,type:'bin',position_x:1,position_y:1},{location_code:'B',barcode:'LOC-B-4',active:true,type:'bin',position_x:2,position_y:1}] as any;
 render(<FreeStowSessionPage recovery={r} floorZones={zones} onExit={jest.fn()}/>);fireEvent.click(screen.getByRole('button',{name:'Show map'}));const map=screen.getByTestId('warehouse-canvas');expect(map).not.toHaveAttribute('data-highlight');scan('LOC-A-3');await screen.findByRole('textbox',{name:'Scan product'});expect(map).toHaveAttribute('data-selected','A');scan('LSU-a');await waitFor(()=>expect(screen.getByRole('textbox',{name:'Scan new location'})).toHaveFocus());expect(map).toHaveAttribute('data-selected','A');scan('LOC-B-4');await screen.findByText('Stock moved');expect(map).toHaveAttribute('data-selected','B');expect(map).toHaveAttribute('data-highlight','confirmed');expect(screen.getAllByTestId('warehouse-canvas')).toHaveLength(1);
});

const sequenceRecovery = () => {
 const r = recovery();
 r.preview.mockImplementation(async (q:any) => ({ source_location:'A', ...(q.destination_scan ? {destination_location:'B'} : {}),
  ...(q.lasyncro_unit_id ? {lasyncro_unit_id:q.lasyncro_unit_id,variant_id:'11111111-1111-4111-8111-111111111111',custody_version:'v1',product_title:'Blue cup',image_url:'/cup.png'} : {}),
  ...(q.product_scan ? {variant_id:'11111111-1111-4111-8111-111111111111',representation:'aggregate_counted',quantity_max:5,custody_version:'a'.repeat(64),source_custody_version:'c'.repeat(64),product_title:'Blue cup',image_url:'/cup.png'} : {}) }));
 return r;
};
test('SEQUENCE exact LSU identifies read-only before final destination intent and resets only selection',async()=>{
 const r=sequenceRecovery();const exit=jest.fn();render(<FreeStowSessionPage recovery={r} onExit={exit}/>);
 expect(screen.getByRole('list',{name:'Movement steps'})).toHaveTextContent(/Current location.*Product.*New location/);
 scan('A');await screen.findByRole('textbox',{name:'Scan product'});scan('LSU-a');
 await screen.findByRole('textbox',{name:'Scan new location'});expect(r.submit).not.toHaveBeenCalled();expect(r.preview).toHaveBeenLastCalledWith({source_scan:'A',lasyncro_unit_id:'LSU-a'});
 expect(screen.getByText('Blue cup')).toBeInTheDocument();expect(screen.getByTestId('scan-product-image').querySelector('img')).toHaveAttribute('src','/cup.png');
 scan('B');await screen.findByText('Stock moved');expect(r.submit).toHaveBeenCalledTimes(1);
 expect(screen.getByText('A → B')).toBeInTheDocument();expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'Move another product'}));await waitFor(()=>expect(screen.getByRole('textbox',{name:'Scan current location'})).toHaveFocus());
 expect(screen.getByText('Movements: 1')).toBeInTheDocument();expect(screen.getByText('Units moved: 1')).toBeInTheDocument();expect(screen.queryByText('Blue cup')).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'Exit',exact:true}));expect(exit).not.toHaveBeenCalled();
 expect(await screen.findByText('Nothing else changes when you leave.',{exact:false})).toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'Leave Free Stow'}));expect(exit).toHaveBeenCalled();
});
test('SEQUENCE quantity confirmation is read-only and final scan submits the confirmed count',async()=>{
 const r=sequenceRecovery();render(<FreeStowSessionPage recovery={r} onExit={jest.fn()}/>);scan('A');await screen.findByRole('textbox',{name:'Scan product'});scan('EAN');
 const count=await screen.findByRole('spinbutton',{name:'Quantity to move'});expect(count).toHaveValue(0);expect(screen.getByRole('button',{name:'Confirm quantity'})).toBeDisabled();
 fireEvent.change(count,{target:{value:'3'}});fireEvent.click(screen.getByRole('button',{name:'Confirm quantity'}));
 await waitFor(()=>expect(screen.getByRole('textbox',{name:'Scan new location'})).toHaveFocus());expect(r.submit).not.toHaveBeenCalled();
 scan('B');await screen.findByText('Stock moved');expect(r.submit).toHaveBeenCalledWith({mode:'quantity',representation:'aggregate_counted',source_scan:'A',destination_scan:'B',product_scan:'EAN',variant_id:'11111111-1111-4111-8111-111111111111',quantity:3,custody_version:'a'.repeat(64)});expect(screen.getByText('Units moved: 3')).toBeInTheDocument();
});
test('SEQUENCE invalid destination and changed source custody never replace the verified product or submit',async()=>{
 const r=sequenceRecovery();render(<FreeStowSessionPage recovery={r} onExit={jest.fn()}/>);scan('A');await screen.findByRole('textbox',{name:'Scan product'});scan('EAN');
 const count=await screen.findByRole('spinbutton',{name:'Quantity to move'});fireEvent.change(count,{target:{value:'2'}});fireEvent.click(screen.getByRole('button',{name:'Confirm quantity'}));await screen.findByRole('textbox',{name:'Scan new location'});
 const original=r.preview.getMockImplementation()!;
 r.preview.mockRejectedValueOnce(Object.assign(new Error('invalid'),{response:{status:409,data:{error:'FREE_STOW_DESTINATION_INELIGIBLE'}}}));scan('INVALID');await screen.findByRole('alert');expect(r.submit).not.toHaveBeenCalled();
 r.preview.mockImplementation(async(q:any)=>({...await original(q),source_custody_version:'d'.repeat(64),product_title:'Replacement'}));
 await waitFor(()=>expect(screen.getByRole('textbox',{name:'Scan new location'})).toHaveFocus());scan('B');await screen.findByText('Stock changed. Start this movement again.');expect(r.submit).not.toHaveBeenCalled();expect(screen.getByText('Blue cup')).toBeInTheDocument();expect(screen.queryByText('Replacement')).not.toBeInTheDocument();
});
test('SEQUENCE final exact scan fences duplicate submission and uncertain outcomes require GET recovery',async()=>{
 const r=sequenceRecovery();let reject!:(e:Error)=>void;r.submit.mockImplementation(()=>new Promise((_,no)=>{reject=no;}));
 render(<FreeStowSessionPage recovery={r} onExit={jest.fn()}/>);scan('A');await screen.findByRole('textbox',{name:'Scan product'});scan('LSU-a');await screen.findByRole('textbox',{name:'Scan new location'});
 scan('B');await waitFor(()=>expect(r.submit).toHaveBeenCalledTimes(1));scan('B');expect(r.submit).toHaveBeenCalledTimes(1);expect(screen.queryByText('Stock moved')).not.toBeInTheDocument();
 r.read.mockReturnValue({body:{}} as any);reject(new Error('uncertain'));await screen.findByRole('button',{name:'Check movement outcome'});r.check.mockRejectedValue(new Error('unresolved'));fireEvent.click(screen.getByRole('button',{name:'Check movement outcome'}));await screen.findByText('Confirmation remains pending. Do not repeat the movement.');expect(r.submit).toHaveBeenCalledTimes(1);expect(screen.queryByRole('button',{name:'Move another product'})).not.toBeInTheDocument();
});


const interruptedMovement = {
  version:1 as const,shopId:7,userId:9,
  body:{
    operation_id:'12345678-1234-4234-8234-123456789abc',
    source_scan:'A',destination_scan:'B',
    lasyncro_unit_id:'LSU-a',custody_version:'v1'
  }
};

test('RC1330 automatically confirms a recorded movement without another submission',async()=>{
  const base=sequenceRecovery();
  base.read.mockReturnValue(interruptedMovement as any);
  const r={...base,resolve:jest.fn(async()=>{
    base.read.mockReturnValue(null);
    return {status:'recorded' as const,pending:interruptedMovement,quantity:1};
  })};

  render(<FreeStowSessionPage recovery={r} onExit={jest.fn()}/>);
  await screen.findByText('Stock moved');
  expect(screen.getByText('Units moved: 1')).toBeInTheDocument();
  expect(r.resolve).toHaveBeenCalledTimes(1);
  expect(r.submit).not.toHaveBeenCalled();
  expect(r.check).not.toHaveBeenCalled();
  expect(screen.queryByRole('button',{name:'Check movement outcome'})).not.toBeInTheDocument();
});

test('RC1330 terminal noncommitment revalidates and restores the destination without replay or green success',async()=>{
  const base=sequenceRecovery();
  base.read.mockReturnValue(interruptedMovement as any);
  const r={...base,resolve:jest.fn(async()=>{
    return {status:'not_committed' as const,pending:interruptedMovement};
  })};

  render(<FreeStowSessionPage recovery={r} onExit={jest.fn()}/>);
  const input=await screen.findByRole('textbox',{name:'Scan new location'});

  expect(input).toHaveValue('B');
  expect(screen.getByText('Units moved: 0')).toBeInTheDocument();
  expect(screen.queryByText('Stock moved')).not.toBeInTheDocument();
  expect(r.submit).not.toHaveBeenCalled();

  expect(r.preview).toHaveBeenCalledWith({
    source_scan:'A',destination_scan:'B',lasyncro_unit_id:'LSU-a'
  });

  base.submit.mockImplementation(async()=>{
    base.read.mockReturnValue(null);
  });

  fireEvent.keyDown(input,{key:'Enter'});
  await screen.findByText('Stock moved');
  expect(r.submit).toHaveBeenCalledTimes(1);
});

test('RC1330 unresolved recovery keeps scanning suspended and probes again on reconnect',async()=>{
  const base=sequenceRecovery();
  base.read.mockReturnValue(interruptedMovement as any);
  const r={...base,resolve:jest.fn().mockRejectedValue(new Error('unresolved'))};

  render(<FreeStowSessionPage recovery={r} onExit={jest.fn()}/>);
  await screen.findByText('Confirmation remains pending. Do not repeat the movement.');

  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  expect(screen.queryByRole('button',{name:'Check movement outcome'})).not.toBeInTheDocument();
  expect(r.submit).not.toHaveBeenCalled();

  fireEvent(window,new Event('online'));
  await waitFor(()=>expect(r.resolve).toHaveBeenCalledTimes(2));
  expect(screen.getByText('Units moved: 0')).toBeInTheDocument();
});


test('RC1330 offline suspension preserves destination input and requires authoritative reconnect',async()=>{
  let online=true;
  const descriptor=Object.getOwnPropertyDescriptor(navigator,'onLine');
  Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>online});

  const base=sequenceRecovery();
  const r={...base,resolve:jest.fn(),probeConnection:jest.fn().mockResolvedValue(undefined)};
  const view=render(<FreeStowSessionPage recovery={r} onExit={jest.fn()}/>);

  try {
    scan('A');await screen.findByRole('textbox',{name:'Scan product'});
    scan('LSU-a');
    const destination=await screen.findByRole('textbox',{name:'Scan new location'});
    fireEvent.change(destination,{target:{value:'B'}});

    online=false;
    fireEvent(window,new Event('offline'));

    expect(screen.getByText('Waiting for connection')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(r.submit).not.toHaveBeenCalled();

    r.probeConnection.mockRejectedValueOnce(new Error('still unavailable'));
    online=true;
    fireEvent(window,new Event('online'));
    await waitFor(()=>expect(r.probeConnection).toHaveBeenCalledTimes(1));

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();

    await waitFor(()=>expect(screen.getByText('Verifying connection')).toBeInTheDocument());
    fireEvent(window,new Event('online'));

    const restored=await screen.findByRole('textbox',{name:'Scan new location'});
    expect(restored).toHaveValue('B');
    expect(r.submit).not.toHaveBeenCalled();

    fireEvent.keyDown(restored,{key:'Enter'});
    await screen.findByText('Stock moved');
    expect(r.submit).toHaveBeenCalledTimes(1);
  } finally {
    view.unmount();
    if(descriptor)Object.defineProperty(navigator,'onLine',descriptor);
    else Reflect.deleteProperty(navigator,'onLine');
  }
});

test('RC1330 lost preview response suspends and restores the interrupted product scan without mutation',async()=>{
  const base=sequenceRecovery();
  const r={...base,resolve:jest.fn(),probeConnection:jest.fn().mockResolvedValue(undefined)};

  render(<FreeStowSessionPage recovery={r} onExit={jest.fn()}/>);

  scan('A');
  await screen.findByRole('textbox',{name:'Scan product'});

  r.probeConnection.mockRejectedValue(new Error('unavailable'));
  r.preview.mockRejectedValueOnce(Object.assign(new Error('Network Error'),{
    isAxiosError:true,code:'ERR_NETWORK'
  }));

  scan('LSU-a');

  await screen.findByText('Verifying connection');
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  expect(r.submit).not.toHaveBeenCalled();

  await waitFor(()=>expect(r.probeConnection).toHaveBeenCalled());
  r.probeConnection.mockResolvedValue(undefined);
  fireEvent(window,new Event('online'));

  const restored=await screen.findByRole('textbox',{name:'Scan product'});
  expect(restored).toHaveValue('LSU-a');
  expect(r.submit).not.toHaveBeenCalled();
});


test('RC1330 cross-tab clearance verifies the observed identity instead of remaining stuck',async()=>{
  const base=sequenceRecovery();
  base.read.mockReturnValue(interruptedMovement as any);

  const r={...base,resolve:jest.fn().mockRejectedValue(new Error('locked'))};

  render(<FreeStowSessionPage recovery={r} onExit={jest.fn()}/>);
  await screen.findByText('Confirmation remains pending. Do not repeat the movement.');

  base.read.mockReturnValue(null);
  r.resolve.mockResolvedValue({
    status:'recorded',pending:interruptedMovement,quantity:1
  });

  fireEvent(window,new Event('storage'));
  fireEvent(window,new Event('online'));

  await screen.findByText('Stock moved');
  expect(r.resolve).toHaveBeenLastCalledWith({observed:interruptedMovement});
  expect(r.submit).not.toHaveBeenCalled();
  expect(screen.getByText('Units moved: 1')).toBeInTheDocument();
});

test('RC1330 retained closure survives remount and is replaced only by explicit destination intent',async()=>{
  const base=sequenceRecovery();
  base.read.mockReturnValue(interruptedMovement as any);
  const r={...base,resolve:jest.fn().mockResolvedValue({
    status:'not_committed',pending:interruptedMovement
  })};

  const first=render(<FreeStowSessionPage recovery={r} onExit={jest.fn()}/>);
  await screen.findByRole('textbox',{name:'Scan new location'});
  first.unmount();

  expect(base.read()).toEqual(interruptedMovement);

  render(<FreeStowSessionPage recovery={r} onExit={jest.fn()}/>);

  const input=await screen.findByRole('textbox',{name:'Scan new location'});
  expect(input).toHaveValue('B');
  expect(r.submit).not.toHaveBeenCalled();
  expect(screen.getByText('Units moved: 0')).toBeInTheDocument();

  base.submit.mockImplementation(async()=>{
    base.read.mockReturnValue(null);
  });

  fireEvent.keyDown(input,{key:'Enter'});
  await screen.findByText('Stock moved');

  expect(r.submit).toHaveBeenCalledTimes(1);
  expect(r.submit).toHaveBeenCalledWith(
    {source_scan:'A',destination_scan:'B',lasyncro_unit_id:'LSU-a',custody_version:'v1'},
    interruptedMovement,expect.any(Function)
  );
});


test('RC1330 delayed destination preview cannot dispatch after connection interruption',async()=>{
  let online=true;
  const descriptor=Object.getOwnPropertyDescriptor(navigator,'onLine');

  Object.defineProperty(navigator,'onLine',{
    configurable:true,get:()=>online
  });

  const base=sequenceRecovery();
  const r={
    ...base,
    resolve:jest.fn(),
    probeConnection:jest.fn().mockResolvedValue(undefined)
  };

  const view=render(
    <FreeStowSessionPage recovery={r} onExit={jest.fn()}/>
  );

  try{
    scan('A');
    await screen.findByRole('textbox',{name:'Scan product'});
    scan('LSU-a');
    await screen.findByRole('textbox',{name:'Scan new location'});

    const original=r.preview.getMockImplementation()!;
    let release!:()=>void;

    r.preview.mockImplementation(async(q:any)=>{
      if(q.destination_scan){
        await new Promise<void>(resolve=>{release=resolve;});
      }
      return original(q);
    });

    scan('B');
    await waitFor(()=>expect(release).toBeDefined());

    online=false;
    fireEvent(window,new Event('offline'));

    await act(async()=>{release();});

    expect(r.submit).not.toHaveBeenCalled();
    expect(screen.queryByText('Stock moved')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();

    r.preview.mockImplementation(original);

    online=true;
    fireEvent(window,new Event('online'));

    const input=await screen.findByRole('textbox',{
      name:'Scan new location'
    });

    expect(input).toHaveValue('B');
    expect(r.submit).not.toHaveBeenCalled();
    expect(screen.getByText('Units moved: 0')).toBeInTheDocument();

    fireEvent.keyDown(input,{key:'Enter'});

    await screen.findByText('Stock moved');
    expect(r.submit).toHaveBeenCalledTimes(1);
  }finally{
    view.unmount();
    if(descriptor)Object.defineProperty(navigator,'onLine',descriptor);
    else Reflect.deleteProperty(navigator,'onLine');
  }
});
