import { createHash } from 'node:crypto';
import { createLoginVerifier } from './verify-login.mjs';
import { createBridgeClient } from './agent-context-api.mjs';
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const registrationText = {pending:'승인 대기', approved:'승인됨', revoked:'철회됨'};
export function createAgentDevicesHandler({ config, authConfig, env = process.env, client,
  verifierFactory = createLoginVerifier, request = fetch, now = () => Date.now(), audit } = {}) {
  const sdk = client ?? createBridgeClient({config,authConfig});
  const verify = verifierFactory({config,supabaseClient:sdk});
  const projectId = 'defense-' + createHash('sha256').update(new URL(config.publicAppUrl).origin).digest('hex');
  return async(req,res)=>{
    const send=(status,body)=>{res.statusCode=status;res.setHeader('Content-Type','application/json; charset=utf-8');res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.end(JSON.stringify(body));};
    if(req.method!=='GET'){res.setHeader('Allow','GET');return send(405,{code:'METHOD_NOT_ALLOWED'});}
    if(req.url?.includes('?'))return send(400,{code:'REQUEST_INVALID'});
    if(req.headers.origin && req.headers.origin!==new URL(config.publicAppUrl).origin)return send(403,{code:'ORIGIN_REJECTED'});
    const authorization=req.headers.authorization;
    if(typeof authorization!=='string'||authorization.length>8192||!/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(authorization))return send(401,{code:'AUTH_REQUIRED'});
    try{
      const owner=await verify(authorization);
      if(owner?.kind!=='student'||!uuid(owner.userId))return send(401,{code:'AUTH_REJECTED'});
      const user=await sdk.auth.getUser(authorization.slice(7));
      if(user.error||user.data?.user?.id!==owner.userId)return send(401,{code:'AUTH_REJECTED'});
      const base=new URL(authConfig.projectUrl);
      if(base.protocol!=='https:'||base.origin+'/auth/v1'!==config.identityProvider.issuer
        ||typeof env.SUPABASE_SECRET_KEY!=='string'||!env.SUPABASE_SECRET_KEY
        ||env.SUPABASE_URL&&new URL(env.SUPABASE_URL).origin!==base.origin)return send(503,{code:'DEVICE_SOURCE_NOT_CONFIGURED'});
      const url=new URL('/rest/v1/learning_device_approvals',base);
      url.searchParams.set('select','owner_id,device_id,status,requested_at,approved_at');
      url.searchParams.set('owner_id','eq.'+owner.userId);
      url.searchParams.set('status','neq.revoked');url.searchParams.set('order','requested_at.desc,device_id.asc');url.searchParams.set('limit','101');
      const response=await request(url,{method:'GET',redirect:'error',headers:{apikey:env.SUPABASE_SECRET_KEY},signal:AbortSignal.timeout(5000)});
      if(!response.ok)return send(503,{code:'DEVICE_SOURCE_UNAVAILABLE'});
      const text=await response.text();if(text.length>131072)throw Error();
      const rows=JSON.parse(text);
      if(!Array.isArray(rows)||rows.length>101||rows.some(row=>row.owner_id!==owner.userId||!uuid(row.device_id)
        ||!['pending','approved'].includes(row.status)||!Number.isFinite(Date.parse(row.requested_at))
        ||row.status==='approved'&&!Number.isFinite(Date.parse(row.approved_at)))
        ||new Set(rows.map(row=>row.device_id)).size!==rows.length)throw Error();
      const subjectId='user-'+createHash('sha256').update(projectId+':'+owner.userId).digest('hex');
      audit?.recordDevices({subjectId,projectId,returned:Math.min(rows.length,100),truncated:rows.length>100});
      return send(200,{schema:'kriptea.defense.devices.v1',projectId,subjectId,checkedAt:new Date(now()).toISOString(),
        limit:100,truncated:rows.length>100,devices:rows.slice(0,100).map(row=>({id:row.device_id,
          label:'자료실 등록 기기 '+row.device_id.slice(-8)+' · '+registrationText[row.status]+'('+row.status+') · 보안 기준 확인 불가',
          status:'unknown',registrationStatus:row.status,requestedAt:row.requested_at,approvedAt:row.approved_at??null}))});
    }catch{return send(503,{code:'DEVICE_SOURCE_UNAVAILABLE'});}
  };
}
