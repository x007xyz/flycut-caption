// 把解码文本切成待对齐的词，并换算成秒级时间戳（对齐 word_timestamps.py 的 WordAligner.align）。
// 与参考实现的差异：连续的字节回退 token 合并成一个词（否则生僻汉字会丢失），
// 无法对齐的标点并入前一个词，保留在字幕文本里。

import { isChineseOrJapaneseScript, labelSpans, logSigmoid, placeWordBoundaries } from './alignment.ts';

export interface CohereTokenizers {
  /** 去掉特殊 token 后解码 */
  decode(ids: number[]): string;
  /** 文本分词器的 token（含 normalizer） */
  tokens(text: string): string[];
  /** 文本分词器的 normalizer */
  normalize(text: string): string;
  /** 文本分词器的 decoder */
  decodeTokens(tokens: string[]): string;
  /** 对齐分词器的 id，不含 blank */
  alignmentIds(word: string): number[];
  alignmentBlank: number;
}

export interface AlignmentSettings {
  subsamplingFactor: number;
  windowFrames: number;
  penalty: number;
  minDurationFrames: number;
  /** 每个特征帧的秒数 */
  frameSeconds: number;
}

export interface CohereWord {
  text: string;
  start: number;
  end: number;
}

const BYTE_TOKEN = /^<0x[0-9A-Fa-f]{2}>$/;

/** 近似 Python str.casefold()：toLowerCase 之外补上常见的 ß、ς */
function caseFold(text: string): string {
  return text.toLowerCase().replace(/ß/g, 'ss').replace(/ς/g, 'σ');
}

function splitPieces(text: string, noSpaces: boolean, tokenizers: CohereTokenizers): string[][] {
  if (!noSpaces) {
    return tokenizers.normalize(text).split(/(?=▁)/u).filter(Boolean).map((piece) => [piece]);
  }
  const groups: string[][] = [];
  for (const token of tokenizers.tokens(text)) {
    const last = groups[groups.length - 1];
    if (BYTE_TOKEN.test(token) && last && BYTE_TOKEN.test(last[last.length - 1])) last.push(token);
    else groups.push([token]);
  }
  return groups;
}

export function alignWords(params: {
  text: string;
  language: string;
  /** [encoderFrames, vocab] */
  timestampLogits: Float32Array;
  timestampVocab: number;
  /** [featureFrames, 2] */
  boundaryLogits: Float32Array;
  validFrames: number;
  offset: number;
  /** 相对整段音频的首词是否需要前导空格 */
  leadingSpace: boolean;
  tokenizers: CohereTokenizers;
  settings: AlignmentSettings;
}): { words: CohereWord[]; warning?: string } {
  const { text, tokenizers, settings, validFrames } = params;
  // 指定的语言与实际说话语言不一致时模型仍按实际语言输出，所以也按文字判断
  const noSpaces = params.language === 'ja' || params.language === 'zh' || isChineseOrJapaneseScript(text);

  const words: Array<{ text: string; count: number }> = [];
  const labels: number[] = [];
  let prefix = '';
  let pendingSpace = false;
  for (const [index, piece] of splitPieces(text, noSpaces, tokenizers).entries()) {
    const word = tokenizers.decodeTokens(piece);
    if (!word.trim()) {
      // 单独的 ▁ token 记为下一个词的前导空格，挂在上一个词末尾会被当成句末
      pendingSpace ||= index > 0;
      continue;
    }
    const ids = tokenizers.alignmentIds(caseFold(word.normalize('NFKC')))
      .filter((id) => id !== tokenizers.alignmentBlank);
    // 中日文按 token 切词，token 自带的 ▁ 表示原文这里有空格（如夹杂的英文单词）；
    // 首个 token 的 ▁ 来自 normalizer 的 Prepend，不算空格
    const spaced = noSpaces ? pendingSpace || (index > 0 && piece[0].startsWith('▁')) : true;
    pendingSpace = false;
    if (ids.length) {
      const separator = spaced && (words.length || params.leadingSpace) ? ' ' : '';
      words.push({ text: separator + prefix + word, count: ids.length });
      labels.push(...ids);
      prefix = '';
    } else if (words.length) {
      words[words.length - 1].text += (spaced ? ' ' : '') + word;
    } else {
      prefix += word;
    }
  }
  if (!words.length) return { words: [] };

  const fallback = (warning: string) => {
    // 无法对齐时按词均分整段时长，保证字幕不丢
    const duration = validFrames * settings.frameSeconds;
    return {
      words: words.map((word, i) => ({
        text: word.text,
        start: params.offset + (duration * i) / words.length,
        end: params.offset + (duration * (i + 1)) / words.length,
      })),
      warning,
    };
  };

  const factor = settings.subsamplingFactor;
  const encoderFrames = Math.ceil(validFrames / factor);
  const spans = labelSpans(
    params.timestampLogits.subarray(0, encoderFrames * params.timestampVocab),
    encoderFrames,
    params.timestampVocab,
    labels,
    tokenizers.alignmentBlank,
    factor,
  );
  if (!spans) return fallback('Too few audio frames to align the decoded words.');

  const anchors: Array<[number, number]> = [];
  let labelIndex = 0;
  for (const word of words) {
    anchors.push([spans[labelIndex][0], spans[labelIndex + word.count - 1][1]]);
    labelIndex += word.count;
  }

  const startScores = new Float64Array(validFrames + 1);
  const endScores = new Float64Array(validFrames + 1);
  for (let t = 0; t < validFrames; t++) {
    startScores[t] = logSigmoid(params.boundaryLogits[t * 2]);
    endScores[t] = logSigmoid(params.boundaryLogits[t * 2 + 1]);
  }
  startScores[validFrames] = startScores[validFrames - 1];
  endScores[validFrames] = endScores[validFrames - 1];

  let bounds = placeWordBoundaries(
    startScores,
    endScores,
    anchors,
    settings.windowFrames,
    settings.penalty,
    settings.minDurationFrames,
  );
  let warning: string | undefined;
  if (!bounds) {
    bounds = anchors;
    warning = 'Used CTC times where word boundary refinement could not place all words.';
  }

  const round = (value: number) => Math.round(value * 1e5) / 1e5;
  return {
    words: words.map((word, i) => ({
      text: word.text,
      start: round(params.offset + bounds[i][0] * settings.frameSeconds),
      end: round(params.offset + Math.min(bounds[i][1], validFrames) * settings.frameSeconds),
    })),
    warning,
  };
}
