import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ITEM_ID_RE, isProtected, loadProject, matchSlot, readBaseJson, safeText, summary, isMainModule } from './lib/common.mjs';
import { verifyReceiptDetails } from './receipt.mjs';

export function requireAccepted(verdict, stage, itemId, { expectedBundleSha256, expectedImage } = {}) {
  if (typeof stage !== 'string' || stage === 'gate' || !/^[a-z][a-z0-9-]{0,39}(?![\s\S])/.test(stage)) {
    throw new Error('an explicit checker --stage is required');
  }
  if (!verdict || verdict.accepted !== true || verdict.stage !== stage ||
      typeof verdict.item_id !== 'string' || ITEM_ID_RE.exec(verdict.item_id)?.[0] !== verdict.item_id ||
      (itemId !== undefined && verdict.item_id !== itemId)) {
    throw new Error(verdict?.reason ?? 'no accepted verdict was written for the expected stage and item');
  }
  if (expectedBundleSha256 !== undefined && verdict.bundle_sha256 !== expectedBundleSha256) {
    throw new Error('verdict content hash does not match the re-derived input hash');
  }
  if (expectedImage !== undefined && verdict.image !== expectedImage) {
    throw new Error('verdict sandbox image does not match the pinned project image');
  }
  return verdict.item_id;
}

function main() {
  try {
    const { values } = parseArgs({ options: {
      out: { type: 'string' },
      stage: { type: 'string' },
      'verify-gate': { type: 'boolean' },
      'verify-sandbox': { type: 'boolean' },
    } });
    if (!values.out || !values.stage) throw new Error('--out and an explicit --stage are required');
    const gate = values['verify-gate'] ? readBaseJson(join(values.out, 'gate.json'), { unsignedIntegers: false }) : undefined;
    if (gate && (typeof gate.item_id !== 'string' || !['add', 'remove'].includes(gate.kind))) {
      throw new Error('missing gate decision');
    }
    const verdict = readBaseJson(join(values.out, 'verdict.json'), { unsignedIntegers: false });
    const item = requireAccepted(verdict, values.stage, gate?.item_id);
    const root = fileURLToPath(new URL('../../', import.meta.url));
    const kitPath = join(root, 'desk/kit.json');
    let project;

    if (existsSync(kitPath)) {
      const config = readBaseJson(kitPath);
      project = loadProject(join(root, 'desk/project.json'));
      const itemCheckPath = config.slotKind === 'bundle'
        ? `${config.catalog}/${item}/${config.probeFile || 'Proof.lean'}`
        : `${config.catalog}/${item}.json`;
      if (values.stage !== config.stage || isProtected(project, itemCheckPath) || matchSlot(project, itemCheckPath)?.itemId !== item) {
        throw new Error('verdict does not name the configured stage and an assigned slot');
      }
    }

    if (values['verify-sandbox']) {
      if (!gate) throw new Error('--verify-sandbox requires --verify-gate');
      if (!project) project = loadProject(join(root, 'desk/project.json'));
      if (!project.sandbox) throw new Error('project.json is missing sandbox configuration');
      // Re-derive the content hash directly from the immutable host-side input files on disk.
      const receipt = verifyReceiptDetails({ out: values.out, project, gate });
      requireAccepted(verdict, values.stage, gate.item_id, {
        expectedBundleSha256: gate.kind === 'add' ? receipt.bundleSha256 : undefined,
        expectedImage: project.sandbox.image,
      });
    }

    summary(`### desk-check: accepted\n\n    ${safeText(verdict.summary ?? item)}`);
    console.log(`ACCEPTED: ${item}`);
    return 0;
  } catch (error) {
    const reason = safeText(error.message);
    summary(`### desk-check: rejected\n\n    ${reason}`);
    console.log(`REJECTED: ${reason}`);
    return 1;
  }
}

if (isMainModule(import.meta)) process.exitCode = main();
