import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {hashPassword} from '../src/auth.mjs';
import {generateTotpSecret,totpCode} from '../src/totp.mjs';

test('a normal MFA login persists the consumed counter before returning a session', async t=>{
 const dir=await mkdtemp(join(tmpdir(),'lightnas-totp-login-'));
 const path=join(dir,'state.json');
 const old=process.env.NAS_DATA_FILE;
 process.env.NAS_DATA_FILE=path;
 let server;
 t.after(async()=>{
  if(server?.listening)await new Promise(resolve=>server.close(resolve));
  if(old===undefined)delete process.env.NAS_DATA_FILE;else process.env.NAS_DATA_FILE=old;
  await rm(dir,{recursive:true,force:true});
 });
 const totpSecret=generateTotpSecret(), password='Fixture-password-only-204!';
 await writeFile(path,JSON.stringify({config:{username:'owner',instanceId:'totp-fixture',timezone:'UTC'},
  users:[{username:'fixture-user',passwordHash:await hashPassword(password),totpSecret,totpEnabled:true}]}),{mode:0o600});
 const {createServer}=await import('../src/server.mjs');
 server=createServer();
 await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
 const timestamp=Date.now();
 const result=await fetch('http://127.0.0.1:'+server.address().port+'/api/login',{
  method:'POST',headers:{'Content-Type':'application/json','X-LightNAS-Request':'1'},
  body:JSON.stringify({username:'fixture-user',password,mfaMethod:'totp',totp:totpCode(totpSecret,timestamp)})
 });
 assert.equal(result.status,200);
 assert.match(result.headers.get('set-cookie')||'',/^nas_session=/);
 const state=JSON.parse(await readFile(path,'utf8'));
 assert.equal(state.users[0].totpLastUsedCounter,Math.floor(timestamp/30000));
});
