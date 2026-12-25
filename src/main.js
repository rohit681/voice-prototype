// Composition root: builds every part, wires them together and owns the app state.
// Nothing else creates dependencies, so each part can be replaced or tested on its own.

import { Assistant, IntentMatcher } from './engine.js';
import { LiveData } from './live-data.js';
import { Speaker } from './speaker.js';
import { Microphone } from './microphone.js';
import { SpeechEngine } from './speech-engine.js';
import { ParentalGate } from './parental-gate.js';
import { PrototypeActions } from './app-actions.js';
import { Conversation } from './conversation.js';
import { RecordingTests } from './recording-tests.js';
import { SoundEffects } from './sounds.js';
import { preferences } from './preferences.js';
import { View, describeMicError } from './view.js';

const CONFIG_URL = new URL('../intents.json', import.meta.url);
const VOICES_URL = new URL('../voices.json', import.meta.url);
const CONTROL_WAIT_MS = 3000;

const view = new View(document);

/** @type {import('./view.js').AppState} */
const state = { ready: false, progress: null, failure: null, mic: 'idle', hearing: false, busy: false, gate: false, notice: null };

function update(patch) {
  Object.assign(state, patch);
  view.render(state);
}

async function loadJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url.pathname} (HTTP ${response.status})`);
  return response.json();
}

/** The remembered voice if it still exists, else the catalog default. */
function pickVoice(voices) {
  const byId = id => voices.options.find(voice => voice.id === id);
  return byId(preferences.get('voice', voices.default)) ?? byId(voices.default) ?? voices.options[0];
}

/** Lets the app open offline later. Waits briefly for control, so the model files fetched next are cached too. */
async function registerServiceWorker() {
  const sw = navigator.serviceWorker;
  if (!sw) return;
  try {
    await sw.register(new URL('../sw.js', import.meta.url));
    if (sw.controller) return;
    await new Promise(resolve => {
      const done = () => { clearTimeout(timer); sw.removeEventListener('controllerchange', done); resolve(); };
      const timer = setTimeout(done, CONTROL_WAIT_MS);
      sw.addEventListener('controllerchange', done);
    });
  } catch (error) {
    console.warn('Offline use is not available', error);
  }
}

/** A voice counts as available when its greeting clip exists. Runs in the background; failures only grey out a button. */
function markUnavailableVoices(options) {
  for (const voice of options.filter(option => option.engine !== 'device')) {
    fetch(new URL(`../audio/${voice.id}/greeting.mp3`, import.meta.url))
      .then(response => { if (!response.ok) view.markVoiceUnavailable(voice.id); })
      .catch(() => view.markVoiceUnavailable(voice.id));
  }
}

const showMemory = bytes => { if (bytes) view.setDetail('memory', `${Math.round(bytes / 1e6)} MB`); };

async function start() {
  const [config, voices] = await Promise.all([loadJson(CONFIG_URL), loadJson(VOICES_URL)]);
  const matcher = new IntentMatcher(config.intents);
  const assistant = new Assistant(config, matcher); // validates the config
  let speech = null;

  const speaker = new Speaker({ audioUrl: new URL('../audio/', import.meta.url), lang: voices.lang ?? 'en-IN' });
  const sounds = new SoundEffects();
  const voice = pickVoice(voices);
  speaker.setVoice(voice);
  sounds.enabled = preferences.get('sounds', true);

  const conversation = new Conversation({
    assistant,
    config,
    liveData: new LiveData(new URL(config.liveDataUrl, CONFIG_URL)),
    speaker,
    sounds,
    gate: new ParentalGate(document.getElementById('gate')),
    actions: new PrototypeActions(view),
    view,
    onChange(patch) {
      // Audio heard while a reply plays is dropped, so the assistant never answers itself.
      speech?.reset();
      update({ ...patch, hearing: false });
    },
  });

  view.renderOptions(config.groups ?? [], config.intents, intent => { update({ notice: null }); conversation.choose(intent); });
  view.onTyped(text => { update({ notice: null }); conversation.hear(text); });
  view.renderVoices(voices.options, voice.id, id => {
    const chosen = voices.options.find(option => option.id === id);
    if (!chosen) return;
    preferences.set('voice', id);
    speaker.setVoice(chosen);
    view.selectVoice(id);
    update({ notice: null });
    conversation.preview('greeting');
  });
  markUnavailableVoices(voices.options);
  view.renderSounds(sounds.enabled, enabled => {
    sounds.enabled = enabled;
    preferences.set('sounds', enabled);
  });
  view.addMessage('bot', config.replies.greeting);
  update({});

  await registerServiceWorker();
  speech = new SpeechEngine(new URL('./speech-worker.js', import.meta.url));

  const mic = new Microphone({
    workletUrl: new URL('./recorder-worklet.js', import.meta.url),
    onChunk: samples => { if (!conversation.busy) speech.push(samples); },
    onEnded: () => update({ mic: 'idle', hearing: false, notice: { title: 'The microphone stopped', hint: 'Tap the mic to start again.' } }),
  });

  const stopListening = () => {
    mic.stop();
    speech.reset();
    update({ mic: 'idle', hearing: false });
  };

  view.onMicToggle(async () => {
    update({ notice: null });
    if (mic.state !== 'idle') return stopListening();
    update({ mic: 'starting' });
    try {
      const live = await mic.start();
      if (live) speech.reset();
      update({ mic: mic.state });
    } catch (error) {
      update({ mic: 'idle', notice: describeMicError(error) });
    }
  });

  speech.addEventListener('progress', ({ detail }) => update({ progress: detail }));
  speech.addEventListener('speech', ({ detail }) => {
    if (mic.state === 'live' && !conversation.busy) update({ hearing: detail.active });
  });
  speech.addEventListener('heard', ({ detail }) => {
    if (mic.state !== 'live' || conversation.busy) return;
    view.setDetail('stt', `${Math.round(detail.ms)} ms`);
    view.setDetail('length', `${detail.seconds.toFixed(1)} s`);
    showMemory(detail.memoryBytes);
    if (detail.text) conversation.hear(detail.text);
    else update({ hearing: false });
  });
  speech.addEventListener('fatal', ({ detail }) => {
    mic.stop();
    update({ ready: false, mic: 'idle', hearing: false, failure: detail.message });
  });

  const tests = new RecordingTests(document.getElementById('tests'), { speech, matcher });
  view.onTabChange(tab => { if (tab === 'tests') stopListening(); });

  // Never keep the microphone open, or keep talking, in the background.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return;
    conversation.cancel();
    if (mic.state !== 'idle') stopListening();
  });
  window.addEventListener('pagehide', () => mic.stop());

  try {
    const { ms, memoryBytes } = await speech.load();
    view.setDetail('load', `${(ms / 1000).toFixed(1)} s`);
    showMemory(memoryBytes);
    tests.enable();
    update({ ready: true });
  } catch {
    // The "fatal" event has already updated the state.
  }
}

start().catch(error => {
  console.error(error);
  update({ failure: error.message });
  view.addMessage('note', error.message);
});
