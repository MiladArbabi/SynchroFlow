import React from 'react';
import {render,screen,within,cleanup} from '@testing-library/react';
import {MemoryRouter,Routes,Route,useLocation} from 'react-router-dom';
import {buildCommercialContext,decideCapability} from 'runtime/commercialContext';
import {bootstrapNavGroups} from 'runtime/navBootstrap';
import {_resetNav} from 'runtime/registerNav';
import {resolveNavigation} from 'runtime/resolveNavigation';
import WmsFT2Page from 'pages/ft2-pages/WmsFT2Page';
import SidenavContent from 'layouts/AppLayout/SidenavContent';
import TopnavbarContent from 'layouts/AppLayout/TopnavbarContent';
let mockTier:'starter'|'core'|'growth'|'scale'='core';
let mockResolved=true;
const mockOperations=jest.fn(()=> <div>Operations host</div>);
jest.mock('runtime/commercialContext',()=>{
 const actual=jest.requireActual('runtime/commercialContext');
 return {...actual,useCommercialAccess:()=>{const context=actual.buildCommercialContext({tier:mockTier,snapshot:{modules:new Set(),flags:new Set()}});return {context,isResolved:mockResolved,decide:(id:string)=>actual.decideCapability(id,context)};}};
});
jest.mock('contexts/AuthContext',()=>({useAuth:()=>({user:{id:9,shop_id:7,role:'owner',first_name:'Test'},logout:jest.fn()})}));
jest.mock('contexts/EntitlementsContext',()=>({useEntitlements:()=>({tier:mockTier,hasResolved:true,subscriptionStatus:'active',billingProvider:'shopify'})}));
jest.mock('hooks/useAppTheme',()=>({useAppTheme:()=>({})}));
jest.mock('hooks/usePlanEntitlement',()=>({usePlanEntitlement:()=>({tier:mockTier,can:()=>false})}));
jest.mock('pages/ft2-pages/WmsOperationsPage',()=>({__esModule:true,default:()=>mockOperations()}));
jest.mock('pages/problem-center/useProblemCenterAccess',()=>({useProblemCenterAccess:()=>({canAccess:false})}));
jest.mock('components/UpgradePrompt',()=>({UpgradePrompt:()=>null}));
jest.mock('api/axiosConfig',()=>({axiosInstance:{get:jest.fn().mockResolvedValue({data:{}})}}));
jest.mock('runtime/useModuleHealth',()=>({useModuleHealth:()=>new Map()}));
jest.mock('pages/alerts/useAlerts',()=>({useAlerts:()=>({})}));
jest.mock('hooks/useBillingUsage',()=>({useBillingUsage:()=>({})}));
jest.mock('lifecycle/ShopLifecycleContext',()=>({useShopLifecycle:()=>({phase:'FT2_READY'})}));
jest.mock('components/OpsConsole',()=>({OpsConsoleButton:()=>null}));
jest.mock('components/ShopifyConnectionBadge/ShopifyConnectionBadge',()=>({ShopifyConnectionBadge:()=>null}));
jest.mock('components/ThemeToggle',()=>({ThemeToggle:()=>null}));
jest.mock('ui-component/third-party/SimpleBar',()=>({__esModule:true,default:({children}:any)=><div>{children}</div>}));
jest.mock('runtime/useResolvedNavigation',()=>({useResolvedNavigation:()=>{const {resolveNavigation}=jest.requireActual('runtime/resolveNavigation');return resolveNavigation({entitlements:{modules:new Set(),flags:new Set()},lifecyclePhase:'FT2_READY',userRole:'owner',currentTier:mockTier,commercialResolved:mockResolved});}}));
beforeEach(()=>{mockTier='core';mockResolved=true;mockOperations.mockClear();localStorage.clear();_resetNav();bootstrapNavGroups();});
afterEach(cleanup);
// L1.1 consolidation: WmsFT2Page is mounted only at canonical /warehouse/* (2M.6); legacy /wms links reach it via LegacyWarehouseRedirect, covered with query/hash/state by LifecycleRouteHost.phase-route-authority and warehouse-route-normalization.
function showWarehouse(path:string){return render(<MemoryRouter initialEntries={[path]}><Routes><Route path="/warehouse/*" element={<WmsFT2Page/>}/></Routes></MemoryRouter>);}
test.each(['core','growth','scale'] as const)('%s has Operations navigation without a Free Scan module on either compatible route',async tier=>{
 mockTier=tier;
 for(const path of ['/warehouse','/warehouse/free-scan']){
  const view=showWarehouse(path);expect(await screen.findByText('Operations host')).toBeInTheDocument();expect(screen.queryByText('Free Scan')).toBeNull();
  view.unmount(); // L1.1: owner/admin page tab bar retired (SideNav-only); selected state asserted on SideNav below
 }
 const view=render(<MemoryRouter initialEntries={['/warehouse/free-scan']}><SidenavContent brandName="Test" routes={[]} sidenavState="EXPANDED" isConnected isFt2Ready/></MemoryRouter>);
 expect(screen.queryByText('Free Scan')).toBeNull();expect(screen.getByText('Operations').closest('[role="button"]')).toHaveClass('Mui-selected');view.unmount();
 render(<MemoryRouter initialEntries={['/warehouse/free-scan']}><TopnavbarContent isEditing={false} onEditToggle={jest.fn()} onAddWidget={jest.fn()} onToggleSidenav={jest.fn()}/></MemoryRouter>);
 expect(within(screen.getByLabelText('breadcrumb')).getByText('Operations')).toBeInTheDocument();
});
test('Starter keeps restricted entry and both routes never mount paid operations',async()=>{
 mockTier='starter';for(const path of ['/warehouse','/warehouse/free-scan']){const view=showWarehouse(path);expect(await screen.findByRole('button',{name:'Free Scan'})).toBeInTheDocument();expect(mockOperations).not.toHaveBeenCalled();/* L1.1: page tab-bar weight assertions retired with the duplicate owner bar; breadcrumb below asserts the active destination */view.unmount();}
 render(<MemoryRouter initialEntries={['/warehouse/operations']}><TopnavbarContent isEditing={false} onEditToggle={jest.fn()} onAddWidget={jest.fn()} onToggleSidenav={jest.fn()}/></MemoryRouter>);
 expect(within(screen.getByLabelText('breadcrumb')).getByText('Free Scan')).toBeInTheDocument();
});
test('sidebar consolidation uses canonical allowance and keeps unresolved/Starter discovery',()=>{
 for(const tier of ['starter','core','growth','scale'] as const){mockTier=tier;const context=buildCommercialContext({tier,snapshot:{modules:new Set(),flags:new Set()}});const allowed=decideCapability('warehouse.operations',context).allowed;
  const nav=resolveNavigation({entitlements:{modules:new Set(),flags:new Set()},lifecyclePhase:'FT2_READY',userRole:'owner',currentTier:tier});
  const children=nav.groups.flatMap(g=>g.items).find(i=>i.id==='warehouse')!.children!;expect(children.some(c=>c.id==='wms-free-scan')).toBe(!allowed);
 }
 const pending=resolveNavigation({entitlements:null,lifecyclePhase:'FT2_READY',userRole:'owner',currentTier:'core',commercialResolved:false});expect(pending.groups.flatMap(g=>g.items).find(i=>i.id==='warehouse')!.children!.some(c=>c.id==='wms-free-scan')).toBe(true);
});

function RouteStateProbe(){const location=useLocation();return <output aria-label="Route state">{JSON.stringify({pathname:location.pathname,search:location.search,hash:location.hash,state:location.state})}</output>;}
test('Starter root compatibility preserves query, fragment and route state on its restricted route',async()=>{
 mockTier='starter';render(<MemoryRouter initialEntries={[{pathname:'/warehouse',search:'?returnTo=scan',hash:'#recovery',state:{origin:'warehouse'}}]}><RouteStateProbe/><Routes><Route path="/warehouse/*" element={<WmsFT2Page/>}/></Routes></MemoryRouter>);
 expect(await screen.findByRole('button',{name:'Free Scan'})).toBeInTheDocument();expect(JSON.parse(screen.getByLabelText('Route state').textContent!)).toEqual({pathname:'/warehouse/free-scan',search:'?returnTo=scan',hash:'#recovery',state:{origin:'warehouse'}});expect(mockOperations).not.toHaveBeenCalled();
});
