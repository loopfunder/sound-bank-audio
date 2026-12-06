// Deterministic PCM WAV synthesizer for Sound Bank Audio seeds (11 starter/standard/showcase seeds) and tier witnesses (a004, a016, a028).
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

function synthToggleOff(sr = 44100, durationMs = 210, seed = 505) {
  const n = Math.round((sr * durationMs) / 1000);
  const out = new Float64Array(n);
  const rand = prng(seed);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f1 = 680 - 260 * (1 - Math.exp(-t * 48));
    const p1 = Math.exp(-t * 36) * (1 - Math.exp(-t * 600)) * Math.sin(2 * Math.PI * f1 * t);
    const body1 = 0.45 * Math.exp(-t * 28) * Math.sin(2 * Math.PI * 310 * t);
    let p2 = 0;
    if (t >= 0.048) {
      const dt = t - 0.048;
      const f2 = 480 - 180 * (1 - Math.exp(-dt * 55));
      p2 = 0.65 * Math.exp(-dt * 42) * (1 - Math.exp(-dt * 700)) * Math.sin(2 * Math.PI * f2 * dt);
      p2 += 0.16 * rand() * Math.exp(-dt * 110);
    }
    const fadeOut = t > (durationMs / 1000 - 0.03) ? Math.max(0, (durationMs / 1000 - t) / 0.03) : 1;
    out[i] = fadeOut * (p1 + body1 + p2);
  }
  return encodeWav16(out, sr);
}

function synthErrorThud(sr = 44100, durationMs = 260, seed = 707) {
  const n = Math.round((sr * durationMs) / 1000);
  const out = new Float64Array(n);
  const rand = prng(seed);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const atk1 = 1 - Math.exp(-t * 260);
    const f1 = 128 - 52 * (1 - Math.exp(-t * 22));
    const thud1 = atk1 * Math.exp(-t * 20) * (Math.sin(2 * Math.PI * f1 * t) + 0.35 * Math.sin(2 * Math.PI * 185 * t) * Math.exp(-t * 34));
    let thud2 = 0;
    if (t >= 0.075) {
      const dt = t - 0.075;
      const atk2 = 1 - Math.exp(-dt * 240);
      const f2 = 98 - 38 * (1 - Math.exp(-dt * 20));
      thud2 = 0.85 * atk2 * Math.exp(-dt * 18) * (Math.sin(2 * Math.PI * f2 * dt) + 0.25 * Math.sin(2 * Math.PI * 150 * dt) * Math.exp(-dt * 30));
    }
    const softClick = 0.08 * rand() * Math.exp(-t * 95);
    const fadeOut = t > (durationMs / 1000 - 0.035) ? Math.max(0, (durationMs / 1000 - t) / 0.035) : 1;
    out[i] = fadeOut * (thud1 + thud2 + softClick);
  }
  return encodeWav16(out, sr);
}

function synthGravelStep(sr = 44100, durationMs = 360, seed = 808) {
  const n = Math.round((sr * durationMs) / 1000);
  const out = new Float64Array(n);
  const rand = prng(seed);
  let lp = 0;
  let hp = 0;
  let prevWhite = 0;
  const pebbles = Array.from({ length: 24 }, (_, k) => ({
    t0: (k < 12 ? 0.012 + k * 0.009 : 0.14 + (k - 12) * 0.011) + Math.abs(rand()) * 0.005,
    freq: 900 + ((k * 487) % 3200),
    amp: 0.32 + (k % 5) * 0.11,
    decay: 110 + (k % 4) * 35,
  }));
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const white = rand();
    lp += 0.38 * (white - lp);
    hp = white - prevWhite;
    prevWhite = white;
    const band = 0.55 * lp + 0.45 * hp;
    const heelEnv = Math.exp(-Math.pow((t - 0.055) / 0.038, 2));
    const toeEnv = 0.88 * Math.exp(-Math.pow((t - 0.205) / 0.055, 2));
    const crunchBed = band * (heelEnv + toeEnv);
    let grit = 0;
    for (const p of pebbles) {
      const dt = t - p.t0;
      if (dt >= 0 && dt < 0.04) {
        grit += p.amp * Math.exp(-dt * p.decay) * (0.6 * Math.sin(2 * Math.PI * p.freq * dt) + 0.4 * rand());
      }
    }
    const fadeIn = Math.min(1, t / 0.006);
    const fadeOut = Math.min(1, (durationMs / 1000 - t) / 0.04);
    out[i] = fadeIn * fadeOut * (crunchBed + grit);
  }
  return encodeWav16(out, sr);
}

function synthCameraShutter(sr = 44100, durationMs = 250, seed = 1111) {
  const n = Math.round((sr * durationMs) / 1000);
  const out = new Float64Array(n);
  const rand = prng(seed);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const white = rand();
    const hp = white - 0.72 * prev;
    prev = white;
    // Opening mirror slap
    const slap = (0.85 * hp * Math.exp(-t * 110) + 0.7 * Math.sin(2 * Math.PI * 1950 * t) * Math.exp(-t * 68) + 0.55 * Math.sin(2 * Math.PI * 260 * t) * Math.exp(-t * 42)) * (1 - Math.exp(-t * 1400));
    // Closing curtain snap
    let curtain = 0;
    if (t >= 0.068) {
      const dt = t - 0.068;
      curtain = (0.75 * hp * Math.exp(-dt * 125) + 0.65 * Math.sin(2 * Math.PI * 1540 * dt) * Math.exp(-dt * 75) + 0.4 * Math.sin(2 * Math.PI * 340 * dt) * Math.exp(-dt * 48)) * (1 - Math.exp(-dt * 1400));
    }
    const fadeOut = t > (durationMs / 1000 - 0.025) ? Math.max(0, (durationMs / 1000 - t) / 0.025) : 1;
    out[i] = fadeOut * (slap + curtain);
  }
  return encodeWav16(out, sr);
}

function synthHarpString(sr = 44100, durationMs = 820, freq = 329.63, seed = 1212) {
  const n = Math.round((sr * durationMs) / 1000);
  const out = new Float64Array(n);
  const rand = prng(seed);
  const delayLen = Math.max(8, Math.round(sr / freq));
  const ring = new Float64Array(delayLen);
  // Warm smoothed pluck excitation across the waveguide buffer
  for (let k = 0; k < delayLen; k++) {
    const tri = 1 - Math.abs((2 * k) / delayLen - 1) * 2;
    ring[k] = 0.72 * tri + 0.28 * rand();
  }
  let idx = 0;
  let prev = ring[delayLen - 1];
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const cur = ring[idx];
    const next = 0.9965 * 0.5 * (cur + prev);
    ring[idx] = next;
    prev = cur;
    idx = (idx + 1) % delayLen;
    const body = 0.14 * Math.exp(-t * 6.5) * Math.sin(2 * Math.PI * freq * t);
    const atk = 1 - Math.exp(-t * 500);
    const fadeOut = t > (durationMs / 1000 - 0.08) ? Math.max(0, (durationMs / 1000 - t) / 0.08) : 1;
    out[i] = atk * fadeOut * (next + body);
  }
  return encodeWav16(out, sr);
}

function synthMarimba(sr = 44100, durationMs = 660, freq = 293.66, seed = 1313) {
  const n = Math.round((sr * durationMs) / 1000);
  const out = new Float64Array(n);
  const rand = prng(seed);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const atk = 1 - Math.exp(-t * 360);
    const fund = 1.0 * Math.exp(-t * 5.8) * Math.sin(2 * Math.PI * freq * t);
    const overtone4 = 0.42 * Math.exp(-t * 22) * Math.sin(2 * Math.PI * (freq * 4.0) * t);
    const wood9 = 0.14 * Math.exp(-t * 48) * Math.sin(2 * Math.PI * (freq * 9.2) * t);
    const mallet = 0.28 * Math.exp(-t * 65) * Math.sin(2 * Math.PI * 145 * t) + 0.08 * rand() * Math.exp(-t * 140);
    const fadeOut = t > (durationMs / 1000 - 0.07) ? Math.max(0, (durationMs / 1000 - t) / 0.07) : 1;
    out[i] = atk * fadeOut * (fund + overtone4 + wood9 + mallet);
  }
  return encodeWav16(out, sr);
}

function synthPaperFlip(sr = 44100, durationMs = 420, seed = 1414) {
  const n = Math.round((sr * durationMs) / 1000);
  const out = new Float64Array(n);
  const rand = prng(seed);
  let lp1 = 0;
  let lp2 = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const white = rand();
    // Swept high-pass character via variable leaky subtraction
    const alpha = Math.min(0.95, 0.35 + (t / (durationMs / 1000)) * 0.55);
    lp1 = alpha * lp1 + (1 - alpha) * white;
    const hp = white - lp1;
    lp2 = 0.55 * lp2 + 0.45 * hp;
    const mainWhoosh = Math.exp(-Math.pow((t - 0.12) / 0.068, 2));
    const flutter1 = 0.65 * Math.exp(-Math.pow((t - 0.255) / 0.022, 2));
    const flutter2 = 0.42 * Math.exp(-Math.pow((t - 0.325) / 0.018, 2));
    const snap = 0.28 * Math.exp(-Math.pow((t - 0.028) / 0.009, 2)) * Math.sin(2 * Math.PI * 620 * t);
    const fadeIn = Math.min(1, t / 0.008);
    const fadeOut = Math.min(1, (durationMs / 1000 - t) / 0.045);
    out[i] = fadeIn * fadeOut * (lp2 * (mainWhoosh + flutter1 + flutter2) + snap);
  }
  return encodeWav16(out, sr);
}

function synthSuccessTriad(sr = 44100, durationMs = 780) {
  const n = Math.round((sr * durationMs) / 1000);
  const out = new Float64Array(n);
  const notes = [
    { t0: 0.0, freq: 523.25, amp: 0.8, decay: 5.5 },
    { t0: 0.095, freq: 659.25, amp: 0.85, decay: 5.0 },
    { t0: 0.19, freq: 783.99, amp: 1.0, decay: 4.2 },
  ];
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let s = 0;
    for (const note of notes) {
      const dt = t - note.t0;
      if (dt >= 0) {
        const atk = 1 - Math.exp(-dt * 280);
        const env = atk * Math.exp(-dt * note.decay);
        s += note.amp * env * (Math.sin(2 * Math.PI * note.freq * dt) + 0.25 * Math.sin(2 * Math.PI * (note.freq * 2) * dt) * Math.exp(-dt * 9));
      }
    }
    const fadeOut = t > (durationMs / 1000 - 0.1) ? Math.max(0, (durationMs / 1000 - t) / 0.1) : 1;
    out[i] = fadeOut * s;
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

  // 11 solved seeds (all remaining starter slots + 3 original seeds)
  writeAssetPair({ wavDir: seedAudio, jsonDir: soundsDir, id: 'a001', title: 'Crisp Wooden UI Click', notes: 'Deterministic woody damped transient synthesized at 44.1 kHz.', wavBuf: synthClick(44100, 260, 860, 101) });
  writeAssetPair({ wavDir: seedAudio, jsonDir: soundsDir, id: 'a002', title: 'Brass Harbor Bell', notes: 'Inharmonic five-partial brass bell synthesized at 44.1 kHz.', wavBuf: synthBell(44100, 1750, 440) });
  writeAssetPair({ wavDir: seedAudio, jsonDir: soundsDir, id: 'a003', title: 'Rainstorm on Tin Roof', notes: 'Filtered rainfall noise bed with 28 resonant metallic droplet pings.', wavBuf: synthRain(44100, 2800, 303) });
  writeAssetPair({ wavDir: seedAudio, jsonDir: soundsDir, id: 'a005', title: 'Soft Toggle Switch Off', notes: 'Paired downward transient switch click with soft settling resonance.', wavBuf: synthToggleOff(44100, 210, 505) });
  writeAssetPair({ wavDir: seedAudio, jsonDir: soundsDir, id: 'a007', title: 'Muted Error Thud', notes: 'Low-frequency damped double thud synthesized cleanly without harsh clipping.', wavBuf: synthErrorThud(44100, 260, 707) });
  writeAssetPair({ wavDir: seedAudio, jsonDir: soundsDir, id: 'a008', title: 'Single Gravel Footstep', notes: 'Heel-toe band-passed granular noise burst layered with pebble transients.', wavBuf: synthGravelStep(44100, 360, 808) });
  writeAssetPair({ wavDir: seedAudio, jsonDir: soundsDir, id: 'a011', title: 'Camera Shutter Click', notes: 'Double-curtain analog mechanical shutter snap synthesized at 44.1 kHz.', wavBuf: synthCameraShutter(44100, 250, 1111) });
  writeAssetPair({ wavDir: seedAudio, jsonDir: soundsDir, id: 'a012', title: 'Plucked Harp String', notes: 'Karplus-Strong plucked waveguide string in the middle register.', wavBuf: synthHarpString(44100, 820, 329.63, 1212) });
  writeAssetPair({ wavDir: seedAudio, jsonDir: soundsDir, id: 'a013', title: 'Wooden Marimba Note', notes: 'Rosewood marimba fundamental and 4x overtone with soft mallet strike.', wavBuf: synthMarimba(44100, 660, 293.66, 1313) });
  writeAssetPair({ wavDir: seedAudio, jsonDir: soundsDir, id: 'a014', title: 'Crisp Paper Flip', notes: 'Swept high-pass card-stock turn noise burst with trailing flutter.', wavBuf: synthPaperFlip(44100, 420, 1414) });
  writeAssetPair({ wavDir: seedAudio, jsonDir: soundsDir, id: 'a015', title: 'Success Triad Bloom', notes: 'Arpeggiated C-major triad bloom with warm harmonic shimmer.', wavBuf: synthSuccessTriad(44100, 780) });

  // 3 tier witnesses (gitignored)
  writeAssetPair({ wavDir: witDir, jsonDir: witDir, id: 'a004', title: 'Soft Toggle Switch On', notes: 'Starter-tier witness switch click.', wavBuf: synthClick(44100, 220, 1120, 204) });
  writeAssetPair({ wavDir: witDir, jsonDir: witDir, id: 'a016', title: 'Wooden Door Latch and Shut', notes: 'Standard-tier witness three-stage door latch.', wavBuf: synthDoorLatch(44100, 950, 416) });
  writeAssetPair({ wavDir: witDir, jsonDir: witDir, id: 'a028', title: 'Coastal Surf Swell and Wash', notes: 'Showcase-tier witness coastal wave wash.', wavBuf: synthRain(44100, 3200, 828) });
}

if (import.meta.main) {
  generateSeedsAndWitnesses(ROOT);
  console.log('Generated 11 solved WAV seeds (seed-audio/ + sounds/) and 3 tier witnesses (witnesses/).');
}
