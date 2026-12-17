import {randomUUID} from 'node:crypto';
import {readSync} from 'node:fs';
import {open, link, lstat, unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {hashPassword} from '../src/auth.mjs';

const [mode,username,deviceName,timezone,installedHostname,installedFqdn]=process.argv.slice(2);
const hostLabel=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const validFqdn=value=>value.length<=253&&value.includes('.')&&value.split('.').every(label=>hostLabel.test(label));
const stateDir='/var/lib/lightnas';
let temp, bytes=Buffer.alloc(256);
try {
  if(!['--check','--seed'].includes(mode)||process.argv.length!==8||
      !/^[a-z_][a-z0-9_-]{2,30}$/.test(username)||username==='root'||
      !/^[a-zA-Z0-9][a-zA-Z0-9-]{1,31}$/.test(deviceName)||
      typeof timezone!=='string'||timezone.length>128||!hostLabel.test(installedHostname)||
      (installedFqdn!==''&&!validFqdn(installedFqdn))) throw Error();
  // The protected file is already opened as stdin by root. Limit reads and
  // reject invalid line delimiters rather than changing the Linux password.
  let length=0;
  while(length<bytes.length){
    const count=readSync(0,bytes,length,bytes.length-length,null);
    if(count===0)break;
    length+=count;
  }
  if(length===bytes.length)throw Error();
  const password=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,length));
  if(password.length<6||/[:\u0000\r\n]/.test(password))throw Error();
  if(mode==='--seed') {
    const directory=await lstat(stateDir);
    if(!directory.isDirectory()||directory.uid!==process.getuid()||(directory.mode&0o022))throw Error();
    const statePath=join(stateDir,'state.json');
    try{await lstat(statePath);throw Error();}catch(error){if(error.code!=='ENOENT')throw error;}
    const passwordHash=await hashPassword(password);
    const config={username,deviceName,passwordHash,timezone,installedHostname,
      ...(installedFqdn?{installedFqdn}:{}),
      createdAt:new Date().toISOString(),instanceId:randomUUID(),totpEnabled:false};
    temp=join(stateDir,'.installer-admin-'+randomUUID());
    const out=await open(temp,'wx',0o600);
    try{await out.writeFile(JSON.stringify({config}));await out.sync();}finally{await out.close();}
    // Atomic create-only publication; never replace another initializer.
    await link(temp,statePath);
    const dir=await open(stateDir,'r');
    try{await dir.sync();}finally{await dir.close();}
  }
} catch {
  console.error('Installer administrator setup failed: invalid credentials or appliance state already exists.');
  process.exitCode=1;
} finally {
  bytes.fill(0);
  if(temp)await unlink(temp).catch(()=>{});
}
