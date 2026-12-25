// All DOM access for the Talk tab. Other modules describe what to show; only this file knows how.

const MAX_MESSAGES = 200; // keeps a long session from growing the page without limit
const DETAILS = ['heard', 'intent', 'action', 'stt', 'length', 'load', 'memory'];

/**
 * @typedef {object} AppState
 * @property {boolean} ready      The speech model is loaded.
 * @property {{loaded: number, total: number}|null} progress
 * @property {string|null} failure Speech is unavailable, with this reason.
 * @property {'idle'|'starting'|'live'} mic
 * @property {boolean} hearing    The VAD currently detects speech.
 * @property {boolean} busy       A reply is being prepared or played.
 * @property {boolean} gate       The parental gate is open.
 * @property {{title: string, hint: string}|null} notice A one-off message, cleared by the next action.
 */

export class View {
  #doc;
  #el;
  #details;

  constructor(doc = document) {
    this.#doc = doc;
    const byId = id => {
      const element = doc.getElementById(id);
      if (!element) throw new Error(`index.html has no #${id}`);
      return element;
    };
    this.#el = {
      chat: byId('chat'), status: byId('status'), hint: byId('hint'), mic: byId('mic'),
      options: byId('options'), typed: byId('typed'), text: byId('text'),
      talk: byId('talk'), tests: byId('tests'), tabTalk: byId('tabTalk'), tabTests: byId('tabTests'),
      voices: byId('voices'), sounds: byId('sounds'),
    };
    this.#details = Object.fromEntries(DETAILS.map(key => [key, byId(`detail-${key}`)]));
  }

  /** @param {'bot'|'me'|'note'} role */
  addMessage(role, text) {
    const chat = this.#el.chat, message = this.#doc.createElement('p');
    message.className = role;
    message.textContent = text;
    chat.append(message);
    while (chat.childElementCount > MAX_MESSAGES) chat.firstElementChild.remove();
    chat.scrollTop = chat.scrollHeight;
  }

  setDetail(key, value) {
    this.#details[key].textContent = value;
  }

  renderOptions(groups, intents, onPick) {
    const fragment = this.#doc.createDocumentFragment();
    for (const group of groups) {
      const buttons = intents.filter(intent => intent.label && intent.group === group.id);
      if (!buttons.length) continue;
      const section = this.#doc.createElement('div');
      const heading = this.#doc.createElement('h3');
      heading.textContent = group.label;
      section.append(heading);
      for (const intent of buttons) {
        const button = this.#doc.createElement('button');
        button.type = 'button';
        button.className = 'btn';
        button.textContent = intent.label;
        button.addEventListener('click', () => onPick(intent));
        section.append(button);
      }
      fragment.append(section);
    }
    this.#el.options.replaceChildren(fragment);
  }

  /** One button per voice. Labels read "Name – style"; the style is shown smaller. @param {{id: string, label: string}[]} voices */
  renderVoices(voices, selectedId, onPick) {
    const buttons = voices.map(voice => {
      const [name, style] = voice.label.split(' – ');
      const button = this.#doc.createElement('button');
      button.type = 'button';
      button.className = 'voice';
      button.dataset.voice = voice.id;
      button.setAttribute('role', 'radio');
      button.append(name);
      if (style) {
        const small = this.#doc.createElement('small');
        small.textContent = style;
        button.append(small);
      }
      button.addEventListener('click', () => onPick(voice.id));
      return button;
    });
    this.#el.voices.replaceChildren(...buttons);
    this.selectVoice(selectedId);
  }

  selectVoice(id) {
    for (const button of this.#el.voices.children) button.setAttribute('aria-checked', String(button.dataset.voice === id));
  }

  /** Greys out a voice whose clips have not been generated yet. */
  markVoiceUnavailable(id) {
    const button = this.#el.voices.querySelector(`[data-voice="${CSS.escape(id)}"]`);
    if (!button) return;
    button.disabled = true;
    button.title = 'Not ready yet: its clips have not been generated';
    button.querySelector('small')?.append(' · not ready');
  }

  renderSounds(enabled, onChange) {
    const box = this.#el.sounds;
    box.checked = enabled;
    box.addEventListener('change', () => onChange(box.checked));
  }

  /** @param {AppState} state */
  render(state) {
    const { title, hint } = statusText(state);
    this.#el.status.textContent = title;
    this.#el.hint.textContent = hint;
    const mic = this.#el.mic, listening = state.mic !== 'idle';
    mic.disabled = !state.ready;
    mic.classList.toggle('on', listening);
    mic.classList.toggle('speech', listening && state.hearing && !state.busy);
    mic.setAttribute('aria-label', listening ? 'Stop listening' : 'Start listening');
  }

  onMicToggle(handler) {
    this.#el.mic.addEventListener('click', handler);
  }

  onTyped(handler) {
    this.#el.typed.addEventListener('submit', event => {
      event.preventDefault();
      const text = this.#el.text.value.trim();
      if (!text) return;
      this.#el.text.value = '';
      handler(text);
    });
  }

  /** @param {(tab: 'talk'|'tests') => void} handler */
  onTabChange(handler) {
    const show = tab => {
      const tests = tab === 'tests';
      this.#el.talk.hidden = tests;
      this.#el.tests.hidden = !tests;
      this.#el.tabTalk.setAttribute('aria-selected', String(!tests));
      this.#el.tabTests.setAttribute('aria-selected', String(tests));
      handler(tab);
    };
    this.#el.tabTalk.addEventListener('click', () => show('talk'));
    this.#el.tabTests.addEventListener('click', () => show('tests'));
  }
}

/** @param {AppState} state */
function statusText(state) {
  if (state.notice) return state.notice;
  if (state.gate) return { title: 'Waiting for a grown-up', hint: 'Answer the question on the screen.' };
  if (state.busy) return { title: 'Replying', hint: '' };
  if (state.failure) return { title: 'Speech is not available', hint: `${state.failure}. You can still type or use the buttons.` };
  if (!state.ready) return { title: 'Loading speech model', hint: loadingHint(state.progress) };
  if (state.mic === 'starting') return { title: 'Starting the microphone', hint: '' };
  if (state.mic === 'live') {
    return state.hearing ? { title: 'Hearing you', hint: '' } : { title: 'Listening', hint: 'Speak now. Tap the mic to stop.' };
  }
  return { title: 'Tap the mic and speak', hint: 'Or choose an option below.' };
}

function loadingHint(progress) {
  if (!progress) return 'This happens once.';
  const mb = bytes => Math.round(bytes / 1e6);
  return progress.total ? `${mb(progress.loaded)} of ${mb(progress.total)} MB` : `${mb(progress.loaded)} MB`;
}

/** Turns a microphone failure into words a parent can act on. */
export function describeMicError(error) {
  switch (error?.name) {
    case 'NotAllowedError':
      return { title: 'Microphone permission was denied', hint: 'Allow it in the browser settings, then try again.' };
    case 'NotFoundError':
      return { title: 'No microphone was found', hint: 'Connect a microphone, then try again.' };
    case 'NotReadableError':
      return { title: 'The microphone is busy', hint: 'Close other apps that use it, then try again.' };
    case 'SecurityError':
      return { title: 'Microphone is blocked', hint: 'Open this page on localhost or over https.' };
    default:
      return { title: 'Could not start the microphone', hint: `Try Chrome, Edge or Safari. ${error?.message ?? ''}`.trim() };
  }
}
