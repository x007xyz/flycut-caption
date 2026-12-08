import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { after, before, describe, it } from 'node:test';
import WebSocket from 'ws';

const PORT = 47000 + Math.floor(Math.random() * 1000);
const TOKEN = 'test-token';
const ORIGIN = 'http://localhost:5173';
const TOOLS = [{ name: 'flycut_get_state', description: 'state', inputSchema: { type: 'object' } }];

let bridge;
let nextId = 1;
const waiters = new Map();
const notifications = [];

function rpc(method, params) {
  const id = nextId++;
  bridge.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  return new Promise((resolve) => waiters.set(id, resolve));
}

function openPage(origin = ORIGIN) {
  return new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { Origin: origin } });
}

async function waitFor(predicate, timeoutMs = 3000) {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('flycut-mcp-bridge', () => {
  before(async () => {
    bridge = spawn(process.execPath, ['bin/flycut-mcp-bridge.mjs'], {
      env: { ...process.env, FLYCUT_MCP_PORT: String(PORT), FLYCUT_MCP_TOKEN: TOKEN },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    createInterface({ input: bridge.stdout }).on('line', (line) => {
      const message = JSON.parse(line);
      if (message.id !== undefined && waiters.has(message.id)) {
        waiters.get(message.id)(message);
        waiters.delete(message.id);
      } else if (message.method) {
        notifications.push(message.method);
      }
    });
    let stderr = '';
    bridge.stderr.on('data', (chunk) => { stderr += chunk; });
    await waitFor(() => stderr.includes('flycutBridgeToken='));
  });

  after(() => bridge.kill());

  it('negotiates the protocol and reports pairing info before a tab connects', async () => {
    const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
    assert.equal(init.result.protocolVersion, '2025-06-18');
    assert.deepEqual(init.result.capabilities, { tools: { listChanged: true } });
    bridge.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

    const list = await rpc('tools/list');
    assert.deepEqual(list.result.tools.map((t) => t.name), ['flycut_bridge_status']);

    const status = await rpc('tools/call', { name: 'flycut_bridge_status', arguments: {} });
    assert.equal(status.result.structuredContent.connected, false);
    assert.match(status.result.structuredContent.pairingUrl, new RegExp(`flycutBridge=ws%3A%2F%2F127\\.0\\.0\\.1%3A${PORT}&flycutBridgeToken=${TOKEN}`));
  });

  it('rejects disallowed origins and wrong tokens', async () => {
    const foreign = openPage('https://evil.example');
    const rejected = await new Promise((resolve) => {
      foreign.on('unexpected-response', (_req, res) => resolve(res.statusCode));
      foreign.on('error', () => {});
    });
    assert.equal(rejected, 403);

    const wrong = openPage();
    wrong.on('open', () => wrong.send(JSON.stringify({ type: 'hello', token: 'nope', tools: TOOLS })));
    const code = await new Promise((resolve) => wrong.on('close', resolve));
    assert.equal(code, 4401);

    for (const payload of ['null', '42', 'not json']) {
      const malformed = openPage();
      malformed.on('open', () => malformed.send(payload));
      assert.equal(await new Promise((resolve) => malformed.on('close', resolve)), 4401);
    }
    assert.equal(bridge.exitCode, null);
  });

  it('forwards tool calls to the connected tab and returns results and errors', async () => {
    const page = openPage();
    page.on('open', () => page.send(JSON.stringify({ type: 'hello', token: TOKEN, tools: TOOLS })));
    page.on('message', (raw) => {
      const call = JSON.parse(String(raw));
      if (call.arguments.fail) {
        page.send(JSON.stringify({ type: 'result', id: call.id, ok: false, error: { code: 'NO_MEDIA', message: 'No media' } }));
      } else {
        page.send(JSON.stringify({ type: 'result', id: call.id, ok: true, result: { stage: 'upload', echo: call.name } }));
      }
    });
    await waitFor(() => notifications.includes('notifications/tools/list_changed'));

    const list = await rpc('tools/list');
    assert.deepEqual(list.result.tools.map((t) => t.name), ['flycut_bridge_status', 'flycut_get_state']);

    const ok = await rpc('tools/call', { name: 'flycut_get_state', arguments: {} });
    assert.equal(ok.result.isError, false);
    assert.deepEqual(ok.result.structuredContent, { stage: 'upload', echo: 'flycut_get_state' });

    const failed = await rpc('tools/call', { name: 'flycut_get_state', arguments: { fail: true } });
    assert.equal(failed.result.isError, true);
    assert.equal(failed.result.structuredContent.error.code, 'NO_MEDIA');

    const unknown = await rpc('tools/call', { name: 'flycut_nope', arguments: {} });
    assert.equal(unknown.error.code, -32602);

    page.close();
    await waitFor(() => notifications.filter((n) => n === 'notifications/tools/list_changed').length >= 2);
    const disconnected = await rpc('tools/call', { name: 'flycut_get_state', arguments: {} });
    assert.equal(disconnected.result.structuredContent.error.code, 'NOT_CONNECTED');
  });
});
