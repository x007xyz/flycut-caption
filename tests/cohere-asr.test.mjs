import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { restoreBundleFile, requiredBundleFiles, sha256Hex, unshuffleBlock } from '../src/workers/cohere/bundle.ts';
import { computeFeatures, splitAudio } from '../src/workers/cohere/features.ts';
import { labelSpans, placeWordBoundaries, isChineseOrJapaneseScript } from '../src/workers/cohere/alignment.ts';
import { alignWords } from '../src/workers/cohere/words.ts';
import { WEB_ASR_MODELS } from '../src/config/webAsrModels.ts';

function shuffle(block) {
  const aligned = block.length - (block.length % 4);
  const n = aligned / 4;
  const out = new Uint8Array(block.length);
  for (let i = 0; i < n; i++) for (let b = 0; b < 4; b++) out[b * n + i] = block[i * 4 + b];
  out.set(block.subarray(aligned), aligned);
  return out;
}

async function gzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function chunked(bytes, size) {
  return new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += size) controller.enqueue(bytes.slice(i, i + size));
      controller.close();
    },
  });
}

describe('cohere bundle', () => {
  it('unshuffles blocks including an unaligned tail', () => {
    const block = Uint8Array.from({ length: 23 }, (_, i) => i * 7);
    assert.deepEqual(unshuffleBlock(shuffle(block)), block);
  });

  it('restores byte-shuffle-gzip files across stream chunk boundaries', async () => {
    const original = Uint8Array.from({ length: 2600 }, (_, i) => (i * 31) % 251);
    const blockBytes = 1024;
    const packed = new Uint8Array(original.length);
    for (let i = 0; i < original.length; i += blockBytes) {
      packed.set(shuffle(original.subarray(i, i + blockBytes)), i);
    }
    const entry = {
      bytes: original.length,
      sha256: await sha256Hex(original),
      asset: 'x.bsgz',
      encoding: 'byte-shuffle-gzip-v1',
      asset_bytes: 0,
      asset_sha256: '',
    };
    const restored = await restoreBundleFile(chunked(await gzip(packed), 97), entry, blockBytes);
    assert.deepEqual(restored, original);

    await assert.rejects(
      restoreBundleFile(chunked(await gzip(packed), 97), { ...entry, sha256: '0'.repeat(64) }, blockBytes),
      /Checksum mismatch/,
    );
  });

  it('uses the timestamp encoder instead of the text-only encoder', () => {
    const file = { bytes: 1, sha256: '', asset: '', encoding: 'raw', asset_bytes: 1, asset_sha256: '' };
    const files = requiredBundleFiles({
      files: { 'encoder/model.onnx': file, 'decoder/model.onnx': file },
      word_timestamps: { files: { 'encoder/model_with_timestamps.onnx': file, 'alignment_tokenizer/tokenizer_config.json': file } },
    });
    assert.deepEqual(Object.keys(files).sort(), ['decoder/model.onnx', 'encoder/model_with_timestamps.onnx']);
  });
});

describe('cohere features', () => {
  const config = { sample_rate: 16000, feature_bins: 128, fft_size: 512, window_size: 400, hop_size: 160, dither: 0, preemphasis: 0.97 };
  const tables = new Float32Array(400 + 128 * 257);
  tables.fill(1, 0, 400);
  for (let m = 0; m < 128; m++) tables[400 + m * 257 + 2 * m] = 1;

  it('produces normalized log-mel frames with padding frames zeroed', () => {
    const audio = Float32Array.from({ length: 16000 }, (_, i) => Math.sin(i / 3) * 0.5 + Math.sin(i / 17) * 0.2);
    const { data, frames, validFrames } = computeFeatures(audio, tables, config);
    assert.equal(frames, 101);
    assert.equal(validFrames, 100);
    let mean = 0;
    for (let t = 0; t < validFrames; t++) mean += data[t * 128 + 5];
    assert.ok(Math.abs(mean / validFrames) < 1e-4);
    assert.ok(data.subarray(100 * 128).every((v) => v === 0));
  });

  it('rejects audio shorter than two frames', () => {
    assert.throws(() => computeFeatures(new Float32Array(100), tables, config), /two feature frames/);
  });

  it('splits long audio at the quietest window near the limit', () => {
    const audio = new Float32Array(1000).fill(0.5);
    audio.fill(0, 700, 720);
    const ranges = splitAudio(audio, { max_chunk_samples: 800, boundary_search_samples: 300, energy_window_samples: 20 });
    assert.deepEqual(ranges, [[0, 700], [700, 1000]]);
    assert.deepEqual(splitAudio(new Float32Array(10), { max_chunk_samples: 800, boundary_search_samples: 300, energy_window_samples: 20 }), [[0, 10]]);
  });
});

describe('cohere alignment', () => {
  it('finds CTC spans for each label', () => {
    // 6 帧，词表 [blank, a, b]：a 在 1-2 帧，b 在 4 帧
    const best = [0, 1, 1, 0, 2, 0];
    const scores = new Float32Array(6 * 3).fill(-10);
    best.forEach((label, t) => { scores[t * 3 + label] = 0; });
    assert.deepEqual(labelSpans(scores, 6, 3, [1, 2], 0, 8), [[8, 24], [32, 40]]);
    assert.equal(labelSpans(scores, 1, 3, [1, 1, 2], 0, 8), null);
  });

  it('places ordered word boundaries near anchors', () => {
    const start = new Float64Array(40).fill(-5);
    const end = new Float64Array(40).fill(-5);
    start[3] = 0; end[12] = 0; start[14] = 0; end[30] = 0;
    const bounds = placeWordBoundaries(start, end, [[4, 11], [15, 29]], 6, 0.05, 6);
    assert.deepEqual(bounds, [[3, 12], [14, 30]]);
  });

  it('detects Chinese/Japanese script', () => {
    assert.equal(isChineseOrJapaneseScript('你好世界 ok'), true);
    assert.equal(isChineseOrJapaneseScript('hello 世界'), false);
  });

  it('keeps byte-fallback characters and punctuation in CJK words', () => {
    const decodeTokens = (tokens) => tokens.map((t) => (t.startsWith('<0x') ? 'X' : t.replace('▁', ''))).join('');
    const tokenizers = {
      decode: () => '',
      tokens: () => ['▁你', '<0xE7>', '<0xBF>', ',', '好'],
      normalize: (text) => text,
      decodeTokens,
      alignmentIds: (word) => (/[\p{L}]/u.test(word) ? [word.length + 1] : []),
      alignmentBlank: 0,
    };
    const frames = 40;
    const { words } = alignWords({
      text: '你XX,好',
      language: 'zh',
      timestampLogits: new Float32Array(Math.ceil(frames / 8) * 8),
      timestampVocab: 8,
      boundaryLogits: new Float32Array(frames * 2),
      validFrames: frames,
      offset: 10,
      leadingSpace: false,
      tokenizers,
      settings: { subsamplingFactor: 8, windowFrames: 48, penalty: 0.05, minDurationFrames: 2, frameSeconds: 0.01 },
    });
    assert.deepEqual(words.map((w) => w.text), ['你', 'XX,', '好']);
    for (let i = 0; i < words.length; i++) {
      assert.ok(words[i].start >= 10 && words[i].end <= 10.4 && words[i].start <= words[i].end);
      if (i) assert.ok(words[i].start >= words[i - 1].end);
    }
  });
});

describe('cohere word spacing', () => {
  it('keeps spaces around embedded Latin words in CJK text', () => {
    const tokenizers = {
      decode: () => '',
      tokens: () => ['▁你', '好', '▁Open', '▁AI', '▁公司'],
      normalize: (text) => text,
      decodeTokens: (tokens) => tokens.join('').replace(/^▁/, '').replaceAll('▁', ' '),
      alignmentIds: () => [1],
      alignmentBlank: 0,
    };
    const frames = 80;
    const { words } = alignWords({
      text: '你好 Open AI 公司',
      language: 'zh',
      timestampLogits: new Float32Array(Math.ceil(frames / 8) * 2),
      timestampVocab: 2,
      boundaryLogits: new Float32Array(frames * 2),
      validFrames: frames,
      offset: 0,
      leadingSpace: true,
      tokenizers,
      settings: { subsamplingFactor: 8, windowFrames: 48, penalty: 0.05, minDurationFrames: 2, frameSeconds: 0.01 },
    });
    assert.deepEqual(words.map((w) => w.text), ['你', '好', ' Open', ' AI', ' 公司']);
  });

  it('moves a standalone space token onto the next word', () => {
    const tokenizers = {
      decode: () => '',
      tokens: () => ['▁你', '好', '▁', '给'],
      normalize: (text) => text,
      decodeTokens: (tokens) => tokens.join('').replace(/^▁/, '').replaceAll('▁', ' '),
      alignmentIds: () => [1],
      alignmentBlank: 0,
    };
    const frames = 80;
    const { words } = alignWords({
      text: '你好 给',
      language: 'zh',
      timestampLogits: new Float32Array(Math.ceil(frames / 8) * 2),
      timestampVocab: 2,
      boundaryLogits: new Float32Array(frames * 2),
      validFrames: frames,
      offset: 0,
      leadingSpace: true,
      tokenizers,
      settings: { subsamplingFactor: 8, windowFrames: 48, penalty: 0.05, minDurationFrames: 2, frameSeconds: 0.01 },
    });
    assert.deepEqual(words.map((w) => w.text), ['你', '好', ' 给']);
  });
});

describe('cohere model registry', () => {
  it('pins the Nano ONNX repository revision', () => {
    const model = WEB_ASR_MODELS.find((m) => m.family === 'cohere');
    assert.equal(model?.modelId, 'whisperian/cohere-transcribe-2.0-nano-onnx');
    assert.match(model?.revision ?? '', /^[0-9a-f]{40}$/);
    assert.equal(model?.tokenTimestampVerified, true);
  });
});
