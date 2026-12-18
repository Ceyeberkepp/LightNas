import {readFile} from 'node:fs/promises';
import {supportRequestAuthorization} from './license.mjs';

const fail=(status,message)=>Object.assign(Error(message),{status});
export const SUPPORT_GUIDES=Object.freeze([
 ['KB-003-slow-ui','Slow dashboard','Diagnose a slow or unresponsive interface.'],
 ['KB-004-novnc-slow','VM console problems','Troubleshoot noVNC responsiveness.'],
 ['KB-005-windows-vm-performance','Windows VM performance','Check guest drivers and VM settings.'],
 ['KB-006-storage-not-visible','Storage not visible','Check drives and storage inventory.'],
 ['KB-007-app-store-empty','App Store problems','Troubleshoot missing applications.'],
 ['KB-008-container-network','Container connectivity','Check container networking.'],
 ['KB-009-service-startup','Service startup failure','Investigate the appliance services.'],
 ['KB-010-backups','Backup and restore','Check backup configuration.'],
 ['KB-011-files-upload-performance','File transfers','Diagnose slow uploads.'],
 ['KB-012-support-data','Collect diagnostic information','Review and redact sensitive details before sharing.']
].map(([id,title,description])=>Object.freeze({id,title,description})));

export async function supportGuide(id) {
 if(!SUPPORT_GUIDES.some(g=>g.id===id))throw fail(404,'Support guide not found.');
 const content=await readFile(new URL('../docs/kb/lightnas/'+id+'.md',import.meta.url),'utf8');
 return {id,content};
}
export function supportEndpoint(config=process.env.LIGHTNAS_LICENSE_SERVER_URL) {
 let url;
 try{url=new URL(config);}catch{return null;}
 if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||
    url.pathname!=='/api/v1/license/verify')return null;
 return new URL('/api/v1/support/tickets',url).href;
}
function ticketInput(input) {
 const subject=typeof input?.subject==='string'?input.subject.trim():'';
 const description=typeof input?.description==='string'?input.description.trim():'';
 const severity=input?.severity;
 if(!subject||Buffer.byteLength(subject)>200||!description||Buffer.byteLength(description)>10000||
    !Number.isInteger(severity)||severity<1||severity>10||
    (input.allowAi!==undefined&&typeof input.allowAi!=='boolean'))
   throw fail(400,'Enter a subject, description and severity from 1 to 10.');
 return {subject,description,severity,allowAi:input.allowAi===true};
}
async function boundedJson(response) {
 const reader=response.body?.getReader();
 if(!reader)throw Error('No response');
 const chunks=[];let size=0;
 try{
  while(true){
   const {done,value}=await reader.read();if(done)break;
   size+=value.byteLength;if(size>4*1024*1024)throw Error('Response too large');
   chunks.push(Buffer.from(value));
  }
  return JSON.parse(Buffer.concat(chunks,size).toString('utf8'));
 }finally{void reader.cancel().catch(()=>{});reader.releaseLock();}
}
export async function supportTickets({instanceId,input,fetchImpl=fetch,authorize=supportRequestAuthorization,endpoint=supportEndpoint()}){
 if(!endpoint)throw fail(409,'Control Center support endpoint is not configured.');
 const body=input===undefined?undefined:ticketInput(input);
 const authorization=await authorize({instanceId});
 // Keep the injected legacy authorization contract for callers/tests.
 const {credential,proofHeaders={}}=typeof authorization==='string'?{credential:authorization}:authorization;
 let response;
 try{
  response=await fetchImpl(endpoint,{method:body?'POST':'GET',redirect:'error',
   signal:AbortSignal.timeout(15000),headers:{...proofHeaders,Accept:'application/json',Authorization:'Bearer '+credential,
   ...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 }catch{throw fail(502,'Unable to reach LightNAS Control Center.');}
 if(!response.ok){
  void response.body?.cancel().catch(()=>{});
  if([401,403].includes(response.status))throw fail(403,'Control Center rejected the support entitlement. Verify the license again.');
  throw fail(502,'Control Center could not process the support request.');
 }
 try{
  const result=await boundedJson(response);
  const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
  if(body){
   if(!uuid(result?.id))throw Error('Invalid ticket ID');
   return {id:result.id};
  }
  if(!Array.isArray(result)||result.length>100)throw Error('Invalid tickets');
  return {tickets:result.map(t=>{
   if(!uuid(t.id)||typeof t.subject!=='string'||typeof t.status!=='string'||!Number.isInteger(t.reported_severity))throw Error('Invalid ticket');
   return {id:t.id,subject:t.subject.slice(0,200),status:t.status.slice(0,80),severity:t.reported_severity,createdAt:typeof t.created_at==='string'?t.created_at.slice(0,64):null};
  })};
 }catch{throw fail(502,'Control Center returned an invalid support response.');}
}
