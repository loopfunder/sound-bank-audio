// Project-owned registry formatter for Sound Bank Audio.
// Builds sounds/index.json covering all 33 audio slots (ready seeds/contributions + open slots).
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProject, readBaseJson } from '../desk-check/lib/common.mjs';
import { verifySoundManifest } from '../desk-check/audio-asset.mjs';
import { parseSoundManifest } from '../desk-check/assets-fetch.mjs';
import { addedCredit, credit } from './history.mjs';
import { generateThumbs } from '../make-thumbs.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SOUNDS_DIR = join(ROOT, 'sounds');
const INDEX_PATH = join(SOUNDS_DIR, 'index.json');
const SEED_AUTHOR = 'sound-bank-audio';

export { handleFrom, parseLog } from './history.mjs';

export function authorFrom(record) {
  return credit(record, loadProject(join(ROOT, 'desk/project.json')).desk_bot_id);
}

export function addedBy(file, cwd = ROOT) {
  return addedCredit(`sounds/${file}`, cwd);
}

function loadStatsCache(root) {
  const path = join(root, 'desk/audio-stats.json');
  if (!existsSync(path)) return new Map();
  const doc = JSON.parse(readFileSync(path, 'utf8'));
  const map = new Map();
  for (const [k, v] of Object.entries(doc?.by_sha256 ?? {})) {
    if (v && typeof v === 'object') map.set(k, v);
  }
  return map;
}

function loadDeskCreditAuthors(root) {
  const path = join(root, 'desk/credits.json');
  if (!existsSync(path)) return new Map();
  const doc = JSON.parse(readFileSync(path, 'utf8'));
  const map = new Map();
  const items = doc?.items;
  if (items && typeof items === 'object' && !Array.isArray(items)) {
    for (const [id, row] of Object.entries(items)) {
      const maker = row?.maker ?? row?.handle;
      if (typeof maker === 'string' && maker) map.set(id, maker);
    }
  }
  return map;
}

function formatCachedStats(entry, primary) {
  if (!entry || entry.sha256 !== primary.sha256 || entry.bytes !== primary.bytes) return null;
  const { spectrogram_b64: _spec, sample_rate_hz: _sr, duration_s: _ds, peak_db: _pdb, id: _id, ...rest } = entry;
  return rest;
}

export function buildIndexData(root = ROOT, { local = false } = {}) {
  const project = loadProject(join(root, 'desk/project.json'));
  const kit = readBaseJson(join(root, 'desk/kit.json'));
  const seedSet = new Set(kit.seedIds ?? []);
  const itemsDir = join(root, 'desk/items');
  const soundsDir = join(root, 'sounds');
  const publicOrigin = project.assets.public_origin.replace(/\/+$/, '');
  const statsCache = loadStatsCache(root);
  const creditAuthors = loadDeskCreditAuthors(root);
  const itemFiles = readdirSync(itemsDir).filter((f) => /^a\d{3}\.json$/.test(f)).sort();

  const sounds = [];
  let readyCount = 0;

  for (const file of itemFiles) {
    const item = readBaseJson(join(itemsDir, file), { unsignedIntegers: false });
    const id = item.item_id;
    const manifestPath = join(soundsDir, `${id}.json`);
    const hasManifest = existsSync(manifestPath);
    let audio = null;

    if (hasManifest) {
      const manifestText = readFileSync(manifestPath, 'utf8');
      const manifest = parseSoundManifest(manifestText, id, item.spec.max_asset_bytes);
      const primary = manifest.assets[0];
      const seedWavPath = join(root, 'seed-audio', `${id}.wav`);
      const wavBuf = existsSync(seedWavPath) ? readFileSync(seedWavPath) : null;
      let stats = null;
      if (wavBuf) {
        const check = verifySoundManifest({ itemId: id, manifestText, spec: item.spec, audioBuffer: wavBuf });
        if (!check.accepted) throw new Error(`${id}: ${check.reason}`);
        stats = {
          ...check.stats,
          rms_db: Number((check.stats.lufs + 0.691).toFixed(2)),
        };
      } else {
        stats = formatCachedStats(statsCache.get(primary.sha256), primary);
      }
      let author = creditAuthors.get(id) ?? (seedSet.has(id) ? SEED_AUTHOR : 'contributor');
      if (!creditAuthors.has(id) && !local && !seedSet.has(id)) {
        const rec = addedCredit(`sounds/${id}.json`, root);
        const resolved = credit(rec, project.desk_bot_id);
        if (resolved) author = resolved;
      }
      readyCount += 1;
      const key = `sha256/${primary.sha256.slice(0, 2)}/${primary.sha256.slice(2, 4)}/${primary.sha256}`;
      audio = {
        author,
        seed: seedSet.has(id),
        title: manifest.title,
        licence: manifest.licence,
        provenance: manifest.provenance,
        sha256: primary.sha256,
        bytes: primary.bytes,
        media_type: primary.media_type,
        filename: primary.filename,
        // Seeds play directly from ./seed-audio/<id>.wav for instant local/Pages playback; contributed assets stream from the separate content-addressed origin.
        audio_url: seedSet.has(id) && existsSync(seedWavPath) ? `./seed-audio/${id}.wav` : `${publicOrigin}/${key}`,
        stats,
      };
    }

    sounds.push({
      id,
      title: audio?.title ?? item.title,
      slot_title: item.title,
      category: item.spec.category,
      tier: item.spec.tier,
      points: item.points,
      slot_path: item.slot_path,
      spec: item.spec,
      summary: item.detail?.summary ?? '',
      effort: item.detail?.effort ?? null,
      needs: item.detail?.needs ?? [],
      preview: audio ? `thumbs/${id}.png` : `thumbs/slot-${id}.svg`,
      ...(audio ? { spectrogram: `thumbs/${id}-spectrogram.png` } : {}),
      status: audio ? 'ready' : 'open',
      audio,
    });
  }

  return {
    project: project.slug,
    capability_rung: project.capability_rung ?? 2,
    public_origin: publicOrigin,
    total: sounds.length,
    ready: readyCount,
    open: sounds.length - readyCount,
    sounds,
  };
}

export function main() {
  const local = process.argv.includes('--local');
  const data = buildIndexData(ROOT, { local });
  writeFileSync(INDEX_PATH, `${JSON.stringify(data, null, 2)}\n`);
  const thumbs = generateThumbs(ROOT, data);
  console.log(`Wrote sounds/index.json (${data.ready} ready, ${data.open} open, ${data.total} total) and ${thumbs} thumbnails.`);
}
