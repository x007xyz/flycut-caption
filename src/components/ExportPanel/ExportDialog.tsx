// 导出设置对话框组件

import { useState } from 'react';
import { cn } from '@/lib/utils';
import { 
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { 
  Download, 
  FileText, 
  Video, 
  Settings,
  AlertCircle,
  CheckCircle,
  Loader2,
} from 'lucide-react';
import { useTranslation } from '@/contexts/LocaleProvider';
import type { SubtitleDisplayMode } from '@/subtitle';

export interface VideoExportOptions {
  format: 'mp4' | 'webm';
  quality: 'high' | 'medium' | 'low';
  subtitleProcessing: 'none' | 'soft' | 'hard';
  subtitleExportMode: SubtitleDisplayMode;
}

interface ExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  exportType: 'subtitles' | 'video';
  onExportSubtitles: (format: 'srt' | 'json' | 'vtt' | 'ass', exportMode: SubtitleDisplayMode) => void | Promise<void>;
  onExportVideo: (options: VideoExportOptions) => void;
  defaultExportMode?: SubtitleDisplayMode;
}

export function ExportDialog({
  open,
  onOpenChange,
  exportType,
  onExportSubtitles,
  onExportVideo,
  defaultExportMode,
}: ExportDialogProps) {
  const { t } = useTranslation();
  const initialExportMode: SubtitleDisplayMode = defaultExportMode ?? 'Bilingual';
  const [subtitleExportMode, setSubtitleExportMode] = useState<SubtitleDisplayMode>(initialExportMode);
  const [videoOptions, setVideoOptions] = useState<VideoExportOptions>({
    format: 'mp4',
    quality: 'medium',
    subtitleProcessing: 'none',
    subtitleExportMode: initialExportMode,
  });

  const [isExportingSubtitles, setIsExportingSubtitles] = useState(false);

  const softBurnAvailable = false;
  const hardBurnAvailable = true;
  const canExportVideo = true;

  const handleSubtitleExport = async (format: 'srt' | 'json' | 'vtt' | 'ass') => {
    if (isExportingSubtitles) return;

    setIsExportingSubtitles(true);
    try {
      await onExportSubtitles(format, subtitleExportMode);
      onOpenChange(false);
    } finally {
      setIsExportingSubtitles(false);
    }
  };

  const handleVideoExport = () => {
    if (!canExportVideo) return;
    onExportVideo({ ...videoOptions, subtitleExportMode });
    onOpenChange(false);
  };

  const renderSubtitleOption = (
    mode: VideoExportOptions['subtitleProcessing'],
    title: string,
    description: string,
    enabled: boolean,
    disabledHint?: string,
  ) => (
    <button
      type="button"
      disabled={!enabled}
      onClick={() => enabled && setVideoOptions(prev => ({ ...prev, subtitleProcessing: mode }))}
      className={cn(
        'w-full p-3 border rounded-lg text-left transition-colors',
        !enabled && 'opacity-50 cursor-not-allowed',
        enabled && videoOptions.subtitleProcessing === mode
          ? 'border-primary bg-primary/10'
          : enabled && 'hover:bg-muted/50'
      )}
    >
      <div className="font-semibold">{title}</div>
      <div className="text-xs text-muted-foreground">
        {enabled ? description : (disabledHint ?? description)}
      </div>
    </button>
  );

  const exportModeOptions: Array<{ id: SubtitleDisplayMode; label: string }> = [
    { id: 'Bilingual', label: t('components.workstation.exportBilingual') },
    { id: 'Main', label: t('components.workstation.exportMain') },
    { id: 'Second', label: t('components.workstation.exportSecond') },
  ];

  const renderExportContentSelector = () => (
    <div className="space-y-2">
      <label className="text-sm font-medium">{t('components.workstation.exportContent')}</label>
      <div className="grid grid-cols-3 gap-2">
        {exportModeOptions.map((opt) => (
          <button
            key={opt.id}
            type="button"
            onClick={() => setSubtitleExportMode(opt.id)}
            className={cn(
              'p-2 border rounded text-xs transition-colors',
              subtitleExportMode === opt.id
                ? 'border-primary bg-primary/10'
                : 'hover:bg-muted/50'
            )}
          >
            {opt.label}
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center space-x-2">
            {exportType === 'subtitles' ? (
              <>
                <FileText className="h-5 w-5 text-primary" />
                <span>导出字幕</span>
              </>
            ) : (
              <>
                <Video className="h-5 w-5 text-primary" />
                <span>导出视频</span>
              </>
            )}
          </DialogTitle>
          <DialogDescription>
            {exportType === 'subtitles' 
              ? '选择字幕格式并导出字幕文件' 
              : '配置视频导出选项'}
          </DialogDescription>
        </DialogHeader>

        <DialogBody>
          {exportType === 'subtitles' ? (
            <div className="space-y-4">
              {renderExportContentSelector()}

              {isExportingSubtitles && (
                <div className="flex items-center gap-2 rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 text-sm text-primary">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>{t('components.workstation.exportingSubtitles')}</span>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3">
                <button
                  type="button"
                  disabled={isExportingSubtitles}
                  onClick={() => void handleSubtitleExport('srt')}
                  className="flex items-center justify-between p-4 border rounded-lg hover:bg-muted/50 transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <div className="flex items-center space-x-3">
                    <div className="w-10 h-10 bg-blue-100 dark:bg-blue-900/30 rounded-lg flex items-center justify-center">
                      <FileText className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                    </div>
                    <div className="text-left">
                      <div className="font-semibold">SRT 格式</div>
                      <div className="text-sm text-muted-foreground">标准字幕文件</div>
                    </div>
                  </div>
                  <Download className="w-4 h-4 text-muted-foreground" />
                </button>

                <button
                  type="button"
                  disabled={isExportingSubtitles}
                  onClick={() => void handleSubtitleExport('json')}
                  className="flex items-center justify-between p-4 border rounded-lg hover:bg-muted/50 transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <div className="flex items-center space-x-3">
                    <div className="w-10 h-10 bg-green-100 dark:bg-green-900/30 rounded-lg flex items-center justify-center">
                      <Settings className="w-5 h-5 text-green-600 dark:text-green-400" />
                    </div>
                    <div className="text-left">
                      <div className="font-semibold">JSON 格式</div>
                      <div className="text-sm text-muted-foreground">带时间戳数据</div>
                    </div>
                  </div>
                  <Download className="w-4 h-4 text-muted-foreground" />
                </button>

                <button
                  type="button"
                  disabled={isExportingSubtitles}
                  onClick={() => void handleSubtitleExport('vtt')}
                  className="flex items-center justify-between p-4 border rounded-lg hover:bg-muted/50 transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <div className="flex items-center space-x-3">
                    <div className="w-10 h-10 bg-purple-100 dark:bg-purple-900/30 rounded-lg flex items-center justify-center">
                      <FileText className="w-5 h-5 text-purple-600 dark:text-purple-400" />
                    </div>
                    <div className="text-left">
                      <div className="font-semibold">VTT 格式</div>
                      <div className="text-sm text-muted-foreground">Web 视频标准字幕</div>
                    </div>
                  </div>
                  <Download className="w-4 h-4 text-muted-foreground" />
                </button>

                <button
                  type="button"
                  disabled={isExportingSubtitles}
                  onClick={() => void handleSubtitleExport('ass')}
                  className="flex items-center justify-between p-4 border rounded-lg hover:bg-muted/50 transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <div className="flex items-center space-x-3">
                    <div className="w-10 h-10 bg-orange-100 dark:bg-orange-900/30 rounded-lg flex items-center justify-center">
                      <FileText className="w-5 h-5 text-orange-600 dark:text-orange-400" />
                    </div>
                    <div className="text-left">
                      <div className="font-semibold">ASS 格式</div>
                      <div className="text-sm text-muted-foreground">含样式，适合专业剪辑</div>
                    </div>
                  </div>
                  <Download className="w-4 h-4 text-muted-foreground" />
                </button>
              </div>

              <div className="flex items-start space-x-2 p-3 bg-blue-50 dark:bg-blue-900/20 rounded-lg text-sm">
                <CheckCircle className="w-4 h-4 text-blue-600 dark:text-blue-400 mt-0.5 flex-shrink-0" />
                <div>
                  <div className="font-medium text-blue-900 dark:text-blue-100">仅导出保留的字幕</div>
                  <div className="text-blue-700 dark:text-blue-300 mt-1">
                    已删除的字幕片段不会包含在导出文件中
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="space-y-2">
                <label className="text-sm font-medium">输出格式</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => setVideoOptions(prev => ({ ...prev, format: 'mp4' }))}
                    className={cn(
                      'p-3 border rounded-lg text-left transition-colors',
                      videoOptions.format === 'mp4'
                        ? 'border-primary bg-primary/10'
                        : 'hover:bg-muted/50'
                    )}
                  >
                    <div className="font-semibold">MP4</div>
                    <div className="text-xs text-muted-foreground">广泛兼容</div>
                  </button>
                  <button
                    onClick={() => setVideoOptions(prev => ({ ...prev, format: 'webm' }))}
                    className={cn(
                      'p-3 border rounded-lg text-left transition-colors',
                      videoOptions.format === 'webm'
                        ? 'border-primary bg-primary/10'
                        : 'hover:bg-muted/50'
                    )}
                  >
                    <div className="font-semibold">WebM</div>
                    <div className="text-xs text-muted-foreground">体积更小</div>
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                <label className="text-sm font-medium">输出质量</label>
                <div className="grid grid-cols-3 gap-2">
                  {(['high', 'medium', 'low'] as const).map((quality) => (
                    <button
                      key={quality}
                      onClick={() => setVideoOptions(prev => ({ ...prev, quality }))}
                      className={cn(
                        'p-2 border rounded text-sm transition-colors',
                        videoOptions.quality === quality
                          ? 'border-primary bg-primary/10'
                          : 'hover:bg-muted/50'
                      )}
                    >
                      {quality === 'high' ? '高' : quality === 'medium' ? '中' : '低'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <label className="text-sm font-medium">字幕处理</label>
                <div className="space-y-2">
                  {renderSubtitleOption('none', '无字幕', '不处理字幕，仅导出视频', true)}
                  {renderSubtitleOption(
                    'soft',
                    '软烧录',
                    '字幕作为单独轨道嵌入，播放器可开关',
                    softBurnAvailable,
                    'Web 端暂不支持软字幕轨道',
                  )}
                  {renderSubtitleOption(
                    'hard',
                    '硬烧录',
                    'WebAV 画面烧录（样式与预览一致）',
                    hardBurnAvailable,
                  )}
                </div>
              </div>

              {videoOptions.subtitleProcessing !== 'none' && (
                <>
                  {renderExportContentSelector()}
                  {videoOptions.subtitleProcessing === 'hard'
                    && subtitleExportMode === 'Bilingual' && (
                    <div className="flex items-start space-x-2 p-3 bg-orange-50 dark:bg-orange-900/20 rounded-lg text-sm">
                      <AlertCircle className="w-4 h-4 text-orange-600 dark:text-orange-400 mt-0.5 flex-shrink-0" />
                      <div className="text-orange-700 dark:text-orange-300">
                        {t('components.workstation.webavBilingualHint')}
                      </div>
                    </div>
                  )}
                </>
              )}

              <div className="flex items-start space-x-2 p-3 bg-blue-50 dark:bg-blue-900/20 rounded-lg text-sm">
                <CheckCircle className="w-4 h-4 text-blue-600 dark:text-blue-400 mt-0.5 flex-shrink-0" />
                <div>
                  <div className="font-medium text-blue-900 dark:text-blue-100">保存位置</div>
                  <div className="text-blue-700 dark:text-blue-300 mt-1">
                    点击「开始导出」后会弹出保存对话框（不支持时自动下载）。处理进度会显示在时间轴区域。
                  </div>
                </div>
              </div>

              <div className="flex items-start space-x-2 p-3 bg-orange-50 dark:bg-orange-900/20 rounded-lg text-sm">
                <AlertCircle className="w-4 h-4 text-orange-600 dark:text-orange-400 mt-0.5 flex-shrink-0" />
                <div>
                  <div className="font-medium text-orange-900 dark:text-orange-100">引擎说明</div>
                  <div className="text-orange-700 dark:text-orange-300 mt-1">
                    Web 端使用 WebAV 裁剪与画面烧录。
                  </div>
                </div>
              </div>
            </div>
          )}
        </DialogBody>

        {exportType === 'video' && (
          <DialogFooter className="border-t">
            <button
              onClick={() => onOpenChange(false)}
              className="px-4 py-2 text-sm border rounded-md hover:bg-muted/50 transition-colors"
            >
              取消
            </button>
            <button
              onClick={handleVideoExport}
              disabled={!canExportVideo}
              className={cn(
                'px-4 py-2 text-sm bg-primary text-primary-foreground rounded-md transition-colors',
                canExportVideo ? 'hover:bg-primary/90' : 'opacity-50 cursor-not-allowed',
              )}
            >
              开始导出
            </button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
