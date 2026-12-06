import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {windows11Mode,validateWindows11Resources,secureWindowsFirmware,windows11HardwareArgs,windows11AnswerFile,prepareWindows11LabIso} from '../src/windows11-profile.mjs';
test('Windows 11 uses secure hardware by default and lab bypass requires explicit selection',()=>{
 assert.equal(windows11Mode('auto','ssd:iso/Win11_24H2_English_x64.iso'),'windows11');
 assert.equal(windows11Mode('auto','ssd:iso/windows-server-2022.iso'),'generic');
 assert.equal(windows11Mode('lab','ssd:iso/custom.iso'),'lab');
 assert.throws(()=>windows11Mode('lab',''),/Select a Windows 11/);
 assert.throws(()=>windows11Mode('bad','file.iso'),/Invalid/);
});
test('normal profile checks RAM, minimum RAM, CPU and disk, lab remains explicit',()=>{
 const valid={memory:8192,minimum:4096,cpus:2,disk:128};
 assert.doesNotThrow(()=>validateWindows11Resources('windows11',valid));
 for (const overrides of [{memory:2048},{minimum:2048},{cpus:1},{disk:32}]){
   assert.throws(()=>validateWindows11Resources('windows11',{...valid,...overrides}),/requires at least/);
   assert.doesNotThrow(()=>validateWindows11Resources('lab',{...valid,...overrides}));
 }
});
test('secure profile picks paired firmware and configures real emulated TPM 2.0',async()=>{
 const pair=await secureWindowsFirmware({arch:'x64',readable:async()=>{}});
 assert.match(pair.code,/CODE_4M.secboot.fd/);
 assert.match(pair.vars,/VARS_4M.ms.fd/);
 const args=windows11HardwareArgs(pair,true);
 assert.ok(args.includes('emulator,model=tpm-crb,version=2.0'));
 assert.ok(args.includes('q35'));assert.ok(args.includes('smm=on'));
 assert.match(args.at(-1),/loader_secure=yes,nvram_template=/);
 assert.equal(await secureWindowsFirmware({arch:'arm64',readable:async()=>{}}),null);
 assert.equal(await secureWindowsFirmware({arch:'x64',readable:async()=>{throw Error('missing')}}),null);
});
test('lab answer file runs only WinPE registry overrides, not disk automation or activation',()=>{
 const xml=windows11AnswerFile();
 assert.match(xml,/pass="windowsPE"/);
 for(const key of ['TPM','SecureBoot','RAM'])assert.match(xml,new RegExp('Bypass'+key+'Check'));
 assert.equal((xml.match(/<RunSynchronousCommand /g)||[]).length,3);
 assert.doesNotMatch(xml,/DiskConfiguration|ProductKey|AutoLogon|UserAccounts|BypassCPUCheck/);
});
test('lab media uses a separate ISO, refuses overwriting an existing file',async(t)=>{
 const dir=await mkdtemp(join(tmpdir(),'win11-profile-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const fakeRun=async(program,args)=>{
   assert.equal(program,'xorriso');
   const source=args.at(-1).split('=')[1];
   assert.match(await readFile(source,'utf8'),/BypassTPMCheck/);
   await writeFile(args[args.indexOf('-o')+1],'fake ISO for unit test');
 };
 const path=await prepareWindows11LabIso(dir,{run:fakeRun});
 assert.equal(await readFile(path,'utf8'),'fake ISO for unit test');
 await assert.rejects(prepareWindows11LabIso(dir,{run:fakeRun}),/Unable to create/);
 assert.equal(await readFile(path,'utf8'),'fake ISO for unit test');
});
