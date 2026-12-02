/**
 * SF-INTEGRATION-RESOLUTION-AUTHORIZATION-IMPLEMENT-001 — Scan Flow loss authority.
 * Write off is a loss decision (owner/admin). Release stays available to granted
 * operators. A definitive 403 ACTION_FORBIDDEN clears only the exact pending
 * submission; an uncertain outcome keeps the fence and is never resubmitted.
 */
import React from 'react';
import {render,screen,fireEvent,waitFor} from '@testing-library/react';
import Flow from '../../../../modules/problem-center/src/ui/components/ProblemBinResolutionScanFlow';
import {submitSettlement,readSettlement,type PendingSettlement} from '../../../../modules/problem-center/src/ui/problemBinResolutionRecovery';

const id='12345678-1234-4234-8234-123456789abc';
const item={id,kind:'registration' as const,lasyncro_unit_id:'LSU-a',problem_bin_location:'PB',quantity:1 as const};
const aggregate:any={id,kind:'registration',mode:'quantity',representation:'aggregate_counted',variant_id:'22345678-1234-4234-8234-123456789abc',problem_bin_location:'PB',quantity:3,original_quantity:3,remaining_quantity:3,released_quantity:0,written_off_quantity:0,expected_version:0};
const forbidden=()=>Object.assign(new Error('Request failed with status code 403'),{isAxiosError:true,response:{status:403,data:{error:'ACTION_FORBIDDEN',code:'ACTION_FORBIDDEN',action:'wms:problem:resolve'}}});
const writeOff:PendingSettlement={version:1,shopId:7,userId:9,expectedBin:'PB',kind:'registration',request:{operation_id:id,registration_id:id,action:'write_off',lasyncro_unit_id:'LSU-a',problem_bin_scan:'PB',write_off_reason:'damaged'}};
const release:PendingSettlement={...writeOff,request:{operation_id:'32345678-1234-4234-8234-123456789abc',registration_id:id,action:'release',lasyncro_unit_id:'LSU-a',problem_bin_scan:'PB',destination_scan:'DEST'}};
const releaseReceipt={status:'recorded',operation_identity:release.request.operation_id,operator_id:9,request:release.request,result:{registration_id:id,quantity:1,remaining_quantity:0,lasyncro_unit_id:'LSU-a',problem_bin_location:'PB',outcome:'released'}};

beforeEach(()=>{localStorage.clear();Object.defineProperty(navigator,'locks',{configurable:true,value:{request:async(_k:any,_o:any,fn:any)=>fn({})}});});

describe('visibility',()=>{
 test.each([['exact',item],['aggregate',aggregate]])('%s: operator sees Release but not Write off',(_k,it)=>{
  render(<Flow item={it as any} recovery={{scopeKey:'op',read:()=>null,submit:jest.fn(),check:jest.fn()}} onExit={jest.fn()} onSettled={jest.fn()}/>);
  expect(screen.getByRole('button',{name:/^Release/})).toBeInTheDocument();
  expect(screen.queryByRole('button',{name:/write.?off/i})).toBeNull();
  expect(screen.queryByLabelText('Write-off reason')).toBeNull();
 });
 test.each([['exact',item],['aggregate',aggregate]])('%s: owner/admin sees Release and Write off',(_k,it)=>{
  render(<Flow item={it as any} canDecideLoss recovery={{scopeKey:'mgr',read:()=>null,submit:jest.fn(),check:jest.fn()}} onExit={jest.fn()} onSettled={jest.fn()}/>);
  expect(screen.getByRole('button',{name:/^Release/})).toBeInTheDocument();
  expect(screen.getByRole('button',{name:/write.?off/i})).toBeInTheDocument();
  expect(screen.getByLabelText('Write-off reason')).toBeInTheDocument();
 });
 test('operator Release still submits',async()=>{
  const submit=jest.fn().mockResolvedValue(undefined),onSettled=jest.fn();
  render(<Flow item={item} recovery={{scopeKey:'op',read:()=>null,submit,check:jest.fn()}} onExit={jest.fn()} onSettled={onSettled}/>);
  fireEvent.change(screen.getByLabelText('Scan Problem Bin code'),{target:{value:'PB'}});
  fireEvent.change(screen.getByLabelText('Scan exact unit label'),{target:{value:'LSU-a'}});
  fireEvent.change(screen.getByLabelText('Scan release destination'),{target:{value:'DEST'}});
  fireEvent.click(screen.getByRole('button',{name:'Release verified unit'}));
  await waitFor(()=>expect(onSettled).toHaveBeenCalledTimes(1));
  expect(submit).toHaveBeenCalledWith('registration',expect.objectContaining({action:'release'}),'PB');
 });
});

describe('recovery fence',()=>{
 test('definitive 403 ACTION_FORBIDDEN clears the exact pending write-off and a later Release proceeds',async()=>{
  const post=jest.fn().mockRejectedValueOnce(forbidden());
  await expect(submitSettlement(writeOff,post,jest.fn(),()=>true)).rejects.toMatchObject({response:{status:403}});
  expect(readSettlement(writeOff)).toBeNull();
  const post2=jest.fn().mockResolvedValue({});
  await submitSettlement(release,post2,async()=>releaseReceipt,()=>true);
  expect(post2).toHaveBeenCalledTimes(1);
  expect(readSettlement(release)).toBeNull();
 });
 test.each([
  ['lost response',Object.assign(new Error('Network Error'),{isAxiosError:true})],
  ['server error',{isAxiosError:true,response:{status:503,data:{}}}],
  ['other 403',{isAxiosError:true,response:{status:403,data:{code:'PROBLEM_CENTER_ACCESS_FORBIDDEN'}}}],
  ['409 conflict',{isAxiosError:true,response:{status:409,data:{error:'PROBLEM_BIN_CUSTODY_MISMATCH'}}}],
 ])('uncertain outcome (%s) keeps the fence and blocks a new submission without resending',async(_k,err)=>{
  const post=jest.fn().mockRejectedValueOnce(err);
  await expect(submitSettlement(writeOff,post,jest.fn(),()=>true)).rejects.toBeTruthy();
  expect(readSettlement(writeOff)).toEqual(writeOff);
  await expect(submitSettlement(release,post,jest.fn(),()=>true)).rejects.toThrow();
  expect(post).toHaveBeenCalledTimes(1);
 });
 test('403 for a release (not a loss decision) is not treated as a loss refusal',async()=>{
  const post=jest.fn().mockRejectedValueOnce(forbidden());
  await expect(submitSettlement(release,post,jest.fn(),()=>true)).rejects.toBeTruthy();
  expect(readSettlement(release)).toEqual(release);
 });
 test('403 never clears a different settlement that replaced the fence',async()=>{
  const post=jest.fn(async()=>{localStorage.setItem('sf:problem-bin-settlement:v1:7:9',JSON.stringify(release));throw forbidden();});
  await expect(submitSettlement(writeOff,post,jest.fn(),()=>true)).rejects.toBeTruthy();
  expect(readSettlement(release)).toEqual(release);
 });
});

describe('Scan Flow feedback',()=>{
 test('refusal shows concise feedback, never raw ACTION_FORBIDDEN, and leaves Release usable',async()=>{
  let durable:any=null;
  const submit=jest.fn(async(_k:any,r:any)=>{durable={request:r};durable=null;throw forbidden();});
  render(<Flow item={item} canDecideLoss recovery={{scopeKey:'revoked',read:()=>durable,submit,check:jest.fn()}} onExit={jest.fn()} onSettled={jest.fn()}/>);
  fireEvent.change(screen.getByLabelText('Scan Problem Bin code'),{target:{value:'PB'}});
  fireEvent.change(screen.getByLabelText('Scan exact unit label'),{target:{value:'LSU-a'}});
  fireEvent.click(screen.getByRole('button',{name:'Confirm write-off of verified unit'}));
  await screen.findByText('Only an owner or admin can write off stock. Nothing was written off.');
  expect(screen.queryByText(/ACTION_FORBIDDEN/)).toBeNull();
  expect(screen.queryByRole('button',{name:'Check settlement outcome'})).toBeNull();
  expect(screen.getByRole('button',{name:'Release verified unit'})).toBeEnabled();
 });
 test('automatic adapter: refusal after observe does not leave the flow fenced',async()=>{
  let durable:any=null;
  const adapter={scopeKey:'auto',read:()=>durable,check:jest.fn(),resolve:jest.fn(),refreshCustody:jest.fn().mockResolvedValue([item]),
   submit:jest.fn(async(kind:any,r:any,bin:any,_b:any,_rep:any,observe:any)=>{const p={version:1,shopId:7,userId:9,kind,expectedBin:bin,request:r};durable=p;observe?.(p);durable=null;throw forbidden();})};
  render(<Flow item={item} canDecideLoss recovery={adapter as any} onExit={jest.fn()} onSettled={jest.fn()}/>);
  fireEvent.change(screen.getByLabelText('Scan Problem Bin code'),{target:{value:'PB'}});
  fireEvent.change(screen.getByLabelText('Scan exact unit label'),{target:{value:'LSU-a'}});
  fireEvent.click(screen.getByRole('button',{name:'Confirm write-off of verified unit'}));
  await screen.findByText('Only an owner or admin can write off stock. Nothing was written off.');
  expect(screen.getByRole('button',{name:'Release verified unit'})).toBeEnabled();
  expect(adapter.resolve).not.toHaveBeenCalled();
  expect(adapter.submit).toHaveBeenCalledTimes(1);
 });
});
