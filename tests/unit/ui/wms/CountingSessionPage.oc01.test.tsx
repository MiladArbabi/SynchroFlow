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
const task: CountingTask = { recount_task_id: taskId, label: 'CNT-OC01', status: 'claimed', scope: 'location', blind: true, assigned_to: 9, claimed_by: 9, created_at: '2026-12-04T00:00:00Z', claimed_at: '2026-12-04T00:00:00Z', claim_generation: generation, purpose: 'opening_inventory', scope_location_code: 'PICK-01', line_count: 1, counted_count: 0 };
const line: CountingLine = { recount_line_id: lineId, lasyncro_variant_id: variantId, location_code: 'PICK-01', counted_quantity: null, count_method: null, scan_count: null, counted_at: null, skip_reason: null, skipped_at: null, product_title: 'Blue mug', variant_title: null, sku: 'MUG', image_url: null };
const identity = { lasyncro_variant_id: variantId, product_title: 'Blue mug', variant_title: null, sku: 'MUG', image_url: null };
const get = axiosInstance.get as jest.Mock, post = axiosInstance.post as jest.Mock;
function receipt() {
 const p = readPendingRecount(scope)!;
 return { status: 'recorded', shop_id: 7, operator_id: 9, operation_identity: p.request.operation_id, request: p.request, result: { recount_line_id: lineId, recorded: true } };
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
 return screen.findByPlaceholderText('Scan product barcode');
}
async function scan(times = 1) {
 const field = screen.getByPlaceholderText('Scan product barcode');
 for (let i=0;i<times;i++) { fireEvent.change(field, { target: { value: 'MUG' } }); fireEvent.keyDown(field, { key: 'Enter' }); await waitFor(() => expect(field).toHaveValue('')); }
}
async function searchAndSelect() {
 fireEvent.click(screen.getByRole('button', { name: 'Find product' }));
 fireEvent.change(await screen.findByRole('textbox', { name: 'Search product or SKU' }), { target: { value: 'Mug' } });
 fireEvent.click(await screen.findByRole('button', { name: /Blue mug.*MUG/i }));
 await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
}
beforeEach(() => {
 localStorage.clear(); sessionStorage.clear(); get.mockReset(); post.mockReset();
 Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (_key: unknown, _options: unknown, run: (held: object) => unknown) => run({}) } });
 post.mockResolvedValue({ data: {} }); get.mockImplementation(async () => ({ data: receipt() }));
});

it.each([0,5])('OC01 manual total %i replaces a two-scan tally and uses the exact-operation save', async quantity => {
 const {props}=setup(); await confirmBin(); await scan(2);
 fireEvent.click(screen.getByRole('button', { name: 'Enter quantity' }));
 const input = await screen.findByRole('textbox', { name: 'Quantity counted' });
 fireEvent.change(input, { target: { value: String(quantity) } });
 fireEvent.click(screen.getByRole('button', { name: 'Confirm quantity' }));
 expect(post).not.toHaveBeenCalled();
 fireEvent.click(await screen.findByRole('button', { name: 'Save Bin Count' }));
 await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
 expect(post.mock.calls[0][1]).toMatchObject({ counted_quantity: quantity, count_method: 'bin_quantity', claim_generation: generation });
 await waitFor(() => expect(readPendingRecount(scope)).toBeNull());
 expect(props.onRecordCount).not.toHaveBeenCalled(); expect(props.onCompleteOpening).not.toHaveBeenCalled();
});
it.each(['-1','1.5','NaN','2147483648',''])('OC01 invalid manual total %s cannot save', async value => {
 setup(); await confirmBin(); fireEvent.click(screen.getByRole('button', { name: 'Enter quantity' }));
 const input=await screen.findByRole('textbox',{name:'Quantity counted'}); fireEvent.change(input,{target:{value}});
 expect(screen.getByRole('button',{name:'Confirm quantity'})).toBeDisabled(); expect(post).not.toHaveBeenCalled();
});
it('OC01 selecting an existing product preserves its tally without scanning or saving',async()=>{
 const {props}=setup(); await confirmBin(); await scan(2); await searchAndSelect();
 expect(props.onResolveBarcode).toHaveBeenCalledTimes(2); expect(props.onCreateOpeningLine).not.toHaveBeenCalled(); expect(post).not.toHaveBeenCalled();
 fireEvent.click(await screen.findByRole('button',{name:'Save Bin Count'}));
 await waitFor(()=>expect(post).toHaveBeenCalledTimes(1)); expect(post.mock.calls[0][1].counted_quantity).toBe(2);
});
it('OC01 selecting a new canonical product adds no unit; its first scan counts exactly one',async()=>{
 const {props}=setup([]);await confirmBin();await searchAndSelect();
 expect(props.onCreateOpeningLine).toHaveBeenCalledWith(taskId,{lasyncro_variant_id:variantId});
 expect(props.onResolveBarcode).not.toHaveBeenCalled();expect(post).not.toHaveBeenCalled();
 expect(document.body.textContent).not.toMatch(/expected|unit cost|on.hand/i);
 await scan();fireEvent.click(await screen.findByRole('button',{name:'Save Bin Count'}));
 await waitFor(()=>expect(post).toHaveBeenCalledTimes(1));expect(post.mock.calls[0][1].counted_quantity).toBe(1);
});
it('OC01 failed manual save retains the exact intended total and cannot confirm from an unrelated receipt',async()=>{
 post.mockRejectedValue(new Error('Lost response'));get.mockRejectedValue(new Error('Unavailable'));
 setup();await confirmBin();await scan(2);fireEvent.click(screen.getByRole('button',{name:'Enter quantity'}));
 fireEvent.change(await screen.findByRole('textbox',{name:'Quantity counted'}),{target:{value:'5'}});
 fireEvent.click(screen.getByRole('button',{name:'Confirm quantity'}));
 expect(post).not.toHaveBeenCalled();fireEvent.click(await screen.findByRole('button',{name:'Save Bin Count'}));
 await waitFor(()=>expect(readPendingRecount(scope)?.request.payload.counted_quantity).toBe(5));
 expect(await screen.findByText(/Do not repeat the operation/)).toBeInTheDocument();expect(post).toHaveBeenCalledTimes(1);
});


it('OC01 old search results are ignored when the claim changes', async()=>{
 let finish!:(value:unknown)=>void;
 const search=jest.fn(()=>new Promise<any[]>(resolve=>{finish=resolve;}));
 const {props,rerender}=setup([line],{onSearchProducts:search});await confirmBin();
 fireEvent.click(screen.getByRole('button',{name:'Find product'}));
 fireEvent.change(await screen.findByRole('textbox',{name:'Search product or SKU'}),{target:{value:'Mug'}});
 await waitFor(()=>expect(search).toHaveBeenCalledTimes(1));
 rerender(<CountingSessionPage {...props} task={{...task,claim_generation:'52345678-1234-4234-8234-123456789abc'}} />);
 finish([{...identity,product_title:'Old search result'}]);
 await waitFor(()=>expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
 expect(screen.queryByText('Old search result')).not.toBeInTheDocument();expect(props.onCreateOpeningLine).not.toHaveBeenCalled();expect(post).not.toHaveBeenCalled();
});
it('OC01 selecting an already saved product cannot open saved-quantity correction',async()=>{
 const {props}=setup([{...line,counted_quantity:5,counted_at:'2026-12-04T01:00:00Z'}]);
 const field=await screen.findByPlaceholderText('Scan bin barcode');fireEvent.change(field,{target:{value:'PICK-01'}});fireEvent.keyDown(field,{key:'Enter'});
 fireEvent.click(await screen.findByRole('button',{name:'Find product'}));
 fireEvent.change(await screen.findByRole('textbox',{name:'Search product or SKU'}),{target:{value:'Mug'}});
 fireEvent.click(await screen.findByRole('button',{name:/Blue mug.*MUG/i}));
 expect(await screen.findByText('This product has already been counted.')).toBeInTheDocument();
 expect(screen.queryByRole('textbox',{name:'Quantity counted'})).not.toBeInTheDocument();expect(post).not.toHaveBeenCalled();expect(props.onCreateOpeningLine).not.toHaveBeenCalled();
});


it('OC01 manual total stays unsaved and a subsequent scan adds exactly one',async()=>{
 setup();await confirmBin();await scan(2);fireEvent.click(screen.getByRole('button',{name:'Enter quantity'}));
 fireEvent.change(await screen.findByRole('textbox',{name:'Quantity counted'}),{target:{value:'5'}});
 fireEvent.click(screen.getByRole('button',{name:'Confirm quantity'}));
 expect(post).not.toHaveBeenCalled();await screen.findByRole('button',{name:'Save Bin Count'});await scan();
 fireEvent.click(await screen.findByRole('button',{name:'Save Bin Count'}));
 await waitFor(()=>expect(post).toHaveBeenCalledTimes(1));
 expect(post.mock.calls[0][1]).toMatchObject({counted_quantity:6,count_method:'bin_quantity'});
});
