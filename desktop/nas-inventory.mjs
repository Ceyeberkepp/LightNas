import { get } from 'node:https';
import { readDesktopNasInventory } from '../src/desktop-nas-inventory.mjs';
import { desktopInventoryPath } from '../src/desktop-inventory-route.mjs';

const MAX_BYTES = 16 * 1024 * 1024;
const desktopCredential = /^lnsync1\.[a-f0-9-]{36}\.[A-Za-z0-9_-]{43}$/;

// The enrollment binds this connection to the trusted NAS origin, share
// identity and scoped credential. An unavailable response never means empty.
export async function fetchDesktopNasInventory({ origin, identity, token, ca, signal }) {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Use the enrolled NAS HTTPS origin.');
  }
  if (typeof identity !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,511}$/.test(identity) ||
      typeof token !== 'string' || !desktopCredential.test(token)) {
    throw new Error('An enrolled share identity and desktop read credential are required.');
  }
  signal?.throwIfAborted();
  const timeout = AbortSignal.timeout(30_000);
  signal = signal ? AbortSignal.any([signal,timeout]) : timeout;
  url.pathname = desktopInventoryPath;
  const response = await new Promise((done,fail)=>{
    const req = get(url,{
      ca, minVersion:'TLSv1.2', rejectUnauthorized:true, agent:false, signal,
      headers:{Authorization:'Bearer '+token,Accept:'application/json','Accept-Encoding':'identity'},
    },done);
    req.once('error',fail);
  });
  const encoding = response.headers['content-encoding'];
  if (response.statusCode !== 200 || response.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json' ||
      (encoding && encoding !== 'identity')) {
    response.destroy();
    if (response.statusCode===422 && response.headers['x-lightnas-inventory-status']==='scan-limit') {
      throw Object.assign(new Error('The NAS share exceeds the current desktop inventory limit.'),
        {status:422,code:'NAS_SYNC_SCAN_LIMIT'});
    }
    throw Object.assign(new Error('The NAS did not return an authorized complete inventory.'), {status:response.statusCode});
  }
  const chunks = [];
  let length = 0;
  try {
    for await (const chunk of response) {
      length += chunk.length;
      if (length > MAX_BYTES) throw Object.assign(new Error('NAS inventory exceeded the response size limit.'),
        {code:'NAS_SYNC_SCAN_LIMIT'});
      chunks.push(chunk);
    }
    signal.throwIfAborted();
  } finally { response.destroy(); }
  return readDesktopNasInventory(JSON.parse(Buffer.concat(chunks,length).toString('utf8')),identity);
}
