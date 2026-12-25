// Speaks replies in the chosen voice. A reply is one saved clip, or several played back to back
// (a live reply: "You have" + "42" + "stars"). Clips live in audio/<voice id>/<clip id>.mp3.
// The device voice reads the text instead for the "device" voice, or when any clip is missing, so one
// sentence never mixes two voices. One reply plays at a time, and every reply can be cancelled.

import { audioOutput } from './audio-output.js';

/** @typedef {{ clips: string[]|null, text: string }} Utterance clips null: no recording, use the device voice */
/** @typedef {{ id: string, label: string, engine: string }} Voice One entry of voices.json */

const START_DELAY_S = 0.03;
const JOIN_GAP_S = 0.06; // a breath between stitched clips

// Some browsers never report the end of device speech, so give up after a generous estimate.
const speechTimeoutMs = text => 1500 + text.length * 110;

export class Speaker {
  #audioUrl;
  #lang;
  #voice = null;
  #missing = new Set(); // clip URLs that do not exist, so they are not requested again
  #stopCurrent = null;

  /** @param {{ audioUrl: URL, lang: string }} options audioUrl is the folder holding one folder per voice. */
  constructor({ audioUrl, lang }) {
    this.#audioUrl = audioUrl;
    this.#lang = lang;
  }

  /** @param {Voice} voice */
  setVoice(voice) {
    this.stop();
    this.#voice = voice;
  }

  /**
   * Resolves when the reply has finished, was stopped, or could not be played.
   * @param {Utterance} utterance
   * @param {AbortSignal} [signal]
   */
  async say({ clips, text }, signal) {
    this.stop();
    if (signal?.aborted) return;
    const urls = this.#urlsFor(clips);
    if (urls && !urls.some(url => this.#missing.has(url))) {
      const outcome = await this.#playClips(urls, signal);
      if (outcome !== 'missing') return;
    }
    if (text && !signal?.aborted) await this.#speakText(text, signal);
  }

  stop() { this.#stopCurrent?.(); }

  #urlsFor(clips) {
    if (!clips?.length || !this.#voice || this.#voice.engine === 'device') return null;
    return clips.map(clip => new URL(`${this.#voice.id}/${clip}.mp3`, this.#audioUrl).href);
  }

  /** @returns {Promise<'ended'|'missing'|'blocked'|'stopped'>} */
  async #playClips(urls, signal) {
    const context = await audioOutput();
    if (!context) return 'blocked';
    let buffers;
    try {
      buffers = await Promise.all(urls.map(url => this.#load(url, context, signal)));
    } catch {
      return signal?.aborted ? 'stopped' : 'missing';
    }
    if (signal?.aborted) return 'stopped';

    return new Promise(resolve => {
      const sources = [];
      let at = context.currentTime + START_DELAY_S;
      for (const buffer of buffers) {
        const source = new AudioBufferSourceNode(context, { buffer });
        source.connect(context.destination);
        source.start(at);
        sources.push(source);
        at += buffer.duration + JOIN_GAP_S;
      }

      let settled = false;
      const finish = outcome => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', stop);
        for (const source of sources) { source.onended = null; source.disconnect(); }
        if (this.#stopCurrent === stop) this.#stopCurrent = null;
        resolve(outcome);
      };
      const stop = () => {
        for (const source of sources) { try { source.stop(); } catch { /* not started yet */ } }
        finish('stopped');
      };
      sources.at(-1).onended = () => finish('ended');
      signal?.addEventListener('abort', stop, { once: true });
      this.#stopCurrent = stop;
    });
  }

  async #load(url, context, signal) {
    const response = await fetch(url, { signal });
    if (response.status === 404) this.#markMissing(url);
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    try {
      return await context.decodeAudioData(await response.arrayBuffer());
    } catch (error) {
      if (!signal?.aborted) this.#markMissing(url);
      throw error;
    }
  }

  #markMissing(url) {
    this.#missing.add(url);
    console.warn(`Reply audio ${url} is missing; using the device voice.`);
  }

  #speakText(text, signal) {
    const synth = globalThis.speechSynthesis;
    if (!synth || typeof SpeechSynthesisUtterance !== 'function') return Promise.resolve();
    return new Promise(resolve => {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = this.#lang;
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        signal?.removeEventListener('abort', stop);
        utterance.onend = utterance.onerror = null;
        if (this.#stopCurrent === stop) this.#stopCurrent = null;
        resolve();
      };
      const stop = () => { synth.cancel(); finish(); };
      const watchdog = setTimeout(finish, speechTimeoutMs(text));

      utterance.onend = utterance.onerror = finish;
      signal?.addEventListener('abort', stop, { once: true });
      this.#stopCurrent = stop;
      synth.cancel();
      synth.speak(utterance);
    });
  }
}
