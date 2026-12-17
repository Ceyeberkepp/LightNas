// Disposable process-restart regression: synthetic, already extracted parts only.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {request} from 'node:https';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';

const root=await mkdtemp(join(tmpdir(),'ln-takeout-restart-'));
const worker=`
  import {readFile} from 'node:fs/promises';
  import {join} from 'node:path';
  const root=process.argv[1];
  process.env.NAS_DATA_FILE=join(root,'state.json');
  const {createServer}=await import('./src/server.mjs');
  const config=JSON.parse(await readFile(join(root,'fixture.json'),'utf8'));
  const tls={cert:await readFile(join(root,'cert.pem')),key:await readFile(join(root,'key.pem'))};
  const server=createServer({tls,takeout:{env:config}});
  server.listen(0,'127.0.0.1',()=>console.log('fixture-port='+server.address().port));
`;
let child,exited,port,ca,cookie;
async function boot(){
  child=spawn(process.execPath,['--input-type=module','-e',worker,root],{stdio:['ignore','pipe','inherit']});
  exited=once(child,'exit');
  const lines=createInterface({input:child.stdout});
  try {
    for await(const line of lines){
      if(/^fixture-port=\d+$/.test(line)){port=Number(line.split('=')[1]);return;}
    }
    throw new Error('disposable appliance did not start');
  } finally {lines.close();}
}
async function halt(signal='SIGKILL'){
  if(child && child.exitCode===null && child.signalCode===null)child.kill(signal);
  if(exited) await exited;
  child=null;exited=null;
}
function call(path,body) {
  return new Promise((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port,path,ca,method:body?'POST':'GET',
      headers:{...(cookie?{Cookie:cookie}:{}),'X-LightNAS-Request':'1','Content-Type':'application/json'}},res=>{
      let payload='';res.setEncoding('utf8');res.on('data',data=>payload+=data);
      res.on('end',()=>{try{resolve({status:res.statusCode,body:JSON.parse(payload),headers:res.headers});}catch(err){reject(err);}});
    });
    req.setTimeout(5000,()=>req.destroy(new Error('HTTPS fixture request timed out')));
    req.on('error',reject);req.end(body?JSON.stringify(body):undefined);
  });
}
try{
  const parts=['001','002'].map(part=>join(root,part,'Google Photos'));
  const pool=join(root,'pool'),destination=join(pool,'library'),album=join(destination,'Album');
  for(const dir of [album,...parts.map(part=>join(part,'Album'))])await mkdir(dir,{recursive:true});
  await writeFile(join(album,'collision.jpg'),'existing original');
  await writeFile(join(parts[0],'Album','collision.jpg'),'different source original');
  const names=Array.from({length:512},(_,i)=>'fixture-'+String(i).padStart(4,'0')+'.jpg');
  for(const [i,name] of names.entries())await writeFile(join(parts[i<256?0:1],'Album',name),name);
  await writeFile(join(root,'fixture.json'),JSON.stringify({
    LIGHTNAS_TAKEOUT_ENABLE:'1',LIGHTNAS_TAKEOUT_PARTS:JSON.stringify(parts),
    LIGHTNAS_TAKEOUT_POOL:pool,LIGHTNAS_TAKEOUT_DESTINATION:destination,
  }));
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1',
    '-addext','subjectAltName=IP:127.0.0.1','-keyout',join(root,'key.pem'),'-out',join(root,'cert.pem')],{stdio:'ignore'});
  ca=await readFile(join(root,'cert.pem'));
  await boot();
  const api='/api/photos/import/takeout',password='Takeout-fixture-24!';
  let result=await call('/api/setup',{deviceName:'takeout-restart-test',username:'owner',password,timezone:'UTC'});
  assert.equal(result.status,201);cookie=result.headers['set-cookie'][0].split(';')[0];
  assert.equal((await call(api+'/start',{confirm:true})).status,202);
  for(let i=0;i<200;i++){
    if((await readdir(album)).some(name=>name.startsWith('fixture-')))break;
    await delay(5);
  }
  await halt();
  const interrupted=await readdir(album);
  const copiedBefore=interrupted.filter(name=>name.startsWith('fixture-'));
  assert.ok(copiedBefore.length>0&&copiedBefore.length<names.length,'worker must stop after a partial write');
  const abandoned=interrupted.filter(name=>name.startsWith('.ln-import-'));
  assert.equal(await readFile(join(album,'collision.jpg'),'utf8'),'existing original');
  await boot();
  cookie=null;
  result=await call('/api/login',{username:'owner',password});
  assert.equal(result.status,200);cookie=result.headers['set-cookie'][0].split(';')[0];
  assert.equal((await call(api)).body.state,'idle','interrupted job is not silently restarted');
  assert.equal((await call(api+'/start',{confirm:true})).status,202);
  for(let i=0;i<300;i++){
    result=await call(api);
    if(result.body.state!=='running')break;
    await delay(30);
  }
  assert.equal(result.body.state,'completed');
  assert.deepEqual(result.body.counts,{copied:names.length-copiedBefore.length,unchanged:copiedBefore.length,conflicts:1,skipped:0});
  for(const name of names)assert.equal(await readFile(join(album,name),'utf8'),name);
  assert.equal(await readFile(join(album,'collision.jpg'),'utf8'),'existing original');
  assert.equal(await readFile(join(parts[0],'Album','collision.jpg'),'utf8'),'different source original');
  const leftovers=(await readdir(album)).filter(name=>name.startsWith('.ln-import-'));
  assert.deepEqual(leftovers.sort(),abandoned.sort(),'second import created no new abandoned artifacts');
  console.log('PASS: stopped after '+copiedBefore.length+' published files; reauthenticated HTTPS retry skipped those and copied the rest. Abandoned staging directories: '+leftovers.length+'.');
}finally{
  await halt();
  await rm(root,{recursive:true,force:true});
}
