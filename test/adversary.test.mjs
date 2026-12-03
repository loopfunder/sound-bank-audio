import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { verifySoundManifest } from '../tools/desk-check/audio-asset.mjs';
import { fetchManifestAssets } from '../tools/desk-check/assets-fetch.mjs';
import { evaluateGate } from '../tools/desk-check/gate.mjs';
import { runTemplateCheck } from '../tools/desk-check/template-check.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const item = (id) => JSON.parse(readFileSync(join(root, 'desk/items', id + '.json')));
const project = JSON.parse(readFileSync(join(root, 'desk/project.json')));
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const licence = 'CC-BY-4.0';

function manifest(bytes, slot = 'a004') {
  return {
    format: 'loopfunder-asset-manifest-v1', slot, title: 'Test sound', licence,
    provenance: { origin: 'synthesized', generator: 'adversary', attested_original: true },
    assets: [{ role: 'primary-audio', sha256: hash(bytes), bytes: bytes.length, media_type: 'audio/wav', licence, filename: 'sound.wav' }],
  };
}

function check(bytes, { id = 'a004', spec = item(id).spec, doc = manifest(bytes, id), raw = JSON.stringify(doc) } = {}) {
  return verifySoundManifest({ itemId: id, spec, manifestText: raw, audioBuffer: bytes });
}

function chunk(tag, bytes) {
  const header = Buffer.alloc(8);
  header.write(tag, 0, 'latin1');
  header.writeUInt32LE(bytes.length, 4);
  return Buffer.concat([header, bytes, Buffer.alloc(bytes.length % 2)]);
}

function wave(chunks) {
  const head = Buffer.from('RIFF0000WAVE');
  const bytes = Buffer.concat([head, ...chunks]);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  return bytes;
}

function pcm({ rate = 48000, frames = rate / 4, channels = 1, bits = 16, float = false,
  sample = (frame) => 0.24 * Math.sin(2 * Math.PI * frame / 123) * Math.exp(-frame / frames) } = {}) {
  const fmt = Buffer.alloc(16);
  const align = channels * bits / 8;
  fmt.writeUInt16LE(float ? 3 : 1, 0);
  fmt.writeUInt16LE(channels, 2);
  fmt.writeUInt32LE(rate, 4);
  fmt.writeUInt32LE(rate * align, 8);
  fmt.writeUInt16LE(align, 12);
  fmt.writeUInt16LE(bits, 14);
  const data = Buffer.alloc(frames * align);
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < channels; c++) {
      const p = f * align + c * bits / 8;
      const value = sample(f, c);
      if (float) data.writeFloatLE(value, p);
      else data.writeIntLE(Math.round(Math.max(-1, Math.min(1 - 2 ** (1 - bits), value)) * 2 ** (bits - 1)), p, bits / 8);
    }
  }
  return wave([chunk('fmt ', fmt), chunk('data', data)]);
}

function changed(bytes, modify) {
  const copy = Buffer.from(bytes);
  modify(copy);
  return copy;
}

// Independent reference for the documented WAV and numerical contract. Work from a
// DataView and a chunk directory, then derive per-channel moments in separate passes.
function referenceWav(bytes, spec) {
  if (bytes.length < 44 || bytes.length > Math.min(5242880, spec.max_asset_bytes)) return false;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (p) => v.getUint32(p);
  const word = (p) => v.getUint16(p, true);
  const size = (p) => v.getUint32(p, true);
  if (tag(0) !== 0x52494646 || tag(8) !== 0x57415645 || size(4) !== bytes.length - 8) return false;
  const directory = new Map();
  for (let p = 12; p < bytes.length;) {
    if (bytes.length - p < 8) return false;
    const id = tag(p);
    const n = size(p + 4);
    const next = p + 8 + n + n % 2;
    if (next > bytes.length || n % 2 && v.getUint8(next - 1) !== 0) return false;
    if (id === 0x706c7374 || id === 0x736c6e74 || id === 0x4c495354 && n >= 4 && tag(p + 8) === 0x7761766c) return false;
    const essential = id === 0x66616374 || id === 0x666d7420 || id === 0x64617461;
    if (essential && directory.has(id)) return false;
    if (essential) directory.set(id, [p + 8, n]);
    p = next;
  }
  const formatChunk = directory.get(0x666d7420);
  const dataChunk = directory.get(0x64617461);
  if (!formatChunk || !dataChunk) return false;
  const [start, fmtBytes] = formatChunk;
  const [data, dataBytes] = dataChunk;
  if (fmtBytes < 16 || start > data) return false;
  const kind = word(start);
  const channels = word(start + 2);
  const rate = size(start + 4);
  const bits = word(start + 14);
  const bytesPerSample = bits / 8;
  const stride = bytesPerSample * channels;
  if (!(kind === 1 && [16, 24, 32].includes(bits) || kind === 3 && bits === 32)) return false;
  if (fmtBytes !== 16 && (fmtBytes < 18 || word(start + 16) !== fmtBytes - 18)) return false;
  if (![44100, 48000].includes(rate) || !spec.sample_rates.includes(rate)) return false;
  if (channels < 1 || channels > Math.min(2, spec.max_channels)) return false;
  if (word(start + 12) !== stride || size(start + 8) !== stride * rate || !dataBytes || dataBytes % stride) return false;
  const frames = dataBytes / stride;
  const fact = directory.get(0x66616374);
  if (fact && (fact[1] < 4 || size(fact[0]) !== frames)) return false;
  if (frames * 1000 < spec.min_duration_ms * rate || frames * 1000 > spec.max_duration_ms * rate) return false;
  const ages = Array.from({ length: channels }, (_, ch) => {
    let peak = 0;
    let sum = 0;
    let power = 0;
    for (let p = data + ch * bytesPerSample; p < data + dataBytes; p += stride) {
      let x;
      if (kind === 3) x = v.getFloat32(p, true);
      else if (bits === 24) x = (v.getInt8(p + 2) * 65536 + word(p)) / 8388608;
      else if (bits === 16) x = v.getInt16(p, true) / 32768;
      else x = v.getInt32(p, true) / 2147483648;
      if (!Number.isFinite(x)) return null;
      peak = Math.max(peak, Math.abs(x));
      sum += x;
      power += x ** 2;
    }
    return { peak, bias: Math.abs(sum / frames), power: power / frames };
  });
  if (ages.some((ch) => ch === null)) return false;
  const peak = Math.max(...ages.map((ch) => ch.peak));
  const bias = Math.max(...ages.map((ch) => ch.bias));
  const meanPower = ages.reduce((sum, ch) => sum + ch.power, 0) / channels;
  return peak >= 10 ** (spec.min_peak_dbfs / 20) && peak <= 10 ** (spec.max_peak_dbfs / 20) &&
    meanPower >= 10 ** ((spec.min_lufs + 0.691) / 10) && meanPower <= 10 ** ((spec.max_lufs + 0.691) / 10) &&
    bias <= spec.max_dc_offset;
}

test('independent WAV verdicts agree on 792 reproducible generated cases', () => {
  const failures = [];
  let accepted = 0;
  let cases = 0;
  for (let n = 0; n < 792; n++) {
    const id = 'a' + String(1 + n % 33).padStart(3, '0');
    const spec = item(id).spec;
    const variant = Math.floor(n / 33);
    const rate = variant % 2 ? 44100 : 48000;
    const channels = 1 + ((n >>> 1) & 1);
    const bits = [16, 24, 32][Math.floor(n / 2) % 3];
    const low = Math.ceil(spec.min_duration_ms * rate / 1000);
    const high = Math.floor(spec.max_duration_ms * rate / 1000);
    const frames = [low, low - 1, high, high + 1, low + (n * 319) % (high - low)][variant % 5];
    const amplitude = [0.3, 0.17, 0.001, 0.96, 0.42, 0.27][Math.floor(n / 3) % 6];
    let bytes = pcm({
      rate, channels, bits, frames, float: bits === 32 && n % 2 === 1,
      sample: (f, c) => {
        const bias = variant === 17 ? (c === 0 ? 0.1 : -0.1) : 0;
        return amplitude * Math.cos(f * (0.037 + (n % 37) / 2500)) * Math.exp(-f / frames) + bias;
      },
    });
    if (variant === 19) bytes = changed(bytes, (b) => b.writeUInt32LE(b.length, 4));
    if (variant === 20) bytes = changed(bytes, (b) => b.writeUInt16LE(0, 32));
    if (variant === 21) bytes = changed(bytes, (b) => b.writeUInt32LE(rate + 1, 24));
    if (variant === 22) bytes = bytes.subarray(0, -1);
    if (variant === 23) bytes = changed(bytes, (b) => b.writeUInt32LE(0x7fc00000, 44));
    const { min_crest_db: _c, min_env_cv: _e, min_active_windows: _w, min_flatness: _f1, max_flatness: _f2, ...techSpec } = spec;
    const expected = referenceWav(bytes, techSpec);
    const actual = check(bytes, { id, spec: techSpec });
    cases++;
    accepted += Number(expected);
    if (actual.accepted !== expected) failures.push({ n, id, variant, expected, reason: actual.reason });
  }
  assert.equal(cases, 792);
  assert.ok(accepted > 100 && cases - accepted > 100);
  assert.equal(failures.length, 0, JSON.stringify({ accepted, mismatches: failures.length, examples: failures.slice(0, 12) }));
});

test('acoustic profile rejects steady tones as surf/gravel, white noise as music box, and silence-padded bursts', () => {
  // Steady 440 Hz sine wave -> rejected for Coastal Surf (a028) and Gravel Footstep (a008)
  const steadySurf = pcm({ rate: 48000, frames: 48000 * 3, sample: (f) => 0.25 * Math.sin(2 * Math.PI * 440 * f / 48000) });
  assert.equal(check(steadySurf, { id: 'a028' }).accepted, false);
  const steadyStep = pcm({ rate: 48000, frames: 48000 * 0.4, sample: (f) => 0.25 * Math.sin(2 * Math.PI * 440 * f / 48000) });
  assert.equal(check(steadyStep, { id: 'a008' }).accepted, false);

  // Pure white noise -> rejected for Grand Mechanical Music Box Phrase (a033)
  let s = 1234567;
  const rand = () => { s = (Math.imul(1664525, s) + 1013904223) >>> 0; return (s / 0xffffffff) * 2 - 1; };
  const noiseBox = pcm({ rate: 48000, frames: 48000 * 3, sample: () => 0.35 * rand() });
  assert.equal(check(noiseBox, { id: 'a033' }).accepted, false);

  // Silence-padded tiny burst -> rejected for Showcase slots (a028, a033)
  const silencePadded = pcm({
    rate: 48000, frames: 48000 * 3,
    sample: (f) => (f >= 48000 && f < 48000 + 2400) ? 0.5 * Math.sin(2 * Math.PI * 880 * f / 48000) : 0,
  });
  assert.equal(check(silencePadded, { id: 'a033' }).accepted, false);

  // Anti-phase stereo (L = +noise, R = -noise) + tiny modulated sine carrier -> MUST NOT bypass flatness check on tonal slot a033
  let s2 = 9876543;
  const rand2 = () => { s2 = (Math.imul(1664525, s2) + 1013904223) >>> 0; return (s2 / 0xffffffff) * 2 - 1; };
  const antiPhaseNoise = pcm({
    rate: 48000, channels: 2, frames: 48000 * 3,
    sample: (f, c) => {
      const carrier = 0.01 * Math.sin(2 * Math.PI * 440 * f / 48000) * (0.2 + 0.8 * Math.sin(2 * Math.PI * 2 * f / 48000) ** 2);
      const n = 0.35 * rand2() * (0.4 + 0.6 * Math.sin(2 * Math.PI * 1.5 * f / 48000) ** 2);
      return c === 0 ? carrier + n : carrier - n;
    },
  });
  assert.equal(check(antiPhaseNoise, { id: 'a033' }).accepted, false);
});

test('a WAV manifest cannot admit an Ogg identification header', () => {
  const bytes = Buffer.alloc(48);
  bytes.write('OggS');
  bytes.write('OpusHead', 27);
  bytes[36] = 1;
  bytes.writeUInt32LE(48000, 39);
  assert.equal(check(bytes).accepted, false);
});

test('reject ambiguous RIFF containers and inconsistent format headers', () => {
  const good = pcm();
  const fmt = good.subarray(12, 36);
  const data = good.subarray(36);
  const cases = {
    'high-bit RIFF alias': changed(good, (b) => { b[0] |= 128; }),
    'high-bit fmt alias': changed(good, (b) => { b[12] |= 128; }),
    'high-bit data alias': changed(good, (b) => { b[36] |= 128; }),
    'incorrect RIFF size': changed(good, (b) => b.writeUInt32LE(4, 4)),
    'RIFF with extra bytes': Buffer.concat([good, Buffer.of(0)]),
    'partial header inside RIFF': wave([fmt, data, Buffer.of(0)]),
    'incorrect block alignment': changed(good, (b) => b.writeUInt16LE(1, 32)),
    'incorrect byte rate': changed(good, (b) => b.writeUInt32LE(1, 28)),
    'truncated chunk': changed(good, (b) => b.writeUInt32LE(0xffffffff, 40)),
    'partial sample frame': wave([fmt, chunk('data', data.subarray(8, -1))]),
    'incorrect extension size': wave([chunk('fmt ', Buffer.concat([fmt.subarray(8), Buffer.of(7, 0)])), data]),
    'duplicate fmt': wave([fmt, fmt, data]),
    'silent first data chunk': wave([fmt, chunk('data', Buffer.alloc(data.length - 8)), data]),
    'data before format': wave([data, fmt]),
    'nonzero odd pad byte': wave([fmt, data, changed(chunk('JUNK', Buffer.of(0)), (b) => { b[9] = 1; })]),
    'contradictory fact': wave([fmt, chunk('fact', Buffer.alloc(4)), data]),
    'multiple fact chunks': wave([fmt, chunk('fact', Buffer.from([224, 46, 0, 0])), chunk('fact', Buffer.from([224, 46, 0, 0])), data]),
    'alternate playback list': wave([fmt, chunk('LIST', Buffer.from('wavl')), data]),
    'playlist replaces actual clip': wave([fmt, chunk('plst', Buffer.alloc(4)), data]),
    'missing odd pad byte': wave([fmt, data, chunk('JUNK', Buffer.of(0)).subarray(0, -1)]),
  };
  for (const [name, bytes] of Object.entries(cases)) {
    assert.equal(check(bytes).accepted, false, name);
  }
  assert.equal(check(wave([chunk('JUNK', Buffer.of(1)), fmt, chunk('LIST', Buffer.from('INFO')),
    chunk('fact', Buffer.from([224, 46, 0, 0])), data])).accepted, true);
});

test('honest boundary WAVs cover both rates, channel counts, integer bit depths, float and odd data padding', () => {
  for (const rate of [44100, 48000]) {
    for (const channels of [1, 2]) {
      for (const [bits, float] of [[16, false], [24, false], [32, false], [32, true]]) {
        for (const ms of [150, 600]) {
          const bytes = pcm({ rate, channels, bits, float, frames: rate * ms / 1000 });
          assert.equal(check(bytes).accepted, true, JSON.stringify({ rate, channels, bits, float, ms }));
        }
      }
    }
  }
  for (const value of [NaN, Infinity, -Infinity]) {
    const bad = changed(pcm({ bits: 32, float: true }), (b) => b.writeFloatLE(value, 44));
    assert.equal(check(bad).accepted, false, String(value));
  }
  assert.equal(check(pcm({ channels: 3 })).accepted, false);
  assert.equal(check(pcm({ rate: 32000 })).accepted, false);
  assert.equal(check(changed(pcm(), (b) => b.writeUInt16LE(3, 20))).accepted, false);
});

test('near-threshold peak, duration, loudness and DC use unrounded measurements', () => {
  const sine = (f) => Math.sin(f * Math.PI / 24);
  const cases = [
    ['minimum duration', pcm({ frames: 7199 }), false],
    ['maximum duration', pcm({ frames: 28801 }), false],
    ['minimum peak', pcm({ sample: (f) => 10 ** (-18.004 / 20) * sine(f) }), false],
    ['maximum peak', pcm({ sample: (f) => 10 ** (-0.496 / 20) * sine(f) * (f < 1200) }), false],
    ['per-channel DC', pcm({ channels: 2, sample: (f, c) => 0.21 * sine(f) + (c ? 0.12 : -0.12) }), false],
    ['DC rounding', pcm({ sample: (f) => 0.24 * sine(f) + 0.02004 }), false],
    ['DC just inside', pcm({ sample: (f) => 0.24 * sine(f) + 0.01996 }), true],
  ];
  for (const [name, bytes, expected] of cases) assert.equal(check(bytes).accepted, expected, name);
  for (const [limit, adjustment] of [['min_lufs', -0.004], ['max_lufs', 0.004]]) {
    const spec = { ...item('a004').spec, min_peak_dbfs: -30, min_lufs: -25, max_lufs: -12 };
    const amplitude = Math.SQRT2 * 10 ** ((spec[limit] + 0.691 + adjustment) / 20);
    const bytes = pcm({ bits: 32, float: true, sample: (f) => amplitude * sine(f) });
    assert.equal(check(bytes, { spec }).accepted, false, limit);
    const inside = pcm({ bits: 32, float: true, sample: (f) => amplitude * 10 ** (-2 * adjustment / 20) * sine(f) });
    assert.equal(check(inside, { spec }).accepted, true, limit);
  }
});

test('manifest requires exact schema and printable, well-formed text', () => {
  const audio = pcm();
  const edit = (modify) => {
    const doc = manifest(audio);
    modify(doc, doc.assets[0], doc.provenance);
    return check(audio, { doc });
  };
  const reject = {
    'wrong format': (d) => { d.format = 'other'; },
    'wrong slot': (d) => { d.slot = 'a005'; },
    'non-printed title': (d) => { d.title = 'Bad\u0007title'; },
    'line separator': (d) => { d.title = 'Line\u2028break'; },
    'bidi override': (d) => { d.title = 'Title\u202e'; },
    'isolated surrogate': (d) => { d.title = 'Title\ud800'; },
    'noncharacter title': (d) => { d.title = 'Title\uffff'; },
    'overlong title': (d) => { d.title = 'a'.repeat(101); },
    'whitespace title': (d) => { d.title = '    '; },
    'unapproved manifest licence': (d) => { d.licence = 'MIT'; },
    'unapproved asset licence': (_, a) => { a.licence = 'Apache-2.0'; },
    'empty assets': (d) => { d.assets = []; },
    'extra asset': (d, a) => { d.assets.push({ ...a, role: 'alternate' }); },
    'role': (_, a) => { a.role = 'sound'; },
    'array role': (_, a) => { a.role = [a.role]; },
    'uppercase hash': (_, a) => { a.sha256 = a.sha256.toUpperCase(); },
    'short hash': (_, a) => { a.sha256 = a.sha256.slice(1); },
    'wrong hash': (_, a) => { a.sha256 = 'f'.repeat(64); },
    'array hash': (_, a) => { a.sha256 = [a.sha256]; },
    'wrong bytes': (_, a) => { a.bytes++; },
    'fractional bytes': (_, a) => { a.bytes += 0.5; },
    'zero bytes': (_, a) => { a.bytes = 0; },
    'string bytes': (_, a) => { a.bytes = String(a.bytes); },
    'media type': (_, a) => { a.media_type = 'audio/ogg'; },
    'traversal filename': (_, a) => { a.filename = '../sound.wav'; },
    'backslash filename': (_, a) => { a.filename = 'folder\\sound.wav'; },
    'empty filename': (_, a) => { a.filename = ''; },
    'overlong filename': (_, a) => { a.filename = 'a'.repeat(97); },
    'dot filename': (_, a) => { a.filename = '.wav'; },
    'raw provenance': (d) => { d.provenance = []; },
    'non-string origin': (_, a, p) => { p.origin = ['synthesized']; },
    'missing origin': (_, a, p) => { delete p.origin; },
    'false attestation': (_, a, p) => { p.attested_original = false; },
    'string attestation': (_, a, p) => { p.attested_original = 'true'; },
    'bad notes': (_, a, p) => { p.notes = { wrong: 1 }; },
    'non-string generator': (_, a, p) => { p.generator = 5; },
    'unknown field': (d) => { d.other = true; },
    'unknown provenance field': (_, a, p) => { p.other = true; },
    'unknown asset field': (_, a) => { a.other = true; },
  };
  const missed = Object.entries(reject).filter(([, modify]) => edit(modify).accepted).map(([name]) => name);
  assert.deepEqual(missed, []);
  assert.equal(edit((d, a, p) => {
    d.title = '雨';
    a.filename = 'a'.repeat(96);
    delete p.generator;
    p.notes = 'A real sound.\nRecorded outdoors.';
  }).accepted, true);
  assert.equal(edit((d) => { d.title = ' Rain 🌧'.trim() + '雨'.repeat(94); }).accepted, true);
  assert.equal(edit((d) => { d.title = '🌧'.repeat(100); }).accepted, true);
});

test('manifest parser rejects duplicate keys, deep input and malformed JSON cleanly', () => {
  const audio = pcm();
  const text = JSON.stringify(manifest(audio));
  for (const raw of [
    text.replace('"slot":', '"slot":"a033","sl\\u006ft":'),
    text.replace('"bytes":', '"bytes":0,"bytes":'),
    text.replace(String(audio.length), String(audio.length) + '.00000000000000001'),
    text.replace('"origin":', '"origin":"captured","origin":'),
    text.replace('"title":"Test sound"', '"title":' + '['.repeat(6000) + '0' + ']'.repeat(6000)),
    text.slice(0, -1), '', 'null', '[]', '\ufeff' + text,
  ]) assert.equal(check(audio, { raw }).accepted, false);
});

test('UTF-8 byte boundary is enforced by both gate and checker', () => {
  const audio = pcm();
  const doc = manifest(audio);
  doc.provenance.notes = 'é'.repeat(7700);
  const text = JSON.stringify(doc);
  const exact = text + ' '.repeat(16384 - Buffer.byteLength(text));
  const gate = (bytes) => evaluateGate({
    project, nameStatus: 'A\0sounds/a004.json\0', title: 'a004', pr: {}, seedIds: ['a001', 'a002', 'a003'],
    git: { entryAt: () => ({ mode: '100644', type: 'blob', oid: 'a'.repeat(40) }), existsOnBase: () => false,
      size: () => bytes.length, read: () => bytes },
  });
  assert.equal(gate(Buffer.from(exact)).ok, true);
  assert.equal(gate(Buffer.from(exact + ' ')).ok, false);
  assert.equal(gate(Buffer.concat([Buffer.of(0xc0, 0xaf), Buffer.from(text)])).ok, false);
  assert.equal(gate(Buffer.concat([Buffer.of(0xef, 0xbb, 0xbf), Buffer.from(text)])).ok, false);
  assert.equal(gate(Buffer.from(text + '\0')).ok, false);
  assert.equal(check(audio, { raw: exact }).accepted, true);
  assert.equal(check(audio, { raw: exact + ' ' }).accepted, false);
});

test('asset maximum is inclusive and a large chunk table has bounded cost', () => {
  const good = pcm();
  const zeroChunks = Buffer.alloc(8 * 620000);
  for (let p = 0; p < zeroChunks.length; p += 8) zeroChunks.write('JUNK', p);
  const max = wave([zeroChunks, chunk('JUNK', Buffer.alloc(5242880 - good.length - zeroChunks.length - 8)), good.subarray(12)]);
  assert.equal(max.length, 5242880);
  const start = performance.now();
  assert.equal(check(max).accepted, true);
  assert.equal(check(wave([max.subarray(12), chunk('JUNK', Buffer.alloc(0))])).accepted, false);
  assert.ok(performance.now() - start < 20000);
});

test('quarantine parsing rejects out-of-contract manifests before requesting bytes', async (t) => {
  const folder = mkdtempSync(join(root, '.adversary-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const audio = pcm();
  const doc = manifest(audio);
  const manifestPath = join(folder, 'submission.json');
  const options = {
    manifestPath, outDir: folder, quarantineOrigin: 'https://quarantine.example',
    allowedMediaTypes: ['audio/wav'], maxAssetBytes: 5242880, maxTotalBytes: 5242880,
    expectedSlot: 'a004',
    fetchImpl: () => { assert.fail('malformed manifest reached the fetch stage'); },
  };
  writeFileSync(manifestPath, JSON.stringify(doc).replace('"slot":', '"slot":"a005","slot":'));
  await assert.rejects(fetchManifestAssets(options), /duplicate/);
  writeFileSync(manifestPath, JSON.stringify({ ...doc, licence: 'MIT' }));
  await assert.rejects(fetchManifestAssets(options), /licence/);
  writeFileSync(manifestPath, JSON.stringify({ ...doc, slot: 'a005' }));
  await assert.rejects(fetchManifestAssets(options), /slot/);
});

test('quarantine has an abort deadline that covers a response body that never completes', async (t) => {
  const folder = mkdtempSync(join(root, '.adversary-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const manifestPath = join(folder, 'submission.json');
  writeFileSync(manifestPath, JSON.stringify(manifest(pcm())));
  await assert.rejects(fetchManifestAssets({
    manifestPath, outDir: folder, quarantineOrigin: 'https://quarantine.example', expectedSlot: 'a004',
    timeoutMs: 35,
    fetchImpl: async (_, { signal }) => {
      assert.ok(signal instanceof AbortSignal, 'fetch needs an abort signal');
      return new Response(new ReadableStream({
        start(controller) {
          signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
        },
      }));
    },
  }), /timeout/i);
});

test('local verifier finds the declared digest even when an unrelated witness occupies the slot', async (t) => {
  const folder = mkdtempSync(join(root, '.adversary-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const audio = pcm();
  const doc = manifest(audio);
  for (const dir of ['desk/items', 'witnesses', 'scratch/assets']) mkdirSync(join(folder, dir), { recursive: true });
  writeFileSync(join(folder, 'desk/items/a004.json'), JSON.stringify(item('a004')));
  writeFileSync(join(folder, 'witnesses/a004.wav'), Buffer.alloc(100, 1));
  writeFileSync(join(folder, 'scratch/assets', doc.assets[0].sha256), audio);
  const result = await runTemplateCheck({ root: folder, itemId: 'a004', text: JSON.stringify(doc) });
  assert.equal(result.accepted, true, result.reason);
});

test('sandbox CLI rejects malformed UTF-8, oversized manifests and oversized staged audio', (t) => {
  const folder = mkdtempSync(join(root, '.adversary-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const audio = pcm();
  const doc = manifest(audio);
  for (const dir of ['input', 'out', 'assets']) mkdirSync(join(folder, dir));
  const target = join(folder, 'input/submission.json');
  const staged = join(folder, 'assets', doc.assets[0].sha256);
  const cases = [
    [Buffer.of(0xff), audio, /UTF-8/],
    [JSON.stringify(doc) + ' '.repeat(16384), audio, /too large/],
    [JSON.stringify(doc), Buffer.alloc(audio.length + 1), /too large/],
  ];
  for (const [text, data, reason] of cases) {
    writeFileSync(target, text);
    writeFileSync(staged, data);
    const run = spawnSync(process.execPath, [join(root, 'tools/desk-check/sandbox-entry.mjs')], {
      timeout: 3000,
      env: { DESK_INPUT_DIR: join(folder, 'input'), DESK_ASSETS_DIR: join(folder, 'assets'),
        DESK_OUT_DIR: join(folder, 'out'), DESK_BASE_DIR: root, DESK_ITEM_ID: 'a004' },
    });
    assert.ifError(run.error);
    assert.equal(run.status, 1);
    const verdict = JSON.parse(readFileSync(join(folder, 'out/sandbox-verdict.json')));
    assert.equal(verdict.accepted, false);
    assert.match(verdict.reason, reason);
  }
});

test('reject seed audio reused in other slots, including common lossless disguises', () => {
  const a001 = readFileSync(join(root, 'seed-audio/a001.wav'));
  const source = (f) => a001.readInt16LE(44 + f * 2) / 32768;
  const size = (a001.length - 44) / 2;
  const repacked = wave([chunk('JUNK', Buffer.from('different metadata')), a001.subarray(12)]);
  const transformed = pcm({
    rate: 44100, bits: 24, channels: 2, frames: size + 445,
    sample: (f, c) => f < 167 || f >= 167 + size ? 0 : (c === 0 ? -0.8 : -0.65) * source(size - 1 - (f - 167)),
  });
  const resampled = pcm({
    rate: 48000, float: true, bits: 32, frames: Math.floor(size * 48000 / 44100) + 876,
    sample: (f) => {
      const x = (f - 483) * 44100 / 48000;
      if (x < 0 || x >= size - 1) return 0;
      const i = Math.floor(x);
      return 0.85 * (source(i) + (x - i) * (source(i + 1) - source(i)));
    },
  });
  const cropped = pcm({
    rate: 44100, frames: size - 2000, sample: (f) => source(f + 1110),
  });
  const spedUp = pcm({
    rate: 48000, frames: 12000,
    sample: (f) => {
      const x = f * 1.02 * 44100 / 48000;
      if (x >= size - 1) return 0;
      const i = Math.floor(x);
      return 0.8 * (source(i) + (x - i) * (source(i + 1) - source(i)));
    },
  });
  for (const bytes of [a001, repacked, transformed, resampled, cropped, spedUp]) {
    assert.match(check(bytes).reason ?? '', /seed a001/);
  }
  assert.equal(check(a001, { id: 'a001' }).accepted, true);
});

test('reject an inaudible Nyquist signal and a sub-millisecond burst padded to length', () => {
  const nyquist = pcm({ sample: (f) => f % 2 ? 0.25 : -0.25 });
  const padded = pcm({ frames: 7200, sample: (f) => f >= 100 && f < 124 ? (f % 2 ? 0.9 : -0.9) : 0 });
  assert.match(check(nyquist).reason ?? '', /Nyquist/);
  assert.match(check(padded).reason ?? '', /burst/);
  const ultrasonic = pcm({ sample: (f) => 0.25 * Math.sin(Math.PI * 0.94 * f) });
  assert.match(check(ultrasonic).reason ?? '', /Nyquist/);
  const audible = pcm({ sample: (f) => 0.22 * Math.sin(Math.PI * 0.83 * f) });
  assert.equal(check(audible).accepted, true);
});

test('CI setup launches the configured checker as an executable and caps the two inspection stages', () => {
  const dockerfile = readFileSync(join(root, 'Dockerfile.sandbox'), 'utf8');
  const workflow = readFileSync(join(root, '.github/workflows/desk-check.yml'), 'utf8');
  assert.doesNotMatch(dockerfile, /^ENTRYPOINT .*node/m);
  assert.ok(project.sandbox.timeout_seconds <= 10);
  assert.match(workflow, /node base\/tools\/desk-check\/assets-fetch\.mjs/);
});

test('a manifest-only Pages checkout can catalogue an already-checked contribution', async (t) => {
  const { buildRegistry, checkPublishedManifest } = await import('../tools/registry/registry.mjs');
  const folder = mkdtempSync(join(root, '.adversary-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const dir of ['desk/items', 'sounds']) mkdirSync(join(folder, dir), { recursive: true });
  writeFileSync(join(folder, 'desk/items/a004.json'), JSON.stringify(item('a004')));
  const doc = manifest(pcm());
  const path = join(folder, 'sounds/a004.json');
  writeFileSync(path, JSON.stringify(doc));
  const config = { stage: 'audio-asset', catalog: 'sounds', index: 'sounds/index.json', seedIds: ['a001', 'a002', 'a003'] };
  let built = 0;
  const build = () => buildRegistry({ root: folder, project, config,
    check: (submission) => checkPublishedManifest(submission, config), build: () => ++built });
  assert.equal(await build(), 1);
  doc.assets[0].licence = 'MIT';
  writeFileSync(path, JSON.stringify(doc));
  await assert.rejects(build, /licence/);
  assert.equal(built, 1);
});

test('the local CLI never silently substitutes an unsandboxed check for --docker', () => {
  const run = spawnSync(process.execPath, ['tools/desk-check/local.mjs', 'sounds/a001.json', '--docker'], { cwd: root, encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stdout, /unknown option.*--docker/i);
});
