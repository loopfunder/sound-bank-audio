// Container entry point executed by sandbox.mjs inside the --network=none Rung 2 sandbox.
// Reads the gated manifest from DESK_INPUT_DIR (/work/input) and the pre-fetched, SHA-256-verified
// binary audio from DESK_ASSETS_DIR (/work/assets), runs the audio inspector, and writes ONLY
// sandbox-verdict.json into DESK_OUT_DIR (/work/out).
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ITEM_ID_RE, computeBundleDigest, decodeUtf8, isMainModule, readBaseJson, readBoundedFile, safeText } from './lib/common.mjs';
import { parseSoundManifest, SOUND_MANIFEST_BYTES } from './assets-fetch.mjs';
import { STAGE, verifySoundManifest } from './audio-asset.mjs';
import { createHash } from 'node:crypto';

function main() {
  const inputDir = process.env.DESK_INPUT_DIR || '/work/input';
  const baseDir = process.env.DESK_BASE_DIR || '/work/base';
  const assetsDir = process.env.DESK_ASSETS_DIR || '/work/assets';
  const outDir = process.env.DESK_OUT_DIR || '/work/out';
  const itemId = process.env.DESK_ITEM_ID || '';

  if (!ITEM_ID_RE.test(itemId)) throw new Error('missing or invalid DESK_ITEM_ID');
  const manifestBytes = readBoundedFile(join(inputDir, 'submission.json'), SOUND_MANIFEST_BYTES, 'manifest', { nonExecutable: true, allowEmpty: false });
  const decoded = decodeUtf8(manifestBytes);
  if (decoded.reason) throw new Error(decoded.reason);
  const bundleSha256 = computeBundleDigest([{
    rel: 'submission.json',
    bytes: manifestBytes.length,
    sha256: createHash('sha256').update(manifestBytes).digest('hex'),
  }]);
  const item = readBaseJson(join(baseDir, 'desk/items', `${itemId}.json`), { unsignedIntegers: false });
  const primary = parseSoundManifest(decoded.text, itemId, item.spec.max_asset_bytes).assets[0];
  const audioBuffer = readBoundedFile(join(assetsDir, primary.sha256), primary.bytes, 'staged audio', {
    nonExecutable: true, allowEmpty: false,
  });

  const verdict = verifySoundManifest({
    itemId,
    manifestText: decoded.text,
    spec: item.spec,
    audioBuffer,
    bundleSha256,
  });
  writeFileSync(join(outDir, 'sandbox-verdict.json'), `${JSON.stringify(verdict, null, 2)}\n`);
  return verdict.accepted ? 0 : 1;
}

if (isMainModule(import.meta)) {
  try {
    process.exitCode = main();
  } catch (error) {
    const outDir = process.env.DESK_OUT_DIR || '/work/out';
    const verdict = {
      stage: STAGE,
      item_id: process.env.DESK_ITEM_ID || 'unknown',
      bundle_sha256: process.env.DESK_BUNDLE_SHA256 || '',
      accepted: false,
      reason: safeText(error.message, 180),
    };
    try { writeFileSync(join(outDir, 'sandbox-verdict.json'), `${JSON.stringify(verdict, null, 2)}\n`); } catch { /* ignore */ }
    process.exitCode = 1;
  }
}
