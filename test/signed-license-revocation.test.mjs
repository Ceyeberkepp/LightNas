import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

test('an authenticated revocation relocks Enterprise and cannot overwrite a replacement license', async t=>{
 const dir=await mkdtemp(join(tmpdir(),'lightnas-revocation-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'receipt.json');
 const {publicKey,privateKey}=generateKeyPairSync('ed25519');
 process.env.LIGHTNAS_LICENSE_RECEIPT=file;
 process.env.LIGHTNAS_LICENSE_PUBLIC_KEY_PEM=publicKey.export({type:'spki',format:'pem'});
 const licenseUrl='https://licensing.example.invalid/api/v1/license/verify';
 process.env.LIGHTNAS_LICENSE_SERVER_URL=licenseUrl;
 const {applyVerifiedRevocation,licenseStatus,pollLicenseRevocation,verifyLicense}=await import('../src/license.mjs');
 const instanceId='fixture-appliance',licenseId='fixture-enterprise';
 const statusArgs={instanceId,version:'fixture'};
 const nonce=randomBytes(32).toString('hex');
 const expiresAt=new Date(Date.now()+120_000).toISOString();
 const envelope=(data)=>{const bytes=Buffer.from(JSON.stringify(data));return {payload:bytes.toString('base64url'),signature:sign(null,bytes,privateKey).toString('base64url')};};
 const enterprise=envelope({instanceId,licenseId,edition:'enterprise',expiresAt,features:{branding:true,advanced_kubernetes:true,distributed_lds:true,compliance_assessments:true,support:true}});
 const change={instanceId,licenseId,edition:'community',expiresAt,features:{},reason:'revoked',nonce,
  replaces:createHash('sha256').update(enterprise.payload+'.'+enterprise.signature).digest('hex')};
 const proof=envelope(change);
 await writeFile(file,JSON.stringify(enterprise));
 assert.equal((await licenseStatus(statusArgs)).enterpriseUseAllowed,true);
 for(const invalid of [{...change,instanceId:'another'}, {...change,nonce:'b'.repeat(64)},
  {...change,licenseId:'different'}, {...change,reason:'outage'},
  {...change,features:{support:true}}, {...change,replaces:'b'.repeat(64)}]){
  assert.equal(await applyVerifiedRevocation({proof:envelope(invalid),instanceId,nonce}),false);
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')),enterprise);
 }
 assert.equal(await applyVerifiedRevocation({proof,instanceId,nonce}),true);
 const locked=await licenseStatus(statusArgs);
 assert.equal(locked.edition,'community');
 assert.equal(locked.enterpriseUseAllowed,false);
 assert.equal(locked.supportAvailable,false);
 assert.deepEqual(locked.features,{});
 assert.equal(await applyVerifiedRevocation({proof,instanceId,nonce}),false);
 const paidSupport=envelope({instanceId,licenseId:'separate-paid-support',edition:'community',expiresAt,features:{support:true}});
 await writeFile(file,JSON.stringify(paidSupport));
 assert.equal(await applyVerifiedRevocation({proof,instanceId,nonce}),false);
 assert.equal((await licenseStatus(statusArgs)).supportAvailable,true);
 const newer=envelope({instanceId,licenseId:'new-enterprise',edition:'enterprise',expiresAt,features:{branding:true}});
 await writeFile(file,JSON.stringify(newer));
 assert.equal(await applyVerifiedRevocation({proof,instanceId,nonce}),false);
 assert.deepEqual(JSON.parse(await readFile(file,'utf8')),newer);

 const transport=globalThis.fetch;
 t.after(()=>{globalThis.fetch=transport;});
 await writeFile(file,JSON.stringify(enterprise));
 let phase='offline',calls=0;
 globalThis.fetch=async(url,options)=>{
  calls++;
  assert.equal(options.redirect,'error');
  if(url===licenseUrl){
   assert.equal(phase,'late-activation');
   return Response.json(enterprise);
  }
  assert.equal(url,'https://licensing.example.invalid/api/v1/license/status');
  assert.equal(options.headers.Authorization,'Bearer '+enterprise.payload+'.'+enterprise.signature);
  const requested=JSON.parse(options.body);
  assert.deepEqual(Object.keys(requested),['nonce']);
  assert.match(requested.nonce,/^[a-f0-9]{64}$/);
  if(phase==='offline')return Response.json({error:'Fixture unavailable'},{status:503});
  if(phase==='active')return Response.json({status:'active'});
  return Response.json({status:'revoked',proof:envelope({...change,nonce:requested.nonce})});
 };
 assert.equal(await pollLicenseRevocation(statusArgs),false);
 phase='active';
 assert.equal(await pollLicenseRevocation(statusArgs),false);
 assert.equal((await licenseStatus(statusArgs)).edition,'enterprise');
 phase='revoked';
 const pending=pollLicenseRevocation(statusArgs);
 assert.equal(pollLicenseRevocation(statusArgs),pending);
 assert.equal(await pending,true);
 assert.equal((await licenseStatus(statusArgs)).edition,'community');
 assert.equal(await pollLicenseRevocation(statusArgs),false);
 assert.equal(calls,3);
 phase='late-activation';
 await assert.rejects(verifyLicense({...statusArgs,licenseKey:'fixture-only-do-not-store'}),/revoked/);
 assert.equal((await licenseStatus(statusArgs)).edition,'community');
});
