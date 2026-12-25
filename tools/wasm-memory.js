// Reads or sets the starting memory of the sherpa-onnx WebAssembly engine.
// The npm build reserves 512 MB at start-up; the models need about 126 MB, and the engine grows its memory
// on demand, so we start it at 64 MB. Usage: node tools/wasm-memory.js [MB]   (no MB: just print it)
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const WASM_PATH = new URL('../lib/sherpa-onnx-wasm-nodejs.wasm', import.meta.url);
const PAGE_BYTES = 64 * 1024;
const MEMORY_SECTION = 5;

function readLeb(bytes, at) {
  let value = 0, shift = 0, i = at;
  for (;;) {
    const byte = bytes[i++];
    value += (byte & 0x7f) * 2 ** shift;
    shift += 7;
    if (byte < 0x80) return { value, start: at, end: i };
  }
}

/** Location and value of the memory's initial page count in a .wasm binary. */
function findInitialPages(bytes) {
  let at = 8; // after the magic number and version
  while (at < bytes.length) {
    const id = bytes[at];
    const size = readLeb(bytes, at + 1);
    if (id === MEMORY_SECTION) {
      const count = readLeb(bytes, size.end);
      return readLeb(bytes, count.end + 1); // skip the limits flag byte
    }
    at = size.end + size.value;
  }
  throw new Error('No memory section found');
}

/** @returns {number} Starting memory in MB. */
export function initialMemoryMB(bytes = readFileSync(WASM_PATH)) {
  return (findInitialPages(bytes).value * PAGE_BYTES) / 2 ** 20;
}

/** Rewrites the initial page count in place, keeping the same encoded length so nothing else moves. */
export function setInitialMemoryMB(bytes, mb) {
  const field = findInitialPages(bytes);
  let pages = (mb * 2 ** 20) / PAGE_BYTES;
  if (!Number.isInteger(pages) || pages < 1) throw new Error(`${mb} MB is not a whole number of 64 KB pages`);
  for (let i = field.start; i < field.end; i++) {
    const last = i === field.end - 1;
    bytes[i] = (pages & 0x7f) | (last ? 0 : 0x80);
    pages = Math.floor(pages / 128);
  }
  if (pages) throw new Error(`${mb} MB does not fit in the existing field`);
  return bytes;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mb = process.argv[2] && Number(process.argv[2]);
  if (mb) writeFileSync(WASM_PATH, setInitialMemoryMB(readFileSync(WASM_PATH), mb));
  console.log(`Engine starting memory: ${initialMemoryMB()} MB`);
}
