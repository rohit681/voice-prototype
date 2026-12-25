import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Assistant, ConfigError, IntentMatcher, validateConfig, words } from '../src/engine.js';

const config = JSON.parse(readFileSync(new URL('../intents.json', import.meta.url), 'utf8'));
const matcher = new IntentMatcher(config.intents);

test('the shipped intents.json is valid', () => {
  assert.deepEqual(validateConfig(config), []);
});

test('words() lower-cases, expands contractions and drops punctuation', () => {
  assert.deepEqual(words("I'm stuck!"), ['i', 'am', 'stuck']);
  assert.deepEqual(words("Let's go"), ['let', 'us', 'go']);
  assert.deepEqual(words("I can't, I won't, I don’t"), ['i', 'can', 'not', 'i', 'will', 'not', 'i', 'do', 'not']);
  assert.deepEqual(words(undefined), []);
});

const cases = [
  // kids
  ['Can we play a game?', 'play_game'],
  ['tell me a story please', 'story'],
  ['sing a song', 'song'],
  ["I'm stuck", 'need_help'],
  ['help', 'need_help'],
  ['this is too easy', 'too_easy'],
  ['how many stars do I have', 'my_rewards'],
  ['start', 'continue_journey'],          // exact "start" beats fuzzy "stars"
  ['I want to learn colors', 'topic_colours'],
  ['I want my mummy', 'call_parent'],
  ['where am I', 'where_am_i'],
  ['say it again', 'repeat'],
  ['hello', 'greeting'],
  ['what can you do', 'capabilities'],
  ['how can you help me', 'capabilities'],
  ['hey buddy what else can you do for me', 'capabilities'],
  ['who are you', 'capabilities'],
  ['can you help me', 'need_help'],                      // a stuck child, not a question about abilities
  // grown-ups
  ['how is my daughter doing', 'progress_report'],
  ['what can you do for parents', 'parent_capabilities'],
  ['how can you help me as a parent', 'parent_capabilities'],
  ['what can you do for my child', 'parent_capabilities'],
  ['I need help with my subscription', 'subscription'], // weak "help" loses to a real phrase
  ['set a time limit', 'screen_time'],
  ['the game is stuck', 'app_problem'],
  ['can I use it without internet', 'offline_help'],
  ['I want to talk to customer care', 'talk_to_support'],
  // no match
  ["I don't want to stop", null],          // negated
  ['blah blah', null],
  ['', null],
];

for (const [text, expected] of cases) {
  test(`"${text}" -> ${expected}`, () => assert.equal(matcher.match(text), expected));
}

test('stopping asks first, and yes, no or the same request answers it', () => {
  const bot = new Assistant(config);
  assert.equal(bot.hears('bye').reply, 'stop_confirm');
  assert.deepEqual(bot.hears('yes'), { intent: 'stop_playing', reply: 'stop_done', live: undefined, action: 'app:exit', gated: false, repeat: false, sound: 'tada' });

  bot.hears('bye');
  assert.equal(bot.hears('no').reply, 'stop_kept');

  bot.hears('bye');
  assert.equal(bot.hears('keep playing').reply, 'stop_kept');

  bot.hears('bye');
  assert.equal(bot.hears('bye bye').reply, 'stop_done');
});

test('an unclear answer repeats the question; a new request replaces it', () => {
  const bot = new Assistant(config);
  bot.hears('I am done');
  assert.equal(bot.hears('umm').reply, 'stop_confirm');
  assert.equal(bot.hears('tell me a story').reply, 'story');
  assert.equal(bot.hears('yes').intent, null, 'the question is no longer pending');
});

test('a second miss in a row points to the buttons, and a match resets the count', () => {
  const bot = new Assistant(config);
  assert.equal(bot.hears('xyz').reply, 'no_match');
  assert.equal(bot.hears('xyz').reply, 'no_match_again');
  bot.hears('play a game');
  assert.equal(bot.hears('xyz').reply, 'no_match');
});

test('grown-up intents are gated, live and repeat flags are passed on', () => {
  const bot = new Assistant(config);
  const gated = bot.hears('screen time');
  assert.equal(gated.gated, true);
  assert.equal(gated.action, 'parents:screen_time');
  assert.equal(bot.hears('my stars').live, 'my_rewards');
  assert.equal(bot.hears('say that again').repeat, true);
  assert.equal(bot.choose('story').reply, 'story');
});

test('validateConfig reports broken references and duplicates', () => {
  const broken = structuredClone(config);
  broken.intents.push({ ...broken.intents[0] });
  broken.intents[1].reply = 'nope';
  broken.intents[2].group = 'teens';
  delete broken.replies.gate_prompt;
  const problems = validateConfig(broken);
  assert.ok(problems.some(p => p.includes('used twice')));
  assert.ok(problems.some(p => p.includes('reply "nope"')));
  assert.ok(problems.some(p => p.includes('group "teens"')));
  assert.ok(problems.some(p => p.includes('replies.gate_prompt')));
  assert.throws(() => new Assistant(broken), ConfigError);
  assert.deepEqual(validateConfig(null), ['config is missing']);
});

const longCases = [
  ['I want to play a game with animals and I want it to be really fun', 'play_game'],
  ['can you please tell me a nice story about a lion before I go to sleep', 'story'],
  ['hey buddy I am really stuck on this one and I do not know what to do', 'need_help'],
  ['my son is using this app every day and I want to know how he is doing in his lessons', 'progress_report'],
  ['I was charged twice for the subscription this month can you help me', 'subscription'],
  ['this one is very easy I already know all of these letters', 'too_easy'],
  ['I want to stop playing now because I am tired', 'stop_playing'],
  ['Can you please tell a nice story about a lion before I go to sleep?', 'story'], // STT dropped "me"
];
for (const [text, expected] of longCases) {
  test(`long: "${text}" -> ${expected}`, () => assert.equal(matcher.match(text), expected));
}
