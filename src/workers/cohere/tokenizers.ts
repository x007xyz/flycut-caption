import { PreTrainedTokenizer } from '@huggingface/transformers';
import type { CohereTokenizers } from './words.ts';

type NormalizerJson = { type: string; normalizers?: NormalizerJson[] };
type TokenizerJson = { normalizer?: NormalizerJson | null } & Record<string, unknown>;

interface TokenizerInternals {
  normalizer: ((text: string) => string) | null;
  decoder: { decode(tokens: string[]): string };
  model: { tokens_to_ids: Map<string, number> };
}

// 对齐分词器的 normalizer 用了 Rust regex 的字符集交集语法，transformers.js 无法解析；
// 这里用 JS 的 v 标志正则实现前几步，从 Precompiled 开始的其余步骤交给 transformers.js。
// eslint-disable-next-line no-control-regex -- 与分词器的 [\s\x1C-\x1F]+ 规则一致
const WHITESPACE = /[\s\x1C-\x1F]+/gu;
const ARABIC_DECIMAL = /(?<=[\p{Nd}\p{No}])\u066B(?=[\p{Nd}\p{No}])/gu;
const PUNCTUATION = new RegExp(String.raw`[[\p{C}\p{P}\p{S}]--[.]]|\.(?![\p{Nd}\p{No}])|(?<![\p{Nd}\p{No}])\.`, 'gv');

function normalizeForAlignment(text: string): string {
  return text.replace(WHITESPACE, ' ').replace(ARABIC_DECIMAL, '.').replace(PUNCTUATION, '').trim();
}

export function createCohereTokenizers(
  textJson: TokenizerJson,
  textConfig: Record<string, unknown>,
  alignmentJson: TokenizerJson,
): CohereTokenizers {
  const text = new PreTrainedTokenizer(textJson, textConfig);
  const internals = text as unknown as TokenizerInternals;

  const normalizers = alignmentJson.normalizer?.normalizers ?? [];
  const tail = normalizers.slice(normalizers.findIndex((n) => n.type === 'Precompiled'));
  if (tail.length === normalizers.length + 1) throw new Error('Alignment tokenizer has no Precompiled normalizer');
  const alignment = new PreTrainedTokenizer(
    { ...alignmentJson, normalizer: { type: 'Sequence', normalizers: tail } },
    {},
  );
  const blank = (alignment as unknown as TokenizerInternals).model.tokens_to_ids.get('▁');
  if (blank === undefined) throw new Error('Alignment tokenizer has no blank token');

  return {
    decode: (ids) => text.decode(ids, { skip_special_tokens: true }).trim(),
    tokens: (value) => text.tokenize(value),
    normalize: (value) => (internals.normalizer ? internals.normalizer(value) : value),
    decodeTokens: (tokens) => internals.decoder.decode(tokens),
    alignmentIds: (word) => alignment.encode(normalizeForAlignment(word), { add_special_tokens: false }),
    alignmentBlank: blank,
  };
}
