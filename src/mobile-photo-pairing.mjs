import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';

const CHALLENGE = /^[0-9a-f]{64}$/;
const VERIFIER = /^[A-Za-z0-9_-]{43}$/;
const TTL_MS = 5 * 60 * 1000;
const MAX_PENDING = 128;
const MAX_PER_OWNER = 8;
const fail = (status, message) => Object.assign(new Error(message), { status });

function verifierDigest(verifier) {
  if (typeof verifier !== 'string' || !VERIFIER.test(verifier)) return null;
  const bytes = Buffer.from(verifier, 'base64url');
  if (bytes.length !== 32 || bytes.toString('base64url') !== verifier) return null;
  return createHash('sha256').update(bytes).digest();
}

// In-memory approval capability. A restart deliberately discards pending
// approvals. The future HTTP adapter must obtain owner from an authenticated
// local session, and must never accept an owner supplied by the phone.
export function createMobilePhotoPairing({ now = Date.now } = {}) {
  const pending = new Map();
  function prune(time) {
    for (const [id, entry] of pending) if (entry.expiresAt <= time) pending.delete(id);
  }

  return {
    approve(owner, { name, challenge } = {}) {
      if (typeof owner !== 'string' || !owner || owner.length > 128) throw fail(403, 'Owner approval required.');
      if (typeof name !== 'string' || !name.trim() || name.trim().length > 64 || /[\u0000-\u001f\u007f]/.test(name) ||
          typeof challenge !== 'string' || !CHALLENGE.test(challenge)) throw fail(400, 'Invalid phone pairing request.');
      const time = now();
      prune(time);
      for (const [id, entry] of pending) {
        if (entry.owner === owner && entry.challenge === challenge) pending.delete(id);
      }
      if (pending.size >= MAX_PENDING || [...pending.values()].filter(entry => entry.owner === owner).length >= MAX_PER_OWNER) {
        throw fail(429, 'Too many pending phone pairings. Try again after they expire.');
      }
      const id = randomUUID();
      const expiresAt = time + TTL_MS;
      pending.set(id, { owner, name: name.trim(), challenge, expiresAt });
      return { id, expiresAt: new Date(expiresAt).toISOString() };
    },

    cancel(owner, id) {
      prune(now());
      const entry = pending.get(id);
      return Boolean(entry && owner === entry.owner && pending.delete(id));
    },

    // Consumption happens synchronously before returning to the caller.
    // A failed downstream credential issue requires a new owner approval.
    redeem(id, verifier) {
      prune(now());
      const entry = pending.get(id);
      const digest = verifierDigest(verifier);
      if (!entry || !digest || !timingSafeEqual(digest, Buffer.from(entry.challenge, 'hex'))) {
        throw fail(401, 'Phone pairing approval or proof is invalid.');
      }
      pending.delete(id);
      return { owner: entry.owner, name: entry.name, purpose: 'photo-backup-upload-only' };
    },
  };
}
