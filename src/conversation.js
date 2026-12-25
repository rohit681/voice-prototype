// Runs one turn at a time: decision -> reply text -> speech -> (parental gate) -> app action.
// A new request cancels the turn in progress, so replies never overlap.

import { buildLiveReply } from './live-data.js';

/** @typedef {import('./engine.js').Decision} Decision */
/** @typedef {import('./speaker.js').Utterance} Utterance */

export class Conversation {
  #assistant;
  #config;
  #liveData;
  #speaker;
  #sounds;
  #gate;
  #actions;
  #view;
  #onChange;
  #turn = null;          // AbortController of the turn in progress
  #lastUtterance = null; // for "say it again"

  constructor({ assistant, config, liveData, speaker, sounds, gate, actions, view, onChange }) {
    this.#assistant = assistant;
    this.#config = config;
    this.#liveData = liveData;
    this.#speaker = speaker;
    this.#sounds = sounds;
    this.#gate = gate;
    this.#actions = actions;
    this.#view = view;
    this.#onChange = onChange;
  }

  get busy() { return this.#turn !== null; }

  hear(text) {
    this.#view.addMessage('me', text);
    this.#view.setDetail('heard', text);
    return this.#run(this.#assistant.hears(text));
  }

  choose(intent) {
    this.#view.addMessage('me', intent.label);
    this.#view.setDetail('heard', 'Button tapped');
    return this.#run(this.#assistant.choose(intent.id));
  }

  cancel() { this.#turn?.abort(); }

  /** Says one saved reply, e.g. to preview a newly chosen voice. */
  preview(replyId) {
    return this.#run({ intent: 'voice_preview', reply: replyId, sound: 'sparkle' });
  }

  async #run(decision) {
    this.#turn?.abort();
    const turn = new AbortController();
    this.#turn = turn;
    this.#onChange({ busy: true });
    try {
      await this.#play(decision, turn.signal);
    } catch (error) {
      if (!turn.signal.aborted) console.error('The reply failed', error);
    } finally {
      if (this.#turn === turn) {
        this.#turn = null;
        this.#onChange({ busy: false, gate: false });
      }
    }
  }

  /** @param {Decision} decision */
  async #play(decision, signal) {
    this.#view.setDetail('intent', decision.intent ?? 'No match');
    this.#view.setDetail('action', '–');

    if (decision.repeat) {
      return this.#say(this.#lastUtterance ?? this.#saved(decision.reply), signal, { remember: false });
    }
    if (decision.gated && !(await this.#passGate(signal))) {
      return this.#say(this.#saved('gate_failed'), signal);
    }
    const utterance = await this.#utteranceFor(decision, signal);
    if (decision.sound) await this.#sounds.play(decision.sound, signal);
    await this.#say(utterance, signal);
    if (decision.action) this.#actions.perform(decision.action);
  }

  async #passGate(signal) {
    this.#onChange({ gate: true });
    const answer = this.#gate.ask(signal); // shown while the prompt plays
    await this.#say(this.#saved('gate_prompt'), signal);
    const passed = await answer;
    signal.throwIfAborted();
    this.#onChange({ gate: false });
    return passed;
  }

  /** @returns {Promise<Utterance>} The live reply when its data is available, else the saved one. */
  async #utteranceFor(decision, signal) {
    const saved = this.#saved(decision.reply);
    if (!decision.live) return saved;
    try {
      const data = await this.#liveData.load(signal);
      return buildLiveReply(decision.live, this.#config.liveReplies[decision.live], data);
    } catch (error) {
      signal.throwIfAborted();
      console.warn(`Live reply "${decision.live}" is unavailable; using the saved reply.`, error);
      return saved;
    }
  }

  /** @returns {Utterance} */
  #saved(replyId) {
    return { clips: [replyId], text: this.#config.replies[replyId] };
  }

  async #say(utterance, signal, { remember = true } = {}) {
    signal.throwIfAborted();
    if (remember) this.#lastUtterance = utterance;
    this.#view.addMessage('bot', utterance.text);
    await this.#speaker.say(utterance, signal);
    signal.throwIfAborted();
  }
}
