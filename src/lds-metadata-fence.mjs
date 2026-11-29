// Local durable fencing primitive, not distributed consensus.
// Use a dedicated WAL with exclusive ownership. Only an authenticated,
// consensus-validated authority may call advance. Never expose it to clients.
export function createMetadataFence(wal, members) {
  const allowed = new Set(members);
  if (!Array.isArray(members) || allowed.size !== members.length || allowed.size < 3 ||
      members.some(x => typeof x !== 'string' || !x)) throw Error('invalid membership');
  let term = 0, leader = null, queue = Promise.resolve(), failed = false;
  const valid = (t,l) => Number.isSafeInteger(t) && t > 0 && allowed.has(l);
  for (const {value:r} of wal.replay()) {
    if (!r || !valid(r.term,r.leader)) throw Error('invalid fence history');
    if (r.kind === 'fence' && r.term > term) { term = r.term; leader = r.leader; }
    else if (r.kind !== 'mutation' || r.term !== term || r.leader !== leader ||
             !Object.hasOwn(r,'value')) throw Error('invalid fence history');
  }
  function serial(fn) {
    const p = queue.then(() => { if (failed) throw Error('fence requires recovery'); return fn(); });
    queue = p.catch(() => {});
    return p;
  }
  async function persist(r) {
    try { return await wal.append(r); } catch(e) { failed = true; throw e; }
  }
  return {
    snapshot() { if (failed) throw Error('fence requires recovery'); return {term,leader}; },
    advance(t,l) {
      return serial(async () => {
        if (!valid(t,l) || t < term || (t === term && l !== leader)) throw Error('stale or conflicting fence');
        if (t > term) { await persist({kind:'fence',term:t,leader:l}); term=t; leader=l; }
        return {term,leader};
      });
    },
    append(t,l,value) {
      let copy;
      try { const s=JSON.stringify(value); if(s===undefined) throw Error('invalid mutation'); copy=JSON.parse(s); }
      catch(e) { return Promise.reject(e); }
      return serial(async () => {
        if (!valid(t,l) || t !== term || l !== leader) throw Error('write fenced');
        return persist({kind:'mutation',term:t,leader:l,value:copy});
      });
    }
  };
}
