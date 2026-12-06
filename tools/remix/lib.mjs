// Shared helpers for the remix kit: GLB packing, bounds, hashing and stable JSON.
// Managed by the shared desk kit. Project values live in tools/remix/project.json.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT = JSON.parse(readFileSync(new URL('./project.json', import.meta.url), 'utf8'));
export const PROJECT_KIND = PROJECT.kind ?? 'gltf-bundle';
export const SITE_BASE = PROJECT.site_base;
export const REPO_URL = PROJECT.repo_url;
export const PROJECT_TITLE = PROJECT.title;
export const PROJECT_SLUG = PROJECT.slug;
export const CATALOG_DIR = PROJECT.catalog;
export const PIECE_ID = new RegExp(PROJECT.id_pattern);
export const LICENCE = PROJECT.licence;
export const GLTF_FILE = PROJECT.gltf_file ?? 'part.gltf';
export const META_FILE = PROJECT.meta_file ?? 'part.json';
export const GLTF_STEM = GLTF_FILE.replace(/\.gltf$/, '');
export const COMPANION_FILES = Array.isArray(PROJECT.companion_files) ? PROJECT.companion_files : [];

export function isMainModule(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(metaUrl));
  } catch {
    return resolve(process.argv[1]) === fileURLToPath(metaUrl);
  }
}

export const LICENCE_URLS = Object.freeze({
  'CC0-1.0': 'https://creativecommons.org/publicdomain/zero/1.0/',
  'CC-BY-4.0': 'https://creativecommons.org/licenses/by/4.0/',
});
export const licenceUrl = (spdx) => LICENCE_URLS[spdx];
// Only a public-domain dedication lets a piece go uncredited.
export const creditRequired = (spdx) => spdx !== 'CC0-1.0';

export const HANDLE_RE = /^(?:~[a-z0-9][a-z0-9_-]{0,38}|[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)$/;

export const VENDOR_OR_MODEL_RE =
  /(?:^|[^a-z])(neon|claude|anthropic|openai|chatgpt|gpt|gemini|grok|xai|deepseek|mistral|llama|copilot|cursor|codex|muse|midjourney|qwen|sonnet|opus|haiku)(?:$|[^a-z])/i;

export const PLACEHOLDER_MAKERS = new Set([
  'contributor',
  'contributors',
  'loopfunder contributors',
  'unknown',
  'anonymous',
  'anon',
  'none',
  'null',
  'n/a',
]);

export const BOT_OR_SYSTEM_MAKERS = new Set([
  'github',
  'github-actions',
  'github-actions[bot]',
  'loopfunder-desk',
  'loopfunder-desk[bot]',
  'dependabot',
  'dependabot[bot]',
  'renovate',
  'renovate[bot]',
  'root',
  'runner',
]);

export function assertCleanMaker(maker, { gitNames = [], verifiedDeskMaker = false, context = '' } = {}) {
  const prefix = context ? `${context}: ` : '';
  if (typeof maker !== 'string' || !maker.trim()) {
    throw new Error(`${prefix}missing contributor handle`);
  }
  if (maker !== maker.trim() || /\s/.test(maker)) {
    throw new Error(`${prefix}maker "${maker}" must be a clean handle without whitespace`);
  }
  const lower = maker.toLowerCase();
  if (PLACEHOLDER_MAKERS.has(lower)) {
    throw new Error(`${prefix}maker "${maker}" is a placeholder, not a contributor handle`);
  }
  if (BOT_OR_SYSTEM_MAKERS.has(lower)) {
    throw new Error(`${prefix}maker "${maker}" is a bot or system identity, not a contributor handle`);
  }
  if (!HANDLE_RE.test(maker)) {
    throw new Error(`${prefix}maker "${maker}" is not a valid contributor handle`);
  }
  if (VENDOR_OR_MODEL_RE.test(maker)) {
    throw new Error(`${prefix}maker "${maker}" contains a disallowed vendor or model name`);
  }
  if (!verifiedDeskMaker && Array.isArray(gitNames) && gitNames.length > 0) {
    const gitSet = new Set(
      gitNames
        .filter((n) => typeof n === 'string' && n.trim())
        .map((n) => n.trim().toLowerCase()),
    );
    if (gitSet.has(lower)) {
      throw new Error(`${prefix}maker "${maker}" matches a git author or committer name; use the Desk credit ledger`);
    }
  }
  return maker;
}

// One canonical credit line for a piece. Never silently falls back to a placeholder.
export function pieceCredit({ title, maker, projectTitle = PROJECT_TITLE, licence }) {
  assertCleanMaker(maker, { context: typeof title === 'string' && title.trim() ? title.trim() : 'pieceCredit' });
  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  const cleanProject = typeof projectTitle === 'string' ? projectTitle.trim() : '';
  const cleanLicence = typeof licence === 'string' ? licence.trim() : '';
  if (!cleanTitle) throw new Error('pieceCredit: title is required');
  if (!cleanProject) throw new Error('pieceCredit: projectTitle is required');
  if (!cleanLicence) throw new Error('pieceCredit: licence is required');
  const url = creditRequired(cleanLicence) && LICENCE_URLS[cleanLicence] ? ` (${LICENCE_URLS[cleanLicence]})` : '';
  return `${cleanTitle} by ${maker}, ${cleanProject}, ${cleanLicence}${url}`;
}

export function assertCreditMatchesMaker({ maker, credit, context = '' }) {
  const prefix = context ? `${context}: ` : '';
  if (typeof maker !== 'string' || !maker.trim()) {
    throw new Error(`${prefix}missing maker for credit check`);
  }
  if (typeof credit !== 'string' || !credit.includes(`by ${maker},`)) {
    throw new Error(`${prefix}credit ${JSON.stringify(credit)} does not match maker ${JSON.stringify(maker)}`);
  }
  return true;
}

export function readGitIdentityNames(root) {
  const names = new Set();
  try {
    const cfgName = execFileSync('git', ['config', '--get', 'user.name'], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    }).trim();
    if (cfgName) names.add(cfgName);
  } catch {
    // ignore when not a git repo or unset
  }
  try {
    const logOut = execFileSync('git', ['log', '-n', '50', '--format=%an%n%cn'], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    });
    for (const line of logOut.split('\n')) {
      const clean = line.trim();
      if (clean) names.add(clean);
    }
  } catch {
    // ignore when not a git repo or no commits
  }
  return [...names];
}

export function loadDeskCredits(root, creditsPath = null) {
  const explicit = typeof creditsPath === 'string' && creditsPath.trim().length > 0;
  const abs = explicit ? resolve(creditsPath) : join(root, 'desk/credits.json');
  if (!existsSync(abs)) {
    if (explicit) throw new Error(`Desk credits file not found: ${abs}`);
    return new Map();
  }
  const doc = JSON.parse(readFileSync(abs, 'utf8'));
  if (!doc || typeof doc !== 'object' || doc.schema !== 'loopfunder-desk-credits-v1' || !doc.items || typeof doc.items !== 'object') {
    throw new Error(`Invalid Desk credits file (expected schema loopfunder-desk-credits-v1): ${abs}`);
  }
  const map = new Map();
  for (const [id, entry] of Object.entries(doc.items)) {
    if (!entry || typeof entry !== 'object') continue;
    const makers = Array.isArray(entry.makers)
      ? entry.makers.filter((m) => typeof m === 'string' && m.trim()).map((m) => m.trim())
      : [];
    const maker = typeof entry.maker === 'string' && entry.maker.trim() ? entry.maker.trim() : (makers[0] ?? null);
    if (maker) {
      map.set(id, { maker, makers: makers.length ? makers : [maker] });
    }
  }
  return map;
}

export function syncDeskCreditsFromBoard(boardJson, slug = PROJECT_SLUG) {
  if (!boardJson || typeof boardJson !== 'object' || !Array.isArray(boardJson.items)) {
    throw new Error(`Invalid Desk board payload for ${slug}`);
  }
  const merged = boardJson.items
    .filter((item) => item?.state === 'merged' && typeof item?.item_id === 'string' && item.item_id.trim())
    .sort((a, b) => (a.item_id < b.item_id ? -1 : a.item_id > b.item_id ? 1 : 0));
  const items = {};
  for (const item of merged) {
    const rawMakers = Array.isArray(item.makers)
      ? item.makers.filter((m) => typeof m === 'string' && m.trim()).map((m) => m.trim())
      : [];
    const maker = typeof item.by === 'string' && item.by.trim() ? item.by.trim() : (rawMakers[0] ?? null);
    const makers = rawMakers.length ? rawMakers : (maker ? [maker] : []);
    assertCleanMaker(maker, { verifiedDeskMaker: true, context: `${slug}/${item.item_id}` });
    for (const h of makers) {
      assertCleanMaker(h, { verifiedDeskMaker: true, context: `${slug}/${item.item_id}` });
    }
    items[item.item_id] = { maker, makers };
  }
  return {
    schema: 'loopfunder-desk-credits-v1',
    slug,
    source: `https://loopfunder.com/api/desk?action=board&project=${slug}`,
    items,
  };
}

export function resolveMakerFromMeta(meta) {
  if (!meta || typeof meta !== 'object') return null;
  for (const key of ['maker', 'handle', 'author']) {
    const val = typeof meta[key] === 'string' ? meta[key].trim() : '';
    if (val) return val;
  }
  return null;
}

export const IMAGE_MEDIA_TYPES = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
});

const RASTER_EXTS = Object.freeze(['.jpg', '.jpeg', '.png', '.webp']);

function safeRelPath(rel) {
  if (typeof rel !== 'string') return null;
  const clean = rel.trim().replace(/^\/+/, '');
  if (!clean || clean.includes('..') || clean.includes('\\')) return null;
  return clean;
}

function findHashedShot(dir, id) {
  if (!dir || !existsSync(dir)) return null;
  const prefix = `${id}-`;
  const matches = readdirSync(dir)
    .filter((name) => name.startsWith(prefix) && /\.(?:jpg|jpeg|png|webp)$/i.test(name))
    .sort();
  return matches.length ? matches[0] : null;
}

export function findThumbnail({ root, siteDir, id, preview = null, baseUrl = SITE_BASE }) {
  const rasterCandidates = [];
  const svgCandidates = [];
  const cleanPreview = safeRelPath(preview);
  const usablePreview = cleanPreview && !/(?:^|\/)slot-/.test(cleanPreview) ? cleanPreview : null;
  const previewExt = usablePreview ? extname(usablePreview).toLowerCase() : '';

  // Raster images always take priority over SVG placeholders across all search paths.
  if (usablePreview && RASTER_EXTS.includes(previewExt)) rasterCandidates.push(usablePreview);

  for (const ext of RASTER_EXTS) rasterCandidates.push(`shots/parts/${id}${ext}`);
  const hashedSite = siteDir ? findHashedShot(join(siteDir, 'shots/parts'), id) : null;
  if (hashedSite) rasterCandidates.push(`shots/parts/${hashedSite}`);
  const hashedRoot = findHashedShot(join(root, 'shots/parts'), id);
  if (hashedRoot && hashedRoot !== hashedSite) rasterCandidates.push(`shots/parts/${hashedRoot}`);

  for (const ext of RASTER_EXTS) rasterCandidates.push(`thumbs/${id}${ext}`);
  for (const ext of RASTER_EXTS) rasterCandidates.push(`renders/contact-${id}${ext}`);
  for (const ext of RASTER_EXTS) rasterCandidates.push(`renders/${id}${ext}`);
  for (const ext of RASTER_EXTS) rasterCandidates.push(`shots/${id}/${id}${ext}`);
  for (const ext of RASTER_EXTS) rasterCandidates.push(`shots/${id}${ext}`);
  for (const ext of RASTER_EXTS) rasterCandidates.push(`docs/thumbs/${id}${ext}`);

  // SVG fallback only when no raster image exists.
  if (usablePreview && previewExt === '.svg') svgCandidates.push(usablePreview);
  svgCandidates.push(`thumbs/${id}.svg`);
  svgCandidates.push(`docs/thumbs/${id}.svg`);

  const seen = new Set();
  for (const rel of [...rasterCandidates, ...svgCandidates]) {
    if (seen.has(rel)) continue;
    seen.add(rel);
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
  return undefined;
}

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = sortKeys(value[key]);
    }
    return out;
  }
  return value;
}

// JSON with every object's keys sorted, two-space indent and a final newline.
export function stableStringify(value) {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}

export function gitCommit(root) {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    if (/^[0-9a-f]{40}$/.test(process.env.GITHUB_SHA ?? '')) return process.env.GITHUB_SHA;
    throw new Error('cannot read the current commit: pass --commit <sha>');
  }
}

function decodeDataUri(uri, what) {
  const match = /^data:([^;,]*)(;base64)?,/.exec(uri ?? '');
  if (!match || !match[2]) throw new Error(`${what} is not an embedded base64 data URI`);
  return { mimeType: match[1], data: Buffer.from(uri.slice(match[0].length), 'base64') };
}

const pad4 = (n) => (n + 3) & ~3;

// Pack a self-contained .gltf (data URI buffers and images) into a binary .glb.
// Every bufferView keeps its index; images move into new bufferViews; one BIN chunk.
export function gltfToGlb(input) {
  const json = structuredClone(typeof input === 'string' ? JSON.parse(input) : input);
  const sources = (json.buffers ?? []).map((buffer, i) => decodeDataUri(buffer.uri, `buffer ${i}`).data);
  const pieces = [];
  let length = 0;
  const append = (bytes) => {
    const offset = pad4(length);
    if (offset > length) pieces.push(Buffer.alloc(offset - length));
    pieces.push(bytes);
    length = offset + bytes.length;
    return offset;
  };
  for (const view of json.bufferViews ?? []) {
    const src = sources[view.buffer];
    if (!src) throw new Error(`bufferView points at missing buffer ${view.buffer}`);
    const start = view.byteOffset ?? 0;
    view.byteOffset = append(src.subarray(start, start + view.byteLength));
    view.buffer = 0;
  }
  for (const [i, image] of (json.images ?? []).entries()) {
    if (image.uri === undefined) continue;
    const { mimeType, data } = decodeDataUri(image.uri, `image ${i}`);
    json.bufferViews ??= [];
    json.bufferViews.push({ buffer: 0, byteOffset: append(data), byteLength: data.length });
    image.bufferView = json.bufferViews.length - 1;
    image.mimeType = image.mimeType ?? mimeType;
    delete image.uri;
  }
  const binLength = pad4(length);
  if (binLength > length) pieces.push(Buffer.alloc(binLength - length));
  const bin = Buffer.concat(pieces, binLength);
  json.buffers = binLength > 0 ? [{ byteLength: binLength }] : [];
  if (json.buffers.length === 0) delete json.buffers;

  let text = Buffer.from(JSON.stringify(json), 'utf8');
  text = Buffer.concat([text, Buffer.alloc(pad4(text.length) - text.length, 0x20)]);
  const chunks = [chunk(0x4e4f534a, text)];
  if (binLength > 0) chunks.push(chunk(0x004e4942, bin));
  const header = Buffer.alloc(12);
  header.write('glTF', 0, 'latin1');
  header.writeUInt32LE(2, 4);
  const total = 12 + chunks.reduce((n, c) => n + c.length, 0);
  header.writeUInt32LE(total, 8);
  return Buffer.concat([header, ...chunks], total);
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32LE(data.length, 0);
  head.writeUInt32LE(type, 4);
  return Buffer.concat([head, data]);
}

export function parseGlb(buf) {
  if (buf.subarray(0, 4).toString('latin1') !== 'glTF') throw new Error('not a GLB file');
  if (buf.readUInt32LE(4) !== 2) throw new Error('not glTF 2.0');
  if (buf.readUInt32LE(8) !== buf.length) throw new Error('GLB length does not match the file');
  let offset = 12;
  let json = null;
  let bin = Buffer.alloc(0);
  while (offset < buf.length) {
    const len = buf.readUInt32LE(offset);
    const type = buf.readUInt32LE(offset + 4);
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(data.toString('utf8'));
    else if (type === 0x004e4942) bin = data;
    offset += 8 + len;
  }
  if (!json) throw new Error('GLB has no JSON chunk');
  return { json, bin };
}

function multiply(a, b) {
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
    out[c * 4 + r] = s;
  }
  return out;
}

function localMatrix(node) {
  if (node.matrix) return node.matrix;
  const [tx, ty, tz] = node.translation ?? [0, 0, 0];
  const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = node.scale ?? [1, 1, 1];
  return [
    (1 - 2 * (y * y + z * z)) * sx, (2 * (x * y + z * w)) * sx, (2 * (x * z - y * w)) * sx, 0,
    (2 * (x * y - z * w)) * sy, (1 - 2 * (x * x + z * z)) * sy, (2 * (y * z + x * w)) * sy, 0,
    (2 * (x * z + y * w)) * sz, (2 * (y * z - x * w)) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

function positions(gltf, buffers, accessorIndex) {
  const acc = gltf.accessors[accessorIndex];
  if (acc.componentType === 5126 && acc.type === 'VEC3' && acc.bufferView !== undefined && !acc.sparse) {
    const view = gltf.bufferViews[acc.bufferView];
    const data = buffers[view.buffer];
    const stride = view.byteStride ?? 12;
    const base = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
    const out = [];
    for (let i = 0; i < acc.count; i++) {
      const o = base + i * stride;
      out.push([data.readFloatLE(o), data.readFloatLE(o + 4), data.readFloatLE(o + 8)]);
    }
    return out;
  }
  if (!acc.min || !acc.max) throw new Error(`accessor ${accessorIndex} has no min/max`);
  const [a, b] = [acc.min, acc.max];
  const corners = [];
  for (const x of [a[0], b[0]]) for (const y of [a[1], b[1]]) for (const z of [a[2], b[2]]) corners.push([x, y, z]);
  return corners;
}

// World-space axis-aligned bounds of the default scene, in metres (glTF units).
export function sceneBounds(gltf) {
  const buffers = (gltf.buffers ?? []).map((b, i) => decodeDataUri(b.uri, `buffer ${i}`).data);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const visit = (nodeIndex, parent) => {
    const node = gltf.nodes[nodeIndex];
    const world = multiply(parent, localMatrix(node));
    if (node.mesh !== undefined) {
      for (const prim of gltf.meshes[node.mesh].primitives) {
        if (prim.attributes.POSITION === undefined) continue;
        for (const [x, y, z] of positions(gltf, buffers, prim.attributes.POSITION)) {
          const p = [
            world[0] * x + world[4] * y + world[8] * z + world[12],
            world[1] * x + world[5] * y + world[9] * z + world[13],
            world[2] * x + world[6] * y + world[10] * z + world[14],
          ];
          for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p[k]); max[k] = Math.max(max[k], p[k]); }
        }
      }
    }
    for (const child of node.children ?? []) visit(child, world);
  };
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (const n of gltf.scenes[gltf.scene ?? 0].nodes) visit(n, identity);
  if (!Number.isFinite(min[0])) throw new Error('scene has no mesh positions');
  return { min, max, size: max.map((v, k) => v - min[k]) };
}

export const round = (v, places = 4) => Number(v.toFixed(places)) + 0;
