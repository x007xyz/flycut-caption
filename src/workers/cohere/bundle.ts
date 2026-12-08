// Cohere Transcribe ONNX 权重包（whisperian/cohere-transcribe-2.0-nano-onnx）的配置与解包。
// 大文件以 byte-shuffle-gzip-v1 存储：每 1MB 块把 float32 的 4 个字节分组排列后再 gzip。

export type CohereTranscriptMode = 'verbatim' | 'clean';

export interface CohereBundleFile {
  bytes: number;
  sha256: string;
  asset: string;
  encoding: 'raw' | 'byte-shuffle-gzip-v1';
  asset_bytes: number;
  asset_sha256: string;
}

export interface CohereBundleConfig {
  sample_rate: number;
  feature_bins: number;
  fft_size: number;
  window_size: number;
  hop_size: number;
  dither: number;
  preemphasis: number;
  max_chunk_samples: number;
  boundary_search_samples: number;
  energy_window_samples: number;
  eos_token_id: number;
  max_length: number;
  prompts: Record<string, Record<CohereTranscriptMode, number[]>>;
  files: Record<string, CohereBundleFile>;
  storage_block_bytes: number;
  word_timestamps?: { files: Record<string, CohereBundleFile> };
}

export interface CohereModelConfig {
  decoder_config: { num_hidden_layers: number; num_key_value_heads: number; head_dim: number };
  onnx_bundle: CohereBundleConfig;
}

/** 识别用到的文件：带时间戳的 encoder 替代纯文本 encoder */
export function requiredBundleFiles(bundle: CohereBundleConfig): Record<string, CohereBundleFile> {
  const files: Record<string, CohereBundleFile> = { ...bundle.files, ...bundle.word_timestamps?.files };
  delete files['encoder/model.onnx'];
  delete files['alignment_tokenizer/tokenizer_config.json'];
  return files;
}

/** 还原一个 byte-shuffle 块：存储时第 b 组是所有 float 的第 b 个字节 */
export function unshuffleBlock(block: Uint8Array): Uint8Array {
  const aligned = block.length - (block.length % 4);
  const n = aligned / 4;
  const out = new Uint8Array(block.length);
  for (let b = 0; b < 4; b++) {
    const base = b * n;
    for (let i = 0; i < n; i++) {
      out[i * 4 + b] = block[base + i];
    }
  }
  out.set(block.subarray(aligned), aligned);
  return out;
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** 从下载流还原文件内容，并校验还原后的大小与 SHA-256 */
export async function restoreBundleFile(
  stream: ReadableStream<Uint8Array>,
  entry: CohereBundleFile,
  blockBytes: number,
): Promise<Uint8Array> {
  const out = new Uint8Array(entry.bytes);
  const source = entry.encoding === 'raw'
    ? stream
    : stream.pipeThrough(new DecompressionStream('gzip') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  if (entry.encoding !== 'raw' && entry.encoding !== 'byte-shuffle-gzip-v1') {
    throw new Error(`Unsupported encoding: ${entry.encoding as string}`);
  }

  const shuffled = entry.encoding === 'byte-shuffle-gzip-v1';
  const block = new Uint8Array(shuffled ? blockBytes : 0);
  let blockFill = 0;
  let written = 0;

  const flush = (count: number) => {
    out.set(unshuffleBlock(block.subarray(0, count)), written);
    written += count;
    blockFill = 0;
  };

  const reader = source.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!shuffled) {
      if (written + value.length > out.length) throw new Error(`Oversized file: ${entry.asset}`);
      out.set(value, written);
      written += value.length;
      continue;
    }
    let offset = 0;
    while (offset < value.length) {
      const target = Math.min(blockBytes, entry.bytes - written);
      if (target <= 0) throw new Error(`Oversized packed file: ${entry.asset}`);
      const take = Math.min(target - blockFill, value.length - offset);
      block.set(value.subarray(offset, offset + take), blockFill);
      blockFill += take;
      offset += take;
      if (blockFill === target) flush(target);
    }
  }

  if (written !== entry.bytes || blockFill !== 0) {
    throw new Error(`Truncated file: ${entry.asset}`);
  }
  if ((await sha256Hex(out)) !== entry.sha256) {
    throw new Error(`Checksum mismatch: ${entry.asset}`);
  }
  return out;
}
