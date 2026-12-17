import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {exportDesktopLocalReviewCopy} from '../desktop/sync-review-copy.mjs';
import {desktopCommands} from '../desktop/window/bridge.mjs';

test('both review versions can be kept without overwrites or network access',async t=>{
 const base=await realpath(await mkdtemp(join(tmpdir(),'desktop-review-')));
 t.after(()=>rm(base,{recursive:true,force:true}));
 const [localRoot,stateDirectory,stagingDirectory,reviewDirectory]=
  ['local','state','staging','review'].map(key=>join(base,key));
 await Promise.all([localRoot,stateDirectory,stagingDirectory,reviewDirectory].map(p=>mkdir(p)));
 const file='report.txt', source=join(localRoot,file), output=join(reviewDirectory,'Computer copy - report.txt');
 await writeFile(source,'edited while offline');
 const baseline=join(stateDirectory,'baseline.json');
 await writeFile(baseline,'fixture baseline');
 await writeFile(join(reviewDirectory,file),'saved NAS version');
 const expectedLocal=createHash('sha256').update('edited while offline').digest('hex');
 const input={localRoot,stateDirectory,stagingDirectory,reviewDirectory,file,expectedLocal};
 await assert.rejects(exportDesktopLocalReviewCopy({...input,reviewDirectory:localRoot}),/separate/);
 await assert.rejects(exportDesktopLocalReviewCopy({...input,file:'../report.txt'}),/verified/);
 assert.deepEqual(await exportDesktopLocalReviewCopy({...input,expectedLocal:'0'.repeat(64)}),{status:'version-changed'});
 assert.deepEqual(await exportDesktopLocalReviewCopy(input),{status:'copied',sha256:expectedLocal});
 await writeFile(output,'my existing review notes');
 assert.deepEqual(await exportDesktopLocalReviewCopy(input),{status:'destination-exists'});
 for(const [path,expected] of [[source,'edited while offline'],[output,'my existing review notes'],
   [baseline,'fixture baseline'],[join(reviewDirectory,file),'saved NAS version']]){
  assert.equal(await readFile(path,'utf8'),expected);
 }
 await writeFile(source,'newer local revision');
 assert.deepEqual(await exportDesktopLocalReviewCopy(input),{status:'version-changed'});
});

test('review bridge accepts only the listed ID and a fixed local copy action',async()=>{
 const calls=[];
 const commands=desktopCommands({saveReviewCopy(...args){calls.push(args);}});
 const id='11111111-1111-1111-1111-111111111111';
 assert.throws(()=>commands.get('reviewLocal')('/tmp/outside'),/listed/);
 await commands.get('reviewLocal')(id);
 assert.deepEqual(calls,[[id,'computer']]);
});
