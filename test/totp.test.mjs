import test from 'node:test';
import assert from 'node:assert/strict';
import { generateTotpSecret, totpCode, totpUri, verifyTotp, consumeAccountTotp } from '../src/totp.mjs';

test('TOTP codes verify in the current time window', () => {
  const secret = generateTotpSecret();
  const timestamp = 1_800_000_000_000;
  const code = totpCode(secret, timestamp);
  assert.match(secret, /^[A-Z2-7]+$/);
  assert.match(code, /^\d{6}$/);
  assert.equal(verifyTotp(secret, code, timestamp), true);
  assert.equal(verifyTotp(secret, code, timestamp + 30_000), true);
  assert.match(totpUri({ secret, username: 'tester' }), /^otpauth:\/\/totp\//);
});

test('an accepted account code remains consumed after serializing state',()=>{
  const timestamp=1_800_000_000_000, totpSecret='JBSWY3DPEHPK3PXP';
  const fresh=totpCode(totpSecret,timestamp), later=totpCode(totpSecret,timestamp+30_000);
  assert.notEqual(fresh,later);
  const account={totpSecret};
  assert.equal(consumeAccountTotp(account,'not-a-code',timestamp),false);
  assert.equal(consumeAccountTotp(account,fresh,timestamp),true);
  const restored=JSON.parse(JSON.stringify(account));
  assert.equal(consumeAccountTotp(restored,fresh,timestamp),false);
  assert.equal(consumeAccountTotp(restored,later,timestamp+30_000),true);
  assert.equal(consumeAccountTotp(restored,fresh,timestamp+30_000),false);
});
