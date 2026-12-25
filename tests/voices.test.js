import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SOUND_NAMES } from '../src/sounds.js';

const read = path => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));
const voices = read('voices.json');
const { intents } = read('intents.json');
const ENGINES = ['chatterbox', 'kokoro', 'device'];

test('voices.json: unique ids, a valid default, known engines', () => {
  const ids = voices.options.map(voice => voice.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes(voices.default));
  for (const voice of voices.options) {
    assert.ok(ENGINES.includes(voice.engine), `${voice.id}: unknown engine ${voice.engine}`);
    assert.match(voice.id, /^[a-z0-9_]+$/, 'ids are folder names');
    if (voice.engine === 'kokoro') assert.ok(voice.voice, `${voice.id}: needs a kokoro voice`);
  }
});

test('every intent sound exists', () => {
  for (const intent of intents.filter(i => i.sound)) assert.ok(SOUND_NAMES.includes(intent.sound), `${intent.id}: ${intent.sound}`);
});
