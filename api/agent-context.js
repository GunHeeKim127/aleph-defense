import { readFileSync } from 'node:fs';
import { createAgentContextHandler } from '../src/agent-context-api.mjs';
const config = JSON.parse(readFileSync(new URL('../aleph.config.json', import.meta.url), 'utf8'));
const authConfig = JSON.parse(readFileSync(new URL('../config/auth.json', import.meta.url), 'utf8'));
export default createAgentContextHandler({ config, authConfig });
