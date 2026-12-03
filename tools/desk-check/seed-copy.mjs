import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { inspectAudio } from './inspectors/audio.mjs';

const SEEDS = ['a001', 'a002', 'a003'];
const RATES = [44100, 48000];
let references;

function seedReferences() {
  return SEEDS.map((id) => {
    const bytes = readFileSync(new URL(`../../seed-audio/${id}.wav`, import.meta.url));
    const audio = inspectAudio(bytes, { wavOnly: true, captureSamples: true });
    if (!audio.ok) throw new Error(`published seed ${id} is invalid`);
    const [source] = audio.samples;
    const windows = new Map(RATES.map((rate) => {
      // Cover both an early and an interior segment so minor trims can still match.
      const stride = Math.floor(rate * 0.08 / 96);
      const spans = [0, Math.floor(source.length * 0.3)];
      const fingerprints = [];
      for (const speed of [1, 0.98, 1.02]) {
        for (const start of spans) {
          for (const direction of [1, -1]) {
            const values = Float64Array.from({ length: 96 }, (_, i) => {
              const point = start + (direction === 1 ? i : 95 - i) * stride * speed * audio.sampleRate / rate;
              const floor = Math.floor(point);
              return source[floor] + (point - floor) * (source[floor + 1] - source[floor]);
            });
            // Check every 12th probe before confirming a match across the full window.
            const powers = [12, 1].map((step) => {
              let power = 0;
              for (let i = 0; i < values.length; i += step) power += values[i] ** 2;
              return power;
            });
            fingerprints.push({ stride, values, powers });
          }
        }
      }
      return [rate, fingerprints];
    }));
    return { id, digest: createHash('sha256').update(bytes).digest('hex'), windows };
  });
}

function matches(signal, { stride, values, powers }) {
  const length = (values.length - 1) * stride;
  const coarseFloor = 0.94 ** 2 * powers[0];
  const matchFloor = 0.985 ** 2 * powers[1];
  for (let offset = 0; offset + length < signal.length; offset++) {
    let power = 0;
    let dot = 0;
    for (let i = 0; i < 96; i += 12) {
      const value = signal[offset + i * stride];
      power += value * value;
      dot += value * values[i];
    }
    if (power === 0 || dot * dot < coarseFloor * power) continue;
    power = 0;
    dot = 0;
    for (let i = 0; i < 96; i++) {
      const value = signal[offset + i * stride];
      power += value * value;
      dot += value * values[i];
    }
    if (dot * dot >= matchFloor * power) return true;
  }
  return false;
}

export function matchingSeed({ audio, itemId, digest }) {
  references ??= seedReferences();
  for (const seed of references) {
    if (digest === seed.digest) return seed.id === itemId ? null : seed.id;
    if (audio.samples.some((channel) => seed.windows.get(audio.sampleRate).some((window) => matches(channel, window)))) {
      return seed.id;
    }
  }
  return null;
}
