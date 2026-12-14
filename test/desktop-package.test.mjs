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
