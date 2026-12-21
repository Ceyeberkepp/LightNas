import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:https';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { withVerifiedNasDownload } from '../desktop/nas-download.mjs';

const content=Buffer.from([0,1,255,128,20]);
const sha256=createHash('sha256').update(content).digest('hex');
async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'ln-tls-download-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1',
    '-addext','subjectAltName=IP:127.0.0.1','-keyout',join(dir,'key'),'-out',join(dir,'cert')],{stdio:'ignore'});
  const cert=await readFile(join(dir,'cert')), requests=[];
  let status=200;
  const server=createServer({key:await readFile(join(dir,'key')),cert},(req,res)=>{
    requests.push({url:req.url,auth:req.headers.authorization});
    if(status===302)return res.writeHead(status,{Location:'https://127.0.0.1:1/other-host'}).end();
    res.writeHead(req.headers.authorization==='Bearer fixture-read-token'?status:401).end(content);
  });
  await new Promise((done,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',done);});
  t.after(()=>new Promise(done=>server.close(done)));
  return {options:{origin:'https://127.0.0.1:'+server.address().port, token:'fixture-read-token', ca:cert,
    file:'Photos/a+b.jpg',sha256,size:content.length,stagingDirectory:dir}, requests, setStatus:value=>{status=value;}};
}
test('real TLS fetches only the planned path and releases verified bytes for consumption',async t=>{
  const {options,requests}=await fixture(t);
  let staged;
  const bytes=await withVerifiedNasDownload(options,async ({path})=>{staged=path;return readFile(path);});
  assert.deepEqual(bytes,content);
  assert.deepEqual(requests,[{url:'/api/desktop-sync/download?path=Photos%2Fa%2Bb.jpg',auth:'Bearer fixture-read-token'}]);
  await assert.rejects(readFile(staged),{code:'ENOENT'});
});
test('rejects bad hashes, wrong size, unauthorized access and redirects before use',async t=>{
  const {options,setStatus,requests}=await fixture(t);
  const never=()=>assert.fail('unverified bytes consumed');
  await assert.rejects(withVerifiedNasDownload({...options,sha256:'0'.repeat(64)},never),/did not match/);
  await assert.rejects(withVerifiedNasDownload({...options,size:1},never),/more data/);
  await assert.rejects(withVerifiedNasDownload({...options,token:'not-authorized'},never),/authorized/);
  setStatus(302);
  await assert.rejects(withVerifiedNasDownload(options,never),/authorized/);
  assert.equal(requests.length,4);
  assert.deepEqual((await readdir(options.stagingDirectory)).sort(),['cert','key']);
});
test('rejects HTTP and untrusted TLS without sending an authorization header',async t=>{
  const {options,requests}=await fixture(t);
  const never=()=>assert.fail('unverified bytes consumed');
  await assert.rejects(withVerifiedNasDownload({...options,origin:options.origin.replace('https:','http:')},never),/HTTPS/);
  await assert.rejects(withVerifiedNasDownload({...options,ca:undefined},never),/self.signed certificate/i);
  assert.equal(requests.length,0);
});
