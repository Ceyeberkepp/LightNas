import net from 'node:net';

const socketPath = process.env.LIGHTNAS_HOST_SOCKET || '/run/lightnas/host-agent.sock';

function operationError(message, status = 409) {
  return Object.assign(new Error(message), { status });
}

async function request(action, data = undefined, timeout = 30000, onProgress) {
  return await new Promise((resolve, reject) => {
    const socket = net.createConnection({ path: socketPath });
    let buffer = '';
    socket.setEncoding('utf8');
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      error ? reject(error) : resolve(value);
    };
    socket.setTimeout(timeout, () => finish(operationError('Local LightNAS host agent timed out.')));
    socket.on('error', error => finish(operationError(`Local LightNAS host agent is unavailable: ${error.message}`)));
    socket.on('connect', () => socket.write(`${JSON.stringify({ action, ...(data ? { data } : {}), ...(onProgress ? {progress:true} : {}) })}\n`));
    socket.on('data', chunk => {
      buffer += chunk.toString('utf8');
      if (buffer.length > 1024 * 1024) return finish(operationError('Local host agent returned too much data.'));
      for (let newline; (newline = buffer.indexOf('\n')) >= 0;) {
        const frame = buffer.slice(0,newline);
        buffer=buffer.slice(newline+1);
        try {
          const response = JSON.parse(frame);
          if (response?.progress && onProgress) {
            try { onProgress(response.progress.percent,response.progress.stage); } catch {}
            continue;
          }
          if (!response?.ok) return finish(operationError(response?.error || 'Local host operation failed.', response?.code === 'forbidden' ? 403 : 409));
          return finish(null, response.data);
        } catch (error) {
          return finish(operationError(`Local host agent returned invalid data: ${error.message}`));
        }
      }
    });
    socket.on('end', () => { if (!settled) finish(operationError('Local host agent closed before replying.')); });
  });
}

export async function localContainerSummary() {
  return await request('container-summary', undefined, 10000);
}

export async function localContainerInventory() {
  return await request('container-inventory');
}

export async function localCreateContainer(input, onProgress) {
  return await request('container-create', input, 35 * 60 * 1000, onProgress);
}

export async function localManageContainer(id, action, options = {}) {
  return await request('container-action', { id, action, ...options }, 2 * 60 * 1000);
}

export async function localUpdateContainer(input) {
  return await request('container-update', input, 60000);
}

export async function localNetworkInventory() {
  return await request('network-inventory');
}

export async function localNetworkAction(input) {
  return await request('network-action', input, 60000);
}

export async function localSmsInventory() {
  return await request('sms-inventory', undefined, 15000);
}

export async function localSendSms(input) {
  return await request('sms-send', input, 30000);
}

export async function localSetTimezone(timezone) {
  return await request('time-set', { timezone }, 30000);
}

export async function localTimeStatus() {
  return await request('time-status', undefined, 15000);
}


export async function localProvisionNetworkShare(input) {
  return await request('share-provision', input, 60000);
}

export async function localRepairNetworkShares(shares = [], adminUsername = '') {
  return await request('share-repair', { shares, adminUsername }, 60000);
}

export async function localSyncShareAdministrator(input) {
  return await request('share-admin-sync', input, 60000);
}

export async function localRemoveNetworkShare(input) {
  return await request('share-remove', input, 60000);
}

export async function localPrepareStoragePool(input) {
  return await request('storage-prepare', input, 60000);
}

export async function localPrepareVmStorageAccess(input) {
  return await request('vm-storage-access', input, 60000);
}

export async function localPrepareVmIsoAccess(input) {
  return await request('vm-iso-access', input, 60000);
}

export async function localApplianceHealth() {
  return await request('appliance-health', undefined, 60000);
}

export async function localRepairNestedLibvirt() {
  return await request('nested-libvirt-repair', undefined, 60000);
}

export async function localApplianceRepair() {
  return await request('appliance-repair', undefined, 15 * 60 * 1000);
}

export async function localSoftwareStatus(fetch = false) {
  return await request('software-status', { fetch: Boolean(fetch) }, fetch ? 60000 : 15000);
}

export async function localSoftwareUpdate() {
  return await request('software-update', {}, 30000);
}

export async function localNodeConsoleSocket() {
  return await new Promise((resolve, reject) => {
    const socket = net.createConnection({ path: socketPath });
    let buffer = Buffer.alloc(0);
    let settled = false;
    const fail = error => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(error);
    };
    const onData = chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > 128 * 1024) return fail(operationError('Local node shell handshake was too large.'));
      const newline = buffer.indexOf(10);
      if (newline < 0) return;
      let response;
      try { response = JSON.parse(buffer.subarray(0, newline).toString('utf8')); }
      catch { return fail(operationError('Local node shell returned an invalid handshake.')); }
      if (!response?.ok) return fail(operationError(response?.error || 'Unable to open the LightNAS node shell.', response?.code === 'forbidden' ? 403 : 409));
      const remaining = buffer.subarray(newline + 1);
      settled = true;
      socket.off('data', onData);
      socket.setTimeout(0);
      socket.pause();
      if (remaining.length) socket.unshift(remaining);
      resolve(socket);
    };
    socket.setTimeout(15000, () => fail(operationError('LightNAS node shell timed out.')));
    socket.on('error', error => fail(operationError(`LightNAS node shell is unavailable: ${error.message}`)));
    socket.on('connect', () => socket.write(`${JSON.stringify({ action: 'node-console' })}\n`));
    socket.on('data', onData);
    socket.on('end', () => { if (!settled) fail(operationError('LightNAS node shell closed before the terminal opened.')); });
  });
}

export async function localContainerConsoleSocket(id, dimensions={}) {
  const name = String(id || '');
  if (!/^[A-Za-z][A-Za-z0-9-]{1,39}$/.test(name)) throw Object.assign(new Error('Invalid system container name.'), { status: 400 });
  return await new Promise((resolve, reject) => {
    const socket = net.createConnection({ path: socketPath });
    let buffer = Buffer.alloc(0);
    let settled = false;
    const fail = error => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(error);
    };
    const onData = chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > 128 * 1024) return fail(operationError('Local container console handshake was too large.'));
      const newline = buffer.indexOf(10);
      if (newline < 0) return;
      let response;
      try { response = JSON.parse(buffer.subarray(0, newline).toString('utf8')); }
      catch { return fail(operationError('Local container console returned an invalid handshake.')); }
      if (!response?.ok) return fail(operationError(response?.error || 'Unable to open container terminal.', response?.code === 'forbidden' ? 403 : 409));
      const remaining = buffer.subarray(newline + 1);
      settled = true;
      socket.off('data', onData);
      socket.setTimeout(0);
      // The host agent switches this same stream from its JSON handshake to
      // raw RFB bytes. Pause before handing it to the WebSocket bridge so the
      // VNC banner or first framebuffer cannot be emitted with no listener.
      socket.pause();
      if (remaining.length) socket.unshift(remaining);
      resolve(socket);
    };
    socket.setTimeout(15000, () => fail(operationError('Local container console timed out.')));
    socket.on('error', error => fail(operationError(`Local container console is unavailable: ${error.message}`)));
    socket.on('connect', () => socket.write(`${JSON.stringify({ action: 'container-console', data: { id: name, cols: dimensions.cols, rows: dimensions.rows } })}\n`));
    socket.on('data', onData);
    socket.on('end', () => { if (!settled) fail(operationError('Local container console closed before the terminal opened.')); });
  });
}


export async function localContainerCommand(id, command) {
  const name = String(id || '');
  const text = String(command || '');
  if (!/^[A-Za-z][A-Za-z0-9-]{1,39}$/.test(name)) throw Object.assign(new Error('Invalid system container name.'), { status: 400 });
  if (!text.trim()) throw Object.assign(new Error('Enter a command.'), { status: 400 });
  if (text.length > 8192 || text.includes('\0')) throw Object.assign(new Error('Command is too long or contains invalid data.'), { status: 400 });
  return await request('container-exec', { id: name, command: text }, 125000);
}


export async function localVmConsoleSocket(id) {
  const name = String(id || '');
  if (!/^[A-Za-z][A-Za-z0-9-]{1,39}$/.test(name)) throw Object.assign(new Error('Invalid VM name.'), { status: 400 });
  return await new Promise((resolve, reject) => {
    const socket = net.createConnection({ path: socketPath });
    let buffer = Buffer.alloc(0);
    let settled = false;
    const fail = error => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(error);
    };
    const onData = chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > 128 * 1024) return fail(operationError('Local VM console handshake was too large.'));
      const newline = buffer.indexOf(10);
      if (newline < 0) return;
      let response;
      try { response = JSON.parse(buffer.subarray(0, newline).toString('utf8')); }
      catch { return fail(operationError('Local VM console returned an invalid handshake.')); }
      if (!response?.ok) return fail(operationError(response?.error || 'Unable to open local VM console.', response?.code === 'forbidden' ? 403 : 409));
      const remaining = buffer.subarray(newline + 1);
      settled = true;
      socket.off('data', onData);
      socket.setTimeout(0);
      if (remaining.length) socket.unshift(remaining);
      resolve(socket);
    };
    socket.setTimeout(3500, () => fail(operationError('Local VM console timed out.')));
    socket.on('error', error => fail(operationError(`Local VM console is unavailable: ${error.message}`)));
    socket.on('connect', () => socket.write(`${JSON.stringify({ action: 'vm-console', data: { id: name } })}\n`));
    socket.on('data', onData);
    socket.on('end', () => { if (!settled) fail(operationError('Local VM console closed before the session opened.')); });
  });
}


export async function localLdsLiveMount(operation, binding) {
  return operation ? request('lds-mount-change', operation === 'mount' ? {operation,binding} : {operation}, 65000) : request('lds-mount-status', undefined, 8000);
}
