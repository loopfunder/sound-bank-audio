import assert from 'node:assert/strict';
import test from 'node:test';
import { mediaDurationIndex, mediaDurationMs, registryFacts, unmeasuredNote } from '../src/sound-facts.js';

const audio = {
  author: '~fixture-maker',
  licence: 'CC-BY-4.0',
  provenance: { origin: 'recorded', generator: 'Fixture recorder' },
  sha256: 'ab'.repeat(32),
  stats: null,
};

test('hosted audio without registry measurements keeps its attribution and omits unknown values', () => {
  const { rows, missing, needsMediaDuration } = registryFacts({
    ...audio,
    duration_ms: 1234,
    provenance: { ...audio.provenance, stats: { sample_rate: 16000, lufs: -14 } },
  });
  assert.deepEqual(Object.fromEntries(rows.map(({ label, value }) => [label, value])), {
    'Crafted by': '~fixture-maker', Licence: 'CC-BY-4.0',
    Origin: 'recorded (Fixture recorder)', 'SHA-256': 'abababababababab...',
  });
  assert.deepEqual(missing, ['duration', 'sample rate', 'loudness', 'peak']);
  assert.equal(needsMediaDuration, true);
  assert.equal(mediaDurationIndex(rows), 2);
  assert.match(unmeasuredNote(missing, true), /browser.*sample rate, loudness or peak/);
  assert.match(unmeasuredNote(missing, false), /duration, sample rate, loudness or peak/);
});

test('measured metadata preserves zeros and reports only the available precision', () => {
  const stats = { duration_ms: 913, sample_rate: 22050, bits_per_sample: 16, lufs: 0, peak_dbfs: -2, dc_offset: 0 };
  const full = registryFacts({ ...audio, seed: true, stats });
  assert.deepEqual(full.rows.map(row => row.value), [
    '~fixture-maker (seed)', 'CC-BY-4.0', '913 ms', '22050 Hz · 16-bit',
    '0 LUFS', '-2 dBFS · DC 0', 'recorded (Fixture recorder)', 'abababababababab...',
  ]);
  assert.equal(full.needsMediaDuration, false);
  assert.equal(unmeasuredNote(full.missing, false), null);
  const partial = registryFacts({ ...audio, stats: { sample_rate: 22050, peak_dbfs: -2 } });
  assert.deepEqual(partial.missing, ['duration', 'loudness']);
  assert.deepEqual(partial.rows.filter(row => ['Sample rate', 'Peak / DC'].includes(row.label)).map(row => row.value),
    ['22050 Hz', '-2 dBFS']);
});

test('media duration is reported only for a finite positive reading of at least one rounded millisecond', () => {
  for (const duration of [null, '0.32', 0, -0.1, NaN, Infinity, 0.0001]) {
    assert.equal(mediaDurationMs(duration), null);
  }
  assert.equal(mediaDurationMs(0.3126), 313);
});
