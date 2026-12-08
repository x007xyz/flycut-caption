// Cohere Transcribe 词级时间戳：移植自模型附带的 word_timestamps.py（Apache-2.0，Cohere 与 HuggingFace）。
// 先用 CTC 对齐头得到每个词的大致区间，再用边界头在锚点附近动态规划细化起止帧。

const UNREACHABLE = -1e18;

/**
 * CTC 维特比对齐，返回每个 label 的 [起始帧, 结束帧)（特征帧单位）。
 * @param scores [frames, vocab] 行优先
 */
export function labelSpans(
  scores: Float32Array,
  frames: number,
  vocab: number,
  labels: number[],
  blank: number,
  subsampling: number,
): Array<[number, number]> | null {
  let repeats = 0;
  for (let i = 1; i < labels.length; i++) if (labels[i] === labels[i - 1]) repeats++;
  const needed = labels.length + repeats;
  const split = [1, 2].find((parts) => frames * parts >= needed);
  if (split === undefined) return null;

  const stateCount = 2 * labels.length + 1;
  const states = new Int32Array(stateCount).fill(blank);
  for (let i = 0; i < labels.length; i++) states[2 * i + 1] = labels[i];
  const skip = new Uint8Array(stateCount);
  for (let s = 2; s < stateCount; s++) {
    skip[s] = states[s] !== blank && states[s] !== states[s - 2] ? 1 : 0;
  }

  const total = frames * split;
  let previous = new Float64Array(stateCount).fill(-Infinity);
  previous[0] = scores[states[0]];
  previous[1] = scores[states[1]];
  let current = new Float64Array(stateCount);
  const back = new Uint8Array(total * stateCount);

  for (let t = 1; t < total; t++) {
    const row = Math.floor(t / split) * vocab;
    for (let s = 0; s < stateCount; s++) {
      const stay = previous[s];
      const advance = s >= 1 ? previous[s - 1] : -Infinity;
      const jump = s >= 2 && skip[s] ? previous[s - 2] : -Infinity;
      let choice = 0;
      let best = stay;
      if (!(stay >= advance && stay >= jump)) {
        choice = advance >= jump ? 1 : 2;
        best = choice === 1 ? advance : jump;
      }
      back[t * stateCount + s] = choice;
      current[s] = best + scores[row + states[s]];
    }
    [previous, current] = [current, previous];
  }

  let state = stateCount - 2 + (previous[stateCount - 1] > previous[stateCount - 2] ? 1 : 0);
  const path = new Int32Array(total);
  for (let t = total - 1; t >= 0; t--) {
    path[t] = state;
    state -= back[t * stateCount + state];
  }

  const hop = Math.floor(subsampling / split);
  const searchsorted = (value: number, right: boolean) => {
    let lo = 0;
    let hi = path.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (right ? path[mid] <= value : path[mid] < value) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  return labels.map((_, i) => {
    const index = 2 * i + 1;
    return [searchsorted(index, false) * hop, searchsorted(index, true) * hop];
  });
}

/**
 * 在锚点 ±window 帧内放置每个词的起止，满足 start_1 < end_1 <= start_2 < ...，
 * 每词至少 minDuration 帧；最大化边界得分减去偏离锚点的惩罚。无解返回 null。
 */
export function placeWordBoundaries(
  startScores: Float64Array,
  endScores: Float64Array,
  anchors: Array<[number, number]>,
  window: number,
  penalty: number,
  minDuration: number,
): Array<[number, number]> | null {
  if (!anchors.length) return [];
  const positions = startScores.length;
  let previousStart = 0;
  let previousValues: Float64Array | null = null;
  let previousBest = new Float64Array(0);
  let previousBestIndex = new Int32Array(0);
  const backpointers: Array<{ start: number; index: Int32Array } | null> = [];

  for (let boundary = 0; boundary < 2 * anchors.length; boundary++) {
    const anchor = anchors[boundary >> 1][boundary & 1];
    const low = Math.max(0, Math.floor(anchor - window));
    const high = Math.min(positions - 1, Math.ceil(anchor + window));
    if (low > high) return null;
    const length = high - low + 1;
    const source = boundary % 2 === 0 ? startScores : endScores;
    const values = new Float64Array(length);
    for (let i = 0; i < length; i++) {
      values[i] = source[low + i] - penalty * Math.abs(low + i - anchor);
    }

    if (!previousValues) {
      backpointers.push(null);
    } else {
      // 结束至少在起始后 minDuration 帧，起始不早于上一个词的结束
      const gap = boundary % 2 === 1 ? minDuration : 0;
      const index = new Int32Array(length);
      for (let i = 0; i < length; i++) {
        const latest = Math.min(low + i - gap, previousStart + previousValues.length - 1) - previousStart;
        const best = latest >= 0 ? previousBest[latest] : UNREACHABLE;
        values[i] = best > UNREACHABLE / 2 ? values[i] + best : UNREACHABLE;
        index[i] = latest >= 0 ? previousBestIndex[latest] : 0;
      }
      backpointers.push({ start: previousStart, index });
    }

    let max = -Infinity;
    for (const value of values) max = Math.max(max, value);
    if (max < UNREACHABLE / 2) return null;

    previousStart = low;
    previousValues = values;
    previousBest = new Float64Array(length);
    previousBestIndex = new Int32Array(length);
    let runningIndex = 0;
    for (let i = 0; i < length; i++) {
      previousBest[i] = i === 0 ? values[0] : Math.max(previousBest[i - 1], values[i]);
      // 同为最大值时取最靠后的位置
      if (values[i] >= previousBest[i]) runningIndex = i;
      previousBestIndex[i] = runningIndex;
    }
  }

  let argmax = 0;
  for (let i = 1; i < previousValues!.length; i++) if (previousValues![i] > previousValues![argmax]) argmax = i;
  let position = previousStart + argmax;
  const path = [position];
  let windowStart = previousStart;
  for (let boundary = 2 * anchors.length - 1; boundary > 0; boundary--) {
    const { start, index } = backpointers[boundary]!;
    position = start + index[position - windowStart];
    windowStart = start;
    path.push(position);
  }
  path.reverse();
  return anchors.map((_, word) => [path[2 * word], path[2 * word + 1]]);
}

function isChineseOrJapaneseChar(codepoint: number): boolean {
  return (
    (codepoint >= 0x4e00 && codepoint <= 0x9fff)
    || (codepoint >= 0x3400 && codepoint <= 0x4dbf)
    || (codepoint >= 0x20000 && codepoint <= 0x2a6df)
    || (codepoint >= 0x2a700 && codepoint <= 0x2b73f)
    || (codepoint >= 0x2b740 && codepoint <= 0x2b81f)
    || (codepoint >= 0x2b820 && codepoint <= 0x2ceaf)
    || (codepoint >= 0xf900 && codepoint <= 0xfaff)
    || (codepoint >= 0x2f800 && codepoint <= 0x2fa1f)
    || (codepoint >= 0x3040 && codepoint <= 0x30ff)
    || (codepoint >= 0x31f0 && codepoint <= 0x31ff)
    || (codepoint >= 0xff66 && codepoint <= 0xff9f)
  );
}

/** 自动检测语言时，按字母中汉字/假名占多数粗略判断为中文或日文（不以空格分词） */
export function isChineseOrJapaneseScript(text: string): boolean {
  let letters = 0;
  let cjk = 0;
  for (const char of text) {
    if (!/\p{L}/u.test(char)) continue;
    letters++;
    if (isChineseOrJapaneseChar(char.codePointAt(0)!)) cjk++;
  }
  return 2 * cjk > letters;
}

export function logSigmoid(x: number): number {
  return x >= 0 ? -Math.log1p(Math.exp(-x)) : x - Math.log1p(Math.exp(x));
}
