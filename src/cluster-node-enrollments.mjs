import {createPublicKey} from 'node:crypto';
import {constants,lstatSync,openSync,fstatSync,closeSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

const validId=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
const validPin=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const generation=value=>Number.isSafeInteger(value)&&value>=0;
const local=int=>int.uid===process.geteuid()&&(int.mode&0o077)===0;
function canonicalKey(pem){
  if(typeof pem!=='string'||pem.length>1024||!pem.trimStart().startsWith('-----BEGIN PUBLIC KEY-----'))
    throw new TypeError('An Ed25519 public key is required.');
  let key;
  try { key=createPublicKey(pem); } catch { throw new TypeError('An Ed25519 public key is required.'); }
  if(key.asymmetricKeyType!=='ed25519')throw new TypeError('An Ed25519 public key is required.');
  return key.export({type:'spki',format:'pem'});
}

// Only use a dedicated local, service-owned directory. Enrollment is a trusted
// local admin operation; a public management or inventory route cannot call it
// until wired with verified Global Admin authorization and reauthentication.
export function openClusterNodeEnrollments(directory,{authorizeChange}={}){
  if(!isAbsolute(directory)||typeof authorizeChange!=='function')
    throw new TypeError('Private enrollment storage and verified administrator authorization are required.');
  const dir=lstatSync(directory);
  if(!dir.isDirectory()||!local(dir))throw new Error('Use a private service-owned enrollment directory.');
  const name=join(directory,'node-enrollments.sqlite3');
  const fd=openSync(name,constants.O_RDWR|constants.O_CREAT|constants.O_NOFOLLOW|constants.O_NONBLOCK,0o600);
  try{
    const st=fstatSync(fd);
    if(!st.isFile()||!local(st)||st.nlink!==1)throw new Error('Unsafe enrollment database.');
  }finally{closeSync(fd);}
  const db=new DatabaseSync(name);
  try{
    db.exec(`PRAGMA busy_timeout=2500; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS enrollment_history (
        node_id TEXT NOT NULL, generation INTEGER NOT NULL CHECK(generation>0),
        fingerprint TEXT UNIQUE, public_key TEXT UNIQUE,
        CHECK((fingerprint IS NULL)=(public_key IS NULL)),
        PRIMARY KEY(node_id,generation)
      ) STRICT;`);
    const current=db.prepare('SELECT * FROM enrollment_history WHERE node_id=? ORDER BY generation DESC LIMIT 1');
    const byPin=db.prepare(`SELECT e.* FROM enrollment_history e
      WHERE e.fingerprint=? AND NOT EXISTS(SELECT 1 FROM enrollment_history n
        WHERE n.node_id=e.node_id AND n.generation>e.generation)`);
    const oldPin=db.prepare('SELECT 1 FROM enrollment_history WHERE fingerprint=?');
    const oldKey=db.prepare('SELECT 1 FROM enrollment_history WHERE public_key=?');
    const historyCount=db.prepare('SELECT count(*) AS count FROM enrollment_history');
    const nodeCount=db.prepare('SELECT count(DISTINCT node_id) AS count FROM enrollment_history');
    const insert=db.prepare('INSERT INTO enrollment_history(node_id,generation,fingerprint,public_key) VALUES(?,?,?,?)');
    const project=row=>row?{
      nodeId:row.node_id,generation:row.generation,active:row.fingerprint!==null,
      fingerprint:row.fingerprint,publicKey:row.public_key
    }:null;
    async function mutate(context,{nodeId,expectedGeneration,fingerprint,publicKey},revoke){
      if(!validId(nodeId)||!generation(expectedGeneration)||expectedGeneration>=Number.MAX_SAFE_INTEGER||
        (!revoke&&!validPin(fingerprint)))throw new TypeError('Invalid enrollment request.');
      if(await authorizeChange(context)!==true)return {changed:false,reason:'forbidden'};
      const key=revoke?null:canonicalKey(publicKey);
      db.exec('BEGIN IMMEDIATE');
      let committed=false;
      try{
        const row=current.get(nodeId);
        if((row?.generation??0)!==expectedGeneration)return {changed:false,reason:'stale'};
        if(revoke&&(!row||row.fingerprint===null))return {changed:false,reason:'inactive'};
        if(!revoke&&(oldKey.get(key)||oldPin.get(fingerprint)))return {changed:false,reason:'credentials-already-used'};
        // Reserve one tombstone per known node even if the enrollment quota
        // is exhausted, so disabling an existing node never depends on quota.
        if(!revoke&&(historyCount.get().count>=16384||(!row&&nodeCount.get().count>=512)))
          return {changed:false,reason:'capacity'};
        insert.run(nodeId,expectedGeneration+1,revoke?null:fingerprint,key);
        db.exec('COMMIT');
        committed=true;
        return {changed:true,generation:expectedGeneration+1};
      }finally{if(!committed)db.exec('ROLLBACK');}
    }
    return {
      getEnrollment:id=>validId(id)?project(current.get(id)):null,
      lookupPeer:pin=>validPin(pin)?project(byPin.get(pin)):null,
      enroll:(context,input)=>mutate(context,input,false),
      revoke:(context,input)=>mutate(context,input,true),
      close:()=>db.close()
    };
  }catch(error){db.close();throw error;}
}
