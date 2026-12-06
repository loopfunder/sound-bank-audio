// Deterministic waveform SVG + Hann-windowed DFT log-spectrogram PNG generator for Sound Bank Audio.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { buildIndexData } from './registry/registry-format.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CAT_COLORS = {
  UI: { accent: '#38bdf8', glow: '#7dd3fc', tint: '#10212e', rgb: [56, 189, 248], glowRgb: [125, 211, 252] },
  Foley: { accent: '#f59e0b', glow: '#fcd34d', tint: '#281d0e', rgb: [245, 158, 11], glowRgb: [252, 211, 77] },
  Mechanical: { accent: '#a78bfa', glow: '#d8b4fe', tint: '#1d162c', rgb: [167, 139, 250], glowRgb: [216, 180, 254] },
  Nature: { accent: '#34d399', glow: '#6ee7b7', tint: '#0f251e', rgb: [52, 211, 153], glowRgb: [110, 231, 183] },
  Musical: { accent: '#fb7185', glow: '#fda4af', tint: '#2a131a', rgb: [251, 113, 133], glowRgb: [253, 164, 175] },
};

const SPEC_FRAMES = 64;
const SPEC_BANDS = 32;
const FFT_SIZE = 512;

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function decodeWavMono(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44) return null;
  if (buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WAVE') return null;
  let offset = 12;
  let fmt = -1;
  let dataStart = -1;
  let dataSize = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.subarray(offset, offset + 4).toString('ascii');
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ' && body + 16 <= buf.length) fmt = body;
    else if (id === 'data') {
      dataStart = body;
      dataSize = Math.min(size, Math.max(0, buf.length - body));
    }
    offset = body + size + (size % 2);
  }
  if (fmt < 0 || dataStart < 0) return null;
  const audioFormat = buf.readUInt16LE(fmt);
  const channels = buf.readUInt16LE(fmt + 2);
  const sampleRate = buf.readUInt32LE(fmt + 4);
  const bitsPerSample = buf.readUInt16LE(fmt + 14);
  if ((audioFormat !== 1 && audioFormat !== 3) || channels < 1 || sampleRate < 1) return null;
  if (![16, 24, 32].includes(bitsPerSample) || (audioFormat === 3 && bitsPerSample !== 32)) return null;
  const bps = bitsPerSample / 8;
  const frameSize = channels * bps;
  const frames = Math.floor(dataSize / frameSize);
  if (frames < 1) return null;
  const mono = new Float64Array(frames);
  for (let f = 0; f < frames; f++) {
    let acc = 0;
    for (let ch = 0; ch < channels; ch++) {
      const p = dataStart + f * frameSize + ch * bps;
      const v = audioFormat === 3
        ? buf.readFloatLE(p)
        : bitsPerSample === 16
          ? buf.readInt16LE(p) / 32768
          : bitsPerSample === 24
            ? buf.readIntLE(p, 3) / 8388608
            : buf.readInt32LE(p) / 2147483648;
      if (Number.isFinite(v)) acc += v;
    }
    mono[f] = acc / channels;
  }
  return { sampleRate, frames, mono };
}

// In-place radix-2 Cooley-Tukey FFT (exact O(N log N) DFT).
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (-2 * Math.PI) / len;
    const wReStep = Math.cos(ang);
    const wImStep = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextRe = wRe * wReStep - wIm * wImStep;
        wIm = wRe * wImStep + wIm * wReStep;
        wRe = nextRe;
      }
    }
  }
}

const HANN = Float64Array.from({ length: FFT_SIZE }, (_, i) => 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1))));

export function computeSpectrogramGrid(wavBuf) {
  const decoded = decodeWavMono(wavBuf);
  if (!decoded) return null;
  const { sampleRate, frames, mono } = decoded;
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  const db = new Float64Array(SPEC_FRAMES * SPEC_BANDS);
  const fMin = 60;
  const fMax = Math.min(18_000, sampleRate * 0.48);
  let maxDb = -120;

  for (let t = 0; t < SPEC_FRAMES; t++) {
    const center = Math.floor(((t + 0.5) * frames) / SPEC_FRAMES);
    const start = Math.max(0, Math.min(frames - FFT_SIZE, center - (FFT_SIZE >> 1)));
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < FFT_SIZE && start + i < frames; i++) {
      re[i] = mono[start + i] * HANN[i];
    }
    fft(re, im);

    for (let b = 0; b < SPEC_BANDS; b++) {
      const fLo = fMin * (fMax / fMin) ** (b / SPEC_BANDS);
      const fHi = fMin * (fMax / fMin) ** ((b + 1) / SPEC_BANDS);
      const kLo = Math.max(1, Math.floor((fLo * FFT_SIZE) / sampleRate));
      const kHi = Math.min(FFT_SIZE / 2 - 1, Math.max(kLo, Math.ceil((fHi * FFT_SIZE) / sampleRate)));
      let peakPow = 0;
      for (let k = kLo; k <= kHi; k++) {
        const p = re[k] * re[k] + im[k] * im[k];
        if (p > peakPow) peakPow = p;
      }
      const valDb = 10 * Math.log10(peakPow / (FFT_SIZE * FFT_SIZE) + 1e-12);
      db[t * SPEC_BANDS + b] = valDb;
      if (valDb > maxDb) maxDb = valDb;
    }
  }

  const floorDb = maxDb - 60;
  const grid = new Uint8Array(SPEC_FRAMES * SPEC_BANDS);
  for (let i = 0; i < db.length; i++) {
    const norm = Math.max(0, Math.min(1, (db[i] - floorDb) / 60));
    grid[i] = Math.round(Math.pow(norm, 0.85) * 255);
  }
  return grid;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])) >>> 0, 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function lerpRgb(a, b, t) {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

function heatmapColor(norm) {
  const stops = [
    [0.0, [11, 17, 27]],
    [0.2, [16, 44, 72]],
    [0.42, [14, 116, 144]],
    [0.64, [56, 189, 248]],
    [0.82, [245, 158, 11]],
    [0.94, [254, 240, 138]],
    [1.0, [255, 255, 255]],
  ];
  for (let i = 1; i < stops.length; i++) {
    if (norm <= stops[i][0]) {
      const [t0, c0] = stops[i - 1];
      const [t1, c1] = stops[i];
      return lerpRgb(c0, c1, (norm - t0) / Math.max(1e-6, t1 - t0));
    }
  }
  return stops[stops.length - 1][1];
}

function buildPalette(catRgb, catGlowRgb) {
  // Indices:
  // 0: background #0b111b
  // 1: border #1e293b
  // 2: divider/center #334155
  // 3: category accent
  // 4: category glow
  // 5: waveform dim
  // 6..127: 122 heatmap levels
  const palette = new Uint8Array(128 * 3);
  const set = (idx, [r, g, b]) => {
    palette[idx * 3] = r;
    palette[idx * 3 + 1] = g;
    palette[idx * 3 + 2] = b;
  };
  set(0, [11, 17, 27]);
  set(1, [30, 41, 59]);
  set(2, [51, 65, 85]);
  set(3, catRgb);
  set(4, catGlowRgb);
  set(5, lerpRgb([11, 17, 27], catRgb, 0.45));
  for (let i = 6; i < 128; i++) {
    set(i, heatmapColor((i - 6) / 121));
  }
  return palette;
}

function encodeIndexedPng(width, height, pixels, palette) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 3; // indexed color
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  // Filter type 1 (Sub) yields compact compression for smooth spectrogram gradients.
  const raw = Buffer.alloc(height * (1 + width));
  for (let y = 0; y < height; y++) {
    const rowOff = y * (1 + width);
    const srcOff = y * width;
    raw[rowOff] = 1;
    let prev = 0;
    for (let x = 0; x < width; x++) {
      const val = pixels[srcOff + x];
      raw[rowOff + 1 + x] = (val - prev) & 0xff;
      prev = val;
    }
  }
  const idat = deflateSync(raw, { level: 9 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('PLTE', Buffer.from(palette)),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function sampleGridBilinear(grid, tx, by) {
  const x = Math.max(0, Math.min(SPEC_FRAMES - 1, tx));
  const y = Math.max(0, Math.min(SPEC_BANDS - 1, by));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(SPEC_FRAMES - 1, x0 + 1);
  const y1 = Math.min(SPEC_BANDS - 1, y0 + 1);
  const dx = x - x0;
  const dy = y - y0;
  const v00 = grid[x0 * SPEC_BANDS + y0];
  const v10 = grid[x1 * SPEC_BANDS + y0];
  const v01 = grid[x0 * SPEC_BANDS + y1];
  const v11 = grid[x1 * SPEC_BANDS + y1];
  return (v00 * (1 - dx) + v10 * dx) * (1 - dy) + (v01 * (1 - dx) + v11 * dx) * dy;
}

export function renderDualPreviewPng(s, grid) {
  const pal = CAT_COLORS[s.category] ?? CAT_COLORS.Foley;
  const palette = buildPalette(pal.rgb, pal.glowRgb);
  const W = 240;
  const H = 150;
  const px = new Uint8Array(W * H);

  // Top accent bar & frame border
  for (let x = 0; x < W; x++) {
    px[x] = 3;
    px[W + x] = 3;
    px[(H - 1) * W + x] = 1;
  }
  for (let y = 2; y < H; y++) {
    px[y * W] = 1;
    px[y * W + W - 1] = 1;
  }

  // Waveform band (y = 8..72, center y = 40)
  const waveCenter = 40;
  for (let x = 8; x < W - 8; x++) px[waveCenter * W + x] = 2;
  const wf = Array.isArray(s.audio?.stats?.waveform) && s.audio.stats.waveform.length === 64
    ? s.audio.stats.waveform
    : Array.from({ length: 64 }, (_, i) => Math.abs(Math.sin((i + 1) * 0.45)) * 0.5);
  for (let i = 0; i < 64; i++) {
    const amp = Math.max(0.04, Math.min(1, wf[i]));
    const halfH = Math.max(1, Math.round(amp * 30));
    const x0 = 8 + Math.floor((i * 224) / 64);
    const x1 = Math.max(x0 + 1, x0 + 2);
    for (let dy = -halfH; dy <= halfH; dy++) {
      const y = waveCenter + dy;
      const idx = Math.abs(dy) <= Math.ceil(halfH * 0.45) ? 4 : Math.abs(dy) <= Math.ceil(halfH * 0.8) ? 3 : 5;
      for (let x = x0; x < x1 && x < W - 8; x++) px[y * W + x] = idx;
    }
  }

  // Divider line
  for (let x = 8; x < W - 8; x++) px[76 * W + x] = 2;

  // Spectrogram band (x = 8..231, y = 80..143)
  const sx0 = 8;
  const sw = 224;
  const sy0 = 80;
  const sh = 64;
  for (let y = 0; y < sh; y++) {
    const by = ((sh - 1 - y) / (sh - 1)) * (SPEC_BANDS - 1);
    for (let x = 0; x < sw; x++) {
      const tx = (x / (sw - 1)) * (SPEC_FRAMES - 1);
      const v = sampleGridBilinear(grid, tx, by) / 255;
      const colorIdx = 6 + Math.min(121, Math.round(v * 121));
      px[(sy0 + y) * W + (sx0 + x)] = colorIdx;
    }
  }

  return encodeIndexedPng(W, H, px, palette);
}

export function renderSpectrogramPng(s, grid) {
  const pal = CAT_COLORS[s.category] ?? CAT_COLORS.Foley;
  const palette = buildPalette(pal.rgb, pal.glowRgb);
  const W = 256;
  const H = 128;
  const px = new Uint8Array(W * H);

  for (let y = 0; y < H; y++) {
    const by = ((H - 1 - y) / (H - 1)) * (SPEC_BANDS - 1);
    for (let x = 0; x < W; x++) {
      const tx = (x / (W - 1)) * (SPEC_FRAMES - 1);
      const v = sampleGridBilinear(grid, tx, by) / 255;
      px[y * W + x] = 6 + Math.min(121, Math.round(v * 121));
    }
  }

  // Subtle frequency-scale ticks on the left margin and 1px frame border
  for (let x = 0; x < W; x++) {
    px[x] = 1;
    px[(H - 1) * W + x] = 1;
  }
  for (let y = 0; y < H; y++) {
    px[y * W] = 1;
    px[y * W + W - 1] = 1;
  }
  for (const tickY of [32, 64, 96]) {
    for (let x = 1; x <= 5; x++) px[tickY * W + x] = 2;
  }

  return encodeIndexedPng(W, H, px, palette);
}

export function renderSoundThumb(s) {
  const pal = CAT_COLORS[s.category] ?? CAT_COLORS.Foley;
  const ready = s.status === 'ready' && s.audio;
  const characters = [...s.title];
  const title = characters.length > 22 ? `${characters.slice(0, 21).join('')}...` : s.title;
  const bars = ready && Array.isArray(s.audio.stats?.waveform)
    ? s.audio.stats.waveform.filter((_, i) => i % 2 === 0).map((amp, i) => {
        const h = Math.max(3, Math.round(amp * 34));
        const x = 12 + i * 4.25;
        const y = 78 - Math.round(h / 2);
        return `<rect x="${x.toFixed(1)}" y="${y}" width="2.8" height="${h}" rx="1.2" fill="${pal.glow}" opacity="0.9"/>`;
      }).join('')
    : Array.from({ length: 32 }, (_, i) => {
        const env = Math.sin((i / 31) * Math.PI) * (0.4 + 0.35 * Math.sin(i * 0.9 + s.id.charCodeAt(3)));
        const h = Math.max(3, Math.round(Math.abs(env) * 26));
        const x = 12 + i * 4.25;
        const y = 78 - Math.round(h / 2);
        return `<rect x="${x.toFixed(1)}" y="${y}" width="2.4" height="${h}" rx="1" fill="${pal.accent}" opacity="0.35"/>`;
      }).join('');

  const meta = ready
    ? `${s.audio.stats?.duration_ms ?? '?'} MS · ${s.audio.stats?.lufs ?? '?'} LUFS`
    : `${s.spec.min_duration_ms}-${s.spec.max_duration_ms} MS · ${s.tier.toUpperCase()}`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 124" width="160" height="124" role="img" aria-label="${esc(s.id)} ${esc(s.title)}">
  <rect x="1" y="1" width="158" height="122" rx="8" fill="${ready ? pal.tint : '#12161f'}" stroke="${pal.accent}" stroke-width="${ready ? '1.8' : '1'}" stroke-opacity="${ready ? '0.95' : '0.45'}"/>
  <text x="12" y="20" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="10" font-weight="700" fill="${pal.glow}">${esc(s.id)}</text>
  <text x="148" y="20" text-anchor="end" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="8" fill="${pal.accent}">${esc(s.category.toUpperCase())}</text>
  <text x="12" y="38" font-family="system-ui, -apple-system, sans-serif" font-size="10.5" font-weight="600" fill="#f1f5f9">${esc(title)}</text>
  <line x1="12" y1="78" x2="148" y2="78" stroke="${pal.accent}" stroke-opacity="0.25" stroke-width="1"/>
  ${bars}
  <text x="12" y="114" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="7.5" font-weight="600" fill="${ready ? pal.glow : '#94a3b8'}">${esc(meta)}</text>
</svg>\n`;
}

function loadStatsCache(root) {
  const abs = join(root, 'desk/audio-stats.json');
  if (!existsSync(abs)) return new Map();
  const doc = JSON.parse(readFileSync(abs, 'utf8'));
  const map = new Map();
  for (const [k, v] of Object.entries(doc?.by_sha256 ?? {})) {
    if (v && typeof v === 'object') map.set(k, v);
  }
  return map;
}

function resolveSpectrogramGrid(root, s, statsCache) {
  const wavCandidates = [
    join(root, 'seed-audio', `${s.id}.wav`),
    `/tmp/r2-wav-cache/${s.id}.wav`,
    s.audio?.sha256 ? join(root, 'scratch/assets', s.audio.sha256) : null,
  ].filter(Boolean);
  for (const p of wavCandidates) {
    if (!existsSync(p)) continue;
    const buf = readFileSync(p);
    if (s.audio?.sha256 && createHash('sha256').update(buf).digest('hex') !== s.audio.sha256) continue;
    const grid = computeSpectrogramGrid(buf);
    if (grid) return grid;
  }
  const cached = s.audio?.sha256 ? statsCache.get(s.audio.sha256) : null;
  if (typeof cached?.spectrogram_b64 === 'string') {
    const raw = Buffer.from(cached.spectrogram_b64, 'base64');
    if (raw.length === SPEC_FRAMES * SPEC_BANDS) return new Uint8Array(raw);
  }
  return null;
}

export function generateThumbs(root = ROOT, preloaded = null) {
  const dir = join(root, 'thumbs');
  mkdirSync(dir, { recursive: true });
  const data = preloaded ?? buildIndexData(root, { local: true });
  const statsCache = loadStatsCache(root);
  let count = 0;
  for (const s of data.sounds) {
    const svgName = s.status === 'ready' ? `${s.id}.svg` : `slot-${s.id}.svg`;
    const svg = renderSoundThumb(s);
    if (Buffer.byteLength(svg, 'utf8') >= 20_000) throw new Error(`thumbnail ${svgName} exceeds 20 KB`);
    writeFileSync(join(dir, svgName), svg, 'utf8');
    count += 1;

    if (s.status === 'ready' && s.audio) {
      const grid = resolveSpectrogramGrid(root, s, statsCache);
      if (!grid) throw new Error(`missing spectrogram audio source for ready sound ${s.id}`);
      const dualPng = renderDualPreviewPng(s, grid);
      if (dualPng.length >= 20_000) throw new Error(`thumbnail ${s.id}.png (${dualPng.length} bytes) exceeds 20 KB`);
      writeFileSync(join(dir, `${s.id}.png`), dualPng);
      const specPng = renderSpectrogramPng(s, grid);
      if (specPng.length >= 20_000) throw new Error(`spectrogram ${s.id}-spectrogram.png (${specPng.length} bytes) exceeds 20 KB`);
      writeFileSync(join(dir, `${s.id}-spectrogram.png`), specPng);
      count += 2;
    }
  }
  return count;
}

if (import.meta.main) {
  const n = generateThumbs(ROOT);
  console.log(`Generated ${n} thumbnail/spectrogram files in thumbs/.`);
}
