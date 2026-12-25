// Microphone capture. Delivers 16 kHz mono Float32Array chunks and releases every resource
// (tracks, audio graph, worklet, context) on stop, however capture ends.

export const SAMPLE_RATE = 16000;

const CONSTRAINTS = {
  audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
};

export class Microphone {
  #workletUrl;
  #onChunk;
  #onEnded;
  #session = null;
  #starting = false;
  #generation = 0; // bumped by stop(), so a start() still in progress knows it was cancelled

  /**
   * @param {object} options
   * @param {URL} options.workletUrl
   * @param {(samples: Float32Array) => void} options.onChunk
   * @param {() => void} options.onEnded Capture stopped on its own (device unplugged, permission revoked).
   */
  constructor({ workletUrl, onChunk, onEnded }) {
    this.#workletUrl = workletUrl;
    this.#onChunk = onChunk;
    this.#onEnded = onEnded;
  }

  /** @returns {'idle'|'starting'|'live'} */
  get state() {
    if (this.#session) return 'live';
    return this.#starting ? 'starting' : 'idle';
  }

  /** Resolves true when live, false when stop() was called meanwhile. Throws a DOMException on failure. */
  async start() {
    if (this.state !== 'idle') return this.state === 'live';
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new DOMException('The microphone needs localhost or https', 'SecurityError');
    }
    const generation = this.#generation;
    this.#starting = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia(CONSTRAINTS);
      if (generation !== this.#generation) { stopTracks(stream); return false; }
      const session = await this.#connect(stream);
      if (generation !== this.#generation) { session.close(); return false; }
      this.#session = session;
      return true;
    } finally {
      this.#starting = false;
    }
  }

  stop() {
    this.#generation += 1;
    this.#session?.close();
    this.#session = null;
  }

  async #connect(stream) {
    try {
      return await this.#open(stream, { sampleRate: SAMPLE_RATE });
    } catch (error) {
      // Firefox cannot connect a microphone to a context at a different rate: use the native rate.
      if (error?.name !== 'NotSupportedError') { stopTracks(stream); throw error; }
      try { return await this.#open(stream, {}); }
      catch (retryError) { stopTracks(stream); throw retryError; }
    }
  }

  async #open(stream, contextOptions) {
    const context = new AudioContext(contextOptions);
    try {
      await context.audioWorklet.addModule(this.#workletUrl);
      const source = context.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(context, 'recorder', { processorOptions: { targetRate: SAMPLE_RATE } });
      node.port.onmessage = ({ data }) => this.#onChunk(data);
      source.connect(node);
      node.connect(context.destination); // keeps the worklet running; it outputs silence
      await context.resume();

      const listeners = new AbortController();
      for (const track of stream.getAudioTracks()) {
        track.addEventListener('ended', () => { this.stop(); this.#onEnded(); }, { once: true, signal: listeners.signal });
      }
      return {
        close() {
          listeners.abort();
          node.port.onmessage = null;
          node.port.postMessage('stop');
          node.port.close();
          source.disconnect();
          node.disconnect();
          stopTracks(stream);
          context.close().catch(() => {});
        },
      };
    } catch (error) {
      context.close().catch(() => {});
      throw error;
    }
  }
}

function stopTracks(stream) {
  for (const track of stream.getTracks()) track.stop();
}
