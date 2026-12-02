import React from 'react';
import {render,screen,waitFor,cleanup} from '@testing-library/react';
import {MemoryRouter,Routes,Route} from 'react-router-dom';
import WmsFT2Page from '../../../../apps/frontend/src/pages/ft2-pages/WmsFT2Page';
let mockRole='operator';const mockGet=jest.fn();let mockPaid=true;
jest.mock('contexts/AuthContext',()=>({useAuth:()=>({user:{id:9,shop_id:7,role:mockRole}})}));
jest.mock('api/axiosConfig',()=>({axiosInstance:{get:(...a:any[])=>mockGet(...a)}}));
jest.mock('../../../../apps/frontend/src/runtime/commercialContext',()=>({useCommercialAccess:()=>({isResolved:true,decide:()=>({allowed:mockPaid})})}));
jest.mock('../../../../apps/frontend/src/components/CommercialGate',()=>({CommercialGate:({children}:any)=><>{children}</>}));
jest.mock('../../../../apps/frontend/src/components/ModuleTabBar',()=>({ModuleTabBar:({tabs}:any)=><nav>{tabs.map((t:any)=><span key={t.id}>{t.label}</span>)}</nav>}));
jest.mock('../../../../apps/frontend/src/pages/ft2-pages/WmsOperationsPage',()=>({__esModule:true,default:()=> <div>Operations content</div>}));
jest.mock('../../../../apps/frontend/src/pages/ft2-pages/FreeScanPage',()=>({__esModule:true,default:()=> <div>Starter content</div>}));
jest.mock('../../../../apps/frontend/src/pages/ft2-pages/WmsAnalyticsPage',()=>({__esModule:true,default:()=> <div>Analytics content</div>}));
beforeEach(()=>{mockGet.mockReset();mockPaid=true;mockRole='operator';});
afterEach(cleanup);
function show(path='/'){return render(<MemoryRouter initialEntries={['/wms'+path.replace(/^\//,'')]}><Routes><Route path="/wms/*" element={<WmsFT2Page/>}/></Routes></MemoryRouter>);}
test('unresolved and denied access hide only Problem Center; grant then revocation updates visibility',async()=>{
 let resolve!:(v:any)=>void;mockGet.mockImplementation(()=>new Promise(r=>{resolve=r;}));show();
 expect(screen.queryByText('Problem Center')).toBeNull();expect(screen.queryByText('Free Scan')).toBeNull();expect(screen.getByText('Operations')).toBeInTheDocument();
 resolve({data:{enabled:true,can_access:true,can_resolve:true,can_manage_access:false}});
 expect(await screen.findByText('Problem Center')).toBeInTheDocument();
 mockGet.mockResolvedValue({data:{enabled:true,can_access:false,can_resolve:false,can_manage_access:false}});window.dispatchEvent(new Event('focus'));
 await waitFor(()=>expect(screen.queryByText('Problem Center')).toBeNull());
 expect(screen.getByText('Operations')).toBeInTheDocument();
});
test.each(['owner','admin'])('%s keeps the tab from current access evidence',async role=>{mockRole=role;mockGet.mockResolvedValue({data:{enabled:true,can_access:true,can_resolve:true,can_manage_access:true}});show();expect(await screen.findByText('Problem Center')).toBeInTheDocument();});
test('standard operator cannot see PC; Starter routing and unrelated tabs survive',async()=>{mockPaid=false;mockGet.mockResolvedValue({data:{enabled:true,can_access:false,can_resolve:false,can_manage_access:false}});show();expect(await screen.findByText('Starter content')).toBeInTheDocument();expect(screen.queryByText('Problem Center')).toBeNull();expect(screen.getByText('Analytics')).toBeInTheDocument();});
test('execution focus still hides all module tabs',async()=>{mockGet.mockResolvedValue({data:{enabled:true,can_access:true}});show('/?stowTaskId=x&warehouseFocus=stow');expect(await screen.findByText('Operations content')).toBeInTheDocument();expect(screen.queryByRole('navigation')).toBeNull();});
