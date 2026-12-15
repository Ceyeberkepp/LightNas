// Outbound-only transport. Caller supplies a verified Enterprise credential
// and administrator-approved snapshot. Device-bound credentials also need proof.
export function agentEndpoint(config = process.env.LIGHTNAS_LICENSE_SERVER_URL) {
  try {
    const url = new URL(config);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
        url.pathname !== '/api/v1/license/verify') return null;
    return new URL('/api/v1/agent/report', url).href;
  } catch { return null; }
}
export async function sendAgentReport({snapshot, credential, proofHeaders = {}, endpoint = agentEndpoint(), fetchImpl = fetch}) {
  if (!endpoint || !credential) return {sent:false, reason:'not-configured'};
  const body = JSON.stringify(snapshot);
  if (Buffer.byteLength(body) > 65536) throw Error('Agent report exceeds size limit');
  const response = await fetchImpl(endpoint, {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(15000),
    headers:{...proofHeaders, Authorization:'Bearer '+credential, 'Content-Type':'application/json'},
    body
  });
  await response.body?.cancel().catch(()=>{});
  return {sent:response.ok, status:response.status};
}
