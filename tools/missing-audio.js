// Lists reply clips that are missing or out of date (reply text changed since the clip was made), per voice.
// Usage: npm run audio:missing
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { clipTexts } from '../src/live-data.js';

const root = new URL('../', import.meta.url);
const readJson = path => JSON.parse(readFileSync(new URL(path, root), 'utf8'));
const clips = clipTexts(readJson('intents.json'));
const { options } = readJson('voices.json');
const hash = text => createHash('sha1').update(text, 'utf8').digest('hex');

let problems = 0;
for (const voice of options.filter(option => option.engine !== 'device')) {
  const manifestPath = `audio/${voice.id}/manifest.json`;
  const manifest = existsSync(new URL(manifestPath, root)) ? readJson(manifestPath) : {};
  for (const [id, text] of Object.entries(clips)) {
    const exists = existsSync(new URL(`audio/${voice.id}/${id}.mp3`, root));
    const state = !exists ? 'missing' : manifest[id] !== hash(text) ? 'outdated' : null;
    if (state) { problems += 1; console.log(`${state}\taudio/${voice.id}/${id}.mp3`); }
  }
}
console.log(problems ? `\n${problems} clips to generate: see tools/generate_voices.py` : 'Every voice has every clip.');
