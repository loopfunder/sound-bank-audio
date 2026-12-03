// Rung 2 asset fetch stage: runs BEFORE the sandbox network is cut.
// Parses the gated manifest (`loopfunder-asset-manifest-v1`), downloads ONLY the exact SHA-256
// hashes named in the manifest from the quarantine origin with bounded reads, verifies every hash
// and byte length, writes read-only files (`0444`) into `<out>/assets/<sha256>`, and emits
// `assets-receipt.json`. Any mismatch, oversize, or disallowed media type rejects before sandbox start.
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  ITEM_ID_RE, decodeUtf8, finish, isMainModule, loadProject, readBaseJson, readBoundedFile, safeText, writeJson,
} from './lib/common.mjs';
import { parseStrictJson } from './lib/strict-json.mjs';

export const MANIFEST_FORMAT = 'loopfunder-asset-manifest-v1';
const SHA256_RE = /^[0-9a-f]{64}$/;
const ROLE_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
const ORIGIN_KIND_RE = /^(?:synthesized|rendered|recorded|procedural|captured|public-domain-archive)$/;
const ALLOWED_LICENCES = new Set(['CC0-1.0', 'CC-BY-4.0', 'MIT', 'Apache-2.0']);
const SAFE_MEDIA_TYPES = new Set([
  'image/png', 'image/webp', 'audio/wav', 'audio/ogg', 'audio/flac', 'model/gltf-binary', 'application/octet-stream',
]);
const MANIFEST_KEYS = new Set(['format', 'slot', 'title', 'licence', 'provenance', 'assets']);
const PROVENANCE_KEYS = new Set(['origin', 'generator', 'notes', 'attested_original']);
const ASSET_KEYS = new Set(['role', 'sha256', 'bytes', 'media_type', 'licence', 'filename']);
const NON_PRINTING = /[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}\p{Noncharacter_Code_Point}]/u;
export const SOUND_MANIFEST_BYTES = 16_384;
export const SOUND_ASSET_BYTES = 5_242_880;
const SOUND_POLICY = {
  allowedMediaTypes: ['audio/wav'],
  licences: new Set(['CC-BY-4.0']),
  maxManifestBytes: SOUND_MANIFEST_BYTES,
  maxAssets: 1,
};

export function parseKitAssetManifest(rawText, {
  allowedMediaTypes = [...SAFE_MEDIA_TYPES],
  maxAssetBytes = 50 * 1024 * 1024,
  maxTotalBytes = 200 * 1024 * 1024,
  maxAssets = 64,
  maxManifestBytes = 65_536,
  licences = ALLOWED_LICENCES,
} = {}) {
  if (typeof rawText !== 'string' || !rawText.length || Buffer.byteLength(rawText, 'utf8') > maxManifestBytes) {
    throw new Error(`manifest is empty or exceeds ${maxManifestBytes} bytes`);
  }
  const doc = parseStrictJson(rawText, { maxDepth: 3, maxLength: maxManifestBytes, exactIntegers: true });
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('manifest must be a JSON object');
  for (const k of Object.keys(doc)) if (!MANIFEST_KEYS.has(k)) throw new Error(`manifest has unknown key ${k}`);
  if (doc.format !== MANIFEST_FORMAT) throw new Error(`manifest format must be ${MANIFEST_FORMAT}`);
  if (typeof doc.slot !== 'string' || !ITEM_ID_RE.test(doc.slot)) throw new Error('manifest slot is invalid');
  const title = typeof doc.title === 'string' ? doc.title.trim() : '';
  if (typeof doc.title !== 'string' || NON_PRINTING.test(doc.title) || [...title].length > 100 ||
      !/[^\p{White_Space}\p{Default_Ignorable_Code_Point}]/u.test(title)) {
    throw new Error('manifest title must be a printable line of 1..100 characters');
  }
  if (!licences.has(doc.licence)) throw new Error('manifest licence is not allowed');
  const prov = doc.provenance;
  if (!prov || typeof prov !== 'object' || Array.isArray(prov)) throw new Error('manifest provenance required');
  for (const k of Object.keys(prov)) if (!PROVENANCE_KEYS.has(k)) throw new Error(`manifest provenance has unknown key ${k}`);
  if (typeof prov.origin !== 'string' || !ORIGIN_KIND_RE.test(prov.origin)) throw new Error('manifest provenance.origin is invalid');
  if (prov.generator !== undefined && (typeof prov.generator !== 'string' || NON_PRINTING.test(prov.generator))) {
    throw new Error('manifest provenance.generator must be printable text');
  }
  if (prov.notes !== undefined && (typeof prov.notes !== 'string' || NON_PRINTING.test(prov.notes.replace(/[\r\n\t]/g, '')))) {
    throw new Error('manifest provenance.notes must be text');
  }
  if (prov.attested_original !== true) throw new Error('manifest provenance.attested_original must be true');
  if (!Array.isArray(doc.assets) || doc.assets.length < 1 || doc.assets.length > maxAssets) {
    throw new Error(`manifest must list 1..${maxAssets} assets`);
  }

  const allowed = new Set(allowedMediaTypes.filter((t) => SAFE_MEDIA_TYPES.has(t)));
  const seenRoles = new Set();
  const seenFiles = new Set();
  let totalBytes = 0;
  const assets = [];

  for (const a of doc.assets) {
    if (!a || typeof a !== 'object' || Array.isArray(a)) throw new Error('invalid asset entry');
    const keys = Object.keys(a);
    if (keys.length !== ASSET_KEYS.size || !keys.every((k) => ASSET_KEYS.has(k))) {
      throw new Error('asset entry must contain exact keys role, sha256, bytes, media_type, licence, filename');
    }
    if (typeof a.role !== 'string' || !ROLE_RE.test(a.role) || seenRoles.has(a.role)) throw new Error('invalid or duplicate asset role');
    seenRoles.add(a.role);
    if (typeof a.sha256 !== 'string' || !SHA256_RE.test(a.sha256)) throw new Error('asset sha256 must be 64 lowercase hex characters');
    if (!Number.isSafeInteger(a.bytes) || a.bytes < 1 || a.bytes > maxAssetBytes) {
      throw new Error(`asset bytes must be 1..${maxAssetBytes}`);
    }
    if (!allowed.has(a.media_type)) throw new Error('asset media_type is not allowed');
    if (!licences.has(a.licence)) throw new Error('asset licence is not allowed');
    if (typeof a.filename !== 'string' || a.filename.normalize('NFC') !== a.filename ||
        !FILENAME_RE.test(a.filename) || a.filename.startsWith('.') || a.filename.endsWith('.') ||
        a.filename.includes('..') || a.filename.includes('/')) {
      throw new Error('invalid asset filename');
    }
    if (seenFiles.has(a.filename.toLowerCase())) throw new Error('duplicate or case-colliding asset filename');
    seenFiles.add(a.filename.toLowerCase());
    totalBytes += a.bytes;
    if (totalBytes > maxTotalBytes) throw new Error(`total asset bytes exceed ${maxTotalBytes}`);
    assets.push({ ...a });
  }
  return { ...doc, title, assets, totalBytes };
}

export function parseSoundManifest(text, expectedSlot, maxAssetBytes = SOUND_ASSET_BYTES) {
  const limit = Math.min(SOUND_ASSET_BYTES, maxAssetBytes);
  const manifest = parseKitAssetManifest(text, { ...SOUND_POLICY, maxAssetBytes: limit, maxTotalBytes: limit });
  if (!/^a(?:00[1-9]|0[12][0-9]|03[0-3])$/.test(manifest.slot) || manifest.slot !== expectedSlot) {
    throw new Error('manifest slot does not match the expected sound slot');
  }
  if (manifest.assets[0].role !== 'primary-audio') throw new Error("asset role must be 'primary-audio'");
  return manifest;
}

async function readBoundedResponse(res, maxBytes) {
  const reader = res.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const bytes = Buffer.allocUnsafe(maxBytes);
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (total + value.byteLength > maxBytes) {
        reader.cancel().catch(() => {});
        throw new Error(`downloaded object exceeded declared size ${maxBytes} bytes`);
      }
      bytes.set(value, total);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  return bytes.subarray(0, total);
}

export async function fetchManifestAssets({
  manifestPath,
  outDir,
  quarantineOrigin,
  allowedMediaTypes,
  maxAssetBytes = 50 * 1024 * 1024,
  maxTotalBytes = 200 * 1024 * 1024,
  fetchImpl = globalThis.fetch,
  resolveUrl = null,
  expectedSlot,
  timeoutMs = 8_000,
}) {
  const rawBytes = readBoundedFile(manifestPath, expectedSlot === undefined ? 65_536 : SOUND_MANIFEST_BYTES,
    'asset manifest', { nonExecutable: true, allowEmpty: false });
  const decoded = decodeUtf8(rawBytes);
  if (decoded.reason) throw new Error(decoded.reason);
  const manifest = expectedSlot === undefined
    ? parseKitAssetManifest(decoded.text, { allowedMediaTypes, maxAssetBytes, maxTotalBytes })
    : parseSoundManifest(decoded.text, expectedSlot, Math.min(maxAssetBytes, maxTotalBytes));

  const originUrl = new URL(quarantineOrigin);
  if (originUrl.protocol !== 'https:') throw new Error('quarantineOrigin must use https:');
  const assetsDir = join(outDir, 'assets');
  mkdirSync(assetsDir, { recursive: true, mode: 0o755 });

  const verified = [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('quarantine download timeout')), timeoutMs);
  try {
    for (const entry of manifest.assets) {
      const key = `sha256/${entry.sha256.slice(0, 2)}/${entry.sha256.slice(2, 4)}/${entry.sha256}`;
      const url = typeof resolveUrl === 'function'
        ? await resolveUrl(entry)
        : `${originUrl.origin}/${key}`;
      const parsedUrl = new URL(url);
      if (parsedUrl.origin !== originUrl.origin) {
        throw new Error('refusing asset download URL outside configured quarantine origin');
      }
      const res = await fetchImpl(url, { method: 'GET', redirect: 'error', signal: controller.signal });
      if (!res.ok) {
        res.body?.cancel().catch(() => {});
        throw new Error(`quarantine fetch failed for ${entry.sha256.slice(0, 12)} (HTTP ${res.status})`);
      }
      const bytes = await readBoundedResponse(res, entry.bytes);
      if (bytes.length !== entry.bytes) {
        throw new Error(`asset size mismatch for ${entry.filename}: declared ${entry.bytes}, got ${bytes.length}`);
      }
      const actualSha = createHash('sha256').update(bytes).digest('hex');
      if (actualSha !== entry.sha256) {
        throw new Error(`asset digest mismatch for ${entry.filename}: declared ${entry.sha256}, got ${actualSha}`);
      }
      const dest = join(assetsDir, entry.sha256);
      writeFileSync(dest, bytes, { mode: 0o444 });
      chmodSync(dest, 0o444);
      verified.push({
        role: entry.role,
        sha256: entry.sha256,
        bytes: entry.bytes,
        media_type: entry.media_type,
        licence: entry.licence,
        filename: entry.filename,
      });
    }
  } finally {
    clearTimeout(timer);
  }

  const receipt = {
    format: MANIFEST_FORMAT,
    slot: manifest.slot,
    assets: verified,
    total_bytes: manifest.totalBytes,
  };
  writeJson(outDir, 'assets-receipt.json', receipt);
  return receipt;
}

async function main() {
  let outDir;
  try {
    const { values } = parseArgs({
      options: {
        project: { type: 'string' },
        gate: { type: 'string' },
        out: { type: 'string' },
        'quarantine-origin': { type: 'string' },
      },
    });
    outDir = values.out;
    if (!values.project || !values.gate || !outDir) {
      throw new Error('assets-fetch requires --project, --gate and --out');
    }
    const project = loadProject(values.project);
    const gate = readBaseJson(values.gate, { unsignedIntegers: false });
    if (gate.kind === 'remove') return 0;
    const manifestPath = join(outDir, gate.file);
    const cfg = project.assets ?? {};
    const origin = values['quarantine-origin'] || process.env.DESK_ASSET_QUARANTINE_ORIGIN || cfg.quarantine_origin;
    if (!origin) throw new Error('missing quarantine origin for Rung 2 asset fetch');
    const receipt = await fetchManifestAssets({
      manifestPath,
      outDir,
      quarantineOrigin: origin,
      allowedMediaTypes: cfg.allowed_media_types,
      maxAssetBytes: cfg.max_asset_bytes,
      maxTotalBytes: cfg.max_total_bytes,
      ...(project.slug === 'sound-bank-audio' ? { expectedSlot: gate.item_id } : {}),
    });
    console.log(`ASSETS OK: fetched and verified ${receipt.assets.length} asset(s) (${receipt.total_bytes} bytes)`);
    return 0;
  } catch (error) {
    const reason = safeText(error.message);
    return finish(outDir, { stage: 'assets-fetch', accepted: false, reason });
  }
}

if (isMainModule(import.meta)) process.exitCode = await main();
