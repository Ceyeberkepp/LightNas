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
export async function sendAgentReport({snapshot, credential, proofHeaders = {}, trustedLicenseUrl = process.env.LIGHTNAS_LICENSE_SERVER_URL, endpoint = agentEndpoint(trustedLicenseUrl), fetchImpl = fetch}) {
  if (!endpoint || !credential) return {sent:false, reason:'not-configured'};
  // Never forward a paid credential to an arbitrary or non-TLS endpoint.
  const target = new URL(endpoint);
  const trusted = agentEndpoint(trustedLicenseUrl);
  if (!trusted || target.href !== trusted) throw Error('Invalid agent report endpoint');
  if (target.protocol !== 'https:' || target.username || target.password ||
      target.search || target.hash || target.pathname !== '/api/v1/agent/report')
    throw Error('Invalid agent report endpoint');
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot))
    throw Error('Agent report must be an object');
  const body = JSON.stringify(snapshot);
  if (typeof body !== 'string' || !body.startsWith('{')) throw Error('Agent report must be an object');
  const headers = new Headers();
  const seen = new Set();
  for (const [name, value] of Object.entries(proofHeaders)) {
    if (!['x-lightnas-device-nonce','x-lightnas-device-time','x-lightnas-device-signature'].includes(name.toLowerCase()))
      throw Error('Invalid device proof header');
    const normalized = name.toLowerCase();
    if (seen.has(normalized) || typeof value !== 'string' || !value.trim())
      throw Error('Invalid device proof header');
    seen.add(normalized);
    headers.set(normalized, value);
  }
  if (seen.size !== 0 && seen.size !== 3) throw Error('Incomplete device proof headers');
  headers.set('Authorization', 'Bearer '+credential);
  headers.set('Content-Type', 'application/json');
  if (Buffer.byteLength(body) > 65536) throw Error('Agent report exceeds size limit');
  const response = await fetchImpl(target.href, {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(15000),
    headers,
    body
  });
  await response.body?.cancel().catch(()=>{});
  return {sent:response.ok, status:response.status};
}
