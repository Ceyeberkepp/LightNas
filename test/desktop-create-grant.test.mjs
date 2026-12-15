import test from 'node:test';
import assert from 'node:assert/strict';
import { issueDesktopReadGrant,authorizeDesktopRead } from '../src/desktop-read-grant.mjs';
import { issueDesktopCreateGrant,authorizeDesktopCreate } from '../src/desktop-create-grant.mjs';

async function approved() {
  let deviceEnabled = true;
  const scope = {identity:'nas/share',root:'/fixture/share',canRead:true,canCreate:true};
  const lookupScope = async (account,share,device) =>
    account === 'gus' && share === 'share' && device === 'laptop' && deviceEnabled ? scope : null;
  const now = () => 1000;
  const options = {approvedAccountId:'gus',approvedShareId:'share',approvedDeviceId:'laptop',lookupScope,now};
  const {secret,record} = await issueDesktopCreateGrant(options);
  const stored = JSON.parse(JSON.stringify(record));
  const lookupRecord = async id => id === stored.id ? stored : null;
  const check = (extra={}) => authorizeDesktopCreate({secret,operation:'create-file',lookupScope,lookupRecord,now,...extra});
  return {scope,secret,record:stored,lookupRecord,check,options,disableDevice:()=>{deviceEnabled=false;}};
}

test('desktop creation requires separate consent and cannot read, replace or delete', async () => {
  const f = await approved();
  assert.ok(!JSON.stringify(f.record).includes(f.secret));
  assert.deepEqual(await f.check(),{identity:'nas/share',root:'/fixture/share'});
  for (const operation of ['inventory','download','replace-file','delete-file']) assert.equal(await f.check({operation}),null);
  assert.equal(await authorizeDesktopRead({secret:f.secret,operation:'download',lookupRecord:f.lookupRecord}),null);
  const read = await issueDesktopReadGrant({...f.options,lookupScope:async ()=>f.scope});
  assert.equal(await f.check({secret:read.secret,lookupRecord:async ()=>read.record}),null);
  await assert.rejects(issueDesktopCreateGrant({...f.options,approvedDeviceId:'other'}),/cannot create/);
  f.scope.canCreate = false;
  await assert.rejects(issueDesktopCreateGrant(f.options),/cannot create/);
});

test('loss of create permission, share remap and device disable take effect without re-enrollment',async()=>{
  const f = await approved();
  f.scope.canCreate=false;
  assert.equal(await f.check(),null);
  f.scope.canCreate=true;f.scope.identity='nas/other';
  assert.equal(await f.check(),null);
  f.scope.identity='nas/share';f.scope.root='/fixture/replacement';
  assert.equal(await f.check(),null);
  f.scope.root='/fixture/share';
  f.disableDevice();
  assert.equal(await f.check(),null);
});

test('expired, revoked, tampered and unrelated credentials fail closed',async()=>{
  const f=await approved();
  assert.equal(await f.check({now:()=>f.record.expiresAt}),null);
  assert.equal(await f.check({secret:f.secret.slice(0,-1)+(f.secret.endsWith('A')?'B':'A')}),null);
  assert.equal(await f.check({secret:'generic-api-key'}),null);
  f.record.revoked=true;
  assert.equal(await f.check(),null);
});
