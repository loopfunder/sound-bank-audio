import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { verifySoundManifest } from '../tools/desk-check/audio-asset.mjs';
import { loadProject, readBaseJson } from '../tools/desk-check/lib/common.mjs';
import { evaluateGate, writeGateArtifacts } from '../tools/desk-check/gate.mjs';
import { fetchManifestAssets } from '../tools/desk-check/assets-fetch.mjs';
import { runSandboxStage } from '../tools/desk-check/sandbox.mjs';
import { generateSeedsAndWitnesses } from '../tools/make-seeds.mjs';
import { promoteVerifiedAssets } from '../tools/desk-check/promote.mjs';
import { buildAudioCatalog } from '../tools/remix/build-audio-catalog.mjs';
import { buildRelease, readZipEntries } from '../tools/remix/build-release.mjs';
import { loadDeskCredits } from '../tools/remix/lib.mjs';
import { buildIndexData, fetchMissingReadyAssets } from '../tools/registry/registry-format.mjs';
import { generateThumbs } from '../tools/make-thumbs.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const SEED_IDS = ['a001', 'a002', 'a003', 'a005', 'a007', 'a008', 'a011', 'a012', 'a013', 'a014', 'a015'];

function listOnDiskSoundIds(root = ROOT) {
  return readdirSync(join(root, 'sounds'))
    .filter((f) => /^a\d{3}\.json$/.test(f))
    .map((f) => f.slice(0, -5))
    .sort();
}

function makeTmp(t) {
  const dir = mkdtempSync(join(ROOT, '.kit-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('sound-bank-audio has all 11 solved seeds + published R2 contributions with real WAVs and thumbnails', (t) => {
  const project = loadProject(join(ROOT, 'desk/project.json'));
  assert.equal(project.capability_rung, 2);
  assert.deepEqual(project.assets.allowed_media_types, ['audio/wav']);

  const kit = readBaseJson(join(ROOT, 'desk/kit.json'));
  assert.deepEqual(kit.seedIds, SEED_IDS);

  const files = readdirSync(join(ROOT, 'desk/items')).filter((f) => /^a\d{3}\.json$/.test(f)).sort();
  assert.equal(files.length, 33);

  const openTiers = { starter: 0, standard: 0, showcase: 0 };
  for (const f of files) {
    const item = readBaseJson(join(ROOT, 'desk/items', f), { unsignedIntegers: false });
    assert.equal(item.slot_path, `sounds/${item.item_id}.json`);
    assert.ok(['starter', 'standard', 'showcase'].includes(item.detail.tier));
    assert.ok(typeof item.detail.summary === 'string' && item.detail.summary.length >= 40);
    assert.ok(Number.isInteger(item.detail.effort.minutes) && item.detail.effort.minutes >= 5);
    assert.ok(existsSync(join(ROOT, item.detail.preview)), `missing thumb ${item.detail.preview}`);
    assert.ok(statSync(join(ROOT, item.detail.preview)).size < 20_000);
    if (!['a001', 'a002', 'a003'].includes(item.item_id)) openTiers[item.detail.tier] += 1;
  }
  assert.equal(openTiers.starter + openTiers.standard + openTiers.showcase, 30);
  assert.ok(openTiers.standard / 30 >= 1 / 3);
  assert.ok(openTiers.showcase / 30 >= 1 / 6);

  // All 11 solved seeds exist with real verified WAV files matching manifest SHA-256.
  for (const id of SEED_IDS) {
    const item = readBaseJson(join(ROOT, 'desk/items', `${id}.json`), { unsignedIntegers: false });
    const manifestText = readFileSync(join(ROOT, 'sounds', `${id}.json`), 'utf8');
    const manifest = JSON.parse(manifestText);
    const wavPath = join(ROOT, 'seed-audio', `${id}.wav`);
    assert.ok(existsSync(wavPath), `missing seed wav ${wavPath}`);
    const wavBuf = readFileSync(wavPath);
    assert.equal(sha256(wavBuf), manifest.assets[0].sha256);
    const v = verifySoundManifest({ itemId: id, manifestText, spec: item.spec, audioBuffer: wavBuf });
    assert.equal(v.accepted, true, `${id}: ${v.reason}`);
    assert.ok(v.stats.waveform.length === 64);
  }

  // All indexed ready sounds have PNG waveform+spectrogram previews, standalone spectrograms, and SVGs < 20 KB.
  const index = JSON.parse(readFileSync(join(ROOT, 'sounds/index.json'), 'utf8'));
  const indexedReadyIds = index.sounds.filter((s) => s.status === 'ready').map((s) => s.id);
  assert.ok(indexedReadyIds.length >= 19, `expected >= 19 ready sounds, got ${indexedReadyIds.length}`);
  for (const id of SEED_IDS) {
    assert.ok(indexedReadyIds.includes(id), `seed ${id} missing from sounds/index.json`);
  }
  for (const id of indexedReadyIds) {
    for (const rel of [`thumbs/${id}.png`, `thumbs/${id}-spectrogram.png`, `thumbs/${id}.svg`]) {
      const abs = join(ROOT, rel);
      assert.ok(existsSync(abs), `missing thumb ${rel}`);
      assert.ok(statSync(abs).size < 20_000, `${rel} exceeds 20 KB`);
    }
  }

  // Generate tier witnesses for clean checkouts where local assets are absent.
  const fixture = makeTmp(t);
  generateSeedsAndWitnesses(fixture);
  for (const id of ['a004', 'a016', 'a028']) {
    const item = readBaseJson(join(ROOT, 'desk/items', `${id}.json`), { unsignedIntegers: false });
    const manifestText = readFileSync(join(fixture, 'witnesses', `${id}.json`), 'utf8');
    const wavBuf = readFileSync(join(fixture, 'witnesses', `${id}.wav`));
    const v = verifySoundManifest({ itemId: id, manifestText, spec: item.spec, audioBuffer: wavBuf });
    assert.equal(v.accepted, true, `witness ${id}: ${v.reason}`);
  }
});

test('end-to-end Rung 2 pipeline: Gate -> Quarantine Fetch -> Sandboxed Audio Inspector -> Final Verdict -> Promotion', async t => {
  const project = loadProject(join(ROOT, 'desk/project.json'));
  const tmp = makeTmp(t);
  generateSeedsAndWitnesses(tmp);
  const manifestBuf = readFileSync(join(tmp, 'witnesses/a004.json'));
  const wavBuf = readFileSync(join(tmp, 'witnesses/a004.wav'));
  const manifest = JSON.parse(manifestBuf.toString('utf8'));
  const digest = manifest.assets[0].sha256;

  // 1. Gate validates the manifest PR.
  const gateRes = evaluateGate({
    project,
    nameStatus: 'A\0sounds/a004.json\0',
    title: 'a004',
    pr: {},
    seedIds: ['a001', 'a002', 'a003'],
    git: {
      entryAt: () => ({ mode: '100644', type: 'blob', oid: 'd'.repeat(40) }),
      existsOnBase: () => false,
      size: () => manifestBuf.length,
      read: () => manifestBuf,
    },
  });
  assert.equal(gateRes.ok, true, gateRes.reason);
  const gate = writeGateArtifacts(tmp, gateRes);

  // 2. Quarantine fetch downloads ONLY the manifest hash BEFORE network cut and verifies SHA-256.
  const receipt = await fetchManifestAssets({
    manifestPath: join(tmp, gate.file),
    outDir: tmp,
    quarantineOrigin: project.assets.quarantine_origin,
    allowedMediaTypes: project.assets.allowed_media_types,
    maxAssetBytes: project.assets.max_asset_bytes,
    fetchImpl: async () => new Response(wavBuf, { status: 200 }),
  });
  assert.equal(receipt.assets[0].sha256, digest);

  // 3. Sandbox runs audio inspector inside network-free sandbox mounting assets read-only.
  const entryPath = join(ROOT, 'tools/desk-check/sandbox-entry.mjs');
  const sbx = await runSandboxStage({
    project,
    gate,
    outDir: tmp,
    baseDir: ROOT,
    mode: 'local',
    localCommand: [process.execPath, entryPath],
  });
  assert.equal(sbx.ok, true, sbx.verdict?.reason);
  assert.equal(sbx.verdict.bundle_sha256, gate.bundle_sha256);

  // 4. Promotion runs ONLY after accepted verdict and re-verifies hashes on disk.
  const promoted = [];
  await promoteVerifiedAssets({
    outDir: tmp,
    stage: 'audio-asset',
    itemId: 'a004',
    promoteOne: async (entry) => { promoted.push(entry); return { promoted: true }; },
  });
  assert.equal(promoted.length, 1);
  assert.equal(promoted[0].sha256, digest);
});

test('public site has real audio player, credit line, relative URLs, and zero forbidden copy or innerHTML', () => {
  const index = JSON.parse(readFileSync(join(ROOT, 'sounds/index.json'), 'utf8'));
  assert.equal(index.total, 33);
  assert.ok(index.ready >= 19, `expected >= 19 ready sounds, got ${index.ready}`);
  assert.equal(index.ready + index.open, index.total);
  const readySounds = index.sounds.filter((s) => s.status === 'ready');
  assert.equal(readySounds.length, index.ready);
  for (const s of readySounds) {
    assert.ok(s.audio?.stats, `${s.id} missing audio.stats`);
    assert.equal(s.audio.stats.waveform?.length, 64, `${s.id} missing 64-bin waveform`);
    assert.ok(Number.isFinite(s.audio.stats.sample_rate), `${s.id} missing sample_rate`);
    assert.ok(Number.isInteger(s.audio.stats.channels), `${s.id} missing channels`);
    assert.ok(Number.isFinite(s.audio.stats.rms_db), `${s.id} missing rms_db`);
    assert.ok(Number.isFinite(s.audio.stats.lufs), `${s.id} missing lufs`);
    assert.doesNotMatch(s.audio.author, /neon|contributor/i);
  }

  const words = readBaseJson(join(ROOT, 'desk/words.json'), { unsignedIntegers: false });
  assert.equal(words.slug, 'sound-bank-audio');
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  const app = readFileSync(join(ROOT, 'src/app.js'), 'utf8');
  const useTxt = readFileSync(join(ROOT, 'use.txt'), 'utf8');
  assert.ok(html.includes('Your name on the sound you crafted'));
  assert.ok(html.includes('https://loopfunder.com/help-build/sound-bank-audio'));
  assert.ok(html.includes('./src/desk-kit.css'));
  assert.match(html, /<dd id="stat-ready">\d+<\/dd>/);
  assert.match(html, /<dd id="stat-open">\d+<\/dd>/);
  assert.ok(app.includes("'audio'") || html.includes('<audio'));
  assert.ok(app.includes('-spectrogram.png'));
  assert.equal(app.includes('innerHTML'), false);
  for (const text of [html.replace(/^<!doctype html>/i, ''), words.title, words.summary, useTxt]) {
    assert.doesNotMatch(text, /\b(openai|anthropic|claude|chatgpt|gemini|grok|token|prize|bounty|cash|dollars)\b/i);
    assert.doesNotMatch(text, /\b(waves|fuel|thresholds|partners)\b/i);
    assert.equal(text.includes('!'), false);
  }
});

test('remix catalog and release zip support all flat-slot sounds including pre-merge additions', async (t) => {
  const tmp = makeTmp(t);
  const siteDir = join(tmp, 'site');
  mkdirSync(siteDir, { recursive: true });
  for (const dir of ['sounds', 'seed-audio', 'thumbs']) {
    mkdirSync(join(siteDir, dir), { recursive: true });
  }
  for (const f of readdirSync(join(ROOT, 'sounds'))) {
    writeFileSync(join(siteDir, 'sounds', f), readFileSync(join(ROOT, 'sounds', f)));
  }
  for (const f of readdirSync(join(ROOT, 'seed-audio'))) {
    writeFileSync(join(siteDir, 'seed-audio', f), readFileSync(join(ROOT, 'seed-audio', f)));
  }
  for (const f of readdirSync(join(ROOT, 'thumbs'))) {
    writeFileSync(join(siteDir, 'thumbs', f), readFileSync(join(ROOT, 'thumbs', f)));
  }

  const diskSoundIds = listOnDiskSoundIds(ROOT);
  const index = JSON.parse(readFileSync(join(ROOT, 'sounds/index.json'), 'utf8'));
  const indexedReadySet = new Set(index.sounds.filter((s) => s.status === 'ready').map((s) => s.id));
  const baseCredits = loadDeskCredits(ROOT, join(ROOT, 'desk/credits.json'));
  const testCreditsDoc = JSON.parse(readFileSync(join(ROOT, 'desk/credits.json'), 'utf8'));
  for (const id of diskSoundIds) {
    if (!baseCredits.has(id)) {
      testCreditsDoc.items[id] = { maker: '~premerge-tester', makers: ['~premerge-tester'] };
    }
  }
  const testCreditsPath = join(tmp, 'credits.json');
  writeFileSync(testCreditsPath, JSON.stringify(testCreditsDoc, null, 2));

  const commit = 'a'.repeat(40);
  const catalog = buildAudioCatalog({
    root: ROOT,
    siteDir,
    commit,
    creditsPath: testCreditsPath,
  });
  assert.equal(catalog.schema, 'loopfunder-audio-catalog-v1');
  assert.equal(catalog.counts.sounds, diskSoundIds.length);
  assert.ok(catalog.counts.sounds >= 19);
  assert.equal(catalog.counts.slots, 33);
  assert.equal(catalog.formats.wav?.served, true);
  assert.equal(catalog.formats.manifest_json?.served, true);

  for (const s of catalog.sounds) {
    assert.match(s.files.wav?.url ?? '', /^https:\/\//);
    if (indexedReadySet.has(s.id)) {
      assert.ok(Number.isFinite(s.sample_rate_hz), `${s.id} missing sample_rate_hz`);
      assert.ok(Number.isInteger(s.channels), `${s.id} missing channels`);
      assert.ok(Number.isFinite(s.duration_s), `${s.id} missing duration_s`);
      assert.ok(Number.isFinite(s.peak_db), `${s.id} missing peak_db`);
      assert.ok(Number.isFinite(s.rms_db), `${s.id} missing rms_db`);
      assert.ok(Number.isFinite(s.lufs), `${s.id} missing lufs`);
      assert.equal(s.thumbnail?.media_type, 'image/png');
      assert.equal(s.spectrogram?.media_type, 'image/png');
    }
  }

  const distDir = join(tmp, 'dist');
  const { zipPath, catalog: releaseCatalog } = await buildRelease({
    root: ROOT,
    outDir: distDir,
    commit,
    creditsPath: testCreditsPath,
  });
  assert.equal(releaseCatalog.counts.sounds, diskSoundIds.length);
  const entries = readZipEntries(readFileSync(zipPath));
  const names = new Set(entries.map((e) => e.name));
  const prefix = `sound-bank-audio-${commit.slice(0, 12)}/`;
  for (const req of ['catalog.json', 'CREDITS.txt', 'use.txt', 'LICENSE', 'LICENSE-SOUNDS', 'NOTICE']) {
    assert.ok(names.has(`${prefix}${req}`), `zip missing ${req}`);
  }
  for (const id of SEED_IDS) {
    assert.ok(names.has(`${prefix}seed-audio/${id}.wav`), `zip missing seed-audio/${id}.wav`);
  }
  for (const id of indexedReadySet) {
    assert.ok(names.has(`${prefix}sounds/${id}.json`), `zip missing sounds/${id}.json`);
    assert.ok(names.has(`${prefix}thumbs/${id}.png`), `zip missing thumbs/${id}.png`);
    assert.ok(names.has(`${prefix}thumbs/${id}-spectrogram.png`), `zip missing thumbs/${id}-spectrogram.png`);
  }
});

test('R2-staged sound without local cache fetches verified WAV, computes stats, and generates spectrogram assets', async (t) => {
  const tmp = makeTmp(t);
  for (const dir of ['desk/items', 'sounds', 'seed-audio', 'thumbs']) {
    mkdirSync(join(tmp, dir), { recursive: true });
  }
  for (const f of ['project.json', 'kit.json', 'credits.json', 'audio-stats.json']) {
    writeFileSync(join(tmp, 'desk', f), readFileSync(join(ROOT, 'desk', f)));
  }
  for (const f of readdirSync(join(ROOT, 'desk/items'))) {
    writeFileSync(join(tmp, 'desk/items', f), readFileSync(join(ROOT, 'desk/items', f)));
  }
  for (const f of readdirSync(join(ROOT, 'seed-audio'))) {
    writeFileSync(join(tmp, 'seed-audio', f), readFileSync(join(ROOT, 'seed-audio', f)));
  }
  for (const id of SEED_IDS) {
    writeFileSync(join(tmp, 'sounds', `${id}.json`), readFileSync(join(ROOT, 'sounds', `${id}.json`)));
  }

  // Add a brand-new R2 sound (a028 witness) absent from seed-audio and desk/audio-stats.json.
  generateSeedsAndWitnesses(tmp);
  const manifestText = readFileSync(join(tmp, 'witnesses/a028.json'), 'utf8');
  const wavBuf = readFileSync(join(tmp, 'witnesses/a028.wav'));
  const manifest = JSON.parse(manifestText);
  const digest = manifest.assets[0].sha256;
  writeFileSync(join(tmp, 'sounds/a028.json'), manifestText);

  // Tampered bytes must be rejected by SHA-256 verification.
  const badBuf = Buffer.from(wavBuf);
  badBuf[badBuf.length - 1] ^= 0xff;
  await assert.rejects(
    () => fetchMissingReadyAssets(tmp, { fetchImpl: async () => new Response(badBuf, { status: 200 }) }),
    /sha256 mismatch/,
  );

  // Valid bytes fetched from public_origin pass SHA-256 verification and generate full stats + PNGs.
  const fetchedUrls = [];
  const res = await fetchMissingReadyAssets(tmp, {
    fetchImpl: async (url) => {
      fetchedUrls.push(url);
      return new Response(wavBuf, { status: 200 });
    },
  });
  assert.equal(res.fetched.length, 1);
  assert.equal(res.fetched[0].id, 'a028');
  assert.equal(res.fetched[0].sha256, digest);
  assert.ok(fetchedUrls[0].includes(digest));

  const indexData = buildIndexData(tmp, { local: true });
  const a028 = indexData.sounds.find((s) => s.id === 'a028');
  assert.equal(a028.status, 'ready');
  assert.equal(a028.audio.stats.waveform.length, 64);
  assert.ok(Number.isFinite(a028.audio.stats.lufs));

  const thumbCount = generateThumbs(tmp, indexData);
  assert.ok(thumbCount > 0);
  assert.ok(existsSync(join(tmp, 'thumbs/a028.png')));
  assert.ok(existsSync(join(tmp, 'thumbs/a028-spectrogram.png')));
  assert.ok(existsSync(join(tmp, 'thumbs/a028.svg')));
});
