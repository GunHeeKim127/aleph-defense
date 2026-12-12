import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createAgentContextHandler } from '../src/agent-context-api.mjs';
import { createAgentDevicesHandler } from '../src/agent-devices-api.mjs';
import { createAgentAudit } from '../src/agent-audit.mjs';
import { createAgentEventsHandler } from '../src/agent-events-api.mjs';
// Secrets stay in this source project's child process. Never send the environment through IPC.
try{
  for(const name of ['.env.local','.env']){try{process.loadEnvFile(new URL('../'+name,import.meta.url));}catch(error){if(error.code!=='ENOENT')throw Error('CONFIG_INVALID');}}
  const config=JSON.parse(await readFile(new URL('../aleph.config.json',import.meta.url),'utf8'));
  const authConfig=JSON.parse(await readFile(new URL('../config/auth.json',import.meta.url),'utf8'));
  const audit=createAgentAudit();
  const routes=new Map([['/api/agent-context',createAgentContextHandler({config,authConfig,audit})],
    ['/api/agent-devices',createAgentDevicesHandler({config,authConfig,audit})],['/api/agent-events',createAgentEventsHandler({config,authConfig,audit})]]);
  const server=createServer((req,res)=>{
    const route=routes.get(req.url);
    if(req.headers.host!=='127.0.0.1:'+server.address().port||!route||req.headers.origin){res.writeHead(403);res.end();return;}
    Promise.resolve(route(req,res)).catch(()=>{if(!res.writableEnded){res.writeHead(503,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end('{"code":"SOURCE_UNAVAILABLE"}');}});
  });
  server.once('error',()=>{process.send?.({type:'failed'});process.exitCode=1;});
  server.listen(0,'127.0.0.1',()=>process.send?.({type:'ready',port:server.address().port}));
  process.once('disconnect',()=>{server.closeAllConnections();server.close(()=>process.exit());});
  for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>{server.closeAllConnections();server.close(()=>process.exit());});
}catch{process.send?.({type:'failed'});process.exitCode=1;}
