import { readFileSync } from 'node:fs';
import { createAgentDevicesHandler } from '../src/agent-devices-api.mjs';
const config=JSON.parse(readFileSync(new URL('../aleph.config.json',import.meta.url),'utf8'));
const authConfig=JSON.parse(readFileSync(new URL('../config/auth.json',import.meta.url),'utf8'));
export default createAgentDevicesHandler({config,authConfig});
