import {createHash} from 'node:crypto';
import {openNamespace} from './lds-namespace.mjs';
import {LdsReplicaSet} from './lds-replica-set.mjs';
import {scrubChunks} from './lds-scrub.mjs';
import {repairMissingChunk} from './lds-missing-repair.mjs';

// A single exclusive metadata owner backed by quorum-replicated immutable
// chunks. This is not replicated metadata or a multi-writer filesystem.
export async function openReplicatedNamespace(path, nodes, options = {}) {
  const replicas = new LdsReplicaSet(nodes, options);
  const chunks = {
    async put(bytes) {
      const receipt = await replicas.put(bytes);
      const id = createHash('sha256').update(bytes).digest('hex');
      if (receipt.id !== id || receipt.acknowledged.length < replicas.quorum)
        throw Error('invalid durable chunk quorum receipt');
      return id;
    },
    get: id => replicas.get(id)
  };
  const namespace = await openNamespace(path, chunks);
  // Maintenance covers live and historical mappings. No chunk reclamation or
  // corrupt-replica overwrite is attempted. Each page is intentionally bounded.
  async function page({after=null,limit=64}={}) {
    if (!Number.isSafeInteger(limit)||limit<1||limit>128||
        (after!==null&&(typeof after!=='string'||!/^[a-f0-9]{64}$/.test(after))))
      throw RangeError('invalid maintenance page');
    const eligible=(await namespace.referencedChunks()).filter(id=>after===null||id>after);
    const ids=eligible.slice(0,limit);
    return {ids,next:eligible.length>limit?ids.at(-1):null};
  }
  return Object.assign(namespace,{
    async scrubReferences(options) {
      const {ids,next}=await page(options);
      return {next,results:await scrubChunks({ids,nodes:replicas.nodes,limit:128})};
    },
    async repairMissingReferences(options) {
      const {ids,next}=await page(options);
      const results=[];
      for(const id of ids) {
        try { results.push(await repairMissingChunk(id,replicas.nodes)); }
        catch { results.push({id,healthy:0,status:'no verified repair source or repair unavailable'}); }
      }
      return {next,results};
    }
  });
}
