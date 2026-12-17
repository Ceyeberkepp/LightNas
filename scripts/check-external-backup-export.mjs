import { verifyExternalBackupExport } from '../src/external-backup-intake.mjs';

async function trustFromStdin() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 4096) throw Error();
    chunks.push(chunk);
  }
  const value = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== 3 || !['sourceId','bundleId','producerPublicKey'].every(key=>Object.hasOwn(value,key)))
    throw Error();
  return value;
}
try {
  if (process.argv.length !== 3) throw Error();
  const trust = await trustFromStdin();
  const summary = await verifyExternalBackupExport({...trust,exportDirectory:process.argv[2]});
  process.stdout.write(JSON.stringify(summary)+'\n');
} catch {
  process.stderr.write('The portable backup export did not pass verification. Supply an absolute export directory and independent trust JSON.\n');
  process.exitCode = 1;
}
