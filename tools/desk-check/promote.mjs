// Trusted Rung 2 asset promotion helper: runs ONLY AFTER the trusted final verdict accepts.
// Re-reads verdict.json and assets-receipt.json, re-verifies every fetched asset's exact SHA-256
// and byte length on disk, and promotes each object from quarantine to the published bucket.
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { readBaseJson, readBoundedFile } from './lib/common.mjs';
import { requireAccepted } from './final.mjs';

export async function promoteVerifiedAssets({ outDir, stage, itemId, promoteOne }) {
  if (typeof promoteOne !== 'function') throw new Error('promoteOne callback is required');
  const verdict = readBaseJson(join(outDir, 'verdict.json'), { unsignedIntegers: false });
  const acceptedItem = requireAccepted(verdict, stage, itemId);
  const receipt = readBaseJson(join(outDir, 'assets-receipt.json'), { unsignedIntegers: false });
  if (receipt.slot !== acceptedItem) {
    throw new Error(`assets receipt slot ${receipt.slot} does not match accepted item ${acceptedItem}`);
  }
  if (!Array.isArray(receipt.assets) || receipt.assets.length < 1) {
    throw new Error('assets receipt lists no assets to promote');
  }

  const promoted = [];
  for (const entry of receipt.assets) {
    const bytes = readBoundedFile(join(outDir, 'assets', entry.sha256), entry.bytes, { nonExecutable: true, allowEmpty: false });
    const actualSha = createHash('sha256').update(bytes).digest('hex');
    if (bytes.length !== entry.bytes || actualSha !== entry.sha256) {
      throw new Error(`refusing promotion: on-disk asset ${entry.sha256} failed re-verification`);
    }
    const res = await promoteOne({
      slot: acceptedItem,
      role: entry.role,
      sha256: entry.sha256,
      bytes: entry.bytes,
      media_type: entry.media_type,
      safety_report: verdict.stats ?? {},
    });
    promoted.push(res);
  }
  return { item_id: acceptedItem, promoted };
}
