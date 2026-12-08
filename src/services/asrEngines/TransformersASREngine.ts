import type { ASRProgress, SubtitleTranscript } from '@/types/subtitle';
import asrWorker from '@/workers/asrWorker.ts?worker&inline';
import cohereAsrWorker from '@/workers/cohereAsrWorker.ts?worker&inline';
import {
  DEFAULT_WEB_MODEL_ID,
  getWebAsrModel,
  type WebAsrModel,
} from '@/config/webAsrModels';

export type ASRDevice = 'webgpu' | 'wasm';

export interface TransformersASREngineConfig {
  /** HuggingFace / OSS 仓库 id，例如 onnx-community/whisper-small */
  modelId: string;
  /** 自建 OSS 镜像前缀；未设置时直接从 HuggingFace 下载 */
  modelBaseUrl?: string;
  /** 仓库版本（commit），未设置时使用 main */
  revision?: string;
  /** 模型族：whisper 走 Transformers.js，cohere 走 onnxruntime-web */
  family: WebAsrModel['family'];
  device: ASRDevice;
  language: string;
}

// 默认配置：使用推荐的 Web 模型（whisper-small）
const DEFAULT_WEB_MODEL = getWebAsrModel(DEFAULT_WEB_MODEL_ID)!;

export const DEFAULT_TRANSFORMERS_ASR_CONFIG: TransformersASREngineConfig = {
  modelId: DEFAULT_WEB_MODEL.modelId,
  modelBaseUrl: DEFAULT_WEB_MODEL.modelBaseUrl,
  family: DEFAULT_WEB_MODEL.family,
  device: 'wasm',
  language: 'en',
};

export class TransformersASREngine {
  private workers = new Map<WebAsrModel['family'], Worker>();
  private config: TransformersASREngineConfig = DEFAULT_TRANSFORMERS_ASR_CONFIG;
  private isModelLoaded = false;
  private progressCallbacks = new Set<(progress: ASRProgress) => void>();

  public setProgressCallback(callback: (progress: ASRProgress) => void) {
    this.progressCallbacks.clear();
    this.progressCallbacks.add(callback);
  }

  public addProgressCallback(callback: (progress: ASRProgress) => void): () => void {
    this.progressCallbacks.add(callback);
    return () => {
      this.progressCallbacks.delete(callback);
    };
  }

  private emitProgress(progress: ASRProgress) {
    for (const callback of this.progressCallbacks) {
      callback(progress);
    }
  }

  public setConfig(config: Partial<TransformersASREngineConfig>) {
    const nextConfig = { ...this.config, ...config };
    const needsReload =
      nextConfig.modelId !== this.config.modelId ||
      nextConfig.modelBaseUrl !== this.config.modelBaseUrl ||
      nextConfig.revision !== this.config.revision ||
      nextConfig.family !== this.config.family ||
      nextConfig.device !== this.config.device;

    this.config = nextConfig;

    if (needsReload) {
      this.isModelLoaded = false;
      this.destroyWorker();
    }
  }

  /**
   * 按 Web 短 id 设置模型（例如 'whisper-small'）。
   * 将查阅 webAsrModels 清单，转换为 HF modelId / modelBaseUrl / family。
   */
  public setWebModel(webModelId: string) {
    const meta = getWebAsrModel(webModelId);
    if (!meta) {
      throw new Error(`未知的 Web ASR 模型: ${webModelId}`);
    }
    this.setConfig({
      modelId: meta.modelId,
      modelBaseUrl: meta.modelBaseUrl,
      revision: meta.revision,
      family: meta.family,
    });
  }

  public getConfig(): TransformersASREngineConfig {
    return this.config;
  }

  public isReady(): boolean {
    return this.isModelLoaded;
  }

  /**
   * 仅下载模型到浏览器缓存，不改变当前引擎配置与已加载状态。
   */
  public async downloadModelWithConfig(config: TransformersASREngineConfig): Promise<void> {
    const worker = this.getWorker(config.family);

    return new Promise((resolve, reject) => {
      const finish = this.listenOnce((progress) => {
        if (progress.status === 'downloaded') {
          finish();
          resolve();
        } else if (progress.status === 'error') {
          finish();
          reject(new Error(progress.error || '模型下载失败'));
        }
      });

      worker.postMessage({
        type: 'download',
        data: { config },
      });
    });
  }

  public async loadModel(): Promise<void> {
    const worker = this.getWorker();

    return new Promise((resolve, reject) => {
      const finish = this.listenOnce((progress) => {
        if (progress.status === 'loaded') {
          this.isModelLoaded = true;
          finish();
          resolve();
        } else if (progress.status === 'error') {
          this.isModelLoaded = false;
          finish();
          reject(new Error(progress.error || '模型加载失败'));
        }
      });

      worker.postMessage({
        type: 'load',
        data: { config: this.config },
      });
    });
  }

  public async transcribe(audio: Float32Array, language?: string): Promise<SubtitleTranscript> {
    if (!this.isModelLoaded) {
      throw new Error('模型未准备好，请先调用 prepareModel()');
    }

    const worker = this.getWorker();
    const runLanguage = language || this.config.language;

    return new Promise((resolve, reject) => {
      const finish = this.listenOnce((progress) => {
        if (progress.status === 'complete' && progress.result) {
          finish();
          resolve(progress.result);
        } else if (progress.status === 'error') {
          finish();
          reject(new Error(progress.error || 'ASR 识别失败'));
        }
      });

      worker.postMessage({
        type: 'run',
        data: { audio, language: runLanguage },
      });
    });
  }

  public destroy() {
    this.destroyWorker();
    this.progressCallbacks.clear();
    this.isModelLoaded = false;
  }

  private getWorker(family = this.config.family): Worker {
    let worker = this.workers.get(family);
    if (!worker) {
      worker = family === 'cohere' ? new cohereAsrWorker() : new asrWorker();

      worker.onmessage = (event) => {
        this.emitProgress(event.data as ASRProgress);
      };

      worker.onerror = () => {
        this.emitProgress({
          status: 'error',
          error: 'Worker 运行错误',
        });
      };
      this.workers.set(family, worker);
    }

    return worker;
  }

  private destroyWorker() {
    for (const worker of this.workers.values()) {
      worker.terminate();
    }
    this.workers.clear();
  }

  private listenOnce(listener: (progress: ASRProgress) => void): () => void {
    this.progressCallbacks.add(listener);
    return () => {
      this.progressCallbacks.delete(listener);
    };
  }
}