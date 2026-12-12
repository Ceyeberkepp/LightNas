import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLdsManagement } from '../src/lds-management.mjs';
import { createReplicaServer } from '../src/lds-transport.mjs';

test('setup does nothing unless a private namespace is configured', async () => {
  const unset = createLdsManagement({ state: '' });
  assert.deepEqual(await unset.status(), { phase: 'unconfigured' });
  assert.equal((await unset.init('a'.repeat(64))).status, 409);
  assert.deepEqual(await createLdsManagement({ state: '/not-a-namespace' }).status(), { phase: 'invalid-config' });
});

test('namespace setup uses the real TLS replicas and locked LDS initializer', { timeout: 30000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'lightnas-lds-management-'));
  const servers = [];
  t.after(async () => {
    await Promise.all(servers.filter(s => s.listening).map(s => new Promise((r,j) => s.close(e => e ? j(e) : r()))));
    await rm(root, { recursive: true, force: true });
  });
  const ssl = (...args) => execFileSync('openssl', args, { cwd: root, stdio: 'ignore' });
  ssl('req','-x509','-newkey','rsa:2048','-nodes','-keyout','ca.key','-out','ca.pem','-subj','/CN=LDS test CA','-days','1');
  async function identity(name) {
    ssl('req','-newkey','rsa:2048','-nodes','-keyout',name+'.key','-out',name+'.csr','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1');
    ssl('x509','-req','-in',name+'.csr','-CA','ca.pem','-CAkey','ca.key','-CAcreateserial','-out',name+'.pem','-days','1','-copy_extensions','copy');
    const [ca,cert,key] = await Promise.all(['ca.pem',name+'.pem',name+'.key'].map(f => readFile(join(root,f))));
    return { ca, cert, key, fingerprint: new X509Certificate(cert).fingerprint256 };
  }
  const owner = await identity('owner');
  const state = join(root,'namespace');
  await mkdir(state,{mode:0o700});
  for (const [from,to] of [['ca.pem','ca.pem'],['owner.pem','cert.pem'],['owner.key','key.pem']]) {
    await copyFile(join(root,from),join(state,to));
    await chmod(join(state,to),0o600);
  }
  const peers = [];
  for (let i=0;i<3;i++) {
    const tls = await identity('node'+i);
    const server = createReplicaServer({
      store: { async get() { throw Object.assign(new Error('not found'), {code:'ENOENT'}); },
        async put() { assert.fail('health checks must not write'); } },
      tls, allowedFingerprints:[owner.fingerprint]
    });
    servers.push(server);
    const listening = once(server,'listening');
    server.listen(0,'127.0.0.1');
    await listening;
    peers.push({ id:'node'+i,domain:'rack'+i,url:'https://127.0.0.1:'+server.address().port,fingerprint:tls.fingerprint });
  }
  const config = { version:1,cluster:'lab',mode:'namespace',peers };
  const file = join(state,'cluster.json');
  const save = () => writeFile(file,JSON.stringify(config),{mode:0o600});
  await save();

  const management = createLdsManagement({ state });
  let result = await management.status();
  assert.equal(result.phase,'ready-to-configure');
  assert.equal(result.canInitialize,true);
  assert.equal(result.reachable,3);
  assert.equal(result.required,2);
  assert.ok(result.peers.every(p => !('fingerprint' in p) && !('url' in p)));
  assert.equal((await management.init('0'.repeat(64))).status,409);
  const binding = result.binding;

  const pin = peers[2].fingerprint;
  peers[2].fingerprint = Array(32).fill('00').join(':');
  await save();
  result = await management.status();
  assert.equal(result.reachable,2);
  assert.equal(result.canInitialize,false);
  assert.equal((await management.init(result.binding)).status,409);
  peers[2].fingerprint = pin;
  await save();

  const [first,second] = await Promise.all([management.init(binding),management.init(binding)]);
  assert.deepEqual([first.status,second.status],[201,409]);
  assert.equal(first.cluster.phase,'initialized');
  assert.equal((await management.init(binding)).status,409);

  const closed = once(servers[2],'close');
  servers[2].close();
  await closed;
  result = await management.status();
  assert.equal(result.phase,'initialized');
  assert.equal(result.reachable,2);
  config.cluster = 'changed';
  await save();
  assert.deepEqual(await management.status(),{phase:'binding-error'});
});
