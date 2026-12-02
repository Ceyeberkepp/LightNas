import {openMetadataWal} from './lds-metadata-wal.mjs';
import {randomUUID} from 'node:crypto';

// Local-only namespace. Caller must hold exclusive ownership of WAL and chunks.
// No distributed publication, mount integration or garbage collection.
export async function openNamespace(path, chunks) {
  const wal = await openMetadataWal(path);
  const names = new Map();
  let tail = Promise.resolve(), closed = false;
  const valid = name => {
    if (typeof name !== 'string' || !name.startsWith('/') || name === '/' ||
        name.includes('\0') || name.split('/').slice(1).some(p => !p || p === '.' || p === '..'))
      throw Error('invalid file path');
    return name;
  };
  function apply(op) {
    valid(op.name);
    if (op.kind === 'set') {
      if (!op.inode || typeof op.inode.id !== 'string' ||
          !Number.isSafeInteger(op.inode.size) || op.inode.size < 0 ||
          !Array.isArray(op.inode.chunks) ||
          op.inode.chunks.length !== Math.ceil(op.inode.size / 1048576) ||
          op.inode.chunks.some(id => !/^[a-f0-9]{64}$/.test(id))) throw Error('invalid inode');
      names.set(op.name, op.inode);
    } else if (op.kind === 'delete' && names.has(op.name)) names.delete(op.name);
    else if (op.kind === 'rename' && names.has(op.name)) {
      valid(op.to);
      const inode = names.get(op.name);
      names.delete(op.name); names.set(op.to, inode);
    } else throw Error('invalid namespace transaction');
  }
  try { for (const {value} of wal.replay()) apply(value); }
  catch (e) { await wal.close(); throw e; }
  function serial(fn) {
    if (closed) return Promise.reject(Error('namespace closed'));
    const next = tail.then(fn);
    tail = next.catch(() => {});
    return next;
  }
  function lookup(name) {
    const inode = names.get(valid(name));
    if (!inode) throw Object.assign(Error('file not found'), {code:'ENOENT'});
    return inode;
  }
  async function read(name) {
    const inode = lookup(name);
    const parts = [];
    for (const [i,id] of inode.chunks.entries()) {
      const b = await chunks.get(id);
      if (b.length !== Math.min(1048576, inode.size - i * 1048576)) throw Error('invalid chunk length');
      parts.push(b);
    }
    return Buffer.concat(parts, inode.size);
  }
  async function readRange(name, offset, length) {
    const inode = lookup(name);
    if (!Number.isSafeInteger(offset) || offset < 0 ||
        !Number.isSafeInteger(length) || length < 0 || length > 67108864)
      throw RangeError('invalid range');
    const count = Math.min(length, Math.max(0, inode.size - offset));
    const out = Buffer.alloc(count);
    for (let done = 0; done < count;) {
      const pos = offset + done, index = Math.floor(pos / 1048576);
      const b = await chunks.get(inode.chunks[index]);
      if (b.length !== Math.min(1048576, inode.size - index * 1048576))
        throw Error('invalid chunk length');
      const start = pos % 1048576, n = Math.min(count - done, b.length - start);
      b.copy(out, done, start, start + n);
      done += n;
    }
    return out;
  }
  async function commit(op) { await wal.append(op); apply(op); }
  async function replace(name, bytes) {
    valid(name);
    const ids = [];
    for (let i=0;i<bytes.length;i+=1048576) ids.push(await chunks.put(bytes.subarray(i,i+1048576)));
    const inode = {id:names.get(name)?.id ?? randomUUID(), size:bytes.length, chunks:ids};
    await commit({kind:'set',name,inode});
  }
  return {
    stat: name => serial(() => structuredClone(lookup(name))),
    read: name => serial(() => read(name)),
    readRange: (name, offset, length) => serial(() => readRange(name, offset, length)),
    write(name, data) {
      if (!(data instanceof Uint8Array)) return Promise.reject(TypeError('bytes required'));
      const bytes = Buffer.from(data);
      return serial(() => replace(name,bytes));
    },
    truncate: (name,size) => serial(async () => {
      if (!Number.isSafeInteger(size) || size < 0 || size > 67108864) throw RangeError('invalid size');
      const old = await read(name), next = Buffer.alloc(size);
      old.copy(next); await replace(name,next);
    }),
    rename: (name,to) => serial(async () => {
      lookup(name); valid(to);
      await commit({kind:'rename',name,to});
    }),
    delete: name => serial(async () => {
      lookup(name); await commit({kind:'delete',name});
    }),
    async close() { closed = true; await tail; await wal.close(); }
  };
}
