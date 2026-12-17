import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash,sign} from 'node:crypto';
import {verifyRevocationProof} from '../src/license-revocation-proof.mjs';
test('only a signed fresh proof for this receipt and nonce authorizes downgrade',()=>{
 const {publicKey,privateKey}=generateKeyPairSync('ed25519');
 const now=Date.now(),credential='fixture.receipt',nonce='a'.repeat(64);
 const receiptPayload={instanceId:'instance',licenseId:'license'};
 const base={...receiptPayload,nonce,replaces:createHash('sha256').update(credential).digest('hex'),edition:'community',reason:'revoked',features:{},expiresAt:new Date(now+300000).toISOString()};
 const make=(fields={})=>{const bytes=Buffer.from(JSON.stringify({...base,...fields}));return {payload:bytes.toString('base64url'),signature:sign(null,bytes,privateKey).toString('base64url')};};
 const args={credential,nonce,receiptPayload,publicKey:publicKey.export({type:'spki',format:'pem'}),now};
 assert.equal(verifyRevocationProof({...args,proof:make()}),true);
 for(const fields of [{nonce:'b'.repeat(64)},{licenseId:'other'},{instanceId:'other'},{replaces:'wrong'},{features:{support:true}},{expiresAt:new Date(now-1).toISOString()},{expiresAt:new Date(now+999999).toISOString()}]){
 assert.equal(verifyRevocationProof({...args,proof:make(fields)}),false);
 }
 const proof=make();proof.signature='A'.repeat(86);
 assert.equal(verifyRevocationProof({...args,proof}),false);
});
