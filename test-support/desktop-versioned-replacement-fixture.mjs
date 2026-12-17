import { createHash } from 'node:crypto';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// In-memory reference model, not a filesystem or network write transport.
// The owning backend would have to persist the version and pointer together.
export function createVersionedReplacementFixture(initial) {
  let published={version:1,bytes:Buffer.from(initial)};
  return {
    observe() { return {version:published.version, sha256:digest(published.bytes)}; },
    read() { return Buffer.from(published.bytes); },
    compareAndPublish(expected, bytes, expectedSourceHash) {
      const staging=Buffer.from(bytes);
      if (digest(staging)!==expectedSourceHash) return 'source-changed';
      // No await or external writer in this reference model. Real backends
      // must guarantee these two statements form one durable transaction.
      if (!expected || expected.version!==published.version ||
          expected.sha256!==digest(published.bytes)) return 'destination-changed';
      published={version:published.version+1,bytes:staging};
      return 'replaced';
    },
  };
}
