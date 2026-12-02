import { resolveFreeStowOutcome, previewFreeStow, placeFreeStow, getFreeStowOutcome } from '../../../../apps/frontend/src/pages/wms/freeStowApi';
import { axiosInstance } from '../../../../apps/frontend/src/api/axiosConfig';
jest.mock('../../../../apps/frontend/src/api/axiosConfig', () => ({ axiosInstance: { get: jest.fn(), post: jest.fn() } }));
jest.mock('utils/authStore', () => ({ getSessionGeneration: () => 42 }));
test('uses dedicated GET preview/outcome and immutable no-refresh-replay placement envelope', async () => {
  (axiosInstance.get as jest.Mock).mockResolvedValue({ data: { enabled: false } });
  (axiosInstance.post as jest.Mock).mockResolvedValue({ data: {} });
  const body = Object.freeze({ operation_id: '12345678-1234-4234-8234-123456789abc', source_scan: 'A', destination_scan: 'B', lasyncro_unit_id: 'LSU-a', custody_version: 'v1' });
  await previewFreeStow({ source_scan: 'A' }); await placeFreeStow(body); await getFreeStowOutcome(body.operation_id);
  expect(axiosInstance.get).toHaveBeenNthCalledWith(1, '/api/v1/wms/free-stow/preview', expect.objectContaining({ params: { source_scan: 'A' }, _retry: true, _sessionGeneration: 42 }));
  expect(axiosInstance.post).toHaveBeenCalledWith('/api/v1/wms/free-stow/placements', body, expect.objectContaining({ _retry: true, _sessionGeneration: 42 }));
  expect(axiosInstance.get).toHaveBeenNthCalledWith(2, `/api/v1/wms/free-stow/operations/${body.operation_id}/outcome`, expect.objectContaining({ _retry: true, _sessionGeneration: 42 }));
});

test('RC02B quantity product preview and immutable discriminated body use only existing endpoints',async()=>{
 jest.clearAllMocks();(axiosInstance.get as jest.Mock).mockResolvedValue({data:{}});(axiosInstance.post as jest.Mock).mockResolvedValue({data:{}});
 const q={operation_id:'22345678-1234-4234-8234-123456789abc',mode:'quantity' as const,representation:'whole_cohort' as const,source_scan:'A',destination_scan:'B',product_scan:'LSP-x',variant_id:'11111111-1111-4111-8111-111111111111',quantity:2,custody_version:'a'.repeat(64)};
 await previewFreeStow({source_scan:'A',destination_scan:'B',product_scan:'LSP-x'});await placeFreeStow(Object.freeze(q));
 expect(axiosInstance.get).toHaveBeenCalledWith('/api/v1/wms/free-stow/preview',expect.objectContaining({params:{source_scan:'A',destination_scan:'B',product_scan:'LSP-x'},_retry:true}));
 expect(axiosInstance.post).toHaveBeenCalledWith('/api/v1/wms/free-stow/placements',q,expect.objectContaining({_retry:true,_sessionGeneration:42}));
});


test('RC1330 terminal resolution uses dedicated movement endpoint without auth replay',async()=>{
  jest.clearAllMocks();
  const body={
    operation_id:'12345678-1234-4234-8234-123456789abc',
    source_scan:'A',destination_scan:'B',
    lasyncro_unit_id:'LSU-a',custody_version:'v1'
  };
  (axiosInstance.post as jest.Mock).mockResolvedValue({data:{status:'not_committed'}});
  await expect(resolveFreeStowOutcome(body)).resolves.toEqual({status:'not_committed'});
  expect(axiosInstance.post).toHaveBeenCalledTimes(1);
  expect(axiosInstance.post).toHaveBeenCalledWith(
    `/api/v1/wms/free-stow/operations/${body.operation_id}/resolve-outcome`,
    body,expect.objectContaining({_retry:true,_sessionGeneration:42})
  );
  expect(axiosInstance.get).not.toHaveBeenCalled();
});
