import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyBlankChunksPure,
  calculateBlankSegments,
  computeSmartCutBlank,
} from './lib/smartCutBlank.mjs';

describe('smart cut blank — unit', () => {
  it('detects leading, between, and trailing blank segments', () => {
    const chunks = [
      { id: 'a', timestamp: [2, 4], deleted: false },
      { id: 'b', timestamp: [7, 9], deleted: false },
    ];

    const segments = calculateBlankSegments(chunks, 1.5, 12);
    assert.deepEqual(segments, [
      { start: 0, end: 2 },
      { start: 4, end: 7 },
      { start: 9, end: 12 },
    ]);
  });

  it('ignores deleted chunks and gaps below threshold', () => {
    const chunks = [
      { id: 'a', timestamp: [0, 2], deleted: false },
      { id: 'deleted', timestamp: [2.2, 2.8], deleted: true },
      { id: 'b', timestamp: [3, 5], deleted: false },
    ];

    const segments = calculateBlankSegments(chunks, 1.1, 8);
    assert.deepEqual(segments, [
      { start: 5, end: 8 },
    ]);
  });

  it('returns empty result when no qualifying blanks exist', () => {
    const chunks = [
      { id: 'a', timestamp: [0, 2], deleted: false },
      { id: 'b', timestamp: [2.2, 4], deleted: false },
    ];
    const result = computeSmartCutBlank(chunks, 1.0, 4.5);
    assert.equal(result.segments.length, 0);
    assert.equal(result.totalBlankSeconds, 0);
  });

  it('inserts deleted blank spacer chunks without duplicates', () => {
    const chunks = [
      { id: 'a', text: 'hello', timestamp: [0, 2], deleted: false },
      { id: 'b', text: 'world', timestamp: [5, 7], deleted: false },
    ];
    const segments = [{ start: 2, end: 5 }];

    const firstPass = applyBlankChunksPure(chunks, segments);
    assert.equal(firstPass.length, 3);
    const blank = firstPass.find((chunk) => chunk.isBlankSpacer);
    assert.ok(blank);
    assert.equal(blank.deleted, true);
    assert.deepEqual(blank.timestamp, [2, 5]);

    const secondPass = applyBlankChunksPure(firstPass, segments);
    assert.equal(secondPass.length, 3);
  });
});
