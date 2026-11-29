import https from 'node:https';
import tls from 'node:tls';
const MAX=140000;
const pinOK=p=>typeof p==='string'&&/^[A-F0-9]{2}(:[A-F0-9]{2}){31}$/.test(p);
function options(c,ms){
 if(!c?.ca||!c.cert||!c.key||!Number.isSafeInteger(ms)||ms<1||ms>60000)throw Error('invalid consensus TLS or deadline');
 return {ca:c.ca,cert:c.cert,key:c.key,rejectUnauthorized:true,minVersion:'TLSv1.2'};
}
async function read(stream){
 let n=0;const parts=[];
 for await(const b of stream){n+=b.length;if(n>MAX)throw Error('consensus body too large');parts.push(b);}
 return JSON.parse(Buffer.concat(parts).toString('utf8'));
}
const slotOK=s=>typeof s==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(s);
export function createSlotServer({tls:certs,peers,getSlot,timeoutMs=1000}){
 const opts=options(certs,timeoutMs),ids=new Map();
 for(const [id,pin] of Object.entries(peers)){
  if(!id||!pinOK(pin)||ids.has(pin))throw Error('invalid consensus peer');
  ids.set(pin,id);
 }
 if(ids.size<3)throw Error('invalid consensus membership');
 const server=https.createServer({...opts,requestCert:true,headersTimeout:timeoutMs,requestTimeout:timeoutMs},async(req,res)=>{
  const timer=setTimeout(()=>req.socket.destroy(),timeoutMs);
  try{
   const id=ids.get(req.socket.getPeerCertificate().fingerprint256);
   if(!req.socket.authorized||!id)return res.writeHead(403).end();
   if(req.method!=='POST'||req.url!=='/slot')return res.writeHead(404).end();
   const b=await read(req);
   if(!b||!slotOK(b.slot)||!['prepare','accept'].includes(b.method)||!Array.isArray(b.ballot)||b.ballot[1]!==id)return res.writeHead(400).end();
   const slot=await getSlot(b.slot);
   if(!slot)return res.writeHead(404).end();
   const reply=b.method==='prepare'?await slot.prepare(b.ballot,id):await slot.accept(b.ballot,id,b.value);
   res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(reply));
  }catch{if(!res.headersSent&&!res.destroyed)res.writeHead(400).end();else res.destroy();}
  finally{clearTimeout(timer);}
 });
 server.setTimeout(timeoutMs,s=>s.destroy());
 return server;
}
export function createSlotClient({tls:certs,peers,slot,timeoutMs=1000}){
 const opts=options(certs,timeoutMs),targets=new Map(),pins=new Set();
 if(!slotOK(slot))throw Error('invalid slot');
 for(const [id,p] of Object.entries(peers)){
  const u=new URL(p.url);
  if(!id||u.protocol!=='https:'||u.username||u.password||u.pathname!=='/'||u.search||u.hash||!pinOK(p.fingerprint)||pins.has(p.fingerprint))throw Error('invalid consensus target');
  pins.add(p.fingerprint);targets.set(id,{url:new URL('/slot',u),pin:p.fingerprint});
 }
 return async(id,method,proposal,signal)=>{
  const target=targets.get(id);
  if(!target||!['prepare','accept'].includes(method))throw Error('invalid consensus RPC');
  const body=Buffer.from(JSON.stringify({slot,method,ballot:proposal.ballot,value:proposal.value}));
  if(body.length>MAX)throw Error('consensus body too large');
  return new Promise((resolve,reject)=>{
   const req=https.request(target.url,{...opts,agent:false,method:'POST',signal,headers:{'content-type':'application/json','content-length':body.length},checkServerIdentity(host,cert){
    return tls.checkServerIdentity(host,cert)||(cert.fingerprint256!==target.pin?Error('consensus peer pin mismatch'):undefined);
   }},async res=>{
    try{if(res.statusCode!==200)throw Error('consensus HTTP '+res.statusCode);resolve(await read(res));}
    catch(e){res.destroy();reject(e);}
   });
   const timer=setTimeout(()=>req.destroy(Error('consensus deadline exceeded')),timeoutMs);
   req.on('error',reject);req.on('close',()=>clearTimeout(timer));req.end(body);
  });
 };
}
