// Project-owned local and registry check adapter for Sound Bank Audio.
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { readBaseJson, readBoundedFile } from './lib/common.mjs';
import { parseSoundManifest } from './assets-fetch.mjs';
import { STAGE, verifySoundManifest } from './audio-asset.mjs';

export async function runTemplateCheck(submission) {
  const item = readBaseJson(join(submission.root, 'desk/items', `${submission.itemId}.json`), { unsignedIntegers: false });
  let primary;
  try {
    primary = parseSoundManifest(submission.text, submission.itemId, item.spec.max_asset_bytes).assets[0];
  } catch (error) {
    return { stage: STAGE, item_id: submission.itemId, accepted: false, reason: error.message };
  }
  const candidates = [
    join(submission.root, 'scratch/assets', primary.sha256),
    join(submission.root, 'seed-audio', `${submission.itemId}.wav`),
    join(submission.root, 'witnesses', `${submission.itemId}.wav`),
  ];
  let audioBuffer = null;
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    const candidate = readBoundedFile(path, item.spec.max_asset_bytes, 'local audio');
    if (candidate.length === primary.bytes && createHash('sha256').update(candidate).digest('hex') === primary.sha256) {
      audioBuffer = candidate;
      break;
    }
  }
  return verifySoundManifest({
    itemId: submission.itemId,
    manifestText: submission.text,
    spec: item.spec,
    audioBuffer,
  });
}
