import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);

test('the service worker precaches every source file, so the app opens offline', () => {
  const sw = readFileSync(new URL('sw.js', root), 'utf8');
  const missing = readdirSync(new URL('src/', root)).filter(name => name.endsWith('.js') && !sw.includes(`'src/${name}'`));
  assert.deepEqual(missing, []);
});
