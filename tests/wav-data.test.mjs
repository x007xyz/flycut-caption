import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFloat32WavData } from '../src/utils/audioUtils.ts';

function buildWav(samples, { extraChunk = false } = {}) {
  const chunks = [];
  const fmt = new DataView(new ArrayBuffer(24));
  fmt.setUint32(0, 0x666d7420); // 'fmt '
  fmt.setUint32(4, 16, true);
  fmt.setUint16(8, 3, true); // IEEE float
  fmt.setUint16(10, 1, true);
  fmt.setUint32(12, 16000, true);
  fmt.setUint32(16, 64000, true);
  fmt.setUint16(20, 4, true);
  fmt.setUint16(22, 32, true);
  chunks.push(new Uint8Array(fmt.buffer));
  if (extraChunk) {
    const list = new DataView(new ArrayBuffer(11 + 1));
    list.setUint32(0, 0x4c495354); // 'LIST'
    list.setUint32(4, 3, true); // odd size → padded
    chunks.push(new Uint8Array(list.buffer));
  }
  const data = new DataView(new ArrayBuffer(8));
  data.setUint32(0, 0x64617461); // 'data'
  data.setUint32(4, samples.length * 4, true);
  chunks.push(new Uint8Array(data.buffer), new Uint8Array(new Float32Array(samples).buffer));

  const body = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(12 + body);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x52494646); // 'RIFF'
  view.setUint32(4, 4 + body, true);
  view.setUint32(8, 0x57415645); // 'WAVE'
  let offset = 12;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out.buffer;
}

describe('readFloat32WavData', () => {
  it('reads float32 samples from the data chunk', () => {
    const result = readFloat32WavData(buildWav([0.5, -0.25, 1]));
    assert.deepEqual([...result], [0.5, -0.25, 1]);
  });

  it('skips padded non-data chunks', () => {
    const result = readFloat32WavData(buildWav([0.125], { extraChunk: true }));
    assert.deepEqual([...result], [0.125]);
  });

  it('throws when data chunk is missing', () => {
    const wav = new ArrayBuffer(12);
    assert.throws(() => readFloat32WavData(wav), /data/);
  });
});
