import test from 'node:test';
import assert from 'node:assert/strict';
import {appContainerIdentity,authorizeAppContainer} from '../src/app-container-identity.mjs';
import {catalog,manageCatalogApp} from '../src/runtimes-next.mjs';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const primary='a'.repeat(64), backup='b'.repeat(64);
const inspect=(name,id,labels={},image='jellyfin/jellyfin:latest')=>({Name:'/'+name,Id:id,Config:{Labels:labels,Image:image},State:{Running:id===primary}});
const original=inspect('lightnas-app-jellyfin',primary);
const renamed=inspect('lightnas-app-jellyfin-backup',backup,{'lightnas.catalog':'jellyfin','lightnas.managed':'true','lightnas.instance':'default'});
test('renamed backup resolves by actual name, not stale instance label',()=>{
 const result=appContainerIdentity(renamed,catalog);
 assert.equal(result.instanceName,'backup');assert.equal(result.catalogId,'jellyfin');assert.equal(result.containerId,backup);assert.equal(result.legacy,false);
});
test('unlabeled legacy original can be explicitly removed without granting privileged actions',()=>{
 const action={name:'lightnas-app-jellyfin',catalogId:'jellyfin',containerId:primary,confirmation:'lightnas-app-jellyfin'};
 assert.equal(appContainerIdentity(original,catalog).legacy,true);
 assert.equal(authorizeAppContainer(original,catalog,{...action,action:'remove'}).containerId,primary);
 for(const type of ['terminal','update','start','stop','restart'])assert.throws(()=>authorizeAppContainer(original,catalog,{...action,action:type}),{status:403});
 assert.throws(()=>authorizeAppContainer(original,catalog,{...action,action:'remove',confirmation:'wrong'}),{status:403});
 assert.throws(()=>authorizeAppContainer(original,catalog,{...action,action:'remove',containerId:backup}),{status:409});
});
test('unrelated Docker containers, mismatched images and opt-out labels stay protected',()=>{
 for(const value of [inspect('jellyfin',primary),inspect('lightnas-app-jellyfin',primary,{},'ubuntu:latest'),inspect('lightnas-app-jellyfin',primary,{'lightnas.managed':'false'}),inspect('lightnas-app-jellyfin',primary,{'lightnas.catalog':'nginx'})])assert.equal(appContainerIdentity(value,catalog),null);
});
test('modern and original catalog labels permit normal lifecycle operations',()=>{
 for(const labels of [{'lightnas.catalog':'jellyfin'},{'lightnas.managed':'true'}]){
   const value=inspect('lightnas-app-jellyfin',primary,labels);
   assert.equal(authorizeAppContainer(value,catalog,{name:'lightnas-app-jellyfin',catalogId:'jellyfin',action:'stop'}).containerId,primary);
 }
});
test('removal goes through real runtime function and targets immutable ID; no volumes or other instance removed',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'lightnas-app-test-'));
 const env={PATH:process.env.PATH,LIGHTNAS_DOCKER_ENABLED:process.env.LIGHTNAS_DOCKER_ENABLED};
 t.after(async()=>{Object.assign(process.env,{PATH:env.PATH});if(env.LIGHTNAS_DOCKER_ENABLED===undefined)delete process.env.LIGHTNAS_DOCKER_ENABLED;else process.env.LIGHTNAS_DOCKER_ENABLED=env.LIGHTNAS_DOCKER_ENABLED;await rm(dir,{recursive:true,force:true});});
 const log=join(dir,'log');
 await writeFile(join(dir,'docker'),`#!/usr/bin/env node
const fs=require('node:fs');
const args=process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(args)+'\\n');
if(args[0]==='inspect'){
const fixtures=${JSON.stringify({'lightnas-app-jellyfin':original,'lightnas-app-jellyfin-backup':renamed})};
const match=fixtures[args.at(-1)];if(!match)process.exit(1);console.log(JSON.stringify(match));
}
`,{mode:0o755});
 process.env.PATH=dir+':'+env.PATH;process.env.LIGHTNAS_DOCKER_ENABLED='1';
 await manageCatalogApp('jellyfin','remove','backup',{containerId:backup,confirmation:'lightnas-app-jellyfin-backup'});
 await assert.rejects(manageCatalogApp('jellyfin','remove','default',{containerId:backup,confirmation:'lightnas-app-jellyfin'}),{status:409});
 await assert.rejects(manageCatalogApp('jellyfin','remove','default'),{status:403});
 await manageCatalogApp('jellyfin','remove','default',{containerId:primary,confirmation:'lightnas-app-jellyfin'});
 const commands=(await readFile(log,'utf8')).trim().split('\n').map(JSON.parse);
 assert.deepEqual(commands.filter(a=>a[0]==='rm'),[['rm','-f',backup],['rm','-f',primary]]);
});
