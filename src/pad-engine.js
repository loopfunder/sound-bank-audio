// Web Audio playback engine for the Browser SFX Soundboard.
// Handles lazy AudioContext init, CORS WAV fetch/decode caching, per-pad pitch/gain/loop,
// real-time oscilloscope + stereo dB level metering, and a lookahead 16-step sequencer.

import { clampBpm, clampGain, clampRate, STEP_COUNT } from './pad-map.js';

const DB_FLOOR = -60;

function linearToDb(amp) {
  if (!Number.isFinite(amp) || amp <= 0.0001) return DB_FLOOR;
  return Math.max(DB_FLOOR, 20 * Math.log10(amp));
}

export function computeBufferPeaks(audioBuffer, binCount = 96) {
  if (!audioBuffer || !audioBuffer.length || binCount < 1) return [];
  const channels = audioBuffer.numberOfChannels || 1;
  const length = audioBuffer.length;
  const blockSize = Math.max(1, Math.floor(length / binCount));
  const peaks = new Array(binCount).fill(0);

  for (let ch = 0; ch < channels; ch++) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = 0; i < binCount; i++) {
      const start = Math.floor((i * length) / binCount);
      const end = Math.min(length, start + blockSize);
      let max = 0;
      const step = Math.max(1, Math.floor((end - start) / 128));
      for (let j = start; j < end; j += step) {
        const abs = Math.abs(data[j]);
        if (abs > max) max = abs;
      }
      if (max > peaks[i]) peaks[i] = max;
    }
  }
  return peaks;
}

export class SoundboardEngine {
  constructor({ siteRoot, onVoiceChange = () => {}, onStep = () => {} }) {
    this.siteRoot = siteRoot;
    this.onVoiceChange = onVoiceChange;
    this.onStep = onStep;

    this.ctx = null;
    this.masterGain = null;
    this.analyser = null;
    this.splitter = null;
    this.analyserL = null;
    this.analyserR = null;
    this.masterVolume = 0.9;

    this.timeData = new Float32Array(1024);
    this.leftData = new Float32Array(512);
    this.rightData = new Float32Array(512);
    this.peakHoldL = DB_FLOOR;
    this.peakHoldR = DB_FLOOR;

    this.rawCache = new Map();
    this.rawFetches = new Map();
    this.bufferCache = new Map();
    this.peakCache = new Map();
    this.decodePromises = new Map();

    // A trigger can be stopped while a shared WAV is still fetching or decoding.
    // Cancel the request to play, keeping the cached media for other listeners.
    this.pending = new Set();
    this.voices = new Map();
    this.nextVoiceId = 1;

    // Sequencer state
    this.seqRunning = false;
    this.seqTimer = null;
    this.seqBpm = 116;
    this.seqCurrentStep = -1;
    this.seqNextStep = 0;
    this.seqNextNoteTime = 0;
    this.seqCallbacks = null;
  }

  ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) {
        throw new Error('Web Audio API is unavailable in this browser');
      }
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.masterVolume;

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.smoothingTimeConstant = 0.72;

      this.splitter = this.ctx.createChannelSplitter(2);
      this.analyserL = this.ctx.createAnalyser();
      this.analyserL.fftSize = 512;
      this.analyserL.smoothingTimeConstant = 0.6;
      this.analyserR = this.ctx.createAnalyser();
      this.analyserR.fftSize = 512;
      this.analyserR.smoothingTimeConstant = 0.6;

      this.masterGain.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);

      this.masterGain.connect(this.splitter);
      this.splitter.connect(this.analyserL, 0);
      this.splitter.connect(this.analyserR, 1);

      this.timeData = new Float32Array(this.analyser.fftSize);
      this.leftData = new Float32Array(this.analyserL.fftSize);
      this.rightData = new Float32Array(this.analyserR.fftSize);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  setMasterVolume(value) {
    const safe = Math.max(0, Math.min(1, Number(value) || 0));
    this.masterVolume = safe;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(safe, this.ctx.currentTime, 0.015);
    }
  }

  resolveAudioUrl(sound) {
    return new URL(sound.audio.audio_url, this.siteRoot).href;
  }

  async fetchRawBytes(sound) {
    const id = sound.id;
    if (this.rawCache.has(id)) return this.rawCache.get(id);
    if (this.rawFetches.has(id)) return this.rawFetches.get(id);

    const url = this.resolveAudioUrl(sound);
    const promise = fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${sound.id}`);
        return res.arrayBuffer();
      })
      .then((buf) => {
        const bytes = new Uint8Array(buf);
        this.rawCache.set(id, bytes);
        this.rawFetches.delete(id);
        return bytes;
      })
      .catch((err) => {
        this.rawFetches.delete(id);
        throw err;
      });

    this.rawFetches.set(id, promise);
    return promise;
  }

  async loadBuffer(sound) {
    const id = sound.id;
    if (this.bufferCache.has(id)) return this.bufferCache.get(id);
    if (this.decodePromises.has(id)) return this.decodePromises.get(id);

    const ctx = this.ensureContext();
    const promise = this.fetchRawBytes(sound)
      .then((bytes) => {
        // Slice to hand decodeAudioData an owned copy so rawCache stays intact for ZIP export.
        const copy = bytes.slice().buffer;
        return ctx.decodeAudioData(copy);
      })
      .then((audioBuffer) => {
        this.bufferCache.set(id, audioBuffer);
        this.peakCache.set(id, computeBufferPeaks(audioBuffer, 96));
        this.decodePromises.delete(id);
        return audioBuffer;
      })
      .catch((err) => {
        this.decodePromises.delete(id);
        throw err;
      });

    this.decodePromises.set(id, promise);
    return promise;
  }

  getDecodedPeaks(soundId) {
    return this.peakCache.get(soundId) ?? null;
  }

  hasPendingTriggers() {
    return this.pending.size > 0;
  }

  hasActiveLoop(soundId) {
    for (const request of this.pending) {
      if (request.soundId === soundId && request.loop) return true;
    }
    for (const v of this.voices.values()) {
      if (v.soundId === soundId && v.loop) return true;
    }
    return false;
  }

  activeVoiceCount() {
    return this.voices.size;
  }

  getPadProgress(soundId) {
    if (!this.ctx) return null;
    let latest = null;
    for (const v of this.voices.values()) {
      if (v.soundId === soundId) {
        if (!latest || v.startedAt > latest.startedAt) latest = v;
      }
    }
    if (!latest || !latest.duration) return null;
    const elapsed = (this.ctx.currentTime - latest.startedAt) * latest.rate;
    if (elapsed < 0) return 0;
    if (latest.loop) return (elapsed % latest.duration) / latest.duration;
    return Math.min(1, elapsed / latest.duration);
  }

  async trigger(sound, settings, { when = null, toggleLoop = false, sequenced = false } = {}) {
    const ctx = this.ensureContext();
    const request = {
      soundId: sound.id,
      rate: clampRate(settings?.rate ?? 1),
      gain: clampGain(settings?.gain ?? 1),
      loop: !sequenced && Boolean(settings?.loop),
      sequenced,
    };
    if (request.loop) {
      const toggledOff = toggleLoop && this.hasActiveLoop(sound.id);
      this.stopPad(sound.id);
      if (toggledOff) return { stoppedLoop: true };
    }

    this.pending.add(request);
    let buffer;
    try {
      buffer = await this.loadBuffer(sound);
    } catch (error) {
      if (!this.pending.delete(request)) return { cancelled: true };
      throw error;
    }
    if (!this.pending.delete(request)) return { cancelled: true };

    const { rate, gain, loop } = request;
    const startTime = when !== null ? Math.max(ctx.currentTime, when) : ctx.currentTime;

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.setValueAtTime(rate, startTime);
    source.loop = loop;

    const gainNode = ctx.createGain();
    gainNode.gain.setValueAtTime(gain, startTime);

    source.connect(gainNode);
    gainNode.connect(this.masterGain);

    const voiceId = this.nextVoiceId++;
    const voice = {
      id: voiceId,
      soundId: sound.id,
      sequenced,
      source,
      gainNode,
      startedAt: startTime,
      duration: buffer.duration,
      rate,
      loop,
    };
    this.voices.set(voiceId, voice);
    this.onVoiceChange();

    source.addEventListener('ended', () => {
      this.voices.delete(voiceId);
      try {
        source.disconnect();
        gainNode.disconnect();
      } catch {
        // Already disconnected
      }
      this.onVoiceChange();
    });

    source.start(startTime);
    return { voiceId, buffer, stoppedLoop: false };
  }

  updateLivePadSettings(soundId, settings) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const rate = clampRate(settings?.rate ?? 1);
    const gain = clampGain(settings?.gain ?? 1);
    const loop = Boolean(settings?.loop);

    for (const request of this.pending) {
      if (request.soundId !== soundId) continue;
      Object.assign(request, { rate, gain, loop: !request.sequenced && loop });
    }

    for (const v of this.voices.values()) {
      if (v.soundId !== soundId) continue;
      v.rate = rate;
      v.loop = !v.sequenced && loop;
      v.source.playbackRate.setTargetAtTime(rate, now, 0.015);
      v.gainNode.gain.setTargetAtTime(gain, now, 0.015);
      v.source.loop = v.loop;
    }
  }

  stopMatching(matches) {
    for (const request of this.pending) {
      if (matches(request)) this.pending.delete(request);
    }
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    let stopped = false;
    for (const [id, v] of this.voices.entries()) {
      if (!matches(v)) continue;
      this.voices.delete(id);
      stopped = true;
      try {
        v.gainNode.gain.cancelScheduledValues(now);
        v.gainNode.gain.setValueAtTime(v.gainNode.gain.value, now);
        v.gainNode.gain.linearRampToValueAtTime(0.0001, now + 0.012);
        v.source.stop(now + 0.015);
      } catch {
        // Voice may already have stopped
      }
    }
    if (stopped) this.onVoiceChange();
  }

  stopPad(soundId) {
    this.stopMatching(v => v.soundId === soundId);
  }

  stopAll() {
    this.stopSequencer();
    this.stopMatching(() => true);
  }

  setBpm(bpm) {
    this.seqBpm = clampBpm(bpm);
  }

  startSequencer({ getStepTriggers }) {
    const ctx = this.ensureContext();
    this.stopSequencer();
    this.seqRunning = true;
    this.seqNextStep = 0;
    this.seqCurrentStep = -1;
    this.seqNextNoteTime = ctx.currentTime + 0.03;
    const session = { getStepTriggers };
    this.seqCallbacks = session;

    const scheduleAheadSec = 0.12;
    const lookaheadMs = 25;

    const tick = () => {
      if (this.seqCallbacks !== session || !this.ctx) return;
      while (this.seqNextNoteTime < this.ctx.currentTime + scheduleAheadSec) {
        const step = this.seqNextStep;
        const when = this.seqNextNoteTime;
        const triggers = session.getStepTriggers(step) || [];
        for (const { sound, settings } of triggers) {
          this.trigger(sound, settings, { when, sequenced: true }).catch(() => {});
        }
        const delayMs = Math.max(0, (when - this.ctx.currentTime) * 1000);
        const triggeredIds = triggers.map((t) => t.sound.id);
        window.setTimeout(() => {
          if (this.seqCallbacks !== session) return;
          this.seqCurrentStep = step;
          this.onStep(step, triggeredIds);
        }, delayMs);

        const secondsPer16th = 60 / this.seqBpm / 4;
        this.seqNextNoteTime += secondsPer16th;
        this.seqNextStep = (this.seqNextStep + 1) % STEP_COUNT;
      }
    };

    tick();
    this.seqTimer = window.setInterval(tick, lookaheadMs);
  }

  stopSequencer() {
    this.seqRunning = false;
    this.seqCallbacks = null;
    this.stopMatching(v => v.sequenced);
    if (this.seqTimer !== null) {
      window.clearInterval(this.seqTimer);
      this.seqTimer = null;
    }
    this.seqCurrentStep = -1;
    this.onStep(-1, []);
  }

  readTelemetry() {
    if (!this.analyser || !this.analyserL || !this.analyserR) {
      this.timeData.fill(0);
      this.peakHoldL = Math.max(DB_FLOOR, this.peakHoldL - 1.2);
      this.peakHoldR = Math.max(DB_FLOOR, this.peakHoldR - 1.2);
      return {
        timeData: this.timeData,
        leftRmsDb: DB_FLOOR,
        rightRmsDb: DB_FLOOR,
        leftPeakDb: this.peakHoldL,
        rightPeakDb: this.peakHoldR,
        peakDb: Math.max(this.peakHoldL, this.peakHoldR),
        activeVoices: this.voices.size,
        hasSignal: false,
      };
    }

    this.analyser.getFloatTimeDomainData(this.timeData);
    this.analyserL.getFloatTimeDomainData(this.leftData);
    this.analyserR.getFloatTimeDomainData(this.rightData);

    const measure = (arr) => {
      let sumSq = 0;
      let peak = 0;
      for (let i = 0; i < arr.length; i++) {
        const s = arr[i];
        const abs = Math.abs(s);
        if (abs > peak) peak = abs;
        sumSq += s * s;
      }
      return { rms: Math.sqrt(sumSq / arr.length), peak };
    };

    const mL = measure(this.leftData);
    const mR = measure(this.rightData);
    // Mono audio split across 2 channels may only populate ch 0 in some Web Audio graphs; mirror if R is silent.
    const rPeak = mR.peak > 0.0001 ? mR.peak : mL.peak;
    const rRms = mR.rms > 0.0001 ? mR.rms : mL.rms;

    const leftRmsDb = linearToDb(mL.rms);
    const rightRmsDb = linearToDb(rRms);
    const instPeakL = linearToDb(mL.peak);
    const instPeakR = linearToDb(rPeak);

    this.peakHoldL = instPeakL >= this.peakHoldL ? instPeakL : Math.max(DB_FLOOR, this.peakHoldL - 0.65);
    this.peakHoldR = instPeakR >= this.peakHoldR ? instPeakR : Math.max(DB_FLOOR, this.peakHoldR - 0.65);

    const hasSignal = mL.peak > 0.0005 || rPeak > 0.0005;
    return {
      timeData: this.timeData,
      leftRmsDb,
      rightRmsDb,
      leftPeakDb: this.peakHoldL,
      rightPeakDb: this.peakHoldR,
      peakDb: Math.max(instPeakL, instPeakR),
      activeVoices: this.voices.size,
      hasSignal,
    };
  }
}
