import {createConnection} from 'node:net';

// Only for disposable worker acceptance: the supervisor starts a confirmed
// synthetic listener on its own IPv4 loopback before launching this probe.
// This checks access to the supervisor's localhost, not Internet confinement.
export function probeSupervisorLoopback(port) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new TypeError('Expected a fixture listener port');
  return new Promise(resolve => {
    const socket = createConnection({host:'127.0.0.1',port});
    let done = false;
    const finish = state => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(state);
    };
    const timer = setTimeout(() => finish('inconclusive'), 1000);
    socket.once('connect', () => finish('reachable'));
    socket.once('error', error => finish(['EACCES','EPERM','ENETUNREACH','EHOSTUNREACH','ECONNREFUSED'].includes(error.code)
      ? 'unreachable' : 'inconclusive'));
  });
}

if (process.argv[1]?.endsWith('/icloud-worker-loopback-probe.mjs')) {
  try {
    const state = await probeSupervisorLoopback(Number(process.argv[2]));
    console.log(state);
    if (state !== 'unreachable') process.exitCode = 1;
  } catch {
    console.log('inconclusive');
    process.exitCode = 1;
  }
}
