// WebMCP 适配：把共享工具注册到 document.modelContext（原生或 W3C polyfill）

import { installWebMCP } from '@w3c/webmcp-polyfill';
import { callFlyCutTool, flycutToolDefinitions, serializeToolError } from './flycutTools';

export function registerWebMcpTools(signal: AbortSignal): void {
  try {
    installWebMCP();
  } catch (error) {
    console.warn('WebMCP polyfill 安装失败:', error);
  }
  const context = document.modelContext;
  if (!context) return;

  for (const definition of flycutToolDefinitions) {
    const { readOnlyHint, destructiveHint } = definition.annotations ?? {};
    context.registerTool(
      {
        name: definition.name,
        title: definition.title,
        description: definition.description,
        inputSchema: definition.inputSchema,
        annotations: {
          readOnlyHint: Boolean(readOnlyHint),
          consequentialHint: Boolean(destructiveHint),
        },
        execute: async (input: Record<string, unknown>) => {
          try {
            return await callFlyCutTool(definition.name, input);
          } catch (error) {
            return { error: serializeToolError(error) };
          }
        },
      },
      { signal },
    ).catch((error: unknown) => {
      if (!signal.aborted) console.warn(`WebMCP 工具 ${definition.name} 注册失败:`, error);
    });
  }
}
