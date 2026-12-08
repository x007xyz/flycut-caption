// 模型下载面板
// 浏览器端 Whisper 模型（Transformers.js），下载后缓存在浏览器。

import { useCallback, useEffect, useState } from 'react';
import { cn } from '@/lib/utils';
import { Download, CheckCircle2, Loader2, AlertCircle, List } from 'lucide-react';
import type { ASRProgress } from '@/types/subtitle';
import { useAppStore } from '@/stores/appStore';
import { asrService } from '@/services/asrService';
import { WEB_ASR_MODELS, WEB_MODEL_FAMILY_LABELS } from '@/config/webAsrModels';
import { WEB_MODELS_DOWNLOADED_EVENT } from '@/services/webModelCache';

type DownloadedWebModels = Record<string, boolean>;
type DownloadType = string | null;

interface ModelDownloadPanelProps {
  className?: string;
}

export function ModelDownloadPanel({ className }: ModelDownloadPanelProps) {
  // —— 浏览器模型状态 ——
  const [downloadedWebModels, setDownloadedWebModels] = useState<DownloadedWebModels>({});
  const [whisperProgress, setWhisperProgress] = useState<ASRProgress | null>(null);

  const [downloadingType, setDownloadingType] = useState<DownloadType>(null);
  const [error, setError] = useState<string | null>(null);

  const deviceType = useAppStore((s) => s.deviceType);
  const webModelId = useAppStore((s) => s.webModelId);

  const refreshDownloadedWebModels = useCallback(async () => {
    const ids = await asrService.checkAllWebModelsDownloaded();
    const next: DownloadedWebModels = {};
    for (const m of WEB_ASR_MODELS) {
      next[m.id] = ids.includes(m.id);
    }
    setDownloadedWebModels(next);
  }, []);

  useEffect(() => {
    void refreshDownloadedWebModels();
  }, [refreshDownloadedWebModels]);

  useEffect(() => {
    const handler = () => { void refreshDownloadedWebModels(); };
    window.addEventListener(WEB_MODELS_DOWNLOADED_EVENT, handler);
    window.addEventListener('focus', handler);
    return () => {
      window.removeEventListener(WEB_MODELS_DOWNLOADED_EVENT, handler);
      window.removeEventListener('focus', handler);
    };
  }, [refreshDownloadedWebModels]);

  const startDownloadWebModel = useCallback(async (targetWebModelId: string) => {
    setDownloadingType(`web-${targetWebModelId}`);
    setWhisperProgress({ status: 'loading', data: '准备下载...', progress: 0 });
    setError(null);

    const unsubscribe = asrService.addWhisperProgressCallback((progress) => {
      setWhisperProgress(progress);
      if (progress.status === 'downloaded') {
        setDownloadingType(null);
        setError(null);
        setDownloadedWebModels((prev) => ({ ...prev, [targetWebModelId]: true }));
      }
      if (progress.status === 'error') {
        setDownloadingType(null);
        setError(progress.error || `${targetWebModelId} 模型下载失败`);
      }
    });

    try {
      await asrService.downloadWebModel(targetWebModelId, deviceType);
    } catch (err) {
      setDownloadingType(null);
      const message = err instanceof Error ? err.message : String(err);
      console.error('[ModelDownload] Web model download failed:', err);
      setError(message);
    } finally {
      unsubscribe();
    }
  }, [deviceType]);

  const renderDownloadButton = (
    isDownloaded: boolean,
    isDownloading: boolean,
    onClick: () => void,
    downloadedLabel = '已下载',
  ) => (
    <button
      type="button"
      onClick={onClick}
      disabled={isDownloading || isDownloaded}
      className={cn(
        'flex items-center space-x-1.5 px-3 py-1.5 rounded-md text-xs font-medium shrink-0 transition-colors',
        isDownloaded
          ? 'bg-green-100 text-green-700 cursor-default dark:bg-green-900/30 dark:text-green-400'
          : isDownloading
            ? 'bg-muted text-muted-foreground cursor-wait'
            : 'bg-primary text-primary-foreground hover:bg-primary/90',
      )}
    >
      {isDownloading ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : isDownloaded ? (
        <CheckCircle2 className="h-3.5 w-3.5" />
      ) : (
        <Download className="h-3.5 w-3.5" />
      )}
      <span>{isDownloading ? '下载中' : isDownloaded ? downloadedLabel : '下载'}</span>
    </button>
  );

  const renderWebCardProgress = (progress: ASRProgress | null, isDownloading: boolean) => {
    if (!isDownloading) return null;

    const pct = progress?.progress;
    const hasPct = pct !== undefined;
    const label = progress?.data || progress?.file || '下载中...';

    return (
      <div className="space-y-1.5 pt-2 border-t border-border/60">
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground truncate max-w-[75%]">
            {label}
          </span>
          <span className="font-medium tabular-nums">
            {hasPct ? `${Math.round(pct)}%` : '...'}
          </span>
        </div>
        <div className="w-full bg-muted rounded-full h-1.5 overflow-hidden">
          {hasPct ? (
            <div
              className="h-1.5 rounded-full bg-primary transition-all duration-300"
              style={{ width: `${pct}%` }}
            />
          ) : (
            <div className="h-1.5 w-1/3 rounded-full bg-primary animate-pulse" />
          )}
        </div>
      </div>
    );
  };

  const errorBlock = error ? (
    <p className="text-xs text-red-500 flex items-start break-all">
      <AlertCircle className="h-3 w-3 mr-1 mt-0.5 shrink-0" />
      <span>{error}</span>
    </p>
  ) : null;

  const listHeader = (
    <div className="flex items-center space-x-2">
      <List className="h-4 w-4 text-muted-foreground" />
      <h4 className="text-sm font-medium">模型列表</h4>
    </div>
  );

  {
    return (
      <div className={cn('space-y-3', className)}>
        {listHeader}
        <div className="space-y-3">
          {Object.entries(WEB_MODEL_FAMILY_LABELS).map(([family, label]) => {
            const familyModels = WEB_ASR_MODELS.filter((m) => m.family === family);
            if (familyModels.length === 0) return null;
            return (
              <div key={family} className="space-y-2">
                <h5 className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                  {label}
                </h5>
                {familyModels.map((model) => {
                  const isDownloaded = downloadedWebModels[model.id] ?? false;
                  const isDownloading = downloadingType === `web-${model.id}`;
                  const isActive = webModelId === model.id;
                  const showProgress = isDownloading;

                  return (
                    <div
                      key={model.id}
                      className={cn(
                        'p-3 border rounded-md bg-background space-y-0',
                        isDownloaded && 'border-green-300 bg-green-50 dark:bg-green-950/20',
                      )}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center space-x-2 flex-wrap">
                            <span className="text-sm font-medium truncate">{model.name}</span>
                            {model.recommended && (
                              <span className="text-[10px] px-1 py-0.5 rounded bg-primary/10 text-primary font-medium">
                                推荐
                              </span>
                            )}
                            {isActive && (
                              <span className="text-[10px] px-1 py-0.5 rounded bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400 font-medium">
                                当前
                              </span>
                            )}
                            {isDownloaded && (
                              <span className="text-xs text-green-600 flex items-center shrink-0">
                                <CheckCircle2 className="h-3 w-3 mr-0.5" />
                                已下载
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-muted-foreground mt-0.5">{model.description}</p>
                          <p className="text-xs text-muted-foreground mt-0.5">
                            {model.sizeHint} · {deviceType === 'webgpu' ? 'WebGPU' : 'WASM'}
                            {!model.modelBaseUrl && (
                              <span className="ml-1 text-amber-600 dark:text-amber-400">
                                · 从 HuggingFace 拉取
                              </span>
                            )}
                          </p>
                        </div>
                        {renderDownloadButton(
                          isDownloaded,
                          isDownloading,
                          () => startDownloadWebModel(model.id),
                          '已下载',
                        )}
                      </div>
                      {showProgress && renderWebCardProgress(
                        downloadingType === `web-${model.id}` ? whisperProgress : null,
                        isDownloading,
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
        {errorBlock}
      </div>
    );
  }
}
