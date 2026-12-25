import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';

const root = new URL('../', import.meta.url);

test('the service worker precaches every source file, so the app opens offline', () => {
  const sw = readFileSync(new URL('sw.js', root), 'utf8');
  const missing = readdirSync(new URL('src/', root)).filter(name => name.endsWith('.js') && !sw.includes(`'src/${name}'`));
  assert.deepEqual(missing, []);
});

test('models/manifest.json lists the real size of every model file (used for the download progress)', () => {
  const manifest = JSON.parse(readFileSync(new URL('models/manifest.json', root), 'utf8'));
  const worker = readFileSync(new URL('src/speech-worker.js', root), 'utf8');
  for (const [name, bytes] of Object.entries(manifest)) {
    assert.equal(statSync(new URL(`models/${name}`, root)).size, bytes, `${name} size`);
    assert.ok(worker.includes(`'${name}'`), `${name} is loaded by the worker`);
  }
});

test('the speech engine starts with 64 MB of memory, not the npm build\'s 512 MB (see tools/wasm-memory.js)', async () => {
  const { initialMemoryMB } = await import('../tools/wasm-memory.js');
  assert.equal(initialMemoryMB(), 64);
});
