import { useEffect, useMemo } from 'react';
import { getWebAsrModel } from '@/config/webAsrModels';
import { useAppStore } from '@/stores/appStore';
import {
  getWebModelLanguageConfig,
  resolveLanguageForModel,
  type ModelLanguageSelectorConfig,
} from '@/utils/modelLanguageConfig';

const DEFAULT_SELECTABLE_CONFIG: ModelLanguageSelectorConfig = {
  mode: 'selectable',
  language: 'en',
};

/** 当前选中 ASR 模型的语言选择器配置，并在切换模型时同步 store.language */
export function useActiveModelLanguageConfig(): ModelLanguageSelectorConfig {
  const webModelId = useAppStore((s) => s.webModelId);
  const language = useAppStore((s) => s.language);
  const setLanguage = useAppStore((s) => s.setLanguage);

  const config = useMemo(() => {
    const webModel = getWebAsrModel(webModelId);
    if (webModel) {
      return getWebModelLanguageConfig(webModel);
    }

    return DEFAULT_SELECTABLE_CONFIG;
  }, [webModelId]);

  useEffect(() => {
    const resolved = resolveLanguageForModel(config, language);
    if (resolved !== language) {
      setLanguage(resolved);
    }
    // 仅在模型或语言策略变化时同步，不干扰 selectable 模式下用户的手动选择
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config.mode, config.language, webModelId, setLanguage]);

  return config;
}