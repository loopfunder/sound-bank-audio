// Reference Rung 2 Audio Inspector (pure Node 22 standard library, zero native deps).
// Parses PCM WAV (16/24/32-bit signed, 32-bit IEEE float; mono/stereo) and OGG headers.
// Checks: format magic, duration bounds, sample rate, channel count, peak dBFS (clipping & silence),
// DC offset, and RMS-based loudness, plus returns a normalized waveform peak envelope.

const MAX_DECODE_FRAMES = 48_000 * 60; // 60 s safety cap at 48 kHz

function parseWav(buf, limits) {
  if (buf.length < 12 || buf.readUInt32BE(0) !== 0x52494646 || buf.readUInt32BE(8) !== 0x57415645) return null;
  if (buf.readUInt32LE(4) !== buf.length - 8) throw new Error('RIFF size does not match the file length');

  let offset = 12;
  let fmt = null;
  let factFrames = null;
  let data = null;
  while (offset < buf.length) {
    if (buf.length - offset < 8) throw new Error('truncated WAV chunk header');
    const id = buf.readUInt32BE(offset);
    const size = buf.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = start + size;
    offset = end + (size & 1);
    if (end > buf.length) throw new Error('truncated WAV chunk');
    if (offset > buf.length) throw new Error('missing WAV chunk padding');
    if ((size & 1) && buf[end] !== 0) throw new Error('nonzero WAV chunk padding');

    if (id === 0x666d7420) { // fmt
      if (fmt) throw new Error('duplicate WAV fmt chunk');
      if (size < 16 || (size !== 16 && (size < 18 || buf.readUInt16LE(start + 16) !== size - 18))) {
        throw new Error('invalid WAV fmt chunk');
      }
      fmt = start;
    } else if (id === 0x66616374) { // fact
      if (factFrames !== null || size < 4) throw new Error('invalid or duplicate WAV fact chunk');
      factFrames = buf.readUInt32LE(start);
    } else if (id === 0x64617461) { // data
      if (!fmt || data) throw new Error('WAV requires one data chunk after its fmt chunk');
      data = { start, size };
    } else if (id === 0x706c7374 || id === 0x736c6e74 ||
               (id === 0x4c495354 && size >= 4 && buf.readUInt32BE(start) === 0x7761766c)) {
      // Playlist, silence and wave-list chunks can change which samples a decoder plays.
      throw new Error('WAV contains an unsupported playback chunk');
    }
  }

  if (!fmt || !data) throw new Error('incomplete WAV file (missing fmt or data chunk)');
  const audioFormat = buf.readUInt16LE(fmt);
  const channels = buf.readUInt16LE(fmt + 2);
  const sampleRate = buf.readUInt32LE(fmt + 4);
  const bitsPerSample = buf.readUInt16LE(fmt + 14);
  if (audioFormat !== 1 && audioFormat !== 3) throw new Error('unsupported WAV encoding (expected PCM=1 or IEEE float=3)');
  if (channels < 1 || channels > 2) throw new Error('unsupported WAV channel count (expected 1 or 2)');
  if (![16, 24, 32].includes(bitsPerSample) || (audioFormat === 3 && bitsPerSample !== 32)) {
    throw new Error(`unsupported WAV bit depth ${bitsPerSample}`);
  }
  const bytesPerSample = bitsPerSample / 8;
  const frameSize = channels * bytesPerSample;
  if (!sampleRate || buf.readUInt16LE(fmt + 12) !== frameSize || buf.readUInt32LE(fmt + 8) !== sampleRate * frameSize) {
    throw new Error('WAV format has inconsistent sample rate, byte rate or block alignment');
  }
  if (data.size < frameSize || data.size % frameSize !== 0) {
    throw new Error('WAV data chunk length is not aligned to whole sample frames');
  }
  const frames = data.size / frameSize;
  if (factFrames !== null && factFrames !== frames) throw new Error('WAV fact chunk contradicts the data frame count');
  if (frames > MAX_DECODE_FRAMES) throw new Error(`WAV frame count ${frames} exceeds safety ceiling ${MAX_DECODE_FRAMES}`);
  const durationMs = frames * 1000 / sampleRate;
  const shapeError = checkShape({ sampleRate, channels, durationMs }, limits);
  if (shapeError) throw new Error(shapeError);

  const samples = limits.captureSamples ? Array.from({ length: channels }, () => new Float32Array(frames)) : null;
  let maxAbs = 0;
  let sumSq = 0;
  const sums = new Float64Array(channels);
  const previous = new Float64Array(channels);
  let adjacentPower = 0;
  let activeFrames = 0;
  let zeroCrossings = 0;
  let prevMono = 0;
  const waveform = new Array(64).fill(0);

  for (let f = 0; f < frames; f++) {
    let mono = 0;
    let framePeak = 0;
    for (let ch = 0; ch < channels; ch++) {
      const pos = data.start + f * frameSize + ch * bytesPerSample;
      let v;
      if (audioFormat === 3) {
        v = buf.readFloatLE(pos);
        if (!Number.isFinite(v)) throw new Error('WAV contains NaN or Infinity sample');
      } else if (bitsPerSample === 16) {
        v = buf.readInt16LE(pos) / 32768;
      } else if (bitsPerSample === 24) {
        v = buf.readIntLE(pos, 3) / 8388608;
      } else {
        v = buf.readInt32LE(pos) / 2147483648;
      }
      framePeak = Math.max(framePeak, Math.abs(v));
      sumSq += v * v;
      sums[ch] += v;
      mono += v;
      if (samples) samples[ch][f] = v;
      if (f) adjacentPower += (v + previous[ch]) ** 2;
      previous[ch] = v;
    }
    if (framePeak >= 0.001) activeFrames++;
    maxAbs = Math.max(maxAbs, framePeak);
    if (f > 0 && (prevMono < 0) !== (mono < 0)) zeroCrossings++;
    prevMono = mono;
    const bin = Math.floor(f * waveform.length / frames);
    waveform[bin] = Math.max(waveform[bin], framePeak);
  }

  // Compute per-channel energy-safe acoustic descriptors:
  // - 16-window RMS uses mean-square across channels (immune to L = -R anti-phase cancellation)
  // - spectralFlatness is computed per active channel across active energy windows (fail-closed null if none)
  const winLen = Math.max(1, Math.floor(frames / 16));
  const winRms = new Float64Array(16);
  let maxWinRms = 0;
  for (let w = 0; w < 16; w++) {
    const wStart = w * winLen;
    const wEnd = w === 15 ? frames : Math.min(frames, (w + 1) * winLen);
    let wSum = 0;
    for (let f = wStart; f < wEnd; f++) {
      for (let ch = 0; ch < channels; ch++) {
        let v;
        if (samples) {
          v = samples[ch][f];
        } else {
          const pos = data.start + f * frameSize + ch * bytesPerSample;
          v = audioFormat === 3 ? buf.readFloatLE(pos)
            : bitsPerSample === 16 ? buf.readInt16LE(pos) / 32768
            : bitsPerSample === 24 ? buf.readIntLE(pos, 3) / 8388608
            : buf.readInt32LE(pos) / 2147483648;
        }
        wSum += v * v;
      }
    }
    const r = Math.sqrt(wSum / Math.max(1, (wEnd - wStart) * channels));
    winRms[w] = r;
    if (r > maxWinRms) maxWinRms = r;
  }
  let activeWindows = 0;
  let winMean = 0;
  const activeWinIdx = [];
  for (let w = 0; w < 16; w++) {
    if (maxWinRms > 0 && winRms[w] >= maxWinRms * 0.05) {
      activeWindows++;
      activeWinIdx.push(w);
    }
    winMean += winRms[w];
  }
  winMean /= 16;
  let winVar = 0;
  for (let w = 0; w < 16; w++) winVar += (winRms[w] - winMean) ** 2;
  const envelopeCv = winMean > 1e-12 ? Math.sqrt(winVar / 16) / winMean : 0;
  const totalRms = Math.sqrt(sumSq / Math.max(1, frames * channels));
  const crestDb = totalRms > 1e-12 ? 20 * Math.log10(maxAbs / totalRms) : 0;

  let spectralFlatness = null;
  let minChannelFlatness = null;
  let maxChannelFlatness = null;
  if (frames >= 128 && samples && activeWinIdx.length > 0) {
    const N = 128;
    const chFlats = [];
    // Sample up to 16 active energy windows (center of each active window) per channel
    for (let ch = 0; ch < channels; ch++) {
      const chSamples = samples[ch];
      const spec = new Float64Array(N / 2);
      let counted = 0;
      for (const w of activeWinIdx) {
        const wStart = w * winLen;
        const wEnd = w === 15 ? frames : Math.min(frames, (w + 1) * winLen);
        const mid = Math.floor((wStart + wEnd - N) / 2);
        const off = Math.max(0, Math.min(frames - N, mid));
        let wPow = 0;
        for (let i = 0; i < N; i++) {
          const v = chSamples[off + i];
          wPow += v * v;
        }
        if (wPow / N < 1e-7) continue;
        counted++;
        for (let k = 1; k < N / 2; k++) {
          let re = 0;
          let im = 0;
          const ang = (-2 * Math.PI * k) / N;
          for (let i = 0; i < N; i++) {
            const x = chSamples[off + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)));
            re += x * Math.cos(ang * i);
            im += x * Math.sin(ang * i);
          }
          spec[k] += re * re + im * im;
        }
      }
      if (counted > 0) {
        let logSum = 0;
        let linSum = 0;
        const bins = N / 2 - 1;
        for (let k = 1; k < N / 2; k++) {
          const p = Math.max(spec[k] / counted, 1e-18);
          logSum += Math.log(p);
          linSum += p;
        }
        chFlats.push(Math.exp(logSum / bins) / Math.max(linSum / bins, 1e-18));
      }
    }
    if (chFlats.length > 0) {
      minChannelFlatness = Math.min(...chFlats);
      maxChannelFlatness = Math.max(...chFlats);
      spectralFlatness = chFlats.reduce((a, b) => a + b, 0) / chFlats.length;
    }
  }

  // The adjacent-sample sum has gain 2*cos(pi*f/rate). Concentration past
  // 21.5 kHz has little energy even through this gentler-than-audible filter.
  const ultrasonicGainSquared = (2 * Math.cos(Math.PI * 21_500 / sampleRate)) ** 2;
  return {
    format: 'wav',
    sampleRate,
    channels,
    bitsPerSample,
    frames,
    durationMs,
    peakLinear: maxAbs,
    peakDbfs: 20 * Math.log10(maxAbs),
    // RMS-based estimate calibrated to this project's slot windows.
    lufs: -0.691 + 10 * Math.log10(sumSq / (frames * channels)),
    dcOffset: Math.max(...sums.map((sum) => Math.abs(sum / frames))),
    zcrHz: Math.round(zeroCrossings * 500_000 / durationMs),
    crestDb,
    envelopeCv,
    activeWindows,
    spectralFlatness,
    minChannelFlatness,
    maxChannelFlatness,
    waveform: waveform.map((peak) => Math.round(peak * 1000) / 1000),
    ...(samples ? { samples } : {}),
    activeFrames,
    nearNyquist: sumSq > 0 && adjacentPower < sumSq * ultrasonicGainSquared,
  };
}

function checkShape(info, limits) {
  if (Array.isArray(limits.allowedSampleRates) && !limits.allowedSampleRates.includes(info.sampleRate)) {
    return `sample rate ${info.sampleRate} Hz is not allowed (expected ${limits.allowedSampleRates.join(', ')})`;
  }
  if (limits.maxChannels !== undefined && info.channels > limits.maxChannels) {
    return `channel count ${info.channels} exceeds limit ${limits.maxChannels}`;
  }
  if (info.durationMs !== null) {
    if (limits.minDurationMs !== undefined && info.durationMs < limits.minDurationMs) {
      return `audio duration ${info.durationMs.toFixed(3)} ms is shorter than minimum ${limits.minDurationMs} ms`;
    }
    if (limits.maxDurationMs !== undefined && info.durationMs > limits.maxDurationMs) {
      return `audio duration ${info.durationMs.toFixed(3)} ms exceeds maximum ${limits.maxDurationMs} ms`;
    }
  }
  return null;
}

function parseOggHeader(buf) {
  if (buf.length < 36 || buf.subarray(0, 4).toString('ascii') !== 'OggS') return null;
  const segCount = buf[26];
  const payloadStart = 27 + segCount;
  if (payloadStart + 19 > buf.length) throw new Error('truncated OGG identification header');
  const head = buf.subarray(payloadStart);
  if (head.subarray(0, 8).toString('ascii') === 'OpusHead') {
    const channels = head[9];
    const sampleRate = head.readUInt32LE(12);
    return { format: 'ogg-opus', sampleRate, channels, durationMs: null, peakDbfs: null, lufs: null, dcOffset: null, waveform: null };
  }
  if (head[0] === 1 && head.subarray(1, 7).toString('ascii') === 'vorbis') {
    const channels = head[11];
    const sampleRate = head.readUInt32LE(12);
    return { format: 'ogg-vorbis', sampleRate, channels, durationMs: null, peakDbfs: null, lufs: null, dcOffset: null, waveform: null };
  }
  throw new Error('unsupported OGG stream codec (expected Opus or Vorbis)');
}

export function inspectAudio(buf, limits = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < 36) {
    return { ok: false, reason: 'audio buffer is empty or truncated' };
  }
  let info;
  try {
    info = parseWav(buf, limits) ?? (limits.wavOnly ? null : parseOggHeader(buf));
  } catch (error) {
    return { ok: false, reason: `invalid audio: ${error.message}` };
  }
  if (!info) return { ok: false, reason: limits.wavOnly ? 'unsupported audio format (expected PCM WAV)' : 'unsupported audio format (expected PCM WAV or OGG)' };
  if (info.format !== 'wav') {
    const shapeError = checkShape(info, limits);
    if (shapeError) return { ok: false, reason: shapeError };
  }

  if (info.peakDbfs !== null) {
    if (limits.minPeakDbfs !== undefined && info.peakDbfs < limits.minPeakDbfs) {
      return { ok: false, reason: `audio peak ${info.peakDbfs.toFixed(3)} dBFS is too quiet or silent (minimum ${limits.minPeakDbfs} dBFS)` };
    }
    if (limits.maxPeakDbfs !== undefined && info.peakDbfs > limits.maxPeakDbfs) {
      return { ok: false, reason: `audio peak ${info.peakDbfs.toFixed(3)} dBFS clips above ceiling ${limits.maxPeakDbfs} dBFS` };
    }
  }
  if (info.lufs !== null) {
    if (limits.minLufs !== undefined && info.lufs < limits.minLufs) {
      return { ok: false, reason: `integrated loudness ${info.lufs.toFixed(3)} LUFS is below minimum ${limits.minLufs} LUFS` };
    }
    if (limits.maxLufs !== undefined && info.lufs > limits.maxLufs) {
      return { ok: false, reason: `integrated loudness ${info.lufs.toFixed(3)} LUFS exceeds maximum ${limits.maxLufs} LUFS` };
    }
  }
  if (info.dcOffset !== null && limits.maxDcOffset !== undefined && info.dcOffset > limits.maxDcOffset) {
    return { ok: false, reason: `DC offset ${info.dcOffset.toFixed(6)} exceeds limit ${limits.maxDcOffset}` };
  }

  return { ok: true, ...info };
}
