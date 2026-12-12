import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspectAudio } from '../tools/desk-check/inspectors/audio.mjs';

const tool = fileURLToPath(new URL('../tools/listen.mjs', import.meta.url));
const seed = readFileSync(new URL('../seed-audio/a001.wav', import.meta.url));

function session(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'listening-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const run = (...args) => spawnSync(process.execPath, [tool, ...args], { cwd, encoding: 'utf8' });
  function listen(input) {
    if (input) writeFileSync(join(cwd, 'mix 1.wav'), input);
    const { status, stdout, stderr } = run(input ? 'mix 1.wav' : '--demo');
    assert.equal(status, 0, stderr);
    if (input) assert.deepEqual(readFileSync(join(cwd, 'mix 1.wav')), input);
    const dir = join(cwd, stdout.match(/scratch[\\/]listen-[\w-]+/)[0]);
    const read = name => readFileSync(join(dir, name + '.wav'));
    const decode = name => inspectAudio(read(name), { captureSamples: true, wavOnly: true });
    return { dir, read, decode, stdout };
  }
  return { cwd, run, listen };
}

// A short stereo float fixture with exactly known first, last and mono samples.
function stereo(frames) {
  const wav = Buffer.alloc(44 + frames.length * 8);
  seed.copy(wav, 0, 0, 44);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.writeUInt16LE(3, 20);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(44100 * 8, 28);
  wav.writeUInt16LE(8, 32);
  wav.writeUInt16LE(32, 34);
  wav.writeUInt32LE(wav.length - 44, 40);
  frames.flat().forEach((v, i) => wav.writeFloatLE(v, 44 + 4 * i));
  return wav;
}

test('repeat preserves the join and mono compares against the original at one gain', t => {
  const result = session(t).listen(stereo([[0.5, 0], [0, 0], [-0.25, 0]]));
  const { samples: [left, right], sampleRate } = result.decode('repeat');
  assert.equal(sampleRate, 44100);
  assert.deepEqual([...left], [0.5, 0, -0.25, 0.5, 0, -0.25]);
  assert.ok(right.every(v => v === 0));
  const mono = result.decode('mono');
  assert.equal(mono.frames, 6 + 44100 / 4);
  assert.deepEqual([...mono.samples[0].slice(0, 3)], [0.5, 0, -0.25]);
  assert.ok(mono.samples[0].slice(3, -3).every(v => v === 0));
  for (const channel of mono.samples) assert.deepEqual([...channel.slice(-3)], [0.25, 0, -0.125]);
  assert.match(result.stdout, /-3\.01 dB/);
  assert.match(result.stdout, /wrap.*0\.75/);
});

test('a cancelling stereo pair differs from a silent source, even with hot float samples', t => {
  const { listen } = session(t);
  const hot = listen(stereo([[2, -2], [-1, 1]]));
  assert.match(hot.stdout, /silent fold/i);
  assert.match(hot.stdout, /\+6\.02 dBFS/);
  assert.ok(Math.abs(hot.decode('mono').peakLinear - 0.8) < 0.0001);
  assert.ok(hot.decode('mono').samples.every(ch => ch.slice(-2).every(x => x === 0)));
  const quiet = listen(stereo([[0, 0], [0, 0]]));
  assert.match(quiet.stdout, /silent source/i);
  assert.doesNotMatch(quiet.stdout, /NaN|Infinity|silent fold/);
});

test('a mono seed needs only a repeat, and rerunning cannot overwrite a previous listen', t => {
  const { listen } = session(t);
  const first = listen(seed);
  const second = listen(seed);
  assert.notEqual(first.dir, second.dir);
  assert.deepEqual(readdirSync(first.dir), ['repeat.wav']);
  assert.equal(first.decode('repeat').frames, inspectAudio(seed).frames * 2);
  assert.deepEqual(first.read('repeat'), second.read('repeat'));
});

test('help describes both entry points without creating audio', t => {
  const { run, cwd } = session(t);
  const { stdout, status } = run('--help');
  assert.equal(status, 0);
  assert.match(stdout, /--demo/);
  assert.match(stdout, /\.wav/);
  assert.equal(existsSync(join(cwd, 'scratch')), false);
});

test('bad input gives an actionable error without creating a preview directory', t => {
  const { cwd, run } = session(t);
  writeFileSync(join(cwd, 'bad.wav'), stereo([[NaN, 1]]));
  const invalid = run('bad.wav');
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /NaN/);
  assert.match(run().stderr, /usage/i);
  assert.equal(existsSync(join(cwd, 'scratch')), false);
});

test('the latch study keeps the initial contact identical and adds a later return', t => {
  const { listen } = session(t);
  const take = listen();
  assert.deepEqual(take.read('layers'), listen().read('layers'));
  const study = take.decode('layers');
  assert.equal(study.sampleRate, 48000);
  assert.equal(study.channels, 2);
  assert.equal(study.durationMs, 1750);
  assert.ok(study.peakLinear > 0.1 && study.peakLinear < 0.8);
  for (const ch of study.samples) {
    const range = (start, end) => ch.slice(48 * start, 48 * end);
    const peak = (start, end) => Math.max(...range(start, end).map(Math.abs));
    assert.equal(peak(0, 60), 0);
    assert.ok(peak(60, 66) > 0.1);
    assert.deepEqual(range(60, 66), range(1060, 1066));
    assert.equal(peak(750, 1000), 0);
    assert.ok(peak(1148, 1160) > 0.06 && peak(1148, 1160) > 5 * peak(148, 160));
    const slide = range(1122, 1141);
    assert.ok(slide.some((v, i) => i && Math.abs(v - slide[i - 1]) > 0.025));
    assert.ok(peak(1148, 1195) < peak(1060, 1107));
    assert.equal(ch.at(-1), 0);
  }
  assert.equal(take.decode('repeat').durationMs, 1500);
  assert.deepEqual(take.decode('mono').samples[0].slice(0, 36000), study.samples[0].slice(48000));
});
