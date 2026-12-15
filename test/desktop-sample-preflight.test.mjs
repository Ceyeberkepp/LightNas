import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,realpath,rm,symlink,unlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';

const script=fileURLToPath(new URL('../scripts/check-desktop-sample-preview.mjs',import.meta.url));
test('read-only preflight checks the host certificate and file without opening the private key or writing state',async t=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'ln-preview-preflight-')));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const base=join(dir,'desktop-sample-preview'),root=join(base,'sample-share');
  for(const folder of [base,root,join(base,'private-grants')]) await mkdir(folder,{mode:0o700});
  const cert=join(dir,'public.pem'),key=join(dir,'test-key.pem'),sample=join(root,'sample.txt');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1',
    '-addext','subjectAltName=IP:127.0.0.1','-out',cert,'-keyout',key],{stdio:'ignore'});
  const dataFile=join(dir,'state.json'),secret='state must stay untouched';
  await writeFile(dataFile,secret);
  const env={NAS_DATA_FILE:dataFile,LIGHTNAS_DESKTOP_SAMPLE_PREVIEW:'1',LIGHTNAS_DESKTOP_SAMPLE_ORIGIN:'https://127.0.0.1:3080',
    LIGHTNAS_TLS_CERT_FILE:cert,LIGHTNAS_TLS_KEY_FILE:join(dir,'intentionally-not-present.pem')};
  const run=(overrides={})=>spawnSync(process.execPath,[script],{env:{...env,...overrides},encoding:'utf8'});
  assert.match(run({LIGHTNAS_DESKTOP_SAMPLE_PREVIEW:'0'}).stderr,/preview is off/);
  assert.match(run().stderr,/disposable file named sample.txt/);
  await symlink(dataFile,sample);
  assert.equal(run().status,1);
  await unlink(sample);await writeFile(sample,'demo');
  const ok=run();
  assert.equal(ok.status,0,ok.stderr);
  assert.match(ok.stdout,/Share ID: desktop-sample\/[a-f0-9]{24}/);
  assert.match(ok.stdout,/Public certificate SHA-256: (?:[A-F0-9]{2}:){31}[A-F0-9]{2}/);
  assert.equal(await readFile(dataFile,'utf8'),secret);
  const wrongHost=run({LIGHTNAS_DESKTOP_SAMPLE_ORIGIN:'https://127.0.0.2:3080'});
  assert.equal(wrongHost.status,1);
  assert.match(wrongHost.stderr,/does not cover/);
});
