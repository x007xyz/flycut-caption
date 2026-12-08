// Cohere Transcribe 2 Nano 推理流程，对齐模型附带的 transcribe.py：
// 分段 → log-Mel → encoder → cross-attention 缓存 → 贪心解码 → 词级对齐。
// ONNX Runtime 由调用方注入，浏览器 Worker 与 Node 测试共用。

import type { CohereModelConfig, CohereTranscriptMode } from './bundle.ts';
import { computeFeatures, splitAudio } from './features.ts';
import { alignWords, type AlignmentSettings, type CohereTokenizers, type CohereWord } from './words.ts';

export interface OrtTensorLike {
  readonly data: unknown;
  readonly dims: readonly number[];
}

export interface OrtSessionLike {
  readonly inputNames: readonly string[];
  readonly outputNames: readonly string[];
  run(feeds: Record<string, OrtTensorLike>): Promise<Record<string, OrtTensorLike>>;
}

export type TensorFactory = (
  type: 'float32' | 'int64' | 'int32' | 'bool',
  data: Float32Array | BigInt64Array | Int32Array | Uint8Array,
  dims: number[],
) => OrtTensorLike;

export interface CohereRuntime {
  config: CohereModelConfig;
  tables: Float32Array;
  sessions: {
    encoder: OrtSessionLike;
    cacheInit: OrtSessionLike;
    decoder: OrtSessionLike;
    alignment: OrtSessionLike;
  };
  tokenizers: CohereTokenizers;
  tensor: TensorFactory;
  settings: AlignmentSettings;
}

export interface CohereTranscription {
  text: string;
  words: CohereWord[];
  warnings: string[];
}

function canonical(name: string): string {
  return name.replace(/^(input|output)\./, '');
}

async function run(session: OrtSessionLike, values: Record<string, OrtTensorLike>) {
  const feeds: Record<string, OrtTensorLike> = {};
  for (const name of session.inputNames) {
    const value = values[canonical(name)];
    if (!value) throw new Error(`Missing model input: ${name}`);
    feeds[name] = value;
  }
  const outputs = await session.run(feeds);
  const result: Record<string, OrtTensorLike> = {};
  for (const [name, value] of Object.entries(outputs)) result[canonical(name)] = value;
  return result;
}

function argmaxLastRow(logits: OrtTensorLike): number {
  const data = logits.data as Float32Array;
  const vocab = logits.dims[logits.dims.length - 1];
  const start = data.length - vocab;
  let best = start;
  for (let i = start + 1; i < data.length; i++) if (data[i] > data[best]) best = i;
  return best - start;
}

export function resolveCohereLanguage(runtime: CohereRuntime, language: string): string {
  return language in runtime.config.onnx_bundle.prompts ? language : 'auto';
}

async function decode(
  runtime: CohereRuntime,
  cache: Record<string, OrtTensorLike>,
  mask: Int32Array,
  prompt: number[],
): Promise<number[]> {
  const { tensor, config } = runtime;
  const bundle = config.onnx_bundle;
  const { num_hidden_layers: layers, num_key_value_heads: heads, head_dim: headDim } = config.decoder_config;

  const values: Record<string, OrtTensorLike> = { ...cache };
  values.cross_bias = tensor('float32', Float32Array.from(mask, (m) => (m ? 0 : -1e4)), [1, 1, 1, mask.length]);
  for (let layer = 0; layer < layers; layer++) {
    for (const kind of ['key', 'value']) {
      values[`past_key_values.${layer}.decoder.${kind}`] = tensor('float32', new Float32Array(0), [1, heads, 0, headDim]);
    }
  }

  let tokens = prompt;
  let position = 0;
  const generated: number[] = [];
  for (let step = 0; step < bundle.max_length - prompt.length; step++) {
    values.input_ids = tensor('int64', BigInt64Array.from(tokens, BigInt), [1, tokens.length]);
    values.position_ids = tensor(
      'int64',
      BigInt64Array.from(tokens, (_, i) => BigInt(position + i)),
      [1, tokens.length],
    );
    const outputs = await run(runtime.sessions.decoder, values);
    const token = argmaxLastRow(outputs.logits);
    if (token === bundle.eos_token_id) break;
    generated.push(token);
    position += tokens.length;
    tokens = [token];
    for (const [name, value] of Object.entries(outputs)) {
      if (name.startsWith('present.')) values[`past_key_values.${name.slice('present.'.length)}`] = value;
    }
  }
  return generated;
}

async function transcribeChunk(
  runtime: CohereRuntime,
  audio: Float32Array,
  language: string,
  mode: CohereTranscriptMode,
  offset: number,
  leadingSpace: boolean,
) {
  const { tensor, config } = runtime;
  const bundle = config.onnx_bundle;
  const features = computeFeatures(audio, runtime.tables, bundle);
  const bins = bundle.feature_bins;
  const featureMask = new Uint8Array(features.frames);
  featureMask.fill(1, 0, features.validFrames);

  const inputs = {
    input_features: tensor('float32', features.data, [1, features.frames, bins]),
    attention_mask: tensor('bool', featureMask, [1, features.frames]),
  };
  const encoded = await run(runtime.sessions.encoder, inputs);
  const mask = encoded.attention_mask.data as Int32Array;

  // 依次运行：ONNX Runtime 的 WebGPU 后端不允许多个 session 同时推理
  const cache = await run(runtime.sessions.cacheInit, {
    'encoder_outputs.last_hidden_state': encoded.last_hidden_state,
    'encoder_outputs.attention_mask': encoded.attention_mask,
  });
  const alignment = await run(runtime.sessions.alignment, {
    ...inputs,
    timestamp_hidden: encoded.timestamp_hidden,
    boundary_hidden: encoded.boundary_hidden,
  });

  const prompt = bundle.prompts[language][mode];
  const generated = await decode(runtime, cache, mask, prompt);
  const text = runtime.tokenizers.decode(generated);

  const timestamps = alignment.word_timestamp_logits;
  const aligned = alignWords({
    text,
    language,
    timestampLogits: timestamps.data as Float32Array,
    timestampVocab: timestamps.dims[timestamps.dims.length - 1],
    boundaryLogits: alignment.word_boundary_logits.data as Float32Array,
    validFrames: features.validFrames,
    offset,
    leadingSpace,
    tokenizers: runtime.tokenizers,
    settings: runtime.settings,
  });
  return { text, ...aligned };
}

export async function transcribeCohere(
  runtime: CohereRuntime,
  audio: Float32Array,
  options: {
    language: string;
    mode?: CohereTranscriptMode;
    onProgress?: (done: number, total: number) => void;
  },
): Promise<CohereTranscription> {
  const bundle = runtime.config.onnx_bundle;
  const language = resolveCohereLanguage(runtime, options.language);
  const mode = options.mode ?? 'verbatim';
  const ranges = splitAudio(audio, bundle);
  const texts: string[] = [];
  const words: CohereWord[] = [];
  const warnings: string[] = [];

  for (let i = 0; i < ranges.length; i++) {
    const [start, end] = ranges[i];
    if (end - start >= 2 * bundle.hop_size) {
      const result = await transcribeChunk(
        runtime,
        audio.subarray(start, end),
        language,
        mode,
        start / bundle.sample_rate,
        words.length > 0,
      );
      if (result.text) texts.push(result.text);
      words.push(...result.words);
      if (result.warning) warnings.push(`${(start / bundle.sample_rate).toFixed(2)}s: ${result.warning}`);
    }
    options.onProgress?.(i + 1, ranges.length);
  }

  return { text: texts.join(' '), words, warnings };
}
