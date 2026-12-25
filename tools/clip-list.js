// Prints every clip a voice needs as JSON { clip id: text }. tools/generate_voices.py reads this,
// so the app and the generator share one definition (src/live-data.js).
import { readFileSync } from 'node:fs';
import { clipTexts } from '../src/live-data.js';

const config = JSON.parse(readFileSync(new URL('../intents.json', import.meta.url), 'utf8'));
process.stdout.write(JSON.stringify(clipTexts(config)));
