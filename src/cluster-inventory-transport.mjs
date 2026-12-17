import {createHash} from 'node:crypto';
import {createServer} from 'node:https';
import {TLSSocket} from 'node:tls';

const MAX_REPORT=1024*1024;
const challengePath='/internal/v1/inventory/challenge';
const reportPath=/^\/internal\/v1\/inventory\/reports\/([A-Za-z0-9_-]{43})$/;
const nodeId=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
const header=(req,name)=>req.headersDistinct[name]?.length===1?req.headersDistinct[name][0]:undefined;
const signature=value=>{
  if(typeof value!=='string'||!/^[A-Za-z0-9_-]{86}$/.test(value))return null;
  const bytes=Buffer.from(value,'base64url');
  return bytes.length===64&&bytes.toString('base64url')===value?bytes:null;
};
function answer(res,status,value){
  res.writeHead(status,{'Cache-Control':'no-store','Content-Type':'application/json','Connection':'close'});
  res.end(value===undefined?'':JSON.stringify(value));
}

// Dedicated listener, never attach to the browser or management server.
// The authority supplies current, active certificate pins from locally
// approved enrollments. Changes to a pin must also advance its generation.
export function createClusterInventoryTransport({tls,registry,lookupPeer,allowed}){
  if(!tls?.cert||!tls.key||!tls.ca||typeof lookupPeer!=='function'||
    typeof allowed!=='function'||typeof registry?.issue!=='function'||typeof registry?.submit!=='function')
    throw new TypeError('Inventory TLS, registry and trusted authorization are required.');
  const server=createServer({cert:tls.cert,key:tls.key,ca:tls.ca,
    requestCert:true,rejectUnauthorized:true,minVersion:'TLSv1.2',maxHeaderSize:8192,
    headersTimeout:5000,requestTimeout:10000,connectionsCheckingInterval:1000},async(req,res)=>{
    try{
      const match=reportPath.exec(req.url);
      if(req.method!=='POST'||(req.url!==challengePath&&!match))
        return answer(res,404);
      if(!(req.socket instanceof TLSSocket)||req.socket.authorized!==true)return answer(res,403);
      const cert=req.socket.getPeerCertificate();
      if(!Buffer.isBuffer(cert?.raw))return answer(res,403);
      const fingerprint=createHash('sha256').update(cert.raw).digest('hex');
      const peer=async()=>{
        if(await allowed()!==true)return null;
        const row=await lookupPeer(fingerprint);
        return row?.active===true&&row.fingerprint===fingerprint&&nodeId(row.nodeId)&&
          Number.isSafeInteger(row.generation)&&row.generation>0?
          {nodeId:row.nodeId,generation:row.generation}:null;
      };
      const identity=await peer();
      if(!identity)return answer(res,403);
      const contentLength=header(req,'content-length');
      if(req.headers['transfer-encoding']!==undefined||req.headers['content-encoding']!==undefined||
        typeof contentLength!=='string'|| !/^(?:0|[1-9]\d{0,6})$/.test(contentLength))
        return answer(res,400);
      const length=Number(contentLength);
      if(!match){
        if(length!==0)return answer(res,400);
        const challenge=await registry.issue(identity.nodeId);
        return challenge?answer(res,201,challenge):answer(res,403);
      }
      if(length>MAX_REPORT)return answer(res,413);
      if(length===0||header(req,'content-type')!=='application/octet-stream')return answer(res,400);
      const proof=signature(header(req,'x-lightnas-inventory-signature'));
      if(!proof)return answer(res,400);
      const chunks=[];let received=0;
      for await(const chunk of req){
        received+=chunk.length;
        if(received>length)return answer(res,400);
        chunks.push(chunk);
      }
      if(!req.complete||received!==length)return answer(res,400);
      const current=await peer();
      if(!current||current.nodeId!==identity.nodeId||current.generation!==identity.generation)
        return answer(res,403);
      const ok=await registry.submit(match[1],{payload:Buffer.concat(chunks,length),signature:proof},identity);
      return answer(res,ok?204:409);
    }catch{
      if(!res.headersSent&&!res.destroyed)answer(res,503);
    }
  });
  server.setTimeout(10000,socket=>socket.destroy());
  server.maxRequestsPerSocket=1;
  return server;
}
