import { execFileSync } from 'node:child_process';
import { createServer,request } from 'node:https';
import { createServer as createHttpServer } from 'node:http';
import { mkdir,mkdtemp,realpath,readFile,rm,writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDesktopGrantStore } from '../src/desktop-grant-store.mjs';
import { createDesktopPairing } from '../src/desktop-pairing.mjs';
import { createDesktopPairingRoute } from '../src/desktop-pairing-route.mjs';
import { issueDesktopReadGrant } from '../src/desktop-read-grant.mjs';
import { issueDesktopCreateGrant } from '../src/desktop-create-grant.mjs';
import { createDesktopCreateRoute } from '../src/desktop-create-route.mjs';
import { createDesktopDownloadRoute } from '../src/desktop-download-route.mjs';
import { createDesktopInventoryRoute,desktopInventoryPath } from '../src/desktop-inventory-route.mjs';

import { portableTransferFixture } from './desktop-portable-transfers.mjs';

function memoryGrantStore() {
  const records=new Map();
  return {
    persistGrants(batch) { for(const item of batch) records.set(item.id,item); return true; },
    lookupRecord(id) { return records.get(id); },
    revokeDeviceGrants(accountId,deviceId) {
      for(const item of records.values()) if (item.accountId===accountId && item.deviceId===deviceId) {
        records.set(item.id,{...item,revoked:true});
      }
    },
  };
}

export async function setup(t, config = {}) {
  const dir=await realpath(await mkdtemp(join(tmpdir(),'ln-desktop-route-')));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=join(dir,'share');
  await mkdir(root); await writeFile(join(root,'approved.txt'),'sample');
  await writeFile(join(dir,'outside.txt'),'must not be listed');
  const cnf=join(dir,'openssl.cnf');
  await writeFile(cnf,'[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=san\n[dn]\nCN=127.0.0.1\n[san]\nsubjectAltName=IP:127.0.0.1\n');
  execFileSync(process.env.LIGHTNAS_TEST_OPENSSL||'openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-config',cnf,'-keyout',join(dir,'key'),'-out',join(dir,'cert')],{stdio:'ignore'});
  const cert=await readFile(join(dir,'cert'));
  const scope={root,identity:'fixture/share',canRead:true,canCreate:true};
  const lookupScope=async (owner,share)=>owner==='gus' && share==='share' && scope;
  const grantDir=join(dir,'pair-grants');
  await mkdir(grantDir,{mode:0o700});
  const desktopStore=config.portable===true?memoryGrantStore():await createDesktopGrantStore({stateDirectory:grantDir});
  const pair=createDesktopPairing({lookupScope,persistGrants:desktopStore.persistGrants});
  const pairingRoute=createDesktopPairingRoute({
    pairing:pair,approvalOrigin:'https://fixture.nas',admitRequest:async()=>config.limitPairing!==true,
    authorizeApproval:async req=>req.headers.cookie==='session=fixture' &&
      req.headers['x-csrf-token']==='fixture-session-proof' ? 'gus' : null,
  });
  const {record,secret}=await issueDesktopReadGrant({approvedAccountId:'gus',approvedShareId:'share',lookupScope});
  let scopeChecks=0;
  const handler=createDesktopInventoryRoute({
    lookupRecord:async id=>id===record.id?record:desktopStore.lookupRecord(id),
    lookupScope:async (...args)=>{
      scopeChecks++;
      if (config.revokeDuringScan && scopeChecks>1) return null;
      return lookupScope(...args);
    }, maxBytes:config.maxBytes,
  });
  const downloadable=createDesktopDownloadRoute({
    lookupRecord:async id=>id===record.id?record:desktopStore.lookupRecord(id),lookupScope,
  });
  const privateDir=join(dir,'create-stage');
  await mkdir(privateDir,{mode:0o700});
  const writeGrant=await issueDesktopCreateGrant({approvedAccountId:'gus',approvedShareId:'share',
    approvedDeviceId:'fixture',lookupScope});
  let createChecks=0;
  const creatable=createDesktopCreateRoute({
    stagingDirectory:privateDir,maxBytes:20,lookupRecord:async id=>id===writeGrant.record.id?writeGrant.record:desktopStore.lookupRecord(id),
    lookupScope:async (...args)=>++createChecks>1 && config.revokeDuringCreate ? null : lookupScope(...args),
  });
  const transfers=config.portable===true?portableTransferFixture({root,lookupRecord:desktopStore.lookupRecord,lookupScope}):
    async (req,res)=>await downloadable(req,res) || await creatable(req,res);
  const app=async (req,res)=>{if(!await handler(req,res) && !await transfers(req,res) &&
    !await pairingRoute(req,res))res.writeHead(404).end();};
  const server=createServer({key:await readFile(join(dir,'key')),cert},app);
  const http=createHttpServer(app);
  for (const listener of [server,http]) {
    await new Promise((done,fail)=>{listener.once('error',fail);listener.listen(0,'127.0.0.1',done);});
    t.after(()=>new Promise(done=>listener.close(done)));
  }
  const port=server.address().port;
  const takeOffline=()=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  const reconnect=()=>new Promise((resolve,reject)=>{
    const onError=error=>reject(error);
    server.once('error',onError);
    server.listen(port,'127.0.0.1',()=>{
      server.removeListener('error',onError);
      resolve();
    });
  });
  function call({path=desktopInventoryPath, method='GET', bearer=secret, data, headers={}}={}) {
    return new Promise((done,fail)=>{
      const req=request({hostname:'127.0.0.1',port:server.address().port,path,method,ca:cert,
        headers:{...headers,Authorization:'Bearer '+bearer}}, async res=>{
        try {
          let data=''; for await (const chunk of res)data+=chunk;
          done({status:res.statusCode,cache:res.headers['cache-control'],body:data?JSON.parse(data):null});
        } catch(error){fail(error);}
      });
      req.once('error',fail);req.end(data);
    });
  }
  return {call,takeOffline,reconnect,record,dir,root,writeGrant,desktopStore,httpPort:http.address().port,client:{origin:'https://127.0.0.1:'+server.address().port,identity:scope.identity,token:secret,ca:cert}};
}

export function pairCall(f,path,payload,headers={}) {
  const data=JSON.stringify(payload);
  return f.call({path,method:'POST',data,headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(data),...headers}});
}
