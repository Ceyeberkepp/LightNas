import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open,realpath,rename,unlink } from 'node:fs/promises';
import { isAbsolute,join } from 'node:path';

const maxRecords=4096,maxBytes=4*1024*1024,maxPendingWrites=16;
const idShape=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const digest=/^[a-f0-9]{64}$/;
const identifier=value=>typeof value==='string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,511}$/.test(value);
const keys=['id','purpose','accountId','shareId','deviceId','shareIdentity','shareRootHash','secretHash','expiresAt','revoked'];
const matches=(value,shape)=>typeof value==='string' && shape.test(value);
const privateFile=info=>info.uid===process.getuid() && (info.mode&0o077)===0;
function checked(records) {
  if (!Array.isArray(records) || records.length>maxRecords) throw new Error('Invalid desktop grant store.');
  const seen=new Set();
  return records.map(record=>{
    if (!record || Object.keys(record).length!==keys.length || keys.some(key=>!Object.hasOwn(record,key)) ||
        !matches(record.id,idShape) || seen.has(record.id) ||
        !['desktop-sync-read','desktop-sync-create'].includes(record.purpose) ||
        ![record.accountId,record.shareId,record.deviceId,record.shareIdentity].every(identifier) ||
        !matches(record.secretHash,digest) || !matches(record.shareRootHash,digest) ||
        !Number.isSafeInteger(record.expiresAt) || record.expiresAt<0 || typeof record.revoked!=='boolean') {
      throw new Error('Invalid desktop grant record.');
    }
    seen.add(record.id);
    return Object.fromEntries(keys.map(key=>[key,record[key]]));
  });
}

// Linux appliance sidecar outside all shares. The installer/adapter must
// supply the already-created service-owned private state directory. Grants
// never enter the generic token store. Never auto-clear a leftover lock.
export async function createDesktopGrantStore({stateDirectory,now=Date.now}={}) {
  if (typeof stateDirectory!=='string' || !isAbsolute(stateDirectory) ||
      await realpath(stateDirectory)!==stateDirectory) throw new Error('Use the private desktop grant state directory.');
  const store=join(stateDirectory,'desktop-grants.json'),lock=join(stateDirectory,'desktop-grants.lock');

  async function directory() {
    const fd=await open(stateDirectory,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
    try {
      if (!privateFile(await fd.stat()) || await realpath('/proc/self/fd/'+fd.fd)!==stateDirectory) {
        throw new Error('Desktop grant directory is not private.');
      }
      return fd;
    } catch(error) { await fd.close();throw error; }
  }
  await (await directory()).close();

  async function load() {
    const dir=await directory();
    let fd;
    try {
      fd=await open(store,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
        .catch(error=>{if (error.code==='ENOENT') return null;throw error;});
      if (!fd) return [];
      const info=await fd.stat();
      if (!info.isFile() || !privateFile(info) || info.size>maxBytes) throw new Error('Desktop grants are not readable private state.');
      const document=JSON.parse(await fd.readFile('utf8'));
      if (document?.version!==1) throw new Error('Invalid desktop grant store version.');
      return checked(document.records);
    } finally {
      try { await fd?.close(); } finally { await dir.close(); }
    }
  }

  async function replaceOnDisk(change) {
    const dir=await directory();
    let lease,temp;
    try {
      lease=await open(lock,'wx',0o600);
      const {records,changed,value}=change(await load());
      if (!changed) return value;
      const data=JSON.stringify({version:1,records:checked(records)});
      if (Buffer.byteLength(data)>maxBytes) throw new Error('Desktop grant store exceeded its size limit.');
      const path=join(stateDirectory,'.desktop-grants-'+randomUUID()+'.tmp');
      const writer=await open(path,'wx',0o600);
      temp=path;
      try { await writer.writeFile(data,'utf8');await writer.sync(); }
      finally { await writer.close(); }
      await rename(temp,store);
      temp=null;
      await dir.sync();
      return value;
    } finally {
      try {
        if (temp) await unlink(temp).catch(()=>{});
        if (lease) { try { await lease.close(); } finally { await unlink(lock); } }
      } finally { await dir.close(); }
    }
  }

  // Serialize writes made through this store instance only. A different
  // process or a stale lock must still fail closed at exclusive file creation.
  let tail=Promise.resolve(),pending=0;
  function replace(change) {
    if (pending>=maxPendingWrites) throw new Error('Desktop grant store is busy.');
    pending++;
    const result=tail.then(()=>replaceOnDisk(change)).finally(()=>{ pending--; });
    tail=result.catch(()=>{});
    return result;
  }

  return {
    async listActiveDevices(accountId) {
      if (!identifier(accountId)) throw new Error('Account is required.');
      const time=now(),devices=new Map();
      for (const row of await load()) {
        if (row.accountId!==accountId || row.revoked || row.expiresAt<=time || row.purpose!=='desktop-sync-read') continue;
        devices.set(row.deviceId,Math.max(devices.get(row.deviceId)??0,row.expiresAt));
      }
      return [...devices].map(([deviceId,expiresAt])=>({deviceId,expiresAt})).sort((a,b)=>a.deviceId.localeCompare(b.deviceId));
    },
    async lookupRecord(id) {
      if (!matches(id,idShape)) return null;
      return (await load()).find(record=>record.id===id)??null;
    },
    async persistGrants(entries) {
      const incoming=checked(entries);
      const first=incoming[0];
      if (!first || incoming.length>2 || first.purpose!=='desktop-sync-read' ||
          incoming.length===2 && incoming[1].purpose!=='desktop-sync-create' ||
          incoming.some(record=>record.revoked || record.expiresAt<=now() ||
            ['accountId','shareId','deviceId','shareIdentity','shareRootHash'].some(key=>record[key]!==first[key]))) {
        throw new Error('Invalid desktop pairing grant set.');
      }
      return replace(records=>{
        const time=now();
        if (incoming.some(record=>record.expiresAt<=time)) throw new Error('Desktop pairing grants expired.');
        return {records:[...records.filter(record=>record.expiresAt>time),...incoming],changed:true,value:true};
      });
    },
    // Revoke issued credentials for this account/device. Unpairing must
    // separately disable the live device in the scope adapter.
    async revokeDeviceGrants(accountId,deviceId) {
      if (!identifier(accountId) || !identifier(deviceId)) throw new Error('Account and device are required.');
      return replace(records=>{
        let count=0;
        for (const record of records) {
          if (record.accountId===accountId && record.deviceId===deviceId && !record.revoked) {
            record.revoked=true;
            count++;
          }
        }
        return {records,changed:count>0,value:count};
      });
    },
  };
}
