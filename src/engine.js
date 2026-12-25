// Rule-based intent engine. Pure functions over plain data, with no browser APIs, so it runs in the
// page and in Node tests, and ports to Dart line by line.

/**
 * @typedef {object} Decision What the assistant decided to do with one request.
 * @property {string|null} intent  Matched intent id, or null when nothing matched.
 * @property {string} reply        Saved reply id. Also the fallback when a live reply cannot be built.
 * @property {string} [live]       Live reply template id, filled with data fetched at reply time.
 * @property {string} [action]     What the app should do next, e.g. "open:games".
 * @property {boolean} [gated]     Only a grown-up may continue: show the parental gate first.
 * @property {boolean} [repeat]    Say the previous reply again.
 * @property {string} [sound]      A short sound effect to play before the reply, e.g. "sparkle".
 */

/** Replies the assistant itself needs, whatever the intents are. */
export const SYSTEM_REPLIES = Object.freeze(['greeting', 'no_match', 'no_match_again', 'gate_prompt', 'gate_failed']);

const MAX_GAP = 2;            // extra words allowed between two phrase words
const NEGATION_WINDOW = 3;    // words before a phrase that are checked for "not"
const FUZZY_MIN_LENGTH = 5;   // shorter words must match exactly
const EXACT = 1;
const FUZZY = 0.75;           // a one-letter STT slip counts for less than an exact word
const WEAK = 0.5;             // weak phrases lose to any real phrase

const CONTRACTIONS = [
  [/\b(can't|cant|cannot)\b/g, 'can not'],
  [/\bwon't\b/g, 'will not'],
  [/\bdont\b/g, 'do not'],
  [/\blet's\b/g, 'let us'],
  [/n't\b/g, ' not'],
  [/'s\b/g, ' is'],
  [/'re\b/g, ' are'],
  [/'ve\b/g, ' have'],
  [/'m\b/g, ' am'],
  [/'ll\b/g, ' will'],
];

/** Lower-case words with contractions expanded and punctuation removed. */
export function words(text) {
  let s = String(text ?? '').toLowerCase().replace(/[’`]/g, "'");
  for (const [pattern, replacement] of CONTRACTIONS) s = s.replace(pattern, replacement);
  return s.replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
}

/** True when a and b differ by at most one inserted, deleted or changed letter. */
function withinOneEdit(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const x = a.slice(i), y = b.slice(i);
  return x.slice(1) === y.slice(1) || x.slice(1) === y || x === y.slice(1);
}

function wordScore(expected, heard) {
  if (expected === heard) return EXACT;
  const longEnough = expected.length >= FUZZY_MIN_LENGTH && heard.length >= FUZZY_MIN_LENGTH;
  return longEnough && withinOneEdit(expected, heard) ? FUZZY : 0;
}

/**
 * Best in-order match of a phrase inside what was said, allowing up to MAX_GAP extra words
 * between phrase words. Returns { start, end, score } or null.
 */
function findPhrase(phrase, said) {
  let best = null;
  for (let start = 0; start < said.length; start++) {
    let score = wordScore(phrase[0], said[start]);
    let end = start;
    for (let k = 1; score && k < phrase.length; k++) {
      let next = 0;
      for (let j = end + 1; j <= end + 1 + MAX_GAP && j < said.length; j++) {
        next = wordScore(phrase[k], said[j]);
        if (next) { end = j; break; }
      }
      score = next ? score + next : 0;
    }
    if (score && (!best || score > best.score)) best = { start, end, score };
  }
  return best;
}

const isNegated = (said, { start, end }) =>
  said.slice(Math.max(0, start - NEGATION_WINDOW), end + 1).includes('not');

function compilePhrases(list = [], weak = false) {
  return list.map(text => ({ words: words(text), weak })).filter(phrase => phrase.words.length > 0);
}

/** A plain list of phrases, such as the yes and no answers. */
class PhraseList {
  #phrases;
  constructor(list) { this.#phrases = compilePhrases(list); }
  foundIn(said) { return this.#phrases.some(phrase => findPhrase(phrase.words, said)); }
}

/** Picks the intent whose phrases best match a request. Stateless, so it can be shared. */
export class IntentMatcher {
  #intents;

  constructor(intents) {
    this.#intents = intents.map(intent => ({
      id: intent.id,
      ignoreIfNegated: Boolean(intent.ignoreIfNegated),
      phrases: [...compilePhrases(intent.phrases), ...compilePhrases(intent.weakPhrases, true)],
    }));
  }

  /** @returns {string|null} The intent id, or null when nothing matches or two intents tie. */
  match(text) { return this.matchWords(words(text)); }

  matchWords(said) {
    if (!said.length) return null;
    const scored = [];
    for (const intent of this.#intents) {
      const score = this.#score(intent, said);
      if (score > 0) scored.push({ id: intent.id, score });
    }
    scored.sort((a, b) => b.score - a.score);
    const [first, second] = scored;
    // A tie means the request is unclear: asking again is better than guessing.
    if (!first || (second && second.score === first.score)) return null;
    return first.id;
  }

  #score(intent, said) {
    let best = 0;
    for (const phrase of intent.phrases) {
      const found = findPhrase(phrase.words, said);
      if (!found) continue;
      if (intent.ignoreIfNegated && !phrase.words.includes('not') && isNegated(said, found)) continue;
      best = Math.max(best, phrase.weak ? WEAK : found.score);
    }
    return best;
  }
}

/** Lists everything wrong with a config, so a bad edit to intents.json fails loudly at start-up. */
export function validateConfig(config) {
  if (!config || typeof config !== 'object') return ['config is missing'];
  const problems = [];
  const check = (ok, message) => { if (!ok) problems.push(message); };
  const isList = value => Array.isArray(value) && value.length > 0;
  const hasReply = id => typeof config.replies?.[id] === 'string';
  const groups = new Set((config.groups ?? []).map(group => group.id));
  const seen = new Set();

  check(isList(config.intents), 'intents must be a non-empty list');
  check(isList(config.yes), 'yes must be a non-empty list');
  check(isList(config.no), 'no must be a non-empty list');
  for (const id of SYSTEM_REPLIES) check(hasReply(id), `replies.${id} is missing`);

  for (const intent of Array.isArray(config.intents) ? config.intents : []) {
    const where = `intent "${intent?.id}"`;
    check(typeof intent?.id === 'string' && !seen.has(intent.id), `${where}: id is missing or used twice`);
    seen.add(intent?.id);
    check(isList(intent?.phrases) || isList(intent?.weakPhrases), `${where}: needs phrases or weakPhrases`);
    check(hasReply(intent?.reply), `${where}: reply "${intent?.reply}" is not in replies`);
    if (intent?.live) check(typeof config.liveReplies?.[intent.live] === 'string', `${where}: liveReplies.${intent.live} is missing`);
    if (intent?.confirm) {
      check(hasReply(intent.confirm.ask), `${where}: confirm.ask "${intent.confirm.ask}" is not in replies`);
      check(hasReply(intent.confirm.no), `${where}: confirm.no "${intent.confirm.no}" is not in replies`);
      check(!intent.gated, `${where}: use either confirm or gated, not both`);
    }
    if (intent?.group) check(groups.has(intent.group), `${where}: group "${intent.group}" is not in groups`);
    if (intent?.label) check(Boolean(intent.group), `${where}: an intent with a button label needs a group`);
  }
  return problems;
}

export class ConfigError extends Error {
  constructor(problems) {
    super(`intents.json has problems:\n- ${problems.join('\n- ')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

/**
 * Holds the small amount of conversation state: a question waiting for yes or no,
 * and how many requests in a row were not understood.
 */
export class Assistant {
  #intents;
  #matcher;
  #yes;
  #no;
  #pending = null;
  #misses = 0;

  constructor(config, matcher) {
    const problems = validateConfig(config);
    if (problems.length) throw new ConfigError(problems);
    this.#intents = new Map(config.intents.map(intent => [intent.id, intent]));
    this.#matcher = matcher ?? new IntentMatcher(config.intents);
    this.#yes = new PhraseList(config.yes);
    this.#no = new PhraseList(config.no);
  }

  /** @returns {Decision} */
  hears(text) {
    const said = words(text);
    return this.#pending ? this.#answerPending(said) : this.#decide(this.#matcher.matchWords(said));
  }

  /** A button tap: the intent is known, so no matching is needed. @returns {Decision} */
  choose(intentId) { return this.#decide(intentId); }

  reset() {
    this.#pending = null;
    this.#misses = 0;
  }

  #answerPending(said) {
    const pending = this.#pending;
    const other = this.#matcher.matchWords(said);
    const yes = this.#yes.foundIn(said), no = this.#no.foundIn(said);

    // Asking for the same thing again ("bye" after "do you want to stop?") counts as yes.
    if (other === pending.id || (yes && !no)) {
      this.#pending = null;
      return this.#perform(pending);
    }
    if (no && !yes) {
      this.#pending = null;
      return { intent: 'confirm_no', reply: pending.confirm.no };
    }
    if (!other) return { intent: null, reply: pending.confirm.ask };
    return this.#decide(other);
  }

  #decide(intentId) {
    const intent = this.#intents.get(intentId);
    if (!intent) {
      this.#misses += 1;
      return { intent: null, reply: this.#misses > 1 ? 'no_match_again' : 'no_match' };
    }
    this.#misses = 0;
    this.#pending = null;
    if (intent.confirm) {
      this.#pending = intent;
      return { intent: intent.id, reply: intent.confirm.ask };
    }
    return this.#perform(intent);
  }

  #perform(intent) {
    return {
      intent: intent.id,
      reply: intent.reply,
      live: intent.live,
      action: intent.action,
      gated: Boolean(intent.gated),
      repeat: Boolean(intent.repeat),
      sound: intent.sound,
    };
  }
}
