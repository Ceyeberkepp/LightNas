import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LdsChunkStore} from '../src/lds-chunk-store.mjs';
import {openReplicatedNamespace} from '../src/lds-replicated-namespace.mjs';
import {createLdsMountContract,LDS_MAX_WRITE} from '../src/lds-mount-contract.mjs';

test('explicit writable protocol commits durable quorum, preserves snapshots and rejects stale inodes',async()=>{
 const root=await mkdtemp(join(tmpdir(),'lds-writable-'));
 const offline=new Set(),nodes=[];
 let ns;
 try{
  for(let i=0;i<3;i++){
   const storage=await new LdsChunkStore(join(root,'n'+i)).init();
   nodes.push({id:'n'+i,domain:'d'+i,store:{
    put:bytes=>offline.has(i)?Promise.reject(Error('offline')):storage.put(bytes),
    get:id=>offline.has(i)?Promise.reject(Error('offline')):storage.get(id)
   }});
  }
  const wal=join(root,'metadata.wal');
  ns=await openReplicatedNamespace(wal,nodes);
  let rpc=createLdsMountContract(ns,{writable:true});
  assert.throws(()=>createLdsMountContract(ns,{snapshot:'old',writable:true}),{code:'EINVAL'});
  for (const invalid of ['/\ud800','/'+ 'é'.repeat(128),'/'+Array(17).fill('x'.repeat(250)).join('/')]) {
   await assert.rejects(ns.create(invalid),{code:'EINVAL'});
   await assert.rejects(ns.mkdir(invalid),{code:'EINVAL'});
  }
  assert.deepEqual(await ns.readdir('/'),[]);
  const appendFile=await rpc({op:'create',path:'/append'});
  const appendReq={op:'append',path:'/append',id:appendFile.id,data:'dGFpbA=='};
  await assert.rejects(rpc({...appendReq,offset:0}),{code:'EINVAL'});
  await assert.rejects(rpc({...appendReq,id:'wrong-inode'}),{code:'ESTALE'});
  await assert.rejects(createLdsMountContract(ns)(appendReq),{code:'EROFS'});
  await rpc({op:'write',path:'/append',id:appendFile.id,offset:0,data:'aGVhZA=='});
  assert.deepEqual(await Promise.all([
    ns.appendRange('/append',Buffer.from('-'),{expectedId:appendFile.id}),
    rpc(appendReq),
    ns.appendRange('/append',Buffer.from('!'),{expectedId:appendFile.id})
  ]),[undefined,{length:4},undefined]);
  assert.equal((await ns.read('/append')).toString(),'head-tail!');
  await rpc({op:'unlink',path:'/append',id:appendFile.id});
  const dir=await rpc({op:'mkdir',path:'/data'});
  const file=await rpc({op:'create',path:'/data/file'});
  const write=(data,offset=0,id=file.id)=>rpc({op:'write',path:'/data/file',id,offset,data:Buffer.from(data).toString('base64')});
  assert.equal((await rpc({op:'getattr',path:'/data/file'})).mode,0o100600);
  assert.equal((await rpc({op:'getattr',path:'/data'})).mode,0o40700);
  offline.add(2);
  assert.equal((await write('original')).length,8);
  await ns.createSnapshot('old');
  await assert.rejects(rpc({op:'create',path:'/data/file'}),{code:'EEXIST'});
  offline.add(1);
  await assert.rejects(write('not committed'),/quorum unavailable/);
  await assert.rejects(rpc({...appendReq,path:'/data/file',id:file.id}),/quorum unavailable/);
  assert.equal((await ns.read('/data/file')).toString(),'original');
  offline.delete(1);
  await write('XX',2);
  await rpc({op:'truncate',path:'/data/file',id:file.id,size:5});
  assert.equal((await ns.read('/data/file')).toString(),'orXXi');
  assert.equal((await ns.snapshotRead('old','/data/file')).toString(),'original');
  await assert.rejects(rpc({op:'rmdir',path:'/data',id:dir.id}),{code:'ENOTEMPTY'});
  const dest=await rpc({op:'create',path:'/data/dest'});
  await assert.rejects(rpc({op:'rename',path:'/data/file',id:file.id,to:'/data/dest',noReplace:true}),{code:'EEXIST'});
  await rpc({op:'unlink',path:'/data/dest',id:dest.id});
  await rpc({op:'rename',path:'/data/file',id:file.id,to:'/data/dest',noReplace:true});
  const replacement=await rpc({op:'create',path:'/data/file'});
  await assert.rejects(write('wrong inode'),{code:'ESTALE'});
  await assert.rejects(rpc({op:'truncate',path:'/data/file',id:file.id,size:4}),{code:'ESTALE'});
  await assert.rejects(rpc({op:'unlink',path:'/data/file',id:file.id}),{code:'ESTALE'});
  assert.notEqual(replacement.id,file.id);
  await assert.rejects(rpc({op:'read',path:'/data/file',id:file.id,offset:0,length:8}),{code:'ESTALE'});
  await assert.rejects(rpc({op:'read',path:'/data/file',offset:0,length:8}),{code:'EINVAL'});
  assert.equal((await rpc({op:'read',path:'/data/file',id:replacement.id,offset:0,length:8})).length,0);
  assert.equal(Buffer.from((await rpc({op:'read',path:'/data/dest',id:file.id,offset:0,length:8})).data,'base64').toString(),'orXXi');
  assert.equal((await ns.read('/data/file')).length,0);
  await ns.close();ns=await openReplicatedNamespace(wal,nodes);
  rpc=createLdsMountContract(ns,{writable:true});
  assert.equal((await ns.read('/data/dest')).toString(),'orXXi');
  assert.equal((await ns.snapshotRead('old','/data/file')).toString(),'original');
  await rpc({op:'unlink',path:'/data/file',id:replacement.id});
  await rpc({op:'unlink',path:'/data/dest',id:file.id});
  await rpc({op:'rmdir',path:'/data',id:dir.id});
  assert.deepEqual(await ns.readdir('/'),[]);
  const newDir=await rpc({op:'mkdir',path:'/data'});
  await rpc({op:'create',path:'/data/private'});
  await assert.rejects(rpc({op:'readdir',path:'/data',id:dir.id}),{code:'ESTALE'});
  await assert.rejects(rpc({op:'readdir',path:'/data'}),{code:'EINVAL'});
  assert.deepEqual(await rpc({op:'readdir',path:'/data',id:newDir.id}),{entries:[{name:'private',type:'file'}],next:null});
 }finally{await ns?.close();await rm(root,{recursive:true,force:true});}
});
test('writable protocol rejects malformed and oversized requests before dispatch',async()=>{
 let writes=0;
 const rpc=createLdsMountContract({stat:async()=>({id:'x',size:0}),writeRange:async()=>{writes++;}},{writable:true});
 const req={op:'write',path:'/f',id:'x',offset:0,data:'YQ=='};
 for(const patch of [{data:'YQ'},{data:'YQ== '},{data:'!!!!'},{data:Buffer.alloc(LDS_MAX_WRITE+1).toString('base64')},{offset:67108864},{offset:-1},{offset:1.5},{id:undefined},{id:''},{path:'/../f'}])
   await assert.rejects(rpc({...req,...patch}),{code:'EINVAL'});
 await assert.rejects(rpc({...req,path:'/'}),{code:'EBUSY'});
 await assert.rejects(rpc({op:'rename',path:'/f',to:'/other',id:'x'}),{code:'EINVAL'});
 assert.equal(writes,0);
 assert.deepEqual(await rpc({...req,data:Buffer.alloc(LDS_MAX_WRITE).toString('base64')}),{length:LDS_MAX_WRITE});
 assert.equal(writes,1);
});
