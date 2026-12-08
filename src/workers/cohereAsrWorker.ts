// Cohere Transcribe 2 Nano 识别 Worker：onnxruntime-web 推理，模型解包后缓存在 Cache API。
// 消息协议与 asrWorker.ts 相同（download / load / run）。

// 用 webgpu 入口（原生 WebGPU EP）：默认入口的 JSEP 后端在本模型 encoder 上输出错误
import * as ort from 'onnxruntime-web/webgpu';
import type { ASRProgress, ASRProgressPurpose, SubtitleChunk, SubtitleTranscript } from '../types/subtitle';
import type { TransformersASREngineConfig } from '../services/asrEngines/TransformersASREngine';
import { logAsrModelOutput } from '../utils/asrOutputLog';
import { requiredBundleFiles, restoreBundleFile, type CohereModelConfig } from './cohere/bundle';
import { COHERE_CACHE_NAME, cohereCompleteKey, cohereRepoUrl } from './cohere/cache';
import { createCohereTokenizers } from './cohere/tokenizers';
import { resolveCohereLanguage, transcribeCohere, type CohereRuntime, type OrtSessionLike } from './cohere/transcriber';

// 内联 Worker 是 blob URL，ort 无法按相对路径加载 wasm，指向与依赖版本一致的 CDN
ort.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ort.env.versions.web}/dist/`;
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;

const METADATA_FILES = ['config.json', 'processor_config.json', 'tokenizer_config.json'];

let runtime: CohereRuntime | null = null;
let runtimeKey = '';

function post(progress: ASRProgress, purpose: ASRProgressPurpose) {
  self.postMessage({ ...progress, purpose } satisfies ASRProgress);
}

function repoUrl(config: TransformersASREngineConfig) {
  return cohereRepoUrl(config.modelId, config.revision);
}

async function fetchOk(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`模型文件下载失败 (${response.status}): ${url}`);
  return response;
}

/** 下载并解包所有文件到 Cache API；已缓存的文件跳过 */
async function ensureFiles(config: TransformersASREngineConfig, purpose: ASRProgressPurpose): Promise<Cache> {
  const base = repoUrl(config);
  const cache = await caches.open(COHERE_CACHE_NAME);
  const completeKey = cohereCompleteKey(config.modelId, config.revision);
  if (await cache.match(completeKey)) return cache;

  for (const name of METADATA_FILES) {
    const key = `${base}/${name}`;
    if (!(await cache.match(key))) await cache.put(key, await fetchOk(key));
  }
  const modelConfig = (await (await cache.match(`${base}/config.json`))!.json()) as CohereModelConfig;
  const bundle = modelConfig.onnx_bundle;
  const files = Object.entries(requiredBundleFiles(bundle));
  const total = files.reduce((sum, [, entry]) => sum + entry.asset_bytes, 0);
  let loaded = 0;

  for (const [name, entry] of files) {
    const key = `${base}/${name}`;
    if (await cache.match(key)) {
      loaded += entry.asset_bytes;
      continue;
    }
    const response = await fetchOk(`${base}/${entry.asset}`);
    let fileLoaded = 0;
    let lastReport = 0;
    const counted = response.body!.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        fileLoaded += chunk.length;
        const now = performance.now();
        if (now - lastReport > 200) {
          lastReport = now;
          post({
            status: 'progress',
            data: `正在下载 ${name}`,
            file: name,
            progress: Math.min(99, Math.round(((loaded + fileLoaded) / total) * 100)),
            total,
          }, purpose);
        }
        controller.enqueue(chunk);
      },
    }));
    const data = await restoreBundleFile(counted, entry, bundle.storage_block_bytes);
    await cache.put(key, new Response(data as Uint8Array<ArrayBuffer>));
    loaded += entry.asset_bytes;
  }

  await cache.put(completeKey, new Response('ok'));
  return cache;
}

async function readBytes(cache: Cache, url: string): Promise<Uint8Array> {
  const response = await cache.match(url);
  if (!response) throw new Error(`模型缓存缺少文件: ${url}`);
  return new Uint8Array(await response.arrayBuffer());
}

async function readJson<T>(cache: Cache, url: string): Promise<T> {
  return JSON.parse(new TextDecoder().decode(await readBytes(cache, url))) as T;
}

async function createSession(
  cache: Cache,
  base: string,
  file: string,
  externalData: boolean,
  providers: string[],
): Promise<OrtSessionLike> {
  const model = await readBytes(cache, `${base}/${file}`);
  const dataPath = file.replace(/[^/]+$/, 'model.onnx.data');
  const options: ort.InferenceSession.SessionOptions = {
    executionProviders: providers,
    graphOptimizationLevel: 'all',
    externalData: externalData
      ? [{ path: 'model.onnx.data', data: await readBytes(cache, `${base}/${dataPath}`) }]
      : undefined,
  };
  try {
    return await ort.InferenceSession.create(model, options);
  } catch (error) {
    if (!providers.includes('webgpu')) throw error;
    console.warn(`[Cohere] WebGPU 创建 ${file} 失败，回退 WASM:`, error);
    return ort.InferenceSession.create(model, { ...options, executionProviders: ['wasm'] });
  }
}

async function loadRuntime(config: TransformersASREngineConfig, purpose: ASRProgressPurpose): Promise<CohereRuntime> {
  const key = `${config.modelId}@${config.revision ?? 'main'}/${config.device}`;
  if (runtime && runtimeKey === key) return runtime;
  runtime = null;

  const cache = await ensureFiles(config, purpose);
  post({ status: 'loading', data: '正在初始化模型...', progress: 99 }, purpose);

  const base = repoUrl(config);
  const modelConfig = await readJson<CohereModelConfig>(cache, `${base}/config.json`);
  const processor = await readJson<Record<string, number>>(cache, `${base}/processor_config.json`);
  // decoder 逐 token 运行，留在 WASM 上避免每步在 GPU 与 CPU 之间拷贝 KV 缓存
  const gpu = config.device === 'webgpu' ? ['webgpu', 'wasm'] : ['wasm'];
  const sessions = {
    encoder: await createSession(cache, base, 'encoder/model_with_timestamps.onnx', true, gpu),
    cacheInit: await createSession(cache, base, 'cache_init/model.onnx', true, gpu),
    decoder: await createSession(cache, base, 'decoder/model.onnx', true, ['wasm']),
    alignment: await createSession(cache, base, 'alignment/model.onnx', false, gpu),
  };
  const tables = await readBytes(cache, `${base}/frontend.f32`);
  const bundle = modelConfig.onnx_bundle;

  runtime = {
    config: modelConfig,
    sessions,
    tables: new Float32Array(tables.buffer, tables.byteOffset, tables.byteLength / 4),
    tokenizers: createCohereTokenizers(
      await readJson(cache, `${base}/tokenizer.json`),
      await readJson(cache, `${base}/tokenizer_config.json`),
      await readJson(cache, `${base}/alignment_tokenizer/tokenizer.json`),
    ),
    tensor: (type, data, dims) => new ort.Tensor(type, data, dims),
    settings: {
      subsamplingFactor: processor.subsampling_factor,
      windowFrames: processor.word_boundary_window_frames,
      penalty: processor.word_boundary_penalty,
      minDurationFrames: processor.word_boundary_min_duration_frames,
      frameSeconds: bundle.hop_size / bundle.sample_rate,
    },
  };
  runtimeKey = key;
  return runtime;
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

async function download({ config }: { config: TransformersASREngineConfig }) {
  post({ status: 'loading', data: '正在下载模型 (Cohere Transcribe)...', progress: 0 }, 'download');
  try {
    await ensureFiles(config, 'download');
    post({ status: 'downloaded', data: '模型下载完成', progress: 100 }, 'download');
  } catch (error) {
    console.error('[Cohere] 模型下载失败:', error);
    post({ status: 'error', error: errorMessage(error, '模型下载失败') }, 'download');
  }
}

let activeConfig: TransformersASREngineConfig | null = null;

async function load({ config }: { config: TransformersASREngineConfig }) {
  activeConfig = config;
  post({ status: 'loading', data: `正在加载模型 (cohere / ${config.device})...`, progress: 0 }, 'load');
  try {
    await loadRuntime(config, 'load');
    post({ status: 'loaded' }, 'load');
  } catch (error) {
    console.error('[Cohere] 模型加载失败:', error);
    post({ status: 'error', error: errorMessage(error, '模型加载失败') }, 'load');
  }
}

async function run({ audio, language }: { audio: Float32Array; language: string }) {
  try {
    if (!activeConfig) throw new Error('模型配置缺失，请先加载模型');
    const model = await loadRuntime(activeConfig, 'transcribe');
    const resolvedLanguage = resolveCohereLanguage(model, language);
    const start = performance.now();
    post({ status: 'running', data: '正在进行语音识别 (cohere)...', progress: 0 }, 'transcribe');

    const result = await transcribeCohere(model, audio, {
      language: resolvedLanguage,
      onProgress: (done, total) => post({
        status: 'running',
        data: `正在进行语音识别 (cohere) ${done}/${total}`,
        progress: Math.round((done / total) * 100),
      }, 'transcribe'),
    });
    if (result.warnings.length) console.warn('[Cohere] 词级对齐警告:', result.warnings);

    const wordChunks: SubtitleChunk[] = result.words.map((word, index) => ({
      id: `word-${index}`,
      text: word.text,
      timestamp: [word.start, Math.max(word.start, word.end)],
      selected: false,
    }));
    const transcript: SubtitleTranscript = {
      text: result.text,
      // 句子由 normalizeAsrTranscript 按字词停顿与标点分组生成
      chunks: [],
      wordChunks,
      language: resolvedLanguage === 'auto' ? language : resolvedLanguage,
      duration: audio.length / model.config.onnx_bundle.sample_rate,
    };
    logAsrModelOutput(transcript, { source: 'cohere-worker', stage: '转写结果' });
    post({ status: 'complete', result: transcript, time: performance.now() - start }, 'transcribe');
  } catch (error) {
    console.error('[Cohere] 识别失败:', error);
    post({ status: 'error', error: errorMessage(error, 'ASR 识别失败') }, 'transcribe');
  }
}

self.addEventListener('message', async (event) => {
  const { type, data } = event.data;
  switch (type) {
    case 'download':
      await download(data);
      break;
    case 'load':
      await load(data);
      break;
    case 'run':
      await run(data);
      break;
    default:
      self.postMessage({ status: 'error', error: `未知的消息类型: ${type}` } satisfies ASRProgress);
  }
});
