import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

const within = (root, candidate) => {
  const offset = relative(root, candidate);
  return offset !== '' && offset !== '..' && !offset.startsWith('..' + sep) && !isAbsolute(offset);
};

async function localIdentity(path, kind) {
  if (typeof path !== 'string' || !isAbsolute(path) || await realpath(path) !== resolve(path)) {
    throw new Error('Import paths must be existing absolute paths without symlinks.');
  }
  const stat = await lstat(path, { bigint: true });
  if (kind === 'provider' ? !stat.isFile() || !(stat.mode & 0o111n) || !!(stat.mode & 0o022n)
    : !stat.isDirectory() || (kind === 'session' && !!(stat.mode & 0o077n))) {
    throw new Error('Use a protected executable, an approved directory and a private Apple session.');
  }
  return kind === 'provider' ? `${stat.dev}:${stat.ino}:${stat.ctimeNs}`
    : `${stat.dev}:${stat.ino}`;
}

// Install-time settings only. Approve the pinned provider and provision its Apple
// session out of band. Do not pass browser request fields as this configuration.
// The launcher must supply a least-privilege service identity and filesystem sandbox.
export async function createICloudPhotoImporter({
  executable, account, poolRoot, destination, privateSession, advancedDataProtection = false,
  launchConfined,
} = {}) {
  if (typeof account !== 'string' || !/^[^\s@-][^\s@]*@[^\s@]+$/.test(account) || account.length > 254 ||
      typeof advancedDataProtection !== 'boolean') throw new Error('Invalid local iCloud import settings.');
  if (typeof launchConfined !== 'function') throw new Error('A confined iCloud worker is required.');
  const approvedPaths = [[executable, 'provider'], [poolRoot, 'pool'],
    [destination, 'destination'], [privateSession, 'session']];
  const inspectPaths = () => Promise.all(approvedPaths.map(([path, kind]) => localIdentity(path, kind)));
  const originalIdentities = await inspectPaths();
  const root = resolve(poolRoot), target = resolve(destination), session = resolve(privateSession);
  if (!within(root, target) || within(root, session) || root === session || within(session, root)) {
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
      if (mode === 'trial') trialPassed = false;
      if (signal?.aborted) return { status: 'stopped' };
      running = true;
      try {
        // A saved trial does not vouch for a folder or provider replaced
        // between runs. Filesystem confinement is still the launcher's job.
        const current = await inspectPaths().catch(() => null);
        if (!current || current.some((identity, i) => identity !== originalIdentities[i])) {
          trialPassed = false;
          return { status: 'needs-review' };
        }
        if (signal?.aborted) return { status: 'stopped' };
        // Fixed download-only arguments. Never add prune, delete, or caller-supplied options.
        const args = ['--username', account, '--directory', target,
          '--cookie-directory', session, '--size', 'original',
          ...(advancedDataProtection ? ['--adp-web-access'] : []),
          ...(mode === 'trial' ? ['--recent', '20'] : [])];
        // Only trusted application wiring supplies this broker. It must wait
        // for the entire isolated job to exit and return just its exit code.
        let code;
        try {
          code = await launchConfined(Object.freeze({
            executable, args: Object.freeze(args), destination: target, privateSession: session,
            signal, timeoutMs: mode === 'trial' ? 900_000 : 24 * 60 * 60 * 1000,
          }));
        } catch {
          // Do not return provider or broker errors, which could include account details.
        }
        const status = signal?.aborted ? 'stopped' : code === 0 ? 'provider-finished' : 'needs-review';
        if (mode === 'trial' && status === 'provider-finished') trialPassed = true;
        // A zero exit is not yet evidence that every iCloud asset was copied.
        return { status };
      } finally {
        running = false;
      }
    },
  };
}
