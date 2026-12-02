import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ScanInfoDialog, { type ScanInfoResponse } from '../../../../modules/wms/src/ui/components/ScanInfoDialog';
const product = { variant_id: 'v1', product_name: 'Widget', variant: 'Blue', image_url: 'https://example.test/widget.png', sku: 'SKU', barcode: '123' };
const found: ScanInfoResponse = { status: 'found', matches: [{kind:'product',...product,stock:{state:'positive',quantity:2,locations:[{location_code:'BIN',quantity:2,state:'positive'}]}}] };
const submit = (value = '123') => {
 const input = screen.getByRole('textbox', {name:'Scan Info barcode'});
 fireEvent.change(input,{target:{value}});fireEvent.keyDown(input,{key:'Enter'});return input;
};
function deferred() { let resolve!: (value: ScanInfoResponse) => void; let reject!: (error: unknown) => void; const promise = new Promise<ScanInfoResponse>((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject}; }
const props = (lookup=jest.fn().mockResolvedValue(found)) => ({open:true,onClose:jest.fn(),contextKey:'tenant1:actor1:session1',isContextCurrent:()=>true,lookup});

test('ready scanner clears input, locks concurrent submissions, refocuses and permits intentional repeat; typing retains result', async()=>{
 const request=deferred();const p=props(jest.fn().mockReturnValueOnce(request.promise).mockResolvedValue(found));render(<ScanInfoDialog {...p}/>);
 const input=screen.getByRole('textbox');await waitFor(()=>expect(input).toHaveFocus());submit();
 expect(input).toHaveValue('');expect(input).toBeDisabled();fireEvent.keyDown(input,{key:'Enter'});expect(p.lookup).toHaveBeenCalledTimes(1);
 await act(async()=>request.resolve(found));await waitFor(()=>expect(input).toHaveFocus());expect(screen.getByText('Widget')).toBeInTheDocument();
 fireEvent.change(input,{target:{value:'123'}});expect(screen.getByText('Widget')).toBeInTheDocument();fireEvent.keyDown(input,{key:'Enter'});
 await waitFor(()=>expect(p.lookup).toHaveBeenCalledTimes(2));expect(input).toHaveValue('');
 fireEvent.error(screen.getByRole('img',{name:'Widget'}));expect(screen.getByRole('img',{name:'Product image unavailable'})).toBeInTheDocument();
});
test.each([
 ['confirmed_zero',0,/confirmed zero/i],['unknown',null,/Physical quantity unknown/i],['inconsistent',-1,/inventory is inconsistent/i],
])('explicit stock %s never becomes a fabricated quantity',async(state,quantity,label)=>{
 const p=props(jest.fn().mockResolvedValue({status:'found',matches:[{kind:'product',...product,image_url:null,stock:{state,quantity,locations:[]}}]}));render(<ScanInfoDialog {...p}/>);submit();
 expect(await screen.findByText(label as RegExp)).toBeInTheDocument();expect(screen.getByRole('img',{name:'Product image unavailable'})).toBeInTheDocument();
 if(state==='unknown')expect(screen.queryByText(/quantity: 0/i)).not.toBeInTheDocument();
});
test('exact LSU displays recorded unit status and unknown location, without variant-wide quantity',async()=>{
 render(<ScanInfoDialog {...props(jest.fn().mockResolvedValue({status:'found',matches:[{kind:'lsu',...product,lsu:{identity:'LSU-1',status:'received',location_code:null}}]}))}/>);submit('LSU-1');
 expect(await screen.findByText('Exact LSU: LSU-1')).toBeInTheDocument();expect(screen.getByText('Recorded LSU status: received')).toBeInTheDocument();expect(screen.getByText('Recorded current location: Unknown')).toBeInTheDocument();expect(screen.queryByText(/Recorded physical quantity/)).not.toBeInTheDocument();
});
test('location contents carry product image and recorded stock without inferring empty stock',async()=>{
 const p=props(jest.fn().mockResolvedValueOnce({status:'found',matches:[{kind:'location',location_code:'BIN',contents:[{...product,stock:{state:'positive',quantity:2,locations:[]}}]}]}).mockResolvedValueOnce({status:'found',matches:[{kind:'location',location_code:'EMPTY',contents:[]}]}));render(<ScanInfoDialog {...p}/>);submit('BIN');
 expect(await screen.findByText('Recorded location: BIN')).toBeInTheDocument();expect(screen.getByText('Widget')).toBeInTheDocument();expect(screen.getByRole('img',{name:'Widget'})).toBeInTheDocument();submit('EMPTY');expect(await screen.findByText(/No recorded contents.*unknown/i)).toBeInTheDocument();
});
test('ambiguity preserves multiple typed candidates and not-found is distinct',async()=>{
 const p=props(jest.fn().mockResolvedValueOnce({status:'ambiguous',matches:[...found.matches,{kind:'location',location_code:'123',contents:[]}]}).mockResolvedValueOnce({status:'not_found',matches:[]}));render(<ScanInfoDialog {...p}/>);submit();expect(await screen.findByText(/Multiple matches/)).toBeInTheDocument();expect(screen.getAllByRole('button',{name:/^(Product \/ variant|Warehouse location): /})).toHaveLength(2);expect(screen.queryByText('Recorded location: 123')).not.toBeInTheDocument();fireEvent.click(screen.getByRole('button',{name:/^Warehouse location: /}));expect(screen.getByText('Recorded location: 123')).toBeInTheDocument();fireEvent.click(screen.getByRole('button',{name:/Back to 2 matches/}));fireEvent.click(screen.getByRole('button',{name:/^Product \/ variant: .*Widget/}));expect(screen.getByText('Widget')).toBeInTheDocument();submit('missing');expect(await screen.findByText('Identifier not found.')).toBeInTheDocument();
});
test.each([[400,/Invalid identifier/],[401,/not authorized/],[403,/not authorized/],[500,/unavailable right now/],[503,/unavailable right now/]])('failure %s is never reported as not-found',async(status,label)=>{
 render(<ScanInfoDialog {...props(jest.fn().mockRejectedValue(status?{response:{status}}:new Error('offline')))}/>);submit();expect(await screen.findByText(label as RegExp)).toBeInTheDocument();expect(screen.queryByText('Identifier not found.')).not.toBeInTheDocument();await waitFor(()=>expect(screen.getByRole('textbox')).toHaveFocus());
});
test('invalid local input does not issue lookup',()=>{
 const p=props();render(<ScanInfoDialog {...p}/>);submit(' '.repeat(2));expect(screen.getByText(/Invalid identifier/)).toBeInTheDocument();submit('a'.repeat(256));expect(p.lookup).not.toHaveBeenCalled();
});
for(const outcome of ['success','error']) {
 test.each(['close/reopen','tenant','actor','session','away/back'])(`late ${outcome} cannot cross %s lifetime`,async(change)=>{
  const pending=deferred();const lookup=jest.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(found);let current=true;const p={...props(lookup),isContextCurrent:()=>current};const view=render(<ScanInfoDialog {...p}/>);submit();
  if(change==='close/reopen') {fireEvent.click(screen.getByRole('button',{name:'Close'}));view.rerender(<ScanInfoDialog {...p} open={false}/>);view.rerender(<ScanInfoDialog {...p}/>);}
  else if(change==='away/back') {view.rerender(<ScanInfoDialog {...p} contextKey="other"/>);view.rerender(<ScanInfoDialog {...p}/>);}
  else {view.rerender(<ScanInfoDialog {...p} contextKey={change+':2'}/>);}
  await act(async()=>{if(outcome==='success')pending.resolve(found);else pending.reject({response:{status:403}});});
  expect(screen.queryByText('Widget')).not.toBeInTheDocument();expect(screen.queryByText(/not authorized/)).not.toBeInTheDocument();expect(screen.getByRole('textbox')).toBeEnabled();
 });
 test(`late ${outcome} after unmount is ignored`,async()=>{
  const pending=deferred();const view=render(<ScanInfoDialog {...props(jest.fn().mockReturnValue(pending.promise))}/>);submit();view.unmount();await act(async()=>{if(outcome==='success')pending.resolve(found);else pending.reject(new Error('late'));});expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
 });
 test(`session invalidation without a render ignores late ${outcome}`,async()=>{
  let current=true;const pending=deferred();render(<ScanInfoDialog {...props(jest.fn().mockReturnValue(pending.promise))} isContextCurrent={()=>current}/>);submit();current=false;
  await act(async()=>{if(outcome==='success')pending.resolve(found);else pending.reject({response:{status:403}});});expect(screen.queryByText('Widget')).not.toBeInTheDocument();expect(screen.queryByText(/not authorized/)).not.toBeInTheDocument();
 });
}
test('Console suspension preserves input, stops scanning and restores close ownership',async()=>{
 const p=props();const view=render(<ScanInfoDialog {...p}/>);fireEvent.change(screen.getByRole('textbox'),{target:{value:'draft'}});const close=screen.getByRole('button',{name:'Close'});close.focus();view.rerender(<ScanInfoDialog {...p} suspended/>);await waitFor(()=>expect(screen.queryByRole('dialog')).not.toBeInTheDocument());view.rerender(<ScanInfoDialog {...p}/>);await waitFor(()=>expect(screen.getByRole('button',{name:'Close'})).toHaveFocus());expect(screen.getByRole('textbox')).toHaveValue('draft');expect(p.lookup).not.toHaveBeenCalled();
});


describe('RC1330 connection recovery', () => {
  let online: boolean;
  let descriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    online = true;
    descriptor = Object.getOwnPropertyDescriptor(navigator, 'onLine');
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: () => online
    });
  });

  afterEach(() => {
    if (descriptor)
      Object.defineProperty(navigator, 'onLine', descriptor);
    else Reflect.deleteProperty(navigator, 'onLine');
  });

  function disconnect() {
    online = false;
    fireEvent(window, new Event('offline'));
  }

  function reconnect() {
    online = true;
    fireEvent(window, new Event('online'));
  }

  test('preserves unsubmitted input without automatic lookup', async () => {
    const p = props();
    render(<ScanInfoDialog {...p}/>);

    const input = screen.getByRole('textbox');
    fireEvent.change(input, {target: {value: 'BIN-123'}});

    disconnect();

    expect(input).toBeDisabled();
    expect(input).toHaveValue('BIN-123');
    expect(p.lookup).not.toHaveBeenCalled();

    reconnect();

    await waitFor(() => expect(input).toBeEnabled());
    expect(input).toHaveValue('BIN-123');
    expect(p.lookup).not.toHaveBeenCalled();
  });

  test.each(['failure', 'late success'])(
    'automatically resumes interrupted lookup after %s',
    async outcome => {
      const request = deferred();
      const p = props(jest.fn()
        .mockReturnValueOnce(request.promise)
        .mockResolvedValue(found));

      render(<ScanInfoDialog {...p}/>);
      submit('123');

      disconnect();

      await act(async () => {
        if (outcome === 'failure')
          request.reject(new Error('Network Error'));
        else request.resolve(found);
      });

      expect(screen.getByRole('textbox')).toBeDisabled();
      expect(screen.queryByText('Widget')).not.toBeInTheDocument();
      expect(p.lookup).toHaveBeenCalledTimes(1);

      reconnect();

      expect(await screen.findByText('Widget')).toBeInTheDocument();
      expect(p.lookup.mock.calls).toEqual([['123'], ['123']]);
      await waitFor(() =>
        expect(screen.getByRole('textbox')).toBeEnabled()
      );
    }
  );
});


test('RC1330 automatically retries transport failure without an online event', async () => {
  jest.useFakeTimers();

  try {
    const p = props(jest.fn()
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockResolvedValueOnce(found));

    render(<ScanInfoDialog {...p}/>);
    submit('123');

    await act(async () => {});

    expect(screen.getByRole('textbox')).toBeDisabled();
    expect(screen.getByText('Waiting for connection. Scan preserved.'))
      .toBeInTheDocument();
    expect(screen.queryByText('Identifier not found.')).toBeNull();

    await act(async () => {
      jest.advanceTimersByTime(5000);
    });

    expect(screen.getByText('Widget')).toBeInTheDocument();
    expect(p.lookup.mock.calls).toEqual([['123'], ['123']]);
    expect(screen.getByRole('textbox')).toBeEnabled();
  } finally {
    jest.useRealTimers();
  }
});
