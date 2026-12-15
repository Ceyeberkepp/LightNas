import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { request as httpsRequest } from 'node:https';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signedEnterpriseFixture } from './fixtures/signed-enterprise.mjs';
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
  const previousDataFile = process.env.NAS_DATA_FILE;
  let server;
  context.after(async () => {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    if (previousDataFile === undefined) delete process.env.NAS_DATA_FILE;
    else process.env.NAS_DATA_FILE = previousDataFile;
    await rm(directory, {recursive:true,force:true});
  });
  const certPath = join(directory,'cert.pem');
  const keyPath = join(directory,'key.pem');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
    '-addext','subjectAltName=IP:127.0.0.1','-keyout',keyPath,'-out',certPath],{stdio:'ignore'});
  const [cert,key] = await Promise.all([readFile(certPath),readFile(keyPath)]);
  process.env.NAS_DATA_FILE = join(directory,'state.json');
  const issueReceipt = signedEnterpriseFixture(context, directory);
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
  const license = await request(server,cert,'TLSv1.3','/api/license',{cookie});
  assert.equal(license.status,200);
  await issueReceipt(license.body.instanceId,{compliance_assessments:true});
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
