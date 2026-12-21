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
async function start() { fireEvent.click((await screen.findAllByRole('button',{name:'Download for review'}))[0]); await waitFor(()=>expect(signal).toBeDefined()); }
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
  await screen.findAllByRole('button', { name: 'Download for review' });
  expect(screen.getAllByText('Ready for review')).toHaveLength(2);
  expect(screen.getAllByText(/^Review copy only\. Contact support before sharing\./)).toHaveLength(2);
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


async function startExpiredRetry() {
  const original = mockGet.getMockImplementation()!;
  mockGet.mockImplementation((url: string, config: unknown) =>
    url.endsWith('/privacy-requests')
      ? Promise.resolve({ data: { requests: rows.map(row => ({
          ...row, review_available_until: '2020-01-01T00:00:00Z'
        })) } })
      : original(url, config)
  );

  let rejectRetry!: (reason: unknown) => void;
  let resolveRetry!: (value: unknown) => void;
  mockPost.mockImplementation(() => new Promise((resolve, reject) => {
    resolveRetry = resolve;
    rejectRetry = reject;
  }));

  const v = view();
  fireEvent.click((await screen.findAllByRole('button', { name: 'Request help' }))[0]);
  await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
  return { v, rejectRetry, resolveRetry };
}

test('uninterrupted retry failure displays actionable feedback', async () => {
  const { rejectRetry } = await startExpiredRetry();
  await act(async () => rejectRetry(new Error('unavailable')));
  expect(await screen.findByText('Could not confirm your request. Check its status.')).toBeInTheDocument();
});

test('invalidated retry cannot publish stale feedback after role changes', async () => {
  const { v, rejectRetry } = await startExpiredRetry();
  v.change(1, 'admin');
  v.change(1, 'owner');
  await act(async () => rejectRetry(new Error('late')));
  expect(screen.queryByText('Could not confirm your request. Check its status.')).not.toBeInTheDocument();
});


function privacyListCalls() {
  return mockGet.mock.calls.filter(([url]) =>
    String(url).endsWith('/privacy-requests')
  ).length;
}

test('uninterrupted retry success refreshes request status', async () => {
  const { resolveRetry } = await startExpiredRetry();
  const before = privacyListCalls();
  await act(async () => resolveRetry({ data: {} }));
  await waitFor(() => expect(privacyListCalls()).toBe(before + 1));
});

test('invalidated retry success cannot trigger a stale refetch', async () => {
  const { resolveRetry } = await startExpiredRetry();
  act(() => { advanceSessionGeneration(); });
  const before = privacyListCalls();
  await act(async () => resolveRetry({ data: {} }));
  expect(privacyListCalls()).toBe(before);
});
