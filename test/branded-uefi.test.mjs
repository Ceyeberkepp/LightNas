import test from 'node:test';
import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {brandedUefi,brandedBootArgument} from '../src/branded-uefi.mjs';

const root='/usr/share/lightnas/firmware/test';
const stat=async path=>({uid:0,mode:0o755,isDirectory:()=>path===root,isFile:()=>path!==root,
  size:path.endsWith('VARS.fd')?540672:3653632});
test('only complete x64 root-owned firmware pairs can be selected',async()=>{
  assert.equal(await brandedUefi({root,arch:'arm64',stat}),null);
  const pair=await brandedUefi({root,arch:'x64',stat});
  assert.equal(pair.code,root+'/OVMF_CODE.fd');
  assert.equal(pair.vars,root+'/OVMF_VARS.fd');
  assert.equal(await brandedUefi({root,arch:'x64',stat:async p=>({...await stat(p),mode:0o777})}),null);
  assert.equal(await brandedUefi({root,arch:'x64',stat:async p=>({...await stat(p),size:5})}),null);
});
test('explicit branded boot uses matching pflash pair without automatic firmware selection',()=>{
  const args=brandedBootArgument({code:'/path/code',vars:'/path/vars'},true);
  assert.match(args,/^cdrom,hd,menu=on,/);
  assert.match(args,/loader=\/path\/code,loader_ro=yes,loader_type=pflash,nvram_template=\/path\/vars,loader_secure=no/);
  assert.doesNotMatch(args,/(^|,)uefi(,|$)/);
});
test('console shows only connection splash, never covers the connected guest',async()=>{
  const html=await readFile(new URL('../public/vm-console.html',import.meta.url),'utf8');
  const script=await readFile(new URL('../public/vm-console.js',import.meta.url),'utf8');
  assert.match(html,/id="console-splash"/);
  assert.match(html,/src="\/assets\/lightnas-logo.png"/);
  assert.match(script,/addEventListener\('connect',[\s\S]*?splash.hidden=true/);
  assert.match(script,/splash.hidden=false/);
});

test('the VM wizard defaults to LightNAS firmware while preserving explicit and Windows choices',async()=>{
  const source=await readFile(new URL('../public/dialog-controls.js',import.meta.url),'utf8');
  const start=source.indexOf('function preferredVmFirmware(');
  const end=source.indexOf('function looksLikeWindowsMedia(',start);
  assert.ok(start>=0 && end>start);
  const choose=runInNewContext(source.slice(start,end)+'\npreferredVmFirmware');
  assert.equal(choose({windows:false,brandedAvailable:true}),'uefi-lightnas');
  assert.equal(choose({windows:false,brandedAvailable:false}),'bios');
  assert.equal(choose({windows:true,brandedAvailable:true,previousChoice:'uefi-lightnas'}),'uefi');
  assert.equal(choose({windows:false,brandedAvailable:true,previousChoice:'bios'}),'bios');
  assert.equal(choose({windows:false,brandedAvailable:true,previousChoice:'uefi'}),'uefi');
  assert.equal(choose({windows:false,brandedAvailable:false,previousChoice:'uefi-lightnas'}),'bios');
  assert.match(source,/firmware\.value = preferredVmFirmware\(/);
  assert.match(source,/previousChoice:genericFirmwareChoice/);
});
