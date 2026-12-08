# MCP 调用

FlyCut Caption 在网页里实现一组编辑器工具（`src/mcp/`），通过两种方式暴露给 AI Agent，两者共用同一份工具定义（`src/mcp/toolDefinitions.json`）和实现（`src/mcp/flycutTools.ts`）。所有处理（Whisper / Cohere Transcribe 识别、Mediabunny 剪辑导出）都在浏览器里完成，没有服务端。

| 方式 | 适用 | 需要 |
|---|---|---|
| WebMCP | 浏览器内置 Agent、浏览器扩展 | 无，页面加载后自动注册到 `document.modelContext`（原生或 `@w3c/webmcp-polyfill`） |
| 本地 stdio 桥接 | Claude Desktop、Codex、Cursor 等 MCP 客户端 | 运行 `bin/flycut-mcp-bridge.mjs`，并保持 FlyCut 网页打开 |

组件可通过 `config.enableMcp: false` 关闭两种入口。

## 工具

| 工具 | 作用 |
|---|---|
| `flycut_get_state` | 当前阶段、媒体、识别状态、字幕统计 |
| `flycut_list_models` | ASR 模型列表（Whisper、Cohere Transcribe 2 Nano）及是否已下载 |
| `flycut_download_model` | 下载并选中模型 |
| `flycut_import_media` | 通过 URL 或 base64 导入音视频；已有字幕时需 `replace: true` |
| `flycut_transcribe` | 用选中的模型识别并等待字幕生成 |
| `flycut_get_subtitles` | 分页读取字幕 |
| `flycut_update_subtitles` | 修改字幕文本（可撤销） |
| `flycut_set_subtitles_deleted` | 删除或恢复字幕片段（可撤销） |
| `flycut_smart_cut_blank` | 剪掉超过阈值的空白（可撤销） |
| `flycut_history` | 撤销 / 重做 |
| `flycut_export_subtitles` | 返回 SRT / VTT / ASS / JSON 文本 |
| `flycut_export_video` | 在浏览器内裁剪、烧录字幕并编码，结果出现在页面消息中心，可选返回 base64 |

工具失败时返回 `{ error: { code, message, next? } }`，`next` 说明下一步该调用什么。

## 本地 stdio 桥接

```bash
pnpm dev                 # 或部署好的 FlyCut 网页
pnpm mcp:bridge          # 也可以 npx flycut-mcp-bridge
```

MCP 客户端配置示例：

```json
{
  "mcpServers": {
    "flycut": {
      "command": "node",
      "args": ["/path/to/flycut-caption/bin/flycut-mcp-bridge.mjs"],
      "env": { "FLYCUT_APP_URL": "http://localhost:5173/" }
    }
  }
}
```

连接流程：

1. 桥接进程启动后在 `127.0.0.1:47821` 监听 WebSocket，并生成随机令牌。
2. Agent 调用 `flycut_bridge_status` 拿到配对链接（`FLYCUT_APP_URL?flycutBridge=ws://127.0.0.1:47821&flycutBridgeToken=…`），由用户在浏览器中打开；链接也会打印在桥接进程的 stderr。
3. 网页把配置存进 localStorage 并从地址栏移除令牌，之后刷新页面会自动重连。
4. 网页连上后桥接发送 `notifications/tools/list_changed`，`tools/list` 返回网页提供的全部工具。

环境变量：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `FLYCUT_APP_URL` | `http://localhost:5173/` | 生成配对链接用；其 origin 自动加入白名单 |
| `FLYCUT_MCP_ALLOWED_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173` | 允许连接的网页 origin，逗号分隔 |
| `FLYCUT_MCP_PORT` / `FLYCUT_MCP_HOST` | `47821` / `127.0.0.1` | WebSocket 监听地址；主机只能是 `127.0.0.1`、`localhost` 或 `::1` |
| `FLYCUT_MCP_TOKEN` | 每次启动随机生成 | 固定令牌，便于重启后网页免重新配对 |
| `FLYCUT_MCP_CALL_TIMEOUT_MS` | `1800000` | 单次工具调用超时 |

安全约束：

- 只监听本机回环地址；`Origin` 不在白名单的 WebSocket 握手直接返回 403。
- 网页必须在 10 秒内发送正确令牌，否则以 4401 关闭；网页收到 4401 会清除本地配置。
- 网页只接受 `ws://127.0.0.1` / `localhost` / `[::1]` 的桥接地址，构造的链接无法把媒体发往远端。
- 同一时间只服务一个标签页，新标签页连上后旧连接以 4409 关闭。
- 工具不读写本机文件系统：导入只接受 URL 或 base64，导出结果留在浏览器里。
