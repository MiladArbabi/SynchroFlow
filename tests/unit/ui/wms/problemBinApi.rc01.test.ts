import { axiosInstance } from '../../../../apps/frontend/src/api/axiosConfig';
import { resolveProblemBinOutcome, resolveProblemBinSettlementOutcome, previewProblemBinAggregate, identifyProblemBinProduct, quarantineProblemBinUnit, getProblemBinOperationOutcome, registerProblemBinExact, getProblemBinRegistrationOutcome } from '../../../../apps/frontend/src/pages/wms/problemBinApi';
jest.mock('../../../../apps/frontend/src/api/axiosConfig', () => ({ axiosInstance: { post: jest.fn(), get: jest.fn() } }));
test('Free Scan transmits explicit reason and reads the certified outcome route', async () => {
  (axiosInstance.post as jest.Mock).mockResolvedValue({ data: {} });
  (axiosInstance.get as jest.Mock).mockResolvedValue({ data: { status: 'unresolved' } });
  await quarantineProblemBinUnit('LSU-a', 'PROBLEM', 'event', 'damaged');
  expect(axiosInstance.post).toHaveBeenCalledWith('/api/v1/wms/problem-bin/quarantine', { lasyncro_unit_id: 'LSU-a', problem_bin_location: 'PROBLEM', device_event_id: 'event', quarantine_reason: 'damaged' }, expect.objectContaining({ _retry: true, _sessionGeneration: expect.any(Number) }));
  expect(await getProblemBinOperationOutcome('event')).toEqual({ status: 'unresolved' });
  expect(axiosInstance.get).toHaveBeenCalledWith('/api/v1/wms/problem-bin/operations/event/outcome', expect.objectContaining({ _retry: true, _sessionGeneration: expect.any(Number) }));
});

test('I1 exact transport omits classification and never enables interceptor POST replay',async()=>{const body={operation_id:'id',mode:'exact',lasyncro_unit_id:'LSU-a',problem_bin_location:'PB',custody_version:'v1'};await registerProblemBinExact(body);expect(axiosInstance.post).toHaveBeenCalledWith('/api/v1/wms/problem-bin/registrations',body,expect.objectContaining({_retry:true,_sessionGeneration:expect.any(Number)}));await getProblemBinRegistrationOutcome('id');expect(axiosInstance.get).toHaveBeenCalledWith('/api/v1/wms/problem-bin/registrations/id/outcome',expect.objectContaining({_retry:true}));});

test('I2C product identity and counted-source preview are reads with session/no-replay config',async()=>{
 (axiosInstance.get as jest.Mock).mockResolvedValueOnce({data:{status:'found',matches:[{kind:'product',variant_id:'variant',product_name:'Cap',image_url:'/cap.png'}]}});
 expect(await identifyProblemBinProduct('SKU')).toEqual(expect.objectContaining({variant_id:'variant',product_title:'Cap',image_url:'/cap.png'}));
 expect(axiosInstance.get).toHaveBeenCalledWith('/api/v1/wms/scan-info',expect.objectContaining({_retry:true,_sessionGeneration:expect.any(Number),params:{scan:'SKU'}}));
 (axiosInstance.get as jest.Mock).mockResolvedValueOnce({data:{mode:'quantity'}});await previewProblemBinAggregate('SKU','SRC','PB');expect(axiosInstance.get).toHaveBeenCalledWith('/api/v1/wms/problem-bin/registration-preview',expect.objectContaining({_retry:true,params:{mode:'quantity',product_scan:'SKU',source_location:'SRC',problem_bin_location:'PB'}}));
 (axiosInstance.get as jest.Mock).mockResolvedValueOnce({data:{status:'ambiguous',matches:[{kind:'product'}]}});await expect(identifyProblemBinProduct('AMBIGUOUS')).rejects.toThrow('Scan a unique product label.');
});

test('I3C only positive cohort refusal selects explicit read-only cohort preview; writes never replay',async()=>{
 const get=axiosInstance.get as jest.Mock;get.mockClear();const post=axiosInstance.post as jest.Mock;post.mockClear();
 get.mockRejectedValueOnce({response:{status:409,data:{code:'PROBLEM_BIN_AGGREGATE_ONLY'}}}).mockResolvedValueOnce({data:{representation:'whole_cohort'}});
 expect(await previewProblemBinAggregate('SKU','SRC','PB')).toEqual({representation:'whole_cohort'});expect(get).toHaveBeenCalledTimes(2);expect(get.mock.calls[1][1]).toEqual(expect.objectContaining({_retry:true,_sessionGeneration:get.mock.calls[0][1]._sessionGeneration,params:{mode:'quantity',product_scan:'SKU',source_location:'SRC',problem_bin_location:'PB',representation:'whole_cohort'}}));expect(post).not.toHaveBeenCalled();
 get.mockClear();const refused={response:{status:409,data:{code:'FREE_STOW_PROTECTED_CUSTODY'}}};get.mockRejectedValueOnce(refused);await expect(previewProblemBinAggregate('SKU','SRC','PB')).rejects.toBe(refused);expect(get).toHaveBeenCalledTimes(1);
});


test('RC1330 terminal resolution routes all four Problem Bin namespaces without original mutation replay',async()=>{
  jest.clearAllMocks();
  const id='12345678-1234-4234-8234-123456789abc';
  const legacy={
    version:1 as const,shopId:7,userId:9,context:'free_scan' as const,
    body:{
      device_event_id:id,lasyncro_unit_id:'LSU-a',
      problem_bin_location:'PB',quarantine_reason:'routine' as const
    }
  };
  const registration={
    version:2 as const,shopId:7,userId:9,context:'free_scan' as const,
    body:{
      operation_id:id,mode:'exact' as const,lasyncro_unit_id:'LSU-a',
      problem_bin_location:'PB',custody_version:'v1'
    }
  };
  const legacySettlement={
    operation_id:id,problem_task_id:id,action:'release' as const,
    lasyncro_unit_id:'LSU-a',problem_bin_scan:'PB',destination_scan:'DEST'
  };
  const registrationSettlement={
    operation_id:id,registration_id:id,action:'write_off' as const,
    lasyncro_unit_id:'LSU-a',problem_bin_scan:'PB',write_off_reason:'damaged' as const
  };

  (axiosInstance.post as jest.Mock).mockResolvedValue({data:{status:'not_committed'}});

  await resolveProblemBinOutcome(legacy);
  await resolveProblemBinOutcome(registration);
  await resolveProblemBinSettlementOutcome({kind:'legacy',request:legacySettlement});
  await resolveProblemBinSettlementOutcome({kind:'registration',request:registrationSettlement});

  const config=expect.objectContaining({_retry:true,_sessionGeneration:expect.any(Number)});
  const paths=[
    ['operations',legacy.body],
    ['registrations',registration.body],
    ['resolution-operations',legacySettlement],
    ['registration-resolutions',registrationSettlement]
  ];

  paths.forEach(([path,body],i)=>{
    expect(axiosInstance.post).toHaveBeenNthCalledWith(
      i+1,`/api/v1/wms/problem-bin/${path}/${id}/resolve-outcome`,body,config
    );
  });

  expect(axiosInstance.post).toHaveBeenCalledTimes(4);
  expect(axiosInstance.get).not.toHaveBeenCalled();
});
