// ASR 识别设置面板 - 放在播放器下方"选项"标签页
// 浏览器端 Whisper 模型选择；下载请到设置弹窗。

import { useCallback, useEffect, useState } from 'react';
import { cn } from '@/lib/utils';
import { useAppStore } from '@/stores/appStore';
import { useShowInfo } from '@/stores/messageStore';
import { ASRLanguageSelector, WebModelSelectItems } from '@/components/ASR';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { BrainCircuit, Globe, Cpu, AlertCircle, Settings } from 'lucide-react';
import { asrService } from '@/services/asrService';
import { getWebAsrModel } from '@/config/webAsrModels';
import { useActiveModelTimestamp } from '@/hooks/useActiveModelTimestamp';
import { useActiveModelLanguageConfig } from '@/hooks/useActiveModelLanguageConfig';
import { shouldAdvertiseWordLevelDelete } from '@/utils/wordLevelEdit';
import { WEB_MODELS_DOWNLOADED_EVENT } from '@/services/webModelCache';

interface ASRSettingsPanelProps {
  className?: string;
  onOpenSettings?: () => void;
}

export function ASRSettingsPanel({ className, onOpenSettings }: ASRSettingsPanelProps) {
  const language = useAppStore((s) => s.language);
  const deviceType = useAppStore((s) => s.deviceType);
  const webModelId = useAppStore((s) => s.webModelId);
  const isLoading = useAppStore((s) => s.isLoading);

  const setLanguage = useAppStore((s) => s.setLanguage);
  const setDeviceType = useAppStore((s) => s.setDeviceType);
  const setWebModelId = useAppStore((s) => s.setWebModelId);

  const showInfo = useShowInfo();

  const [downloadedWebModels, setDownloadedWebModels] = useState<string[]>([]);
  const activeModelTimestamp = useActiveModelTimestamp();
  const languageConfig = useActiveModelLanguageConfig();
  const supportsWordLevelDelete = shouldAdvertiseWordLevelDelete(activeModelTimestamp);

  useEffect(() => {
    const refresh = () => {
      asrService.checkAllWebModelsDownloaded()
        .then((ids) => {
          setDownloadedWebModels(ids);
          // 当前选中的模型未下载（如旧版 Moonshine 迁移到默认模型）时，自动切到已下载的模型，
          // 避免下拉框显示的模型与实际识别使用的模型不一致
          const current = useAppStore.getState().webModelId;
          // 只更新选中项；识别开始时 prepareModel 才切换引擎，避免中断正在进行的下载
          if (ids.length > 0 && !ids.includes(current)) {
            setWebModelId(ids[0]);
          }
        })
        .catch((err) => console.error('Failed to check web models:', err));
    };
    refresh();
    window.addEventListener(WEB_MODELS_DOWNLOADED_EVENT, refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener(WEB_MODELS_DOWNLOADED_EVENT, refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [webModelId, setWebModelId]);

  const changeLanguage = useCallback(
    (newLanguage: string) => {
      setLanguage(newLanguage);
    },
    [setLanguage],
  );

  const changeDevice = useCallback(
    (device: 'webgpu' | 'wasm') => {
      setDeviceType(device);
      const name = device === 'webgpu' ? 'WebGPU' : 'WebAssembly';
      showInfo('设备切换成功', `已切换到 ${name}`);
    },
    [setDeviceType, showInfo],
  );

  const changeWebModel = useCallback(
    (modelId: string) => {
      setWebModelId(modelId);
      asrService.setWebModel(modelId);
      const meta = getWebAsrModel(modelId);
      showInfo('模型切换成功', `已切换到 ${meta?.name || modelId}`);
    },
    [setWebModelId, showInfo],
  );

  const currentWebModelDownloaded = downloadedWebModels.includes(webModelId);

  const downloadHint = (label: string) => (
    <div className="flex items-center gap-2 p-1.5 border rounded-md bg-amber-50 dark:bg-amber-950/20 text-xs">
      <AlertCircle className="h-3.5 w-3.5 text-amber-500 shrink-0" />
      <span className="text-amber-700 dark:text-amber-400 flex-1">{label}</span>
      {onOpenSettings && (
        <button
          type="button"
          onClick={onOpenSettings}
          className="flex items-center gap-1 text-amber-600 dark:text-amber-400 hover:underline font-medium shrink-0"
        >
          <Settings className="h-3 w-3" />
          <span>去下载</span>
        </button>
      )}
    </div>
  );

  {
    return (
      <div className={cn('space-y-3', className)}>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="flex items-center space-x-1.5 text-xs font-medium text-muted-foreground">
              <Globe className="h-3.5 w-3.5" />
              <span>识别语言</span>
            </label>
            <ASRLanguageSelector
              language={language}
              onLanguageChange={changeLanguage}
              disabled={isLoading}
              mode={languageConfig.mode}
              placeholder="搜索语言..."
            />
          </div>

          <div className="space-y-1">
            <label className="flex items-center space-x-1.5 text-xs font-medium text-muted-foreground">
              <Cpu className="h-3.5 w-3.5" />
              <span>计算设备</span>
            </label>
            <Select
              value={deviceType}
              onValueChange={(v) => changeDevice(v as 'webgpu' | 'wasm')}
              disabled={isLoading}
            >
              <SelectTrigger size="sm" className="w-full text-xs h-8">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="webgpu">WebGPU (推荐)</SelectItem>
                <SelectItem value="wasm">WebAssembly (兼容)</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="space-y-1">
          <label className="flex items-center space-x-1.5 text-xs font-medium text-muted-foreground">
            <BrainCircuit className="h-3.5 w-3.5" />
            <span>浏览器识别模型</span>
          </label>
          {downloadedWebModels.length > 0 ? (
            <Select
              value={
                currentWebModelDownloaded
                  ? webModelId
                  : (downloadedWebModels[0] ?? webModelId)
              }
              onValueChange={(v) => changeWebModel(v)}
              disabled={isLoading}
            >
              <SelectTrigger size="sm" className="w-full text-xs h-8">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <WebModelSelectItems downloadedModelIds={downloadedWebModels} />
              </SelectContent>
            </Select>
          ) : (
            downloadHint('未下载浏览器模型')
          )}
          {downloadedWebModels.length > 0 && !currentWebModelDownloaded
            && downloadHint('当前模型尚未下载，识别前需先下载')}
          {supportsWordLevelDelete && (
            <p className="text-[11px] text-muted-foreground">
              该模型支持字词级时间戳，识别后可按字词删除并精剪视频。
            </p>
          )}
        </div>
      </div>
    );
  }
}
