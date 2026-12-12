import { createAgentContextHandler } from './agent-context-api.mjs';
// Local host supplies the same in-memory audit store used by actual context/device requests.
// No Vercel entry is created: separate stateless functions must not claim shared audit history.
export function createAgentEventsHandler({config,authConfig,client,verifierFactory,now,audit}={}){
  if(typeof audit?.read!=='function')throw Error('AUDIT_SOURCE_REQUIRED');
  const context=createAgentContextHandler({config,authConfig,client,verifierFactory,now});
  return async(req,res)=>{
    let status,body;
    const capture={set statusCode(value){status=value},setHeader(){},end(text){body=text}};
    await context(req,capture);
    res.setHeader('Content-Type','application/json; charset=utf-8');res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    if(status!==200){res.statusCode=status??503;res.end(body??'{"code":"AUTH_SERVICE_UNAVAILABLE"}');return;}
    try{
      const verified=JSON.parse(body),subjectId=verified.identity.user.id,projectId=verified.projectId;
      const data=audit.read({subjectId,projectId});res.statusCode=200;res.end(JSON.stringify(data));
    }catch{res.statusCode=503;res.end('{"code":"AUDIT_SOURCE_UNAVAILABLE"}');}
  };
}
