// Helpers shared by every desk check. Trusted code: it runs from the BASE
// branch checkout, never from the pull request.
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseStrictJson } from './strict-json.mjs';

// Same patterns as the desk server (spec 02).
export const ITEM_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const HANDLE_RE = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/;
// Conservative whitelist for any path a pull request may add.
export const PATH_RE = /^[A-Za-z0-9._/-]{1,200}$/;
export const PINNED_IMAGE_RE = /^[a-z0-9][a-z0-9._/-]*(?::[A-Za-z0-9._-]+)?@sha256:[0-9a-f]{64}$/;
export const BUNDLE_FORMAT = 'loopfunder-bundle-v1';
export const MAX_BUNDLE_BYTES_CEILING = 8 * 1024 * 1024;
export const DEFAULT_MAX_BUNDLE_FILES = 32;
export const MAX_BUNDLE_FILES_CEILING = 128;
export const MAX_BUNDLE_REL_LEN = 128;
export const MAX_BUNDLE_DEPTH = 8;

const SAFE_BUNDLE_SEG = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const PROJECT_KEYS = new Set(['slug', 'check_name', 'slots', 'protected', 'licence', 'note', 'desk_bot_id', 'capability_rung', 'sandbox', 'assets']);
const SLOT_KEYS = new Set(['pattern', 'item_id', 'max_bytes', 'max_files', 'kind', 'description']);
const SANDBOX_KEYS = new Set(['image', 'stage', 'timeout_seconds', 'memory_mb', 'cpus', 'pids_limit', 'max_output_bytes', 'max_verdict_bytes', 'tmpfs_mb', 'command']);
const ASSETS_KEYS = new Set(['quarantine_origin', 'public_origin', 'max_asset_bytes', 'max_total_bytes', 'allowed_media_types']);

export function loadProject(path) {
  const project = readBaseJson(path, { unsignedIntegers: false });
  validateProject(project);
  return project;
}

export function validateSandbox(sandbox) {
  if (!sandbox || typeof sandbox !== 'object' || Array.isArray(sandbox)) {
    throw new Error('project.json: sandbox must be an object');
  }
  for (const k of Object.keys(sandbox)) {
    if (!SANDBOX_KEYS.has(k)) throw new Error(`project.json: unknown sandbox key ${k}`);
  }
  if (typeof sandbox.image !== 'string' || !PINNED_IMAGE_RE.test(sandbox.image)) {
    throw new Error('project.json: sandbox.image must be pinned with @sha256:<64 hex>');
  }
  if (typeof sandbox.stage !== 'string' || sandbox.stage === 'gate' || !/^[a-z][a-z0-9-]{0,39}$/.test(sandbox.stage)) {
    throw new Error('project.json: sandbox.stage is invalid');
  }
  if (!Number.isInteger(sandbox.timeout_seconds) || sandbox.timeout_seconds < 1 || sandbox.timeout_seconds > 600) {
    throw new Error('project.json: sandbox.timeout_seconds must be 1..600');
  }
  if (!Number.isInteger(sandbox.memory_mb) || sandbox.memory_mb < 64 || sandbox.memory_mb > 8192) {
    throw new Error('project.json: sandbox.memory_mb must be 64..8192');
  }
  if (typeof sandbox.cpus !== 'number' || !Number.isFinite(sandbox.cpus) || sandbox.cpus < 0.25 || sandbox.cpus > 8) {
    throw new Error('project.json: sandbox.cpus must be 0.25..8');
  }
  if (!Number.isInteger(sandbox.pids_limit) || sandbox.pids_limit < 8 || sandbox.pids_limit > 512) {
    throw new Error('project.json: sandbox.pids_limit must be 8..512');
  }
  if (!Number.isInteger(sandbox.max_output_bytes) || sandbox.max_output_bytes < 1024 || sandbox.max_output_bytes > 262144) {
    throw new Error('project.json: sandbox.max_output_bytes must be 1024..262144');
  }
  if (!Number.isInteger(sandbox.max_verdict_bytes) || sandbox.max_verdict_bytes < 256 || sandbox.max_verdict_bytes > 65536) {
    throw new Error('project.json: sandbox.max_verdict_bytes must be 256..65536');
  }
  if (sandbox.tmpfs_mb !== undefined && (!Number.isInteger(sandbox.tmpfs_mb) || sandbox.tmpfs_mb < 8 || sandbox.tmpfs_mb > 1024)) {
    throw new Error('project.json: sandbox.tmpfs_mb must be 8..1024');
  }
  if (!Array.isArray(sandbox.command) || sandbox.command.length < 1 || sandbox.command.length > 16 ||
      !sandbox.command.every((arg) => typeof arg === 'string' && arg.length > 0 && !arg.includes('\0'))) {
    throw new Error('project.json: sandbox.command must be a non-empty list of strings');
  }
}

export function validateProject(project) {
  if (!project || typeof project !== 'object' || Array.isArray(project)) throw new Error('project.json must be an object');
  for (const k of Object.keys(project)) if (!PROJECT_KEYS.has(k)) throw new Error(`project.json: unknown key ${k}`);
  if (typeof project.slug !== 'string' || !/^[a-z0-9][a-z0-9-]{1,62}$/.test(project.slug)) throw new Error('project.json: bad slug');
  if (project.check_name !== 'desk-check') throw new Error('project.json: check_name must be desk-check');
  if (project.capability_rung !== undefined && (!Number.isInteger(project.capability_rung) || project.capability_rung < 0 || project.capability_rung > 4)) {
    throw new Error('project.json: capability_rung must be 0..4');
  }
  const rung = project.capability_rung ?? 0;
  if (project.sandbox !== undefined) validateSandbox(project.sandbox);
  else if (rung >= 1) throw new Error('project.json: sandbox configuration is required for capability_rung >= 1');
  if (project.assets !== undefined) {
    if (!project.assets || typeof project.assets !== 'object' || Array.isArray(project.assets)) {
      throw new Error('project.json: assets must be an object');
    }
    for (const k of Object.keys(project.assets)) {
      if (!ASSETS_KEYS.has(k)) throw new Error(`project.json: unknown assets key ${k}`);
    }
    if (!Array.isArray(project.assets.allowed_media_types) || !project.assets.allowed_media_types.length) {
      throw new Error('project.json: assets.allowed_media_types must be a non-empty list');
    }
    if (!Number.isSafeInteger(project.assets.max_asset_bytes) || project.assets.max_asset_bytes < 1024 || project.assets.max_asset_bytes > 536870912) {
      throw new Error('project.json: assets.max_asset_bytes out of range');
    }
  } else if (rung >= 2) {
    throw new Error('project.json: assets configuration is required for capability_rung >= 2');
  }
  if (!Array.isArray(project.slots) || project.slots.length === 0) throw new Error('project.json: slots must be a non-empty array');
  for (const slot of project.slots) {
    if (!slot || typeof slot !== 'object' || Array.isArray(slot)) throw new Error('project.json: slot must be an object');
    for (const k of Object.keys(slot)) if (!SLOT_KEYS.has(k)) throw new Error(`project.json: unknown slot key ${k}`);
    if (typeof slot.pattern !== 'string' || !slot.pattern.startsWith('^') || !slot.pattern.endsWith('$')) {
      throw new Error('project.json: slot pattern must be anchored with ^ and $');
    }
    new RegExp(slot.pattern); // throws on a bad pattern
    if (typeof slot.item_id !== 'string' || slot.item_id.length === 0) throw new Error('project.json: slot item_id template required');
    const kind = slot.kind ?? 'file';
    if (kind !== 'file' && kind !== 'bundle') throw new Error('project.json: slot kind must be file or bundle');
    if (kind === 'bundle' && rung < 1) throw new Error('project.json: bundle slots require capability_rung >= 1');
    const byteCeiling = kind === 'bundle' ? MAX_BUNDLE_BYTES_CEILING : 1048576;
    if (!Number.isInteger(slot.max_bytes) || slot.max_bytes < 1 || slot.max_bytes > byteCeiling) {
      throw new Error(`project.json: slot max_bytes must be 1..${byteCeiling}`);
    }
    if (slot.max_files !== undefined) {
      if (kind !== 'bundle' || !Number.isInteger(slot.max_files) || slot.max_files < 1 || slot.max_files > MAX_BUNDLE_FILES_CEILING) {
        throw new Error(`project.json: slot max_files must be 1..${MAX_BUNDLE_FILES_CEILING} on bundle slots`);
      }
    }
  }
  if (!Array.isArray(project.protected) || !project.protected.every((g) => typeof g === 'string')) throw new Error('project.json: protected must be a list of globs');
  if (project.desk_bot_id !== undefined && !(Number.isSafeInteger(project.desk_bot_id) && project.desk_bot_id > 0)) {
    throw new Error('project.json: desk_bot_id must be a positive integer');
  }
}

// Returns null when the path is safe, otherwise a one-line reason.
export function isSafePath(path) {
  if (typeof path !== 'string' || path.length === 0) return 'path is empty';
  if (path.normalize('NFC') !== path) return 'path must be NFC-normalized Unicode';
  if (PATH_RE.exec(path)?.[0] !== path) return 'path has characters outside A-Z a-z 0-9 . _ / - or is longer than 200';
  if (path.includes('..')) return 'path contains ..';
  if (path.startsWith('/')) return 'path starts with /';
  const parts = path.split('/');
  if (parts.some((p) => p.length === 0)) return 'path has an empty segment';
  if (parts.some((p) => p === '.' || p.startsWith('-'))) return 'path segment starts with -';
  return null;
}

// Strict bundle relative path check (no dot-directories, no dotfiles, NFC, ASCII allowlist, bounded depth).
export function isSafeBundleRelPath(relPath) {
  if (typeof relPath !== 'string' || relPath.length === 0 || relPath.length > MAX_BUNDLE_REL_LEN) {
    return 'bundle relative path is empty or too long';
  }
  if (relPath.normalize('NFC') !== relPath) return 'bundle path must be NFC-normalized Unicode';
  if (relPath.startsWith('/') || relPath.endsWith('/') || relPath.includes('//')) {
    return 'bundle path must be relative with no empty segments';
  }
  const parts = relPath.split('/');
  if (parts.length > MAX_BUNDLE_DEPTH) return `bundle path exceeds max depth ${MAX_BUNDLE_DEPTH}`;
  for (const seg of parts) {
    if (seg.startsWith('.')) return 'dot-directories and dotfiles are forbidden in bundles';
    if (seg.startsWith('-')) return 'bundle path segment must not start with -';
    if (seg.endsWith('.')) return 'bundle path segment must not end with .';
    if (!SAFE_BUNDLE_SEG.test(seg)) return 'bundle path segment contains disallowed characters';
  }
  return null;
}

// Canonical digest matching api/_lib/desk-bundle.js: SHA-256 over sorted (rel, byteLength, fileSha256).
export function computeBundleDigest(entries) {
  const sorted = [...entries].sort((a, b) => Buffer.compare(Buffer.from(a.rel, 'utf8'), Buffer.from(b.rel, 'utf8')));
  const h = createHash('sha256');
  h.update(`${BUNDLE_FORMAT}\n`);
  for (const entry of sorted) {
    const len = Number.isSafeInteger(entry.bytes) ? entry.bytes : entry.buffer.length;
    const sha = entry.sha256 ?? createHash('sha256').update(entry.buffer).digest('hex');
    h.update(`${entry.rel}\0${len}\0${sha}\n`);
  }
  return h.digest('hex');
}

// Minimal glob: ** matches across segments, * within one segment.
export function globMatch(glob, path) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      re += '.*';
      i++;
    } else if (c === '*') {
      re += '[^/]*';
    } else {
      re += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`).test(path);
}

export function isProtected(project, path) {
  return project.protected.some((g) => globMatch(g, path));
}

// Finds the slot a path belongs to and derives the item id from the file name
// using the slot's named capture groups, e.g. "{spec}-{lang}-{name}".
// For bundle slots, the pattern matches either the slot directory or a file inside it via (?<rel>.+).
export function matchSlot(project, path) {
  for (const slot of project.slots) {
    const m = new RegExp(slot.pattern).exec(path);
    if (!m || m[0] !== path) continue;
    const groups = m.groups ?? {};
    let missing = false;
    const itemId = slot.item_id.replace(/\{([a-z_]+)\}/g, (_, name) => {
      if (typeof groups[name] !== 'string') missing = true;
      return groups[name] ?? '';
    });
    if (missing || ITEM_ID_RE.exec(itemId)?.[0] !== itemId) return null;
    const rel = typeof groups.rel === 'string' ? groups.rel : null;
    const slotDir = slot.kind === 'bundle' && rel !== null && path.endsWith(`/${rel}`)
      ? path.slice(0, -(rel.length + 1))
      : path;
    return { slot, itemId, groups, rel, slotDir };
  }
  return null;
}

const CONTROL_RE = /[\x00-\x1f\x7f-\x9f\u061c\u200e-\u200f\u2028-\u202e\u2066-\u2069]/g;

export function safeText(value, max = 200) {
  const s = String(value ?? '')
    .replace(CONTROL_RE, ' ')
    .replace(/`/g, "'");
  return s.length > max ? `${s.slice(0, max)}...` : s;
}

export function writeJson(dir, name, value) {
  writeFileSync(join(dir, name), `${JSON.stringify(value, null, 2)}\n`);
}

export function finish(dir, verdict) {
  if (dir) writeJson(dir, 'verdict.json', verdict);
  if (verdict.accepted) console.log(`ACCEPTED: ${safeText(verdict.summary ?? verdict.item_id ?? '')}`);
  else console.log(`REJECTED: ${safeText(verdict.reason)}`);
  return verdict.accepted ? 0 : 1;
}

export function summary(markdown) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, `${markdown}\n`);
}

export function decodeUtf8(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return { reason: 'file starts with a byte order mark' };
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return { reason: 'file is not valid UTF-8' };
  }
  if (text.includes('\u0000')) return { reason: 'file contains a NUL character' };
  return { text };
}

export class FileLimitError extends Error {}

export function readPrefix(path, limit, { nonExecutable = false } = {}) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (error.code === 'ELOOP') throw new Error('expected a regular file, not a symlink (ELOOP)');
    throw error;
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile()) throw new Error('file must be a regular file');
    if (nonExecutable && (info.mode & 0o111)) throw new Error('file must be non-executable');
    const bytes = Buffer.alloc(limit);
    let used = 0;
    while (used < limit) {
      const count = readSync(fd, bytes, used, limit - used, null);
      if (count === 0) break;
      used += count;
    }
    return bytes.subarray(0, used);
  } finally {
    closeSync(fd);
  }
}

export function readBoundedFile(path, limit, labelOrOptions = {}, options = {}) {
  const label = typeof labelOrOptions === 'string' ? labelOrOptions + ' ' : '';
  const { nonExecutable, rejectExecutable, allowEmpty = true } =
    typeof labelOrOptions === 'string' ? options : labelOrOptions;
  const bytes = readPrefix(path, limit + 1, { nonExecutable: nonExecutable || rejectExecutable });
  if (bytes.length > limit) throw new FileLimitError(`${label}too large to verify (max ${limit} bytes)`);
  if (!allowEmpty && bytes.length === 0) throw new Error('file is empty');
  return bytes;
}

export function readRegularBytes(path, limit, label) {
  try {
    return readBoundedFile(path, limit, label, { allowEmpty: true });
  } catch (error) {
    if (error instanceof FileLimitError) throw new FileLimitError(`${label} exceeds ${limit.toLocaleString('en-US')} bytes`);
    throw error;
  }
}
export const readLimitedFile = readBoundedFile;
export const readBytes = readBoundedFile;
export const boundedBytes = readBoundedFile;
export function readBoundedBytes(path, limit) {
  try {
    return readBoundedFile(path, limit, { allowEmpty: true });
  } catch (error) {
    if (error instanceof FileLimitError) throw new FileLimitError(`file exceeds ${limit} bytes`);
    throw error;
  }
}

export function readBounded(path, maxBytes, { checkMode = false } = {}) {
  return readBoundedFile(path, maxBytes, { nonExecutable: checkMode, allowEmpty: true });
}

export function readBaseJson(path, { unsignedIntegers = true } = {}) {
  const decoded = decodeUtf8(readBoundedFile(path, 65536, 'base configuration'));
  if (decoded.reason) throw new Error(decoded.reason);
  return parseStrictJson(decoded.text, { maxDepth: 12, unsignedIntegers });
}

// True when the module is the program node was started with. import.meta.main exists only on newer
// Node releases; without this fallback an older Node would load a check, skip it and exit 0.
export function isMainModule(meta) {
  if (typeof meta.main === 'boolean') return meta.main;
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(meta.url));
  } catch {
    return false;
  }
}
