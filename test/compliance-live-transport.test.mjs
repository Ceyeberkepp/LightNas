import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { request as httpsRequest } from 'node:https';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { complianceReadiness } from '../src/compliance-readiness.mjs';

function request(server, ca, version, path, {cookie, body} = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = httpsRequest({
      hostname:'127.0.0.1', port:server.address().port, path,
      method:payload ? 'POST' : 'GET', ca, minVersion:version, maxVersion:version,
      agent:false,
      headers:{
        'X-LightNAS-Request':'1',
        ...(payload ? {'Content-Type':'application/json','Content-Length':payload.length} : {}),
        ...(cookie ? {Cookie:cookie} : {})
      }
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        try { resolve({status:res.statusCode, headers:res.headers, body:JSON.parse(Buffer.concat(chunks))}); }
        catch (error) { reject(error); }
      });
    });
    req.setTimeout(10000, () => req.destroy(new Error('Local HTTPS request timed out')));
    req.on('error', reject);
    req.end(payload);
  });
}

test('administrator readiness API reports real TLS 1.2 and 1.3 handshakes', async context => {
  const directory = await mkdtemp(join(tmpdir(),'lightnas-compliance-tls-'));
  const {privateKey,publicKey} = generateKeyPairSync('ed25519');
  const receiptPath = join(directory,'receipt.json');
  const environment = {
    NAS_DATA_FILE: join(directory,'state.json'),
    NAS_SHARE_ROOT: join(directory,'shares'),
    LIGHTNAS_HOST_SOCKET: join(directory,'absent-host.sock'),
    LIGHTNAS_STORAGE_AGENT_SOCKET: join(directory,'absent-storage-agent.sock'),
    LIGHTNAS_LICENSE_RECEIPT: receiptPath,
    LIGHTNAS_LICENSE_PUBLIC_KEY_PEM: publicKey.export({type:'spki',format:'pem'}),
    LIGHTNAS_LICENSE_SERVER_URL: '',
    LIGHTNAS_UPDATE_MANIFEST_URL: '',
  };
  const previous = Object.fromEntries(Object.keys(environment).map(key => [key,process.env[key]]));
  Object.assign(process.env,environment);
  let server;
  context.after(async () => {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    for (const [key,value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(directory, {recursive:true,force:true});
  });
  const certPath = join(directory,'cert.pem');
  const keyPath = join(directory,'key.pem');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
    '-addext','subjectAltName=IP:127.0.0.1','-keyout',keyPath,'-out',certPath],{stdio:'ignore'});
  const [cert,key] = await Promise.all([readFile(certPath),readFile(keyPath)]);
  const { createServer } = await import('../src/server.mjs');
  server = createServer({tls:{cert,key,minVersion:'TLSv1.2'}});
  await new Promise((resolve,reject) => server.once('error',reject).listen(0,'127.0.0.1',resolve));
  const path = '/api/admin/compliance?profile=hipaa';
  assert.equal((await request(server,cert,'TLSv1.3',path)).status,401);
  const setup = await request(server,cert,'TLSv1.3','/api/setup',{body:{
    deviceName:'compliance-lab',username:'owner',password:['Example','Credential','123'].join(''),timezone:'UTC'
  }});
  assert.equal(setup.status,201);
  const cookie = setup.headers['set-cookie'][0].split(';')[0];
  const blocked = await request(server,cert,'TLSv1.3',path,{cookie});
  assert.equal(blocked.status,403);
  assert.equal(blocked.body.code,'FEATURE_LOCKED');
  const license = await request(server,cert,'TLSv1.3','/api/license',{cookie});
  assert.equal(license.status,200);
  assert.ok(license.body.instanceId);
  async function installReceipt(features) {
    const payload = Buffer.from(JSON.stringify({instanceId:license.body.instanceId,
      edition:'enterprise',expiresAt:new Date(Date.now()+300000).toISOString(),features}));
    await writeFile(receiptPath,JSON.stringify({payload:payload.toString('base64url'),
      signature:sign(null,payload,privateKey).toString('base64url')}),{mode:0o600});
  }
  await installReceipt({branding:true});
  const otherFeature = await request(server,cert,'TLSv1.3',path,{cookie});
  assert.equal(otherFeature.status,403);
  assert.equal(otherFeature.body.code,'FEATURE_LOCKED');
  await installReceipt({compliance_assessments:true});
  for (const version of ['TLSv1.2','TLSv1.3']) {
    const scan = await request(server,cert,version,path,{cookie});
    assert.equal(scan.status,200);
    const finding = scan.body.checks.find(check => check.id === 'transport');
    assert.equal(finding.method,'live-connection');
    assert.equal(finding.result,'observed');
    assert.ok(finding.evidence.includes('negotiated ' + version));
    assert.match(finding.evidence,/Other clients, protocols, certificates and proxy settings were not tested/);
  }
});

test('transport evidence fails closed for plaintext and unknown protocols', () => {
  const finding = evidence => complianceReadiness('baseline',evidence).checks.find(check => check.id === 'transport');
  assert.equal(finding({directTls:false,negotiatedTls:'TLSv1.3'}).result,'not-verified');
  assert.equal(finding({directTls:true,negotiatedTls:'untrusted-value'}).result,'not-verified');
  assert.doesNotMatch(finding({directTls:true,negotiatedTls:'untrusted-value'}).evidence,/untrusted-value/);
  assert.equal(finding({directTls:true,negotiatedTls:'TLSv1.1'}).result,'gap');
});
