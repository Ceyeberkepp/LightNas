// Experimental filesystem protocol for an exclusively owned LDS namespace.
// No kernel mount or production storage claim. The transport must enforce peer access.
const MAX_READ = 1024 * 1024;
export const LDS_MAX_WRITE = 128 * 1024;
const MAX_FILE = 64 * 1024 * 1024;
const mutations = new Set(['create','mkdir','write','append','truncate','unlink','rmdir','rename']);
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
export function createLdsMountContract(namespace,{snapshot=null,writable=false}={}) {
  if (typeof writable !== 'boolean' || (writable && snapshot !== null)) throw fail('EINVAL','snapshots cannot be writable');
  if (!namespace || typeof namespace.stat !== 'function') throw new TypeError('LDS namespace required');
  const stat = path => snapshot === null ? namespace.stat(path) : namespace.snapshotStat(snapshot,path);
  const list = (path,expectedId) => snapshot === null ? namespace.readdir(path,{expectedId}) : namespace.snapshotReaddir(snapshot,path);
  const read = (path,offset,length,expectedId) => snapshot === null ? namespace.readRange(path,offset,length,{expectedId}) : namespace.snapshotReadRange(snapshot,path,offset,length,{expectedId});
  let busy=false;
  return async function dispatch(request) {
    if (busy) throw fail('EBUSY','LDS mount request already active');
    busy=true;
    try {
      if (!request || typeof request !== 'object' || Array.isArray(request)) throw fail('EINVAL','Invalid request');
      const mutation=mutations.has(request.op);
      if (!['getattr','readdir','read'].includes(request.op) && !(writable && mutation))
        throw fail(writable?'EINVAL':'EROFS','Unsupported filesystem operation');

      const path=pathOf(request.path);
      if (mutation) {
        if (path === '/') throw fail('EBUSY','cannot mutate root');
        if (request.op==='create' || request.op==='mkdir') {
          const entry=await namespace[request.op](path);
          return {id:entry.id,type:request.op==='mkdir'?'directory':'file',size:0};
        }
        const expectedId=request.id;
        if (typeof expectedId!=='string'||!expectedId||expectedId.length>128) throw fail('EINVAL','inode identity required');
        const options={expectedId};
        if (request.op==='write' || request.op==='append') {
          const {offset,data}=request;
          const append=request.op==='append';
          if ((append ? offset!==undefined : !Number.isSafeInteger(offset)||offset<0||offset>MAX_FILE)||
              typeof data!=='string'||data.length>Math.ceil(LDS_MAX_WRITE/3)*4)
            throw fail('EINVAL','invalid write');
          const bytes=Buffer.from(data,'base64');
          if (bytes.length>LDS_MAX_WRITE||bytes.toString('base64')!==data||(!append && bytes.length>MAX_FILE-offset))
            throw fail('EINVAL','invalid write');
          if (append) await namespace.appendRange(path,bytes,options);
          else await namespace.writeRange(path,offset,bytes,options);
          return {length:bytes.length};
        }
        if (request.op==='truncate') {
          if (!Number.isSafeInteger(request.size)||request.size<0||request.size>MAX_FILE)
            throw fail('EINVAL','invalid size');
          await namespace.truncate(path,request.size,options);
        } else if (request.op==='rename') {
          const to=pathOf(request.to);
          if(to==='/') throw fail('EBUSY','cannot replace root');
          // Only no-replace is supported: do not risk overwriting an open file.
          if(request.noReplace!==true) throw fail('EINVAL','no-replace rename required');
          await namespace.rename(path,to,{...options,noReplace:true});
        } else {
          await namespace[request.op==='unlink'?'delete':'rmdir'](path,options);
        }
        return {committed:true};
      }
      if (request.op==='getattr') {
        const entry=await stat(path);
        if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string' || !entry.id ||
            (entry.type !== undefined && entry.type !== 'directory' && entry.type !== 'file') ||
            (entry.type !== 'directory' && (!Number.isSafeInteger(entry.size) || entry.size < 0)))
          throw fail('EIO','Invalid LDS inode response');
        const directory=entry.type==='directory';
        return {type:directory?'directory':'file',id:entry.id,size:directory?0:entry.size,mode:directory?(writable?0o40700:0o40500):(writable?0o100600:0o100400)};
      }
      if (request.op==='readdir') {
        const offset=request.offset??0,limit=request.limit??256;
        if (!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>256||offset>Number.MAX_SAFE_INTEGER-limit)
          throw fail('EINVAL','Invalid directory page');
        const expectedId=request.id;
        if (writable && (typeof expectedId !== 'string' || !expectedId || expectedId.length > 128))
          throw fail('EINVAL','directory inode identity required');
        const entries=await list(path,writable?expectedId:undefined);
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
      const expectedId=request.id;
      if ((writable || expectedId !== undefined) && (typeof expectedId !== 'string' || !expectedId || expectedId.length > 128))
        throw fail('EINVAL','inode identity required');
      const bytes=await read(path,offset,length,expectedId);
      if (!(bytes instanceof Uint8Array)||bytes.length>length) throw fail('EIO','Invalid LDS read response');
      return {data:Buffer.from(bytes).toString('base64'),length:bytes.length};
    } finally {busy=false;}
  };
}
