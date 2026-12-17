import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonStore } from '../src/store.mjs';

// Synthetic schema-negative case only. This check does not qualify any
// release, run candidate migrations, or read real appliance data.
function requireAccountShape(bytes) {
  const state=JSON.parse(bytes);
  if (!Array.isArray(state?.users) || !state.users.some(user=>user?.username==='owner'))
    throw new Error('Fixture account layout is not safe for the rollback reader');
}

test('a renamed account field needs a pre-activation refusal, not only a boot probe', async () => {
  const root=await mkdtemp(join(tmpdir(),'ln-schema-fixture-'));
  try {
    const compatible=await write('good.json',{users:[{username:'owner'}]});
    const incompatible=await write('bad.json',{accounts:[{username:'owner'}]});
    const original=await readFile(incompatible,'utf8');
    // Old reader can load this cleanly but silently sees no users.
    const old=await new JsonStore(incompatible).load();
    assert.equal(old.config.instanceId,'fixture');
    assert.deepEqual(old.users,[]);
    assert.doesNotThrow(()=>requireAccountShape(JSON.stringify({users:[{username:'owner'}]})));
    assert.throws(()=>requireAccountShape(original), /not safe/);
    assert.deepEqual((await new JsonStore(compatible).load()).users,[{username:'owner'}]);
    assert.equal(await readFile(incompatible,'utf8'),original);
    async function write(name, shape) {
      const path=join(root,name);
      await writeFile(path,JSON.stringify({config:{instanceId:'fixture'},...shape}),{mode:0o600});
      return path;
    }
  } finally { await rm(root,{recursive:true,force:true}); }
});
