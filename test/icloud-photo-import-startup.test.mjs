import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {configureICloudPhotoImporter} from '../src/icloud-photo-import-startup.mjs';

test('explicit opt-in defaults closed and rejects a missing broker',async()=>{
  assert.deepEqual(await configureICloudPhotoImporter({env:{}}),{state:'disabled'});
  assert.deepEqual(await configureICloudPhotoImporter({env:{LIGHTNAS_ICLOUD_IMPORT_ENABLE:'true'}}),{state:'disabled'});
  assert.deepEqual(await configureICloudPhotoImporter({env:{LIGHTNAS_ICLOUD_IMPORT_ENABLE:'1'}}),{state:'broker-unavailable'});
});

test('startup validates trusted paths without starting the provider',async t=>{
  const root=await mkdtemp(join(tmpdir(),'ln-icloud-start-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const pool=join(root,'pool'),session=join(root,'session'),provider=join(root,'provider'),destination=join(pool,'photos');
  await mkdir(destination,{recursive:true});
  await mkdir(session,{mode:0o700});
  await writeFile(provider,'not executed',{mode:0o700});
  const env={LIGHTNAS_ICLOUD_IMPORT_ENABLE:'1',LIGHTNAS_ICLOUD_ACCOUNT:'fixture@example.test',
    LIGHTNAS_ICLOUD_PROVIDER:provider,LIGHTNAS_ICLOUD_POOL:pool,LIGHTNAS_ICLOUD_DESTINATION:destination,LIGHTNAS_ICLOUD_SESSION:session};
  const never=()=>assert.fail('startup must not launch provider');
  const valid=await configureICloudPhotoImporter({env,launchConfined:never});
  assert.equal(valid.state,'ready-for-trial');
  await assert.rejects(valid.importer.run('full'),/small import trial/);
  const invalid=await configureICloudPhotoImporter({env:{...env,LIGHTNAS_ICLOUD_SESSION:join(root,'missing')},launchConfined:never});
  assert.deepEqual(invalid,{state:'invalid-configuration'});
});
