import {axiosInstance} from '../../api/axiosConfig';
import {getSessionGeneration} from '../../utils/authStore';

import {
 createRecountRecoveryOver,
 type RecountAction,
 type RecountScope,
 type RecountRecovery
} from '../../../../../modules/wms/src/ui/recountPendingRecovery';

/** The computer's Count recovery: the shared one, over this app's client and sign-in. */
export function createRecountRecovery(
 scope:RecountScope,
 generation:ReturnType<typeof getSessionGeneration>,
 isCurrent:()=>boolean,
 canWrite:(action:RecountAction)=>boolean
):RecountRecovery{
 const config={
  _retry:true,
  _sessionGeneration:generation
 } as any;

 return createRecountRecoveryOver(
  scope,generation,
  {
   get:async path=>(await axiosInstance.get(`/api/v1${path}`,config)).data,
   post:async(path,body)=>(await axiosInstance.post(`/api/v1${path}`,body,config)).data
  },
  ()=>isCurrent()&&getSessionGeneration()===generation,
  canWrite
 );
}

export {parseRecountRecorded} from '../../../../../modules/wms/src/ui/recountPendingRecovery';
export type {
 RecountFindingReceipt,RecountRecordedResult,RecountRecovery
} from '../../../../../modules/wms/src/ui/recountPendingRecovery';
