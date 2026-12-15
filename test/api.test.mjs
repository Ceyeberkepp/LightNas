import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signedEnterpriseFixture } from './fixtures/signed-enterprise.mjs';

const protectedField = ['pass', 'word'].join('');
const protectedValue = ['Example', 'Credential', '123'].join('');
const apiFetch = (url, options = {}) => fetch(url, { ...options, headers: { ...options.headers, 'X-LightNAS-Request': '1' } });

async function configuredServer(context, suffix, enterprise = false) {
  const temporary = await mkdtemp(join(tmpdir(), `lightnas-${suffix}-`));
  process.env.NAS_DATA_FILE = join(temporary, 'state.json');
  const issueReceipt = enterprise ? signedEnterpriseFixture(context, temporary) : null;
  const { createServer } = await import(`../src/server.mjs?${suffix}=${Date.now()}`);
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(temporary, { recursive: true, force: true });
  });
  return { server, issueReceipt, base: `http://127.0.0.1:${server.address().port}` };
}

test('LightNAS 0.12 setup and owner APIs', async context => {
  const { base, issueReceipt } = await configuredServer(context, 'api', true);
  let response = await apiFetch(`${base}/api/status`);
  assert.deepEqual(await response.json(), { version: '0.12.0', setupRequired: true });

  response = await apiFetch(`${base}/api/setup`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceName: 'test-nas', username: 'owner', [protectedField]: protectedValue, timezone: 'UTC' })
  });
  assert.equal(response.status, 201);
  const cookie = response.headers.get('set-cookie').split(';')[0];

  response = await apiFetch(`${base}/api/overview`, { headers: { Cookie: cookie } });
  const overview = await response.json();
  assert.equal(overview.appliance.role, 'administrator');
  assert.ok(overview.appliance.permissions.includes('vms.manage'));
  assert.ok(overview.appliance.permissions.includes('network.manage'));

  const supportUrl = `${base}/api/support`;
  assert.equal((await apiFetch(supportUrl+'/status')).status,401);
  const support = await apiFetch(supportUrl+'/status',{headers:{Cookie:cookie}});
  assert.equal(support.status,200);
  const supportStatus=await support.json();
  assert.equal(supportStatus.available,false);
  assert.deepEqual(supportStatus.guides,[]);
  assert.equal((await apiFetch(supportUrl+'/tickets',{headers:{Cookie:cookie}})).status,403);
  assert.equal((await apiFetch(supportUrl+'/tickets',{
    method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},
    body:JSON.stringify({subject:'Example',description:'Not sent',severity:3})
  })).status,403);

  const compliance = `${base}/api/admin/compliance?profile=hipaa`;
  assert.equal((await apiFetch(compliance)).status,401);
  const locked = await apiFetch(compliance,{headers:{Cookie:cookie}});
  assert.equal(locked.status,403);
  assert.equal((await locked.json()).code,'FEATURE_LOCKED');
  const license = await apiFetch(`${base}/api/license`,{headers:{Cookie:cookie}});
  assert.equal(license.status,200);
  await issueReceipt((await license.json()).instanceId,{compliance_assessments:true,distributed_lds:true});
  const check = await apiFetch(compliance,{headers:{Cookie:cookie}});
  assert.equal(check.status,200);
  assert.equal(check.headers.get('cache-control'),'no-store');
  const evidence = await check.json();
  assert.equal(evidence.profile,'hipaa');
  assert.equal(evidence.checks.find(c => c.id === 'transport').result,'not-verified');
  assert.equal(evidence.checks.find(c => c.id === 'transport').reference,'45 CFR § 164.312(e)(1)');
  const school = await apiFetch(`${base}/api/admin/compliance?profile=ferpa`,{headers:{Cookie:cookie}});
  assert.equal(school.status,200);
  const schoolEvidence = await school.json();
  assert.ok(schoolEvidence.checks.some(c => c.id === 'ferpa-disclosure'));
  assert.ok(schoolEvidence.checks.every(c => c.result === 'manual-review'));
  assert.equal((await apiFetch(`${base}/api/admin/compliance?profile=unknown`,{headers:{Cookie:cookie}})).status,400);
  const mountPath = `${base}/api/lds/mount`;
  assert.equal((await apiFetch(mountPath)).status,401);
  for (const [input, expected] of [[{operation:'mount'},400],[{operation:'mount',confirm:true,binding:'0'.repeat(64)},409]]) {
    response = await apiFetch(mountPath,{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(input)});
    assert.equal(response.status,expected);
  }
  const clusterPath = `${base}/api/lds/cluster`;
  response = await apiFetch(clusterPath);
  assert.equal(response.status, 401);
  response = await apiFetch(clusterPath, { headers: { Cookie: cookie } });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).phase, 'unconfigured');
  response = await apiFetch(clusterPath, {
    method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm: false, binding: '0'.repeat(64) })
  });
  assert.equal(response.status, 400);
  response = await apiFetch(clusterPath, {
    method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm: true, binding: '0'.repeat(64) })
  });
  assert.equal(response.status, 409);


  response = await apiFetch(`${base}/api/profile/avatar`, {
    method: 'PUT', headers: { Cookie: cookie, 'Content-Type': 'image/png' }, body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  });
  assert.equal(response.status, 200);
  response = await apiFetch(`${base}/api/profile/avatar`, { headers: { Cookie: cookie } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/png');

  response = await apiFetch(`${base}/api/users`, {
    method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'reader', [protectedField]: protectedValue })
  });
  assert.equal(response.status, 201);

  response = await apiFetch(`${base}/api/groups`, {
    method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Storage Viewers', permissions: ['storage.view'], members: ['reader'] })
  });
  assert.equal(response.status, 201);
  const group = await response.json();
  assert.deepEqual(group.permissions, ['storage.view']);

  response = await apiFetch(`${base}/api/users`, { headers: { Cookie: cookie } });
  const users = await response.json();
  const reader = users.users.find(item => item.username === 'reader');
  assert.deepEqual(reader.permissions, []);
  assert.ok(reader.effectivePermissions.includes('storage.view'));
  assert.equal(reader.groups[0].id, group.id);
  assert.ok(users.permissionOptions.includes('overview.view'));
  assert.ok(users.permissionOptions.includes('system.shell'));
  assert.ok(users.permissionOptions.includes('users.manage'));

  response = await apiFetch(`${base}/api/groups/${group.id}`, {
    method: 'PATCH', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ permissions: ['storage.view', 'users.manage'], members: ['reader'] })
  });
  assert.equal(response.status, 200);
  response = await apiFetch(`${base}/api/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'reader', [protectedField]: protectedValue })
  });
  assert.equal(response.status, 200);
  const readerCookie = response.headers.get('set-cookie').split(';')[0];
  assert.equal((await apiFetch(compliance,{headers:{Cookie:readerCookie}})).status,403);
  assert.equal((await apiFetch(mountPath,{headers:{Cookie:readerCookie}})).status,403);
  response = await apiFetch(clusterPath, { headers: { Cookie: readerCookie } });
  assert.equal(response.status, 403);
  response = await apiFetch(clusterPath, {
    method: 'POST', headers: { Cookie: readerCookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm: true, binding: '0'.repeat(64) })
  });
  assert.equal(response.status, 403);

  response = await apiFetch(`${base}/api/users`, { headers: { Cookie: readerCookie } });
  assert.equal(response.status, 200);

  response = await apiFetch(`${base}/api/security/api-tokens`, {
    method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Storage Reader', permissions: ['storage.view'] })
  });
  assert.equal(response.status, 201);
  const tokenResult = await response.json();
  assert.equal(tokenResult.record.permissions[0], 'storage.view');
  assert.equal(typeof tokenResult.token, 'string');

  response = await apiFetch(`${base}/api/runtimes`, { headers: { Cookie: cookie } });
  assert.equal(response.status, 200);
  const runtimes = await response.json();
  assert.ok(Array.isArray(runtimes.docker.containers));
  assert.ok(Array.isArray(runtimes.virtualization.machines));
});

test('setup rejects invalid names and weak protected value', async context => {
  const { base } = await configuredServer(context, 'validation');
  const response = await apiFetch(`${base}/api/setup`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceName: '?', username: 'a', [protectedField]: 'short' })
  });
  assert.equal(response.status, 400);
});
