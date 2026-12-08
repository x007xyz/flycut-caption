// Mediabunny 视频处理引擎：解码 → 按保留片段重排时间戳 →（可选）画面烧录字幕 → 编码封装

import {
  ALL_FORMATS,
  AudioBufferSink,
  AudioSample,
  AudioSampleSource,
  BlobSource,
  BufferTarget,
  Input,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  QUALITY_LOW,
  QUALITY_MEDIUM,
  VideoSample,
  VideoSampleSink,
  VideoSampleSource,
  WebMOutputFormat,
  canEncodeAudio,
  getFirstEncodableAudioCodec,
  getFirstEncodableVideoCodec,
  type InputAudioTrack,
  type InputVideoTrack,
  type Quality,
} from 'mediabunny';
import type {
  IVideoProcessingEngine,
  VideoEngineType,
  EngineCapabilities,
  VideoProcessingOptions,
} from '@/types/videoEngine';
import type { SubtitleChunk } from '@/types/subtitle';
import type { VideoFile, VideoSegment, VideoProcessingProgress } from '@/types/video';
import {
  defaultSubtitleStyle,
  mapSubtitleTimingsToCutVideo,
  renderSubtitleFrame,
  type SubtitleDisplayMode,
  type SubtitleStylePair,
} from '@/subtitle';

interface TimeRange {
  start: number;
  end: number;
}

interface TimedSubtitle {
  start: number;
  end: number;
  chunk: SubtitleChunk;
}

const QUALITY_MAP: Record<VideoProcessingOptions['quality'], Quality> = {
  high: QUALITY_HIGH,
  medium: QUALITY_MEDIUM,
  low: QUALITY_LOW,
};

const NO_FEATURES: EngineCapabilities['features'] = {
  trimming: false,
  concatenation: false,
  audioProcessing: false,
  subtitleBurning: false,
  qualityControl: false,
};

let aacEncoderRegistration: Promise<void> | null = null;

/** 浏览器原生不支持 AAC 编码时（如 Linux Chrome），注册 Mediabunny 的 WASM AAC 编码器 */
async function ensureAacEncoder(): Promise<void> {
  if (await canEncodeAudio('aac')) return;
  aacEncoderRegistration ??= import('@mediabunny/aac-encoder').then(({ registerAacEncoder }) => {
    registerAacEncoder();
  });
  await aacEncoderRegistration;
}

/** 将保留片段裁剪到媒体时长内，按开始时间排序；时间线与 mapSubtitleTimingsToCutVideo 保持一致 */
export function resolveKeptRanges(segments: VideoSegment[], duration: number): TimeRange[] {
  return segments
    .filter((seg) => seg.keep)
    .map((seg) => ({ start: Math.max(0, seg.start), end: Math.min(duration, seg.end) }))
    .filter((range) => range.end > range.start)
    .sort((a, b) => a.start - b.start);
}

export class MediabunnyEngine implements IVideoProcessingEngine {
  readonly name = 'Mediabunny';
  readonly type: VideoEngineType = 'mediabunny';
  readonly version = '1.0.0';

  private input: Input | null = null;
  private videoTrack: InputVideoTrack | null = null;
  private audioTrack: InputAudioTrack | null = null;
  private duration = 0;
  private audioUndecodableCodec: string | null = null;
  private onProgress?: (progress: VideoProcessingProgress) => void;

  async checkCapabilities(): Promise<EngineCapabilities> {
    if (typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined') {
      return {
        supported: false,
        reason: '浏览器不支持 WebCodecs',
        formats: [],
        features: NO_FEATURES,
      };
    }

    return {
      supported: true,
      formats: ['mp4', 'webm'],
      features: {
        trimming: true,
        concatenation: true,
        audioProcessing: true,
        subtitleBurning: true,
        qualityControl: true,
      },
    };
  }

  async initialize(videoFile: VideoFile, onProgress?: (progress: VideoProcessingProgress) => void): Promise<void> {
    this.onProgress = onProgress;
    this.reportProgress('analyzing', 0, '读取媒体文件...');

    this.input = new Input({ source: new BlobSource(videoFile.file), formats: ALL_FORMATS });
    this.videoTrack = await this.input.getPrimaryVideoTrack();
    this.audioTrack = await this.input.getPrimaryAudioTrack();
    if (!this.videoTrack && !this.audioTrack) {
      throw new Error('文件中没有可处理的音视频轨道');
    }
    if (this.videoTrack && !(await this.videoTrack.canDecode())) {
      throw new Error(`浏览器无法解码该视频编码（${this.videoTrack.codec ?? '未知'}）`);
    }
    this.audioUndecodableCodec = null;
    if (this.audioTrack && !(await this.audioTrack.canDecode())) {
      this.audioUndecodableCodec = this.audioTrack.codec ?? '未知';
      this.audioTrack = null;
    }
    this.duration = await this.input.computeDuration();

    this.reportProgress('analyzing', 100, '媒体文件解析完成');
  }

  async processVideo(segments: VideoSegment[], options: VideoProcessingOptions): Promise<Blob> {
    if (!this.input) {
      throw new Error('引擎未初始化，请先调用 initialize()');
    }

    const ranges = resolveKeptRanges(segments, this.duration);
    if (ranges.length === 0) {
      throw new Error('没有要保留的视频片段');
    }
    const totalDuration = ranges.reduce((sum, r) => sum + (r.end - r.start), 0);

    const subtitleMode = options.subtitleProcessing ?? 'none';
    if (subtitleMode === 'soft') {
      throw new Error('Web 端暂不支持软字幕轨道，请选择硬烧录');
    }

    const formatName = options.format ?? options.outputFormat ?? 'mp4';
    const format = formatName === 'webm'
      ? new WebMOutputFormat()
      : new Mp4OutputFormat({ fastStart: 'in-memory' });
    const quality = QUALITY_MAP[options.quality] ?? QUALITY_MEDIUM;
    const target = new BufferTarget();
    const output = new Output({ format, target });

    const videoTrack = this.videoTrack;
    const width = videoTrack?.displayWidth ?? 0;
    const height = videoTrack?.displayHeight ?? 0;

    let videoSource: VideoSampleSource | null = null;
    if (videoTrack) {
      const codec = await getFirstEncodableVideoCodec(format.getSupportedVideoCodecs(), {
        width,
        height,
        quality,
      });
      if (!codec) {
        throw new Error('浏览器不支持该格式所需的视频编码器');
      }
      videoSource = new VideoSampleSource({ codec, quality });
      output.addVideoTrack(videoSource);
    }

    if (options.preserveAudio && this.audioUndecodableCodec) {
      throw new Error(`浏览器无法解码该音频编码（${this.audioUndecodableCodec}），无法保留音频`);
    }
    const audioTrack = options.preserveAudio ? this.audioTrack : null;
    let audioSource: AudioSampleSource | null = null;
    if (audioTrack) {
      if (format.getSupportedAudioCodecs().includes('aac')) {
        await ensureAacEncoder();
      }
      const codec = await getFirstEncodableAudioCodec(format.getSupportedAudioCodecs(), {
        numberOfChannels: audioTrack.numberOfChannels,
        sampleRate: audioTrack.sampleRate,
        quality,
      });
      if (!codec) {
        throw new Error('浏览器不支持该格式所需的音频编码器');
      }
      audioSource = new AudioSampleSource({ codec, quality });
      output.addAudioTrack(audioSource);
    }

    if (!videoSource && !audioSource) {
      throw new Error('没有可输出的音视频轨道');
    }

    const subtitles = subtitleMode === 'hard' && videoTrack
      ? this.buildTimedSubtitles(segments, options)
      : [];

    this.reportProgress('encoding', 0, '开始处理视频...');
    await output.start();

    try {
      await Promise.all([
        videoSource && videoTrack
          ? this.pipeVideo(videoTrack, videoSource, ranges, totalDuration, subtitles, options, width, height)
          : Promise.resolve(),
        audioSource && audioTrack
          ? this.pipeAudio(audioTrack, audioSource, ranges)
          : Promise.resolve(),
      ]);
      videoSource?.close();
      audioSource?.close();
      this.reportProgress('encoding', 99, '写入文件...');
      await output.finalize();
    } catch (error) {
      await output.cancel().catch(() => {});
      throw new Error(`视频处理失败: ${error instanceof Error ? error.message : '未知错误'}`);
    }

    this.reportProgress('complete', 100, '视频处理完成');
    return new Blob([target.buffer!], { type: format.mimeType });
  }

  async cleanup(): Promise<void> {
    this.input?.dispose();
    this.input = null;
    this.videoTrack = null;
    this.audioTrack = null;
    this.onProgress = undefined;
  }

  private async pipeVideo(
    track: InputVideoTrack,
    source: VideoSampleSource,
    ranges: TimeRange[],
    totalDuration: number,
    subtitles: TimedSubtitle[],
    options: VideoProcessingOptions,
    width: number,
    height: number,
  ): Promise<void> {
    const sink = new VideoSampleSink(track);
    const burner = subtitles.length > 0
      ? new SubtitleBurner(width, height, subtitles, options)
      : null;

    const emit = async (sample: VideoSample, timestamp: number, endTimestamp: number) => {
      if (burner) {
        // 一帧持续期间若有字幕出现/消失，按字幕边界拆成多帧，避免短字幕被跳过
        const cuts = [timestamp, ...burner.boundariesWithin(timestamp, endTimestamp), endTimestamp];
        for (let i = 0; i < cuts.length - 1; i++) {
          const frame = await burner.compose(sample, cuts[i], cuts[i + 1] - cuts[i]);
          await source.add(frame);
          frame.close();
        }
      } else {
        sample.setTimestamp(timestamp);
        sample.setDuration(endTimestamp - timestamp);
        await source.add(sample);
      }
      sample.close();

      this.reportProgress(
        'encoding',
        Math.min(98, (endTimestamp / totalDuration) * 98),
        `处理视频 ${Math.round(timestamp)}s / ${Math.round(totalDuration)}s`,
      );
    };

    let offset = 0;
    let lastTimestamp = -Infinity;
    for (const range of ranges) {
      // 延后一帧输出，用下一帧的时间戳截断当前帧，避免帧时长重叠导致输出时间倒退
      let pending: { sample: VideoSample; timestamp: number; end: number } | null = null;
      for await (const sample of sink.samples(range.start, range.end)) {
        const start = Math.max(sample.timestamp, range.start);
        const end = Math.min(sample.timestamp + sample.duration, range.end);
        const timestamp = offset + (start - range.start);
        if (end <= start || timestamp <= lastTimestamp) {
          sample.close();
          continue;
        }
        lastTimestamp = timestamp;

        if (pending) {
          await emit(pending.sample, pending.timestamp, Math.min(pending.end, timestamp));
        }
        pending = { sample, timestamp, end: offset + (end - range.start) };
      }
      if (pending) {
        await emit(pending.sample, pending.timestamp, pending.end);
      }
      offset += range.end - range.start;
    }
  }

  private async pipeAudio(
    track: InputAudioTrack,
    source: AudioSampleSource,
    ranges: TimeRange[],
  ): Promise<void> {
    const sink = new AudioBufferSink(track);

    let offset = 0;
    for (const range of ranges) {
      for await (const { buffer, timestamp } of sink.buffers(range.start, range.end)) {
        const rate = buffer.sampleRate;
        const from = Math.max(0, Math.round((range.start - timestamp) * rate));
        const to = Math.min(buffer.length, Math.round((range.end - timestamp) * rate));
        if (to <= from) continue;

        let slice = buffer;
        if (from > 0 || to < buffer.length) {
          slice = new AudioBuffer({
            length: to - from,
            numberOfChannels: buffer.numberOfChannels,
            sampleRate: rate,
          });
          for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
            slice.copyToChannel(buffer.getChannelData(ch).subarray(from, to), ch);
          }
        }

        const outTimestamp = offset + (timestamp + from / rate - range.start);
        for (const sample of AudioSample.fromAudioBuffer(slice, outTimestamp)) {
          await source.add(sample);
          sample.close();
        }
      }
      offset += range.end - range.start;
    }
  }

  private buildTimedSubtitles(segments: VideoSegment[], options: VideoProcessingOptions): TimedSubtitle[] {
    // 无删除时 segment 不携带 text/id，优先使用上层传入的字幕 chunks
    const chunks: SubtitleChunk[] = options.subtitleChunks
      ?? segments
        .filter((seg) => seg.text && seg.id)
        .map((seg) => ({
          id: seg.id ?? `${seg.start}-${seg.end}`,
          text: seg.text!,
          secondText: seg.secondText,
          timestamp: [seg.start, seg.end] as [number, number],
          deleted: !seg.keep,
        }));

    const mapping = mapSubtitleTimingsToCutVideo(segments.filter((seg) => seg.keep), chunks);
    const mode: SubtitleDisplayMode = options.subtitleExportMode ?? 'Bilingual';

    const result: TimedSubtitle[] = [];
    for (const chunk of chunks) {
      const timing = mapping.get(chunk);
      if (!timing || timing.end <= timing.start) continue;
      const hasPrimary = Boolean(chunk.text?.trim());
      const hasSecond = Boolean(chunk.secondText?.trim());
      if (mode === 'Main' && !hasPrimary) continue;
      if (mode === 'Second' && !hasSecond) continue;
      if (!hasPrimary && !hasSecond) continue;
      result.push({ start: timing.start, end: timing.end, chunk });
    }
    return result.sort((a, b) => a.start - b.start);
  }

  private reportProgress(stage: VideoProcessingProgress['stage'], progress: number, message: string) {
    this.onProgress?.({
      stage,
      progress: Math.min(100, Math.max(0, progress)),
      message,
    });
  }
}

/** 逐帧把字幕绘制到视频画面上；字幕层只在当前字幕变化时重新渲染 */
class SubtitleBurner {
  private readonly frameCanvas: HTMLCanvasElement;
  private readonly frameCtx: CanvasRenderingContext2D;
  private readonly overlay: HTMLCanvasElement;
  private readonly stylePair: SubtitleStylePair;
  private readonly mode: SubtitleDisplayMode;
  private current: TimedSubtitle | null = null;
  private cursor = 0;

  private readonly width: number;
  private readonly height: number;
  private readonly subtitles: TimedSubtitle[];

  constructor(width: number, height: number, subtitles: TimedSubtitle[], options: VideoProcessingOptions) {
    this.width = width;
    this.height = height;
    this.subtitles = subtitles;
    this.frameCanvas = document.createElement('canvas');
    this.frameCanvas.width = width;
    this.frameCanvas.height = height;
    const ctx = this.frameCanvas.getContext('2d');
    if (!ctx) throw new Error('无法创建 Canvas 2D 上下文');
    this.frameCtx = ctx;

    this.overlay = document.createElement('canvas');
    this.overlay.width = width;
    this.overlay.height = height;

    const fallback = options.subtitleStyle ?? defaultSubtitleStyle;
    this.stylePair = options.subtitleStylePair ?? { primary: fallback, secondary: fallback };
    this.mode = options.subtitleExportMode ?? 'Bilingual';
  }

  async compose(sample: VideoSample, timestamp: number, duration: number): Promise<VideoSample> {
    await this.updateOverlay(timestamp);

    const ctx = this.frameCtx;
    ctx.clearRect(0, 0, this.width, this.height);
    sample.draw(ctx, 0, 0, this.width, this.height);
    if (this.current) {
      ctx.drawImage(this.overlay, 0, 0);
    }

    return new VideoSample(this.frameCanvas, { timestamp, duration });
  }

  /** 返回落在 (start, end) 内的字幕开始/结束时间，升序去重 */
  boundariesWithin(start: number, end: number): number[] {
    const points = new Set<number>();
    for (let i = this.cursor; i < this.subtitles.length; i++) {
      const sub = this.subtitles[i];
      if (sub.start >= end) break;
      if (sub.start > start) points.add(sub.start);
      if (sub.end > start && sub.end < end) points.add(sub.end);
    }
    return [...points].sort((a, b) => a - b);
  }

  private findActive(time: number): TimedSubtitle | null {
    // 帧时间单调递增，游标只需前移
    while (this.cursor < this.subtitles.length && this.subtitles[this.cursor].end <= time) {
      this.cursor++;
    }
    const candidate = this.subtitles[this.cursor];
    return candidate && candidate.start <= time ? candidate : null;
  }

  private async updateOverlay(time: number): Promise<void> {
    const active = this.findActive(time);
    if (active === this.current) return;
    this.current = active;
    if (!active) return;

    await renderSubtitleFrame({
      canvas: this.overlay,
      primaryStyle: this.stylePair.primary,
      secondaryStyle: this.stylePair.secondary,
      content: { primaryText: active.chunk.text, secondText: active.chunk.secondText },
      displayMode: this.mode,
      videoWidth: this.width,
      videoHeight: this.height,
      videoDisplayWidth: this.width,
      videoDisplayHeight: this.height,
    });
  }
}
