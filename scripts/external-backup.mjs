import { readExternalBackupOperatorConfig } from '../src/external-backup-operator-config.mjs';
import {
  createExternalBackupIntake,
  createExternalBackupRecoveryCheck,
  createExternalBackupRecoveryExport,
  createExternalBackupRecoveryRehearsal,
  createExternalBackupSealer,
} from '../src/external-backup-intake.mjs';

async function readProof() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 4096) throw new Error('Invalid or oversized producer proof.');
    chunks.push(chunk);
  }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new Error('Invalid or oversized producer proof.'); }
}

async function main([configPath, command, bundleId, ...extra]) {
  const incoming = command === 'verify' || command === 'seal';
  const stored = command === 'check' || command === 'rehearse' || command === 'export';
  if (!configPath || extra.length || (!incoming && !stored) || (incoming && bundleId !== undefined) || (stored && !bundleId)) {
    throw new Error('Usage: external-backup.mjs CONFIG (verify|seal < proof.json | check|rehearse|export BUNDLE_ID)');
  }
  const config = await readExternalBackupOperatorConfig(configPath);
  if (command === 'verify') return createExternalBackupIntake(config)(await readProof());
  if (command === 'seal') return createExternalBackupSealer(config)(await readProof());
  if (command === 'check') return createExternalBackupRecoveryCheck(config)(bundleId);
  if (command === 'export') return createExternalBackupRecoveryExport(config)(bundleId);
  return createExternalBackupRecoveryRehearsal(config)(bundleId);
}

try {
  const { proof, object, ...summary } = await main(process.argv.slice(2));
  process.stdout.write(JSON.stringify(summary) + '\n');
} catch (error) {
  // Keep producer-controlled paths, platform errors and proof contents out of logs.
  const message = error instanceof Error && !error.code ? error.message : 'Backup operation failed.';
  process.stderr.write(message + '\n');
  process.exitCode = 1;
}
