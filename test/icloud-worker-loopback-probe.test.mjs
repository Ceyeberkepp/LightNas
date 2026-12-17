import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {probeSupervisorLoopback} from '../test-support/icloud-worker-loopback-probe.mjs';

test('unconfined worker reaches the verified loopback fixture; no packet body is sent', async () => {
  const server = createServer(socket => socket.resume());
  await once(server.listen(0,'127.0.0.1'),'listening');
  try {
    assert.equal(await probeSupervisorLoopback(server.address().port),'reachable');
    assert.throws(() => probeSupervisorLoopback(443), /fixture listener/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
