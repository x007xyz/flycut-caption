// FlyCut 页面级工具 API：WebMCP 与 stdio MCP 桥接共用同一份定义与实现

import toolDefinitionsJson from './toolDefinitions.json';
import { useAppStore } from '@/stores/appStore';
import { useHistoryStore } from '@/stores/historyStore';
import { asrService } from '@/services/asrService';
import { WEB_ASR_MODELS, getWebAsrModel } from '@/config/webAsrModels';
import { computeSmartCutBlank } from '@/utils/smartCutBlank';
import { createVideoFileFromFile, loadMediaFromUrl } from '@/utils/fileUtils';
import { probeMediaDuration } from '@/utils/audioUtils';
import type { SubtitleExportFormat } from '@/subtitle/exportFormats';
import type { SubtitleDisplayMode } from '@/subtitle/subtitleRenderer';
import type { VideoFile } from '@/types/video';
import { validateToolArguments, type JsonSchema } from './schemaValidation';

export interface FlyCutToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
  };
}

export const flycutToolDefinitions = toolDefinitionsJson as FlyCutToolDefinition[];

export interface VideoExportRequest {
  format: 'mp4' | 'webm';
  quality: 'high' | 'medium' | 'low';
  subtitleProcessing: 'none' | 'hard';
  subtitleExportMode: SubtitleDisplayMode;
}

/** 由 FlyCutCaption 组件提供、依赖组件内部状态的操作 */
export interface FlyCutToolHost {
  selectVideoFile(videoFile: VideoFile): void;
  startASR(videoFile: VideoFile): Promise<void>;
  isASRRunning(): boolean;
  exportVideo(request: VideoExportRequest): Promise<{ blob: Blob; filename: string }>;
  serializeSubtitles(format: SubtitleExportFormat, mode: SubtitleDisplayMode): string;
}

let host: FlyCutToolHost | null = null;

export function setFlyCutToolHost(next: FlyCutToolHost | null): void {
  host = next;
}

export class FlyCutToolError extends Error {
  readonly code: string;
  readonly next?: string;

  constructor(code: string, message: string, next?: string) {
    super(message);
    this.name = 'FlyCutToolError';
    this.code = code;
    this.next = next;
  }
}

type Args = Record<string, unknown>;

function requireHost(): FlyCutToolHost {
  if (!host) {
    throw new FlyCutToolError('NOT_READY', 'FlyCut editor is not mounted on this page.');
  }
  return host;
}

function requireVideoFile(): VideoFile {
  const videoFile = useAppStore.getState().videoFile;
  if (!videoFile) {
    throw new FlyCutToolError('NO_MEDIA', 'No media is loaded.', 'Call flycut_import_media first.');
  }
  return videoFile;
}

function requireSubtitles() {
  const { chunks } = useHistoryStore.getState();
  if (chunks.length === 0) {
    throw new FlyCutToolError('NO_SUBTITLES', 'There are no subtitles yet.', 'Call flycut_transcribe first.');
  }
  return chunks;
}

function summarizeChunk(chunk: { id: string; text: string; secondText?: string; timestamp: [number, number]; deleted?: boolean; isBlankSpacer?: boolean }) {
  return {
    id: chunk.id,
    text: chunk.text,
    ...(chunk.secondText ? { secondText: chunk.secondText } : {}),
    start: Number(chunk.timestamp[0].toFixed(3)),
    end: Number(chunk.timestamp[1].toFixed(3)),
    deleted: Boolean(chunk.deleted),
    ...(chunk.isBlankSpacer ? { blank: true } : {}),
  };
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64.replace(/^data:[^,]*,/, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

async function waitForASRIdle(h: FlyCutToolHost): Promise<void> {
  while (h.isASRRunning()) {
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

function getState() {
  const app = useAppStore.getState();
  const history = useHistoryStore.getState();
  const kept = history.chunks.filter((c) => !c.deleted);
  return {
    stage: app.stage,
    media: app.videoFile
      ? {
        name: app.videoFile.name,
        type: app.videoFile.type,
        size: app.videoFile.size,
        duration: Number((app.videoPlayerState.duration || app.videoFile.duration || 0).toFixed(3)),
      }
      : null,
    asr: {
      running: host?.isASRRunning() ?? false,
      status: app.asrProgress?.status ?? null,
      ...(app.asrProgress?.error ? { error: app.asrProgress.error } : {}),
      modelId: app.webModelId,
      language: app.language,
      device: app.deviceType,
    },
    subtitles: {
      total: history.chunks.length,
      kept: kept.length,
      deleted: history.chunks.length - kept.length,
      keptDuration: Number(history.duration.toFixed(3)),
      canUndo: history.canUndo,
      canRedo: history.canRedo,
    },
    smartCutThreshold: app.smartCutSilenceThreshold,
  };
}

const executors: Record<string, (args: Args) => Promise<unknown>> = {
  async flycut_get_state() {
    return getState();
  },

  async flycut_list_models() {
    const downloaded = new Set(await asrService.checkAllWebModelsDownloaded());
    const selected = useAppStore.getState().webModelId;
    return {
      models: WEB_ASR_MODELS.map((m) => ({
        id: m.id,
        name: m.name,
        languages: m.languages,
        size: m.sizeHint,
        recommended: m.recommended,
        wordTimestamps: m.tokenTimestampVerified,
        downloaded: downloaded.has(m.id),
        selected: m.id === selected,
      })),
    };
  },

  async flycut_download_model(args) {
    const modelId = args.modelId as string;
    if (!getWebAsrModel(modelId)) {
      throw new FlyCutToolError('NOT_FOUND', `Unknown model: ${modelId}`, 'Call flycut_list_models for valid ids.');
    }
    if (host?.isASRRunning()) {
      throw new FlyCutToolError('BUSY', 'A transcription is running.', 'Wait for flycut_transcribe to finish.');
    }
    await asrService.downloadWebModel(modelId, useAppStore.getState().deviceType);
    useAppStore.getState().setWebModelId(modelId);
    return { modelId, downloaded: true, selected: true };
  },

  async flycut_import_media(args) {
    const h = requireHost();
    const ensureReplaceable = () => {
      if (h.isASRRunning()) {
        throw new FlyCutToolError('BUSY', 'A transcription is running.', 'Wait for flycut_transcribe to finish.');
      }
      if (useHistoryStore.getState().chunks.length > 0 && args.replace !== true) {
        throw new FlyCutToolError('CONFIRMATION_REQUIRED', 'The current project has subtitles that would be discarded.', 'Ask the user, then call again with replace: true.');
      }
    };
    ensureReplaceable();
    let videoFile: VideoFile;
    if (typeof args.url === 'string') {
      videoFile = await loadMediaFromUrl(args.url, undefined, typeof args.mimeType === 'string' && args.mimeType ? args.mimeType : undefined);
    } else if (typeof args.dataBase64 === 'string') {
      const name = typeof args.name === 'string' && args.name ? args.name : 'media';
      const type = typeof args.mimeType === 'string' ? args.mimeType : '';
      videoFile = await createVideoFileFromFile(new File([base64ToBytes(args.dataBase64)], name, { type }));
    } else {
      throw new FlyCutToolError('INVALID_ARGUMENT', 'Provide url or dataBase64.');
    }
    if (!videoFile.type.startsWith('video/') && !videoFile.type.startsWith('audio/')) {
      URL.revokeObjectURL(videoFile.url);
      throw new FlyCutToolError('UNSUPPORTED_MEDIA', `Not a video or audio file: ${videoFile.type}`);
    }
    if (!(videoFile.duration > 0)) {
      // 浏览器播放器读不出时长时，再用 Mediabunny（识别与导出同样使用）确认是否可解析
      const duration = await probeMediaDuration(videoFile.file);
      if (!(duration > 0)) {
        URL.revokeObjectURL(videoFile.url);
        throw new FlyCutToolError('UNSUPPORTED_MEDIA', `Cannot read media from this ${videoFile.type} file.`, 'Check that the URL or data is a valid video/audio file.');
      }
      videoFile = { ...videoFile, duration };
    }
    // 下载期间状态可能变化，替换前再检查一次
    ensureReplaceable();
    h.selectVideoFile(videoFile);
    const modelReady = await asrService.isWebModelDownloaded(useAppStore.getState().webModelId);
    return {
      name: videoFile.name,
      type: videoFile.type,
      size: videoFile.size,
      duration: Number(videoFile.duration.toFixed(3)),
      transcriptionStarted: modelReady,
      next: modelReady
        ? 'Call flycut_transcribe to wait for subtitles.'
        : 'Call flycut_download_model, then flycut_transcribe.',
    };
  },

  async flycut_transcribe(args) {
    const h = requireHost();
    const videoFile = requireVideoFile();
    const app = useAppStore.getState();

    const changesSettings = (typeof args.language === 'string' && args.language !== app.language)
      || (typeof args.modelId === 'string' && args.modelId !== app.webModelId);

    if (h.isASRRunning()) {
      if (changesSettings) {
        throw new FlyCutToolError('BUSY', 'A transcription is already running with other settings.', 'Call flycut_transcribe without arguments to wait for it.');
      }
      await waitForASRIdle(h);
    } else {
      if (typeof args.modelId === 'string') {
        if (!getWebAsrModel(args.modelId)) {
          throw new FlyCutToolError('NOT_FOUND', `Unknown model: ${args.modelId}`, 'Call flycut_list_models for valid ids.');
        }
        app.setWebModelId(args.modelId);
      }
      if (typeof args.language === 'string') app.setLanguage(args.language);

      const modelId = useAppStore.getState().webModelId;
      if (!(await asrService.isWebModelDownloaded(modelId))) {
        throw new FlyCutToolError('MODEL_NOT_DOWNLOADED', `Model ${modelId} is not downloaded.`, `Call flycut_download_model with modelId "${modelId}".`);
      }
      await h.startASR(videoFile);
    }

    const progress = useAppStore.getState().asrProgress;
    if (progress?.status === 'error') {
      throw new FlyCutToolError('ASR_FAILED', progress.error || 'Transcription failed.');
    }
    const { chunks } = useHistoryStore.getState();
    return {
      modelId: useAppStore.getState().webModelId,
      language: useAppStore.getState().language,
      subtitles: chunks.length,
      next: 'Call flycut_get_subtitles to read them.',
    };
  },

  async flycut_get_subtitles(args) {
    const includeDeleted = args.includeDeleted !== false;
    const offset = (args.offset as number | undefined) ?? 0;
    const limit = (args.limit as number | undefined) ?? 200;
    const all = useHistoryStore.getState().chunks.filter((c) => includeDeleted || !c.deleted);
    return {
      total: all.length,
      offset,
      chunks: all.slice(offset, offset + limit).map(summarizeChunk),
    };
  },

  async flycut_update_subtitles(args) {
    const chunks = requireSubtitles();
    const updates = args.updates as { id: string; text?: string; secondText?: string }[];
    const ids = new Set(chunks.map((c) => c.id));
    const missing = updates.filter((u) => !ids.has(u.id)).map((u) => u.id);
    if (missing.length) {
      throw new FlyCutToolError('NOT_FOUND', `Unknown subtitle id(s): ${missing.join(', ')}`);
    }
    const seen = new Set<string>();
    const duplicates = updates.filter((u) => seen.has(u.id) || !seen.add(u.id)).map((u) => u.id);
    if (duplicates.length) {
      throw new FlyCutToolError('INVALID_ARGUMENT', `Duplicate subtitle id(s): ${[...new Set(duplicates)].join(', ')}`, 'Merge changes for the same id into one update.');
    }
    useHistoryStore.getState().batchUpdateText(updates);
    return { updated: updates.length };
  },

  async flycut_set_subtitles_deleted(args) {
    const chunks = requireSubtitles();
    const ids = args.ids as string[];
    const known = new Set(chunks.map((c) => c.id));
    const missing = ids.filter((id) => !known.has(id));
    if (missing.length) {
      throw new FlyCutToolError('NOT_FOUND', `Unknown subtitle id(s): ${missing.join(', ')}`);
    }
    const history = useHistoryStore.getState();
    if (args.deleted) history.deleteSelected(new Set(ids));
    else history.restoreSelected(new Set(ids));
    return { changed: ids.length, deleted: Boolean(args.deleted), keptDuration: Number(useHistoryStore.getState().duration.toFixed(3)) };
  },

  async flycut_smart_cut_blank(args) {
    const chunks = requireSubtitles();
    const app = useAppStore.getState();
    const threshold = (args.threshold as number | undefined) ?? app.smartCutSilenceThreshold;
    const totalDuration = app.videoPlayerState.duration || app.videoFile?.duration || undefined;
    const result = computeSmartCutBlank(chunks, threshold, totalDuration);
    if (result.segments.length > 0) {
      useHistoryStore.getState().insertBlankChunks(result.segments);
    }
    return {
      threshold,
      cutSegments: result.segments.length,
      cutSeconds: Number(result.totalBlankSeconds.toFixed(3)),
    };
  },

  async flycut_history(args) {
    const history = useHistoryStore.getState();
    if (args.action === 'undo') {
      if (!history.canUndo) throw new FlyCutToolError('NOTHING_TO_UNDO', 'Nothing to undo.');
      history.undo();
    } else {
      if (!history.canRedo) throw new FlyCutToolError('NOTHING_TO_REDO', 'Nothing to redo.');
      history.redo();
    }
    const next = useHistoryStore.getState();
    return { action: args.action, canUndo: next.canUndo, canRedo: next.canRedo };
  },

  async flycut_export_subtitles(args) {
    const h = requireHost();
    requireSubtitles();
    const format = args.format as SubtitleExportFormat;
    const mode = (args.mode as SubtitleDisplayMode | undefined) ?? 'Bilingual';
    return { format, mode, content: h.serializeSubtitles(format, mode) };
  },

  async flycut_export_video(args) {
    const h = requireHost();
    requireVideoFile();
    if (h.isASRRunning()) {
      throw new FlyCutToolError('BUSY', 'A transcription is running.', 'Wait for flycut_transcribe to finish.');
    }
    const { blob, filename } = await h.exportVideo({
      format: (args.format as 'mp4' | 'webm' | undefined) ?? 'mp4',
      quality: (args.quality as VideoExportRequest['quality'] | undefined) ?? 'medium',
      subtitleProcessing: (args.subtitleProcessing as 'none' | 'hard' | undefined) ?? 'none',
      subtitleExportMode: (args.subtitleExportMode as SubtitleDisplayMode | undefined) ?? 'Bilingual',
    });
    return {
      filename,
      mimeType: blob.type,
      size: blob.size,
      ...(args.returnBase64 ? { dataBase64: await blobToBase64(blob) } : {}),
    };
  },
};

/** 校验参数并执行工具；失败时抛出 FlyCutToolError */
export async function callFlyCutTool(name: string, args: unknown): Promise<unknown> {
  const definition = flycutToolDefinitions.find((d) => d.name === name);
  const executor = executors[name];
  if (!definition || !executor) {
    throw new FlyCutToolError('UNKNOWN_TOOL', `Unknown tool: ${name}`);
  }
  const error = validateToolArguments(definition.inputSchema, args);
  if (error) {
    throw new FlyCutToolError('INVALID_ARGUMENT', error, 'Check the tool inputSchema.');
  }
  return executor((args ?? {}) as Args);
}

export function serializeToolError(error: unknown): { code: string; message: string; next?: string } {
  if (error instanceof FlyCutToolError) {
    return { code: error.code, message: error.message, ...(error.next ? { next: error.next } : {}) };
  }
  return { code: 'TOOL_FAILED', message: error instanceof Error ? error.message : String(error) };
}
