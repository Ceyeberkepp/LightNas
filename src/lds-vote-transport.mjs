import https from 'node:https';
import tls from 'node:tls';
const fingerprint = x => typeof x === 'string' && /^[A-F0-9]{2}(:[A-F0-9]{2}){31}$/.test(x);
const credentials = x => {
  if (!x?.ca || !x.cert || !x.key) throw Error('mutual TLS required');
  return {ca:x.ca,cert:x.cert,key:x.key,rejectUnauthorized:true,minVersion:'TLSv1.2'};
};
const timeout = n => {
  if (!Number.isSafeInteger(n) || n < 1 || n > 60000) throw Error('invalid deadline');
  return n;
};
async function json(stream) {
  let size=0; const parts=[];
  for await (const b of stream) {
    size+=b.length;
    if(size>4096) throw Error('vote body too large');
    parts.push(b);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}
// Separate election endpoint; certificate identity, not the JSON body, selects the candidate.
export function createVoteServer({tls:certs, peers, state, getLog, timeoutMs=1000}) {
  const ms=timeout(timeoutMs), identities=new Map();
  for(const [id,fp] of Object.entries(peers)) {
    if(!id || !fingerprint(fp) || identities.has(fp)) throw Error('invalid peer identity');
    identities.set(fp,id);
  }
  if(!identities.size) throw Error('empty peer membership');
  const server=https.createServer({...credentials(certs),requestCert:true,headersTimeout:ms,requestTimeout:ms},async(req,res)=>{
    const timer=setTimeout(()=>req.socket.destroy(),ms);
    try {
      const id=identities.get(req.socket.getPeerCertificate().fingerprint256);
      if(!req.socket.authorized || !id) return res.writeHead(403).end();
      if(req.method!=='POST' || req.url!=='/vote') return res.writeHead(404).end();
      const vote=await json(req);
      if(!vote || vote.candidate!==id) return res.writeHead(403).end();
      const {lastLogTerm, lastLogIndex}=await getLog();
      const reply=await state.requestVote({term:vote.term,candidate:id,lastLogTerm:vote.lastLogTerm,lastLogIndex:vote.lastLogIndex,localLogTerm:lastLogTerm,localLogIndex:lastLogIndex});
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(reply));
    } catch {
      if(!res.headersSent && !res.destroyed) res.writeHead(400).end();
      else res.destroy();
    } finally {clearTimeout(timer);}
  });
  server.setTimeout(ms,s=>s.destroy());
  return server;
}
// Each outbound peer is pinned in addition to normal CA and hostname verification.
export function createVoteClient({tls:certs,peers,timeoutMs=1000}) {
  const options=credentials(certs),ms=timeout(timeoutMs),targets=new Map(),pins=new Set();
  for(const [id,peer] of Object.entries(peers)) {
    const url=new URL(peer.url);
    if(!id || url.protocol!=='https:' || url.username || url.password || url.pathname!=='/' || url.search || url.hash || !fingerprint(peer.fingerprint) || pins.has(peer.fingerprint)) throw Error('invalid vote peer');
    pins.add(peer.fingerprint);
    targets.set(id,{url:new URL('/vote',url),pin:peer.fingerprint});
  }
  return async (id,vote,signal)=>{
    const target=targets.get(id);
    if(!target) throw Error('unknown vote peer');
    const body=Buffer.from(JSON.stringify(vote));
    if(body.length>4096) throw Error('vote body too large');
    return new Promise((resolve,reject)=>{
      const req=https.request(target.url,{...options,agent:false,method:'POST',signal,headers:{'content-type':'application/json','content-length':body.length},checkServerIdentity(host,cert){
        return tls.checkServerIdentity(host,cert) || (cert.fingerprint256!==target.pin ? Error('vote peer certificate mismatch') : undefined);
      }},async res=>{
        try {
          if(res.statusCode!==200) throw Error('vote HTTP '+res.statusCode);
          const reply=await json(res);
          if(!reply || !Number.isSafeInteger(reply.term) || reply.term<1 || typeof reply.granted!=='boolean') throw Error('invalid vote reply');
          resolve(reply);
        } catch(e){res.destroy();reject(e);}
      });
      const timer=setTimeout(()=>req.destroy(Error('vote deadline exceeded')),ms);
      req.on('error',reject);
      req.on('close',()=>clearTimeout(timer));
      req.end(body);
    });
  };
}
