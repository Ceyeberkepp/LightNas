import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createMobilePhotoPairing } from '../src/mobile-photo-pairing.mjs';

function device(name = 'Phone') {
  const bytes = randomBytes(32);
  return {
    name,
    challenge:createHash('sha256').update(bytes).digest('hex'),
    verifier:bytes.toString('base64url'),
  };
}

test('pairing needs the approving owner and the same phone proof, exactly once', () => {
  const p = createMobilePhotoPairing();
  const a = device('iPhone'), b = device('Android');
  assert.throws(() => p.approve('', a), {status:403});
  const approved = p.approve('owner', a);
  assert.deepEqual(Object.keys(approved).sort(), ['expiresAt','id']);
  assert.throws(() => p.redeem(approved.id, b.verifier), {status:401});
  assert.deepEqual(p.redeem(approved.id,a.verifier), {owner:'owner',name:'iPhone',purpose:'photo-backup-upload-only'});
  assert.throws(() => p.redeem(approved.id,a.verifier), {status:401});
});

test('approvals expire and disappear at restart', () => {
  let time = Date.UTC(2026,0,1);
  const p = createMobilePhotoPairing({now:()=>time});
  const a = device();
  const approved = p.approve('owner',a);
  assert.throws(() => createMobilePhotoPairing().redeem(approved.id,a.verifier), {status:401});
  time += 300_000;
  assert.throws(() => p.redeem(approved.id,a.verifier), {status:401});
});

test('cancel affects only the matched approval; refreshing replaces older approval', () => {
  const p = createMobilePhotoPairing();
  const a = device(), b = device();
  const old = p.approve('owner',a);
  const replacement = p.approve('owner',a);
  const other = p.approve('owner',b);
  assert.throws(() => p.redeem(old.id,a.verifier), {status:401});
  assert.equal(p.cancel('another-owner',replacement.id), false);
  assert.equal(p.cancel('owner',replacement.id), true);
  assert.throws(() => p.redeem(replacement.id,a.verifier), {status:401});
  assert.equal(p.redeem(other.id,b.verifier).name,'Phone');
});

test('malformed data and excessive pending approvals are rejected', () => {
  const p = createMobilePhotoPairing();
  assert.throws(() => p.approve('owner',{name:'x',challenge:'short'}), {status:400});
  assert.throws(() => p.approve('owner',{...device(),name:'a\nb'}), {status:400});
  const approvals = Array.from({length:8},()=>p.approve('owner',device()));
  assert.throws(() => p.approve('owner',device()), {status:429});
  assert.ok(p.approve('another-owner',device()).id);
  assert.ok(p.cancel('owner',approvals[0].id));
  assert.ok(p.approve('owner',device()).id);
});

test('concurrent adoption produces one redeemable result', async () => {
  const p = createMobilePhotoPairing(), a = device();
  const approved = p.approve('owner',a);
  const results = await Promise.allSettled(Array.from({length:4},()=>Promise.resolve().then(()=>p.redeem(approved.id,a.verifier))));
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.ok(results.filter(x=>x.status==='rejected').every(x=>x.reason.status===401));
});
