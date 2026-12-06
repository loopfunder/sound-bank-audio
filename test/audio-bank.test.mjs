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

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const SEED_IDS = ['a001', 'a002', 'a003', 'a005', 'a007', 'a008', 'a011', 'a012', 'a013', 'a014', 'a015'];
const READY_IDS = ['a001', 'a002', 'a003', 'a004', 'a005', 'a006', 'a007', 'a008', 'a009', 'a010', 'a011', 'a012', 'a013', 'a014', 'a015', 'a016', 'a017', 'a031'];

function makeTmp(t) {
  const dir = mkdtempSync(join(ROOT, '.kit-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('sound-bank-audio has 11 solved seeds + 7 R2 contributions (18 ready, 15 open) with real WAVs and thumbnails', (t) => {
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

  // All 18 ready sounds have PNG waveform+spectrogram previews, standalone spectrograms, and SVGs < 20 KB.
  for (const id of READY_IDS) {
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
  assert.equal(index.ready, 18);
  assert.equal(index.open, 15);
  const readySounds = index.sounds.filter((s) => s.status === 'ready');
  assert.deepEqual(readySounds.map((s) => s.id), READY_IDS);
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
  assert.ok(html.includes('<dd id="stat-ready">18</dd>'));
  assert.ok(html.includes('<dd id="stat-open">15</dd>'));
  assert.ok(app.includes("'audio'") || html.includes('<audio'));
  assert.ok(app.includes('-spectrogram.png'));
  assert.equal(app.includes('innerHTML'), false);
  for (const text of [html.replace(/^<!doctype html>/i, ''), words.title, words.summary, useTxt]) {
    assert.doesNotMatch(text, /\b(openai|anthropic|claude|chatgpt|gemini|grok|token|prize|bounty|cash|dollars)\b/i);
    assert.doesNotMatch(text, /\b(waves|fuel|thresholds|partners)\b/i);
    assert.equal(text.includes('!'), false);
  }
});

test('remix catalog and release zip support all 18 flat-slot sounds with verified stats and thumbnails', async (t) => {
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

  const commit = 'a'.repeat(40);
  const catalog = buildAudioCatalog({
    root: ROOT,
    siteDir,
    commit,
    creditsPath: join(ROOT, 'desk/credits.json'),
  });
  assert.equal(catalog.schema, 'loopfunder-audio-catalog-v1');
  assert.equal(catalog.counts.sounds, 18);
  assert.equal(catalog.counts.slots, 33);
  assert.equal(catalog.formats.wav?.served, true);
  assert.equal(catalog.formats.manifest_json?.served, true);

  for (const s of catalog.sounds) {
    assert.match(s.files.wav?.url ?? '', /^https:\/\//);
    assert.ok(Number.isFinite(s.sample_rate_hz), `${s.id} missing sample_rate_hz`);
    assert.ok(Number.isInteger(s.channels), `${s.id} missing channels`);
    assert.ok(Number.isFinite(s.duration_s), `${s.id} missing duration_s`);
    assert.ok(Number.isFinite(s.peak_db), `${s.id} missing peak_db`);
    assert.ok(Number.isFinite(s.rms_db), `${s.id} missing rms_db`);
    assert.ok(Number.isFinite(s.lufs), `${s.id} missing lufs`);
    assert.equal(s.thumbnail?.media_type, 'image/png');
    assert.equal(s.spectrogram?.media_type, 'image/png');
  }

  const distDir = join(tmp, 'dist');
  const { zipPath, catalog: releaseCatalog } = await buildRelease({
    root: ROOT,
    outDir: distDir,
    commit,
    creditsPath: join(ROOT, 'desk/credits.json'),
  });
  assert.equal(releaseCatalog.counts.sounds, 18);
  const entries = readZipEntries(readFileSync(zipPath));
  const names = new Set(entries.map((e) => e.name));
  const prefix = `sound-bank-audio-${commit.slice(0, 12)}/`;
  for (const req of ['catalog.json', 'CREDITS.txt', 'use.txt', 'LICENSE', 'LICENSE-SOUNDS', 'NOTICE']) {
    assert.ok(names.has(`${prefix}${req}`), `zip missing ${req}`);
  }
  for (const id of SEED_IDS) {
    assert.ok(names.has(`${prefix}seed-audio/${id}.wav`), `zip missing seed-audio/${id}.wav`);
  }
  for (const id of READY_IDS) {
    assert.ok(names.has(`${prefix}sounds/${id}.json`), `zip missing sounds/${id}.json`);
    assert.ok(names.has(`${prefix}thumbs/${id}.png`), `zip missing thumbs/${id}.png`);
    assert.ok(names.has(`${prefix}thumbs/${id}-spectrogram.png`), `zip missing thumbs/${id}-spectrogram.png`);
  }
});
