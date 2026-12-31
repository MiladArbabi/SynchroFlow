import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ShopifyConnectionsSettings from 'pages/ft2-pages/ShopifyConnectionsSettings';
import { AuthContext } from 'contexts/AuthContext';
import { advanceSessionGeneration } from 'utils/authStore';

const mockGet = jest.fn();
const mockPost = jest.fn();
jest.mock('api/axiosConfig', () => ({ axiosInstance: {
  get: (...args: unknown[]) => mockGet(...args), post: (...args: unknown[]) => mockPost(...args),
}}));
const ids = Array.from({length:5}, (_, i) => `${i+1}`.repeat(8) + '-1111-4111-8111-111111111111');
const rows = ids.map(id => ({ id, topic:'customers/data_request', status:'REVIEW_REQUIRED', attempt_count:1,
  error_code:null, review_available_until:'2099-01-01T00:00:00Z', review_downloaded_at:null,
  created_at:'2026-01-01T00:00:00Z', updated_at:'2026-01-01T00:00:00Z' }));
const user = (shop=1, role='owner') => ({ id:1, shop_id:shop, role, email:'fixture@example.invalid' });
let resolveDownload: (value: unknown) => void;
let rejectDownload: (reason: unknown) => void;
let signal: AbortSignal;
let click: jest.SpyInstance;
let createUrl: jest.Mock;

beforeEach(() => {
  mockGet.mockReset(); mockPost.mockReset();
  createUrl = jest.fn(()=>'blob:fixture');
  Object.defineProperty(URL, 'createObjectURL', { configurable:true, value:createUrl });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable:true, value:jest.fn() });
  click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  mockGet.mockImplementation((url: string, config?: {signal?: AbortSignal}) => {
    if (url.endsWith('/review-export')) { signal=config!.signal!; return new Promise((resolve,reject) => {resolveDownload=resolve; rejectDownload=reject;}); }
    if (url.endsWith('/privacy-requests')) return Promise.resolve({ data:{requests:rows} });
    if (url.endsWith('/capabilities')) return Promise.resolve({ data:{canManageConnection:true} });
    return Promise.resolve({ data:{integrationId:null,status:'NOT_FOUND',connectionState:'NOT_INSTALLED',shopDomain:null,recoveryRequestOutstanding:false,lastSyncedAt:null,lastError:null} });
  });
});
afterEach(() => {click.mockRestore();});
function view(shop=1,role='owner',path='/settings/connections?connection=shopify&tab=privacy') {
  const client = new QueryClient({defaultOptions:{queries:{retry:false}}});
  const tree = (s:number,r:string) => <AuthContext.Provider value={{isLoggedIn:true,isLoading:false,user:user(s,r),accessToken:'token',login:jest.fn(),logout:jest.fn(),setAccessToken:jest.fn()} as any}>
    <MemoryRouter initialEntries={[path]}><QueryClientProvider client={client}><ShopifyConnectionsSettings /></QueryClientProvider></MemoryRouter>
  </AuthContext.Provider>;
  const result=render(tree(shop,role));
  return {...result,change:(s:number,r:string)=>result.rerender(tree(s,r))};
}
async function start() { fireEvent.click((await screen.findAllByRole('button',{name:'Download data'}))[0]); await waitFor(()=>expect(signal).toBeDefined()); }
async function resolve() {await act(async()=>resolveDownload({data:new Blob(['{"complete":false}'])}));}

test('unmount aborts and invalidates a delayed response',async()=>{const v=view();await start();v.unmount();expect(signal.aborted).toBe(true);await resolve();expect(createUrl).not.toHaveBeenCalled();expect(click).not.toHaveBeenCalled();});
test('session generation change prevents late publication after logout',async()=>{view();await start();act(()=>{advanceSessionGeneration();});await resolve();expect(createUrl).not.toHaveBeenCalled();expect(click).not.toHaveBeenCalled();});
test('shop A to B to A cannot revive a delayed response',async()=>{const v=view();await start();v.change(2,'owner');v.change(1,'owner');await resolve();expect(createUrl).not.toHaveBeenCalled();expect(click).not.toHaveBeenCalled();});
test('observed owner role revocation aborts and prevents late publication',async()=>{const v=view();await start();v.change(1,'admin');expect(signal.aborted).toBe(true);await resolve();expect(createUrl).not.toHaveBeenCalled();expect(click).not.toHaveBeenCalled();});
test('rejected invalidated request does not show a stale error',async()=>{const v=view();await start();v.change(1,'admin');v.change(1,'owner');await act(async()=>rejectDownload(new Error('late')));expect(screen.queryByText('Could not download. Please try again.')).not.toBeInTheDocument();});
test('uninterrupted download publishes the review file',async()=>{view();await start();await resolve();expect(createUrl).toHaveBeenCalledTimes(1);expect(click).toHaveBeenCalledTimes(1);});
test('requests are bounded and notification deep links reveal later requests',async()=>{view(1,'owner',`/settings/connections?connection=shopify&tab=privacy&request=${ids[4]}`);await screen.findByRole('group',{name:`Privacy request ${ids[4]}`});expect(screen.getAllByRole('group',{name:/Privacy request /}).length).toBeLessThanOrEqual(2);});
test('all requests are reachable by pagination',async()=>{view();await screen.findByRole('group',{name:`Privacy request ${ids[0]}`});expect(screen.queryByRole('group',{name:`Privacy request ${ids[4]}`})).not.toBeInTheDocument();fireEvent.click(screen.getByRole('button',{name:'Go to page 3'}));expect(await screen.findByRole('group',{name:`Privacy request ${ids[4]}`})).toBeInTheDocument();});

test('loading privacy requests presents the loading state',async()=>{
  const original=mockGet.getMockImplementation()!;
  mockGet.mockImplementation((url:string,config:unknown)=>url.endsWith('/privacy-requests') ? new Promise(()=>{}) : original(url,config));
  view();expect(await screen.findByText('Loading requests…')).toBeInTheDocument();
});
test('privacy list failure presents retry guidance',async()=>{
  const original=mockGet.getMockImplementation()!;
  mockGet.mockImplementation((url:string,config:unknown)=>url.endsWith('/privacy-requests') ? Promise.reject(new Error('unavailable')) : original(url,config));
  view();expect(await screen.findByText("Couldn't load requests.")).toBeInTheDocument();
});


test('merchant-facing privacy copy is concise and truthful', async () => {
  view();
  await screen.findAllByRole('button', { name: 'Download data' });
  expect(screen.getAllByText('Ready to download')).toHaveLength(2);
  expect(screen.getAllByText('Download the data, then confirm you received it.')).toHaveLength(2);
  expect(screen.queryByRole('button', { name: 'Confirm receipt' })).not.toBeInTheDocument();
  expect(screen.queryByText(ids[0])).not.toBeInTheDocument();
  expect(screen.queryByText(ids[1])).not.toBeInTheDocument();
  expect(screen.queryByText('customers/data_request')).not.toBeInTheDocument();
});


test('ordinary download failure displays actionable feedback', async () => {
  view();
  await start();
  await act(async () => rejectDownload(new Error('unavailable')));
  expect(await screen.findByText('Could not download. Please try again.')).toBeInTheDocument();
  expect(createUrl).not.toHaveBeenCalled();
  expect(click).not.toHaveBeenCalled();
});

test('deep-linked download failure displays actionable feedback', async () => {
  view(1, 'owner', `/settings/connections?connection=shopify&tab=privacy&request=${ids[0]}`);
  await start();
  await act(async () => rejectDownload(new Error('unavailable')));
  expect(await screen.findByText('Could not download. Please try again.')).toBeInTheDocument();
});

const sha = 'c'.repeat(64);
const listing = (requests: unknown[]) => {
  const original = mockGet.getMockImplementation()!;
  mockGet.mockImplementation((url: string, config: unknown) => url.endsWith('/privacy-requests')
    ? Promise.resolve({ data: { requests } }) : original(url, config));
};

test('a downloaded request asks for receipt of that file and moves to history when complete', async () => {
  const downloaded = { ...rows[0], review_downloaded_at: '2026-01-02T00:00:00Z', export_sha256: sha, receipt_confirmed_at: null };
  listing([downloaded]);
  mockPost.mockImplementation(() => { listing([{ ...downloaded, status: 'COMPLETED', receipt_confirmed_at: '2026-01-02T00:00:00Z' }]);
    return Promise.resolve({ data: { status: 'COMPLETED' } }); });
  view();
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm receipt' }));
  await waitFor(() => expect(mockPost).toHaveBeenCalledWith(
    `/api/v1/settings/shop/privacy-requests/${ids[0]}/confirm-receipt`, { exportSha256: sha }));
  expect(await screen.findByText('History')).toBeInTheDocument();
  expect(screen.getByText('Completed')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Confirm receipt' })).not.toBeInTheDocument();
});

test('a changed export asks for a new download', async () => {
  listing([{ ...rows[0], review_downloaded_at: '2026-01-02T00:00:00Z', export_sha256: sha, receipt_confirmed_at: null }]);
  mockPost.mockRejectedValue({ response: { status: 409, data: { error: 'EXPORT_CHANGED' } } });
  view();
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm receipt' }));
  expect(await screen.findByText('The data has changed. Download it again.')).toBeInTheDocument();
});

test('a confirmed exception stays with support without another merchant step', async () => {
  listing([{ ...rows[0], status: 'ESCALATED', error_code: 'EXTERNAL_ERASURE_OUTSTANDING', review_downloaded_at: '2026-01-02T00:00:00Z',
    export_sha256: sha, receipt_confirmed_at: '2026-01-02T00:00:00Z' }]);
  view();
  expect(await screen.findByText('With LaSyncro support')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Confirm receipt' })).not.toBeInTheDocument();
});
