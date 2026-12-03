// Independent cross-check of the Rung 2 WAV inspector & manifest verifier across 300+ generated cases
// (Spec 22 item 7: independent reference implementation agreeing on accept/reject across randomized cases).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { verifySoundManifest } from '../tools/desk-check/audio-asset.mjs';

function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function encodeTestWav({ sampleRate, channels, bitsPerSample, audioFormat, samplesPerChannel, generator }) {
  const bytesPerSample = bitsPerSample / 8;
  const dataBytes = samplesPerChannel * channels * bytesPerSample;
  const buf = Buffer.alloc(44 + dataBytes + dataBytes % 2);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(buf.length - 8, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(audioFormat, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * bytesPerSample, 28);
  buf.writeUInt16LE(channels * bytesPerSample, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);

  let pos = 44;
  for (let i = 0; i < samplesPerChannel; i++) {
    for (let ch = 0; ch < channels; ch++) {
      const v = generator(i, ch, sampleRate);
      if (audioFormat === 3) {
        buf.writeFloatLE(v, pos);
      } else if (bitsPerSample === 16) {
        const clamped = Math.max(-1, Math.min(32767 / 32768, v));
        buf.writeInt16LE(Math.round(clamped * 32767), pos);
      } else if (bitsPerSample === 24) {
        const clamped = Math.max(-1, Math.min(8388607 / 8388608, v));
        const iv = Math.round(clamped * 8388607);
        buf[pos] = iv & 0xff;
        buf[pos + 1] = (iv >> 8) & 0xff;
        buf[pos + 2] = (iv >> 16) & 0xff;
      } else {
        const clamped = Math.max(-1, Math.min(2147483647 / 2147483648, v));
        buf.writeInt32LE(Math.round(clamped * 2147483647), pos);
      }
      pos += bytesPerSample;
    }
  }
  return buf;
}

// Completely independent reference checker using direct WAV byte decoding.
function referenceOracle(buf, spec) {
  if (!Buffer.isBuffer(buf) || buf.length < 44) return false;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return false;
  const audioFormat = buf.readUInt16LE(20);
  const channels = buf.readUInt16LE(22);
  const sampleRate = buf.readUInt32LE(24);
  const bits = buf.readUInt16LE(34);
  const dataLen = buf.readUInt32LE(40);
  if (44 + dataLen + dataLen % 2 !== buf.length) return false;
  if (audioFormat !== 1 && audioFormat !== 3) return false;
  if (audioFormat === 3 && bits !== 32) return false;
  if (![16, 24, 32].includes(bits)) return false;
  if (!spec.sample_rates.includes(sampleRate)) return false;
  if (channels < 1 || channels > spec.max_channels) return false;

  const bps = bits / 8;
  const frameBytes = channels * bps;
  if (dataLen < frameBytes || dataLen % frameBytes !== 0) return false;
  const frames = dataLen / frameBytes;
  const durationMs = (frames * 1000) / sampleRate;
  if (durationMs < spec.min_duration_ms || durationMs > spec.max_duration_ms) return false;

  let maxAbs = 0;
  let sumSq = 0;
  let sum = 0;
  const count = frames * channels;
  for (let i = 0; i < count; i++) {
    const p = 44 + i * bps;
    let s;
    if (audioFormat === 3) {
      s = buf.readFloatLE(p);
      if (!Number.isFinite(s)) return false;
    } else if (bits === 16) {
      s = buf.readInt16LE(p) / 32768;
    } else if (bits === 24) {
      let r = buf[p] | (buf[p + 1] << 8) | (buf[p + 2] << 16);
      if (r & 0x800000) r |= ~0xffffff;
      s = r / 8388608;
    } else {
      s = buf.readInt32LE(p) / 2147483648;
    }
    maxAbs = Math.max(maxAbs, Math.abs(s));
    sumSq += s * s;
    sum += s;
  }
  const peakDb = maxAbs > 0 ? Math.round(20 * Math.log10(maxAbs) * 100) / 100 : -Infinity;
  const lufs = sumSq > 0 ? Math.round((-0.691 + 10 * Math.log10(sumSq / count)) * 100) / 100 : -Infinity;
  const dc = Math.round(Math.abs(sum / count) * 10000) / 10000;
  if (peakDb < spec.min_peak_dbfs || peakDb > spec.max_peak_dbfs) return false;
  if (lufs < spec.min_lufs || lufs > spec.max_lufs) return false;
  if (dc > spec.max_dc_offset) return false;
  return true;
}

function makeManifest(slot, wavBuf, overrides = {}) {
  const sha256 = createHash('sha256').update(wavBuf).digest('hex');
  return JSON.stringify({
    format: 'loopfunder-asset-manifest-v1',
    slot,
    title: 'Cross Check Tone',
    licence: 'CC-BY-4.0',
    provenance: { origin: 'synthesized', generator: 'cross-check', attested_original: true },
    assets: [{
      role: 'primary-audio',
      sha256,
      bytes: wavBuf.length,
      media_type: 'audio/wav',
      licence: 'CC-BY-4.0',
      filename: `${slot}.wav`,
    }],
    ...overrides,
  });
}

test('independent reference WAV oracle agrees with verifySoundManifest on 320 generated cases', () => {
  const rng = makeRng(20261201);
  const spec = {
    sample_rates: [44100, 48000],
    max_channels: 2,
    min_duration_ms: 80,
    max_duration_ms: 400,
    min_peak_dbfs: -24,
    max_peak_dbfs: -0.5,
    min_lufs: -30,
    max_lufs: -6,
    max_dc_offset: 0.02,
    max_asset_bytes: 5_242_880,
  };

  let acceptedCount = 0;
  let rejectedCount = 0;

  for (let i = 0; i < 320; i++) {
    const isAdversarial = i % 2 === 1;
    const fault = isAdversarial ? ((i - 1) / 2) % 8 : -1;
    const formats = [
      { audioFormat: 1, bitsPerSample: 16 },
      { audioFormat: 1, bitsPerSample: 24 },
      { audioFormat: 3, bitsPerSample: 32 },
    ];
    const fmt = formats[i % formats.length];
    const sampleRate = fault === 4 ? 22050 : (rng() < 0.5 ? 44100 : 48000);
    const channels = rng() < 0.5 ? 1 : 2;
    let durationMs = Math.round(110 + rng() * 220);
    let amp = 0.25 + rng() * 0.45; // cleanly within peak and LUFS bounds
    let dcBias = 0;
    const freq = 240 + rng() * 880;

    if (fault === 0) durationMs = 40; // too short
    if (fault === 1) durationMs = 480; // too long
    if (fault === 2) amp = 0.99; // clips above -0.5 dBFS
    if (fault === 3) amp = 0.002; // too quiet / below LUFS
    if (fault === 5) dcBias = 0.12; // excessive DC offset

    const frames = Math.max(1, Math.round((durationMs * sampleRate) / 1000));
    let wavBuf = encodeTestWav({
      sampleRate,
      channels,
      bitsPerSample: fmt.bitsPerSample,
      audioFormat: fmt.audioFormat,
      samplesPerChannel: frames,
      generator: (n, ch, sr) => {
        if (fault === 6 && fmt.audioFormat === 3 && n === 5) return Number.NaN;
        return dcBias + amp * Math.sin((2 * Math.PI * freq * n) / sr + ch * 0.4);
      },
    });

    if (fault === 7) wavBuf = wavBuf.subarray(0, wavBuf.length - 17); // truncated chunk

    const manifestText = makeManifest('a010', wavBuf);
    const expected = referenceOracle(wavBuf, spec);
    const actual = verifySoundManifest({ itemId: 'a010', manifestText, spec, audioBuffer: wavBuf });

    assert.equal(actual.accepted, expected, `case ${i} (fault=${fault}, fmt=${fmt.audioFormat}/${fmt.bitsPerSample}): expected ${expected}, got ${actual.accepted} (${actual.reason ?? 'ok'})`);
    if (expected) acceptedCount += 1;
    else rejectedCount += 1;
  }

  assert.ok(acceptedCount >= 100, `expected >= 100 accepted cases, got ${acceptedCount}`);
  assert.ok(rejectedCount >= 100, `expected >= 100 rejected cases, got ${rejectedCount}`);
});
