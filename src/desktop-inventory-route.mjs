import { authorizeDesktopRead } from './desktop-read-grant.mjs';
import { buildDesktopNasInventory } from './desktop-nas-inventory.mjs';

export const desktopInventoryPath = '/api/desktop-sync/inventory';

function send(res, status, body, extra = {}) {
  if (res.destroyed) return;
  res.writeHead(status, {
    'Content-Type':'application/json; charset=utf-8',
    'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff', ...extra,
  });
  res.end(JSON.stringify(body));
}

// Mount this handler once on a verified HTTPS listener. Caller supplies persisted
// grant and current ACL lookup functions. No generic Files credentials accepted.
export function createDesktopInventoryRoute({ lookupRecord, lookupScope, maxBytes = 256 * 1024 ** 2 }) {
  let running = false;
  return async (req,res) => {
    if (req.url?.split('?')[0] !== desktopInventoryPath) return false;
    if (req.socket.encrypted !== true) {
      send(res,403,{error:'Desktop sync requires HTTPS.'});
      return true;
    }
    if (req.method !== 'GET') {
      send(res,405,{error:'Method not allowed.'},{Allow:'GET'});
      return true;
    }
    if (req.url !== desktopInventoryPath) {
      send(res,400,{error:'Inventory accepts no path or share overrides.'});
      return true;
    }
    const header = req.headers.authorization;
    const secret = typeof header === 'string' && /^Bearer /i.test(header) ? header.slice(7) : null;
    const check = () => authorizeDesktopRead({ secret, operation:'inventory', lookupRecord, lookupScope });
    let scope;
    try { scope = await check(); }
    catch {
      send(res,503,{error:'Desktop authorization could not be checked.'});
      return true;
    }
    if (!scope) {
      send(res,403,{error:'Desktop access to the share is not authorized.'});
      return true;
    }
    if (res.destroyed) return true;
    if (running) {
      send(res,429,{error:'A desktop inventory is already running.'},{'Retry-After':'5'});
      return true;
    }
    running = true;
    const disconnected = new AbortController();
    const abort = () => disconnected.abort();
    res.once('close',abort);
    try {
      const doc = await buildDesktopNasInventory({
        authorizedScope:scope, maxBytes,
        signal:AbortSignal.any([disconnected.signal,AbortSignal.timeout(20_000)]),
      });
      if (res.destroyed) return true;
      const current = await check();
      if (current?.identity !== scope.identity || current.root !== scope.root) {
        send(res,403,{error:'Desktop access to the share changed during the scan.'});
      } else {
        send(res,200,doc);
      }
    } catch (error) {
      if (error?.code==='SYNC_SCAN_LIMIT') {
        send(res,422,{error:'Share exceeds the current desktop inventory limit.'},
          {'X-LightNAS-Inventory-Status':'scan-limit'});
      } else {
        send(res,503,{error:'A complete inventory was not available. No changes were applied.'});
      }
    } finally {
      res.off('close',abort);
      running = false;
    }
    return true;
  };
}
