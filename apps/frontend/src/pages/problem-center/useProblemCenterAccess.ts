import { useEffect, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { axiosInstance } from '../../api/axiosConfig';
import { getSessionGeneration } from '../../utils/authStore';
export interface ProblemCenterAccess { enabled: boolean; can_access: boolean; can_resolve: boolean; can_manage_access: boolean }
export function useProblemCenterAccess(active = true) {
 const {user}=useAuth(); const generation=getSessionGeneration();
 const key=`${user?.shop_id}:${user?.id}:${generation}`;
 const [state,setState]=useState<{key:string;value:ProblemCenterAccess}|null>(null);
 useEffect(()=>{
  if(!active || !user?.id || !user?.shop_id)return;
  let mounted=true,sequence=0;
  setState(null);
  const refresh=async()=>{
   const token=++sequence;
   try {const {data}=await axiosInstance.get('/api/v1/wms/problem-center/access',{_retry:true,_sessionGeneration:generation} as any);
    if(mounted && token===sequence && generation===getSessionGeneration() && typeof data?.can_access==='boolean')setState({key,value:data});
   }catch {if(mounted && token===sequence && generation===getSessionGeneration())setState({key,value:{enabled:true,can_access:false,can_resolve:false,can_manage_access:false}});}
  };
  void refresh();const timer=setInterval(refresh,15000);window.addEventListener('focus',refresh);
  return()=>{mounted=false;sequence++;clearInterval(timer);window.removeEventListener('focus',refresh);};
 },[key,active]);
 const value=active && state?.key===key?state.value:null;
 return {resolved:!!value,canAccess:value?.can_access===true,canResolve:value?.can_resolve===true,canManageAccess:value?.can_manage_access===true,enabled:value?.enabled===true};
}
export async function setProblemCenterAccess(userId:number,grant:boolean) {
 const config={_retry:true,_sessionGeneration:getSessionGeneration()} as any;
 return grant?axiosInstance.post(`/api/v1/wms/problem-center/access/${userId}`,{},config):axiosInstance.delete(`/api/v1/wms/problem-center/access/${userId}`,config);
}
