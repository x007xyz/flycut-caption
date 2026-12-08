import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { validateToolArguments } from '../src/mcp/schemaValidation.ts';

const definitions = JSON.parse(readFileSync(new URL('../src/mcp/toolDefinitions.json', import.meta.url), 'utf8'));
const schemaOf = (name) => definitions.find((d) => d.name === name).inputSchema;

describe('tool definitions', () => {
  it('have unique flycut_ names and object input schemas', () => {
    const names = definitions.map((d) => d.name);
    assert.equal(new Set(names).size, names.length);
    for (const d of definitions) {
      assert.match(d.name, /^flycut_[a-z_]+$/);
      assert.equal(d.inputSchema.type, 'object');
      assert.ok(d.description.length > 0);
    }
  });
});

describe('validateToolArguments', () => {
  it('accepts valid arguments and empty input', () => {
    assert.equal(validateToolArguments(schemaOf('flycut_get_state'), undefined), null);
    assert.equal(validateToolArguments(schemaOf('flycut_export_subtitles'), { format: 'srt', mode: 'Main' }), null);
    assert.equal(validateToolArguments(schemaOf('flycut_update_subtitles'), { updates: [{ id: 'a', text: 'hi' }] }), null);
  });

  it('rejects missing, unknown and mistyped arguments', () => {
    assert.match(validateToolArguments(schemaOf('flycut_export_subtitles'), {}), /format: is required/);
    assert.match(validateToolArguments(schemaOf('flycut_get_state'), { extra: 1 }), /extra: unknown argument/);
    assert.match(validateToolArguments(schemaOf('flycut_export_subtitles'), { format: 'docx' }), /must be one of/);
    assert.match(validateToolArguments(schemaOf('flycut_get_subtitles'), { limit: 1.5 }), /expected integer/);
    assert.match(validateToolArguments(schemaOf('flycut_smart_cut_blank'), { threshold: 0 }), /must be > 0/);
    assert.match(validateToolArguments(schemaOf('flycut_update_subtitles'), { updates: [] }), /at least 1/);
    assert.match(validateToolArguments(schemaOf('flycut_update_subtitles'), { updates: [{ text: 'x' }] }), /updates\[0\]\.id: is required/);
  });
});
