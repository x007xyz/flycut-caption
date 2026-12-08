// 本地 stdio MCP 桥接（bin/flycut-mcp-bridge.mjs）的页面端：通过 WebSocket 接收工具调用

import { callFlyCutTool, flycutToolDefinitions, serializeToolError } from './flycutTools';

const STORAGE_KEY = 'flycut-mcp-bridge';
const URL_PARAM = 'flycutBridge';
const TOKEN_PARAM = 'flycutBridgeToken';
const RECONNECT_DELAY_MS = 3000;
/** 桥接进程拒绝令牌时使用的关闭码 */
const CLOSE_UNAUTHORIZED = 4401;
/** 另一页面接管桥接时使用的关闭码 */
const CLOSE_REPLACED = 4409;

export interface BridgeConfig {
  url: string;
  token: string;
}

/** 只允许连接本机回环地址，防止被构造的链接把媒体数据发往远端 */
export function isLoopbackBridgeUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'ws:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  } catch {
    return false;
  }
}

function readConfig(): BridgeConfig | null {
  const params = new URLSearchParams(window.location.search);
  const url = params.get(URL_PARAM);
  const token = params.get(TOKEN_PARAM);
  if (url && token) {
    params.delete(URL_PARAM);
    params.delete(TOKEN_PARAM);
    const query = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
    if (isLoopbackBridgeUrl(url)) {
      const config = { url, token };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
      return config;
    }
    console.warn('已忽略非本机的 MCP 桥接地址:', url);
  }
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null') as BridgeConfig | null;
    if (stored && isLoopbackBridgeUrl(stored.url) && stored.token) return stored;
  } catch {
    // 忽略损坏的配置
  }
  return null;
}

export function connectMcpBridge(signal: AbortSignal): void {
  const config = readConfig();
  if (!config) return;

  let socket: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

  const connect = () => {
    if (signal.aborted) return;
    socket = new WebSocket(config.url);

    socket.addEventListener('open', () => {
      socket?.send(JSON.stringify({ type: 'hello', token: config.token, tools: flycutToolDefinitions }));
    });

    socket.addEventListener('message', async (event) => {
      let message: { type?: string; id?: string; name?: string; arguments?: unknown };
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (message.type !== 'call' || !message.id || !message.name) return;
      const target = socket;
      try {
        const result = await callFlyCutTool(message.name, message.arguments);
        target?.send(JSON.stringify({ type: 'result', id: message.id, ok: true, result }));
      } catch (error) {
        target?.send(JSON.stringify({ type: 'result', id: message.id, ok: false, error: serializeToolError(error) }));
      }
    });

    socket.addEventListener('close', (event) => {
      socket = null;
      if (signal.aborted) return;
      if (event.code === CLOSE_UNAUTHORIZED) {
        console.warn('MCP 桥接拒绝了令牌，已清除本地配置');
        localStorage.removeItem(STORAGE_KEY);
        return;
      }
      if (event.code === CLOSE_REPLACED) return;
      reconnectTimer = setTimeout(connect, RECONNECT_DELAY_MS);
    });
  };

  signal.addEventListener('abort', () => {
    clearTimeout(reconnectTimer);
    socket?.close(1000);
  });
  connect();
}
