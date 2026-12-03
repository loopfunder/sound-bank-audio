// Trusted base-branch gate. The merge tree is read as data.
// Supports L0 single-file slots and Rung 1 multi-file bundle slots.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, extname, join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  DEFAULT_MAX_BUNDLE_FILES,
  computeBundleDigest, isSafeBundleRelPath, isSafePath, isProtected, matchSlot,
  decodeUtf8, loadProject, readBaseJson, FileLimitError, readBoundedFile,
  writeJson, finish, safeText, summary, isMainModule } from './lib/common.mjs';

export const MAX_CHANGE_BYTES = 203;
const oidPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})(?![\s\S])/;
const regular = (entry) => entry?.type === 'blob' && entry.mode === '100644';
const reject = (reason) => ({ ok: false, reason });

export function maxChangeBytesForProject(project) {
  if (!project?.slots?.some((s) => s.kind === 'bundle')) return MAX_CHANGE_BYTES;
  const maxFiles = Math.max(...project.slots.map((s) => (s.kind === 'bundle' ? (s.max_files ?? DEFAULT_MAX_BUNDLE_FILES) : 1)));
  return Math.max(MAX_CHANGE_BYTES, maxFiles * 220);
}

const changeBudgetError = (limit = MAX_CHANGE_BYTES) =>
  `change list too large to verify (max ${limit} bytes); submit within the slot file cap`;

export function readChangeList(file, limit = MAX_CHANGE_BYTES) {
  try {
    return readBoundedFile(file, limit, { allowEmpty: true });
  } catch (error) {
    if (error instanceof FileLimitError) throw new Error(changeBudgetError(limit));
    throw error;
  }
}

export function parseNameStatusZ(input, limit = MAX_CHANGE_BYTES) {
  const length = typeof input === 'string' ? Buffer.byteLength(input) : input?.length;
  if (!Number.isInteger(length)) throw new Error('missing change list');
  if (length > limit) throw new Error(changeBudgetError(limit));
  const raw = Buffer.isBuffer(input) ? input.toString('latin1') : input;
  if (typeof raw !== 'string') throw new Error('bad change list');
  if (!raw.length) return [];
  if (!raw.endsWith('\0')) throw new Error('name-status must be NUL terminated (use -z)');
  const parts = raw.slice(0, -1).split('\0');
  const changes = [];
  for (let i = 0; i < parts.length;) {
    const status = parts[i++];
    if (!/^[ACDMRTUX][0-9]{0,3}(?![\s\S])/.test(status)) throw new Error('unexpected name-status token');
    const paths = /^[RC]/.test(status) ? 2 : 1;
    if (i + paths > parts.length || parts.slice(i, i + paths).includes('')) throw new Error('truncated name-status');
    changes.push({ status, path: parts[i + paths - 1] });
    i += paths;
  }
  return changes;
}

export function verifyMerge({ commit, parents }, { base, head, merge }) {
  if (![base, head, merge].every((oid) => typeof oid === 'string' && oidPattern.test(oid)) ||
      commit !== merge || !Array.isArray(parents) || parents.length !== 2 || parents[0] !== base || parents[1] !== head) {
    throw new Error('the fetched merge commit and its two parents must match this event');
  }
}

const repoPattern = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}(?![\s\S])/;
export function checkRemover(project, { authorId, headRepo, baseRepo, headRef } = {}, itemId) {
  if (!Number.isSafeInteger(project.desk_bot_id) || project.desk_bot_id <= 0 ||
      typeof authorId !== 'string' || authorId !== String(project.desk_bot_id)) {
    return 'a removal needs the desk author id configured as desk_bot_id';
  }
  if (typeof baseRepo !== 'string' || !repoPattern.test(baseRepo) || headRepo !== baseRepo) {
    return 'a removal head repository must match its base repository';
  }
  const prefix = `desk/remove-${itemId}-`;
  if (typeof headRef !== 'string' || !headRef.startsWith(prefix) ||
      !/^[0-9a-f]{8}(?![\s\S])/.test(headRef.slice(prefix.length))) {
    return `removal branch must be desk/remove-${itemId}-<8 lowercase hex>`;
  }
  return null;
}

function evaluateBundleChanges({ project, changes, title, pr, git, seedIds }) {
  const firstStatus = changes[0].status;
  if (firstStatus !== 'A' && firstStatus !== 'D') {
    return reject(`bundle files must all be added or all removed (git status ${firstStatus})`);
  }
  if (!changes.every((c) => c.status === firstStatus)) {
    return reject('bundle pull request must not mix added, modified, and removed files');
  }
  let targetSlot = null;
  let targetItem = null;
  let targetDir = null;
  let targetGroups = null;
  const seenFolded = new Set();
  const matched = [];

  for (const { path } of changes) {
    const unsafe = isSafePath(path);
    if (unsafe) return reject(`bad path: ${unsafe}`);
    if (isProtected(project, path)) return reject(`path ${path} is protected`);
    const m = matchSlot(project, path);
    if (!m || m.slot.kind !== 'bundle' || !m.rel) return reject(`not a bundle slot path this project accepts: ${path}`);
    const badRel = isSafeBundleRelPath(m.rel);
    if (badRel) return reject(`bad bundle path: ${badRel}`);
    const folded = m.rel.toLowerCase();
    if (seenFolded.has(folded)) return reject(`duplicate or case-colliding bundle path: ${m.rel}`);
    seenFolded.add(folded);
    if (targetItem === null) {
      targetSlot = m.slot;
      targetItem = m.itemId;
      targetDir = m.slotDir;
      targetGroups = m.groups;
    } else if (m.itemId !== targetItem || m.slotDir !== targetDir) {
      return reject('a pull request must touch only one slot directory');
    }
    matched.push({ path, rel: m.rel });
  }

  const maxFiles = targetSlot.max_files ?? DEFAULT_MAX_BUNDLE_FILES;
  if (matched.length > maxFiles) {
    return reject(`bundle has too many files (${matched.length}, max ${maxFiles})`);
  }

  if (firstStatus === 'D') {
    const reason = checkRemover(project, pr, targetItem);
    if (reason) return reject(reason);
    for (const { path } of matched) {
      if (git.baseEntryAt ? !regular(git.baseEntryAt(path)) : !git.existsOnBase(path)) {
        return reject(`the removal must delete a regular file on base: ${path}`);
      }
      if (git.entryAt(path)) return reject(`the file is still in the merge commit: ${path}`);
    }
    return { ok: true, kind: 'remove', slotKind: 'bundle', path: targetDir, itemId: targetItem, groups: targetGroups, slot: targetSlot, files: matched };
  }

  if (seedIds.includes(targetItem)) return reject(`creator seed slot ${targetItem} is reserved`);
  if (title !== targetItem) return reject(`pull request title must be exactly ${targetItem} (got "${safeText(title, 80)}")`);

  const maxBytes = targetSlot.max_bytes;
  let totalBytes = 0;
  const files = [];
  matched.sort((a, b) => Buffer.compare(Buffer.from(a.rel, 'utf8'), Buffer.from(b.rel, 'utf8')));

  for (const { path, rel } of matched) {
    const entry = git.entryAt(path);
    if (!regular(entry)) return reject(`bundle entry must be a regular file (mode 100644): ${rel}`);
    if (git.existsOnBase(path)) return reject(`path ${path} already exists on the base branch`);
    let size;
    try {
      size = git.size(entry.oid);
    } catch {
      return reject(`could not read blob size for ${rel} (max ${maxBytes} bytes total)`);
    }
    if (size === 0) return reject(`file is empty: ${rel}`);
    if (!Number.isSafeInteger(size) || size < 0 || totalBytes + size > maxBytes) {
      return reject(`bundle is too large (max ${maxBytes} bytes total)`);
    }
    const bytes = git.read(entry.oid, maxBytes - totalBytes);
    if (!Buffer.isBuffer(bytes) || bytes.length !== size) return reject(`file size does not match its blob: ${rel}`);
    const decoded = decodeUtf8(bytes);
    if (decoded.reason) return reject(`${rel}: ${decoded.reason}`);
    totalBytes += size;
    files.push({
      rel,
      path,
      bytes: size,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      buffer: bytes,
    });
  }
  const bundleSha256 = computeBundleDigest(files);
  return {
    ok: true,
    kind: 'add',
    slotKind: 'bundle',
    path: targetDir,
    itemId: targetItem,
    groups: targetGroups,
    slot: targetSlot,
    files,
    totalBytes,
    bundleSha256,
  };
}

export function evaluateGate({ project, nameStatus, title, pr, git, seedIds = [], expectedRevision }) {
  const limit = maxChangeBytesForProject(project);
  let changes;
  try {
    changes = parseNameStatusZ(nameStatus, limit);
  } catch (error) {
    return reject(`could not read the change list (${error.message})`);
  }
  if (expectedRevision !== undefined && (!oidPattern.test(expectedRevision) || git.revision() !== expectedRevision)) {
    return reject('the fetched merge revision must match this event');
  }
  if (!changes.length) return reject('the pull request changes no files');

  const hasBundleSlot = project?.slots?.some((s) => s.kind === 'bundle');
  const firstMatch = !isSafePath(changes[0].path) ? matchSlot(project, changes[0].path) : null;
  if (hasBundleSlot && (changes.length > 1 || firstMatch?.slot?.kind === 'bundle')) {
    return evaluateBundleChanges({ project, changes, title, pr, git, seedIds });
  }

  if (changes.length !== 1) return reject('the pull request must change exactly one file');
  const [{ status, path }] = changes;
  if (status !== 'A' && status !== 'D') return reject(`the file must be added, not changed (git status ${status})`);
  const unsafe = isSafePath(path);
  if (unsafe) return reject(`bad path: ${unsafe}`);
  if (isProtected(project, path)) return reject(`path ${path} is protected`);
  const match = matchSlot(project, path);
  if (!match) return reject(`not a slot this project accepts: ${path}`);

  if (status === 'D') {
    const reason = checkRemover(project, pr, match.itemId);
    if (reason) return reject(reason);
    if (git.baseEntryAt ? !regular(git.baseEntryAt(path)) : !git.existsOnBase(path)) {
      return reject('the removal must delete a regular file on base');
    }
    if (git.entryAt(path)) return reject('the file is still in the merge commit');
    return { ok: true, kind: 'remove', slotKind: 'file', path, ...match };
  }

  if (seedIds.includes(match.itemId)) return reject(`creator seed slot ${match.itemId} is reserved`);
  if (title !== match.itemId) return reject(`pull request title must be exactly ${match.itemId} (got "${safeText(title, 80)}")`);
  const entry = git.entryAt(path);
  if (!regular(entry)) return reject('the submission must be a regular file (mode 100644)');
  if (git.existsOnBase(path)) return reject(`path ${path} already exists on the base branch`);
  const max = match.slot.max_bytes;
  let size;
  try {
    size = git.size(entry.oid);
  } catch {
    return reject(`could not read the blob size (max ${max} bytes)`);
  }
  if (size === 0) return reject('file is empty');
  if (!Number.isSafeInteger(size) || size < 0 || size > max) return reject(`file is too large (max ${max} bytes)`);
  const bytes = git.read(entry.oid, max);
  if (!Buffer.isBuffer(bytes) || bytes.length !== size) return reject('file size does not match its blob');
  const decoded = decodeUtf8(bytes);
  if (decoded.reason) return reject(decoded.reason);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const bundleSha256 = computeBundleDigest([{ rel: `submission${extname(path)}`, bytes: bytes.length, sha256 }]);
  return { ok: true, kind: 'add', slotKind: 'file', path, bytes, sha256, bundleSha256, ...match };
}

export function gitLookup(gitDir, run = execFileSync, changeLimit = MAX_CHANGE_BYTES) {
  const git = (args, maxBuffer = 1024, overflow = 'Git output exceeded its budget') => {
    try {
      const result = run('git', ['--git-dir', gitDir, '--literal-pathspecs', ...args], {
        env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_NO_REPLACE_OBJECTS: '1' },
        maxBuffer, timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (result.length > maxBuffer) throw new Error(overflow);
      return result;
    } catch (error) {
      if (error.code === 'ENOBUFS' || error.message === overflow) throw new Error(overflow);
      throw new Error(`could not inspect merge repository (${args[0]})`);
    }
  };
  const lsTree = (rev, path) => {
    const output = git(['ls-tree', '-z', '--full-tree', rev, '--', path]).toString('latin1');
    if (!output) return null;
    const match = /^([0-7]{6}) (blob|tree|commit) ([a-f0-9]{40,64})\t([^\0]+)\0(?![\s\S])/.exec(output);
    if (!match || match[4] !== path || !oidPattern.test(match[3])) throw new Error('unexpected tree entry');
    return { mode: match[1], type: match[2], oid: match[3] };
  };
  return {
    revision: () => git(['rev-parse', '--verify', 'HEAD']).toString().trim(),
    snapshot: () => {
      const [commit, ...parents] = git(['show', '--no-notes', '-s', '--format=%H %P', 'HEAD']).toString().trim().split(' ');
      return { commit, parents };
    },
    changeList: () => git(['diff', '--name-status', '-z', '--no-renames', '--no-ext-diff', '--ignore-submodules=none',
      'HEAD^1', 'HEAD', '--'], changeLimit, changeBudgetError(changeLimit)),
    entryAt: (path) => lsTree('HEAD', path),
    baseEntryAt: (path) => lsTree('HEAD^1', path),
    existsOnBase: (path) => lsTree('HEAD^1', path) !== null,
    size: (oid) => {
      const size = git(['cat-file', '-s', oid]).toString().trim();
      if (!/^\d+$/.test(size)) throw new Error('invalid blob size');
      return Number(size);
    },
    read: (oid, max) => git(['cat-file', 'blob', oid], max),
  };
}

export function writeGateArtifacts(out, result) {
  const gate = { kind: result.kind, path: result.path, item_id: result.itemId, groups: result.groups };
  if (result.slotKind === 'bundle') {
    gate.slot_kind = 'bundle';
    if (result.kind === 'add') {
      const inputDir = join(out, 'input');
      mkdirSync(inputDir, { recursive: true, mode: 0o755 });
      gate.files = [];
      for (const f of result.files) {
        const dest = join(inputDir, f.rel);
        mkdirSync(dirname(dest), { recursive: true, mode: 0o755 });
        writeFileSync(dest, f.buffer, { flag: 'wx', mode: 0o444 });
        gate.files.push({ rel: f.rel, path: f.path, bytes: f.bytes, sha256: f.sha256 });
      }
      gate.total_bytes = result.totalBytes;
      gate.bundle_sha256 = result.bundleSha256;
    } else {
      gate.removed = result.files.map((f) => f.path);
    }
  } else if (result.kind === 'add') {
    gate.file = `submission${extname(result.path)}`;
    gate.bytes = result.bytes.length;
    gate.sha256 = result.sha256 ?? createHash('sha256').update(result.bytes).digest('hex');
    gate.bundle_sha256 = result.bundleSha256 ?? computeBundleDigest([{ rel: gate.file, bytes: gate.bytes, sha256: gate.sha256 }]);
    writeFileSync(join(out, gate.file), result.bytes, { flag: 'wx', mode: 0o444 });
  }
  writeJson(out, 'gate.json', gate);
  return gate;
}

function main() {
  let out;
  try {
    const options = Object.fromEntries(['repo', 'name-status', 'project', 'out', 'kit', 'base', 'head', 'merge'].map(
      (key) => [key, { type: 'string' }],
    ));
    const { values } = parseArgs({ options });
    out = values.out;
    if (!values.repo || !values.project || !out) throw new Error('gate requires --repo, --project and --out');
    const project = loadProject(values.project);
    const limit = maxChangeBytesForProject(project);
    const git = gitLookup(values.repo, execFileSync, limit);
    let nameStatus, seedIds;
    if (values['name-status'] && !values.kit &&
        !values.base && !values.head && !values.merge) {
      nameStatus = readChangeList(values['name-status'], limit);
    } else {
      if (values['name-status'] || !values.kit || !values.base || !values.head || !values.merge) {
        throw new Error('the gate requires a kit and all three event revisions');
      }
      const config = readBaseJson(values.kit);
      if (!Array.isArray(config.seedIds) || !config.seedIds.every((id) => typeof id === 'string')) {
        throw new Error('desk/kit.json: seedIds must be a list');
      }
      seedIds = config.seedIds;
      verifyMerge(git.snapshot(), values);
      nameStatus = git.changeList();
    }
    const { PR_TITLE, PR_AUTHOR_ID, PR_HEAD_REPO, PR_BASE_REPO, PR_HEAD_REF } = process.env;
    const result = evaluateGate({ project, nameStatus, title: PR_TITLE, seedIds, git,
      pr: { authorId: PR_AUTHOR_ID, headRepo: PR_HEAD_REPO, baseRepo: PR_BASE_REPO, headRef: PR_HEAD_REF } });
    if (!result.ok) throw new Error(result.reason);
    const gate = writeGateArtifacts(out, result);
    console.log(`GATE OK: ${gate.kind === 'remove' ? 'removal of ' : ''}${gate.path} -> ${gate.item_id}`);
    return 0;
  } catch (error) {
    const reason = safeText(error.message);
    summary(`### desk-check: rejected\n\n    ${reason}`);
    return finish(out, { stage: 'gate', accepted: false, reason });
  }
}

if (isMainModule(import.meta)) process.exitCode = main();
