#!/usr/bin/env node
// FlyCut Caption 本地 MCP 桥接：stdio MCP 服务端 <-> WebSocket <-> 已打开的 FlyCut 网页
// 工具定义与实现都在网页里（src/mcp），本进程只负责转发。

import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createInterface } from 'node:readline';
import { WebSocketServer } from 'ws';

const SERVER_INFO = { name: 'flycut-caption-bridge', version: '1.0.0' };
const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const CLOSE_UNAUTHORIZED = 4401;
const CLOSE_REPLACED = 4409;

const LOOPBACK_HOSTS = new Map([['127.0.0.1', '127.0.0.1'], ['localhost', 'localhost'], ['::1', '[::1]'], ['[::1]', '[::1]']]);
const host = (process.env.FLYCUT_MCP_HOST || '127.0.0.1').trim();
if (!LOOPBACK_HOSTS.has(host)) {
  console.error(`[flycut-mcp-bridge] FLYCUT_MCP_HOST 只能是回环地址（127.0.0.1、localhost、::1），收到 ${host}`);
  process.exit(1);
}
const urlHost = LOOPBACK_HOSTS.get(host);
const port = Number(process.env.FLYCUT_MCP_PORT || 47821);
const token = process.env.FLYCUT_MCP_TOKEN || randomBytes(24).toString('base64url');
const appUrl = process.env.FLYCUT_APP_URL || 'http://localhost:5173/';
const callTimeoutMs = Number(process.env.FLYCUT_MCP_CALL_TIMEOUT_MS || 30 * 60 * 1000);
const allowedOrigins = new Set(
  (process.env.FLYCUT_MCP_ALLOWED_ORIGINS
    || 'http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173')
    .split(',').map((origin) => origin.trim()).filter(Boolean),
);
try {
  allowedOrigins.add(new URL(appUrl).origin);
} catch {
  // FLYCUT_APP_URL 无效时只使用显式白名单
}

const BRIDGE_STATUS_TOOL = {
  name: 'flycut_bridge_status',
  title: 'FlyCut bridge status',
  description: 'Report whether a FlyCut Caption browser tab is connected to this bridge. When not connected, returns the pairing link the user must open in the browser.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true },
};

const log = (...args) => console.error('[flycut-mcp-bridge]', ...args);

function pairingUrl() {
  const url = new URL(appUrl);
  url.searchParams.set('flycutBridge', `ws://${urlHost}:${port}`);
  url.searchParams.set('flycutBridgeToken', token);
  return url.href;
}

function tokenMatches(candidate) {
  if (typeof candidate !== 'string') return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

// ---- 网页连接 ----

/** @type {{ socket: import('ws').WebSocket, origin: string, tools: object[] } | null} */
let page = null;
/** @type {Map<string, { resolve: (v: unknown) => void, reject: (e: Error) => void, timer: NodeJS.Timeout }>} */
const pendingCalls = new Map();

function rejectPendingCalls(reason) {
  for (const [id, call] of pendingCalls) {
    clearTimeout(call.timer);
    call.reject(new Error(reason));
    pendingCalls.delete(id);
  }
}

const wss = new WebSocketServer({
  host: host === '[::1]' ? '::1' : host,
  port,
  maxPayload: 512 * 1024 * 1024,
  verifyClient: ({ origin }, done) => {
    if (!allowedOrigins.has(origin)) {
      log(`拒绝来自 ${origin || '(无 Origin)'} 的连接`);
      done(false, 403, 'Origin not allowed');
      return;
    }
    done(true);
  },
});

wss.on('listening', () => {
  log(`WebSocket 监听 ws://${urlHost}:${port}`);
  log(`在浏览器中打开以连接：${pairingUrl()}`);
});

wss.on('error', (error) => {
  log('WebSocket 服务启动失败:', error.message);
  process.exit(1);
});

wss.on('connection', (socket, request) => {
  const origin = request.headers.origin || '';
  let authenticated = false;
  const helloTimer = setTimeout(() => {
    if (!authenticated) socket.close(CLOSE_UNAUTHORIZED, 'hello timeout');
  }, 10_000);

  socket.on('error', (error) => {
    log('网页连接出错:', error.message);
  });

  socket.on('message', (raw) => {
    let message;
    try {
      message = JSON.parse(String(raw));
    } catch {
      message = null;
    }
    if (!message || typeof message !== 'object') {
      if (!authenticated) socket.close(CLOSE_UNAUTHORIZED, 'invalid message');
      return;
    }

    if (!authenticated) {
      if (message.type !== 'hello' || !tokenMatches(message.token) || !Array.isArray(message.tools)) {
        socket.close(CLOSE_UNAUTHORIZED, 'invalid token');
        return;
      }
      authenticated = true;
      clearTimeout(helloTimer);
      if (page) {
        rejectPendingCalls('The FlyCut tab was replaced by another tab.');
        page.socket.close(CLOSE_REPLACED, 'replaced');
      }
      page = { socket, origin, tools: message.tools };
      log(`已连接网页 ${origin}，${message.tools.length} 个工具`);
      notify('notifications/tools/list_changed');
      return;
    }

    if (message.type === 'result' && pendingCalls.has(message.id)) {
      const call = pendingCalls.get(message.id);
      pendingCalls.delete(message.id);
      clearTimeout(call.timer);
      call.resolve(message);
    }
  });

  socket.on('close', () => {
    clearTimeout(helloTimer);
    if (page?.socket === socket) {
      page = null;
      rejectPendingCalls('The FlyCut tab disconnected.');
      log('网页已断开');
      notify('notifications/tools/list_changed');
    }
  });
});

function callPage(name, args) {
  if (!page) return Promise.reject(new Error('No FlyCut tab is connected.'));
  const id = randomUUID();
  const { socket } = page;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingCalls.delete(id);
      reject(new Error(`Tool ${name} timed out after ${callTimeoutMs} ms.`));
    }, callTimeoutMs);
    pendingCalls.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ type: 'call', id, name, arguments: args ?? {} }));
  });
}

// ---- stdio MCP ----

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function notify(method, params) {
  if (!initialized) return;
  send({ jsonrpc: '2.0', method, ...(params ? { params } : {}) });
}

// 超过此长度（如 base64 视频）只返回一份文本，避免 text + structuredContent 重复导致超出 Node 字符串上限
const MAX_STRUCTURED_TEXT_LENGTH = 1_000_000;

function textResult(value, isError = false) {
  const compact = JSON.stringify(value);
  const large = compact.length > MAX_STRUCTURED_TEXT_LENGTH;
  const structured = !large && value && typeof value === 'object' && !Array.isArray(value);
  return {
    content: [{ type: 'text', text: large ? compact : JSON.stringify(value, null, 2) }],
    ...(structured ? { structuredContent: value } : {}),
    isError,
  };
}

let initialized = false;

async function handleRequest(method, params) {
  switch (method) {
    case 'initialize': {
      const requested = params?.protocolVersion;
      return {
        protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: true } },
        serverInfo: SERVER_INFO,
        instructions: 'Tools run inside an open FlyCut Caption browser tab. Call flycut_bridge_status first; if no tab is connected, ask the user to open the returned pairing link.',
      };
    }
    case 'ping':
      return {};
    case 'tools/list':
      return { tools: [BRIDGE_STATUS_TOOL, ...(page?.tools ?? [])] };
    case 'tools/call': {
      const name = params?.name;
      if (name === BRIDGE_STATUS_TOOL.name) {
        return textResult(page
          ? { connected: true, origin: page.origin, tools: page.tools.length }
          : { connected: false, pairingUrl: pairingUrl(), next: 'Ask the user to open pairingUrl in a browser and keep the tab open.' });
      }
      if (!page) {
        return textResult({
          error: { code: 'NOT_CONNECTED', message: 'No FlyCut tab is connected.', next: 'Call flycut_bridge_status for the pairing link.' },
        }, true);
      }
      if (!page.tools.some((tool) => tool.name === name)) {
        throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32602 });
      }
      try {
        const reply = await callPage(name, params?.arguments);
        return reply.ok ? textResult(reply.result) : textResult({ error: reply.error }, true);
      } catch (error) {
        return textResult({ error: { code: 'BRIDGE_ERROR', message: error.message } }, true);
      }
    }
    default:
      throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
  }
}

const rl = createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  if (message.method === 'notifications/initialized') {
    initialized = true;
    return;
  }
  if (message.id === undefined || message.id === null) return;
  try {
    const result = await handleRequest(message.method, message.params);
    if (message.method === 'initialize') initialized = true;
    send({ jsonrpc: '2.0', id: message.id, result });
  } catch (error) {
    send({ jsonrpc: '2.0', id: message.id, error: { code: error.code ?? -32603, message: error.message } });
  }
});

rl.on('close', () => {
  rejectPendingCalls('Bridge shutting down.');
  wss.close();
  process.exit(0);
});
