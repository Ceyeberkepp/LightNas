// Election-round coordinator for a fixed, authenticated membership.
// A majority result is evidence of votes, NOT a lease or write authorization.
// Callers must bind requestVote to the configured peer identity.
export async function campaign({id, members, state, log, requestVote, timeoutMs=1000}) {
  if (!Array.isArray(members) || new Set(members).size !== members.length ||
      members.length < 3 || !members.includes(id) ||
      members.some(x => typeof x !== 'string' || !x) ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000)
    throw Error('invalid campaign configuration');
  const term = state.snapshot().term + 1;
  const {lastLogTerm,lastLogIndex} = log;
  const vote = {term,candidate:id,lastLogTerm,lastLogIndex};
  const self = await state.requestVote({...vote,localLogTerm:lastLogTerm,localLogIndex:lastLogIndex});
  if (!self.granted || self.term !== term) return {term,won:false,voters:[]};
  const controller = new AbortController();
  const peers = members.filter(x => x !== id);
  let timer;
  const deadline = new Promise(resolve => { timer = setTimeout(() => {
    controller.abort(); resolve(null);
  }, timeoutMs); });
  const pending = peers.map(peer => Promise.race([deadline,
    Promise.resolve().then(() => requestVote(peer,vote,controller.signal))
      .then(reply => ({peer,reply}), () => null)]));
  let replies;
  try { replies = await Promise.all(pending); }
  finally { clearTimeout(timer); controller.abort(); }
  const voters = [id];
  let highest = term;
  for (const result of replies) {
    if (!result) continue;
    const {peer,reply} = result;
    if (!reply || !Number.isSafeInteger(reply.term) || reply.term < 1) continue;
    highest = Math.max(highest,reply.term);
    if (reply.term === term && reply.granted === true) voters.push(peer);
  }
  if (highest > term) await state.observeTerm(highest);
  return {term,won:state.snapshot().term === term && voters.length > members.length/2,voters};
}
