import type { ModelTimestampDto } from '@/types/model';
import { getWebModelTimestamp } from '@/config/webAsrModels';
import { useAppStore } from '@/stores/appStore';

/** 当前选中的 ASR 模型的时间戳能力 */
export function useActiveModelTimestamp(): ModelTimestampDto | undefined {
  const webModelId = useAppStore((s) => s.webModelId);
  return getWebModelTimestamp(webModelId);
}
