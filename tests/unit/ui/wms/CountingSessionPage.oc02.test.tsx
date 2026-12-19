import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import CountingSessionPage, { type CountingLine, type CountingTask } from '../../../../modules/wms/src/ui/pages/CountingSessionPage';
import { createRecountRecovery } from '../../../../apps/frontend/src/pages/wms/recountRecoveryApi';
import { readPendingRecount } from '../../../../modules/wms/src/ui/recountPendingRecovery';
import { axiosInstance } from '../../../../apps/frontend/src/api/axiosConfig';

jest.mock('../../../../apps/frontend/src/utils/authStore', () => ({ getSessionGeneration: () => 11 }));
jest.mock('../../../../apps/frontend/src/api/axiosConfig', () => ({ axiosInstance: { get: jest.fn(), post: jest.fn() } }));
const scope = { shopId: 7, userId: 9 };
const taskId = '12345678-1234-4234-8234-123456789abc';
const lineId = '22345678-1234-4234-8234-123456789abc';
const generation = '32345678-1234-4234-8234-123456789abc';
const variantId = '42345678-1234-4234-8234-123456789abc';
const task: CountingTask = { recount_task_id: taskId, label: 'CNT-OC02', status: 'claimed', scope: 'location', blind: true, assigned_to: 9, claimed_by: 9, created_at: '2026-12-04T00:00:00Z', claimed_at: '2026-12-04T00:00:00Z', claim_generation: generation, purpose: 'opening_inventory', scope_location_code: 'PICK-01', line_count: 1, counted_count: 0 };
const line: CountingLine = { recount_line_id: lineId, lasyncro_variant_id: variantId, location_code: 'PICK-01', counted_quantity: 5, count_method: 'bin_quantity', scan_count: null, counted_at: '2026-12-04T01:00:00Z', skip_reason: null, skipped_at: null, product_title: 'Blue mug', variant_title: null, sku: 'MUG', image_url: null };
const identity = { lasyncro_variant_id: variantId, product_title: 'Blue mug', variant_title: null, sku: 'MUG', image_url: null };
const get = axiosInstance.get as jest.Mock, post = axiosInstance.post as jest.Mock;
function receipt() {
 const p = readPendingRecount(scope)!;
 return { status: 'recorded', shop_id: 7, operator_id: 9, operation_identity: p.request.operation_id, request: p.request, result: { recount_line_id: p.request.payload.line_id, replacement_line_id: '62345678-1234-4234-8234-123456789abc', recorded: true } };
}
function setup(initial: CountingLine[] = [line], extra: Record<string, unknown> = {}) {
 let serverLines = initial;
 const adapter = createRecountRecovery(scope, 11, () => true, () => true);
 const props = { task, recountRecovery: { ...adapter, refreshTask: jest.fn().mockResolvedValue(task) }, onComplete: jest.fn(),
  onFetchLines: jest.fn(async () => serverLines), onFetchFindings: jest.fn().mockResolvedValue([]), onCreateFinding: jest.fn(),
  onClaimTask: jest.fn(), onResolveBarcode: jest.fn().mockResolvedValue({ lasyncro_variant_id: variantId }),
  onRecordCount: jest.fn(), onSkipLine: jest.fn(), onCloseTask: jest.fn(),
  onSearchProducts: jest.fn().mockResolvedValue([identity]),
  onCreateOpeningLine: jest.fn(async () => { serverLines = [line]; return { recount_line_id: lineId, lasyncro_variant_id: variantId, location_code: 'PICK-01' }; }),
  onCompleteOpening: jest.fn(), ...extra };
 const view = render(<CountingSessionPage {...props} />); return { props, ...view };
}
async function confirmBin() {
 const field = await screen.findByPlaceholderText('Scan bin barcode');
 fireEvent.change(field, { target: { value: 'PICK-01' } }); fireEvent.keyDown(field, { key: 'Enter' });
 return screen.findByPlaceholderText('Scan barcode or search products');
}
async function scan(times = 1) {
 const field = screen.getByPlaceholderText('Scan barcode or search products');
 for (let i=0;i<times;i++) { fireEvent.change(field, { target: { value: 'MUG' } }); fireEvent.keyDown(field, { key: 'Enter' }); await waitFor(() => expect(field).toHaveValue('')); }
}
async function searchAndSelect() {
 fireEvent.focus(screen.getByRole('combobox', { name: 'Find product' }));
 fireEvent.change(screen.getByRole('combobox', { name: 'Find product' }), { target: { value: 'Mug' } });
 fireEvent.mouseDown(await screen.findByRole('option', { name: /Blue mug.*MUG/i }));
 await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
}
beforeEach(() => {
 localStorage.clear(); sessionStorage.clear(); get.mockReset(); post.mockReset();
 Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (_key: unknown, _options: unknown, run: (held: object) => unknown) => run({}) } });
 post.mockResolvedValue({ data: {} }); get.mockImplementation(async () => ({ data: receipt() }));
});


async function edit(value: string) {
 fireEvent.click(await screen.findByRole('button', {name:'Edit quantity'}));
 const input=await screen.findByRole('textbox',{name:'Quantity counted'});
 fireEvent.change(input,{target:{value}});
 fireEvent.click(screen.getByRole('button',{name:'Confirm quantity'}));
}
async function savedBin() {
 const field=await screen.findByPlaceholderText('Scan bin barcode');
 fireEvent.change(field,{target:{value:'PICK-01'}});fireEvent.keyDown(field,{key:'Enter'});
 await screen.findByText('Count recorded');
}
it.each([0,2])('OC02 saved total %i replaces five through an exact correction receipt without settling',async quantity=>{
 const {props}=setup();await savedBin();await edit(String(quantity));
 await waitFor(()=>expect(post).toHaveBeenCalledTimes(1));
 expect(post.mock.calls[0][0]).toContain('/lines/'+lineId+'/count');
 expect(post.mock.calls[0][1]).toMatchObject({counted_quantity:quantity,count_method:'bin_quantity',correction:true,claim_generation:generation});
 await waitFor(()=>expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
 expect(readPendingRecount(scope)).toBeNull();
 expect(props.onCompleteOpening).not.toHaveBeenCalled();expect(props.onRecordCount).not.toHaveBeenCalled();
 expect(document.body.textContent).not.toMatch(/expected|unit cost|on.hand/i);
 // The next correction targets the replacement, never the immutable original.
 fireEvent.click(screen.getByRole('button',{name:'Edit quantity'}));
 expect(screen.getByRole('textbox',{name:'Quantity counted'})).toHaveValue(String(quantity));
});
it('OC02 uncertain correction retains its exact total and blocks a second submission',async()=>{
 post.mockRejectedValue(new Error('Lost response'));get.mockRejectedValue(new Error('Unavailable'));
 setup();await savedBin();await edit('0');
 await screen.findByText(/Do not repeat the operation/);
 expect(readPendingRecount(scope)?.request.payload).toMatchObject({line_id:lineId,counted_quantity:0,correction:true});
 expect(post).toHaveBeenCalledTimes(1);
});
it('OC02 lost committed response recovers the exact replacement receipt',async()=>{
 post.mockRejectedValue(new Error('Lost response'));setup();await savedBin();await edit('2');
 await waitFor(()=>expect(readPendingRecount(scope)).toBeNull());
 await waitFor(()=>expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
 expect(post).toHaveBeenCalledTimes(1);
});
it.each(['-1','1.5','2147483648',''])('OC02 invalid corrected total %s is explained inline',async value=>{
 setup();await savedBin();fireEvent.click(await screen.findByRole('button',{name:'Edit quantity'}));
 fireEvent.change(screen.getByRole('textbox',{name:'Quantity counted'}),{target:{value}});
 expect(screen.getByRole('button',{name:'Confirm quantity'})).toBeDisabled();
 expect(screen.getByText('Enter a whole number of 0 or more.')).toBeInTheDocument();expect(post).not.toHaveBeenCalled();
});
it('OC02 settled tasks expose no correction action',async()=>{
 setup([line],{task:{...task,status:'committed'}});
 // Verify the bin first: saved products are listed only inside a confirmed bin.
 const field=await screen.findByPlaceholderText('Scan bin barcode');
 fireEvent.change(field,{target:{value:'PICK-01'}});fireEvent.keyDown(field,{key:'Enter'});
 await screen.findByText('Blue mug');expect(screen.queryByRole('button',{name:'Edit quantity'})).not.toBeInTheDocument();
});
it('OC02 resumption preserves an authoritative prepopulated total and exact variant identity',async()=>{
 const {props}=setup([line],{
   openingInventoryProgress:{
     total_bins:1,
     complete_bins:0,
     bins:[{recount_task_id:taskId,location_code:'PICK-01',status:'counting',assigned_to:9,claimed_by:9}],
   },
 });
 await savedBin();
 expect(screen.getByText('5')).toBeInTheDocument();
 expect(screen.getByText('Blue mug')).toBeInTheDocument();
 expect(props.onCreateOpeningLine).not.toHaveBeenCalled();
});
it('OC02 rescanning or rediscovering a corrected product never adds to or duplicates its saved total',async()=>{
 const cup:CountingLine={...line,recount_line_id:'72345678-1234-4234-8234-123456789abc',lasyncro_variant_id:'82345678-1234-4234-8234-123456789abc',counted_quantity:null,count_method:null,counted_at:null,product_title:'Red cup',sku:'CUP'};
 const {props}=setup([line,cup]);await confirmBin();
 await edit('2');await waitFor(()=>expect(post).toHaveBeenCalledTimes(1));
 await waitFor(()=>expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
 // Barcode rescan of the corrected product: explained, never tallied or saved.
 fireEvent.change(screen.getByPlaceholderText('Scan barcode or search products'),{target:{value:'MUG'}});
 fireEvent.keyDown(screen.getByPlaceholderText('Scan barcode or search products'),{key:'Enter'});
 await screen.findByText('This product is already counted. Use Edit quantity to change its saved total.');
 // Search rediscovery of the corrected product: refused without a new line.
 fireEvent.focus(screen.getByRole('combobox', { name: 'Find product' }));
 fireEvent.change(screen.getByRole('combobox', { name: 'Find product' }),{target:{value:'Mug'}});
 fireEvent.mouseDown(await screen.findByRole('option', { name: /Blue mug.*MUG/i }));
 await screen.findByText('This product has already been counted.');
 await waitFor(()=>expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
 expect(props.onCreateOpeningLine).not.toHaveBeenCalled();expect(props.onRecordCount).not.toHaveBeenCalled();
 expect(post).toHaveBeenCalledTimes(1);expect(screen.getAllByText('Blue mug')).toHaveLength(1);
 // Saving the remaining product never resubmits the corrected one.
 expect(screen.getByText('2')).toBeInTheDocument();
 // A later correction targets the replacement observation, never the superseded original.
 await edit('1');await waitFor(()=>expect(post).toHaveBeenCalledTimes(2));
 expect(post.mock.calls[1][0]).toContain('/lines/62345678-1234-4234-8234-123456789abc/count');
 expect(post.mock.calls[1][1]).toMatchObject({counted_quantity:1,correction:true});
});
it('OC02 a refused correction is resolved as not recorded, keeps the corrected intent and is never resubmitted',async()=>{
 get.mockImplementation(async()=>({data:{status:'unresolved',operation_identity:readPendingRecount(scope)!.request.operation_id}}));
 post.mockImplementation(async(url:string)=>{
  if(!url.endsWith('/resolve'))throw Object.assign(new Error('Refused'),{response:{status:409,data:{code:'RECOUNT_CORRECTION_HAS_FINDINGS'}}});
  const p=readPendingRecount(scope)!;
  return {data:{status:'not_committed',shop_id:7,operator_id:9,operation_identity:p.request.operation_id,request:p.request}};
 });
 const {props}=setup();await savedBin();await edit('2');
 expect(await screen.findByText(/Previous action was not recorded/)).toBeInTheDocument();
 expect(post.mock.calls.filter(([url])=>!url.endsWith('/resolve'))).toHaveLength(1);
 expect(post.mock.calls[0][1]).toMatchObject({counted_quantity:2,correction:true});
 expect(props.onCompleteOpening).not.toHaveBeenCalled();
 expect(document.body.textContent).not.toMatch(/RECOUNT_|expected/i);
});
describe('GH1372-CONSOLIDATION correction references are never verified observations', () => {
 const reference: CountingLine = { ...line, recount_line_id: null as unknown as string, counted_quantity: 3, counted_at: null, count_method: 'bin_quantity', is_reference: true, reference_quantity: 3 };
 const unresolved: CountingLine = { ...line, counted_quantity: null, counted_at: null, count_method: null, reference_quantity: 3 };
 function correction(value = 3) {
  let created = false;
  const extra = {
   onFetchLines: jest.fn(async () => (created ? [{ ...unresolved, reference_quantity: value }] : [{ ...reference, counted_quantity: value, reference_quantity: value }])),
   onCreateOpeningLine: jest.fn(async () => { created = true; return { recount_line_id: lineId, lasyncro_variant_id: variantId, location_code: 'PICK-01' }; }),
  };
  return { extra, ...setup([unresolved], extra) };
 }
 async function enterBin() {
  const field = await screen.findByPlaceholderText('Scan bin barcode');
  fireEvent.change(field, { target: { value: 'PICK-01' } }); fireEvent.keyDown(field, { key: 'Enter' });
  await screen.findByText('Blue mug');
 }
 it('materializes a saved unresolved line, shows the previous quantity as unverified, and counts nothing', async () => {
  const { extra, props } = correction();
  await enterBin();
  expect(extra.onCreateOpeningLine).toHaveBeenCalledWith(taskId, { lasyncro_variant_id: variantId });
  expect(screen.getByTestId('previous-quantity')).toHaveTextContent('Previously 3 · not yet verified');
  expect(props.onRecordCount).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
 });
 it('prefills a reference without recording it and keeps explicit removal available', async () => {
  const { props } = correction(); await enterBin();
  const qty = () => screen.getByRole('textbox', { name: /Quantity counted for Blue mug/ });
  expect(qty()).toHaveValue('3');
  expect(screen.queryByRole('button', { name: 'Keep 3 of Blue mug' })).not.toBeInTheDocument();
  expect(post).not.toHaveBeenCalled();
  expect(props.onCompleteOpening).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Remove Blue mug from bin' }));
  expect(qty()).toHaveValue('0');
 });
 it('reviews a displayed reference and records it only after physical confirmation', async () => {
  const { props } = correction(); await enterBin();
  fireEvent.click(screen.getByRole('button', { name: 'Review & Complete Bin' }));
  expect(await screen.findByRole('dialog')).toHaveTextContent('3');
  expect(post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /Confirm & (?:Continue|Complete)/ }));
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  expect(post.mock.calls[0][1]).toMatchObject({ counted_quantity: 3, count_method: 'bin_quantity' });
  expect(props.onRecordCount).not.toHaveBeenCalled();
 });
 it('shows a previous zero as unverified, never as an unknown or an observation', async () => {
  const { props } = correction(0); await enterBin();
  expect(screen.getByTestId('previous-quantity')).toHaveTextContent('Previously 0 · not yet verified');
  expect(screen.getByRole('textbox', { name: /Quantity counted for Blue mug/ })).toHaveValue('0');
  expect(post).not.toHaveBeenCalled();
  expect(props.onCompleteOpening).not.toHaveBeenCalled();
 });
 it('DP-06: a new claim does not inherit a cleared quantity draft', async () => {
  const { props, unmount } = correction(); await enterBin();
  fireEvent.change(screen.getByRole('textbox', { name: /Quantity counted for Blue mug/ }), { target: { value: '' } });
  unmount();
  render(<CountingSessionPage {...props} task={{ ...task, claim_generation: '52345678-1234-4234-8234-123456789abc' }} />);
  await enterBin();
  expect(await screen.findByRole('textbox', { name: /Quantity counted for Blue mug/ })).toHaveValue('3');
  expect(post).not.toHaveBeenCalled();
 });
 it('restores an edited physical draft after interruption without saving the reference', async () => {
  const { props, unmount } = correction(); await enterBin();
  fireEvent.change(screen.getByRole('textbox', { name: /Quantity counted for Blue mug/ }), { target: { value: '2' } });
  unmount();
  render(<CountingSessionPage {...props} />);
  expect(await screen.findByRole('textbox', { name: /Quantity counted for Blue mug/ })).toHaveValue('2');
  expect(post).not.toHaveBeenCalled();
  expect(props.onCompleteOpening).not.toHaveBeenCalled();
 });
 it('an explicitly cleared reference stays unknown and cannot be reviewed as zero', async () => {
  correction(); await enterBin();
  fireEvent.change(screen.getByRole('textbox', { name: /Quantity counted for Blue mug/ }), { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: 'Review & Complete Bin' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByText('Enter a whole number for each product, or remove it.')).toBeInTheDocument();
  expect(post).not.toHaveBeenCalled();
 });
 it('keeps a cleared reference unknown after interruption', async () => {
  const { props, unmount } = correction(); await enterBin();
  fireEvent.change(screen.getByRole('textbox', { name: /Quantity counted for Blue mug/ }), { target: { value: '' } });
  unmount(); render(<CountingSessionPage {...props} />);
  expect(await screen.findByRole('textbox', { name: /Quantity counted for Blue mug/ })).toHaveValue('');
  fireEvent.click(screen.getByRole('button', { name: 'Review & Complete Bin' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(post).not.toHaveBeenCalled();
 });
 it('Confirm bin is empty resolves every previously settled variant to an explicit zero', async () => {
  correction(); await enterBin();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm bin is empty' }));
  expect(screen.getByRole('textbox', { name: /Quantity counted for Blue mug/ })).toHaveValue('0');
 });
});
