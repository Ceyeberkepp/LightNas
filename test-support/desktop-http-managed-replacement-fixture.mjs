import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {once} from 'node:events';
import {spawnSync} from 'node:child_process';
import {mkdir,mkdtemp,readdir,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {planDesktopSync} from '../desktop/sync-plan.mjs';
import {uploadMissingDesktopFile} from '../desktop/nas-create.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const quote = (version,sha) => '"'+version+'-'+sha+'"';
test('managed HTTP fixture rejects stale writes and revoked grant receipt replays',async t=>{
  const db=new DatabaseSync(':memory:');
  const initial='original', token=randomUUID(), route='/managed-fixture/object';
  let active=true;
  db.exec('CREATE TABLE object(id INTEGER PRIMARY KEY, version INTEGER, sha TEXT, bytes TEXT); CREATE TABLE receipts(id TEXT PRIMARY KEY, expected TEXT, source TEXT)');
  db.prepare('INSERT INTO object VALUES (1,1,?,?)').run(hash(initial),initial);
  const observed=()=>db.prepare('SELECT version,sha,bytes FROM object WHERE id=1').get();
  const server=createServer(async(req,res)=>{
    try {
      if(req.method!=='PUT' || req.url!==route) return res.writeHead(404).end();
      if(req.headers.authorization!=='Bearer '+token || !active) return res.writeHead(403).end();
      const expected=req.headers['if-match'], id=req.headers['idempotency-key'];
      if(!/^"[1-9][0-9]*-[a-f0-9]{64}"$/.test(expected??'') || !/^[a-z0-9-]{1,64}$/.test(id??'')) return res.writeHead(400).end();
      const chunks=[]; let count=0;
      for await(const bytes of req) {
        count+=bytes.length;
        if(count>4096) return res.writeHead(413).end();
        chunks.push(bytes);
      }
      if(!active) return res.writeHead(403).end(); // recheck before transaction, not just admission
      const payload=Buffer.concat(chunks), bytes=payload.toString('utf8'), source=hash(payload);
      if(!Buffer.from(bytes).equals(payload) || req.headers['x-fixture-sha256']!==source) return res.writeHead(422).end();
      db.exec('BEGIN IMMEDIATE');
      let status=500;
      try{
        const previous=db.prepare('SELECT expected,source FROM receipts WHERE id=?').get(id);
        if(previous) status=previous.expected===expected && previous.source===source ? 200 : 409;
        else {
          const row=observed();
          if(quote(row.version,row.sha)!==expected) status=412;
          else {
            const changed=db.prepare('UPDATE object SET version=version+1,sha=?,bytes=? WHERE id=1 AND version=? AND sha=?')
              .run(source,bytes,row.version,row.sha);
            if(changed.changes!==1) throw Error('managed fixture lost version');
            db.prepare('INSERT INTO receipts VALUES (?,?,?)').run(id,expected,source);
            status=201;
          }
        }
        db.exec('COMMIT');
      }catch(e){db.exec('ROLLBACK');throw e;}
      res.writeHead(status).end();
    }catch{res.writeHead(500).end();}
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));db.close();});
  const url='http://127.0.0.1:'+server.address().port+route;
  const etag=quote(1,hash(initial));
  const send=(id,bytes,{auth=token,expected=etag,contentHash=hash(bytes)}={})=>fetch(url,{method:'PUT',headers:{
    Authorization:'Bearer '+auth,'If-Match':expected,'Idempotency-Key':id,'X-Fixture-SHA256':contentHash,
  },body:bytes});
  assert.equal((await send('bad',initial,{auth:'not-approved'})).status,403);
  assert.equal((await send('wrong-hash','unverified',{contentHash:hash(initial)})).status,422);
  const results=await Promise.all([send('first','edit-one'),send('second','edit-two')]);
  assert.deepEqual(results.map(x=>x.status).sort(),[201,412]);
  const winner=results[0].status===201?['first','edit-one']:['second','edit-two'];
  assert.equal(observed().bytes,winner[1]);
  assert.equal((await send(...winner)).status,200);
  assert.equal((await send(winner[0],'different')).status,409);
  assert.equal(observed().version,2);

  const newer='newer remote edit';
  let reviewBytes;
  await t.test('Desktop offline planner preserves the edit after an intervening remote change', async()=>{
    // Test-only bridge consumes actual Desktop plans; the opt-in is a closure
    // created by this fixture, not a capability advertised by the remote server.
    const fixtureCapability=Object.freeze({});
    const inv=value=>({complete:true,files:new Map([['note.txt',hash(value)]])});
    const saved=observed();
    const offline='edited while offline';
    const [candidate]=planDesktopSync({baseline:inv(saved.bytes),local:inv(offline),remote:inv(saved.bytes)});
    assert.equal(candidate.action,'upload');
    let issued=0;
    async function tryManagedEdit(capability,row,bytes){
      if(capability!==fixtureCapability) return uploadMissingDesktopFile({row,client:{}});
      if(row.action!=='upload' || row.path!=='note.txt' || row.remote!==saved.sha || row.local!==hash(bytes))
        return {status:'held'};
      issued++;
      const res=await send('offline-client',bytes,{expected:quote(saved.version,row.remote)});
      if(res.status===412) return {status:'preserve-conflict',reviewBytes:Buffer.from(bytes)};
      if(res.status!==201) throw Error('unexpected managed test response '+res.status);
      return {status:'copied'};
    }
    assert.deepEqual(await tryManagedEdit({enabled:true},candidate,offline),{status:'replacement-not-supported'});
    assert.equal(issued,0);
    assert.equal((await send('remote-peer',newer,{expected:quote(saved.version,saved.sha)})).status,201);
    const held=await tryManagedEdit(fixtureCapability,candidate,offline);
    assert.equal(held.status,'preserve-conflict');
    assert.equal(held.reviewBytes.toString(),offline);
    reviewBytes=held.reviewBytes;
    assert.equal(observed().bytes,newer);
    const [conflict]=planDesktopSync({baseline:inv(saved.bytes),local:inv(offline),remote:inv(newer)});
    assert.equal(conflict.action,'preserve-conflict');
    assert.equal(issued,1);
  });

  await t.test('shipped review copy survives client restart without overwriting either peer',async sub=>{
    const base=await realpath(await mkdtemp(join(tmpdir(),'ln-desktop-managed-review-')));
    sub.after(()=>rm(base,{recursive:true,force:true}));
    const [localRoot,stateDirectory,stagingDirectory,reviewDirectory]=
      ['local','state','staging','review'].map(x=>join(base,x));
    await Promise.all([localRoot,stateDirectory,stagingDirectory,reviewDirectory].map(x=>mkdir(x,{mode:0o700})));
    const file='note.txt', offline=reviewBytes.toString();
    await writeFile(join(localRoot,file),reviewBytes,{flag:'wx',mode:0o600});
    const args={localRoot,stateDirectory,stagingDirectory,reviewDirectory,file,expectedLocal:hash(offline)};
    const moduleUrl=new URL('../desktop/sync-review-copy.mjs',import.meta.url).href;
    const run=()=>spawnSync(process.execPath,['--input-type=module','-e',`
      import {exportDesktopLocalReviewCopy} from ${JSON.stringify(moduleUrl)};
      let input='';
      for await(const chunk of process.stdin) input+=chunk;
      console.log(JSON.stringify(await exportDesktopLocalReviewCopy(JSON.parse(input))));
    `],{input:JSON.stringify(args),encoding:'utf8',timeout:8000});
    const first=run();
    assert.equal(first.status,0,first.stderr);
    assert.deepEqual(JSON.parse(first.stdout),{status:'copied',sha256:hash(offline)});
    const output='Computer copy - note.txt';
    assert.equal(await readFile(join(reviewDirectory,output),'utf8'),offline);
    // A separate process retries after the first worker exits. The original
    // review copy is readable without either worker retaining memory.
    const retry=run();
    assert.equal(retry.status,0,retry.stderr);
    assert.deepEqual(JSON.parse(retry.stdout),{status:'destination-exists'});
    assert.deepEqual(await readdir(reviewDirectory),[output]);
    assert.equal(await readFile(join(reviewDirectory,output),'utf8'),offline);
    assert.equal(await readFile(join(localRoot,file),'utf8'),offline);
    assert.equal(observed().bytes,newer);
  });
  active=false;
  assert.equal((await send(...winner)).status,403);
  assert.equal(observed().bytes,newer);
});
