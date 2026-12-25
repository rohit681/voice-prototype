// Live replies: data from the backend ("You have 42 stars") spoken in the buddy's voice.
//
// A template such as "You have {stars} stars and a {streak} day streak." is spoken as saved clips:
//   fixed text   -> live_<template id>_<n>  ("You have", "stars and a", "day streak.")
//   numbers      -> number_<n>              (0 to MAX_NUMBER_CLIP)
//   known names  -> value_<slug>            (from config.spokenValues, e.g. unit and lesson names)
// clipTexts() lists every clip a voice needs; the generator records exactly that list.

const DEFAULT_TIMEOUT_MS = 4000;
export const MAX_NUMBER_CLIP = 100;

const speakable = text => /[a-z0-9]/i.test(text);
const slug = text => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
// Even indices are fixed text, odd indices are placeholder keys.
const piecesOf = template => template.split(/\{(\w+)\}/g);
const fixedClipId = (templateId, index) => `live_${templateId}_${index}`;
const fixedClipText = piece => piece.replace(/^[^a-z0-9]+/i, '').trim();

function valueClipId(value) {
  if (typeof value === 'number' || /^\d+$/.test(String(value))) {
    const n = Number(value);
    return Number.isInteger(n) && n >= 0 && n <= MAX_NUMBER_CLIP ? `number_${n}` : null;
  }
  const id = slug(value);
  return id ? `value_${id}` : null;
}

/**
 * Builds a live reply from backend data. Throws when a value is missing, so a half-filled reply
 * is never spoken. clips is null when a value has no recording (the device voice then reads text).
 * @returns {import('./speaker.js').Utterance}
 */
export function buildLiveReply(templateId, template, data) {
  let text = '';
  const clips = [];
  piecesOf(template).forEach((piece, i) => {
    if (i % 2 === 0) {
      text += piece;
      if (speakable(piece)) clips.push(fixedClipId(templateId, i / 2));
      return;
    }
    const value = data?.[piece];
    if (value === undefined || value === null || value === '') throw new Error(`Live data has no "${piece}"`);
    text += String(value);
    clips.push(valueClipId(value));
  });
  return { text, clips: clips.includes(null) ? null : clips };
}

/** Every clip a voice needs, as { clip id: text to record }. */
export function clipTexts(config) {
  const clips = { ...config.replies };
  for (const [templateId, template] of Object.entries(config.liveReplies ?? {})) {
    piecesOf(template).forEach((piece, i) => {
      if (i % 2 === 0 && speakable(piece)) clips[fixedClipId(templateId, i / 2)] = fixedClipText(piece);
    });
  }
  for (let n = 0; n <= MAX_NUMBER_CLIP; n++) clips[`number_${n}`] = String(n);
  for (const value of config.spokenValues ?? []) {
    const id = valueClipId(value);
    if (id) clips[id] = value;
  }
  return clips;
}

/** Fetches the child's live data. Point the URL at the backend; every failure rejects, so the caller can fall back. */
export class LiveData {
  #url;
  #timeoutMs;

  constructor(url, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    this.#url = url;
    this.#timeoutMs = timeoutMs;
  }

  async load(signal) {
    const { signal: request, dispose } = withTimeout(signal, this.#timeoutMs);
    try {
      const response = await fetch(this.#url, { cache: 'no-store', signal: request, headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error(`Live data request failed (HTTP ${response.status})`);
      const data = await response.json();
      if (!data || typeof data !== 'object') throw new Error('Live data is not an object');
      return data;
    } finally {
      dispose();
    }
  }
}

/** A signal that aborts when the parent does or after `ms`. Call dispose() to release the timer and listener. */
function withTimeout(parent, ms) {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(parent.reason);
  const timer = setTimeout(() => controller.abort(new DOMException('Live data timed out', 'TimeoutError')), ms);
  if (parent?.aborted) onParentAbort();
  else parent?.addEventListener('abort', onParentAbort, { once: true });
  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer);
      parent?.removeEventListener('abort', onParentAbort);
    },
  };
}
