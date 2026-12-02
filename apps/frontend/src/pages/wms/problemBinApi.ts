import type { PhysicalPresenceAdapter } from '../../../../../modules/wms/src/ui/components/ProblemBinPresenceFlow';
import { physicalPresenceStorageKey, readPendingPhysicalPresence } from '../../../../../modules/wms/src/ui/problemBinPresencePending';
import type { AxiosRequestConfig } from 'axios';
import { getSessionGeneration } from 'utils/authStore';
import type { ProblemBinReason } from '@lasyncro/wms';
import { axiosInstance } from 'api/axiosConfig';

/**
 * SF-PROBLEM-BIN Phase A — Problem Bin quarantine HTTP adapters.
 * Server-gated (PROBLEM_BIN_QUARANTINE_ENABLED); the server refuses every call
 * while disabled. Free Scan keeps every uncertain operation fenced; its
 * certified outcome read remains available when new writes are disabled.
 *
 * Kept out of WmsOperationsPage: that page must not own Problem Bin location
 * settings (GH-1217 contract). `problem_bin_location` here is only the scanned
 * bin of one quarantine request, never the legacy shop setting.
 */
export async function resolveProblemBin(scan: string) {
  const { data } = await axiosInstance.get('/api/v1/wms/problem-bin/resolve', { params: { scan } });
  return data;
}

// The shared interceptor understands these existing fields. Do not refresh and
// replay a Free Scan request, and refuse dispatch after an auth-session switch.
const recoveryRequestConfig = (): AxiosRequestConfig & { _retry: boolean; _sessionGeneration: number } => ({
  _retry: true, _sessionGeneration: getSessionGeneration(),
});

/** Free Scan: no operational task. */
export async function quarantineProblemBinUnit(lsu: string, bin: string, eventId: string, reason: ProblemBinReason) {
  const { data } = await axiosInstance.post('/api/v1/wms/problem-bin/quarantine', {
    lasyncro_unit_id: lsu, problem_bin_location: bin, device_event_id: eventId, quarantine_reason: reason,
  }, recoveryRequestConfig());
  return data;
}

/** Stow adapter: task exception accounting on the server. */
export async function quarantineStowUnit(taskId: string, lsu: string, bin: string, eventId: string) {
  const { data } = await axiosInstance.post(`/api/v1/wms/stow-tasks/${taskId}/quarantine`, {
    lasyncro_unit_id: lsu, problem_bin_location: bin, device_event_id: eventId,
  });
  return data;
}

/** Certified read-only recovery; absence is unresolved, never permission to resend. */
export async function getProblemBinOperationOutcome(eventId: string): Promise<unknown> {
  const { data } = await axiosInstance.get(`/api/v1/wms/problem-bin/operations/${encodeURIComponent(eventId)}/outcome`, recoveryRequestConfig());
  return data;
}

export async function previewProblemBinRegistration(lsu: string, bin: string) {
 const {data}=await axiosInstance.get('/api/v1/wms/problem-bin/registration-preview',{...recoveryRequestConfig(),params:{lasyncro_unit_id:lsu,problem_bin_location:bin}});return data;
}
export async function registerProblemBinExact(body: unknown) {
 const {data}=await axiosInstance.post('/api/v1/wms/problem-bin/registrations',body,recoveryRequestConfig());return data;
}
export async function getProblemBinRegistrationOutcome(id: string): Promise<unknown> {
 const {data}=await axiosInstance.get(`/api/v1/wms/problem-bin/registrations/${encodeURIComponent(id)}/outcome`,recoveryRequestConfig());return data;
}

/** Minimal receipt-only transport also used outside Problem Center after revocation. */
export async function getProblemBinSettlementOutcome(p: {kind:'legacy'|'registration';request:{operation_id:string}}): Promise<unknown> {
 const kind=p.kind==='legacy'?'resolution-operations':'registration-resolutions';
 const {data}=await axiosInstance.get(`/api/v1/wms/problem-bin/${kind}/${encodeURIComponent(p.request.operation_id)}/outcome`,recoveryRequestConfig());return data;
}

export async function previewProblemBinAggregate(product:string,source:string,bin:string) {
 const params={mode:'quantity',product_scan:product,source_location:source,problem_bin_location:bin},config=recoveryRequestConfig();
 try {const {data}=await axiosInstance.get('/api/v1/wms/problem-bin/registration-preview',{...config,params});return data;}
 catch(error:unknown){
  const refused=error as {response?:{status?:number;data?:{code?:string}}};
  if(refused.response?.status!==409||refused.response.data?.code!=='PROBLEM_BIN_AGGREGATE_ONLY')throw error;
  // Positive server cohort proof is requested explicitly. Never retry a write.
  const {data}=await axiosInstance.get('/api/v1/wms/problem-bin/registration-preview',{...config,params:{...params,representation:'whole_cohort'}});return data;
 }
}
/** Identity only; stock/source admission is exclusively the registration preview. */
export async function identifyProblemBinProduct(scan:string) {
 const {data}=await axiosInstance.get('/api/v1/wms/scan-info',{...recoveryRequestConfig(),params:{scan}});
 if(data.status!=='found'||data.matches?.length!==1||data.matches[0].kind!=='product')throw new Error('Scan a unique product label.');
 const p=data.matches[0];return {variant_id:p.variant_id,product_title:p.product_name??undefined,variant_title:p.variant??undefined,image_url:p.image_url??undefined,sku:p.sku??undefined};
}


export async function resolveProblemBinOutcome(
  p: import('../../../../../modules/wms/src/ui/problemBinPendingRecovery').PendingProblemBinOperation
): Promise<unknown> {
  const path = p.version === 2
    ? `registrations/${encodeURIComponent(p.body.operation_id)}`
    : `operations/${encodeURIComponent(p.body.device_event_id)}`;

  const { data } = await axiosInstance.post(
    `/api/v1/wms/problem-bin/${path}/resolve-outcome`,
    p.body, recoveryRequestConfig()
  );
  return data;
}


export async function resolveProblemBinSettlementOutcome(
  p: Pick<import('../../../../../modules/problem-center/src/ui/problemBinResolutionRecovery').PendingSettlement,'kind'|'request'>
):Promise<unknown> {
  const kind=p.kind==='legacy'?'resolution-operations':'registration-resolutions';
  const {data}=await axiosInstance.post(
    `/api/v1/wms/problem-bin/${kind}/${encodeURIComponent(p.request.operation_id)}/resolve-outcome`,
    p.request,recoveryRequestConfig()
  );
  return data;
}

export function createPhysicalPresenceAdapter(
  scope: string, generation: number, current: () => boolean,
): PhysicalPresenceAdapter {
  const endpoint = '/api/v1/wms/problem-bin/physical-presence';
  const config = { ...recoveryRequestConfig(), _sessionGeneration: generation };
  function assertCurrent() {
    if (!current()) throw new Error('Account changed. Reopen Problem Bin.');
  }
  return {
    scope,
    session: `${scope}:${generation}`,
    async verifyBin(bin) {
      assertCurrent();
      const { data } = await axiosInstance.get(endpoint, { ...config, params: { bin } });
      assertCurrent();
      return data;
    },
    async inspectUnit(unit) {
      assertCurrent();
      const { data } = await axiosInstance.get(endpoint, { ...config, params: { unit } });
      assertCurrent();
      return data;
    },
    async submit(operation) {
      assertCurrent();
      const { data } = await axiosInstance.post(endpoint, operation, config);
      assertCurrent();
      return data;
    },
  };
}

/** On reduced warehouse access, recover only a recorded receipt. An absent
 * receipt stays pending until the original operation can be safely replayed. */
export async function recoverRecordedPhysicalPresence(
  scope: string, generation: number, current: () => boolean,
) {
  const key = physicalPresenceStorageKey(scope);
  if (!navigator.locks?.request) throw new Error('Scan recovery is unavailable.');
  return navigator.locks.request(key, { ifAvailable: true }, async lock => {
    const pending = readPendingPhysicalPresence(key);
    if (!lock || !pending || !current()) throw new Error('Pending scan could not be confirmed.');
    const { data } = await axiosInstance.get(
      `/api/v1/wms/problem-bin/physical-presence/${encodeURIComponent(pending.operation_id)}/outcome`,
      { ...recoveryRequestConfig(), _sessionGeneration: generation },
    );
    if (!current() || data?.status !== 'recorded' ||
        data.result?.operation_id !== pending.operation_id || data.result?.action !== pending.action ||
        Object.keys(data.request ?? {}).length !== Object.keys(pending).length ||
        !Object.entries(pending).every(([field, value]) => data.request?.[field] === value) ||
        JSON.stringify(readPendingPhysicalPresence(key)) !== JSON.stringify(pending)) {
      throw new Error('Pending scan could not be confirmed.');
    }
    localStorage.removeItem(key);
    return { status: 'recorded' as const, pending };
  });
}
