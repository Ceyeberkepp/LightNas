import {open, readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {dirname} from 'node:path';

const MAX = 1024 * 1024;
const hash = b => createHash('sha256').update(b).digest();
const MAGIC = Buffer.from('LDS1');

// Experimental local metadata journal. Caller must provide exclusive ownership
// of the file for its entire lifetime; this is not a consensus or fencing layer.
export async function openMetadataWal(path) {
  const file = await open(path, 'a+', 0o600);
  let records = [], tail = Promise.resolve(), failed = false, closed = false;
  try {
    const dir = await open(dirname(path), 'r');
    try { await dir.sync(); } finally { await dir.close(); }
    const bytes = await readFile(file);
    let pos = 0;
    while (pos < bytes.length) {
      if (bytes.length - pos < 8) break;
      if (!bytes.subarray(pos, pos + 4).equals(MAGIC)) throw Error('invalid WAL magic');
      const n = bytes.readUInt32BE(pos + 4);
      if (!n || n > MAX) throw Error('invalid WAL length');
      const end = pos + 8 + n + 32;
      if (end > bytes.length) break;
      const frame = bytes.subarray(pos, end - 32);
      if (!hash(frame).equals(bytes.subarray(end - 32, end))) throw Error('WAL checksum mismatch');
      const entry = JSON.parse(frame.subarray(8).toString('utf8'));
      if (entry.sequence !== records.length + 1 || !Object.hasOwn(entry, 'value')) throw Error('invalid WAL sequence');
      records.push(entry);
      pos = end;
    }
    if (pos !== bytes.length) { await file.truncate(pos); await file.sync(); }
  } catch (e) { await file.close(); throw e; }
  return {
    replay() { return structuredClone(records); },
    append(value) {
      if (closed) return Promise.reject(Error('WAL closed'));
      let snapshot;
      try { snapshot = JSON.stringify(value); if (snapshot === undefined) throw Error('invalid WAL value'); }
      catch (e) { return Promise.reject(e); }
      const operation = tail.then(async () => {
        if (failed) throw Error('WAL requires recovery');
        const entry = {sequence: records.length + 1, value: JSON.parse(snapshot)};
        const payload = Buffer.from(JSON.stringify(entry));
        if (payload.length > MAX) throw Error('WAL record too large');
        const header = Buffer.alloc(8);
        MAGIC.copy(header); header.writeUInt32BE(payload.length, 4);
        const frame = Buffer.concat([header, payload]);
        const bytes = Buffer.concat([frame, hash(frame)]);
        try {
          let offset = 0;
          while (offset < bytes.length) {
            const {bytesWritten} = await file.write(bytes, offset, bytes.length - offset, null);
            if (!bytesWritten) throw Error('short WAL write');
            offset += bytesWritten;
          }
          await file.sync();
        } catch (e) { failed = true; throw e; }
        records.push(entry);
        return entry.sequence;
      });
      tail = operation.catch(() => {});
      return operation;
    },
    async close() { if (closed) return; closed = true; await tail; await file.close(); }
  };
}
