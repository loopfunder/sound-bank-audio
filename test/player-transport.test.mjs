import test from 'node:test';
import assert from 'node:assert/strict';
import { SoundboardEngine } from '../src/pad-engine.js';

const brass = { id: 'brass' };
const rain = { id: 'rain' };

// The engine still owns the real decode cache, transport and voice lifecycle.
// Only the browser's audio nodes and the clock are controlled by this fixture.
function studio(t) {
  const starts = [];
  const timers = [];
  const steps = [];
  const read = Promise.withResolvers();
  const engine = new SoundboardEngine({ siteRoot: 'https://example.test/', onStep: step => steps.push(step) });
  const param = () => ({
    setValueAtTime(value) { this.value = value; },
    linearRampToValueAtTime() {}, cancelScheduledValues() {}, setTargetAtTime() {},
  });
  engine.ctx = {
    currentTime: 0,
    state: 'running',
    decodeAudioData: () => read.promise,
    createGain: () => ({ gain: param(), connect() {}, disconnect() {} }),
    createBufferSource() {
      return {
        playbackRate: param(), connect() {}, disconnect() {}, addEventListener() {},
        start(at) { starts.push({ node: this, at }); },
        stop() { this.stopped = true; },
      };
    },
  };
  for (const { id } of [brass, rain]) engine.rawCache.set(id, new Uint8Array([1, 2]));
  const original = globalThis.window;
  globalThis.window = { setTimeout(fn) { timers.push(fn); }, setInterval() { return 1; }, clearInterval() {} };
  t.after(() => {
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
  });
  const finish = () => read.resolve({ duration: 1, length: 0 });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const sequence = () => engine.startSequencer({ getStepTriggers: () => [{ sound: rain, settings: {} }] });
  return { engine, starts, timers, steps, finish, sequence, tick, read };
}

test('Stop All silences pending triggers without losing a later play sharing the same decode', async t => {
  const { engine, starts, finish } = studio(t);
  const old = engine.trigger(brass, { loop: true });
  const other = engine.trigger(rain, {});
  engine.stopAll();
  const next = engine.trigger(brass, { rate: 1.5 });
  finish();
  await Promise.all([old, other, next]);
  assert.equal(starts.length, 1);
  assert.equal(starts[0].node.playbackRate.value, 1.5);
  assert.equal(engine.hasActiveLoop(brass.id), false);
  assert.equal(engine.activeVoiceCount(), 1);
});

test('Stop Pad during decoding leaves the other pad and a later retry available', async t => {
  const { engine, starts, finish } = studio(t);
  const one = engine.trigger(rain, { loop: true });
  const two = engine.trigger(brass, {});
  engine.stopPad(rain.id);
  finish();
  await Promise.all([one, two]);
  assert.equal(starts.length, 1);
  assert.equal(engine.hasActiveLoop(rain.id), false);
  await engine.trigger(rain, { loop: true });
  assert.equal(starts.length, 2);
  assert.equal(engine.hasActiveLoop(rain.id), true);
});

test('a second loop key press can stop the first before the WAV loads', async t => {
  const { engine, starts, finish } = studio(t);
  const play = () => engine.trigger(rain, { loop: true }, { toggleLoop: true });
  const first = play();
  const second = play();
  finish();
  await Promise.all([first, second]);
  assert.equal(starts.length, 0);
});

test('changing a pad during decode applies the latest pitch and loop state', async t => {
  const { engine, starts, finish } = studio(t);
  const play = engine.trigger(rain, { loop: true });
  engine.updateLivePadSettings(rain.id, { loop: false, rate: 0.75, gain: 0.5 });
  finish();
  await play;
  assert.equal(starts[0].node.loop, false);
  assert.equal(starts[0].node.playbackRate.value, 0.75);
});

test('stopping the sequencer cancels its pending starts and preserves a manual trigger on that pad', async t => {
  const { engine, starts, finish, sequence, tick } = studio(t);
  sequence();
  const manual = engine.trigger(rain, {});
  engine.stopSequencer();
  finish();
  await manual;
  await tick();
  assert.equal(starts.length, 1);
  assert.equal(starts[0].at, 0);
});

test('scheduled hits stay one-shot and an old playhead cannot enter a restarted sequence', async t => {
  const { engine, starts, timers, steps, sequence, finish, tick } = studio(t);
  finish();
  sequence();
  await tick();
  assert.equal(starts.length, 1);
  assert.ok(starts[0].at > 0);
  engine.updateLivePadSettings(rain.id, { loop: true });
  assert.equal(starts[0].node.loop, false);
  sequence();
  assert.equal(starts[0].node.stopped, true);
  steps.length = 0;
  timers[0]();
  assert.deepEqual(steps, []);
  timers[1]();
  assert.deepEqual(steps, [0]);
});

test('a stopped decode failure stays silent, a current failure is still reported', async t => {
  const { engine, read, starts } = studio(t);
  const cancelled = engine.trigger(brass, {});
  engine.stopAll();
  const live = engine.trigger(brass, {});
  const results = Promise.allSettled([cancelled, live]);
  read.reject(new Error('test decode failure'));
  const [old, current] = await results;
  assert.equal(old.status, 'fulfilled');
  assert.equal(current.status, 'rejected');
  assert.match(current.reason.message, /test decode failure/);
  assert.equal(starts.length, 0);
});

test('the key legend follows the loaded registry, including a partial row', async () => {
  const { padKeyLegend, mapReadySoundsToPads } = await import('../src/pad-map.js');
  const sounds = Array.from({ length: 33 }, (_, i) => ({ id: String(i), status: 'ready', audio: {} }));
  const legend = n => padKeyLegend(mapReadySoundsToPads(sounds.slice(0, n)));
  assert.equal(legend(0), '');
  assert.equal(legend(1), '1');
  assert.equal(legend(19), '1–9 · Q–O · A');
  assert.equal(legend(23), '1–9 · Q–O · A–G');
  assert.equal(legend(33), '1–9 · Q–O · A–L · Z–N');
});

test('copy credit preserves the catalog text only for the exact playable revision', async () => {
  const { verifiedCredit } = await import('../src/sound-facts.js');
  const hash = 'ab'.repeat(32);
  const sound = { id: 'a001', status: 'ready', title: 'Wooden tap', audio: { sha256: hash, author: '~artist', licence: 'CC-BY-4.0' } };
  const row = {
    id: 'a001', title: 'Wooden tap', maker: '~artist', licence: 'CC-BY-4.0', files: { wav: { sha256: hash } },
    credit: 'Wooden tap by ~artist, Sound Bank Audio, CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/)',
  };
  const from = entry => verifiedCredit(sound, { project: { slug: 'sound-bank-audio' }, sounds: [entry] });
  assert.equal(from(row), row.credit);
  for (const change of [{ id: 'a002' }, { title: 'Another sound' }, { maker: '~other' }, { licence: 'CC0-1.0' },
    { files: { wav: { sha256: 'cd'.repeat(32) } } }, { credit: '' }, { files: {} }]) {
    assert.equal(from({ ...row, ...change }), null);
  }
  assert.equal(verifiedCredit(sound, { project: { slug: 'other' }, sounds: [row] }), null);
  assert.equal(verifiedCredit(sound, {}), null);
  assert.equal(verifiedCredit({ ...sound, status: 'open' }, { project: { slug: 'sound-bank-audio' }, sounds: [row] }), null);
});

test('an unknown origin and sample rate stay absent in player facts', async () => {
  const { registryFacts } = await import('../src/sound-facts.js');
  const { rows } = registryFacts({ licence: 'CC-BY-4.0', author: '~maker', sha256: 'a'.repeat(64) });
  assert.deepEqual(rows.map(row => row.label), ['Crafted by', 'Licence', 'SHA-256']);
});

const bell = {
  id: 'a002', status: 'ready', tier: 'standard', category: 'Musical',
  title: 'Brass Harbor Bell', audio: { author: '~maker' },
};
const browsing = { status: 'all', tier: 'all', category: 'all', query: '', selectedId: 'a003' };

test('playing a pad leaves an explicit sound link in place, while section anchors allow preview', async () => {
  const { catalogFollowsPad } = await import('../src/pad-map.js');
  assert.equal(catalogFollowsPad(bell, browsing, '#a003'), false);
  for (const hash of ['', '#catalog', '#sfx-studio']) {
    assert.equal(catalogFollowsPad(bell, browsing, hash), true);
  }
});

test('the sampler follows only visible pads, including when filters leave the detail empty', async () => {
  const { catalogFollowsPad } = await import('../src/pad-map.js');
  for (const change of [{ status: 'open' }, { tier: 'starter' }, { category: 'UI' }, { query: 'bell rain' }]) {
    assert.equal(catalogFollowsPad(bell, { ...browsing, selectedId: null, ...change }, ''), false);
  }
  assert.equal(catalogFollowsPad(bell, { ...browsing, query: ' a002  HARBOR ~Maker ' }, ''), true);
});

test('catalog search keeps open requests searchable without an audio credit', async () => {
  const { matchesCatalog } = await import('../src/pad-map.js');
  const request = { id: 'a018', title: 'Heavy Iron Gate Creak', category: 'Mechanical', status: 'open' };
  assert.equal(matchesCatalog(request, { ...browsing, status: 'open', query: 'MECHANICAL gate' }), true);
  assert.equal(matchesCatalog(request, { ...browsing, query: 'maker' }), false);
});
