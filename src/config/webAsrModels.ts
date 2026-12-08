import type { ModelTimestampDto } from '@/types/model';

// Web 端 ASR 模型清单：Whisper 走 Transformers.js，Cohere 走 onnxruntime-web（cohereAsrWorker.ts）
// 每个 model 的 `id` 是前端引用用的短 id，`modelId` 是 HuggingFace / OSS 的实际仓库 id。
// `modelBaseUrl` 可选：设置后会拦截 huggingface.co 请求并重定向到自建 OSS 镜像
// （见 asrWorker.ts 中的 fetch 重写），加速国内下载。未设置时直接从 HuggingFace 拉取。

export interface WebAsrModelFamily {
  /** 前端分组用的人类可读名称 */
  label: string;
}

export const WEB_MODEL_FAMILY_LABELS: Record<string, string> = {
  whisper: 'Whisper 多语种',
  cohere: 'Cohere Transcribe',
};

export interface WebAsrModel {
  /** 前端引用的短 id */
  id: string;
  /** 下拉显示名称 */
  name: string;
  /** 模型族，用于分组与 worker 内部适配 */
  family: 'whisper' | 'cohere';
  /** HuggingFace / OSS 仓库 id */
  modelId: string;
  /** 固定仓库版本（commit），避免上游更新破坏推理代码 */
  revision?: string;
  /** 自建 OSS 镜像前缀，未设置时直接从 HuggingFace 下载 */
  modelBaseUrl?: string;
  /** 支持的语言列表，['multi'] 表示多语种，['en'] 表示仅英文 */
  languages: string[];
  /** 是否推荐 */
  recommended: boolean;
  /** 是否已通过 smoke test 验证 token/word 级时间戳（用于按字词删除能力提示） */
  tokenTimestampVerified: boolean;
  /** 体积提示文案 */
  sizeHint: string;
  /** 简介 */
  description: string;
}

// OSS 镜像现状（需与 asrWorker dtype 策略保持一致）：
// - whisper-small：已上传 config/tokenizer + encoder_model.onnx(fp32)
//   + decoder_model_merged_{quantized,q4}.onnx；缺 encoder_model_quantized.onnx
// - whisper-tiny / whisper-base：尚未上传完整权重，暂不配置 modelBaseUrl，
//   直接从 HuggingFace 拉取（worker 仍会对已配置镜像做 404→HF 回退）
export const WEB_ASR_MODELS: WebAsrModel[] = [
  {
    id: 'whisper-tiny',
    name: 'Whisper Tiny',
    family: 'whisper',
    modelId: 'onnx-community/whisper-tiny',
    languages: ['multi'],
    recommended: false,
    tokenTimestampVerified: true,
    sizeHint: '~75MB (q8)',
    description: '最轻量的 Whisper，速度最快，精度较低，适合实时预览。',
  },
  {
    id: 'whisper-base',
    name: 'Whisper Base',
    family: 'whisper',
    modelId: 'onnx-community/whisper-base',
    languages: ['multi'],
    recommended: false,
    tokenTimestampVerified: true,
    sizeHint: '~145MB (q8)',
    description: 'Whisper Base，速度与精度的折中。',
  },
  {
    id: 'whisper-small',
    name: 'Whisper Small',
    family: 'whisper',
    modelId: 'onnx-community/whisper-small',
    modelBaseUrl:
      'https://fly-cut.oss-cn-hangzhou.aliyuncs.com/models/onnx-community/whisper-small',
    languages: ['multi'],
    recommended: true,
    tokenTimestampVerified: true,
    // encoder 走 fp32、decoder 走 q8/q4（对齐 OSS 实际文件）
    sizeHint: '~500MB (encoder fp32 + decoder q8/q4)',
    description: '推荐：多语种支持好，浏览器本地可用，WASM/WebGPU 均可。',
  },
  {
    id: 'whisper-large-v3-turbo',
    name: 'Whisper Large v3 Turbo',
    family: 'whisper',
    modelId: 'onnx-community/whisper-large-v3-turbo',
    languages: ['multi'],
    recommended: false,
    tokenTimestampVerified: true,
    sizeHint: '~1.5GB (q8)',
    description:
      'Whisper Large v3 Turbo，Large v3 的推理加速版（解码层更少）。权重直连 HuggingFace（公开仓库），建议 WebGPU + 充足内存。',
  },
  {
    id: 'cohere-transcribe-2-nano',
    name: 'Cohere Transcribe 2 Nano',
    family: 'cohere',
    // CohereLabs/cohere-transcribe-2.0-nano 的社区 ONNX 转换（Apache-2.0），用 onnxruntime-web 推理
    modelId: 'whisperian/cohere-transcribe-2.0-nano-onnx',
    revision: '0f160e8363f4febc59b4d8524a12239995f25b5f',
    languages: ['multi'],
    recommended: false,
    tokenTimestampVerified: true,
    sizeHint: '~340MB（解压后 ~550MB）',
    description:
      'Cohere Transcribe 2 Nano（450M），支持中、英、日、韩、德、西、意、荷、波、葡、越、阿、希腊语，其余语言自动检测；自带字级时间戳。ONNX 为社区转换版本。',
  },
];

export function getWebModelTimestamp(modelId: string): ModelTimestampDto | undefined {
  const model = WEB_ASR_MODELS.find((entry) => entry.id === modelId);
  if (!model) return undefined;
  return {
    level: model.tokenTimestampVerified ? 'token' : 'segment',
    source: model.tokenTimestampVerified ? 'model' : 'vad',
    token_timestamp_verified: model.tokenTimestampVerified,
  };
}

// 默认 Web 模型 id
export const DEFAULT_WEB_MODEL_ID = 'whisper-small';

/** 按 id 查找 Web 模型定义 */
export function getWebAsrModel(id: string): WebAsrModel | undefined {
  return WEB_ASR_MODELS.find((m) => m.id === id);
}

/** 按 HuggingFace modelId 反查（用于从 engine config 反推 family 等信息） */
export function findWebAsrModelByHFModelId(
  hfModelId: string,
): WebAsrModel | undefined {
  return WEB_ASR_MODELS.find((m) => m.modelId === hfModelId);
}