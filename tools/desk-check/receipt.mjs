import { createHash } from 'node:crypto';
import { lstatSync, readdirSync } from 'node:fs';
import { extname, join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  DEFAULT_MAX_BUNDLE_FILES,
  computeBundleDigest, isProtected, isSafeBundleRelPath, isSafePath,
  loadProject, matchSlot, readBaseJson, readBoundedFile, safeText, isMainModule } from './lib/common.mjs';

const SHA256_RE = /^[a-f0-9]{64}(?![\s\S])/;

function listInputFiles(root, prefix = '') {
  const out = [];
  for (const name of readdirSync(root).sort()) {
    const full = join(root, name);
    const st = lstatSync(full);
    if (st.isSymbolicLink()) throw new Error('symlink found in extracted input directory');
    const rel = prefix ? `${prefix}/${name}` : name;
    if (st.isDirectory()) {
      out.push(...listInputFiles(full, rel));
    } else if (st.isFile()) {
      out.push(rel);
    } else {
      throw new Error('non-regular file found in extracted input directory');
    }
  }
  return out;
}

// Verifies the immutable extracted submission on disk against gate.json and returns
// { itemId, bundleSha256 } re-derived directly from disk bytes.
export function verifyReceiptDetails({ out, project, gate }) {
  if (!gate || isSafePath(gate.path) || isProtected(project, gate.path)) throw new Error('invalid gate receipt path');
  if (gate.slot_kind === 'bundle') {
    if (gate.kind === 'remove') {
      if (!Array.isArray(gate.removed) || gate.removed.length < 1) throw new Error('invalid bundle removal receipt');
      let itemId = null;
      for (const p of gate.removed) {
        if (isSafePath(p) || isProtected(project, p)) throw new Error('invalid bundle removal path');
        const m = matchSlot(project, p);
        if (!m || m.slot.kind !== 'bundle' || m.slotDir !== gate.path || m.itemId !== gate.item_id) {
          throw new Error('invalid bundle removal receipt item');
        }
        itemId = m.itemId;
      }
      return { itemId, bundleSha256: null };
    }
    if (gate.kind !== 'add' || !Array.isArray(gate.files) || gate.files.length < 1 ||
        !Number.isSafeInteger(gate.total_bytes) || gate.total_bytes < 1 ||
        typeof gate.bundle_sha256 !== 'string' || !SHA256_RE.test(gate.bundle_sha256)) {
      throw new Error('invalid bundle gate receipt contents');
    }
    const inputDir = join(out, 'input');
    const actualRels = listInputFiles(inputDir);
    if (actualRels.length !== gate.files.length) {
      throw new Error('extracted bundle file count does not match gate receipt');
    }
    const expectedRels = new Set();
    let totalBytes = 0;
    let slot = null;
    const rederivedEntries = [];
    for (const f of gate.files) {
      if (!f || typeof f.rel !== 'string' || isSafeBundleRelPath(f.rel) !== null ||
          f.path !== `${gate.path}/${f.rel}` || isProtected(project, f.path) ||
          !Number.isSafeInteger(f.bytes) || f.bytes < 1 ||
          typeof f.sha256 !== 'string' || !SHA256_RE.test(f.sha256)) {
        throw new Error('invalid bundle file entry in gate receipt');
      }
      const m = matchSlot(project, f.path);
      if (!m || m.slot.kind !== 'bundle' || m.itemId !== gate.item_id || m.slotDir !== gate.path) {
        throw new Error('bundle file does not match gate item');
      }
      slot = m.slot;
      if (expectedRels.has(f.rel.toLowerCase())) throw new Error('duplicate bundle file in gate receipt');
      expectedRels.add(f.rel.toLowerCase());
      const bytes = readBoundedFile(join(inputDir, f.rel), f.bytes, { nonExecutable: true });
      const actualSha = createHash('sha256').update(bytes).digest('hex');
      if (bytes.length !== f.bytes || actualSha !== f.sha256) {
        throw new Error(`extracted bundle file ${f.rel} does not match recorded digest`);
      }
      totalBytes += bytes.length;
      rederivedEntries.push({ rel: f.rel, bytes: bytes.length, sha256: actualSha });
    }
    if (actualRels.some((rel) => !expectedRels.has(rel.toLowerCase()))) {
      throw new Error('unexpected file found in extracted bundle directory');
    }
    const maxFiles = slot.max_files ?? DEFAULT_MAX_BUNDLE_FILES;
    if (gate.files.length > maxFiles || totalBytes !== gate.total_bytes || totalBytes > slot.max_bytes) {
      throw new Error('extracted bundle exceeds recorded or configured limits');
    }
    const bundleSha256 = computeBundleDigest(rederivedEntries);
    if (bundleSha256 !== gate.bundle_sha256) {
      throw new Error('re-derived bundle digest does not match gate receipt');
    }
    return { itemId: gate.item_id, bundleSha256 };
  }

  const match = matchSlot(project, gate.path);
  if (!match || match.itemId !== gate.item_id) throw new Error('invalid gate receipt item');
  if (gate.kind === 'remove' && gate.file === undefined && gate.bytes === undefined && gate.sha256 === undefined) {
    return { itemId: match.itemId, bundleSha256: null };
  }
  if (gate.kind !== 'add' || gate.file !== `submission${extname(gate.path)}` ||
      !Number.isSafeInteger(gate.bytes) || gate.bytes < 1 || gate.bytes > match.slot.max_bytes ||
      typeof gate.sha256 !== 'string' || !SHA256_RE.test(gate.sha256)) {
    throw new Error('invalid gate receipt contents');
  }
  const bytes = readBoundedFile(join(out, gate.file), gate.bytes, { nonExecutable: true });
  const actualSha = createHash('sha256').update(bytes).digest('hex');
  if (bytes.length !== gate.bytes || actualSha !== gate.sha256) {
    throw new Error('extracted submission does not match the recorded byte count and digest');
  }
  const bundleSha256 = computeBundleDigest([{ rel: gate.file, bytes: bytes.length, sha256: actualSha }]);
  if (gate.bundle_sha256 !== undefined && gate.bundle_sha256 !== bundleSha256) {
    throw new Error('re-derived single-file bundle digest does not match gate receipt');
  }
  return { itemId: match.itemId, bundleSha256 };
}

export function verifyReceipt({ out, project, gate }) {
  return verifyReceiptDetails({ out, project, gate }).itemId;
}

if (isMainModule(import.meta)) {
  try {
    const { values } = parseArgs({ options: { out: { type: 'string' }, project: { type: 'string' } } });
    if (!values.out || !values.project) throw new Error('receipt verification requires --out and --project');
    const project = loadProject(values.project);
    const gate = readBaseJson(join(values.out, 'gate.json'), { unsignedIntegers: false });
    verifyReceipt({ out: values.out, project, gate });
  } catch (error) {
    console.log(`REJECTED: ${safeText(error.message)}`);
    process.exitCode = 1;
  }
}
