// Durable local election state. This is a building block, not a Raft
// implementation or a distributed write authorization mechanism.
// The WAL must have exactly one owner and be dedicated to election state.
export function createElectionState(wal, members) {
  const allowed = new Set(members);
  if (!Array.isArray(members) || allowed.size !== members.length || allowed.size < 3 ||
      members.some(id => typeof id !== 'string' || !id.length)) throw Error('invalid membership');
  let state = {term:0, votedFor:null};
  let queue = Promise.resolve(), failed = false;
  const validTerm = t => Number.isSafeInteger(t) && t > 0;
  for (const {value:v} of wal.replay()) {
    if (!v || v.kind !== 'election' || !validTerm(v.term) || v.term < state.term ||
        (v.votedFor !== null && !allowed.has(v.votedFor)) ||
        (v.term === state.term && state.votedFor !== null && v.votedFor !== state.votedFor))
      throw Error('invalid election history');
    state = {term:v.term,votedFor:v.votedFor};
  }
  function serialize(fn) {
    const result = queue.then(() => {
      if (failed) throw Error('election state requires recovery');
      return fn();
    });
    queue = result.catch(() => {});
    return result;
  }
  async function persist(next) {
    try { await wal.append({kind:'election',...next}); }
    catch (e) { failed = true; throw e; }
    state = next;
  }
  return {
    snapshot() { if (failed) throw Error('election state requires recovery'); return {...state}; },
    observeTerm(term) {
      return serialize(async () => {
        if (!validTerm(term)) throw Error('invalid term');
        if (term > state.term) await persist({term,votedFor:null});
        return {...state};
      });
    },
    requestVote({term,candidate,lastLogTerm,lastLogIndex,localLogTerm,localLogIndex}) {
      return serialize(async () => {
        const indexes = [lastLogTerm,lastLogIndex,localLogTerm,localLogIndex];
        if (!validTerm(term) || !allowed.has(candidate) ||
            indexes.some(n => !Number.isSafeInteger(n) || n < 0) ||
            lastLogTerm > term || localLogTerm > Math.max(term,state.term))
          throw Error('invalid vote request');
        if (term < state.term) return {term:state.term,granted:false};
        if (term > state.term) await persist({term,votedFor:null});
        const fresh = lastLogTerm > localLogTerm ||
          (lastLogTerm === localLogTerm && lastLogIndex >= localLogIndex);
        if (!fresh || (state.votedFor !== null && state.votedFor !== candidate))
          return {term:state.term,granted:false};
        if (state.votedFor === null) await persist({term,votedFor:candidate});
        return {term:state.term,granted:true};
      });
    }
  };
}
