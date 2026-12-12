import { createHash } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { createLoginVerifier } from './verify-login.mjs';

const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const hash = value => createHash('sha256').update(value).digest('hex');
export function createBridgeClient({ config, authConfig, clientFactory = createClient } = {}) {
  const base = new URL(authConfig.projectUrl);
  if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/'
    || base.origin + '/auth/v1' !== config.identityProvider.issuer
    || typeof authConfig.publishableKey !== 'string' || !authConfig.publishableKey) throw Error('BRIDGE_CONFIG_INVALID');
  return clientFactory(base.origin, authConfig.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (url, options = {}) => fetch(url, { ...options,
      redirect: 'error', signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000) }) },
  });
}
// Existing authentication is reused. No service key, database writes, cookies or XDR fixture reads.
export function createAgentContextHandler({ config, authConfig, client,
  verifierFactory = createLoginVerifier, now = () => Date.now(), audit } = {}) {
  const sdk = client ?? createBridgeClient({ config, authConfig });
  const verify = verifierFactory({ config, supabaseClient: sdk });
  const app = new URL(config.publicAppUrl);
  if (app.protocol !== 'https:' || app.username || app.password || app.pathname !== '/') throw Error('BRIDGE_CONFIG_INVALID');
  const projectId = 'defense-' + hash(app.origin);
  return async (req, res) => {
    const send = (status, body) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return send(405, { code: 'METHOD_NOT_ALLOWED' }); }
    if (req.url?.includes('?')) return send(400, { code: 'REQUEST_INVALID' });
    if (req.headers.origin && req.headers.origin !== app.origin) return send(403, { code: 'ORIGIN_REJECTED' });
    // This is an explicit bearer-only API; browser login cookies are not exported.
    const authorization = req.headers.authorization;
    if (typeof authorization !== 'string' || authorization.length > 8192
      || !/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(authorization))
      return send(401, { code: 'AUTH_REQUIRED' });
    try {
      const owner = await verify(authorization);
      if (owner?.kind !== 'student' || !uuid(owner.userId)) return send(401, { code: 'AUTH_REJECTED' });
      const token = authorization.slice(7);
      // Online check: a signed claim alone is not a current account availability check.
      const user = await sdk.auth.getUser(token);
      if (user.error || user.data?.user?.id !== owner.userId) return send(401, { code: 'AUTH_REJECTED' });
      const claimsResult = await sdk.auth.getClaims(token);
      const claims = claimsResult.data?.claims;
      const time = now();
      if (claimsResult.error || claims?.sub !== owner.userId
        || claims.iss !== config.identityProvider.issuer
        || claims.aud !== config.identityProvider.audience || claims.role !== 'authenticated'
        || !Number.isSafeInteger(claims.exp) || claims.exp * 1000 <= time)
        return send(401, { code: 'AUTH_REJECTED' });
      const sessionId = uuid(claims.session_id) ? claims.session_id : 'unknown';
      const subjectId = 'user-' + hash(projectId + ':' + owner.userId);
      audit?.recordContext({subjectId,projectId,sessionId,sessionStatus:sessionId==='unknown'?'unknown':'active'});
      return send(200, {
        schema: 'kriptea.defense.context.v1', projectId, checkedAt: new Date(time).toISOString(),
        expiresAt: new Date(claims.exp * 1000).toISOString(), capabilities: ['identity', 'current-auth-session'],
        identity: {
          user: { id: subjectId, label: '자료실 인증 사용자 ' + subjectId.slice(-8) },
          device: { id: 'unknown', label: '기기 등록·보안 상태 확인 불가', status: 'unknown' },
          session: { id: sessionId, status: sessionId === 'unknown' ? 'unknown' : 'active' },
        },
        limitations: ['SDP_NOT_CONNECTED', 'XDR_NOT_CONNECTED', 'DEVICE_NOT_VERIFIED', 'NO_ACTIONS'],
      });
    } catch { return send(503, { code: 'AUTH_SERVICE_UNAVAILABLE' }); }
  };
}
