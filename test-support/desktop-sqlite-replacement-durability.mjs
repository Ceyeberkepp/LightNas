import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// Disposable managed-object fixture only. No product or ordinary files are opened.
const hash = bytes=>createHash('sha256').update(bytes).digest('hex');
const request = (id,version,previous,bytes)=>({id,version,previous,bytes,sha:hash(bytes)});
function publish(db, input, interrupt=false) {
  if (hash(input.bytes)!==input.sha) return 'invalid-source';
  db.exec('BEGIN IMMEDIATE');
  let committed=false;
  try {
    const prior=db.prepare('SELECT expected, previous, source FROM receipts WHERE id=?').get(input.id);
    if (prior) return prior.expected===input.version && prior.previous===input.previous &&
      prior.source===input.sha ? 'already-committed' : 'request-conflict';
    const update=db.prepare('UPDATE object SET generation=generation+1, bytes=?, digest=? WHERE generation=? AND digest=?');
    if (update.run(input.bytes,input.sha,input.version,input.previous).changes!==1) return 'stale';
    if (interrupt) throw Error('interrupted before receipt');
    db.prepare('INSERT INTO receipts VALUES (?,?,?,?)').run(input.id,input.version,input.previous,input.sha);
    db.exec('COMMIT');
    committed=true;
    return 'committed';
  } finally {
    if(!committed) db.exec('ROLLBACK');
  }
}
test('SQLite commits a version and receipt together; restart never retries against a newer edit',t=>{
  const dir=mkdtempSync(join(tmpdir(),'ln-desktop-cas-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'managed-fixture.sqlite');
  const a=new DatabaseSync(path), b=new DatabaseSync(path);
  try {
    a.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE object(generation INTEGER, bytes BLOB, digest TEXT); CREATE TABLE receipts(id TEXT PRIMARY KEY,expected INTEGER,previous TEXT,source TEXT)');
    a.prepare('INSERT INTO object VALUES (1,?,?)').run('start',hash('start'));
    const one=request('one',1,hash('start'),'first');
    assert.throws(()=>publish(a,one,true),/interrupted/);
    assert.equal(b.prepare('SELECT generation FROM object').get().generation,1);
    assert.equal(publish(b,one),'committed');
    assert.equal(publish(a,request('competing',1,hash('start'),'old edit')),'stale');
    assert.equal(publish(a,request('two',2,hash('first'),'newer edit')),'committed');
  } finally {a.close();b.close();}
  const reopened=new DatabaseSync(path);
  try {
    assert.equal(publish(reopened,request('one',1,hash('start'),'first')),'already-committed');
    assert.equal(publish(reopened,request('one',1,hash('start'),'different')),'request-conflict');
    const row=reopened.prepare('SELECT * FROM object').get();
    assert.deepEqual({...row},{generation:3,bytes:'newer edit',digest:hash('newer edit')});
  }finally {reopened.close();}
});
