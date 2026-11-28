import { Engine, TOOLS } from '@awa/core';
import { loadConfig } from './src/config.ts';
import { MemoryControlStore } from './src/stores/memory.ts';
import { ClaudeAgentRuntime } from './src/runtime/claude.ts';
import { loadAgentDefinitions } from './src/runtime/specialists.ts';

const config = loadConfig({ ANTHROPIC_API_KEY: 'sk-ant-stub', ANTHROPIC_BASE_URL: 'http://127.0.0.1:8911', AWA_AGENT_HOME: '/tmp/claude-0/-home-user/0167e446-b859-5d8e-9515-2750167c25b0/scratchpad/agent-home', AWA_AGENT_PASS_ENV: '' });
if (!config.anthropic) throw new Error('no key');
const store = await MemoryControlStore.open();
const definitions = await loadAgentDefinitions(config.agent.dir, { awaTools: TOOLS.map((t) => t.name), defaultModel: 'sonnet', warn: console.warn });
const raw: unknown[] = [];
const runtime = new ClaudeAgentRuntime({
  agent: config.agent, anthropic: config.anthropic, store, definitions, tools: TOOLS,
  log: { info: console.log, warn: console.warn, debug: (m) => { if (process.env.DEBUG) console.log(m); } },
  env: { PATH: process.env.PATH },
  query: (params) => {
    const { query } = awaitImport;
    return (async function* () { for await (const m of query(params)) { raw.push(m); yield m; } })();
  },
});
const awaitImport = await import('@anthropic-ai/claude-agent-sdk');
const engine = new Engine({ store, runtime, incomeFlashMs: 0, onError: (e, c) => console.error('engine error', c, e) });
const events: string[] = [];
await engine.workspace('local', { name: 'Ada' });
await engine.subscribe('local', (e) => events.push(e.type === 'message.delta' ? `delta:${JSON.stringify(e.text)}` : e.type === 'tool.started' || e.type === 'tool.finished' ? `${e.type}:${e.tool.name}:${e.tool.id}:${e.tool.status}` : e.type === 'agent.state' ? `state:${e.state}` : e.type === 'run.finished' ? `run.finished:${e.costCents}` : e.type === 'error' ? `error:${e.message}` : e.type));
await engine.sendMessage('local', 'How are we doing?');
await engine.idle('local');
console.log('SESSION1', await store.getAgentSession('local'));
await engine.sendMessage('local', 'And now?');
await engine.idle('local');
console.log('EVENTS', events.join('\n'));
console.log('RAW TYPES', raw.map((m) => (typeof m === 'object' && m && 'type' in m ? `${String(m.type)}${'subtype' in m ? ':' + String(m.subtype) : ''}` : '?')).join(','));
const last = raw.at(-1);
console.log('RESULT', JSON.stringify(last).slice(0, 600));
console.log('SESSION', await store.getAgentSession('local'));
console.log('MESSAGE', JSON.stringify(engine.snapshot('local').messages.at(-1)));
