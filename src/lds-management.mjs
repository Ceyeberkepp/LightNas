import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { loadClusterConfig, privateFile } from './lds-cluster-config.mjs';
import { ldsWriteQuorum } from './lds-replica-set.mjs';
import { LdsRemoteStore } from './lds-transport.mjs';

const run = promisify(execFile);
const script = fileURLToPath(new URL('../scripts/lds-cluster.sh', import.meta.url));
const probeId = createHash('sha256').update(randomBytes(32)).digest('hex');
async function optional(action) {
  try { return await action(); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function probe(peer, tls) {
  const start = performance.now();
  try {
    await new LdsRemoteStore({ ...peer, tls, timeoutMs: 3000 }).get(probeId);
  } catch (error) {
    // The randomly chosen object does not need to exist. A 404 on the
    // authenticated chunk endpoint proves service access without writing data.
    if (error.code !== 'ENOENT') return { reachable: false };
  }
  return { reachable: true, latencyMs: Math.round(performance.now() - start) };
}

export function createLdsManagement({
  state = process.env.LIGHTNAS_LDS_STATE_DIR,
  load = loadClusterConfig,
  checkPeer = probe,
  initialize = (dir, binding) => run('/bin/bash', [script, dir, 'init', binding], { timeout: 12000, maxBuffer: 16384 })
} = {}) {
  let refreshing, initializing = false;
  async function inspect() {
    if (!state) return { phase: 'unconfigured' };
    let cluster, wal, marker;
    try {
      cluster = await load(state);
      if (cluster.config.mode !== 'namespace') return { phase: 'invalid-config' };
      [wal, marker] = await Promise.all([
        optional(() => lstat(join(state, 'metadata.wal'))),
        optional(() => privateFile(join(state, 'cluster.binding'), 128))
      ]);
    } catch {
      return { phase: 'invalid-config' };
    }
    const bound = marker?.toString() === cluster.binding + '\n';
    const ownedWal = wal?.isFile() && wal.uid === process.getuid() && (wal.mode & 0o077) === 0;
    if ((marker && !bound) || (wal && (!ownedWal || !bound))) return { phase: 'binding-error' };
    const peers = await Promise.all(cluster.config.peers.map(async peer => ({
      id: peer.id, domain: peer.domain, ...await checkPeer(peer, cluster.tls)
    })));
    const reachable = peers.filter(peer => peer.reachable).length;
    return {
      phase: wal ? 'initialized' : 'ready-to-configure',
      cluster: cluster.config.cluster, peers, reachable,
      required: ldsWriteQuorum(peers.length),
      canInitialize: !wal && reachable === peers.length,
      binding: cluster.binding
    };
  }
  function status() {
    if (!refreshing) refreshing = inspect().finally(() => { refreshing = null; });
    return refreshing;
  }
  return {
    status,
    async init(expectedBinding) {
      if (initializing) return { status: 409, error: 'LDS initialization is already in progress.' };
      initializing = true;
      try {
        const current = await inspect();
        if (!current.canInitialize || current.binding !== expectedBinding)
          return { status: 409, error: 'LDS setup changed or a replica is unreachable. Refresh and run the checks again.' };
        try { await initialize(state, current.binding); }
        catch { return { status: 409, error: 'LDS could not initialize. Check the namespace service logs and whether the state directory is in use.' }; }
        const result = await inspect();
        if (result.phase !== 'initialized')
          return { status: 409, error: 'Initialization could not be confirmed. Refresh the cluster status before trying again.' };
        return { status: 201, cluster: result };
      } finally { initializing = false; }
    }
  };
}
