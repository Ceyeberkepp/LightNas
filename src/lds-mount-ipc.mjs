import {createServer} from 'node:net';
import {chmod, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createLdsMountContract} from './lds-mount-contract.mjs';

const MAX_REQUEST = 16 * 1024;
const MAX_RESPONSE = 2 * 1024 * 1024;
const MAX_CLIENTS = 8;
const TIMEOUT_MS = 5000;
const PUBLIC_ERRORS = new Set(['EINVAL','ENOENT','ENOTDIR','EISDIR','EROFS','EBUSY','EIO']);

// Shared request handling, independently verifiable without a listening socket.
export async function handleLdsMountRequest(dispatch, bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength>MAX_REQUEST)
    return {ok:false,error:'EINVAL'};
  let request;
  try {
    request = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  } catch {
    return {ok:false,error:'EINVAL'};
  }
  try {
    return {ok:true,result:await dispatch(request)};
  } catch (error) {
    return {ok:false,error:PUBLIC_ERRORS.has(error?.code)?error.code:'EIO'};
  }
}

// Local, same-UID experimental RPC. The private socket directory is the
// access boundary; this is not a multi-user mount or a network service.
// The caller owns the namespace and must await close() before closing it.
// One UTF-8 JSON request per connection, terminated by the client's FIN.
export async function openLdsMountIpc(namespace, {snapshot=null, parent=tmpdir()}={}) {
  if (process.platform !== 'linux') throw Error('LDS mount IPC requires Linux');
  const dispatch = createLdsMountContract(namespace, {snapshot});
  const directory = await mkdtemp(join(parent,'lds-mount-'));
  const path = join(directory,'rpc.sock');
  const clients = new Set();
  const pending = new Set();
  let closing = false, closePromise;
  const server = createServer({allowHalfOpen:true}, socket => {
    socket.on('error', () => socket.destroy());
    if (closing || clients.size >= MAX_CLIENTS || pending.size >= MAX_CLIENTS) {
      socket.destroy();
      return;
    }
    clients.add(socket);
    const parts = [];
    let total = 0;
    // Absolute deadline prevents a slow sender from holding a slot indefinitely.
    const timer = setTimeout(() => socket.destroy(),TIMEOUT_MS);
    timer.unref();
    socket.once('close', () => {clearTimeout(timer); clients.delete(socket);});
    socket.on('data', bytes => {
      total += bytes.length;
      if (total > MAX_REQUEST) {socket.destroy(); return;}
      parts.push(bytes);
    });
    const respond = response => {
      if (socket.destroyed) return;
      let body = JSON.stringify(response);
      if (Buffer.byteLength(body)>MAX_RESPONSE) body = '{"ok":false,"error":"EIO"}';
      socket.end(body);
    };
    socket.once('end', () => {
      if (closing || socket.destroyed) return;
      // Disconnected clients can leave namespace operations running. Bound
      // those independently of the live socket count.
      if (pending.size >= MAX_CLIENTS) {respond({ok:false,error:'EBUSY'});return;}
      const work = handleLdsMountRequest(dispatch,Buffer.concat(parts,total)).then(respond);
      pending.add(work);
      // Both successful and failed transports release the operation reference.
      work.then(() => pending.delete(work), () => pending.delete(work));
    });
  });
  try {
    await chmod(directory,0o700);
    await new Promise((resolve,reject) => {
      server.once('error',reject);
      server.listen(path,() => {server.removeListener('error',reject);resolve();});
    });
    await chmod(path,0o600);
  } catch (error) {
    for (const socket of clients) socket.destroy();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(directory,{recursive:true,force:true});
    throw error;
  }
  return Object.freeze({path, close() {
    if (!closePromise) {
      closing = true;
      closePromise = (async () => {
        for (const socket of clients) socket.destroy();
        await new Promise((resolve,reject) => server.close(error => error?reject(error):resolve()));
        await Promise.allSettled([...pending]);
        await rm(directory,{recursive:true,force:true});
      })();
    }
    return closePromise;
  }});
}
