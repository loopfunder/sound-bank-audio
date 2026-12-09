// Build catalog.json for an audio-bank project (schema: loopfunder-audio-catalog-v1).
//
//   node tools/remix/fetch-desk-credits.mjs --out _site/credits.json
//   node tools/remix/build-audio-catalog.mjs --site _site --credits _site/credits.json --out _site/catalog.json
//
// Supports both directory-per-slot (<catalog>/<id>/manifest.json + local audio) and flat manifest
// files (<catalog>/<id>.json with local seed-audio/<id>.<ext> or R2/quarantine SHA-256 assets).
// Lists audio bank slots with format metadata, sample rate, channel count, duration, loudness,
// maker credit, licence, SHA-256 hashes, and verified files.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertCleanMaker, assertCreditMatchesMaker, CATALOG_DIR, creditRequired, findThumbnail, gitCommit,
  IMAGE_MEDIA_TYPES, isMainModule, LICENCE, loadDeskCredits, META_FILE, PIECE_ID, pieceCredit, PROJECT,
  PROJECT_SLUG, PROJECT_TITLE, readGitIdentityNames, REPO_URL, resolveMakerFromMeta, round, sha256,
  SITE_BASE, stableStringify,
} from './lib.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PROBE_FILE = PROJECT.probe_file ?? 'manifest.json';
const HTTPS_URL_RE = /^https:\/\/[^\s<>"']+$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const AUDIO_EXTS = ['wav', 'ogg', 'flac'];
const SPECTROGRAM_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.svg'];

function fileEntry(rel, abs, served, baseUrl) {
  const buf = readFileSync(abs);
  return { path: rel, url: served ? `${baseUrl}${rel}` : undefined, bytes: buf.length, sha256: sha256(buf) };
}

export function parseAudioHeader(buf, kind) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (kind === 'wav') {
    if (buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WAVE') return null;
    let offset = 12;
    let sampleRate;
    let channels;
    let byteRate;
    let dataSize;
    while (offset + 8 <= buf.length) {
      const id = buf.subarray(offset, offset + 4).toString('ascii');
      const size = buf.readUInt32LE(offset + 4);
      const bodyStart = offset + 8;
      if (id === 'fmt ' && bodyStart + 16 <= buf.length) {
        channels = buf.readUInt16LE(bodyStart + 2);
        sampleRate = buf.readUInt32LE(bodyStart + 4);
        byteRate = buf.readUInt32LE(bodyStart + 8);
      } else if (id === 'data') {
        dataSize = Math.min(size, Math.max(0, buf.length - bodyStart));
      }
      offset = bodyStart + size + (size % 2);
    }
    const durationS = byteRate > 0 && dataSize !== undefined ? round(dataSize / byteRate, 3) : undefined;
    return { format: 'wav', sample_rate_hz: sampleRate, channels, duration_s: durationS };
  }
  if (kind === 'flac') {
    if (buf.subarray(0, 4).toString('ascii') !== 'fLaC') return null;
    if (buf.length < 42) return { format: 'flac' };
    // STREAMINFO block begins at offset 8 (4 byte header after magic), sample rate is 20 bits at +10
    const metaType = buf[4] & 0x7f;
    if (metaType !== 0) return { format: 'flac' };
    const b10 = buf[18];
    const b11 = buf[19];
    const b12 = buf[20];
    const sampleRate = (b10 << 12) | (b11 << 4) | (b12 >> 4);
    const channels = ((b12 >> 1) & 0x07) + 1;
    const totalSamplesHi = buf[21] & 0x0f;
    const totalSamplesLo = buf.readUInt32BE(22);
    const totalSamples = totalSamplesHi * 0x100000000 + totalSamplesLo;
    const durationS = sampleRate > 0 && totalSamples > 0 ? round(totalSamples / sampleRate, 3) : undefined;
    return { format: 'flac', sample_rate_hz: sampleRate || undefined, channels, duration_s: durationS };
  }
  if (kind === 'ogg') {
    if (buf.subarray(0, 4).toString('ascii') !== 'OggS') return null;
    const vorbisIdx = buf.indexOf(Buffer.from('\x01vorbis', 'latin1'));
    if (vorbisIdx >= 0 && vorbisIdx + 16 <= buf.length) {
      const channels = buf[vorbisIdx + 11];
      const sampleRate = buf.readUInt32LE(vorbisIdx + 12);
      return { format: 'ogg', sample_rate_hz: sampleRate || undefined, channels: channels || undefined };
    }
    const opusIdx = buf.indexOf(Buffer.from('OpusHead', 'ascii'));
    if (opusIdx >= 0 && opusIdx + 16 <= buf.length) {
      const channels = buf[opusIdx + 9];
      const sampleRate = 48000;
      return { format: 'ogg', sample_rate_hz: sampleRate, channels: channels || undefined };
    }
    return { format: 'ogg' };
  }
  return null;
}

export function parseWavAcousticStats(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44) return null;
  if (buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WAVE') return null;
  let offset = 12;
  let fmt = -1;
  let dataStart = -1;
  let dataSize = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.subarray(offset, offset + 4).toString('ascii');
    const size = buf.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    if (id === 'fmt ' && bodyStart + 16 <= buf.length) {
      fmt = bodyStart;
    } else if (id === 'data') {
      dataStart = bodyStart;
      dataSize = Math.min(size, Math.max(0, buf.length - bodyStart));
    }
    offset = bodyStart + size + (size % 2);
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
  if (frameSize < 1 || dataSize < frameSize) return null;
  const frames = Math.floor(dataSize / frameSize);
  let maxAbs = 0;
  let sumSq = 0;
  for (let f = 0; f < frames; f++) {
    for (let ch = 0; ch < channels; ch++) {
      const p = dataStart + f * frameSize + ch * bps;
      const v = audioFormat === 3
        ? buf.readFloatLE(p)
        : bitsPerSample === 16
          ? buf.readInt16LE(p) / 32768
          : bitsPerSample === 24
            ? buf.readIntLE(p, 3) / 8388608
            : buf.readInt32LE(p) / 2147483648;
      if (!Number.isFinite(v)) continue;
      const abs = Math.abs(v);
      if (abs > maxAbs) maxAbs = abs;
      sumSq += v * v;
    }
  }
  const meanSq = sumSq / (frames * channels);
  const rms = Math.sqrt(meanSq);
  return {
    sample_rate_hz: sampleRate,
    channels,
    duration_s: round(frames / sampleRate, 3),
    peak_db: maxAbs > 0 ? round(20 * Math.log10(maxAbs), 2) : undefined,
    rms_db: rms > 0 ? round(20 * Math.log10(rms), 2) : undefined,
    lufs: meanSq > 0 ? round(-0.691 + 10 * Math.log10(meanSq), 2) : undefined,
  };
}

const AUDIO_CANDIDATE_NAMES = [
  ['wav', ['sound.wav', '{id}.wav', 'audio.wav']],
  ['ogg', ['sound.ogg', '{id}.ogg', 'audio.ogg']],
  ['flac', ['sound.flac', '{id}.flac', 'audio.flac']],
  ['patch_json', ['patch.json']],
  ['manifest_json', ['manifest.json', 'asset.json']],
];

function hasSoundSlotContent(dirAbs, id) {
  if (existsSync(join(dirAbs, PROBE_FILE)) || existsSync(join(dirAbs, META_FILE)) || existsSync(join(dirAbs, 'patch.json'))) {
    return true;
  }
  for (const [, patterns] of AUDIO_CANDIDATE_NAMES) {
    for (const pat of patterns) {
      if (existsSync(join(dirAbs, pat.replace('{id}', id)))) return true;
    }
  }
  return false;
}

export function soundIds(root) {
  const dir = join(root, CATALOG_DIR);
  if (!existsSync(dir)) return [];
  const ids = new Set();
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    const st = statSync(abs);
    if (st.isDirectory()) {
      if (PIECE_ID.test(name) && hasSoundSlotContent(abs, name)) ids.add(name);
    } else if (st.isFile() && name.endsWith('.json') && name !== 'index.json') {
      const stem = name.slice(0, -5);
      if (PIECE_ID.test(stem)) ids.add(stem);
    }
  }
  return [...ids].sort();
}

function safeBaseFilename(name) {
  if (typeof name !== 'string') return null;
  const clean = name.trim();
  if (!clean || clean.includes('/') || clean.includes('\\') || clean.includes('..')) return null;
  return clean;
}

function loadAudioStatsCache(root) {
  const abs = join(root, 'desk/audio-stats.json');
  if (!existsSync(abs)) return { bySha: new Map(), byId: new Map() };
  const doc = JSON.parse(readFileSync(abs, 'utf8'));
  const bySha = new Map();
  const byId = new Map();
  const rawSha = doc?.by_sha256 && typeof doc.by_sha256 === 'object' ? doc.by_sha256 : {};
  const rawId = doc?.by_id && typeof doc.by_id === 'object' ? doc.by_id : {};
  for (const [k, v] of Object.entries(rawSha)) {
    if (SHA256_RE.test(k) && v && typeof v === 'object') bySha.set(k, v);
  }
  for (const [k, v] of Object.entries(rawId)) {
    if (v && typeof v === 'object') byId.set(k, v);
  }
  for (const [k, v] of Object.entries(doc ?? {})) {
    if (k === 'by_sha256' || k === 'by_id' || k === 'schema') continue;
    if (v && typeof v === 'object') {
      if (SHA256_RE.test(k)) bySha.set(k, v);
      else byId.set(k, v);
    }
  }
  return { bySha, byId };
}

function findSpectrogram({ root, siteDir, id, baseUrl = SITE_BASE }) {
  for (const suffix of ['-spectrogram', '-spec']) {
    for (const ext of SPECTROGRAM_EXTS) {
      const rel = `thumbs/${id}${suffix}${ext}`;
      const mediaType = IMAGE_MEDIA_TYPES[extname(rel).toLowerCase()];
      if (!mediaType) continue;
      const abs = [siteDir && join(siteDir, rel), join(root, rel)].filter(Boolean).find((p) => existsSync(p));
      if (!abs) continue;
      const buf = readFileSync(abs);
      return {
        path: rel,
        url: `${baseUrl}${rel}`,
        bytes: buf.length,
        sha256: sha256(buf),
        media_type: mediaType,
      };
    }
  }
  return undefined;
}

export function buildAudioCatalog({
  root = ROOT,
  siteDir,
  commit,
  baseUrl = SITE_BASE,
  credits = null,
  creditsPath = null,
  allowUnverifiedMakers = false,
}) {
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) throw new Error('commit must be a full 40-character sha');
  const ids = soundIds(root);
  const indexPath = join(root, CATALOG_DIR, 'index.json');
  const index = existsSync(indexPath) ? JSON.parse(readFileSync(indexPath, 'utf8')) : null;
  const deskProjectPath = join(root, 'desk/project.json');
  const deskProject = existsSync(deskProjectPath) ? JSON.parse(readFileSync(deskProjectPath, 'utf8')) : null;
  const rawPublicOrigin = [
    deskProject?.assets?.public_origin,
    index?.public_origin,
    PROJECT.assets_public_origin,
  ].find((v) => typeof v === 'string' && HTTPS_URL_RE.test(v.trim()));
  const publicOrigin = rawPublicOrigin ? rawPublicOrigin.trim().replace(/\/+$/, '') : null;

  const audioStatsCache = loadAudioStatsCache(root);
  const itemById = new Map();
  for (const row of index?.sounds ?? index?.pieces ?? index?.items ?? index?.slots ?? []) {
    const key = row?.id ?? row?.item_id ?? row?.sound_id ?? row?.slot;
    if (typeof key === 'string') itemById.set(key, row);
  }

  const creditsMap = credits instanceof Map ? credits : loadDeskCredits(root, creditsPath);
  const gitNames = allowUnverifiedMakers ? [] : readGitIdentityNames(root);

  const sounds = ids.map((id) => {
    const slotDirRel = `${CATALOG_DIR}/${id}`;
    const flatManifestRel = `${CATALOG_DIR}/${id}.json`;
    const flatManifestAbs = [siteDir && join(siteDir, flatManifestRel), join(root, flatManifestRel)]
      .filter(Boolean)
      .find((p) => existsSync(p) && statSync(p).isFile());
    const metaRel = `${slotDirRel}/${META_FILE}`;
    const metaAbs = join(root, metaRel);
    const meta = existsSync(metaAbs) ? JSON.parse(readFileSync(metaAbs, 'utf8')) : {};
    const manifestCandidate = [
      join(root, slotDirRel, PROBE_FILE),
      join(root, slotDirRel, 'asset.json'),
      join(root, slotDirRel, 'patch.json'),
      flatManifestAbs,
    ].find((p) => p && existsSync(p));
    const doc = manifestCandidate ? JSON.parse(readFileSync(manifestCandidate, 'utf8')) : {};
    const item = itemById.get(id) ?? null;

    const files = {};
    let parsedHeader = null;
    let parsedStats = null;
    for (const [key, patterns] of AUDIO_CANDIDATE_NAMES) {
      for (const pat of patterns) {
        const rel = `${slotDirRel}/${pat.replace('{id}', id)}`;
        const abs = [siteDir && join(siteDir, rel), join(root, rel)].filter(Boolean).find((p) => existsSync(p));
        if (abs) {
          const served = Boolean(!siteDir || existsSync(join(siteDir, rel)));
          files[key] = fileEntry(rel, abs, served, baseUrl);
          if (key === 'wav' || key === 'ogg' || key === 'flac') {
            const buf = readFileSync(abs);
            if (!parsedHeader) parsedHeader = parseAudioHeader(buf, key);
            if (key === 'wav' && !parsedStats) parsedStats = parseWavAcousticStats(buf);
          }
          break;
        }
      }
    }
    if (!files.manifest_json && flatManifestAbs) {
      const servedFlat = Boolean(!siteDir || existsSync(join(siteDir, flatManifestRel)));
      files.manifest_json = fileEntry(flatManifestRel, flatManifestAbs, servedFlat, baseUrl);
    }
    if (existsSync(metaAbs)) {
      const servedMeta = Boolean(!siteDir || existsSync(join(siteDir, metaRel)));
      files.meta_json = fileEntry(metaRel, metaAbs, servedMeta, baseUrl);
    }

    // Flat-slot local audio discovery (seed-audio/<id>.<ext>, <catalog>/<id>.<ext>, or seed-audio/<filename>).
    const stagedAssets = Array.isArray(doc.assets) ? doc.assets : (doc.sha256 ? [doc] : []);
    const primaryAsset = stagedAssets.find((a) => typeof a?.media_type === 'string' && a.media_type.startsWith('audio/')) ?? null;
    const primaryAssetName = safeBaseFilename(primaryAsset?.filename);
    for (const fmt of AUDIO_EXTS) {
      if (files[fmt]) continue;
      const localCandidates = [
        `seed-audio/${id}.${fmt}`,
        `${CATALOG_DIR}/${id}.${fmt}`,
        ...(primaryAssetName && primaryAssetName.toLowerCase().endsWith(`.${fmt}`)
          ? [`seed-audio/${primaryAssetName}`]
          : []),
      ];
      for (const rel of localCandidates) {
        const abs = [siteDir && join(siteDir, rel), join(root, rel)].filter(Boolean).find((p) => existsSync(p));
        if (!abs) continue;
        const buf = readFileSync(abs);
        const actualSha = sha256(buf);
        if (primaryAsset && SHA256_RE.test(primaryAsset.sha256 ?? '') && primaryAsset.sha256 !== actualSha) {
          throw new Error(`${id}: local file ${rel} sha256 ${actualSha} does not match manifest sha256 ${primaryAsset.sha256}`);
        }
        if (primaryAsset && Number.isSafeInteger(primaryAsset.bytes) && primaryAsset.bytes !== buf.length) {
          throw new Error(`${id}: local file ${rel} bytes ${buf.length} does not match manifest bytes ${primaryAsset.bytes}`);
        }
        const served = Boolean(!siteDir || existsSync(join(siteDir, rel)));
        files[fmt] = { path: rel, url: served ? `${baseUrl}${rel}` : undefined, bytes: buf.length, sha256: actualSha };
        if (!parsedHeader) parsedHeader = parseAudioHeader(buf, fmt);
        if (fmt === 'wav' && !parsedStats) parsedStats = parseWavAcousticStats(buf);
        break;
      }
    }

    // Also include staged asset references when manifest.json / asset.json / <id>.json points to sha256 blobs.
    for (const asset of stagedAssets) {
      if (typeof asset?.media_type === 'string' && asset.media_type.startsWith('audio/')) {
        const rawFmt = asset.media_type.split('/')[1];
        const stagedFormat = rawFmt === 'x-wav' ? 'wav' : rawFmt;
        if (stagedFormat && !files[stagedFormat] && SHA256_RE.test(asset.sha256 ?? '') && Number.isSafeInteger(asset.bytes)) {
          const explicitRaw = typeof asset.url === 'string'
            ? asset.url.trim()
            : (typeof asset.public_url === 'string' ? asset.public_url.trim() : '');
          const derivedR2 = !explicitRaw && publicOrigin
            ? `${publicOrigin}/sha256/${asset.sha256.slice(0, 2)}/${asset.sha256.slice(2, 4)}/${asset.sha256}`
            : '';
          const candidateUrl = explicitRaw || derivedR2;
          const stagedUrl = HTTPS_URL_RE.test(candidateUrl) ? candidateUrl : undefined;
          files[stagedFormat] = {
            path: safeBaseFilename(asset.filename) ?? `${CATALOG_DIR}/${id}.${stagedFormat}`,
            ...(stagedUrl ? { url: stagedUrl } : {}),
            sha256: asset.sha256,
            bytes: asset.bytes,
            media_type: asset.media_type,
            staged: true,
          };
          // If an exact verified blob exists locally in scratch/assets/<sha256>, inspect it offline.
          if (!parsedStats && stagedFormat === 'wav') {
            const cachedBlob = join(root, 'scratch/assets', asset.sha256);
            if (existsSync(cachedBlob)) {
              const buf = readFileSync(cachedBlob);
              if (buf.length === asset.bytes && sha256(buf) === asset.sha256) {
                if (!parsedHeader) parsedHeader = parseAudioHeader(buf, 'wav');
                parsedStats = parseWavAcousticStats(buf);
              }
            }
          }
        }
      }
    }

    const primarySha = files.wav?.sha256 ?? files.ogg?.sha256 ?? files.flac?.sha256 ?? primaryAsset?.sha256 ?? null;
    const cachedStats = (primarySha && audioStatsCache.bySha.get(primarySha)) || audioStatsCache.byId.get(id) || null;
    const indexStats = item?.audio?.stats ?? null;

    const sampleRateHz = Number.isFinite(doc.sample_rate_hz) ? doc.sample_rate_hz
      : Number.isFinite(parsedStats?.sample_rate_hz) ? parsedStats.sample_rate_hz
      : Number.isFinite(parsedHeader?.sample_rate_hz) ? parsedHeader.sample_rate_hz
      : Number.isFinite(cachedStats?.sample_rate_hz) ? cachedStats.sample_rate_hz
      : Number.isFinite(indexStats?.sample_rate) ? indexStats.sample_rate
      : Number.isFinite(indexStats?.sample_rate_hz) ? indexStats.sample_rate_hz
      : undefined;

    const channels = Number.isSafeInteger(doc.channels) ? doc.channels
      : Number.isSafeInteger(parsedStats?.channels) ? parsedStats.channels
      : Number.isSafeInteger(parsedHeader?.channels) ? parsedHeader.channels
      : Number.isSafeInteger(cachedStats?.channels) ? cachedStats.channels
      : Number.isSafeInteger(indexStats?.channels) ? indexStats.channels
      : undefined;

    const durationS = Number.isFinite(doc.duration_s) ? round(doc.duration_s, 3)
      : Number.isFinite(parsedStats?.duration_s) ? parsedStats.duration_s
      : Number.isFinite(parsedHeader?.duration_s) ? parsedHeader.duration_s
      : Number.isFinite(cachedStats?.duration_s) ? round(cachedStats.duration_s, 3)
      : Number.isFinite(indexStats?.duration_s) ? round(indexStats.duration_s, 3)
      : Number.isFinite(indexStats?.duration_ms) ? round(indexStats.duration_ms / 1000, 3)
      : undefined;

    const lufs = Number.isFinite(doc.lufs) ? round(doc.lufs, 2)
      : Number.isFinite(parsedStats?.lufs) ? parsedStats.lufs
      : Number.isFinite(cachedStats?.lufs) ? round(cachedStats.lufs, 2)
      : Number.isFinite(indexStats?.lufs) ? round(indexStats.lufs, 2)
      : undefined;

    const peakDb = Number.isFinite(doc.peak_db) ? round(doc.peak_db, 2)
      : Number.isFinite(parsedStats?.peak_db) ? parsedStats.peak_db
      : Number.isFinite(cachedStats?.peak_db) ? round(cachedStats.peak_db, 2)
      : Number.isFinite(indexStats?.peak_dbfs) ? round(indexStats.peak_dbfs, 2)
      : undefined;

    const rmsDb = Number.isFinite(doc.rms_db) ? round(doc.rms_db, 2)
      : Number.isFinite(parsedStats?.rms_db) ? parsedStats.rms_db
      : Number.isFinite(cachedStats?.rms_db) ? round(cachedStats.rms_db, 2)
      : Number.isFinite(indexStats?.rms_db) ? round(indexStats.rms_db, 2)
      : Number.isFinite(lufs) ? round(lufs + 0.691, 2)
      : undefined;

    const licence = doc.licence ?? meta.licence ?? item?.licence ?? LICENCE.allowed[0];
    const deskCredit = creditsMap.get(id) ?? null;
    const indexAuthor = typeof item?.audio?.author === 'string' && item.audio.author !== 'contributor'
      ? item.audio.author
      : null;
    const maker = deskCredit?.maker
      ?? item?.builder
      ?? item?.handle
      ?? item?.maker
      ?? indexAuthor
      ?? resolveMakerFromMeta(meta)
      ?? resolveMakerFromMeta(doc)
      ?? null;
    const verifiedDeskMaker = Boolean(deskCredit?.maker);
    if (!allowUnverifiedMakers) {
      assertCleanMaker(maker, { gitNames, verifiedDeskMaker, context: id });
    }
    const title = doc.title ?? meta.title ?? item?.title ?? `Sound ${id}`;
    const credit = pieceCredit({ title, maker, projectTitle: PROJECT_TITLE, licence });
    assertCreditMatchesMaker({ maker, credit, context: id });

    return {
      id,
      title,
      note: doc.note ?? doc.provenance?.notes ?? meta.note,
      category: doc.category ?? meta.category ?? item?.category,
      maker,
      licence,
      credit,
      credit_required: creditRequired(licence),
      sample_rate_hz: sampleRateHz,
      channels,
      duration_s: durationS,
      lufs,
      peak_db: peakDb,
      rms_db: rmsDb,
      files,
      thumbnail: findThumbnail({ root, siteDir, id, preview: item?.preview, baseUrl }),
      spectrogram: findSpectrogram({ root, siteDir, id, baseUrl }),
    };
  });

  const formats = {};
  if (sounds.some((s) => s.files.wav)) {
    formats.wav = { media_type: 'audio/wav', note: 'uncompressed PCM WAV audio', present: true, served: sounds.some((s) => Boolean(s.files.wav?.url)) };
  }
  if (sounds.some((s) => s.files.ogg)) {
    formats.ogg = { media_type: 'audio/ogg', note: 'Ogg Vorbis/Opus audio', present: true, served: sounds.some((s) => Boolean(s.files.ogg?.url)) };
  }
  if (sounds.some((s) => s.files.flac)) {
    formats.flac = { media_type: 'audio/flac', note: 'lossless FLAC audio', present: true, served: sounds.some((s) => Boolean(s.files.flac?.url)) };
  }
  if (sounds.some((s) => s.files.patch_json)) {
    formats.patch_json = { media_type: 'application/json', note: 'procedural synth or Foley patch recipe', present: true, served: sounds.some((s) => Boolean(s.files.patch_json?.url)) };
  }
  if (sounds.some((s) => s.files.manifest_json)) {
    formats.manifest_json = { media_type: 'application/json', note: 'audio asset manifest and provenance', present: true, served: sounds.some((s) => Boolean(s.files.manifest_json?.url)) };
  }

  const deskItemsDir = join(root, 'desk/items');
  const slots = existsSync(deskItemsDir)
    ? readdirSync(deskItemsDir).filter((n) => n.endsWith('.json')).length
    : (index?.counts?.total ?? sounds.length);

  return {
    schema: 'loopfunder-audio-catalog-v1',
    project: { slug: PROJECT_SLUG, title: PROJECT_TITLE, site: baseUrl },
    commit,
    base_url: baseUrl,
    licence: {
      assets: LICENCE.assets,
      code: LICENCE.code,
      credit: LICENCE.credit,
      summary: LICENCE.summary,
      credit_line: LICENCE.credit_line,
    },
    counts: { sounds: sounds.length, slots: Math.max(slots, sounds.length) },
    formats,
    links: {
      catalog: `${baseUrl}catalog.json`,
      use: `${baseUrl}use.txt`,
      repo: REPO_URL,
      issues: `${REPO_URL}/issues/new`,
    },
    sounds,
  };
}

export const audioCatalogText = (catalog) => stableStringify(catalog);

if (isMainModule(import.meta.url)) {
  const argv = process.argv.slice(2);
  const opt = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback; };
  try {
    const out = resolve(opt('--out', join(ROOT, 'catalog.json')));
    const siteDir = opt('--site') ? resolve(opt('--site')) : dirname(out);
    const catalog = buildAudioCatalog({
      root: ROOT,
      siteDir,
      commit: opt('--commit') ?? gitCommit(ROOT),
      baseUrl: opt('--base', SITE_BASE),
      creditsPath: opt('--credits', null),
      allowUnverifiedMakers: argv.includes('--allow-unverified-makers'),
    });
    const text = audioCatalogText(catalog);
    if (argv.includes('--check')) {
      const current = existsSync(out) ? readFileSync(out, 'utf8') : '';
      if (current !== text) throw new Error(`${out} is not current: rebuild it`);
      console.log(`AUDIO CATALOG CURRENT: ${out}`);
    } else {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, text);
      console.log(`AUDIO CATALOG OK: ${catalog.counts.sounds} sounds into ${out}`);
    }
  } catch (error) {
    console.error(`AUDIO CATALOG FAILED: ${error.message}`);
    process.exitCode = 1;
  }
}
