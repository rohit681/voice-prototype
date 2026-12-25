// Speech worker. Silero VAD finds speech in the microphone stream and Moonshine Tiny turns each
// sentence into text. Both run in sherpa-onnx (WebAssembly), off the main thread.
//
// In:  load | audio {samples} | reset {epoch} | file {id, samples} | dispose
// Out: progress {loaded, total} | ready {ms} | speech {active, epoch} | heard {text, ms, seconds, epoch}
//      fileDone {id, text, ms, seconds} | fileFailed {id, message} | fatal {message}
'use strict';

const LIB_URL = new URL('../lib/', self.location.href).href;
const MODELS_URL = new URL('../models/', self.location.href).href;
importScripts(`${LIB_URL}sherpa-onnx-wasm-web.js`, `${LIB_URL}sherpa-onnx-vad.js`, `${LIB_URL}sherpa-onnx-asr.js`);

const SAMPLE_RATE = 16000;
const VAD_WINDOW = 512;
const LEAD_IN = 0.3 * SAMPLE_RATE;       // audio kept from before detected speech, so the first word isn't clipped
// A sentence ends only after this much silence. Shorter pauses (thinking, taking a breath) join the
// speech before and after them into one sentence, instead of answering the first half. The VAD reports
// new speech about minSpeechDuration after it starts, so pauses up to ~0.9 s are joined.
const END_OF_TURN = 1.2 * SAMPLE_RATE;
const MAX_TURN = 20 * SAMPLE_RATE;       // a sentence longer than this is sent as it is
const HISTORY = MAX_TURN + END_OF_TURN + LEAD_IN + 2 * SAMPLE_RATE;
const PROGRESS_STEP = 512 * 1024;        // bytes between progress messages
const MODEL_FILES = ['silero_vad.onnx', 'encoder_model.ort', 'decoder_model_merged.ort', 'tokens.txt'];

const VAD_CONFIG = {
  sileroVad: { model: '/silero_vad.onnx', threshold: 0.5, minSilenceDuration: 0.5, minSpeechDuration: 0.2, maxSpeechDuration: 20, windowSize: VAD_WINDOW },
  sampleRate: SAMPLE_RATE, numThreads: 1, provider: 'cpu', debug: 0, bufferSizeInSeconds: 30,
};
const RECOGNIZER_CONFIG = {
  modelConfig: {
    moonshine: { encoder: '/encoder_model.ort', mergedDecoder: '/decoder_model_merged.ort' },
    tokens: '/tokens.txt', numThreads: 1, provider: 'cpu', debug: 0,
  },
};

/** Fixed-size ring of the most recent samples, addressed by absolute sample index. No allocation per push. */
class SampleHistory {
  #buffer;
  #total = 0;
  constructor(capacity) { this.#buffer = new Float32Array(capacity); }
  get end() { return this.#total; }
  get start() { return Math.max(0, this.#total - this.#buffer.length); }
  at(index) { return this.#buffer[index % this.#buffer.length]; }

  push(samples) {
    const capacity = this.#buffer.length, at = this.#total % capacity, first = Math.min(samples.length, capacity - at);
    this.#buffer.set(samples.subarray(0, first), at);
    if (first < samples.length) this.#buffer.set(samples.subarray(first), 0);
    this.#total += samples.length;
  }

  /** Copies samples [from, to) into out at offset. The range must be inside start..end. */
  copy(from, to, out, offset) {
    for (let i = from; i < to; i++) out[offset + i - from] = this.at(i);
  }

  reset() { this.#total = 0; }
}

/** Cuts a stream of any-size chunks into fixed-size windows, reusing one buffer. */
class Framer {
  #frame;
  #filled = 0;
  constructor(size) { this.#frame = new Float32Array(size); }

  /** onFrame receives a reused buffer: copy it if you keep it. */
  push(samples, onFrame) {
    let read = 0;
    while (read < samples.length) {
      const take = Math.min(this.#frame.length - this.#filled, samples.length - read);
      this.#frame.set(samples.subarray(read, read + take), this.#filled);
      this.#filled += take;
      read += take;
      if (this.#filled === this.#frame.length) { onFrame(this.#frame); this.#filled = 0; }
    }
  }

  reset() { this.#filled = 0; }
}

/**
 * Joins VAD speech segments into whole sentences ("turns") and hands each one over as a single
 * stretch of audio, pauses included, once END_OF_TURN of silence follows it.
 */
class SpeechPipeline {
  #vad;
  #recognizer;
  #framer = new Framer(VAD_WINDOW);
  #history = new SampleHistory(HISTORY);
  #turn = null;        // { start, end, segments } of the sentence in progress
  #consumedUntil = 0;  // end of the last sentence, so lead-in never repeats audio already sent

  static create(module, files) {
    MODEL_FILES.forEach((name, i) => module.FS.writeFile(`/${name}`, files[i]));
    try {
      return new SpeechPipeline(module);
    } finally {
      // The models are loaded into memory now; drop the file copies.
      for (const name of MODEL_FILES) module.FS.unlink(`/${name}`);
    }
  }

  constructor(module) {
    this.#vad = createVad(module, VAD_CONFIG);
    try {
      this.#recognizer = new OfflineRecognizer(RECOGNIZER_CONFIG, module);
    } catch (error) {
      this.#vad.free();
      throw error;
    }
  }

  /** True from the first word until the sentence is handed over, pauses included. */
  get speaking() { return this.#turn !== null || this.#vad.isDetected(); }

  feed(samples, onSentence) {
    this.#framer.push(samples, frame => {
      this.#history.push(frame);
      this.#vad.acceptWaveform(frame);
      this.#collectSegments();
      if (this.#turnIsOver()) this.#finishTurn(onSentence);
    });
  }

  /** End of input: hand over any sentence still in progress. */
  flush(onSentence) {
    this.#vad.flush();
    this.#collectSegments();
    if (this.#turn) this.#finishTurn(onSentence);
  }

  transcribe(samples) {
    const started = performance.now();
    const stream = this.#recognizer.createStream();
    try {
      stream.acceptWaveform(SAMPLE_RATE, samples);
      this.#recognizer.decode(stream);
      const text = this.#recognizer.getResult(stream).text.trim();
      return { text, ms: performance.now() - started, seconds: samples.length / SAMPLE_RATE };
    } finally {
      stream.free();
    }
  }

  reset() {
    this.#vad.reset();
    this.#vad.clear();
    this.#framer.reset();
    this.#history.reset();
    this.#turn = null;
    this.#consumedUntil = 0;
  }

  dispose() {
    this.#recognizer.free();
    this.#vad.free();
  }

  #collectSegments() {
    while (!this.#vad.isEmpty()) {
      const segment = this.#vad.front();
      this.#vad.pop();
      this.#turn ??= { start: segment.start, end: segment.start, segments: [] };
      this.#turn.end = segment.start + segment.samples.length;
      this.#turn.segments.push(segment);
    }
  }

  #turnIsOver() {
    const turn = this.#turn;
    if (!turn) return false;
    if (turn.end - turn.start >= MAX_TURN) return true;
    return !this.#vad.isDetected() && this.#history.end - turn.end >= END_OF_TURN;
  }

  #finishTurn(onSentence) {
    const turn = this.#turn;
    this.#turn = null;
    onSentence(this.#audioOf(turn));
  }

  /** The sentence from our own copy of the stream, with lead-in; the bare segments if that copy has moved on. */
  #audioOf({ start, end, segments }) {
    const history = this.#history;
    const from = Math.max(this.#consumedUntil, start - LEAD_IN, history.start);
    this.#consumedUntil = end;
    const aligned = start >= history.start && start < history.end && history.at(start) === segments[0].samples[0];
    if (!aligned) return concat(segments.map(segment => segment.samples));
    const out = new Float32Array(end - from);
    history.copy(from, end, out, 0);
    return out;
  }
}

function concat(parts) {
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}

/**
 * The real (unpacked) size of the models, from models/manifest.json. Content-Length cannot be used: servers
 * such as GitHub Pages gzip these files, so it gives the compressed size while the body arrives unpacked.
 * Returns 0 (progress shown without a total) when the manifest is unavailable.
 */
async function modelBytes() {
  try {
    const response = await fetch(`${MODELS_URL}manifest.json`);
    if (!response.ok) return 0;
    const sizes = await response.json();
    return MODEL_FILES.reduce((sum, name) => sum + (Number(sizes[name]) || 0), 0);
  } catch {
    return 0;
  }
}

async function downloadModels(onProgress) {
  const [total, ...responses] = await Promise.all([modelBytes(), ...MODEL_FILES.map(async name => {
    const response = await fetch(MODELS_URL + name);
    if (!response.ok) throw new Error(`${name} did not load (HTTP ${response.status})`);
    return response;
  })]);
  let loaded = 0, reported = 0;
  const onBytes = count => {
    loaded += count;
    if (loaded - reported >= PROGRESS_STEP || loaded === total) { reported = loaded; onProgress({ loaded, total: Math.max(total, loaded) }); }
  };
  return Promise.all(responses.map(response => readAll(response, onBytes)));
}

async function readAll(response, onBytes) {
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
    onBytes(value.length);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}

let pipeline = null, loading = null, epoch = 0, reportedSpeaking = false, wasmMemory = null;

/** Bytes held by the speech engine (WebAssembly memory only grows, so this is its high-water mark). */
const memoryBytes = () => wasmMemory?.byteLength ?? 0;

async function load() {
  const started = performance.now();
  const files = await downloadModels(progress => postMessage({ type: 'progress', ...progress }));
  const module = { locateFile: name => LIB_URL + name, print() {}, printErr() {} };
  await Module(module);
  pipeline = SpeechPipeline.create(module, files);
  wasmMemory = { get byteLength() { return module.HEAPU8.buffer.byteLength; } };
  pipeline.transcribe(new Float32Array(SAMPLE_RATE)); // warm-up, so the first real request isn't slower
  postMessage({ type: 'ready', ms: performance.now() - started, memoryBytes: memoryBytes() });
}

function fail(error) {
  postMessage({ type: 'fatal', message: String(error?.message ?? error) });
}

const handlers = {
  load() {
    loading ??= load().catch(fail);
  },

  audio({ samples }) {
    if (!pipeline) return;
    pipeline.feed(samples, sentence => postMessage({ type: 'heard', epoch, memoryBytes: memoryBytes(), ...pipeline.transcribe(sentence) }));
    const speaking = pipeline.speaking;
    if (speaking !== reportedSpeaking) {
      reportedSpeaking = speaking;
      postMessage({ type: 'speech', epoch, active: speaking });
    }
  },

  reset(message) {
    epoch = message.epoch;
    reportedSpeaking = false;
    pipeline?.reset();
  },

  file({ id, samples }) {
    if (!pipeline) return postMessage({ type: 'fileFailed', id, message: 'The speech model is not ready' });
    const sentences = [], keep = sentence => sentences.push(sentence);
    try {
      pipeline.reset();
      pipeline.feed(samples, keep);
      pipeline.feed(new Float32Array(SAMPLE_RATE + END_OF_TURN), keep); // trailing silence closes the last sentence
      pipeline.flush(keep);
      const results = sentences.map(sentence => pipeline.transcribe(sentence));
      postMessage({
        type: 'fileDone', id,
        text: results.map(result => result.text).join(' ').trim(),
        ms: results.reduce((sum, result) => sum + result.ms, 0),
        seconds: samples.length / SAMPLE_RATE,
      });
    } catch (error) {
      postMessage({ type: 'fileFailed', id, message: String(error?.message ?? error) });
    } finally {
      pipeline.reset();
      reportedSpeaking = false;
    }
  },

  dispose() {
    pipeline?.dispose();
    pipeline = null;
    self.close();
  },
};

self.onmessage = ({ data }) => {
  const handle = handlers[data?.type];
  if (!handle) return;
  try {
    handle(data);
  } catch (error) {
    fail(error);
  }
};
