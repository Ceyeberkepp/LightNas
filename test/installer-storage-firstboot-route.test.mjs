import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
import {reviewInstallerStoragePlan} from '../src/installer-storage-plan.mjs';

const source = await readFile(new URL('../src/server.mjs', import.meta.url),'utf8');
const start = source.indexOf("    if(!isAdmin || context.apiToken) return send(res,403,{error:'Storage operations require the appliance administrator session.'});", source.indexOf('// Root storage jobs expose'));
const end = source.indexOf("    if(req.method==='GET'&&url.pathname==='/api/storage/agent/inventory')", start);
assert.ok(start >= 0 && end > start, 'Exact first-boot route source no longer matches');
const route = new (Object.getPrototypeOf(async function(){}).constructor)(
 'req','res','url','isAdmin','context','send','readInstallerStoragePlan','storageAgentJson','reviewInstallerStoragePlan','storageAgentRoute',
 source.slice(start,end) + "\nthrow Error('unexpected downstream storage route');"
);
const path='/api/storage/agent/installation-plan';
const size=10*1024**3;
const disk=(id,path)=>({id,serial:id,path,size,system:false,readOnly:false,children:[],mounts:[],holders:[],signatures:[]});
const a=disk('data-a','/dev/vdb'), b=disk('data-b','/dev/vdc');
const saved={filesystem:'btrfs',profile:'raid1',drives:[a,b].map(({serial,path,size})=>({serial,path,size}))};
async function request({method='GET',isAdmin=true,apiToken=false,disks=[a,b],plan=saved,unavailable=false}={}) {
 const calls=[];
 const result=await route({method},{},{pathname:path},isAdmin,{apiToken},
  (_res,status,body,headers)=>({status,body,headers}),async()=>{calls.push('read-plan');return plan},
  async(endpoint)=>{assert.equal(endpoint,'/v1/inventory');calls.push('inventory');if(unavailable) throw Error('offline');
    return {initializationEnabled:true,environment:{rawDiskAccess:true},filesystems:[],disks}},
  reviewInstallerStoragePlan,(p,m)=>{assert.equal(p,path);assert.equal(m,method);calls.push('route-allowlist');return false}
 );
 return {...result,calls};
}
test('first boot review only: stable serials survive renumbering, no approval or forwarding',async()=>{
 const r=await request({disks:[{...a,path:'/dev/vdd'},{...b,path:'/dev/vde'}]});
 assert.equal(r.status,200); assert.equal(r.headers['Cache-Control'],'no-store');
 assert.deepEqual(r.body,{status:'ready',proposal:{type:'pool.create',filesystem:'btrfs',profile:'raid1',label:'DataPool',diskIds:['data-a','data-b']},estimatedBytes:size,redundant:true});
 assert.deepEqual(r.calls,['read-plan','inventory']);
});
test('missing or replaced disk has no review proposal',async()=>{
 for(const disks of [[a],[a,{...b,serial:'replacement'}]]) {
  const r=await request({disks});assert.deepEqual(r.body,{status:'changed'});assert.deepEqual(r.calls,['read-plan','inventory']);
 }
});
test('no mutation on plan route; absent, unavailable, nonadmin and token requests fail closed',async()=>{
 for(const opts of [{isAdmin:false},{apiToken:true}]) {const r=await request(opts);assert.equal(r.status,403);assert.deepEqual(r.calls,[]);}
 for(const method of ['POST','PUT','DELETE']) {const r=await request({method});assert.equal(r.status,404);assert.deepEqual(r.calls,['route-allowlist']);}
 assert.deepEqual((await request({plan:null})).body,{status:'absent'});
 assert.deepEqual((await request({unavailable:true})).body,{status:'unavailable'});
});
