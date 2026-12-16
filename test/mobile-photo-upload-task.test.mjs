import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
const js=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
test('mobile photo picker supports multi-select without camera-only capture',()=>{
 assert.match(js,/id="mobile-native-upload"[^>]*accept="image\/\*,video\/\*" multiple/);
 assert.doesNotMatch(js,/id="mobile-native-upload"[^>]*capture/);
});
test('upload progress can display after file picker returns',()=>{
 assert.match(js,/mobile-file-upload-task/);
 assert.match(js,/updateMobileUploadTask\(\{active:true,percent/);
 assert.match(js,/uploadFilesWithProgress\(files, false\)\.catch/);
});

test('both mobile upload controls hand a committed selection to LightNAS once', async () => {
 const {runInNewContext}=await import('node:vm');
 const calls=[];
 const file={name:'example.jpg'};
 const input={files:[file],get value(){return 'selected';},set value(v){
  assert.equal(v,''); calls.push('clear'); this.files=[];
 },blur(){calls.push('blur');},click(){assert.fail('must not reopen the system picker');}};
 const context={
  input, uploadFilesWithProgress(files,folderMode){
   assert.equal(files.length,1); assert.equal(files[0],file); assert.equal(folderMode,false);
   calls.push('upload'); return Promise.resolve();
  },
  showUploadFailure(){assert.fail('unexpected upload failure');},
  document:{getElementById(id){assert.equal(id,'mobile-file-upload-task');return {
   focus(o){assert.equal(o.preventScroll,true);calls.push('focus');}
  };}}
 };
 const start=js.indexOf('function handleMobileUploadSelection(');
 const end=js.indexOf('function showUploadFailure(',start);
 assert.ok(start>=0&&end>start);
 runInNewContext(js.slice(start,end)+'handleMobileUploadSelection({currentTarget:input});',context);
 assert.deepEqual(calls,['clear','blur','upload','focus']);
 runInNewContext('handleMobileUploadSelection({currentTarget:input});',context);
 assert.deepEqual(calls,['clear','blur','upload','focus','clear']);
 assert.match(js,/#mobile-gallery-upload[^\n]+handleMobileUploadSelection/);
 assert.match(js,/#mobile-native-upload[^\n]+handleMobileUploadSelection/);
});
