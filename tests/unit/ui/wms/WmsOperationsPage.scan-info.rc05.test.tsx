import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { axiosInstance } from 'api/axiosConfig';
import { advanceSessionGeneration } from 'utils/authStore';
import WmsOperationsPage from 'pages/ft2-pages/WmsOperationsPage';
let mockUser={id:9,shop_id:7,role:'owner'};
let mockSuspended=false;
jest.mock('contexts/AuthContext',()=>({useAuth:()=>({user:mockUser})}));
jest.mock('hooks/useConfig',()=>({__esModule:true,default:()=>({state:{isOpsConsoleOpen:mockSuspended}})}));
jest.mock('pages/wms/useWms',()=>({useWms:()=>({data:{batches:[]},isLoading:false,isError:false,refetch:jest.fn(),stowTasks:[],openReceiveJobs:[],recountTasks:[],recountTasksSettled:true,recountLocked:false})}));
jest.mock('pages/wms/useReadyToPack',()=>({useReadyToPack:()=>({data:{orders:[],orderCount:0}})}));
jest.mock('pages/floor-planning/useWarehouseGrid',()=>({useWarehouseGrid:()=>({data:{locations:[]}})}));
jest.mock('hooks/useSpotlight',()=>({useSpotlight:()=>({isDismissed:true,dismiss:jest.fn()})}));
jest.mock('pages/alerts/useAlerts',()=>({useAlerts:()=>({isSuccess:true,data:{data:[]}})}));
jest.mock('pages/operations/useHistory',()=>({useHistory:()=>({data:{items:[]}})}));
jest.mock('components/UpgradePrompt',()=>({UpgradePrompt:()=>null}));
jest.mock('@lasyncro/wms',()=>({
 WmsModuleFT2:jest.requireActual('../../../../modules/wms/src/ui/pages/WmsModuleFT2').default,
 useOfflineScanQueue:()=>({isOnline:true,queuedCount:0,submitScan:jest.fn()}),useWebPush:jest.fn(),WmsConnectionBadge:()=>null,
 readPendingProblemBin:()=>null,
// Non-virtual: @lasyncro/wms resolves to a real package (dist), so a virtual
// mock can be bypassed by a resolution cached in the same worker.
}));
jest.mock('api/axiosConfig',()=>({axiosInstance:{get:jest.fn(),post:jest.fn(),patch:jest.fn()}}));
const response={status:'found',matches:[{kind:'location',location_code:'BIN',contents:[]}]};
// S8.1: owners/admins reach Scan Info only through the canonical global Free
// Scan entry (topnav), which hands off to Operations as ?freeScanMode=info.
// The page renders no local Free Scan trigger for them.
const GLOBAL_SCAN_INFO=['/wms?freeScanMode=info'];
const open=async()=>{expect(screen.queryByRole('button',{name:'Free Scan'})).not.toBeInTheDocument();await screen.findByRole('dialog',{name:'Scan Info'});};
const scan=()=>{fireEvent.change(screen.getByRole('textbox'),{target:{value:'BIN'}});fireEvent.keyDown(screen.getByRole('textbox'),{key:'Enter'});};
beforeEach(()=>{mockUser={id:9,shop_id:7,role:'owner'};mockSuspended=false;jest.clearAllMocks();(axiosInstance.get as jest.Mock).mockResolvedValue({data:response});});
test('Operations dedicated Scan Info uses only the Starter-safe endpoint',async()=>{
 render(<MemoryRouter initialEntries={GLOBAL_SCAN_INFO}><WmsOperationsPage/></MemoryRouter>);await open();scan();expect(await screen.findByText('Recorded location: BIN')).toBeInTheDocument();
 expect(axiosInstance.get).toHaveBeenCalledWith('/api/v1/wms/scan-info',{params:{scan:'BIN'}});expect(axiosInstance.post).not.toHaveBeenCalled();expect(axiosInstance.patch).not.toHaveBeenCalled();
});
for(const outcome of ['success','error'])test.each(['tenant','actor','session'])(`real host ignores pending ${outcome} after %s changes`,async context=>{
 let finish!:(v:unknown)=>void;let fail!:(e:unknown)=>void;(axiosInstance.get as jest.Mock).mockImplementationOnce(()=>new Promise((resolve,reject)=>{finish=resolve;fail=reject;}));
 const view=render(<MemoryRouter initialEntries={GLOBAL_SCAN_INFO}><WmsOperationsPage/></MemoryRouter>);await open();scan();
 if(context==='tenant')mockUser={...mockUser,shop_id:8};if(context==='actor')mockUser={...mockUser,id:10};if(context==='session')advanceSessionGeneration();
 view.rerender(<MemoryRouter><WmsOperationsPage/></MemoryRouter>);
 await act(async()=>{if(outcome==='success')finish({data:response});else fail({response:{status:403}});});
 expect(screen.queryByText('Recorded location: BIN')).not.toBeInTheDocument();expect(screen.queryByText(/not authorized/)).not.toBeInTheDocument();expect(screen.getByRole('textbox')).toBeEnabled();
});
test('real host preserves Console suspension and scanner focus ownership',async()=>{
 const view=render(<MemoryRouter initialEntries={GLOBAL_SCAN_INFO}><WmsOperationsPage/></MemoryRouter>);await open();await waitFor(()=>expect(screen.getByRole('textbox')).toHaveFocus());mockSuspended=true;view.rerender(<MemoryRouter><WmsOperationsPage/></MemoryRouter>);await waitFor(()=>expect(screen.queryByRole('dialog',{name:'Scan Info'})).not.toBeInTheDocument());mockSuspended=false;view.rerender(<MemoryRouter><WmsOperationsPage/></MemoryRouter>);await waitFor(()=>expect(screen.getByRole('textbox')).toHaveFocus());
});
test('owners/admins have only the global entry; operators keep the local Free Scan launcher with Scan Info',()=>{
 for(const role of ['owner','admin']){mockUser={id:9,shop_id:7,role};const view=render(<MemoryRouter><WmsOperationsPage/></MemoryRouter>);
  expect(screen.queryByRole('button',{name:'Free Scan'})).not.toBeInTheDocument();view.unmount();}
 mockUser={id:9,shop_id:7,role:'operator'};render(<MemoryRouter><WmsOperationsPage/></MemoryRouter>);
 expect(screen.getAllByRole('button',{name:'Free Scan'})).toHaveLength(1);
 fireEvent.click(screen.getByRole('button',{name:'Free Scan'}));expect(screen.getByRole('button',{name:'Scan Info'})).toBeEnabled();
});
