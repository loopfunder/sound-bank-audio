import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32 as nodeCrc32 } from 'node:zlib';
import test from 'node:test';
import { readZipEntries } from '../tools/remix/build-release.mjs';
import { buildStoreZip, crc32, sanitizeZipPath } from '../src/zip-builder.js';
import {
  buildPresetPatterns,
  clampBpm,
  clampGain,
  clampRate,
  createPadSettings,
  mapReadySoundsToPads,
  normalizePadKey,
  PAD_KEYS,
  rateToSemitones,
  ROW_1_KEYS,
  ROW_2_KEYS,
  SEQUENCER_PRESETS,
  STEP_COUNT,
} from '../src/pad-map.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

test('pure-JS crc32 matches Node zlib.crc32 across text and real WAV bytes', () => {
  const wavBytes = readFileSync(join(ROOT, 'seed-audio/a001.wav'));
  const samples = [
    Buffer.alloc(0),
    Buffer.from('123456789', 'utf8'),
    Buffer.from('Sound Bank Audio — CC-BY-4.0', 'utf8'),
    wavBytes,
  ];
  for (const buf of samples) {
    assert.equal(crc32(buf), nodeCrc32(buf));
  }
  assert.equal(crc32('123456789'), 0xcbf43926);
});

test('buildStoreZip produces valid PK\\x03\\x04 STORE archive verified by readZipEntries', () => {
  const wav1 = readFileSync(join(ROOT, 'seed-audio/a001.wav'));
  const wav2 = readFileSync(join(ROOT, 'seed-audio/a002.wav'));
  const license = readFileSync(join(ROOT, 'LICENSE-SOUNDS'), 'utf8');
  const manifest = JSON.stringify({ count: 2, sounds: ['a001', 'a002'] }, null, 2);

  const zipBytes = buildStoreZip([
    { name: 'pack/sounds/a001.wav', data: wav1 },
    { name: 'pack/sounds/a002.wav', data: wav2 },
    { name: 'pack/manifest.json', data: manifest },
    { name: 'pack/LICENSE-SOUNDS', data: license },
  ], { date: new Date('2026-12-06T00:00:00Z') });

  // Starts with PK\x03\x04 (local file header) and uses STORE method 0.
  assert.equal(zipBytes[0], 0x50);
  assert.equal(zipBytes[1], 0x4b);
  assert.equal(zipBytes[2], 0x03);
  assert.equal(zipBytes[3], 0x04);
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  assert.equal(view.getUint16(8, true), 0);

  // Round-trip via independent PKZIP reader (verifies CRC32, offsets, sizes, and EOCD).
  const parsed = readZipEntries(Buffer.from(zipBytes));
  assert.equal(parsed.length, 4);
  const byName = new Map(parsed.map((e) => [e.name, e.data]));
  assert.deepEqual(byName.get('pack/sounds/a001.wav'), wav1);
  assert.deepEqual(byName.get('pack/sounds/a002.wav'), wav2);
  assert.equal(byName.get('pack/manifest.json').toString('utf8'), manifest);
  assert.equal(byName.get('pack/LICENSE-SOUNDS').toString('utf8'), license);

  // Empty ZIP archive is still a valid 22-byte EOCD record.
  const emptyZip = buildStoreZip([]);
  assert.equal(emptyZip.length, 22);
  assert.deepEqual(readZipEntries(Buffer.from(emptyZip)), []);
});

test('buildStoreZip and sanitizeZipPath reject unsafe or duplicate entry paths', () => {
  assert.equal(sanitizeZipPath('/pack\\sounds/./a001.wav'), 'pack/sounds/a001.wav');
  assert.throws(() => sanitizeZipPath('../escape.wav'), /Unsafe/);
  assert.throws(() => sanitizeZipPath(''), /non-empty/);
  assert.throws(() => buildStoreZip([
    { name: 'pack/a.wav', data: 'a' },
    { name: 'pack/a.wav', data: 'b' },
  ]), /Duplicate/);
});

test('keyboard pad layout maps all ready sounds across QWERTY rows without truncation', () => {
  assert.deepEqual(ROW_1_KEYS, ['1', '2', '3', '4', '5', '6', '7', '8', '9']);
  assert.deepEqual(ROW_2_KEYS, ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O']);
  assert.equal(PAD_KEYS.length, 33);
  assert.equal(new Set(PAD_KEYS).size, 33);

  assert.equal(normalizePadKey('1'), '1');
  assert.equal(normalizePadKey('q'), 'Q');
  assert.equal(normalizePadKey('O'), 'O');
  assert.equal(normalizePadKey('a'), 'A');
  assert.equal(normalizePadKey('', 'Digit9'), '9');
  assert.equal(normalizePadKey('!', 'Digit1'), '1');
  assert.equal(normalizePadKey('œ', 'KeyQ'), 'Q');
  assert.equal(normalizePadKey('0'), null);
  assert.equal(normalizePadKey('p'), null);
  assert.equal(normalizePadKey('Escape'), null);

  const index = JSON.parse(readFileSync(join(ROOT, 'sounds/index.json'), 'utf8'));
  const readySounds = index.sounds.filter((s) => s.status === 'ready' && s.audio);
  const pads = mapReadySoundsToPads(index.sounds);
  assert.equal(pads.length, readySounds.length);
  assert.ok(pads.length >= 19);
  assert.deepEqual(pads.map((p) => p.key), PAD_KEYS.slice(0, pads.length));
  assert.equal(pads[0].row, 0);
  assert.equal(pads[0].col, 0);
  assert.equal(pads[9].row, 1);
  assert.equal(pads[9].col, 0);
  assert.ok(pads.some((p) => p.sound.id === 'a019'), 'a019 must be playable on the SFX pad');
  assert.ok(pads.some((p) => p.sound.id === 'a031'), 'a031 must be playable on the SFX pad');
  assert.ok(pads.every((p) => p.sound.status === 'ready' && p.sound.audio));
});

test('per-pad parameter clamping and sequencer presets work across all ready pads', () => {
  assert.equal(clampRate(0.1), 0.5);
  assert.equal(clampRate(3.5), 2.0);
  assert.equal(clampRate('bad'), 1.0);
  assert.equal(rateToSemitones(0.5), -12);
  assert.equal(rateToSemitones(1.0), 0);
  assert.equal(rateToSemitones(2.0), 12);

  assert.equal(clampGain(-1), 0);
  assert.equal(clampGain(2.4), 1.5);
  assert.equal(clampBpm(20), 60);
  assert.equal(clampBpm(300), 180);

  const settings = createPadSettings({ rate: 1.25, gain: 1.2, loop: true });
  assert.deepEqual(settings, { rate: 1.25, gain: 1.2, loop: true });

  const index = JSON.parse(readFileSync(join(ROOT, 'sounds/index.json'), 'utf8'));
  const padIds = mapReadySoundsToPads(index.sounds).map((p) => p.sound.id);
  assert.ok(SEQUENCER_PRESETS.length >= 3);

  for (const preset of SEQUENCER_PRESETS) {
    const patterns = buildPresetPatterns(preset, padIds, STEP_COUNT);
    assert.equal(patterns.size, padIds.length);
    let totalArmed = 0;
    for (const row of patterns.values()) {
      assert.equal(row.length, STEP_COUNT);
      totalArmed += row.filter(Boolean).length;
    }
    assert.ok(totalArmed >= 8, `preset ${preset.id} should arm at least 8 steps`);
  }
});

test('soundboard HTML and client modules contain zero innerHTML and zero external CDNs', () => {
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  for (const id of ['sfx-studio', 'live-scope-canvas', 'level-meter-canvas', 'soundboard-grid', 'pad-preview-canvas', 'step-sequencer', 'download-zip-btn']) {
    assert.ok(html.includes(`id="${id}"`), `index.html missing #${id}`);
  }
  assert.doesNotMatch(html, /fonts\.googleapis|cdn\.jsdelivr|unpkg\.com|cdnjs\.cloudflare/i);
  for (const file of ['src/app.js', 'src/pad-engine.js', 'src/pad-map.js', 'src/zip-builder.js']) {
    const src = readFileSync(join(ROOT, file), 'utf8');
    assert.equal(src.includes('innerHTML'), false, `${file} must not use innerHTML`);
  }
});
