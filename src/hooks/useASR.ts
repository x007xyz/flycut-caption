// ASR 语音识别 Hook
// 浏览器端 Whisper（Transformers.js Worker）

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { toast } from 'sonner';
import { useAppStore } from '@/stores/appStore';
import { useHistoryStore } from '@/stores/historyStore';
import { asrService } from '@/services/asrService';
import type { ASRProgress } from '@/types/subtitle';
import type { VideoFile } from '@/types/video';
import { readFileAsArrayBuffer } from '@/utils/fileUtils';
import { useTranslation } from '@/contexts/LocaleProvider';

const ASR_ERROR_TOAST_ID = 'asr-error';

const LOADING_STATUSES: ASRProgress['status'][] = [
  'loading',
  'initiate',
  'progress',
  'running',
];

export interface UseASRReturn {
  isASRLoading: boolean;
  asrProgress: ASRProgress | null;
  startASR: (videoFile: VideoFile) => Promise<void>;
}

export function useASR(): UseASRReturn {
  const { t } = useTranslation();
  const language = useAppStore((s) => s.language);
  const webModelId = useAppStore((s) => s.webModelId);
  const deviceType = useAppStore((s) => s.deviceType);
  const asrProgress = useAppStore((s) => s.asrProgress);
  const isLoading = useAppStore((s) => s.isLoading);

  const setASRProgress = useAppStore((s) => s.setASRProgress);
  const setError = useAppStore((s) => s.setError);
  const setLoading = useAppStore((s) => s.setLoading);
  const setStage = useAppStore((s) => s.setStage);
  const setTranscript = useHistoryStore((s) => s.setTranscript);

  const latestRef = useRef({ language, webModelId });
  latestRef.current = { language, webModelId };

  const reportAsrError = useCallback((message: string) => {
    setError(message);
    toast.error(t('messages.asr.asrFailed'), {
      id: ASR_ERROR_TOAST_ID,
      description: message,
    });
  }, [setError, t]);

  // 仅在 startASR 会话内把引擎进度写入全局 asrProgress。
  // 设置面板「仅下载模型」会复用同一 worker 进度通道，不能驱动字幕编辑器的识别加载态。
  const asrSessionActiveRef = useRef(false);

  useEffect(() => {
    const handleProgress = (progress: ASRProgress) => {
      // 模型预下载：只给 ModelDownloadPanel 用，不更新 ASR UI / 不弹识别失败 toast
      if (progress.purpose === 'download') {
        return;
      }

      if (!asrSessionActiveRef.current) {
        return;
      }

      setASRProgress(progress);

      if (progress.status === 'complete' && progress.result) {
        setTranscript(progress.result);
        setStage('edit');
      }

      if (progress.status === 'error') {
        const message = progress.error || t('messages.asr.asrFailed');
        reportAsrError(message);
      }
    };

    return asrService.addProgressCallback(handleProgress);
  }, [setASRProgress, setTranscript, setStage, reportAsrError, t]);

  useEffect(() => {
    asrService.setDevice(deviceType);
  }, [deviceType]);

  const startASR = useCallback(
    async (videoFile: VideoFile) => {
      asrSessionActiveRef.current = true;
      try {
        setLoading(true);

        setASRProgress({ status: 'loading', data: '正在准备音频数据...' });
        const audioBuffer = await readFileAsArrayBuffer(videoFile.file);

        const activeWebModelId = latestRef.current.webModelId;
        if (!(await asrService.isWebModelDownloaded(activeWebModelId))) {
          throw new Error('当前模型尚未下载，请先在设置中下载浏览器识别模型');
        }

        setASRProgress({ status: 'loading', data: '正在加载模型...' });
        await asrService.prepareModel(activeWebModelId);

        setASRProgress({ status: 'loading', data: '开始转录音频...' });
        await asrService.transcribeAudio(
          audioBuffer,
          latestRef.current.language,
        );
      } catch (error) {
        console.error('ASR转录失败:', error);
        const errorMessage = error instanceof Error ? error.message : t('messages.asr.asrFailed');
        reportAsrError(errorMessage);
        setASRProgress({ status: 'error', error: errorMessage });
      } finally {
        setLoading(false);
        asrSessionActiveRef.current = false;
      }
    },
    [setLoading, setASRProgress, reportAsrError, t],
  );

  const isASRLoading = useMemo(
    () => isLoading || (asrProgress ? LOADING_STATUSES.includes(asrProgress.status) : false),
    [isLoading, asrProgress],
  );

  return { isASRLoading, asrProgress, startASR };
}