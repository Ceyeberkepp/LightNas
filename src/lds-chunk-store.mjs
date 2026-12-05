import {createHash,randomUUID} from 'node:crypto';
import {open,mkdir,readdir,rm,link} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join,dirname} from 'node:path';
const hash=b=>createHash('sha256').update(b).digest('hex');
async function syncDir(p){const f=await open(p,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{await f.sync()}finally{await f.close()}}
// Reject non-regular objects and bound reads even if a corrupt chunk is oversized.
async function readChunk(p){
 const f=await open(p,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const st=await f.stat();
  if(!st.isFile()||st.size<1||st.size>8388608)throw new Error('Invalid stored chunk size or type');
  const b=Buffer.alloc(st.size+1);
  let offset=0;
  while(offset<b.length){const {bytesRead}=await f.read(b,offset,b.length-offset,offset);if(!bytesRead)break;offset+=bytesRead}
  if(offset!==st.size)throw new Error('Stored chunk size changed');
  return b.subarray(0,offset);
 }finally{await f.close()}
}
// Preflight existing ancestors before mkdir can follow a redirected path.
// Exclusive ownership is still required: this is not race-proof traversal.
async function validateAncestors(p){const parent=dirname(p);if(parent!==p)await validateAncestors(parent);try{const f=await open(p,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);await f.close()}catch(e){if(e.code!=='ENOENT')throw e}}
/** Experimental immutable local store. Exclusive process ownership required; no quorum or WAL. */
export class LdsChunkStore {
 constructor(root){if(typeof root!=='string'||!root.startsWith('/'))throw new TypeError('absolute storage root required');this.root=root;this.chunks=join(root,'chunks');this.staging=join(root,'staging')}
 async init(){await validateAncestors(this.root);const first=await mkdir(this.root,{recursive:true,mode:0o700});let parent=dirname(this.root);await syncDir(parent);if(first){const stop=dirname(first);while(parent!==stop&&parent!==dirname(parent)){parent=dirname(parent);await syncDir(parent)}}await mkdir(this.chunks,{recursive:true,mode:0o700});await mkdir(this.staging,{recursive:true,mode:0o700});for(const dir of [this.root,this.chunks,this.staging]){const handle=await open(dir,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);await handle.close()}const entries=await readdir(this.staging,{withFileTypes:true});for(const entry of entries){if(!entry.isFile()||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(entry.name))throw new Error('Unexpected staging entry')}for(const entry of entries)await rm(join(this.staging,entry.name),{force:true});await syncDir(this.staging);await syncDir(this.chunks);await syncDir(this.root);return this}
 async put(data){if(!(data instanceof Uint8Array)||!data.length||data.length>8388608)throw new TypeError('invalid chunk size');const bytes=Buffer.from(data),id=hash(bytes),dest=join(this.chunks,id);try{if(hash(await readChunk(dest))!==id)throw new Error('Existing chunk corrupted');await syncDir(this.chunks);return id}catch(e){if(e.code!=='ENOENT')throw e}const temp=join(this.staging,randomUUID());let ownsTemp=false;try{const f=await open(temp,'wx',0o600);ownsTemp=true;try{await f.writeFile(bytes);await f.sync()}finally{await f.close()}try{await link(temp,dest)}catch(e){if(e.code!=='EEXIST')throw e}await syncDir(this.chunks);if(hash(await readChunk(dest))!==id)throw new Error('Published chunk checksum mismatch');return id}finally{if(ownsTemp){await rm(temp,{force:true});await syncDir(this.staging)}}}
 async get(id){if(typeof id!=='string'||!/^[0-9a-f]{64}$/.test(id))throw new TypeError('invalid chunk ID');const b=await readChunk(join(this.chunks,id));if(hash(b)!==id)throw Object.assign(new Error('Chunk checksum mismatch'),{code:'LDS_CHECKSUM_MISMATCH'});return b}
}
