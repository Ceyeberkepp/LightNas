// Experimental read-only filesystem bridge for an exclusively owned LDS namespace.
// No kernel mount or production storage claim. The transport must enforce peer access.
const MAX_READ = 1024 * 1024;
const fail = (code,message) => Object.assign(new Error(message),{code});
// Reject lone UTF-16 surrogates: UTF-8 encoding would alias them to U+FFFD.
const validUnicode = value => Buffer.from(value, 'utf8').toString('utf8') === value;
const pathOf = value => {
  if (typeof value !== 'string' || !validUnicode(value) || Buffer.byteLength(value)>4096 ||
      !value.startsWith('/') || value.includes('\0') ||
      (value !== '/' && value.slice(1).split('/').some(p=>!p || p==='.' || p==='..' || Buffer.byteLength(p)>255)))
    throw fail('EINVAL','Invalid LDS path');
  return value;
};
export function createLdsMountContract(namespace,{snapshot=null}={}) {
  if (!namespace || typeof namespace.stat !== 'function') throw new TypeError('LDS namespace required');
  const stat = path => snapshot === null ? namespace.stat(path) : namespace.snapshotStat(snapshot,path);
  const list = path => snapshot === null ? namespace.readdir(path) : namespace.snapshotReaddir(snapshot,path);
  const read = (path,offset,length) => snapshot === null ? namespace.readRange(path,offset,length) : namespace.snapshotReadRange(snapshot,path,offset,length);
  let busy=false;
  return async function dispatch(request) {
    if (busy) throw fail('EBUSY','LDS mount request already active');
    busy=true;
    try {
      if (!request || typeof request !== 'object' || Array.isArray(request)) throw fail('EINVAL','Invalid request');
      if (!['getattr','readdir','read'].includes(request.op)) throw fail('EROFS','Experimental LDS mount is read-only');
      const path=pathOf(request.path);
      if (request.op==='getattr') {
        const entry=await stat(path);
        if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string' || !entry.id ||
            (entry.type !== undefined && entry.type !== 'directory' && entry.type !== 'file') ||
            (entry.type !== 'directory' && (!Number.isSafeInteger(entry.size) || entry.size < 0)))
          throw fail('EIO','Invalid LDS inode response');
        const directory=entry.type==='directory';
        return {type:directory?'directory':'file',id:entry.id,size:directory?0:entry.size,mode:directory?0o40500:0o100400};
      }
      if (request.op==='readdir') {
        const offset=request.offset??0,limit=request.limit??256;
        if (!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>256||offset>Number.MAX_SAFE_INTEGER-limit)
          throw fail('EINVAL','Invalid directory page');
        const entries=await list(path);
        if (!Array.isArray(entries)) throw fail('EIO','Invalid LDS directory response');
        const page=entries.slice(offset,offset+limit);
        const names=new Set();
        for (const entry of entries) {
          if (!entry || typeof entry.name !== 'string' || !entry.name ||
              entry.name==='.' || entry.name==='..' || entry.name.includes('/') ||
              entry.name.includes('\0') || !validUnicode(entry.name) || Buffer.byteLength(entry.name)>255 ||
              !['file','directory'].includes(entry.type) || names.has(entry.name))
            throw fail('EIO','Invalid LDS directory entry');
          names.add(entry.name);
        }
        return {entries:page.map(({name,type})=>({name,type})),next:offset+limit<entries.length?offset+limit:null};
      }
      const {offset,length}=request;
      if (!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(length)||length<0||length>MAX_READ||offset>Number.MAX_SAFE_INTEGER-length)
        throw fail('EINVAL','Invalid read range');
      const bytes=await read(path,offset,length);
      if (!(bytes instanceof Uint8Array)||bytes.length>length) throw fail('EIO','Invalid LDS read response');
      return {data:Buffer.from(bytes).toString('base64'),length:bytes.length};
    } finally {busy=false;}
  };
}
