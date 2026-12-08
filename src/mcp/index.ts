import { connectMcpBridge } from './bridgeClient';
import { setFlyCutToolHost, type FlyCutToolHost } from './flycutTools';
import { registerWebMcpTools } from './webmcp';

export { flycutToolDefinitions, callFlyCutTool } from './flycutTools';
export type { FlyCutToolHost, VideoExportRequest } from './flycutTools';

/** 挂载工具宿主并启用 WebMCP 与本地桥接；返回清理函数 */
export function startFlyCutMcp(host: FlyCutToolHost, options: { webMcp?: boolean; bridge?: boolean } = {}): () => void {
  const controller = new AbortController();
  setFlyCutToolHost(host);
  if (options.webMcp !== false) registerWebMcpTools(controller.signal);
  if (options.bridge !== false) connectMcpBridge(controller.signal);
  return () => {
    controller.abort();
    setFlyCutToolHost(null);
  };
}
