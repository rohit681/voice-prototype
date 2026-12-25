// Short, cheerful sound effects (a sparkle for stars, a ta-da for a level up), synthesised with
// Web Audio. Nothing to download or license, and they work offline.

import { audioOutput } from './audio-output.js';

// Each note: [frequency in Hz, start in s, length in s]
const SOUNDS = {
  sparkle: [[1047, 0, 0.12], [1319, 0.07, 0.12], [1568, 0.14, 0.12], [2093, 0.21, 0.3]],
  tada: [[523, 0, 0.12], [659, 0.1, 0.12], [784, 0.2, 0.45], [1047, 0.2, 0.45]],
  pop: [[660, 0, 0.07], [990, 0.05, 0.12]],
  chime: [[880, 0, 0.5], [1320, 0.03, 0.45]],
  bounce: [[392, 0, 0.1], [523, 0.09, 0.1], [659, 0.18, 0.16]],
};
export const SOUND_NAMES = Object.freeze(Object.keys(SOUNDS));
const VOLUME = 0.18;

export class SoundEffects {
  #enabled = true;

  get enabled() { return this.#enabled; }
  set enabled(value) { this.#enabled = Boolean(value); }

  /** Resolves when the sound has finished or was stopped. Unknown names are ignored. */
  async play(name, signal) {
    const notes = SOUNDS[name];
    if (!this.#enabled || !notes || signal?.aborted) return;
    const context = await audioOutput();
    if (!context || signal?.aborted) return;

    const start = context.currentTime + 0.02;
    const end = Math.max(...notes.map(([, at, length]) => at + length));
    const voices = notes.map(([frequency, at, length]) => this.#note(context, frequency, start + at, length));

    await new Promise(resolve => {
      const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); resolve(); };
      const stop = () => { for (const voice of voices) voice.stop(); finish(); };
      const timer = setTimeout(finish, (end + 0.05) * 1000);
      signal?.addEventListener('abort', stop, { once: true });
    });
  }

  #note(context, frequency, at, length) {
    const oscillator = new OscillatorNode(context, { type: 'triangle', frequency });
    const gain = new GainNode(context, { gain: 0 });
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(VOLUME, at + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, at + length);
    oscillator.connect(gain).connect(context.destination);
    oscillator.addEventListener('ended', () => { oscillator.disconnect(); gain.disconnect(); }, { once: true });
    oscillator.start(at);
    oscillator.stop(at + length + 0.02);
    return { stop: () => { try { oscillator.stop(); } catch { /* already stopped */ } } };
  }
}
