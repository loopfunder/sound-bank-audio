// Project-owned Rung 2 audio manifest + WAV binary verifier for Sound Bank Audio.
// Combines kit-ladder's manifest schema check with kit-ladder's reference PCM audio inspector.
import { createHash } from 'node:crypto';
import { parseSoundManifest } from './assets-fetch.mjs';
import { inspectAudio } from './inspectors/audio.mjs';
import { safeText } from './lib/common.mjs';
import { matchingSeed } from './seed-copy.mjs';

export const STAGE = 'audio-asset';

export function verifySoundManifest({ itemId, manifestText, spec, audioBuffer, bundleSha256 = null }) {
  const context = { stage: STAGE, item_id: itemId, ...(bundleSha256 ? { bundle_sha256: bundleSha256 } : {}) };
  const reject = (reason) => ({ ...context, accepted: false, reason: safeText(reason, 180) });
  if (!spec || typeof spec !== 'object') return reject(`missing audio spec for ${itemId}`);
  let manifest;
  try {
    manifest = parseSoundManifest(manifestText, itemId, spec.max_asset_bytes);
  } catch (error) {
    return reject(error.message);
  }
  const primary = manifest.assets[0];
  if (!Buffer.isBuffer(audioBuffer)) return reject(`missing quarantined binary audio for sha256 ${primary.sha256}`);
  if (audioBuffer.length !== primary.bytes) {
    return reject(`audio size ${audioBuffer.length} does not match manifest bytes ${primary.bytes}`);
  }
  const actualSha = createHash('sha256').update(audioBuffer).digest('hex');
  if (actualSha !== primary.sha256) return reject(`audio SHA-256 ${actualSha} does not match manifest sha256 ${primary.sha256}`);

  const audio = inspectAudio(audioBuffer, {
    wavOnly: true,
    captureSamples: true,
    allowedSampleRates: [44100, 48000].filter((rate) => !spec.sample_rates || spec.sample_rates.includes(rate)),
    maxChannels: spec.max_channels ?? 2,
    minDurationMs: spec.min_duration_ms,
    maxDurationMs: spec.max_duration_ms,
    minPeakDbfs: spec.min_peak_dbfs ?? -24,
    maxPeakDbfs: spec.max_peak_dbfs ?? -0.5,
    minLufs: spec.min_lufs ?? -34,
    maxLufs: spec.max_lufs ?? -6,
    maxDcOffset: spec.max_dc_offset ?? 0.02,
  });
  if (!audio.ok) return reject(audio.reason);
  if (audio.activeFrames < audio.sampleRate * 0.001) return reject('audio is a sub-millisecond burst padded to length');
  if (audio.nearNyquist) return reject('audio energy is concentrated at Nyquist');
  if (typeof spec.min_crest_db === 'number' && audio.crestDb < spec.min_crest_db) {
    return reject(`crest factor ${audio.crestDb.toFixed(1)} dB is below minimum ${spec.min_crest_db} dB (rejects steady flat tones)`);
  }
  if (typeof spec.min_env_cv === 'number' && audio.envelopeCv < spec.min_env_cv) {
    return reject(`envelope variation ${audio.envelopeCv.toFixed(2)} is below minimum ${spec.min_env_cv} (sound must evolve dynamically)`);
  }
  if (typeof spec.min_active_windows === 'number' && audio.activeWindows < spec.min_active_windows) {
    return reject(`only ${audio.activeWindows}/16 windows are active (minimum ${spec.min_active_windows}; avoid long silence padding)`);
  }
  if (typeof spec.min_flatness === 'number') {
    if (audio.minChannelFlatness === null || audio.minChannelFlatness < spec.min_flatness) {
      return reject(`spectral flatness ${audio.minChannelFlatness === null ? 'unavailable' : audio.minChannelFlatness.toFixed(3)} is below minimum ${spec.min_flatness} (broadband texture required)`);
    }
  }
  if (typeof spec.max_flatness === 'number') {
    if (audio.maxChannelFlatness === null || audio.maxChannelFlatness > spec.max_flatness) {
      return reject(`spectral flatness ${audio.maxChannelFlatness === null ? 'unavailable' : audio.maxChannelFlatness.toFixed(3)} exceeds maximum ${spec.max_flatness} (tonal/pitched character required)`);
    }
  }
  const seed = matchingSeed({ audio, itemId, digest: actualSha });
  if (seed) return reject(`audio matches the published seed ${seed}`);

  const durationMs = Math.round(audio.durationMs);
  const peakDbfs = Number(audio.peakDbfs.toFixed(2));
  const lufs = Number(audio.lufs.toFixed(2));
  return {
    ...context,
    accepted: true,
    summary: `${itemId} (${safeText(manifest.title, 100)}, ${durationMs}ms, ${audio.sampleRate}Hz, ${lufs} LUFS, peak ${peakDbfs} dBFS)`,
    stats: {
      sha256: primary.sha256,
      bytes: primary.bytes,
      duration_ms: durationMs,
      sample_rate: audio.sampleRate,
      channels: audio.channels,
      bits_per_sample: audio.bitsPerSample,
      peak_dbfs: peakDbfs,
      lufs,
      dc_offset: Number(audio.dcOffset.toFixed(4)),
      zcr_hz: audio.zcrHz,
      crest_db: Number(audio.crestDb.toFixed(2)),
      envelope_cv: Number(audio.envelopeCv.toFixed(3)),
      active_windows: audio.activeWindows,
      spectral_flatness: audio.spectralFlatness === null ? null : Number(audio.spectralFlatness.toFixed(4)),
      waveform: audio.waveform,
    },
  };
}
