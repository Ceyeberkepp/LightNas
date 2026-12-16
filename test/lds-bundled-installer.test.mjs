import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chmod,copyFile,mkdir,mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

const files = [
 'scripts/install-lds-mount-client.sh', 'native/lds-mount/src/main.rs',
 'native/lds-mount/Cargo.toml', 'native/lds-mount/Cargo.lock',
 'test-artifacts/lightnas-lds-mount-append-amd64.tar.gz',
];
const relativeArchive = files.at(-1);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
async function fixture(t) {
 const root=await mkdtemp(join(tmpdir(),'lightnas-package-test-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 for(const file of files){
  await mkdir(join(root,file.slice(0,file.lastIndexOf('/'))),{recursive:true});
  await copyFile(new URL('../'+file,import.meta.url),join(root,file));
 }
 const tools=join(root,'tools'),destination=join(root,'bin','lds-mount'),archive=join(root,relativeArchive);
 await mkdir(tools);
 const trace=join(root,'curl-called');
 const fallback=join(root,'fallback.tar.gz');
 await copyFile(archive,fallback);
 await writeFile(join(tools,'curl'), `#!/usr/bin/env bash
set -eu
printf '%s\\n' called >> "$CURL_TRACE"
[[ "${"$"}{*: -3:1}" == https://raw.githubusercontent.com/* ]] || exit 91
[[ "${"$"}{*: -2:1}" == -o ]] || exit 92
cp -- "$CURL_ARCHIVE" "${"$"}{*: -1}"
`,{mode:0o755});
 const install=(arch='amd64')=>spawnSync('bash',[join(root,files[0]),arch,destination],{
  encoding:'utf8', env:{PATH:tools+':'+process.env.PATH,CURL_TRACE:trace,CURL_ARCHIVE:fallback},
 });
 return {destination,archive,trace,install};
}

test('the native package already in the checkout installs and reconciles without a second download',async t=>{
 const f=await fixture(t);
 const result=f.install();
 assert.equal(result.status,0,result.stderr);
 assert.equal(digest(await readFile(f.destination)),'6e5d7cbf4fddc0246f3bb8b63b71a559b12c6bbc8c93531248586ee4e10a86d0');
 await assert.rejects(readFile(f.trace),{code:'ENOENT'});
 await rm(f.archive);
 assert.equal(f.install().status,0);
 await assert.rejects(readFile(f.trace),{code:'ENOENT'});
});
test('a corrupt or linked archive fails closed and preserves an existing client',async t=>{
 const f=await fixture(t);
 await mkdir(f.destination.slice(0,f.destination.lastIndexOf('/')));
 await writeFile(f.destination,'previous-client');
 await chmod(f.destination,0o755);
 await writeFile(f.archive,'invalid');
 let result=f.install();
 assert.notEqual(result.status,0);
 assert.match(result.stderr,/failed verification/);
 await rm(f.archive);
 await symlink(f.destination,f.archive);
 result=f.install();
 assert.notEqual(result.status,0);
 assert.match(result.stderr,/not a regular file/);
 assert.equal(await readFile(f.destination,'utf8'),'previous-client');
 await assert.rejects(readFile(f.trace),{code:'ENOENT'});
});
test('a checkout without the bundle uses only the pinned download; non-amd64 never downloads it',async t=>{
 const f=await fixture(t);
 await rm(f.archive);
 assert.equal(f.install('arm64').status,0);
 await assert.rejects(readFile(f.trace),{code:'ENOENT'});
 const result=f.install();
 assert.equal(result.status,0,result.stderr);
 assert.equal(await readFile(f.trace,'utf8'),'called\n');
});
