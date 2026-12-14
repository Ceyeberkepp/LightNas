import {openMetadataWal} from './lds-metadata-wal.mjs';
import {randomUUID,createHash} from 'node:crypto';

// Local-only namespace. Caller must hold exclusive ownership of WAL and chunks.
// No distributed publication, mount integration or garbage collection.
export async function openNamespace(path, chunks) {
  const wal = await openMetadataWal(path);
  let names = new Map();
  const snapshots = new Map();
  const maxSnapshots = 64;
  let dirs = new Map([['/', {id:'root',type:'directory'}]]);
  const fsError = (code, message) => Object.assign(Error(message), {code});
  const parent = name => name.slice(0,name.lastIndexOf('/')) || '/';
  const exists = name => names.has(name) || dirs.has(name);
  const children = name => [...dirs.keys(),...names.keys()].filter(p => p !== name && parent(p) === name);
  function requireParent(name) {
    const p = parent(name);
    if (names.has(p)) throw fsError('ENOTDIR','parent is a file');
    if (!dirs.has(p)) throw fsError('ENOENT','parent directory not found');
  }
  // Earlier experimental WALs allowed flat paths with implicit parents.
  // Reconstruct them deterministically, but never hide a conflicting file.
  function legacyParents(name) {
    const p = parent(name);
    if (dirs.has(p)) return;
    if (names.has(p)) throw fsError('ENOTDIR','legacy namespace parent is a file');
    legacyParents(p);
    dirs.set(p,{id:'legacy-'+createHash('sha256').update(p).digest('hex'),type:'directory'});
  }
  let tail = Promise.resolve(), closed = false, uncertain = false;
  const valid = name => {
    if (typeof name !== 'string' || !name.startsWith('/') || name === '/' ||
        Buffer.from(name,'utf8').toString('utf8') !== name || Buffer.byteLength(name) > 4096 ||
        name.includes('\0') || name.split('/').slice(1).some(p => !p || p === '.' || p === '..' || Buffer.byteLength(p) > 255))
      throw fsError('EINVAL','invalid file path');
    return name;
  };
  function requireIdentity(entry,expectedId) {
    if (expectedId === undefined) return;
    if (typeof expectedId !== 'string' || !expectedId || expectedId.length > 128)
      throw fsError('EINVAL','invalid inode identity');
    if (entry?.id !== expectedId) throw fsError('ESTALE','inode identity changed');
  }
  function snapshotName(name) {
    if (typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(name))
      throw fsError('EINVAL','invalid snapshot name');
    return name;
  }
  function getSnapshot(name) {
    const entry = snapshots.get(snapshotName(name));
    if (!entry) throw fsError('ENOENT','snapshot not found');
    return entry;
  }
  function apply(op, replay = false) {
    if (op.kind === 'snapshot-create') {
      snapshotName(op.name);
      if (snapshots.has(op.name) || snapshots.size >= maxSnapshots ||
          !Number.isSafeInteger(op.createdAt) || op.createdAt < 0)
        throw Error('invalid snapshot creation');
      // Inodes are replaced, never mutated. Share immutable mappings, not data.
      snapshots.set(op.name,{createdAt:op.createdAt,names:new Map(names),dirs:new Map(dirs)});
      return;
    }
    if (op.kind === 'snapshot-delete') {
      getSnapshot(op.name); snapshots.delete(op.name); return;
    }
    if (op.kind === 'snapshot-restore') {
      const entry = getSnapshot(op.name);
      names = new Map(entry.names); dirs = new Map(entry.dirs); return;
    }
    valid(op.name);
    if (op.kind === 'mkdir') {
      requireParent(op.name);
      if (exists(op.name) || typeof op.id !== 'string' || !op.id) throw Error('invalid directory creation');
      dirs.set(op.name,{id:op.id,type:'directory'});
    } else if (op.kind === 'rmdir') {
      if (!dirs.has(op.name) || children(op.name).length) throw Error('invalid directory removal');
      dirs.delete(op.name);
    } else if (op.kind === 'move-directory') {
      valid(op.to);
      requireParent(op.to);
      if (!dirs.has(op.name) || exists(op.to) || op.to.startsWith(op.name+'/')) throw Error('invalid directory move');
      for (const map of [dirs,names]) {
        const entries = [...map].filter(([key]) => key === op.name || key.startsWith(op.name+'/'));
        for (const [key] of entries) valid(op.to+key.slice(op.name.length));
        for (const [key] of entries) map.delete(key);
        for (const [key,value] of entries) map.set(op.to+key.slice(op.name.length),value);
      }
    } else if (op.kind === 'set') {
      if (replay && !op.strict) legacyParents(op.name);
      requireParent(op.name);
      if (dirs.has(op.name)) throw fsError('EISDIR','path is a directory');
      if (!op.inode || typeof op.inode.id !== 'string' ||
          !Number.isSafeInteger(op.inode.size) || op.inode.size < 0 || op.inode.size > 67108864 ||
          !Array.isArray(op.inode.chunks) ||
          op.inode.chunks.length !== Math.ceil(op.inode.size / 1048576) ||
          op.inode.chunks.some(id => typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id))) throw Error('invalid inode');
      names.set(op.name, op.inode);
    } else if (op.kind === 'delete' && names.has(op.name)) names.delete(op.name);
    else if (op.kind === 'rename' && names.has(op.name)) {
      valid(op.to);
      if (replay && !op.strict) legacyParents(op.to);
      requireParent(op.to);
      if (dirs.has(op.to)) throw fsError('EISDIR','destination is a directory');
      const inode = names.get(op.name);
      names.delete(op.name); names.set(op.to, inode);
    } else throw Error('invalid namespace transaction');
  }
  try { for (const {value} of wal.replay()) apply(value,true); }
  catch (e) { await wal.close(); throw e; }
  function serial(fn) {
    if (closed) return Promise.reject(Error('namespace closed'));
    const next = tail.then(() => {
      if (uncertain) throw Error('namespace requires recovery');
      return fn();
    });
    tail = next.catch(() => {});
    return next;
  }
  function lookup(name, fileMap = names, dirMap = dirs) {
    if (name === '/' || dirMap.has(valid(name))) throw fsError('EISDIR','path is a directory');
    const inode = fileMap.get(name);
    if (!inode) throw Object.assign(Error('file not found'), {code:'ENOENT'});
    return inode;
  }
  // Verify at the namespace boundary as well as in individual storage adapters.
  async function verifiedChunk(id, length) {
    const bytes = await chunks.get(id);
    if (!Buffer.isBuffer(bytes) || bytes.length !== length ||
        createHash('sha256').update(bytes).digest('hex') !== id)
      throw fsError('LDS_CHECKSUM_MISMATCH','invalid chunk content');
    return bytes;
  }
  async function publishChunk(bytes) {
    const expected = createHash('sha256').update(bytes).digest('hex');
    const id = await chunks.put(bytes);
    if (id !== expected) throw fsError('LDS_CHECKSUM_MISMATCH','invalid chunk acknowledgement');
    return id;
  }
  async function read(name, fileMap = names, dirMap = dirs) {
    const inode = lookup(name,fileMap,dirMap);
    const parts = [];
    for (const [i,id] of inode.chunks.entries()) {
      const b = await verifiedChunk(id, Math.min(1048576, inode.size - i * 1048576));
      parts.push(b);
    }
    return Buffer.concat(parts, inode.size);
  }
  async function readRange(name, offset, length, fileMap = names, dirMap = dirs) {
    const inode = lookup(name,fileMap,dirMap);
    if (!Number.isSafeInteger(offset) || offset < 0 ||
        !Number.isSafeInteger(length) || length < 0 || length > 67108864)
      throw RangeError('invalid range');
    const count = Math.min(length, Math.max(0, inode.size - offset));
    const out = Buffer.alloc(count);
    for (let done = 0; done < count;) {
      const pos = offset + done, index = Math.floor(pos / 1048576);
      const b = await verifiedChunk(inode.chunks[index], Math.min(1048576, inode.size - index * 1048576));
      const start = pos % 1048576, n = Math.min(count - done, b.length - start);
      b.copy(out, done, start, start + n);
      done += n;
    }
    return out;
  }
  async function commit(op) {
    // An append failure can occur after bytes reach disk but before fsync returns.
    // Do not serve stale mappings until replay resolves the outcome.
    try { await wal.append({...op,strict:true}); apply(op); }
    catch (e) { uncertain = true; throw e; }
  }
  async function replace(name, bytes) {
    valid(name);
    requireParent(name);
    if (dirs.has(name)) throw fsError('EISDIR','path is a directory');
    const ids = [];
    for (let i=0;i<bytes.length;i+=1048576) ids.push(await publishChunk(bytes.subarray(i,i+1048576)));
    const inode = {id:names.get(name)?.id ?? randomUUID(), size:bytes.length, chunks:ids};
    await commit({kind:'set',name,inode});
  }
  // Copy-on-write: publish the new mapping only after all chunks are durable.
  async function resizeChunks(name, old, size, offset, bytes) {
    const unit = 1048576, ids = [];
    for (let pos = 0; pos < size; pos += unit) {
      const index = pos / unit, len = Math.min(unit, size - pos);
      const prior = Math.max(0, Math.min(unit, old.size - pos));
      const lo = Math.max(pos, offset), hi = Math.min(pos + len, offset + bytes.length);
      const touched = bytes.length > 0 && hi > lo;
      if (prior === len && !touched) { ids.push(old.chunks[index]); continue; }
      const next = Buffer.alloc(len);
      if (prior && !(touched && lo === pos && hi === pos + len)) {
        const b = await verifiedChunk(old.chunks[index], prior);
        b.copy(next, 0, 0, Math.min(prior, len));
      }
      if (touched) bytes.copy(next, lo - pos, lo - offset, hi - offset);
      ids.push(await publishChunk(next));
    }
    await commit({kind:'set',name,inode:{id:old.id,size,chunks:ids}});
  }
  function listDirectory(name, fileMap = names, dirMap = dirs, expectedId) {
    if (name !== '/') valid(name);
    if (fileMap.has(name)) throw fsError('ENOTDIR','path is a file');
    if (!dirMap.has(name)) throw fsError('ENOENT','directory not found');
    requireIdentity(dirMap.get(name),expectedId);
    return [...dirMap.keys(),...fileMap.keys()].filter(p => p !== name && parent(p) === name)
      .sort().map(path => ({name:path.slice(path.lastIndexOf('/')+1),type:dirMap.has(path)?'directory':'file'}));
  }
  return {
    createSnapshot: name => serial(async () => {
      snapshotName(name);
      if (snapshots.has(name)) throw fsError('EEXIST','snapshot already exists');
      if (snapshots.size >= maxSnapshots) throw fsError('ENOSPC','snapshot limit reached');
      await commit({kind:'snapshot-create',name,createdAt:Date.now()});
    }),
    listSnapshots: () => serial(() => [...snapshots].map(([name,s]) => ({
      name,createdAt:s.createdAt,files:s.names.size,directories:s.dirs.size-1
    }))),
    deleteSnapshot: name => serial(async () => {
      getSnapshot(name); await commit({kind:'snapshot-delete',name});
    }),
    restoreSnapshot: (name, confirmation) => serial(async () => {
      getSnapshot(name);
      if (confirmation !== 'RESTORE '+name) throw fsError('EINVAL','snapshot restore confirmation required');
      await commit({kind:'snapshot-restore',name});
    }),
    snapshotStat: (snapshot,name) => serial(() => {
      const s = getSnapshot(snapshot);
      return structuredClone(s.dirs.get(name === '/' ? name : valid(name)) || lookup(name,s.names,s.dirs));
    }),
    snapshotReaddir: (snapshot,name) => serial(() => {
      const s = getSnapshot(snapshot); return listDirectory(name,s.names,s.dirs);
    }),
    snapshotRead: (snapshot,name) => serial(() => {
      const s = getSnapshot(snapshot); return read(name,s.names,s.dirs);
    }),
    snapshotReadRange: (snapshot,name,offset,length,{expectedId}={}) => serial(() => {
      const s = getSnapshot(snapshot);
      requireIdentity(lookup(name,s.names,s.dirs),expectedId);
      return readRange(name,offset,length,s.names,s.dirs);
    }),
    referencedChunks: () => serial(() => {
      const ids = new Set();
      for (const map of [names,...[...snapshots.values()].map(s=>s.names)])
        for (const inode of map.values()) for (const id of inode.chunks) ids.add(id);
      return [...ids].sort();
    }),
    stat: name => serial(() => structuredClone(dirs.get(name === '/' ? name : valid(name)) || lookup(name))),
    mkdir: name => serial(async () => {
      valid(name); requireParent(name);
      if (exists(name)) throw fsError('EEXIST','path already exists');
      const id=randomUUID();
      await commit({kind:'mkdir',name,id});
      return {id,type:'directory'};
    }),
    readdir: (name,{expectedId}={}) => serial(() => listDirectory(name,names,dirs,expectedId)),
    rmdir: (name,{expectedId}={}) => serial(async () => {
      if (name === '/') throw fsError('EBUSY','cannot remove root');
      valid(name);
      if (names.has(name)) throw fsError('ENOTDIR','path is a file');
      if (!dirs.has(name)) throw fsError('ENOENT','directory not found');
      requireIdentity(dirs.get(name),expectedId);
      if (children(name).length) throw fsError('ENOTEMPTY','directory not empty');
      await commit({kind:'rmdir',name});
    }),
    read: name => serial(() => read(name)),
    readRange: (name, offset, length, {expectedId}={}) => serial(() => {
      // Resolve and verify within the same serialized operation as the read.
      // Never return a replacement file's bytes to a stale inode handle.
      requireIdentity(lookup(name),expectedId);
      return readRange(name, offset, length);
    }),
    // Atomic exclusive create: check and publish under the same WAL serializer.
    // Unlike write(), this must never truncate an existing inode.
    create: name => serial(async () => {
      valid(name); requireParent(name);
      if (exists(name)) throw fsError('EEXIST','path already exists');
      const inode = {id:randomUUID(),size:0,chunks:[]};
      await commit({kind:'set',name,inode});
      return structuredClone(inode);
    }),
    write(name, data) {
      if (!(data instanceof Uint8Array)) return Promise.reject(TypeError('bytes required'));
      if (data.byteLength > 67108864) return Promise.reject(RangeError('invalid size'));
      const bytes = Buffer.from(data);
      return serial(() => replace(name,bytes));
    },
    writeRange(name, offset, data, {expectedId}={}) {
      if (!(data instanceof Uint8Array)) return Promise.reject(TypeError('bytes required'));
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > 67108864 ||
          data.byteLength > 67108864 - offset) return Promise.reject(RangeError('invalid range'));
      const bytes = Buffer.from(data);
      return serial(async () => {
        const old = lookup(name);
        requireIdentity(old,expectedId);
        if (!Number.isSafeInteger(offset) || offset < 0 || offset + bytes.length > 67108864)
          throw RangeError('invalid range');
        if (!bytes.length) return;
        const size = Math.max(old.size, offset + bytes.length);
        await resizeChunks(name, old, size, offset, bytes);
      });
    },
    appendRange(name, data, {expectedId}={}) {
      if (!(data instanceof Uint8Array)) return Promise.reject(TypeError('bytes required'));
      if (data.byteLength > 67108864) return Promise.reject(fsError('EFBIG','file limit exceeded'));
      const bytes = Buffer.from(data);
      return serial(async () => {
        const old = lookup(name);
        requireIdentity(old,expectedId);
        // Choose EOF under the WAL serializer, not from an earlier client stat.
        if (bytes.length > 67108864 - old.size) throw fsError('EFBIG','file limit exceeded');
        if (bytes.length) await resizeChunks(name, old, old.size + bytes.length, old.size, bytes);
      });
    },
    truncate: (name,size,{expectedId}={}) => serial(async () => {
      if (!Number.isSafeInteger(size) || size < 0 || size > 67108864) throw RangeError('invalid size');
      const old=lookup(name);
      requireIdentity(old,expectedId);
      if (old.size!==size) await resizeChunks(name, old, size, 0, Buffer.alloc(0));
    }),
    rename: (name,to,{noReplace=false,expectedId}={}) => serial(async () => {
      if (typeof noReplace !== 'boolean') throw fsError('EINVAL','invalid rename option');
      valid(name); valid(to);
      if (!exists(name)) throw fsError('ENOENT','path not found');
      requireIdentity(dirs.get(name)||names.get(name),expectedId);
      if (name === to) return;
      requireParent(to);
      if (noReplace && exists(to)) throw fsError('EEXIST','destination already exists');
      if (dirs.has(name)) {
        if (to.startsWith(name+'/')) throw fsError('EINVAL','cannot move directory inside itself');
        if (exists(to)) throw fsError('EEXIST','directory move requires unused destination');
        // Validate every descendant before publishing the WAL transaction.
        for (const map of [dirs,names]) {
          for (const key of map.keys()) {
            if (key === name || key.startsWith(name+'/')) valid(to+key.slice(name.length));
          }
        }
        await commit({kind:'move-directory',name,to});
      } else {
        if (dirs.has(to)) throw fsError('EISDIR','destination is a directory');
        await commit({kind:'rename',name,to});
      }
    }),
    delete: (name,{expectedId}={}) => serial(async () => {
      requireIdentity(lookup(name),expectedId); await commit({kind:'delete',name});
    }),
    async close() { closed = true; await tail; await wal.close(); }
  };
}
