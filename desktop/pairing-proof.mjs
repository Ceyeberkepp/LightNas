import { createHash,randomBytes } from 'node:crypto';

export function desktopProofDigest(verifier) {
  if (typeof verifier!=='string' || !/^[A-Za-z0-9_-]{43}$/.test(verifier)) return null;
  const bytes=Buffer.from(verifier,'base64url');
  if (bytes.length!==32 || bytes.toString('base64url')!==verifier) return null;
  return createHash('sha256').update('lightnas-desktop-pair-v1\0').update(bytes).digest();
}

export function createDesktopPairingProof() {
  const verifier=randomBytes(32).toString('base64url');
  return {verifier,challenge:desktopProofDigest(verifier).toString('hex')};
}
