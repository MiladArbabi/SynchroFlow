// SF-SCAN-ACT-01 RC04-A I4 — counting session recovery, contextual errors,
// Ops Console suspension and touch targets.
//
// RC04-UI-C1: a lost count response is resolved from the server's lines, not
//   left as an uncounted line with engineering text.
// RC04-UI-C2: a genuine failure shows contextual copy, never "[RECOUNT_…]".
// RC04-UI-C3: while the Ops Console is open the scanner is suspended; the
//   session state survives and the scanner returns when it closes.
// RC04-UI-C4: session controls meet the 44px touch target.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import CountingSessionPage, {
  type CountingLine,
  type CountingSessionPageProps,
  type CountingTask,
} from '../../../../modules/wms/src/ui/pages/CountingSessionPage';

const TASK_ID = 'task-rc04';
const BIN = 'A-1';

const task: CountingTask = {
  recount_task_id: TASK_ID,
  label: 'CNT-1-RC04',
  status: 'claimed',
  scope: 'location',
  blind: true,
  assigned_to: 7,
  claimed_by: 7,
  created_at: '2026-11-28T00:00:00.000Z',
  claimed_at: '2026-11-28T00:00:00.000Z',
  claim_generation: 'gen-rc04',
  line_count: 1,
  counted_count: 0,
};

const line: CountingLine = {
  recount_line_id: 'line-rc04',
  lasyncro_variant_id: 'variant-rc04',
  location_code: BIN,
  counted_quantity: null,
  count_method: null,
  scan_count: null,
  counted_at: null,
  skip_reason: null,
  skipped_at: null,
  product_title: 'Blue mug',
  variant_title: null,
  sku: 'SKU-RC04',
  image_url: null,
};

const counted: CountingLine = { ...line, counted_quantity: 0, count_method: 'unit_scan', counted_at: '2026-11-28T00:01:00.000Z' };

function apiError(status: number, error: string, code?: string) {
  return Object.assign(new Error(error), { response: { status, data: { error, ...(code ? { code } : {}) } } });
}

function buildProps(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    task,
    onComplete: jest.fn(),
    onFetchLines: jest.fn().mockResolvedValue([line]),
    onFetchFindings: jest.fn().mockResolvedValue([]),
    onCreateFinding: jest.fn().mockResolvedValue({}),
    onClaimTask: jest.fn().mockResolvedValue(undefined),
    onResolveBarcode: jest.fn().mockResolvedValue({ lasyncro_variant_id: 'variant-rc04' }),
    onRecordCount: jest.fn().mockResolvedValue(undefined),
    onSkipLine: jest.fn().mockResolvedValue(undefined),
    onCloseTask: jest.fn().mockResolvedValue(undefined),
    onCreateOpeningLine: jest.fn(),
    onCompleteOpening: jest.fn(),
    ...overrides,
  };
}

async function confirmBin() {
  const input = await screen.findByPlaceholderText('Scan bin barcode');
  fireEvent.change(input, { target: { value: BIN } });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm bin' }));
  return screen.findByPlaceholderText('Scan product barcode');
}

beforeEach(() => sessionStorage.clear());

describe('RC1330 — ordinary counts require exact operation evidence', () => {
  it('never accepts another saved count as proof of this operation', async () => {
    const props = buildProps({
      onRecordCount: jest.fn().mockRejectedValue(apiError(409, '[RECOUNT_COUNT] Line already resolved', 'RECOUNT_LINE_ALREADY_RESOLVED')),
      onFetchLines: jest.fn().mockResolvedValueOnce([line]).mockResolvedValue([counted]),
    });
    render(<CountingSessionPage {...(props as unknown as CountingSessionPageProps)} />);
    await confirmBin();

    fireEvent.click(screen.getByRole('button', { name: 'None here' }));

    await waitFor(() =>
      expect(screen.getByRole('button',{name:'None here'})).toBeEnabled()
    );

    expect(props.onRecordCount).toHaveBeenCalledTimes(1);
    expect(props.onFetchLines).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Count already saved.')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\[RECOUNT_/);
  });

  it('a dropped connection cannot imply successful ordinary counting', async () => {
    const props = buildProps({
      onRecordCount: jest.fn().mockRejectedValue(new Error('Network Error')),
      onFetchLines: jest.fn().mockResolvedValueOnce([line]).mockResolvedValue([counted]),
    });
    render(<CountingSessionPage {...(props as unknown as CountingSessionPageProps)} />);
    await confirmBin();
    fireEvent.click(screen.getByRole('button', { name: 'None here' }));
    expect(await screen.findByText(
      'Count could not be saved. Check the connection and try again.'
    )).toBeInTheDocument();

    expect(props.onFetchLines).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Count already saved.')).not.toBeInTheDocument();
  });
});

describe('RC04-UI-C2 — contextual copy instead of engineering errors', () => {
  it('shows retry guidance when the count is not on the server', async () => {
    const props = buildProps({
      onRecordCount: jest.fn().mockRejectedValue(apiError(409, '[RECOUNT_COUNT] Task not countable in status: manual_review', 'RECOUNT_TASK_NOT_COUNTABLE')),
      onFetchLines: jest.fn().mockResolvedValue([line]),
    });
    render(<CountingSessionPage {...(props as unknown as CountingSessionPageProps)} />);
    await confirmBin();
    fireEvent.click(screen.getByRole('button', { name: 'None here' }));
    expect(await screen.findByText('This count is no longer open for counting.')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\[RECOUNT_|manual_review/);
  });

  it('an uncoded engineering message falls back to context copy', async () => {
    const props = buildProps({
      onRecordCount: jest.fn().mockRejectedValue(apiError(500, 'Inventory recount count failed: [RECOUNT_COUNT] boom')),
      onFetchLines: jest.fn().mockResolvedValue([line]),
    });
    render(<CountingSessionPage {...(props as unknown as CountingSessionPageProps)} />);
    await confirmBin();
    fireEvent.click(screen.getByRole('button', { name: 'None here' }));
    expect(await screen.findByText('Count could not be saved. Check the connection and try again.')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\[RECOUNT_|failed:/);
  });
});

describe('RC04-UI-C3 — scanner suspended under the Ops Console', () => {
  it('removes the scanner while suspended and restores the same session afterwards', async () => {
    const props = buildProps();
    const { rerender } = render(<CountingSessionPage {...(props as unknown as CountingSessionPageProps)} />);
    await confirmBin();

    rerender(<CountingSessionPage {...({ ...props, suspended: true } as unknown as CountingSessionPageProps)} />);
    expect(screen.queryByPlaceholderText('Scan product barcode')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'None here' })).not.toBeInTheDocument();

    rerender(<CountingSessionPage {...({ ...props, suspended: false } as unknown as CountingSessionPageProps)} />);
    expect(await screen.findByPlaceholderText('Scan product barcode')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Scan bin barcode')).not.toBeInTheDocument();
    expect(props.onRecordCount).not.toHaveBeenCalled();
  });
});

describe('RC04-UI-C4 — 44px touch targets', () => {
  it('session controls have a 44px minimum height', async () => {
    render(<CountingSessionPage {...(buildProps() as unknown as CountingSessionPageProps)} />);
    await confirmBin();
    expect(getComputedStyle(screen.getByRole('button', { name: 'None here' })).minHeight).toBe('44px');
  });
});


const receiptTaskId='12345678-1234-4234-8234-123456789abc';
const receiptLineId='22345678-1234-4234-8234-123456789abc';
const receiptGeneration='32345678-1234-4234-8234-123456789abc';

const receiptTask={
 ...task,
 recount_task_id:receiptTaskId,
 claim_generation:receiptGeneration
};

const receiptLine={
 ...line,recount_line_id:receiptLineId
};

function receiptAdapter(){
 return {
  scopeKey:'7:7:1',
  read:jest.fn().mockReturnValue(null),
  resolve:jest.fn(),
  submit:jest.fn().mockResolvedValue({
   action:'count',
   result:{recount_line_id:receiptLineId,recorded:true}
  })
 };
}

test('RC1330 ordinary count uses the durable adapter and preserves zero',async()=>{
 const recovery=receiptAdapter();

 const p=buildProps({
  task:receiptTask,
  onFetchLines:jest.fn().mockResolvedValue([receiptLine]),
  recountRecovery:recovery
 });

 render(<CountingSessionPage {...(p as unknown as CountingSessionPageProps)}/>);

 await confirmBin();

 fireEvent.click(screen.getByRole('button',{name:'None here'}));

 await waitFor(()=>expect(recovery.submit).toHaveBeenCalledTimes(1));

 expect(recovery.submit).toHaveBeenCalledWith(
  receiptTaskId,'count',receiptGeneration,{
   line_id:receiptLineId,
   counted_quantity:0,
   count_method:'unit_scan'
  },
  undefined,expect.any(Function)
 );

 expect(p.onRecordCount).not.toHaveBeenCalled();
});

test('RC1330 claim receipt supplies the generation for subsequent counting',async()=>{
 const recovery=receiptAdapter();

 recovery.submit.mockResolvedValueOnce({
  action:'claim',
  result:{
   recount_task_id:receiptTaskId,
   status:'claimed',
   claim_generation:receiptGeneration
  }
 });

 const p=buildProps({
  task:{
   ...receiptTask,status:'dispatched',
   claim_generation:null,claimed_by:null
  },
  onFetchLines:jest.fn().mockResolvedValue([receiptLine]),
  recountRecovery:recovery
 });

 render(<CountingSessionPage {...(p as unknown as CountingSessionPageProps)}/>);

 fireEvent.click(await screen.findByRole('button',{
  name:/Claim.*Start Count/i
 }));

 await confirmBin();

 fireEvent.click(screen.getByRole('button',{name:'None here'}));

 await waitFor(()=>expect(recovery.submit).toHaveBeenCalledTimes(2));

 expect(recovery.submit.mock.calls[0].slice(0,4))
  .toEqual([receiptTaskId,'claim',null,{}]);

 expect(recovery.submit.mock.calls[1].slice(0,3))
  .toEqual([receiptTaskId,'count',receiptGeneration]);

 expect(p.onClaimTask).not.toHaveBeenCalled();
 expect(p.onRecordCount).not.toHaveBeenCalled();
});

test('RC1330 uncertain operation fences scanner and never uses count-list inference',async()=>{
 const recovery=receiptAdapter();

 recovery.submit.mockImplementation(async(
  taskId,action,generation,payload,_previous,observe
 )=>{
  const pending={
   version:1,shopId:7,userId:7,
   request:{
    task_id:taskId,
    operation_id:'42345678-1234-4234-8234-123456789abc',
    action,claim_generation:generation,payload
   }
  };

  recovery.read.mockReturnValue(pending);
  observe(pending);

  throw new Error('Lost response');
 });

 const p=buildProps({
  task:receiptTask,
  onFetchLines:jest.fn().mockResolvedValue([receiptLine]),
  recountRecovery:recovery
 });

 render(<CountingSessionPage {...(p as unknown as CountingSessionPageProps)}/>);

 await confirmBin();

 fireEvent.click(screen.getByRole('button',{name:'None here'}));

 await waitFor(()=>expect(
  screen.queryByPlaceholderText('Scan product barcode')
 ).not.toBeInTheDocument());

 expect(screen.queryByRole('button',{name:'None here'}))
  .not.toBeInTheDocument();

 expect(screen.getByText(
  'Verifying count confirmation. Do not repeat the operation.'
 )).toBeInTheDocument();

 expect(recovery.submit).toHaveBeenCalledTimes(1);
 expect(p.onFetchLines).toHaveBeenCalledTimes(1);
 expect(p.onRecordCount).not.toHaveBeenCalled();
 expect(screen.queryByText('Count already saved.')).not.toBeInTheDocument();
});


test('explicit quantity correction replaces the active count identity', async () => {
  const recovery = receiptAdapter();
  const replacementId = '52345678-1234-4234-8234-123456789abc';

  recovery.submit.mockResolvedValue({
    action: 'count',
    result: {
      recount_line_id: receiptLine.recount_line_id,
      replacement_line_id: replacementId,
      recorded: true
    }
  });

  const p = buildProps({
    task: receiptTask,
    onFetchLines: jest.fn().mockResolvedValue([{
      ...receiptLine,
      counted_quantity: 3,
      counted_at: '2026-11-28T00:01:00.000Z',
      count_method: 'bin_quantity'
    }]),
    recountRecovery: recovery
  });

  render(<CountingSessionPage {...(p as unknown as CountingSessionPageProps)}/>);

  await screen.findByPlaceholderText('Scan product barcode');

  fireEvent.click(screen.getByRole('button', {name:'Edit quantity'}));

  const input = screen.getByRole('textbox', {name:'Quantity counted'});
  expect(input).toHaveValue('3');

  fireEvent.change(input, {target:{value:'0'}});
  fireEvent.click(screen.getByRole('button', {name:'Confirm quantity'}));

  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

  expect(recovery.submit.mock.calls[0][3]).toMatchObject({
    line_id: receiptLine.recount_line_id,
    counted_quantity: 0,
    count_method: 'bin_quantity',
    correction: true
  });

  fireEvent.click(screen.getByRole('button', {name:'Edit quantity'}));

  expect(screen.getByRole('textbox', {name:'Quantity counted'})).toHaveValue('0');

  expect(p.onRecordCount).not.toHaveBeenCalled();
});

function automaticReceiptAdapter(){
 const recovery=receiptAdapter();

 return {
  ...recovery,
  refreshTask:jest.fn().mockResolvedValue({
   recount_task_id:receiptTaskId,
   status:'counting',
   claim_generation:receiptGeneration,
   claimed_by:7,assigned_to:7
  })
 };
}

const pendingCount={
 version:1 as const,shopId:7,userId:7,
 request:{
  operation_id:'42345678-1234-4234-8234-123456789abc',
  task_id:receiptTaskId,
  action:'count' as const,
  claim_generation:receiptGeneration,
  payload:{
   line_id:receiptLineId,
   counted_quantity:0,
   count_method:'unit_scan',
   scan_count:null
  }
 }
};

test.each(['unit_scan','bin_quantity'] as const)(
 'RC1330 recorded recovery uses exact receipt without resubmission: %s',
 async method=>{
 const recovery=automaticReceiptAdapter();
 const pending={
  ...pendingCount,
  request:{
   ...pendingCount.request,
   payload:{...pendingCount.request.payload,count_method:method}
  }
 };

 recovery.read.mockReturnValue(pending);

 recovery.resolve.mockImplementation(async()=>{
  recovery.read.mockReturnValue(null);

  return {
   status:'recorded',pending,
   result:{
    action:'count',
    result:{recount_line_id:receiptLineId,recorded:true}
   }
  };
 });

 const p=buildProps({
  task:receiptTask,
  recountRecovery:recovery,
  onFetchLines:jest.fn().mockResolvedValue([{
   ...receiptLine,
   counted_quantity:0,
   count_method:method,
   counted_at:'2026-12-01T10:00:00Z'
  }])
 });

 render(<CountingSessionPage {...(p as unknown as CountingSessionPageProps)}/>);

 await waitFor(()=>expect(recovery.refreshTask).toHaveBeenCalled());

 await waitFor(()=>expect(screen.queryByText(
  'Verifying count confirmation. Do not repeat the operation.'
 )).not.toBeInTheDocument());

 expect(recovery.submit).not.toHaveBeenCalled();
 expect(p.onRecordCount).not.toHaveBeenCalled();
 expect(recovery.read()).toBeNull();
});

test('RC1330 closed count is restored and replaced only on explicit action',async()=>{
 const recovery=automaticReceiptAdapter();

 recovery.read.mockReturnValue(pendingCount);

 recovery.resolve.mockResolvedValue({
  status:'not_committed',
  pending:pendingCount,
  retained:true
 });

 const p=buildProps({
  task:receiptTask,
  recountRecovery:recovery,
  onFetchLines:jest.fn().mockResolvedValue([receiptLine])
 });

 render(<CountingSessionPage {...(p as unknown as CountingSessionPageProps)}/>);

 await confirmBin();

 expect(recovery.resolve).toHaveBeenCalledTimes(1);
 expect(recovery.submit).not.toHaveBeenCalled();

 recovery.submit.mockImplementationOnce(async()=>{
  recovery.read.mockReturnValue(null);

  return {
   action:'count',
   result:{recount_line_id:receiptLineId,recorded:true}
  };
 });

 fireEvent.click(screen.getByRole('button',{name:'None here'}));

 await waitFor(()=>expect(recovery.submit).toHaveBeenCalledTimes(1));

 expect(recovery.submit).toHaveBeenCalledWith(
  receiptTaskId,'count',receiptGeneration,{
   line_id:receiptLineId,
   counted_quantity:0,count_method:'unit_scan'
  },
  pendingCount,expect.any(Function)
 );

 expect(p.onRecordCount).not.toHaveBeenCalled();
});

test('RC1330 stale ownership never restores terminally closed count',async()=>{
 const recovery=automaticReceiptAdapter();

 recovery.read.mockReturnValue(pendingCount);
 recovery.resolve.mockResolvedValue({
  status:'not_committed',pending:pendingCount,retained:true
 });

 recovery.refreshTask.mockResolvedValue({
  recount_task_id:receiptTaskId,
  status:'counting',
  claimed_by:8,assigned_to:8,
  claim_generation:'52345678-1234-4234-8234-123456789abc'
 });

 render(<CountingSessionPage {...(buildProps({
  task:receiptTask,
  recountRecovery:recovery,
  onFetchLines:jest.fn().mockResolvedValue([receiptLine])
 }) as unknown as CountingSessionPageProps)}/>);

 await screen.findByText('Count ownership changed. Return to Warehouse.');

 expect(screen.queryByPlaceholderText('Scan product barcode')).toBeNull();
 expect(recovery.submit).not.toHaveBeenCalled();
 expect(recovery.read()).toEqual(pendingCount);
});

test('RC1330 recorded finish acknowledges without requiring active task inclusion',async()=>{
 const recovery=automaticReceiptAdapter();

 const pending={
  ...pendingCount,
  request:{
   ...pendingCount.request,
   action:'finish',
   payload:{}
  }
 };

 recovery.read.mockReturnValue(pending);

 recovery.resolve.mockImplementation(async()=>{
  recovery.read.mockReturnValue(null);

  return {
   status:'recorded',pending,
   result:{action:'finish',result:{finished:true}}
  };
 });

 recovery.refreshTask.mockResolvedValue(null);

 const p=buildProps({
  task:receiptTask,
  recountRecovery:recovery,
  onFetchLines:jest.fn().mockResolvedValue([receiptLine])
 });

 render(<CountingSessionPage {...(p as unknown as CountingSessionPageProps)}/>);

 await waitFor(()=>expect(p.onComplete).toHaveBeenCalledTimes(1));

 expect(p.onComplete).toHaveBeenCalledWith(receiptTask.label);
 expect(recovery.submit).not.toHaveBeenCalled();
 expect(p.onCloseTask).not.toHaveBeenCalled();
 expect(recovery.refreshTask).not.toHaveBeenCalled();
});

test('RC1330 disconnected counting waits for authoritative refresh before scanning',async()=>{
 const descriptor=Object.getOwnPropertyDescriptor(navigator,'onLine');

 let online=true;

 Object.defineProperty(navigator,'onLine',{
  configurable:true,get:()=>online
 });

 const recovery=automaticReceiptAdapter();

 const view=render(<CountingSessionPage {...(buildProps({
  task:receiptTask,
  recountRecovery:recovery,
  onFetchLines:jest.fn().mockResolvedValue([receiptLine])
 }) as unknown as CountingSessionPageProps)}/>);

 try{
  await confirmBin();

  online=false;
  fireEvent(window,new Event('offline'));

  await screen.findByText('Waiting for connection. Count preserved.');

  expect(screen.queryByPlaceholderText('Scan product barcode')).toBeNull();
  expect(recovery.submit).not.toHaveBeenCalled();

  online=true;
  fireEvent(window,new Event('online'));

  await screen.findByPlaceholderText('Scan product barcode');

  expect(recovery.refreshTask).toHaveBeenCalledTimes(1);
  expect(recovery.submit).not.toHaveBeenCalled();
 }finally{
  view.unmount();

  if(descriptor)
   Object.defineProperty(navigator,'onLine',descriptor);
  else Reflect.deleteProperty(navigator,'onLine');
 }
});


const historicalGeneration=
 '52345678-1234-4234-8234-123456789abc';

test.each(['count','skip','finding','finish'] as const)(
 'RC1330 historical %s receipt cannot acknowledge a newer claim',
 async action=>{
  const recovery=automaticReceiptAdapter();

  const pending={
   ...pendingCount,
   request:{
    ...pendingCount.request,
    action,
    claim_generation:historicalGeneration
   }
  };

  recovery.read.mockReturnValue(pending);

  recovery.resolve.mockImplementation(async()=>{
   recovery.read.mockReturnValue(null);

   return {
    status:'recorded',pending,
    result:{action,result:{}}
   };
  });

  const p=buildProps({
   task:receiptTask,
   recountRecovery:recovery,
   onFetchLines:jest.fn().mockResolvedValue([receiptLine])
  });

  render(<CountingSessionPage {...(p as unknown as CountingSessionPageProps)}/>);

  await screen.findByText(
   'Count ownership changed. Return to Warehouse.'
  );

  expect(p.onComplete).not.toHaveBeenCalled();
  expect(recovery.submit).not.toHaveBeenCalled();
  expect(recovery.refreshTask).not.toHaveBeenCalled();

  expect(screen.queryByText('Count confirmed.')).toBeNull();
  expect(screen.queryByText('Finding confirmed.')).toBeNull();
  expect(screen.queryByText('Skipped item confirmed.')).toBeNull();
 }
);

test('RC1330 lost claim response recovers the authoritative new generation',async()=>{
 const recovery=automaticReceiptAdapter();

 const pending={
  ...pendingCount,
  request:{
   ...pendingCount.request,
   action:'claim',
   claim_generation:null,
   payload:{}
  }
 };

 recovery.read.mockReturnValue(pending);

 recovery.resolve.mockImplementation(async()=>{
  recovery.read.mockReturnValue(null);

  return {
   status:'recorded',
   pending,
   result:{
    action:'claim',
    result:{
     recount_task_id:receiptTaskId,
     status:'claimed',
     claim_generation:receiptGeneration
    }
   }
  };
 });

 const p=buildProps({
  task:{
   ...receiptTask,
   status:'dispatched',
   claim_generation:null,
   claimed_by:null
  },
  recountRecovery:recovery,
  onFetchLines:jest.fn().mockResolvedValue([receiptLine])
 });

 render(<CountingSessionPage {...(p as unknown as CountingSessionPageProps)}/>);

 await confirmBin();

 expect(recovery.resolve).toHaveBeenCalledTimes(1);
 expect(recovery.submit).not.toHaveBeenCalled();

 fireEvent.click(screen.getByRole('button',{name:'None here'}));

 await waitFor(()=>expect(recovery.submit).toHaveBeenCalledTimes(1));

 expect(recovery.submit.mock.calls[0].slice(0,3))
  .toEqual([receiptTaskId,'count',receiptGeneration]);

 expect(p.onClaimTask).not.toHaveBeenCalled();
 expect(p.onRecordCount).not.toHaveBeenCalled();
});

test.each(['skip','finding'] as const)(
 'RC1330 recorded %s refreshes progress without replay',
 async action=>{
  const recovery=automaticReceiptAdapter();

  const payload=action==='skip'
   ?{
    line_id:receiptLineId,
    skip_reason:'bin_inaccessible',
    notes:null
   }
   :{
    line_id:null,
    client_event_id:historicalGeneration,
    lasyncro_variant_id:receiptLine.lasyncro_variant_id,
    location_code:BIN,
    finding_type:'unexpected_item',
    quantity:1,
    notes:null
   };

  const pending={
   ...pendingCount,
   request:{
    ...pendingCount.request,
    action,payload
   }
  };

  recovery.read.mockReturnValue(pending);

  recovery.resolve.mockImplementation(async()=>{
   recovery.read.mockReturnValue(null);

   return {
    status:'recorded',
    pending,
    result:{
     action,
     result:action==='skip'
      ?{
       recount_line_id:receiptLineId,
       skip_reason:'bin_inaccessible'
      }
      :{
       recount_finding_id:historicalGeneration,
       recount_task_id:receiptTaskId,
       recount_line_id:null,
       lasyncro_variant_id:receiptLine.lasyncro_variant_id,
       location_code:BIN,
       finding_type:'unexpected_item',
       quantity:1,
       notes:null,
       reported_by:7,
       reported_at:'2026-12-01T10:00:00Z'
      }
    }
   };
  });

  const freshLines=action==='skip'
   ?[
    {
     ...receiptLine,
     skip_reason:'bin_inaccessible',
     skipped_at:'2026-12-01T10:00:00Z'
    },
    {
     ...receiptLine,
     recount_line_id:historicalGeneration,
     product_title:'Second product'
    }
   ]
   :[receiptLine];

  const p=buildProps({
   task:receiptTask,
   recountRecovery:recovery,
   onFetchLines:jest.fn().mockResolvedValue(freshLines)
  });

  render(<CountingSessionPage {...(p as unknown as CountingSessionPageProps)}/>);

  await confirmBin();

  await screen.findByText(
   action==='skip'
    ?'Skipped item confirmed.'
    :'Finding confirmed.'
  );

  expect(recovery.resolve).toHaveBeenCalledTimes(1);
  expect(recovery.refreshTask).toHaveBeenCalledTimes(1);

  expect(recovery.submit).not.toHaveBeenCalled();
  expect(p.onSkipLine).not.toHaveBeenCalled();
  expect(p.onCreateFinding).not.toHaveBeenCalled();
 }
);


test.each(['count','finding'] as const)(
 'RC1330 restored action requires bin verification: %s',
 async action=>{
  const recovery=automaticReceiptAdapter();

  const pending={
   ...pendingCount,
   request:{
    ...pendingCount.request,
    action,
    payload:action==='count'
     ?{
       line_id:receiptLineId,
       counted_quantity:3,
       count_method:'bin_quantity'
      }
     :{
       line_id:null,
       client_event_id:historicalGeneration,
       lasyncro_variant_id:receiptLine.lasyncro_variant_id,
       location_code:BIN,
       finding_type:'unexpected_item',
       quantity:3,
       notes:'Interrupted finding'
      }
   }
  };

  recovery.read.mockReturnValue(pending);
  recovery.resolve.mockResolvedValue({
   status:'not_committed',
   pending,
   retained:true
  });

  const p=buildProps({
   task:receiptTask,
   recountRecovery:recovery,
   onFetchLines:jest.fn().mockResolvedValue([receiptLine])
  });

  render(<CountingSessionPage {...(p as unknown as CountingSessionPageProps)}/>);

  await screen.findByPlaceholderText('Scan bin barcode');

  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(recovery.submit).not.toHaveBeenCalled();

  await confirmBin();

  expect(await screen.findByRole('dialog')).toBeInTheDocument();
  expect(screen.getByDisplayValue('3')).toBeInTheDocument();

  expect(screen.getByRole('button',{
   name:action==='count'?'Confirm quantity':'Record finding'
  })).toBeEnabled();

  expect(recovery.submit).not.toHaveBeenCalled();
 }
);
