import React from 'react';
import {act,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import ProblemCenterPage from '../../../../apps/frontend/src/pages/ft2-pages/ProblemCenterPage';
const mockGet=jest.fn(),mockSet=jest.fn(),mockPost=jest.fn();
const mockRefetch=jest.fn();
let mockCanResolve=true;
let mockModuleProps:any;
jest.mock('hooks/useConfig',()=>({__esModule:true,default:()=>({state:{isOpsConsoleOpen:false}})}));
jest.mock('contexts/AuthContext',()=>({useAuth:()=>({user:{id:1,shop_id:7,role:'owner'}})}));
jest.mock('api/axiosConfig',()=>({axiosInstance:{
 get:(...a:any[])=>mockGet(...a),
 post:(...a:any[])=>mockPost(...a)
}}));
jest.mock('../../../../apps/frontend/src/pages/problem-center/useProblemCenterAccess',()=>({useProblemCenterAccess:()=>({resolved:true,canAccess:true,canResolve:mockCanResolve,canManageAccess:true,enabled:true}),setProblemCenterAccess:(...a:any[])=>mockSet(...a)}));
jest.mock('../../../../apps/frontend/src/pages/problem-center/useProblemCenter',()=>({useProblemCenter:()=>({refetch:mockRefetch})}));
jest.mock('../../../../apps/frontend/src/pages/problem-center/usePackDecisions',()=>({usePackDecisions:()=>({refetch:jest.fn()}),useResolvePackDecision:()=>({mutateAsync:jest.fn()})}));
jest.mock('../../../../apps/frontend/src/pages/problem-center/useShippingProblems', () => {
  const refetch = jest.fn();
  const resolve = jest.fn();
  return {
    useShippingProblems: () => ({
      problems: [],
      canResolve: false,
      isError: false,
      isFetching: false,
      refetch,
    }),
    useResolveShippingProblem: () => resolve,
  };
});
jest.mock('@lasyncro/problem-center',()=>({ProblemCenterModuleFT2:(p:any)=>{mockModuleProps=p;return <div>Queue</div>;}}));
jest.mock('../../../../apps/frontend/src/components/CommercialGate',()=>({CommercialGate:({children}:any)=><>{children}</>}));
jest.mock('../../../../apps/frontend/src/components/ModuleTabBar',()=>({ModuleTabBar:()=>null}));
beforeEach(()=>{
 localStorage.clear();
 Object.defineProperty(navigator,'locks',{
  configurable:true,
  value:{
   request:async(_key:any,_options:any,run:any)=>run({})
  }
 });
 mockCanResolve=true;
 mockPost.mockReset();
 mockRefetch.mockReset();
 mockGet.mockReset();mockSet.mockReset();mockGet.mockResolvedValue({data:{members:[{user_id:9,grant_id:null,display_name:'Alex'}]}});});
test('RC03 one Manage Access dialog uses authoritative binary controls, loading, success and failure states',async()=>{
 render(<MemoryRouter><ProblemCenterPage/></MemoryRouter>);
 expect(await screen.findByRole('button',{name:'Manage Access'})).toBeInTheDocument();expect(screen.queryByText(/Grant Problem Center access/)).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Manage Access'}));
 const toggle=await screen.findByRole('checkbox',{name:'Problem Center access for Alex'});expect(toggle).not.toBeChecked();
 let finish!:()=>void;mockSet.mockImplementation(()=>new Promise<void>(r=>{finish=r;}));
 fireEvent.click(toggle);expect(toggle).toBeDisabled();expect(toggle).not.toBeChecked();expect(mockSet).toHaveBeenCalledWith(9,true);
 mockGet.mockResolvedValue({data:{members:[{user_id:9,grant_id:'grant',display_name:'Alex'}]}});
 await act(async()=>finish());await waitFor(()=>expect(toggle).toBeChecked());expect(await screen.findByText('Problem Center access updated.')).toBeInTheDocument();
 mockSet.mockRejectedValue(new Error('Denied'));fireEvent.click(toggle);
 expect(await screen.findByText('Unable to change Problem Center access. Refresh access before trying again.')).toBeInTheDocument();expect(toggle).toBeChecked();
 fireEvent.click(screen.getByRole('button',{name:'Refresh access'}));await waitFor(()=>expect(toggle).toBeEnabled());
 mockSet.mockResolvedValue(undefined);mockGet.mockResolvedValue({data:{members:[{user_id:9,grant_id:null,display_name:'Alex'}]}});fireEvent.click(toggle);
 await waitFor(()=>expect(toggle).not.toBeChecked());expect(mockSet).toHaveBeenLastCalledWith(9,false);
});


const settlementId='12345678-1234-4234-8234-123456789abc';
const nextSettlementId='22345678-1234-4234-8234-123456789abc';
const settlementKey='sf:problem-bin-settlement:v1:7:1';

const pendingSettlement={
 version:1,shopId:7,userId:1,
 kind:'registration',expectedBin:'PB',
 request:{
  operation_id:settlementId,
  registration_id:settlementId,
  action:'write_off',
  problem_bin_scan:'PB',
  lasyncro_unit_id:'LSU-a',
  write_off_reason:'damaged'
 }
};

test('RC1330 real host retains closure and replaces only on explicit settlement',async()=>{
 localStorage.setItem(settlementKey,JSON.stringify(pendingSettlement));

 const closure={
  status:'not_committed',
  operation_identity:settlementId,
  operator_id:1,
  request:pendingSettlement.request
 };

 mockPost.mockResolvedValue({data:closure});

 render(<MemoryRouter><ProblemCenterPage/></MemoryRouter>);

 const recovery=mockModuleProps.settlementRecovery;

 await expect(recovery.resolve()).resolves.toEqual({
  status:'not_committed',pending:pendingSettlement
 });

 expect(recovery.read()).toEqual(pendingSettlement);

 const fresh={
  ...pendingSettlement.request,
  operation_id:nextSettlementId
 };

 mockPost.mockImplementation(async(url:string)=>{
  if(url.endsWith('/resolve-outcome'))return {data:closure};
  return {data:{}};
 });

 mockGet.mockResolvedValue({
  data:{
   status:'recorded',
   operation_identity:nextSettlementId,
   operator_id:1,
   request:fresh,
   result:{
    registration_id:settlementId,
    quantity:1,remaining_quantity:0,
    lasyncro_unit_id:'LSU-a',
    problem_bin_location:'PB',
    outcome:'written_off'
   }
  }
 });

 const observe=jest.fn(value=>{
  expect(recovery.read()).toEqual(value);
 });

 await recovery.submit(
  'registration',fresh,'PB',undefined,pendingSettlement,observe
 );

 expect(mockPost).toHaveBeenCalledTimes(3);

 expect(mockPost).toHaveBeenLastCalledWith(
  `/api/v1/wms/problem-bin/registrations/${settlementId}/write-off`,
  expect.objectContaining({operation_id:nextSettlementId}),
  expect.objectContaining({_retry:true})
 );

 expect(observe).toHaveBeenCalledTimes(1);
 expect(recovery.read()).toBeNull();
});

test('RC1330 real host blocks new settlement after resolution access revocation',async()=>{
 const view=render(<MemoryRouter><ProblemCenterPage/></MemoryRouter>);

 const previous=mockModuleProps.settlementRecovery;

 mockCanResolve=false;
 view.rerender(<MemoryRouter><ProblemCenterPage/></MemoryRouter>);

 await expect(previous.submit(
  'registration',pendingSettlement.request,'PB'
 )).rejects.toThrow();

 expect(mockPost).not.toHaveBeenCalled();
 expect(localStorage.getItem(settlementKey)).toBeNull();

 localStorage.setItem(settlementKey,JSON.stringify(pendingSettlement));

 mockPost.mockResolvedValue({
  data:{
   status:'not_committed',
   operation_identity:settlementId,
   operator_id:1,
   request:pendingSettlement.request
  }
 });

 const current=mockModuleProps.settlementRecovery;

 await expect(current.resolve()).resolves.toEqual({
  status:'not_committed',pending:pendingSettlement
 });

 expect(mockPost).toHaveBeenCalledTimes(1);

 await expect(current.refreshCustody()).rejects.toThrow();
 expect(mockRefetch).not.toHaveBeenCalled();
 expect(current.read()).toEqual(pendingSettlement);
});
