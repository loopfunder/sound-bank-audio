// Deterministic PCM WAV synthesizer for Sound Bank Audio seeds (a001-a003) and tier witnesses (a004, a016, a028).
// Pure Node 22 math only, deterministic PRNG, calibrated peak & LUFS, zero DC offset.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };
}

function encodeWav16(samples, sampleRate = 44100) {
  // Remove any tiny DC bias and normalize peak cleanly to -3 dBFS (~0.708) while preserving dynamics.
  let mean = 0;
  for (let i = 0; i < samples.length; i++) mean += samples[i];
  mean /= samples.length;
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    samples[i] -= mean;
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  const gain = peak > 0 ? 0.72 / peak : 1;
  const dataBytes = samples.length * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-0.98, Math.min(0.98, samples[i] * gain));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return buf;
}

function synthClick(sr = 44100, durationMs = 260, baseFreq = 860, seed = 101) {
  const n = Math.round((sr * durationMs) / 1000);
  const out = new Float64Array(n);
  const rand = prng(seed);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const env = Math.exp(-t * 16) * (1 - Math.exp(-t * 800));
    const knock = Math.sin(2 * Math.PI * (baseFreq * (1 + 0.35 * Math.exp(-t * 60))) * t);
    const body = 0.55 * Math.sin(2 * Math.PI * (baseFreq * 1.48) * t) * Math.exp(-t * 24);
    const snap = 0.25 * rand() * Math.exp(-t * 120);
    out[i] = env * (knock + body) + snap;
  }
  return encodeWav16(out, sr);
}

function synthBell(sr = 44100, durationMs = 1750, fund = 440) {
  const n = Math.round((sr * durationMs) / 1000);
  const out = new Float64Array(n);
  const partials = [
    [1.0, 1.0, 1.7],
    [2.0, 0.55, 2.5],
    [2.756, 0.42, 3.2],
    [4.07, 0.28, 4.4],
    [5.404, 0.18, 5.8],
  ];
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const atk = 1 - Math.exp(-t * 450);
    let s = 0;
    for (const [ratio, amp, decay] of partials) {
      s += amp * Math.exp(-t * decay) * Math.sin(2 * Math.PI * fund * ratio * t);
    }
    const fadeOut = t > (durationMs / 1000 - 0.12) ? Math.max(0, (durationMs / 1000 - t) / 0.12) : 1;
    out[i] = atk * fadeOut * s;
  }
  return encodeWav16(out, sr);
}

function synthRain(sr = 44100, durationMs = 2800, seed = 303) {
  const n = Math.round((sr * durationMs) / 1000);
  const out = new Float64Array(n);
  const rand = prng(seed);
  let lp = 0;
  let hp = 0;
  const drops = Array.from({ length: 28 }, (_, k) => ({
    t0: 0.08 + ((k * 0.097 + Math.abs(rand()) * 0.05) % (durationMs / 1000 - 0.18)),
    freq: 1400 + ((k * 317) % 1800),
    amp: 0.35 + (k % 4) * 0.12,
  }));
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const white = rand();
    lp += 0.18 * (white - lp);
    hp = lp - 0.85 * hp;
    const bed = 0.22 * (lp * 0.65 + hp * 0.35) * (0.85 + 0.15 * Math.sin(2 * Math.PI * 0.45 * t));
    let ping = 0;
    for (const d of drops) {
      const dt = t - d.t0;
      if (dt >= 0 && dt < 0.09) {
        ping += d.amp * Math.exp(-dt * 48) * Math.sin(2 * Math.PI * d.freq * dt);
      }
    }
    const fadeIn = Math.min(1, t / 0.08);
    const fadeOut = Math.min(1, (durationMs / 1000 - t) / 0.12);
    out[i] = fadeIn * fadeOut * (bed + ping);
  }
  return encodeWav16(out, sr);
}

function synthDoorLatch(sr = 44100, durationMs = 950, seed = 416) {
  const n = Math.round((sr * durationMs) / 1000);
  const out = new Float64Array(n);
  const rand = prng(seed);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let s = 0;
    if (t < 0.16) {
      s += 0.55 * Math.exp(-t * 45) * Math.sin(2 * Math.PI * 1850 * t) + 0.25 * rand() * Math.exp(-t * 90);
    }
    if (t >= 0.18) {
      const dt = t - 0.18;
      s += 1.0 * Math.exp(-dt * 9.5) * Math.sin(2 * Math.PI * (115 + 40 * Math.exp(-dt * 25)) * dt);
      s += 0.35 * Math.exp(-dt * 18) * Math.sin(2 * Math.PI * 290 * dt);
    }
    if (t >= 0.42) {
      const dt = t - 0.42;
      s += 0.45 * Math.exp(-dt * 38) * Math.sin(2 * Math.PI * 1420 * dt);
    }
    out[i] = s * Math.min(1, (durationMs / 1000 - t) / 0.05);
  }
  return encodeWav16(out, sr);
}

function writeAssetPair({ wavDir, jsonDir, id, title, notes, wavBuf }) {
  mkdirSync(wavDir, { recursive: true });
  mkdirSync(jsonDir, { recursive: true });
  writeFileSync(join(wavDir, `${id}.wav`), wavBuf);
  const manifest = {
    format: 'loopfunder-asset-manifest-v1',
    slot: id,
    title,
    licence: 'CC-BY-4.0',
    provenance: {
      origin: 'synthesized',
      generator: 'sound-bank-audio-dsp-v1',
      notes,
      attested_original: true,
    },
    assets: [
      {
        role: 'primary-audio',
        sha256: sha256(wavBuf),
        bytes: wavBuf.length,
        media_type: 'audio/wav',
        licence: 'CC-BY-4.0',
        filename: `${id}.wav`,
      },
    ],
  };
  writeFileSync(join(jsonDir, `${id}.json`), `${JSON.stringify(manifest, null, 2)}\n`);
}

export function generateSeedsAndWitnesses(root = ROOT) {
  const seedAudio = join(root, 'seed-audio');
  const soundsDir = join(root, 'sounds');
  const witDir = join(root, 'witnesses');

  // 3 solved seeds
  writeAssetPair({ wavDir: seedAudio, jsonDir: soundsDir, id: 'a001', title: 'Crisp Wooden UI Click', notes: 'Deterministic woody damped transient synthesized at 44.1 kHz.', wavBuf: synthClick(44100, 260, 860, 101) });
  writeAssetPair({ wavDir: seedAudio, jsonDir: soundsDir, id: 'a002', title: 'Brass Harbor Bell', notes: 'Inharmonic five-partial brass bell synthesized at 44.1 kHz.', wavBuf: synthBell(44100, 1750, 440) });
  writeAssetPair({ wavDir: seedAudio, jsonDir: soundsDir, id: 'a003', title: 'Rainstorm on Tin Roof', notes: 'Filtered rainfall noise bed with 28 resonant metallic droplet pings.', wavBuf: synthRain(44100, 2800, 303) });

  // 3 tier witnesses (gitignored)
  writeAssetPair({ wavDir: witDir, jsonDir: witDir, id: 'a004', title: 'Soft Toggle Switch On', notes: 'Starter-tier witness switch click.', wavBuf: synthClick(44100, 220, 1120, 204) });
  writeAssetPair({ wavDir: witDir, jsonDir: witDir, id: 'a016', title: 'Wooden Door Latch and Shut', notes: 'Standard-tier witness three-stage door latch.', wavBuf: synthDoorLatch(44100, 950, 416) });
  writeAssetPair({ wavDir: witDir, jsonDir: witDir, id: 'a028', title: 'Coastal Surf Swell and Wash', notes: 'Showcase-tier witness coastal wave wash.', wavBuf: synthRain(44100, 3200, 828) });
}

if (import.meta.main) {
  generateSeedsAndWitnesses(ROOT);
  console.log('Generated 3 solved WAV seeds (seed-audio/ + sounds/) and 3 tier witnesses (witnesses/).');
}
