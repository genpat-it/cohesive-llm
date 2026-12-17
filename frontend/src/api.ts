const BASE=(import.meta.env.VITE_API_URL??'').replace(/\/$/,'');
let csrf='';
export function setCsrf(value:string){csrf=value;}
export function endpoint(path:string){return BASE+'/api'+path;}
export async function api<T=any>(path:string,body?:unknown,method=body===undefined?'GET':'POST'):Promise<T>{
 const response=await fetch(endpoint(path),{method,credentials:'include',headers:{...(body===undefined?{}:{'Content-Type':body instanceof File?'application/zip':'application/json'}),...(method==='GET'?{}:{'X-CSRF-Token':csrf})},body:body===undefined?undefined:body instanceof File?body:JSON.stringify(body)});
 if(!response.ok){let message='Request failed';try{message=(await response.json()).error??message;}catch{}throw new Error(message);}
 return response.json();
}
export async function download(projectId:string){const r=await fetch(endpoint(`/projects/${projectId}/export`),{credentials:'include'});if(!r.ok)throw new Error((await r.json()).error);const url=URL.createObjectURL(await r.blob());const a=document.createElement('a');a.href=url;a.download='nextflow-project.zip';a.click();URL.revokeObjectURL(url);}
