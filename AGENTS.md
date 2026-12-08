# AGENTS.md

This file provides guidance to Codex (Codex.ai/code) when working with code in this repository.

## Development Commands

- **Start development server**: `pnpm dev` - Starts Vite dev server with HMR
- **Build for production**: `pnpm build` - TypeScript compilation followed by Vite build
- **Lint code**: `pnpm lint` - Run ESLint on the codebase
- **Preview build**: `pnpm preview` - Preview the production build locally
- **Add Shadcn/ui components**: `pnpm dlx shadcn@latest add <component-name>` - Add specific components

## Architecture Overview

This is a React + TypeScript + Vite project with modern UI tooling:

- **Build System**: Vite with React plugin and Tailwind CSS 4 integration
- **Language**: TypeScript with strict configuration using project references
- **UI Framework**: React 19 with functional components and hooks
- **Styling**: Tailwind CSS 4 with Shadcn/ui component library
- **Icons**: Lucide React icons (integrated with Shadcn/ui)
- **Linting**: ESLint with React-specific rules and TypeScript integration
- **Package Manager**: pnpm (evidenced by pnpm-lock.yaml)

## Project Structure

- `src/App.tsx` - Main application component
- `src/main.tsx` - Application entry point
- `src/index.css` - Global styles with Tailwind imports and CSS variables
- `src/lib/utils.ts` - Utility functions (includes cn helper for class merging)
- `components.json` - Shadcn/ui configuration file
- `vite.config.ts` - Vite configuration with React plugin, Tailwind, and path aliases
- TypeScript uses project references with separate configs for app and node environments

## Key Configuration Notes

- Uses ES modules (`"type": "module"` in package.json)
- TypeScript project references split between `tsconfig.app.json` and `tsconfig.node.json`
- Path aliases configured: `@/*` maps to `./src/*`
- Shadcn/ui uses "new-york" style with neutral base color
- **Tailwind CSS v4.1.13**: Latest version with CSS-first configuration using `@theme` blocks
- **Zero-config setup**: No `tailwind.config.js` or `postcss.config.js` needed
- Uses `@tailwindcss/vite` plugin for optimal Vite integration
- No test framework currently configured

## UI Component Library

- **Tailwind CSS v4**: CSS-first configuration with `@theme` blocks
- **Vite Integration**: Uses `@tailwindcss/vite` plugin for better performance  
- **Theme system**: Built-in light/dark mode support via CSS variables and `oklch()` colors
- **Shadcn/ui**: Modern React components built on Radix UI primitives
- **Icons**: Lucide React icons integrated throughout components

## Tailwind CSS v4 Features

- **Simplified setup**: Single `@import "tailwindcss"` line in CSS
- **CSS-first config**: Define themes using `@theme` and `@theme dark` blocks
- **Modern colors**: Uses `oklch()` color space for better color consistency
- **Zero dependencies**: No need for PostCSS configuration or external config files
- **Better performance**: Native Vite plugin integration

## FlyCut Caption Application

这是一个智能视频字幕裁剪工具，支持：

### 核心功能
- **文件上传**: 支持视频/音频文件拖拽上传
- **ASR 语音识别**: 基于 Whisper 或 Cohere Transcribe 2 Nano 生成字级时间戳字幕
- **字幕编辑**: 可视化选择和删除字幕片段
- **视频播放**: 与字幕同步的视频播放器
- **字幕导出**: 支持 SRT/JSON 格式导出

### 技术架构
- **状态管理**: React Context + useReducer
- **组件化**: 模块化组件设计，清晰的职责分离
- **Web Workers**: ASR 处理在后台线程运行
- **TypeScript**: 完整的类型定义和类型安全

### 项目结构
- `src/components/` - UI 组件（文件上传、视频播放器、字幕编辑器等）
- `src/hooks/` - 自定义 Hooks（ASR、字幕管理等）
- `src/services/` - 业务服务层（ASR 服务等）
- `src/types/` - TypeScript 类型定义
- `src/utils/` - 工具函数（时间、文件、音频处理）
- `src/workers/` - Web Workers（ASR 处理）
- `src/contexts/` - React Context（全局状态管理）

## Web 架构准则

- **纯浏览器运行**：主线只保留 Web 版本（桌面 Tauri/FunASR 版本保存在 `tauri-desktop` 分支），不要引入 Tauri、Rust sidecar 或原生 FFmpeg 依赖。
- **ASR 模型**：模型清单在 `src/config/webAsrModels.ts`。Whisper 通过 Transformers.js 在 `src/workers/asrWorker.ts` 中运行；Cohere Transcribe 2 Nano 通过 onnxruntime-web 在 `src/workers/cohereAsrWorker.ts` 中运行，推理代码在 `src/workers/cohere/`（移植自模型仓库 `whisperian/cohere-transcribe-2.0-nano-onnx` 的 Python 参考实现，仓库版本固定在模型清单的 `revision`）。
- **媒体处理用 Mediabunny**：解码、裁剪、字幕烧录与编码导出在 `src/services/videoEngines/MediabunnyEngine.ts`，识别前的音频提取在 `src/utils/audioUtils.ts`；不要重新引入 WebAV 或 ffmpeg.wasm。
- **MCP 工具只写一份**：工具定义在 `src/mcp/toolDefinitions.json`，实现在 `src/mcp/flycutTools.ts`；WebMCP（`src/mcp/webmcp.ts`）和本地桥接（`src/mcp/bridgeClient.ts` + `bin/flycut-mcp-bridge.mjs`）只做转发，新增工具不要在适配层重复实现。桥接只允许回环地址、白名单 origin 和令牌认证，工具不得读写本机文件系统。
- **验证链路**：改动后至少运行 `pnpm lint`、`pnpm tsc -b --noEmit`、`pnpm test`、`pnpm build`。
