import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createHash, sign } from 'node:crypto';
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let caseNumber = 0;
async function fixture(run, live = false) {
  const dir = await mkdtemp(join(tmpdir(), 'lightnas-license-receipt-'));
  const receiptFile = join(dir, 'receipt.json');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pem = publicKey.export({ format: 'pem', type: 'spki' });
  const saved = Object.fromEntries(['LIGHTNAS_LICENSE_RECEIPT','LIGHTNAS_LICENSE_SERVER_URL','LIGHTNAS_LICENSE_PUBLIC_KEY_PEM','LIGHTNAS_LICENSE_PUBLIC_KEY_FILE'].map(k=>[k,process.env[k]]));
  const originalFetch = globalThis.fetch;
  process.env.LIGHTNAS_LICENSE_RECEIPT = receiptFile;
  process.env.LIGHTNAS_LICENSE_SERVER_URL = live ? 'https://license.example.invalid/api/v1/license/verify' : 'https://license.example.invalid/verify';
  process.env.LIGHTNAS_LICENSE_PUBLIC_KEY_PEM = pem;
  process.env.LIGHTNAS_LICENSE_PUBLIC_KEY_FILE = join(dir,'nonexistent.pem');
  const module = await import(`../src/license.mjs?case=${++caseNumber}`);
  const makeReceipt = (overrides = {}) => {
    const payload = { instanceId: 'appliance-a', licenseId:'fixture-license', edition: 'pro', expiresAt: new Date(Date.now()+60000).toISOString(), ...overrides };
    const bytes = Buffer.from(JSON.stringify(payload));
    return { payload: bytes.toString('base64url'), signature: sign(null,bytes,privateKey).toString('base64url') };
  };
  const makeProof=(receipt,nonce,overrides={})=>{
    const p=JSON.parse(Buffer.from(receipt.payload,'base64url').toString('utf8'));
    const bytes=Buffer.from(JSON.stringify({instanceId:p.instanceId,licenseId:p.licenseId,edition:'community',features:{},reason:'revoked',nonce,replaces:createHash('sha256').update(receipt.payload+'.'+receipt.signature).digest('hex'),expiresAt:new Date(Date.now()+300000).toISOString(),...overrides}));
    return {payload:bytes.toString('base64url'),signature:sign(null,bytes,privateKey).toString('base64url')};
  };
  try { await run({ ...module, receiptFile, makeReceipt, makeProof }); }
  finally {
    globalThis.fetch = originalFetch;
    for (const [k,v] of Object.entries(saved)) if(v===undefined) delete process.env[k]; else process.env[k]=v;
    await rm(dir,{recursive:true,force:true});
  }
}

const status = module => module.licenseStatus({instanceId:'appliance-a',version:'0.12.0'});

test('signed paid receipt survives restart/status lookup and grants only verified entitlement', async () => fixture(async ctx => {
  await writeFile(ctx.receiptFile,JSON.stringify(ctx.makeReceipt()));
  const result = await status(ctx);
  assert.equal(result.verified,true);
  assert.equal(result.edition,'pro');
  assert.equal(result.productionAllowed,true);
}));

test('tampering paid edition or features invalidates stored receipt instead of granting access', async () => fixture(async ctx => {
  const receipt = ctx.makeReceipt({edition:'community'});
  const forged = {...receipt,payload:Buffer.from(JSON.stringify({instanceId:'appliance-a',edition:'enterprise',features:{premium:true}})).toString('base64url')};
  await writeFile(ctx.receiptFile,JSON.stringify(forged));
  const result = await status(ctx);
  assert.equal(result.verified,false);
  assert.equal(result.productionAllowed,false);
  assert.equal(result.enterpriseUseAllowed,false);
  assert.deepEqual(result.features,{});
}));

test('unsigned legacy JSON receipts and changed verification keys fail closed', async () => fixture(async ctx => {
  await writeFile(ctx.receiptFile,JSON.stringify({payload:{instanceId:'appliance-a',edition:'enterprise'}}));
  assert.equal((await status(ctx)).productionAllowed,false);
  await writeFile(ctx.receiptFile,JSON.stringify(ctx.makeReceipt()));
  const otherKey = generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'});
  const old = process.env.LIGHTNAS_LICENSE_PUBLIC_KEY_PEM;
  process.env.LIGHTNAS_LICENSE_PUBLIC_KEY_PEM=otherKey;
  try {
    const changedModule = await import(`../src/license.mjs?case=${++caseNumber}`);
    assert.equal((await status(changedModule)).productionAllowed,false);
  } finally { process.env.LIGHTNAS_LICENSE_PUBLIC_KEY_PEM=old; }
}));

test('valid signature bound to another instance or expired entitlement fails closed', async () => fixture(async ctx => {
  await writeFile(ctx.receiptFile,JSON.stringify(ctx.makeReceipt({instanceId:'other'})));
  assert.equal((await status(ctx)).productionAllowed,false);
  await writeFile(ctx.receiptFile,JSON.stringify(ctx.makeReceipt({expiresAt:new Date(Date.now()-60000).toISOString()})));
  assert.equal((await status(ctx)).productionAllowed,false);
}));

test('verifyLicense persists signature and rejects tampered server response without replacing receipt', async () => fixture(async ctx => {
  const receipt=ctx.makeReceipt();
  globalThis.fetch=async()=>new Response(JSON.stringify(receipt),{status:200});
  const result=await ctx.verifyLicense({licenseKey:'example-license-key',instanceId:'appliance-a',version:'0.12.0'});
  assert.equal(result.productionAllowed,true);
  assert.equal(JSON.parse(await readFile(ctx.receiptFile,'utf8')).signature,receipt.signature);
  assert.deepEqual(await readdir(ctx.receiptFile.slice(0,ctx.receiptFile.lastIndexOf('/'))), ['receipt.json']);
  const forged={...receipt,payload:Buffer.from(JSON.stringify({instanceId:'appliance-a',edition:'enterprise'})).toString('base64url')};
  globalThis.fetch=async()=>new Response(JSON.stringify(forged),{status:200});
  await assert.rejects(ctx.verifyLicense({licenseKey:'example-license-key',instanceId:'appliance-a',version:'0.12.0'}),/signature/);
  assert.equal((await status(ctx)).edition,'pro');
}));

test('oversized streamed license response cancels reading and preserves the prior entitlement', async () => fixture(async ctx => {
  const receipt = ctx.makeReceipt();
  await writeFile(ctx.receiptFile, JSON.stringify(receipt));
  let cancelled = false;
  const stream = new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(32768)); },
    cancel() { cancelled = true; }
  });
  globalThis.fetch = async () => ({ ok:true, headers:new Headers(), body:stream });
  await assert.rejects(ctx.verifyLicense({licenseKey:'example-license-key',instanceId:'appliance-a',version:'0.12.0'}), /maximum allowed size/);
  assert.equal(cancelled, true);
  assert.equal((await status(ctx)).productionAllowed, true);
}));

test('oversized declared response is rejected before consuming the stream', async () => fixture(async ctx => {
  let reads = 0;
  let cancelled = false;
  const stream = new ReadableStream({
    pull(controller) { reads++; controller.enqueue(new Uint8Array([123])); },
    cancel() { cancelled = true; }
  }, { highWaterMark: 0 });
  globalThis.fetch = async () => ({ ok:true, headers:new Headers({'content-length':'1000000'}), body:stream });
  await assert.rejects(ctx.verifyLicense({licenseKey:'example-license-key',instanceId:'appliance-a',version:'0.12.0'}), /maximum allowed size/);
  assert.equal(reads, 0);
  assert.equal(cancelled, true);
  assert.equal((await status(ctx)).productionAllowed, false);
}));

test('malformed streamed JSON does not create a paid receipt', async () => fixture(async ctx => {
  globalThis.fetch = async () => new Response('{"payload":', {status:200});
  await assert.rejects(ctx.verifyLicense({licenseKey:'example-license-key',instanceId:'appliance-a',version:'0.12.0'}), /invalid JSON/);
  assert.equal((await status(ctx)).productionAllowed, false);
}));

test('deadline remains active while the license response body stalls', async () => fixture(async ctx => {
  let cancelled = false;
  const stream = new ReadableStream({
    pull() { return new Promise(() => {}); },
    cancel() { cancelled = true; }
  });
  globalThis.fetch = async () => ({ ok:true, headers:new Headers(), body:stream });
  const originalSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (callback, delay, ...args) => originalSetTimeout(callback, delay === 15000 ? 20 : delay, ...args);
  try {
    await assert.rejects(ctx.verifyLicense({licenseKey:'example-license-key',instanceId:'appliance-a',version:'0.12.0'}), /deadline exceeded/);
    assert.equal(cancelled, true);
    assert.equal((await status(ctx)).productionAllowed, false);
  } finally { globalThis.setTimeout = originalSetTimeout; }
}));

test('confirmed revocation downgrades Enterprise and persists across restart', async () => fixture(async ctx => {
  const receipt = ctx.makeReceipt({edition:'enterprise',features:{support:true,distributed_lds:true}});
  await writeFile(ctx.receiptFile,JSON.stringify(receipt));
  let calls=0;
  globalThis.fetch=async(url,options)=>{
    calls++;
    assert.equal(String(url),'https://license.example.invalid/api/v1/license/status');
    assert.equal(options.headers.Authorization, 'Bearer '+receipt.payload+'.'+receipt.signature);
    assert.equal(options.redirect,'error');
    return Response.json({status:'revoked',proof:ctx.makeProof(receipt,JSON.parse(options.body).nonce)});
  };
  const result=await status(ctx);
  assert.equal(result.edition,'community');
  assert.equal(result.enterpriseUseAllowed,false);
  assert.equal(result.supportAvailable,false);
  assert.deepEqual(result.features,{});
  await assert.rejects(ctx.supportAuthorization({instanceId:'appliance-a'}),/entitlement/);
  const restarted=await import('../src/license.mjs?case='+ ++caseNumber);
  assert.equal((await status(restarted)).edition,'community');
  assert.equal(calls,1);
},true));

test('outage, server error and missing status route are not revocation', async () => fixture(async ctx => {
  await writeFile(ctx.receiptFile,JSON.stringify(ctx.makeReceipt({edition:'enterprise'})));
  for (const response of [503,404,401,410]) {
    globalThis.fetch=async()=>new Response(null,{status:response});
    assert.equal((await status(ctx)).edition,'enterprise');
  }
  globalThis.fetch=async()=>{throw Error('offline');};
  assert.equal((await status(ctx)).edition,'enterprise');
  await assert.rejects(readFile(ctx.receiptFile+'.revoked'),{code:'ENOENT'});
},true));

test('successful status is cached and a replacement receipt is checked independently', async () => fixture(async ctx => {
  await writeFile(ctx.receiptFile,JSON.stringify(ctx.makeReceipt({edition:'enterprise'})));
  let calls=0;
  globalThis.fetch=async()=>{calls++;return Response.json({status:'active'});};
  assert.equal((await status(ctx)).edition,'enterprise');
  assert.equal((await status(ctx)).edition,'enterprise');
  assert.equal(calls,1);
  await writeFile(ctx.receiptFile,JSON.stringify(ctx.makeReceipt({edition:'enterprise',licenseId:'replacement'})));
  assert.equal((await status(ctx)).edition,'enterprise');
  assert.equal(calls,2);
},true));

test('signed downgrade for a different nonce does not revoke the receipt',async()=>fixture(async ctx=>{
 const receipt=ctx.makeReceipt({edition:'enterprise'});
 await writeFile(ctx.receiptFile,JSON.stringify(receipt));
 globalThis.fetch=async()=>Response.json({status:'revoked',proof:ctx.makeProof(receipt,'0'.repeat(64))});
 assert.equal((await status(ctx)).edition,'enterprise');
 await assert.rejects(readFile(ctx.receiptFile+'.revoked'),{code:'ENOENT'});
},true));
