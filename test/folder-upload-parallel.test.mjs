import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const source=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
const code=source.slice(source.indexOf('async function ensureUploadDirectories('),source.indexOf('function uniqueUploadPath('));
function runner(request){
 const context=vm.createContext({request});vm.runInContext(code,context);
 return paths=>context.ensureUploadDirectories(paths);
}
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const pathOf=url=>decodeURIComponent(url.split('path=')[1]);

test('prepares many nested directories once, with parent barriers and bounded concurrency',async()=>{
 let active=0,max=0;
 const finished=new Set(),started=[];
 const ensure=runner(async url=>{
   const folder=pathOf(url),parent=folder.substring(0,folder.lastIndexOf('/'));
   if(parent)assert.ok(finished.has(parent),'parent must finish first');
   started.push(folder);max=Math.max(max,++active);
   await pause(2);active--;finished.add(folder);
 });
 const paths=Array.from({length:1000},(_,i)=>'directory '+(i%10)+'/album '+(i%20)+'/picture '+i+'.jpg');
 await ensure(paths);
 assert.equal(started.length,30);
 assert.equal(new Set(started).size,started.length);
 assert.equal(max,6);assert.equal(active,0);
});

test('existing directories do not block deeper uploads; other errors stop and drain workers',async()=>{
 const calls=[];
 await runner(async url=>{const f=pathOf(url);calls.push(f);if(f==='parent')throw {status:409};})(['parent/child/file']);
 assert.deepEqual(calls,['parent','parent/child']);
 let active=0;const started=[];
 const ensure=runner(async url=>{
  const f=pathOf(url);started.push(f);active++;
  try{await pause(f==='d0'?1:20);if(f==='d0')throw Object.assign(Error('disk full'),{status:507});}
  finally{active--;}
 });
 await assert.rejects(ensure(Array.from({length:50},(_,i)=>'d'+i+'/child/file')),/disk full/);
 assert.equal(active,0);
 assert.equal(started.length,6);
 assert.ok(started.every(f=>!f.includes('/')));
});
