import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLiveReply, clipTexts, LiveData, MAX_NUMBER_CLIP } from '../src/live-data.js';
import { expectedIntent, summarize, toCsv } from '../src/recording-tests.js';

const template = 'You have {stars} stars. Your streak is {streak} days in {unit}!';

test('a live reply is stitched from fixed clips, number clips and value clips', () => {
  assert.deepEqual(buildLiveReply('rewards', template, { stars: 42, streak: '5', unit: 'Animal sounds' }), {
    text: 'You have 42 stars. Your streak is 5 days in Animal sounds!',
    clips: ['live_rewards_0', 'number_42', 'live_rewards_1', 'number_5', 'live_rewards_2', 'value_animal_sounds'], // the closing "!" has nothing to say
  });
});

test('a value with no recording sends the whole sentence to the device voice', () => {
  const reply = buildLiveReply('rewards', template, { stars: MAX_NUMBER_CLIP + 1, streak: 2.5, unit: 'x' });
  assert.equal(reply.clips, null);
  assert.equal(reply.text, `You have ${MAX_NUMBER_CLIP + 1} stars. Your streak is 2.5 days in x!`);
});

test('a live reply is never spoken half-filled', () => {
  assert.throws(() => buildLiveReply('rewards', template, { stars: 1 }), /streak/);
  assert.throws(() => buildLiveReply('rewards', template, null), /stars/);
});

test('clipTexts lists every clip the stitched replies can ask for', () => {
  const config = { replies: { hi: 'Hi' }, liveReplies: { rewards: template }, spokenValues: ['Animal sounds'] };
  const clips = clipTexts(config);
  assert.equal(clips.hi, 'Hi');
  assert.equal(clips.live_rewards_1, 'stars. Your streak is');
  assert.equal(clips.live_rewards_3, undefined, 'punctuation alone gets no clip');
  assert.equal(clips.value_animal_sounds, 'Animal sounds');
  assert.equal(clips.number_0, '0');
  assert.equal(clips[`number_${MAX_NUMBER_CLIP}`], String(MAX_NUMBER_CLIP));
  const reply = buildLiveReply('rewards', template, { stars: 3, streak: 4, unit: 'Animal sounds' });
  for (const clip of reply.clips) assert.ok(clip in clips, `${clip} is generated`);
});

test('LiveData times out and can be cancelled', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (_, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  try {
    await assert.rejects(new LiveData('http://x/child.json', { timeoutMs: 20 }).load(), { name: 'TimeoutError' });
    const controller = new AbortController();
    const pending = new LiveData('http://x/child.json', { timeoutMs: 10_000 }).load(controller.signal);
    controller.abort(new DOMException('stop', 'AbortError'));
    await assert.rejects(pending, { name: 'AbortError' });
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('LiveData rejects error responses', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('nope', { status: 503 });
  try {
    await assert.rejects(new LiveData('http://x/child.json').load(), /503/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('recording names give the expected intent', () => {
  assert.equal(expectedIntent('play_game__aarav1.wav'), 'play_game');
  assert.equal(expectedIntent('none__noise.wav'), 'none');
  assert.equal(expectedIntent('random.wav'), '');
});

test('summary and CSV', () => {
  const rows = [
    { file: 'a__1.wav', want: 'a', heard: 'say "hi"', got: 'a', ms: 100 },
    { file: 'b__1.wav', want: 'b', heard: 'x', got: 'none', ms: 300 },
    { file: 'c.wav', want: '', heard: '', got: 'error', ms: 0 },
  ];
  assert.equal(summarize(rows), '1 of 2 intents correct (50%). Median speech to text time: 300 ms.');
  assert.equal(toCsv(rows).split('\n')[1], '"a__1.wav","a","say ""hi""","a","100"');
  assert.equal(summarize([]), 'No file could be read.');
});
