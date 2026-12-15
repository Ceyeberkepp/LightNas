import test from 'node:test';
import assert from 'node:assert/strict';
import {parseDesktopPairingRequest} from '../public/desktop-pairing-ui.js';

test('copying a read-only pairing request extracts only the device ID and challenge',()=>{
  const challenge='a1'.repeat(32);
  const request=`Device: 66d27112-951d-4b5f-ad88-9bf2ae4cd044\nChallenge: ${challenge}\nMode: Downloads only`;
  const expected={deviceId:'66d27112-951d-4b5f-ad88-9bf2ae4cd044',challenge};
  assert.deepEqual(parseDesktopPairingRequest(request),expected);
  assert.deepEqual(parseDesktopPairingRequest(request.replaceAll('\n','\r\n')+'\r\n'),expected);
  for (const bad of [request.replace('Downloads only','New files both ways'),
    request.replace(challenge,'short'),request+'\nToken: unexpected',request.replace(expected.deviceId,'<script>'),
    'x'.repeat(257),null]) assert.equal(parseDesktopPairingRequest(bad),null);
});
