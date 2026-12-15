import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp,readFile,readdir,rm,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const builder=fileURLToPath(new URL('../desktop/package/linux-x64.sh',import.meta.url));
const linuxX64=process.platform==='linux' && process.arch==='x64';
test('portable preview build rejects a modified archive and preserves existing output',{skip:!linuxX64},async t=>{
  const root=await mkdtemp(join(tmpdir(),'lightnas-package-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const zip=join(root,'wrong.zip'),output=join(root,'preview.tar.gz');
  await writeFile(zip,'not verified upstream bytes');
  const build=()=>spawnSync('bash',[builder,zip,output],{encoding:'utf8'});
  const invalid=build();
  assert.equal(invalid.status,1,invalid.error?.message);
  assert.match(invalid.stderr,/did not match the pinned upstream SHA-256/);
  assert.deepEqual(await readdir(root),['wrong.zip']);
  await writeFile(output,'previous artifact');
  assert.equal(build().status,2);
  assert.equal(await readFile(output,'utf8'),'previous artifact');
});

test('Windows and Mac targets require the right extension and pinned input archive',{skip:process.platform!=='linux'},async t=>{
  const root=await mkdtemp(join(tmpdir(),'lightnas-portable-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const input=join(root,'runtime.zip');
  await writeFile(input,'not an Electron runtime');
  const portable=fileURLToPath(new URL('../desktop/package/portable.sh',import.meta.url));
  const run=(target,output)=>spawnSync('bash',[portable,target,input,join(root,output)],{encoding:'utf8'});
  assert.equal(run('win-x64','windows.tar.gz').status,2);
  assert.equal(run('mac-arm64','mac.zip').status,2);
  assert.equal(run('mac-riscv64','mac.tar.gz').status,2);
  for (const target of ['win-x64','win-arm64','mac-x64','mac-arm64']) {
    const result=run(target,target.startsWith('win-')?'preview.zip':'preview.tar.gz');
    assert.equal(result.status,1);
    assert.match(result.stderr,/pinned upstream SHA-256/);
  }
  assert.deepEqual(await readdir(root),['runtime.zip']);
});
