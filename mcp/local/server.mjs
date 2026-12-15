#!/usr/bin/env node
// Qumint MCP (local signer). An MCP server over stdio for Claude Desktop, Claude Code, Cursor and
// other MCP clients. No npm install: needs Node.js 20 or newer only.
//
//   node server.mjs            run as an MCP server (your AI app starts it; see SETUP.md)
//   node server.mjs setup      open the setup page in your browser (makes the 24 words + agent wallet)
//   node server.mjs status     print the agent wallet, balance and limits
//
// Files live in %USERPROFILE%\.qumint-mcp (Windows) or ~/.qumint-mcp. Set QUMINT_MCP_HOME to move them.
import readline from 'node:readline';
import { Rpc, addr } from './lib/sol.mjs';
import * as S from './lib/store.mjs';
import { Actions } from './lib/actions.mjs';
import { Approvals } from './lib/approve.mjs';
import { TOOLS, INSTRUCTIONS, Handlers } from './lib/tools.mjs';

export const VERSION = '1.0.0';
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const log = (m) => process.stderr.write(`[qumint-mcp] ${m}\n`);
console.log = (...a) => log(a.join(' ')); // stdout belongs to the MCP protocol

export async function makeServer({ cfg = S.loadConfig(), fetchImpl } = {}) {
  const rpc = new Rpc(cfg.rpc, fetchImpl);
  const actions = new Actions(cfg, rpc);
  const approvals = new Approvals(cfg, log);
  await approvals.start();
  const h = new Handlers(cfg, rpc, actions, approvals);
  async function onMessage(msg) {
    const { id, method, params = {} } = msg;
    const isReq = id !== undefined && id !== null;
    try {
      if (method === 'initialize') {
        const want = params.protocolVersion;
        return isReq && { jsonrpc: '2.0', id, result: {
          protocolVersion: PROTOCOLS.includes(want) ? want : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'qumint', title: 'Qumint (local signer)', version: VERSION },
          instructions: INSTRUCTIONS,
        } };
      }
      if (method === 'ping') return isReq && { jsonrpc: '2.0', id, result: {} };
      if (method === 'tools/list') return isReq && { jsonrpc: '2.0', id, result: { tools: TOOLS } };
      if (method === 'tools/call') {
        try {
          const out = await h.call(params.name, params.arguments || {});
          return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], structuredContent: out, isError: false } };
        } catch (e) {
          return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'Error: ' + (e.message || String(e)) }], isError: true } };
        }
      }
      if (method && method.startsWith('notifications/')) return null;
      return isReq && { jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found: ' + method } };
    } catch (e) {
      return isReq && { jsonrpc: '2.0', id, error: { code: -32603, message: e.message } };
    }
  }
  return { onMessage, approvals, handlers: h, cfg };
}

async function main() {
  const cmd = process.argv[2];
  const cfg = S.loadConfig();
  if (cmd === 'status') {
    const { handlers } = await makeServer({ cfg });
    log(JSON.stringify(await handlers.call('qumint_status'), null, 2)); process.exit(0);
  }
  if (cmd === 'setup') {
    const { handlers, approvals } = await makeServer({ cfg });
    const r = await handlers.call('qumint_setup');
    if (r.setUp) { log('already set up. agent wallet: ' + r.wallet); process.exit(0); }
    const req = approvals.reqs.get(r.request);
    log(`the setup page should open in your browser. if it didn't, paste this link into your browser:\n${approvals.base()}/a/${req.secret}\nkeep this window open until the page says done.`);
    while (['waiting', 'running'].includes(req.status)) await approvals.wait(req, 60_000);
    log(req.status === 'done' ? `done. agent wallet: ${req.result.wallet}\nsend it a little SOL, then add the server to your AI app (SETUP.md).` : 'setup ' + req.status);
    process.exit(0);
  }
  const { onMessage } = await makeServer({ cfg });
  log(`ready (${cfg.network}, wallet ${S.keystoreWallet() || 'not set up'})`);
  const rl = readline.createInterface({ input: process.stdin });
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let msg; try { msg = JSON.parse(line); } catch { return out({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); }
    const batch = Array.isArray(msg) ? msg : [msg];
    const res = (await Promise.all(batch.map(onMessage))).filter(Boolean);
    if (res.length) out(Array.isArray(msg) ? res : res[0]);
  });
  rl.on('close', () => process.exit(0));
}
void addr;
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('server.mjs')) main().catch((e) => { log(e.stack || e.message); process.exit(1); });
