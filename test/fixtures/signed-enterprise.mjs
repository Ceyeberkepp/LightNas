import { generateKeyPairSync, sign } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Set up the normal verifier with a disposable key, before importing the server.
export function signedEnterpriseFixture(context, directory) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const path = join(directory, 'enterprise-receipt.json');
  const settings = {
    LIGHTNAS_LICENSE_RECEIPT: path,
    LIGHTNAS_LICENSE_PUBLIC_KEY_PEM: publicKey.export({ type: 'spki', format: 'pem' }),
    LIGHTNAS_LICENSE_SERVER_URL: ''
  };
  const old = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  context.after(() => {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  return async (instanceId, features) => {
    if (!instanceId) throw Error('The test appliance has no ID');
    const bytes = Buffer.from(JSON.stringify({
      instanceId, edition: 'enterprise', features,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString()
    }));
    await writeFile(path, JSON.stringify({
      payload: bytes.toString('base64url'),
      signature: sign(null, bytes, privateKey).toString('base64url')
    }));
  };
}
