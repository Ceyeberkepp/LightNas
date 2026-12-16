import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const packager = fileURLToPath(new URL('../scripts/package-lds-mount-client.sh',import.meta.url));
const x64Linux = process.platform === 'linux' && process.arch === 'x64';
const hasReadelf = spawnSync('readelf',['--version']).status === 0;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(),'lds-package-test-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const tools = join(root,'bin');
  const target = join(root,'target');
  const output = join(root,'archive.tar.gz');
  const compilerCall = join(root,'cargo-called');
  const sysroot = join(root,'sysroot');
  const linker = join(sysroot,'lib','rustlib','mock-host','bin','rust-lld');
  mkdirSync(tools);
  mkdirSync(join(linker,'..'),{recursive:true});
  writeFileSync(linker,'#!/bin/bash\nexit 0\n',{mode:0o755});
  writeFileSync(join(tools,'cargo'),'#!/bin/bash\nset -eu\nprintf "%s\\n" "$@" >"$TEST_CARGO_CALL"\n',{mode:0o755});
  writeFileSync(join(tools,'rustc'),'#!/bin/bash\ncase "$2" in --print) echo "$TEST_SYSROOT";; -vV) echo "host: mock-host";; *) exit 2;; esac\n',{mode:0o755});
  const make = (...args) => spawnSync('bash',[packager,output,...args],{encoding:'utf8',env:{
    ...process.env, PATH:tools+delimiter+process.env.PATH, CARGO_TARGET_DIR:target, TEST_CARGO_CALL:compilerCall, TEST_SYSROOT:sysroot,
  }});
  const useHostBinary = triplet => {
    const folder = join(target,triplet,'release');
    mkdirSync(folder,{recursive:true});
    copyFileSync('/bin/true',join(folder,'lds-mount'));
  };
  return {output,compilerCall,make,useHostBinary};
}

test('unsupported package architecture is rejected before building', {skip:process.platform !== 'linux'},t=>{
  const f = fixture(t);
  const result = f.make('unsupported');
  assert.equal(result.status,2,result.stderr);
  assert.match(result.stderr,/unsupported package architecture/);
  assert.equal(existsSync(f.compilerCall),false);
  assert.equal(existsSync(f.output),false);
});

test('alternate target cannot archive a cached binary for the wrong CPU', {skip:!x64Linux || !hasReadelf},t=>{
  const f = fixture(t);
  f.useHostBinary('aarch64-unknown-linux-musl');
  writeFileSync(f.output,'previous archive');
  const result = f.make('arm64');
  assert.equal(result.status,1,result.stderr);
  assert.match(result.stderr,/generated binary does not match arm64/);
  assert.match(readFileSync(f.compilerCall,'utf8'),/--target\naarch64-unknown-linux-musl\n/);
  assert.equal(readFileSync(f.output,'utf8'),'previous archive');
});

test('matching CPU is insufficient if the binary needs a runtime linker', {skip:!x64Linux || !hasReadelf},t=>{
  if (!/\bINTERP\b/.test(spawnSync('readelf',['-l','/bin/true'],{encoding:'utf8'}).stdout)) {
    t.skip('host fixture is not dynamically linked');
    return;
  }
  const f = fixture(t);
  f.useHostBinary('x86_64-unknown-linux-musl');
  const result = f.make();
  assert.equal(result.status,1,result.stderr);
  assert.match(result.stderr,/must not depend on the appliance's dynamic linker or libraries/);
  assert.match(readFileSync(f.compilerCall,'utf8'),/--target\nx86_64-unknown-linux-musl\n/);
  assert.equal(existsSync(f.output),false);
});
