// "Test recordings" tab: runs audio files through the same speech engine and intent matcher,
// and scores them when the file name says which intent was expected.

import { SAMPLE_RATE } from './microphone.js';

/** "refund_status__priya1.wav" -> "refund_status"; no prefix -> "" (not scored). */
export function expectedIntent(fileName) {
  return fileName.match(/^(\w+?)__/)?.[1] ?? '';
}

export function summarize(rows) {
  const scored = rows.filter(row => row.want);
  const correct = scored.filter(row => row.want === row.got).length;
  const times = rows.filter(row => row.got !== 'error').map(row => row.ms).sort((a, b) => a - b);
  const parts = [];
  if (scored.length) parts.push(`${correct} of ${scored.length} intents correct (${Math.round((correct / scored.length) * 100)}%).`);
  if (times.length) parts.push(`Median speech to text time: ${times[times.length >> 1]} ms.`);
  return parts.join(' ') || 'No file could be read.';
}

export function toCsv(rows) {
  const quote = value => `"${String(value).replace(/"/g, '""')}"`;
  const lines = rows.map(row => [row.file, row.want, row.heard, row.got, row.ms].map(quote).join(','));
  return ['file,expected,heard,intent,ms', ...lines].join('\n');
}

async function decodeMono(file) {
  // decodeAudioData resamples to the context rate, so the result is already 16 kHz.
  const buffer = await new OfflineAudioContext(1, 1, SAMPLE_RATE).decodeAudioData(await file.arrayBuffer());
  const mono = new Float32Array(buffer.length), channels = buffer.numberOfChannels;
  for (let c = 0; c < channels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < data.length; i++) mono[i] += data[i] / channels;
  }
  return mono;
}

export class RecordingTests {
  #el;
  #speech;
  #matcher;
  #rows = [];
  #running = false;
  #ready = false;
  #copyTimer = 0;

  /**
   * @param {HTMLElement} root The tests section.
   * @param {object} deps
   * @param {import('./speech-engine.js').SpeechEngine} deps.speech
   * @param {import('./engine.js').IntentMatcher} deps.matcher
   */
  constructor(root, { speech, matcher }) {
    const pick = selector => root.querySelector(selector);
    this.#el = { files: pick('#files'), choose: pick('#pick'), copy: pick('#copy'), summary: pick('#summary'), table: pick('#results') };
    this.#speech = speech;
    this.#matcher = matcher;
    this.#el.choose.addEventListener('click', () => this.#el.files.click());
    this.#el.files.addEventListener('change', () => this.#runSelected());
    this.#el.copy.addEventListener('click', () => this.#copy());
  }

  /** Call once the speech model is loaded. */
  enable() {
    this.#ready = true;
    this.#el.choose.disabled = false;
  }

  async #runSelected() {
    const files = [...this.#el.files.files];
    this.#el.files.value = '';
    if (!files.length || this.#running || !this.#ready) return;

    this.#running = true;
    this.#rows = [];
    this.#el.choose.disabled = true;
    this.#el.copy.hidden = true;
    this.#el.table.hidden = false;
    this.#el.table.tBodies[0].replaceChildren();
    try {
      for (const [index, file] of files.entries()) {
        this.#el.summary.textContent = `Testing ${index + 1} of ${files.length}`;
        const row = await this.#test(file);
        this.#rows.push(row);
        this.#addRow(row);
      }
      this.#el.summary.textContent = summarize(this.#rows);
      this.#el.copy.hidden = false;
    } finally {
      this.#running = false;
      this.#el.choose.disabled = false;
    }
  }

  async #test(file) {
    const want = expectedIntent(file.name);
    try {
      const { text, ms } = await this.#speech.transcribe(await decodeMono(file));
      return { file: file.name, want, heard: text, got: this.#matcher.match(text) ?? 'none', ms: Math.round(ms) };
    } catch (error) {
      console.warn(`Could not test ${file.name}`, error);
      return { file: file.name, want, heard: 'Could not read this file', got: 'error', ms: 0 };
    }
  }

  #addRow(row) {
    const tr = this.#el.table.tBodies[0].insertRow();
    const wrong = row.want && row.want !== row.got;
    const cells = [row.file, row.heard || '(no speech found)', wrong ? `${row.got}, expected ${row.want}` : row.got, `${row.ms} ms`];
    for (const text of cells) tr.insertCell().textContent = text;
    if (wrong) tr.cells[2].className = 'bad';
  }

  async #copy() {
    clearTimeout(this.#copyTimer);
    try {
      await navigator.clipboard.writeText(toCsv(this.#rows));
      this.#el.copy.textContent = 'Copied';
    } catch {
      this.#el.copy.textContent = 'Copy failed';
    }
    this.#copyTimer = setTimeout(() => { this.#el.copy.textContent = 'Copy results as CSV'; }, 1500);
  }
}
