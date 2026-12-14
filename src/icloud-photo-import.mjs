import { spawn } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

const within = (root, candidate) => {
  const offset = relative(root, candidate);
  return offset !== '' && offset !== '..' && !offset.startsWith('..' + sep) && !isAbsolute(offset);
};

async function directory(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || await realpath(path) !== resolve(path) ||
      !(await lstat(path)).isDirectory()) throw new Error('Import directories must be existing absolute paths without symlinks.');
  return resolve(path);
}

// Install-time settings only. Approve the pinned provider and provision its Apple
// session out of band. Do not pass browser request fields as this configuration.
// The launcher must supply a least-privilege service identity and filesystem sandbox.
export async function createICloudPhotoImporter({
  executable, account, poolRoot, destination, privateSession, advancedDataProtection = false,
} = {}) {
  if (typeof account !== 'string' || !/^[^\s@-][^\s@]*@[^\s@]+$/.test(account) || account.length > 254 ||
      typeof advancedDataProtection !== 'boolean') throw new Error('Invalid local iCloud import settings.');
  if (typeof executable !== 'string' || !isAbsolute(executable) || await realpath(executable) !== resolve(executable)) {
    throw new Error('An approved executable at an absolute path is required.');
  }
  const binary = await lstat(executable);
  if (!binary.isFile() || !(binary.mode & 0o111) || (binary.mode & 0o022)) {
    throw new Error('The approved executable must be a regular executable protected from group/other writes.');
  }
  const root = await directory(poolRoot);
  const target = await directory(destination);
  const session = await directory(privateSession);
  if (!within(root, target) || within(root, session) || root === session ||
      within(session, root) || ((await lstat(session)).mode & 0o077)) {
    throw new Error('Choose a folder below the approved pool and keep the Apple session private and outside that pool.');
  }

  let running = false;
  let trialPassed = false;
  return {
    async run(mode, { signal, confirmedTrial = false } = {}) {
      if (mode !== 'trial' && mode !== 'full') throw new Error('Choose an import trial or full import.');
      if (running) throw new Error('An iCloud Photos import is already running.');
      if (mode === 'full' && !trialPassed) throw new Error('Run the small import trial before the full import.');
      if (mode === 'full' && confirmedTrial !== true) throw new Error('Verify the trial media before approving the full import.');
      if (signal?.aborted) return { status: 'stopped' };
      running = true;
      if (mode === 'trial') trialPassed = false;
      try {
        // Fixed download-only arguments. Never add prune, delete, or caller-supplied options.
        const args = ['--username', account, '--directory', target,
          '--cookie-directory', session, '--size', 'original',
          ...(advancedDataProtection ? ['--adp-web-access'] : []),
          ...(mode === 'trial' ? ['--recent', '20'] : [])];
        const status = await new Promise(resolveStatus => {
          const child = spawn(executable, args, {
            cwd: session, shell: false, stdio: 'ignore',
            env: { PATH: '/usr/bin:/bin', HOME: session, LANG: 'C.UTF-8' },
            signal, timeout: mode === 'trial' ? 900_000 : 24 * 60 * 60 * 1000, killSignal: 'SIGKILL',
          });
          // Wait for process teardown, even if cancellation caused an error event.
          child.on('error', () => {});
          child.once('close', code => resolveStatus(signal?.aborted ? 'stopped'
            : code === 0 ? 'provider-finished' : 'needs-review'));
        });
        if (mode === 'trial' && status === 'provider-finished') trialPassed = true;
        // A zero exit is not yet evidence that every iCloud asset was copied.
        return { status };
      } finally {
        running = false;
      }
    },
  };
}
