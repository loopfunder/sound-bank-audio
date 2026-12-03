import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import test from 'node:test';

const installedRoot = new URL('../../../', import.meta.url);
const shared = existsSync(new URL('tools/desk-check/assets-fetch.mjs', new URL('../', import.meta.url)))
  ? new URL('../', import.meta.url) : installedRoot;
const root = shared === installedRoot ? fileURLToPath(installedRoot) : fileURLToPath(new URL('../../', import.meta.url));
const fromKit = (p) => import(new URL(p, shared));

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function makeTmp(t) {
  const dir = mkdtempSync(join(root, '.assets-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// --- Programmatic real PNG builder (CRC32 + IHDR + IDAT + IEND) ---
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function buildPng(width, height, pixelFn) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 3);
    raw[rowStart] = 0; // filter None
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixelFn(x, y);
      const off = rowStart + 1 + x * 3;
      raw[off] = r; raw[off + 1] = g; raw[off + 2] = b;
    }
  }
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}

// --- Programmatic real PCM 16-bit WAV builder ---
function buildWav({ sampleRate = 44100, channels = 1, durationMs = 500, sampleFn }) {
  const frames = Math.round((sampleRate * durationMs) / 1000);
  const dataBytes = frames * channels * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * 2, 28);
  buf.writeUInt16LE(channels * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < frames; i++) {
    const t = i / sampleRate;
    for (let ch = 0; ch < channels; ch++) {
      const v = Math.max(-1, Math.min(1, sampleFn(t, i, ch)));
      const s = Math.round(v * 32767);
      buf.writeInt16LE(s, 44 + (i * channels + ch) * 2);
    }
  }
  return buf;
}

// --- Programmatic real GLB (glTF 2.0 binary) builder ---
function buildGlb(jsonObj, binBuf = Buffer.alloc(16)) {
  const jsonRaw = Buffer.from(JSON.stringify(jsonObj), 'utf8');
  const jsonPad = (4 - (jsonRaw.length % 4)) % 4;
  const jsonChunkData = Buffer.concat([jsonRaw, Buffer.alloc(jsonPad, 0x20)]);
  const binPad = (4 - (binBuf.length % 4)) % 4;
  const binChunkData = Buffer.concat([binBuf, Buffer.alloc(binPad, 0x00)]);

  const totalLen = 12 + 8 + jsonChunkData.length + 8 + binChunkData.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); // "glTF"
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLen, 8);

  const jh = Buffer.alloc(8);
  jh.writeUInt32LE(jsonChunkData.length, 0);
  jh.writeUInt32LE(0x4e4f534a, 4); // "JSON"

  const bh = Buffer.alloc(8);
  bh.writeUInt32LE(binChunkData.length, 0);
  bh.writeUInt32LE(0x004e4942, 4); // "BIN\0"

  return Buffer.concat([header, jh, jsonChunkData, bh, binChunkData]);
}

// ---- Tests ----

test('image inspector validates PNG format, dimensions, colour budget, and perceptual dHash similarity', async () => {
  const { inspectImage } = await fromKit('tools/desk-check/inspectors/image.mjs');
  const imgA = buildPng(32, 32, (x, y) => [x * 8, y * 8, ((x + y) * 4) & 255]);
  const resA = inspectImage(imgA, { minWidth: 16, maxWidth: 128, minHeight: 16, maxHeight: 128, minDistinctColors: 8, maxDistinctColors: 4096 });
  assert.equal(resA.ok, true, resA.reason);
  assert.equal(resA.format, 'png');
  assert.equal(resA.width, 32);
  assert.equal(resA.height, 32);
  assert.match(resA.dhash, /^[0-9a-f]{16}$/);

  // Near-identical image (1 pixel tweaked) fails perceptual similarity check against prior dhash.
  const imgNear = buildPng(32, 32, (x, y) => (x === 0 && y === 0 ? [12, 12, 12] : [x * 8, y * 8, ((x + y) * 4) & 255]));
  const resDup = inspectImage(imgNear, { minWidth: 16, maxWidth: 128, minHeight: 16, maxHeight: 128, priorHashes: [resA.dhash], minHammingDistance: 10 });
  assert.equal(resDup.ok, false);
  assert.match(resDup.reason, /similar|perceptual/i);

  // Visually distinct checkerboard passes similarity check.
  const imgB = buildPng(32, 32, (x, y) => (((x >> 2) ^ (y >> 2)) & 1 ? [240, 210, 40] : [20, 40, 120 + (x * 3)]));
  const resB = inspectImage(imgB, { minWidth: 16, maxWidth: 128, minHeight: 16, maxHeight: 128, priorHashes: [resA.dhash], minHammingDistance: 8 });
  assert.equal(resB.ok, true, resB.reason);

  // Flat monochrome image fails minDistinctColors.
  const flat = buildPng(32, 32, () => [100, 100, 100]);
  assert.equal(inspectImage(flat, { minDistinctColors: 4 }).ok, false);

  // Oversized dimensions rejected.
  assert.equal(inspectImage(imgA, { maxWidth: 16 }).ok, false);

  // Non-image / SVG disguised bytes rejected.
  assert.equal(inspectImage(Buffer.from('<svg></svg>')).ok, false);
});

test('audio inspector validates WAV duration, sample rate, peak, DC offset, and LUFS loudness', async () => {
  const { inspectAudio } = await fromKit('tools/desk-check/inspectors/audio.mjs');
  const goodWav = buildWav({
    sampleRate: 44100, channels: 1, durationMs: 600,
    sampleFn: (t) => 0.35 * Math.sin(2 * Math.PI * 440 * t) * Math.exp(-2 * t),
  });
  const ok = inspectAudio(goodWav, {
    allowedSampleRates: [44100, 48000], minDurationMs: 200, maxDurationMs: 3000,
    maxPeakDbfs: -0.5, minPeakDbfs: -24, minLufs: -32, maxLufs: -8, maxDcOffset: 0.02,
  });
  assert.equal(ok.ok, true, ok.reason);
  assert.equal(ok.format, 'wav');
  assert.equal(ok.sampleRate, 44100);
  assert.ok(ok.durationMs >= 595 && ok.durationMs <= 605);
  assert.ok(ok.lufs > -32 && ok.lufs < -8);

  // Silent audio rejected.
  const silent = buildWav({ sampleRate: 44100, durationMs: 500, sampleFn: () => 0 });
  assert.equal(inspectAudio(silent, { minPeakDbfs: -40 }).ok, false);

  // Hard-clipping square wave rejected.
  const clipping = buildWav({ sampleRate: 44100, durationMs: 500, sampleFn: (t) => (Math.sin(2 * Math.PI * 220 * t) >= 0 ? 1.0 : -1.0) });
  assert.equal(inspectAudio(clipping, { maxPeakDbfs: -0.5 }).ok, false);

  // Too short / wrong sample rate / heavy DC offset rejected.
  const shortWav = buildWav({ sampleRate: 44100, durationMs: 50, sampleFn: (t) => 0.3 * Math.sin(2 * Math.PI * 440 * t) });
  assert.equal(inspectAudio(shortWav, { minDurationMs: 200 }).ok, false);

  const badRate = buildWav({ sampleRate: 11025, durationMs: 500, sampleFn: (t) => 0.3 * Math.sin(2 * Math.PI * 440 * t) });
  assert.equal(inspectAudio(badRate, { allowedSampleRates: [44100, 48000] }).ok, false);

  const dcBiased = buildWav({ sampleRate: 44100, durationMs: 500, sampleFn: (t) => 0.5 + 0.1 * Math.sin(2 * Math.PI * 440 * t) });
  assert.equal(inspectAudio(dcBiased, { maxDcOffset: 0.02 }).ok, false);
});

test('glTF binary (GLB) inspector validates triangle/texture budgets, bounds, and strictly rejects external references', async () => {
  const { inspectGlb } = await fromKit('tools/desk-check/inspectors/glb.mjs');
  const texPng = buildPng(16, 16, (x, y) => [x * 16, y * 16, 128]);
  const baseGltf = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: texPng.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: texPng.length }],
    images: [{ bufferView: 0, mimeType: 'image/png' }],
    textures: [{ source: 0 }],
    accessors: [
      { componentType: 5126, count: 6, type: 'VEC3', min: [-1, 0, -1], max: [1, 2, 1] },
      { componentType: 5123, count: 12, type: 'SCALAR' },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 4 }] }],
  };
  const glb = buildGlb(baseGltf, texPng);
  const ok = inspectGlb(glb, { maxTriangles: 100, maxVertices: 100, maxTextures: 4, maxTextureDim: 64, maxBoundExtent: 4 });
  assert.equal(ok.ok, true, ok.reason);
  assert.equal(ok.triangles, 4);
  assert.equal(ok.vertices, 6);
  assert.equal(ok.textures, 1);

  // Over triangle budget rejected.
  assert.equal(inspectGlb(glb, { maxTriangles: 2 }).ok, false);

  // Over bounding box extent rejected.
  assert.equal(inspectGlb(glb, { maxBoundExtent: 1.5 }).ok, false);

  // Over texture dimension rejected.
  assert.equal(inspectGlb(glb, { maxTextureDim: 8 }).ok, false);

  // External buffer URI or image URI strictly rejected!
  const extBuf = buildGlb({ ...baseGltf, buffers: [{ byteLength: 16, uri: 'https://evil.example/a.bin' }] }, texPng);
  const rExt1 = inspectGlb(extBuf, { maxTriangles: 100 });
  assert.equal(rExt1.ok, false);
  assert.match(rExt1.reason, /external|uri/i);

  const extImg = buildGlb({ ...baseGltf, images: [{ uri: 'texture.png' }] }, texPng);
  const rExt2 = inspectGlb(extImg, { maxTriangles: 100 });
  assert.equal(rExt2.ok, false);
  assert.match(rExt2.reason, /external|uri/i);
});

test('assets-fetch downloads only manifest hashes from quarantine, verifies SHA-256 & size, and promote runs only after accepted verdict', async t => {
  const { fetchManifestAssets } = await fromKit('tools/desk-check/assets-fetch.mjs');
  const { promoteVerifiedAssets } = await fromKit('tools/desk-check/promote.mjs');
  const tmp = makeTmp(t);
  const wav = buildWav({ sampleRate: 44100, durationMs: 300, sampleFn: (sec) => 0.3 * Math.sin(2 * Math.PI * 440 * sec) });
  const digest = sha256(wav);

  const manifest = {
    format: 'loopfunder-asset-manifest-v1',
    slot: 'a004',
    title: 'Test Sound',
    licence: 'CC-BY-4.0',
    provenance: { origin: 'synthesized', generator: 'test-synth', attested_original: true },
    assets: [{ role: 'primary-audio', sha256: digest, bytes: wav.length, media_type: 'audio/wav', licence: 'CC-BY-4.0', filename: 'a004.wav' }],
  };
  const manifestPath = join(tmp, 'submission.json');
  writeFileSync(manifestPath, JSON.stringify(manifest));

  // Quarantine download with tampered bytes -> rejected before sandbox ever starts!
  await assert.rejects(
    () => fetchManifestAssets({
      manifestPath,
      outDir: tmp,
      quarantineOrigin: 'https://quarantine.internal.test',
      allowedMediaTypes: ['audio/wav'],
      maxAssetBytes: 5 * 1024 * 1024,
      fetchImpl: async () => new Response(Buffer.from('corrupt-bytes'), { status: 200 }),
    }),
    /size|digest|mismatch/i,
  );

  // Valid quarantine fetch writes read-only file at scratch/assets/<sha256> and assets-receipt.json.
  const fetchedUrls = [];
  const receipt = await fetchManifestAssets({
    manifestPath,
    outDir: tmp,
    quarantineOrigin: 'https://quarantine.internal.test',
    allowedMediaTypes: ['audio/wav'],
    maxAssetBytes: 5 * 1024 * 1024,
    fetchImpl: async (url) => {
      fetchedUrls.push(String(url));
      return new Response(wav, { status: 200 });
    },
  });
  assert.equal(fetchedUrls.length, 1);
  assert.ok(fetchedUrls[0].startsWith(`https://quarantine.internal.test/sha256/${digest.slice(0, 2)}/${digest.slice(2, 4)}/${digest}`));
  assert.equal(receipt.assets.length, 1);
  assert.ok(existsSync(join(tmp, 'assets', digest)));

  // Promotion refuses if verdict is not accepted!
  writeFileSync(join(tmp, 'verdict.json'), JSON.stringify({ stage: 'audio-asset', item_id: 'a004', accepted: false, reason: 'failed' }));
  await assert.rejects(
    () => promoteVerifiedAssets({ outDir: tmp, stage: 'audio-asset', promoteOne: async () => assert.fail('must not promote rejected verdict') }),
    /failed|accepted/i,
  );

  // Promotion succeeds ONLY after accepted verdict and re-verifies hashes on disk!
  writeFileSync(join(tmp, 'verdict.json'), JSON.stringify({ stage: 'audio-asset', item_id: 'a004', accepted: true, stats: { lufs: -15.4 } }));
  const promoted = [];
  const res = await promoteVerifiedAssets({
    outDir: tmp,
    stage: 'audio-asset',
    promoteOne: async (entry) => { promoted.push(entry); return { promoted: true, sha256: entry.sha256 }; },
  });
  assert.equal(res.promoted.length, 1);
  assert.equal(promoted[0].sha256, digest);
  assert.equal(promoted[0].bytes, wav.length);
});
