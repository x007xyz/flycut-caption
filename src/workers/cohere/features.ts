// Cohere Transcribe 的 log-Mel 特征，对齐 transcribe.py 的 features()（torch.stft center=True、常数填充）。

export interface CohereFeatureConfig {
  sample_rate: number;
  feature_bins: number;
  fft_size: number;
  window_size: number;
  hop_size: number;
  dither: number;
  preemphasis: number;
}

export interface CohereFeatures {
  /** [frames, feature_bins]，按帧行优先 */
  data: Float32Array;
  frames: number;
  validFrames: number;
}

const LOG_GUARD = 2 ** -24;

/** 固定种子的高斯噪声，避免数字静音取 log 时数值不稳 */
function gaussian(seed: number): () => number {
  let state = seed >>> 0 || 1;
  const uniform = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) + 1) / 4294967297;
  };
  return () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
}

function createFft(size: number) {
  const levels = Math.log2(size);
  if (!Number.isInteger(levels)) throw new Error('FFT size must be a power of two');
  const reverse = new Uint32Array(size);
  for (let i = 0; i < size; i++) {
    let r = 0;
    for (let b = 0; b < levels; b++) r = (r << 1) | ((i >>> b) & 1);
    reverse[i] = r;
  }
  const cos = new Float64Array(size / 2);
  const sin = new Float64Array(size / 2);
  for (let i = 0; i < size / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / size);
    sin[i] = -Math.sin((2 * Math.PI * i) / size);
  }
  return (re: Float64Array, im: Float64Array) => {
    for (let i = 0; i < size; i++) {
      const j = reverse[i];
      if (j > i) {
        [re[i], re[j]] = [re[j], re[i]];
        [im[i], im[j]] = [im[j], im[i]];
      }
    }
    for (let len = 2; len <= size; len <<= 1) {
      const half = len >> 1;
      const step = size / len;
      for (let start = 0; start < size; start += len) {
        for (let k = 0; k < half; k++) {
          const wr = cos[k * step];
          const wi = sin[k * step];
          const a = start + k;
          const b = a + half;
          const tr = re[b] * wr - im[b] * wi;
          const ti = re[b] * wi + im[b] * wr;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
  };
}

/**
 * @param tables frontend.f32：前 window_size 个是窗函数，其后是 [feature_bins, fft_size/2+1] 的 Mel 滤波器
 */
export function computeFeatures(
  audio: Float32Array,
  tables: Float32Array,
  config: CohereFeatureConfig,
  dither = config.dither,
): CohereFeatures {
  const { fft_size: nFft, hop_size: hop, window_size: windowSize, feature_bins: bins } = config;
  const count = audio.length;
  const validFrames = Math.floor(count / hop);
  if (validFrames < 2) throw new Error('Audio must contain at least two feature frames (20 ms).');

  const spectrumBins = nFft / 2 + 1;
  if (tables.length !== windowSize + bins * spectrumBins) throw new Error('Unexpected frontend table size');

  const pad = nFft / 2;
  const signal = new Float64Array(count + 2 * pad);
  const noise = gaussian(count);
  let previous = 0;
  for (let i = 0; i < count; i++) {
    const value = audio[i] + dither * noise();
    signal[pad + i] = i === 0 ? value : value - config.preemphasis * previous;
    previous = value;
  }

  const window = new Float64Array(nFft);
  const windowOffset = Math.floor((nFft - windowSize) / 2);
  for (let i = 0; i < windowSize; i++) window[windowOffset + i] = tables[i];

  // 只遍历每个 Mel 滤波器的非零区间
  const mel = tables.subarray(windowSize);
  const ranges: Array<[number, number]> = [];
  for (let m = 0; m < bins; m++) {
    let lo = spectrumBins;
    let hi = -1;
    for (let k = 0; k < spectrumBins; k++) {
      if (mel[m * spectrumBins + k] !== 0) {
        lo = Math.min(lo, k);
        hi = k;
      }
    }
    ranges.push([lo, hi]);
  }

  const frames = 1 + Math.floor(count / hop);
  const data = new Float32Array(frames * bins);
  const fft = createFft(nFft);
  const re = new Float64Array(nFft);
  const im = new Float64Array(nFft);
  const power = new Float64Array(spectrumBins);

  for (let t = 0; t < frames; t++) {
    const start = t * hop;
    for (let k = 0; k < nFft; k++) {
      re[k] = signal[start + k] * window[k];
      im[k] = 0;
    }
    fft(re, im);
    for (let k = 0; k < spectrumBins; k++) power[k] = re[k] * re[k] + im[k] * im[k];
    for (let m = 0; m < bins; m++) {
      const [lo, hi] = ranges[m];
      let sum = 0;
      for (let k = lo; k <= hi; k++) sum += mel[m * spectrumBins + k] * power[k];
      data[t * bins + m] = Math.log(sum + LOG_GUARD);
    }
  }

  // 按有效帧做逐维归一化，无效帧置零
  for (let m = 0; m < bins; m++) {
    let mean = 0;
    for (let t = 0; t < validFrames; t++) mean += data[t * bins + m];
    mean /= validFrames;
    let variance = 0;
    for (let t = 0; t < validFrames; t++) variance += (data[t * bins + m] - mean) ** 2;
    const std = Math.sqrt(variance / (validFrames - 1)) + 1e-5;
    for (let t = 0; t < frames; t++) {
      data[t * bins + m] = t < validFrames ? (data[t * bins + m] - mean) / std : 0;
    }
  }

  return { data, frames, validFrames };
}

/** 超过单段上限时，在段尾附近能量最低处切开（对齐 transcribe.py 的 chunks()） */
export function splitAudio(
  audio: Float32Array,
  config: { max_chunk_samples: number; boundary_search_samples: number; energy_window_samples: number },
): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const window = config.energy_window_samples;
  let start = 0;
  while (start < audio.length) {
    let end = Math.min(start + config.max_chunk_samples, audio.length);
    if (end < audio.length) {
      const searchStart = Math.max(start, end - config.boundary_search_samples);
      let best = -1;
      let bestEnergy = Infinity;
      for (let offset = searchStart; offset < end - window; offset += window) {
        let energy = 0;
        for (let i = offset; i < offset + window; i++) energy += audio[i] * audio[i];
        energy /= window;
        if (energy < bestEnergy) {
          bestEnergy = energy;
          best = offset;
        }
      }
      end = best >= 0 ? best : Math.floor((searchStart + end) / 2);
    }
    ranges.push([start, end]);
    start = end;
  }
  return ranges;
}
