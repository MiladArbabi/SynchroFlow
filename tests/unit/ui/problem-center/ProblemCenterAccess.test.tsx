import React from 'react';
import {render,screen,waitFor,cleanup,fireEvent} from '@testing-library/react';
import {MemoryRouter,Routes,Route,useLocation} from 'react-router-dom';
import WmsFT2Page from '../../../../apps/frontend/src/pages/ft2-pages/WmsFT2Page';
import SidenavContent from '../../../../apps/frontend/src/layouts/AppLayout/SidenavContent';
import { _resetNav } from '../../../../apps/frontend/src/runtime/registerNav';
import { bootstrapNavGroups } from '../../../../apps/frontend/src/runtime/navBootstrap';
import { resolveNavigation } from '../../../../apps/frontend/src/runtime/resolveNavigation';
import { modulesForTier, flagsForTier } from '@lasyncro/commercial-policy';
let mockRole='operator';const mockGet=jest.fn();let mockPaid=true;
let mockGroups: any[] = [];
jest.mock('contexts/AuthContext',()=>({useAuth:()=>({user:{id:9,shop_id:7,role:mockRole},logout:jest.fn()})}));
jest.mock('api/axiosConfig',()=>({axiosInstance:{get:(...a:any[])=>mockGet(...a)}}));
jest.mock('../../../../apps/frontend/src/runtime/commercialContext',()=>({...jest.requireActual('../../../../apps/frontend/src/runtime/commercialContext'),useCommercialAccess:()=>({isResolved:true,context:{tier:'core',modules:new Set(),flags:new Set()},decide:()=>({allowed:mockPaid})})}));
jest.mock('../../../../apps/frontend/src/components/CommercialGate',()=>({CommercialGate:({children}:any)=><>{children}</>}));
jest.mock('../../../../apps/frontend/src/components/ModuleTabBar',()=>({ModuleTabBar:({tabs}:any)=><nav>{tabs.map((t:any)=><span key={t.id}>{t.label}</span>)}</nav>}));
jest.mock('runtime/useResolvedNavigation',()=>({useResolvedNavigation:()=>({groups:mockGroups})}));
jest.mock('runtime/useModuleHealth',()=>({useModuleHealth:()=>new Map()}));
jest.mock('pages/alerts/useAlerts',()=>({useAlerts:()=>({})}));
jest.mock('contexts/EntitlementsContext',()=>({useEntitlements:()=>({subscriptionStatus:'active',billingProvider:'shopify',hasResolved:true,error:null})}));
jest.mock('ui-component/third-party/SimpleBar',()=>({__esModule:true,default:({children}:any)=><div>{children}</div>}));
jest.mock('components/UpgradePrompt',()=>({UpgradePrompt:()=>null}));
jest.mock('components/ShopifyConnectionBadge/ShopifyConnectionBadge',()=>({ShopifyConnectionBadge:()=>null}));
jest.mock('../../../../apps/frontend/src/pages/ft2-pages/WmsOperationsPage',()=>({__esModule:true,default:()=> <div>Operations content</div>}));
jest.mock('../../../../apps/frontend/src/pages/ft2-pages/FreeScanPage',()=>({__esModule:true,default:()=> <div>Starter content</div>}));
jest.mock('../../../../apps/frontend/src/pages/ft2-pages/WmsAnalyticsPage',()=>({__esModule:true,default:()=> <div>Analytics content</div>}));
beforeEach(()=>{mockGet.mockReset();mockPaid=true;mockRole='operator';});
afterEach(cleanup);
function show(path='/'){return render(<MemoryRouter initialEntries={['/warehouse/operations'+path.replace(/^\//,'')]}><Routes><Route path="/warehouse/*" element={<WmsFT2Page/>}/></Routes></MemoryRouter>);}
function LocationProbe(){return <output data-testid="nav-location">{useLocation().pathname}</output>;}
function showSidenav(role: string) {
 mockRole=role;
 _resetNav();bootstrapNavGroups();
 mockGroups=resolveNavigation({entitlements:{modules:new Set(modulesForTier('core')),flags:new Set(flagsForTier('core'))},lifecyclePhase:'FT2_READY',userRole:role,currentTier:'core'}).groups;
 return render(<MemoryRouter initialEntries={['/warehouse/operations']}><SidenavContent brandName="laSyncro" routes={[]} sidenavState="EXPANDED" isConnected isFt2Ready /><LocationProbe/></MemoryRouter>);
}
test('unresolved and denied access hide only Problem Center; grant then revocation updates visibility',async()=>{
 let resolve!:(v:any)=>void;mockGet.mockImplementation(()=>new Promise(r=>{resolve=r;}));show();
 expect(screen.queryByText('Problem Center')).toBeNull();expect(screen.queryByText('Free Scan')).toBeNull();expect(screen.getByText('Operations')).toBeInTheDocument();
 resolve({data:{enabled:true,can_access:true,can_resolve:true,can_manage_access:false}});
 expect(await screen.findByText('Problem Center')).toBeInTheDocument();
 mockGet.mockResolvedValue({data:{enabled:true,can_access:false,can_resolve:false,can_manage_access:false}});window.dispatchEvent(new Event('focus'));
 await waitFor(()=>expect(screen.queryByText('Problem Center')).toBeNull());
 expect(screen.getByText('Operations')).toBeInTheDocument();
});
test.each(['owner','admin'])('%s keeps Problem Center in SideNav with no duplicate Warehouse bar',async role=>{
 mockGet.mockResolvedValue({data:{enabled:true,can_access:true,can_resolve:true,can_manage_access:true}});
 const side=showSidenav(role);
 expect(await screen.findByText('Problem Center')).toBeInTheDocument();
 expect(screen.getByText('Operations')).toBeInTheDocument();
 fireEvent.click(screen.getByText('Problem Center'));
 expect(screen.getByTestId('nav-location')).toHaveTextContent('/warehouse/problem-center');
 side.unmount();
 show();
 expect(await screen.findByText('Operations content')).toBeInTheDocument();
 expect(screen.queryByRole('navigation')).toBeNull();
});
test('standard operator cannot see PC; Starter routing and unrelated tabs survive',async()=>{mockPaid=false;mockGet.mockResolvedValue({data:{enabled:true,can_access:false,can_resolve:false,can_manage_access:false}});show();expect(await screen.findByText('Starter content')).toBeInTheDocument();expect(screen.queryByText('Problem Center')).toBeNull();expect(screen.getByText('Analytics')).toBeInTheDocument();});
test('execution focus still hides all module tabs',async()=>{mockGet.mockResolvedValue({data:{enabled:true,can_access:true}});show('/?stowTaskId=x&warehouseFocus=stow');expect(await screen.findByText('Operations content')).toBeInTheDocument();expect(screen.queryByRole('navigation')).toBeNull();});
