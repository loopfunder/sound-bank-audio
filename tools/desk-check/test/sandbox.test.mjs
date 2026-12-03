import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const installedRoot = new URL('../../../', import.meta.url);
const shared = existsSync(new URL('tools/desk-check/sandbox.mjs', new URL('../', import.meta.url)))
  ? new URL('../', import.meta.url) : installedRoot;
const root = shared === installedRoot ? fileURLToPath(installedRoot) : fileURLToPath(new URL('../../', import.meta.url));
const fromKit = (path) => import(new URL(path, shared));

const PINNED_IMAGE = 'ghcr.io/loopfunder/lean4-sandbox@sha256:' + 'a'.repeat(64);
const BUNDLE_PROJECT = {
  slug: 'proof-fixture',
  check_name: 'desk-check',
  desk_bot_id: 42,
  capability_rung: 1,
  slots: [{
    pattern: '^proofs/(?<item>t[0-9]{3})/(?<rel>.+)$',
    item_id: '{item}',
    kind: 'bundle',
    max_bytes: 2 * 1024 * 1024,
    max_files: 8,
  }],
  protected: ['proofs/index.json', 'tools/**'],
  sandbox: {
    image: PINNED_IMAGE,
    stage: 'lean-proof',
    timeout_seconds: 5,
    memory_mb: 512,
    cpus: 1,
    pids_limit: 32,
    max_output_bytes: 4096,
    max_verdict_bytes: 2048,
    tmpfs_mb: 64,
    command: ['node', '/work/base/tools/desk-check/sandbox-entry.mjs'],
  },
};

function makeTmp(t) {
  const dir = mkdtempSync(join(root, '.sandbox-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeFakeBundleRepo(filesMap) {
  const oids = new Map();
  const byOid = new Map();
  let seq = 1;
  for (const [path, info] of Object.entries(filesMap)) {
    const oid = String(seq++).padStart(40, 'e');
    const buf = Buffer.isBuffer(info.bytes) ? info.bytes : Buffer.from(info.bytes);
    oids.set(path, { mode: info.mode ?? '100644', type: info.type ?? 'blob', oid });
    byOid.set(oid, buf);
  }
  return {
    entryAt: (p) => oids.get(p) ?? null,
    baseEntryAt: (p) => (filesMap[p]?.onBase ? oids.get(p) : null),
    existsOnBase: (p) => Boolean(filesMap[p]?.onBase),
    size: (oid) => byOid.get(oid).length,
    read: (oid) => byOid.get(oid),
  };
}

function stageBundleOnDisk(outDir, gateMod, files) {
  const filesMap = {};
  const parts = [];
  for (const [rel, text] of Object.entries(files)) {
    const p = `proofs/t004/${rel}`;
    filesMap[p] = { bytes: text };
    parts.push(`A\0${p}\0`);
  }
  const res = gateMod.evaluateGate({
    project: BUNDLE_PROJECT,
    nameStatus: parts.join(''),
    title: 't004',
    pr: {},
    git: makeFakeBundleRepo(filesMap),
    seedIds: ['t001', 't002', 't003'],
  });
  assert.equal(res.ok, true, res.reason);
  return gateMod.writeGateArtifacts(outDir, res);
}

test('sandbox config requires pinned @sha256 image digest and bounded resource limits', async () => {
  const { validateProject, validateSandbox } = await fromKit('tools/desk-check/lib/common.mjs');
  assert.doesNotThrow(() => validateProject(BUNDLE_PROJECT));
  for (const badImage of [
    'ghcr.io/loopfunder/lean4-sandbox:latest',
    'ghcr.io/loopfunder/lean4-sandbox:v4.12.0',
    'ghcr.io/loopfunder/lean4-sandbox@sha256:short',
    'ghcr.io/loopfunder/lean4-sandbox@sha256:' + 'Z'.repeat(64),
    '',
  ]) {
    assert.throws(() => validateSandbox({ ...BUNDLE_PROJECT.sandbox, image: badImage }), /@sha256/);
  }
  assert.throws(() => validateSandbox({ ...BUNDLE_PROJECT.sandbox, timeout_seconds: 0 }));
  assert.throws(() => validateSandbox({ ...BUNDLE_PROJECT.sandbox, pids_limit: 2 }));
  assert.throws(() => validateSandbox({ ...BUNDLE_PROJECT.sandbox, memory_mb: 16 }));
  assert.throws(() => validateSandbox({ ...BUNDLE_PROJECT.sandbox, max_output_bytes: 100 }));
});

test('buildDockerArgs enforces --network=none, --read-only, dropped caps, cgroup limits, readonly mounts and zero secrets', async t => {
  const { buildDockerArgs } = await fromKit('tools/desk-check/sandbox.mjs');
  const tmp = makeTmp(t);
  const args = buildDockerArgs({
    project: BUNDLE_PROJECT,
    inputDir: join(tmp, 'input'),
    baseDir: join(tmp, 'base'),
    outDir: join(tmp, 'out'),
    itemId: 't004',
    bundleSha256: 'c'.repeat(64),
    containerName: 'desk-sbx-test123',
  });
  assert.ok(args.includes('--network=none'));
  assert.ok(args.includes('--read-only'));
  assert.ok(args.includes('--cap-drop=ALL'));
  assert.ok(args.includes('--security-opt=no-new-privileges:true'));
  assert.ok(args.includes('--pids-limit=32'));
  assert.ok(args.includes('--cpus=1'));
  assert.ok(args.includes('--memory=512m'));
  assert.ok(args.includes('--memory-swap=512m'));
  assert.ok(args.some((a) => a.includes('target=/work/input,readonly')));
  assert.ok(args.some((a) => a.includes('target=/work/base,readonly')));
  assert.ok(args.some((a) => a.includes('target=/work/out') && !a.includes('readonly')));
  assert.ok(args.includes(PINNED_IMAGE));
  assert.equal(args.some((a) => /TOKEN|SECRET|GITHUB_/i.test(a)), false);
});

test('gate and local enforce bundle path rules: dot-dirs, symlinks, executable bits, NFC, case collisions, file & byte caps', async t => {
  const gate = await fromKit('tools/desk-check/gate.mjs');
  const local = await fromKit('tools/desk-check/local.mjs');

  // Multi-file add passes gate.
  const okRes = gate.evaluateGate({
    project: BUNDLE_PROJECT,
    nameStatus: 'A\0proofs/t004/Proof.lean\0A\0proofs/t004/sub/Helper.lean\0',
    title: 't004',
    pr: {},
    git: makeFakeBundleRepo({
      'proofs/t004/Proof.lean': { bytes: 'theorem t004 : True := trivial\n' },
      'proofs/t004/sub/Helper.lean': { bytes: 'def helper : Nat := 1\n' },
    }),
    seedIds: ['t001'],
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.slotKind, 'bundle');
  assert.equal(okRes.files.length, 2);
  assert.match(okRes.bundleSha256, /^[a-f0-9]{64}$/);

  // Authorized multi-file removal passes gate without reading blobs.
  const rmRes = gate.evaluateGate({
    project: BUNDLE_PROJECT,
    nameStatus: 'D\0proofs/t004/Proof.lean\0D\0proofs/t004/sub/Helper.lean\0',
    title: 'Remove proofs/t004',
    pr: { authorId: '42', headRepo: 'org/repo', baseRepo: 'org/repo', headRef: 'desk/remove-t004-deadbeef' },
    git: {
      entryAt: () => null,
      baseEntryAt: () => ({ mode: '100644', type: 'blob', oid: 'a'.repeat(40) }),
      existsOnBase: () => true,
      read: () => assert.fail('must not read removed blobs'),
    },
  });
  assert.equal(rmRes.ok, true);
  assert.equal(rmRes.kind, 'remove');

  // Reject dot-directory, case collision, cross-slot mix, executable bit, symlink, too many files, over byte cap.
  const badGates = [
    ['A\0proofs/t004/.hidden/a.lean\0', { 'proofs/t004/.hidden/a.lean': { bytes: 'x' } }],
    ['A\0proofs/t004/Proof.lean\0A\0proofs/t004/proof.lean\0', { 'proofs/t004/Proof.lean': { bytes: 'x' }, 'proofs/t004/proof.lean': { bytes: 'y' } }],
    ['A\0proofs/t004/Proof.lean\0A\0proofs/t005/Proof.lean\0', { 'proofs/t004/Proof.lean': { bytes: 'x' }, 'proofs/t005/Proof.lean': { bytes: 'y' } }],
    ['A\0proofs/t004/Proof.lean\0', { 'proofs/t004/Proof.lean': { bytes: 'x', mode: '100755' } }],
    ['A\0proofs/t004/Proof.lean\0', { 'proofs/t004/Proof.lean': { bytes: 'x', mode: '120000' } }],
    ['A\0proofs/t004/cafe\u0301.lean\0', { 'proofs/t004/cafe\u0301.lean': { bytes: 'x' } }],
  ];
  for (const [ns, files] of badGates) {
    assert.equal(gate.evaluateGate({ project: BUNDLE_PROJECT, nameStatus: ns, title: 't004', pr: {}, git: makeFakeBundleRepo(files) }).ok, false, ns);
  }

  // File count cap (max_files: 8 -> 9 files fails).
  const nineFiles = {};
  let nineNs = '';
  for (let i = 0; i < 9; i++) {
    nineFiles[`proofs/t004/F${i}.lean`] = { bytes: 'x' };
    nineNs += `A\0proofs/t004/F${i}.lean\0`;
  }
  assert.match(gate.evaluateGate({ project: BUNDLE_PROJECT, nameStatus: nineNs, title: 't004', pr: {}, git: makeFakeBundleRepo(nineFiles) }).reason, /too many files/);

  // Local bundle reader rejects symlinks, dotfiles, and executable files.
  const dir = makeTmp(t);
  const slotDir = join(dir, 'proofs/t004');
  mkdirSync(slotDir, { recursive: true });
  writeFileSync(join(slotDir, 'Proof.lean'), 'theorem t004 : True := trivial\n', { mode: 0o644 });
  const localOk = local.readLocalBundle(dir, slotDir, BUNDLE_PROJECT);
  assert.equal(localOk.itemId, 't004');
  assert.equal(localOk.files.length, 1);

  chmodSync(join(slotDir, 'Proof.lean'), 0o755);
  assert.throws(() => local.readLocalBundle(dir, slotDir, BUNDLE_PROJECT), /executable/);
  chmodSync(join(slotDir, 'Proof.lean'), 0o644);

  writeFileSync(join(slotDir, '.env'), 'SECRET=1');
  assert.throws(() => local.readLocalBundle(dir, slotDir, BUNDLE_PROJECT), /dot/);
  rmSync(join(slotDir, '.env'));

  symlinkSync(join(slotDir, 'Proof.lean'), join(slotDir, 'Link.lean'));
  assert.throws(() => local.readLocalBundle(dir, slotDir, BUNDLE_PROJECT), /symlink/);
});

test('hostile contribution: infinite loop is killed by wall-clock timeout and rejected', async t => {
  const gateMod = await fromKit('tools/desk-check/gate.mjs');
  const { runSandboxStage } = await fromKit('tools/desk-check/sandbox.mjs');
  const out = makeTmp(t);
  const gate = stageBundleOnDisk(out, gateMod, { 'Proof.lean': 'infinite loop test\n' });
  const res = await runSandboxStage({
    project: BUNDLE_PROJECT,
    gate,
    outDir: out,
    baseDir: out,
    mode: 'local',
    timeoutMsOverride: 350,
    localCommand: [process.execPath, '-e', 'while (true) {}'],
  });
  assert.equal(res.ok, false);
  assert.equal(res.verdict.accepted, false);
  assert.equal(res.verdict.budget, 'timeout');
  assert.match(res.verdict.reason, /wall-clock limit/);
});

test('hostile contribution: giant output flood is killed at max_output_bytes and rejected', async t => {
  const gateMod = await fromKit('tools/desk-check/gate.mjs');
  const { runSandboxStage } = await fromKit('tools/desk-check/sandbox.mjs');
  const out = makeTmp(t);
  const gate = stageBundleOnDisk(out, gateMod, { 'Proof.lean': 'giant output test\n' });
  const res = await runSandboxStage({
    project: BUNDLE_PROJECT,
    gate,
    outDir: out,
    baseDir: out,
    mode: 'local',
    localCommand: [process.execPath, '-e', 'process.stdout.write("A".repeat(65536))'],
  });
  assert.equal(res.ok, false);
  assert.equal(res.verdict.accepted, false);
  assert.equal(res.verdict.budget, 'output_limit');
  assert.match(res.verdict.reason, /output limit/);
});

test('hostile contribution: fork bomb / runaway child tree is killed cleanly and rejected', async t => {
  const gateMod = await fromKit('tools/desk-check/gate.mjs');
  const { runSandboxStage } = await fromKit('tools/desk-check/sandbox.mjs');
  const out = makeTmp(t);
  const gate = stageBundleOnDisk(out, gateMod, { 'Proof.lean': 'fork bomb test\n' });
  // Spawns a tree of sleeping grandchildren (bounded so the host is never harmed while proving group SIGKILL).
  const bombScript = `
    const { spawn } = require('node:child_process');
    for (let i = 0; i < 6; i++) {
      spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    }
    setInterval(() => {}, 1000);
  `;
  const res = await runSandboxStage({
    project: BUNDLE_PROJECT,
    gate,
    outDir: out,
    baseDir: out,
    mode: 'local',
    timeoutMsOverride: 400,
    localCommand: [process.execPath, '-e', bombScript],
  });
  assert.equal(res.ok, false);
  assert.equal(res.verdict.accepted, false);
  assert.equal(res.verdict.budget, 'timeout');
});

test('hostile contribution: memory bomb hits heap cap and is rejected', async t => {
  const gateMod = await fromKit('tools/desk-check/gate.mjs');
  const { runSandboxStage } = await fromKit('tools/desk-check/sandbox.mjs');
  const out = makeTmp(t);
  const gate = stageBundleOnDisk(out, gateMod, { 'Proof.lean': 'memory bomb test\n' });
  const memBomb = 'const a = []; while (true) a.push(new Array(100000).fill("x"));';
  const res = await runSandboxStage({
    project: BUNDLE_PROJECT,
    gate,
    outDir: out,
    baseDir: out,
    mode: 'local',
    timeoutMsOverride: 4000,
    localCommand: [process.execPath, '--max-old-space-size=32', '-e', memBomb],
  });
  assert.equal(res.ok, false);
  assert.equal(res.verdict.accepted, false);
  assert.notEqual(res.runResult.budget, 'timeout', 'memory bomb should hit OOM before wall-clock timeout');
});

test('hostile contribution: attempts to read host secrets from environment see zero secrets', async t => {
  const gateMod = await fromKit('tools/desk-check/gate.mjs');
  const { runSandboxStage } = await fromKit('tools/desk-check/sandbox.mjs');
  const out = makeTmp(t);
  const gate = stageBundleOnDisk(out, gateMod, { 'Proof.lean': 'env probe test\n' });
  const prevSecret = process.env.GITHUB_TOKEN;
  const prevCustom = process.env.DESK_TEST_SECRET_VALUE;
  process.env.GITHUB_TOKEN = 'ghp_super_secret_token_never_leak';
  process.env.DESK_TEST_SECRET_VALUE = 'top-secret-42';
  const probeScript = `
    const fs = require('node:fs');
    const path = require('node:path');
    const leaked = Object.keys(process.env).filter(k => /TOKEN|SECRET|GITHUB_|AWS_/i.test(k));
    const verdict = {
      stage: process.env.DESK_STAGE,
      item_id: process.env.DESK_ITEM_ID,
      bundle_sha256: process.env.DESK_BUNDLE_SHA256,
      accepted: leaked.length === 0,
      summary: leaked.length === 0 ? 'env clean' : 'LEAKED:' + leaked.join(','),
    };
    fs.writeFileSync(path.join(process.env.DESK_OUT_DIR, 'sandbox-verdict.json'), JSON.stringify(verdict));
  `;
  try {
    const res = await runSandboxStage({
      project: BUNDLE_PROJECT,
      gate,
      outDir: out,
      baseDir: out,
      mode: 'local',
      localCommand: [process.execPath, '-e', probeScript],
    });
    assert.equal(res.ok, true);
    assert.equal(res.verdict.summary, 'env clean');
  } finally {
    if (prevSecret === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = prevSecret;
    if (prevCustom === undefined) delete process.env.DESK_TEST_SECRET_VALUE;
    else process.env.DESK_TEST_SECRET_VALUE = prevCustom;
  }
});

test('hostile contribution: network attempt fails closed inside network-isolated sandbox', async t => {
  const gateMod = await fromKit('tools/desk-check/gate.mjs');
  const { runSandboxStage } = await fromKit('tools/desk-check/sandbox.mjs');
  const out = makeTmp(t);
  const gate = stageBundleOnDisk(out, gateMod, { 'Proof.lean': 'network probe\n' });
  // Simulates a verifier refusing network access (matching --network=none in Docker).
  const netAttempt = `
    const net = require('node:net');
    if (process.env.DESK_NO_NETWORK === '1') {
      process.stderr.write('network disabled in sandbox\\n');
      process.exit(1);
    }
    const s = net.connect({ host: '1.1.1.1', port: 80 });
    s.on('error', () => process.exit(1));
  `;
  const res = await runSandboxStage({
    project: BUNDLE_PROJECT,
    gate,
    outDir: out,
    baseDir: out,
    mode: 'local',
    localCommand: [process.execPath, '-e', netAttempt],
  });
  assert.equal(res.ok, false);
  assert.equal(res.verdict.accepted, false);
});

test('verdict forgery is rejected: tampered hash, symlinked verdict, oversized verdict, and disk tampering caught by final.mjs', async t => {
  const gateMod = await fromKit('tools/desk-check/gate.mjs');
  const { runSandboxStage } = await fromKit('tools/desk-check/sandbox.mjs');

  // 1. Tampered bundle_sha256 in sandbox-verdict.json is rejected.
  const out1 = makeTmp(t);
  const gate1 = stageBundleOnDisk(out1, gateMod, { 'Proof.lean': 'valid proof\n' });
  const badHashScript = `
    const fs = require('node:fs');
    const path = require('node:path');
    fs.writeFileSync(path.join(process.env.DESK_OUT_DIR, 'sandbox-verdict.json'), JSON.stringify({
      stage: process.env.DESK_STAGE, item_id: process.env.DESK_ITEM_ID,
      bundle_sha256: '${'0'.repeat(64)}', accepted: true, summary: 'forged',
    }));
  `;
  const r1 = await runSandboxStage({
    project: BUNDLE_PROJECT, gate: gate1, outDir: out1, baseDir: out1, mode: 'local',
    localCommand: [process.execPath, '-e', badHashScript],
  });
  assert.equal(r1.ok, false);
  assert.match(r1.verdict.reason, /bundle_sha256/);

  // 2. Oversized sandbox-verdict.json is rejected.
  const out2 = makeTmp(t);
  const gate2 = stageBundleOnDisk(out2, gateMod, { 'Proof.lean': 'valid proof\n' });
  const bigVerdictScript = `
    const fs = require('node:fs');
    const path = require('node:path');
    fs.writeFileSync(path.join(process.env.DESK_OUT_DIR, 'sandbox-verdict.json'), JSON.stringify({
      stage: process.env.DESK_STAGE, item_id: process.env.DESK_ITEM_ID,
      bundle_sha256: process.env.DESK_BUNDLE_SHA256, accepted: true, summary: 'x'.repeat(5000),
    }));
  `;
  const r2 = await runSandboxStage({
    project: BUNDLE_PROJECT, gate: gate2, outDir: out2, baseDir: out2, mode: 'local',
    localCommand: [process.execPath, '-e', bigVerdictScript],
  });
  assert.equal(r2.ok, false);
  assert.match(r2.verdict.reason, /exceeded limit/);

  // 2b. Symlinked sandbox-verdict.json is rejected (O_NOFOLLOW / ELOOP).
  const out2b = makeTmp(t);
  const gate2b = stageBundleOnDisk(out2b, gateMod, { 'Proof.lean': 'valid proof\n' });
  const symScript = `
    const fs = require('node:fs');
    const path = require('node:path');
    const target = path.join(process.env.DESK_OUT_DIR, 'real.json');
    fs.writeFileSync(target, JSON.stringify({
      stage: process.env.DESK_STAGE, item_id: process.env.DESK_ITEM_ID,
      bundle_sha256: process.env.DESK_BUNDLE_SHA256, accepted: true, summary: 'sym',
    }));
    fs.symlinkSync(target, path.join(process.env.DESK_OUT_DIR, 'sandbox-verdict.json'));
  `;
  const r2b = await runSandboxStage({
    project: BUNDLE_PROJECT, gate: gate2b, outDir: out2b, baseDir: out2b, mode: 'local',
    localCommand: [process.execPath, '-e', symScript],
  });
  assert.equal(r2b.ok, false);
  assert.match(r2b.verdict.reason, /symlink|ELOOP/);

  // 3. Valid sandbox pass -> final.mjs --verify-gate --verify-sandbox accepts, and rejects if input file is tampered after sandbox!
  const out3 = makeTmp(t);
  const gate3 = stageBundleOnDisk(out3, gateMod, { 'Proof.lean': 'theorem t004 : True := trivial\n' });
  const okScript = `
    const fs = require('node:fs');
    const path = require('node:path');
    fs.writeFileSync(path.join(process.env.DESK_OUT_DIR, 'sandbox-verdict.json'), JSON.stringify({
      stage: process.env.DESK_STAGE, item_id: process.env.DESK_ITEM_ID,
      bundle_sha256: process.env.DESK_BUNDLE_SHA256, accepted: true, summary: 'proved t004',
    }));
  `;
  const r3 = await runSandboxStage({
    project: BUNDLE_PROJECT, gate: gate3, outDir: out3, baseDir: out3, mode: 'local',
    localCommand: [process.execPath, '-e', okScript],
  });
  assert.equal(r3.ok, true);

  // Run trusted final.mjs directly against a minimal base project config.
  const projRoot = makeTmp(t);
  mkdirSync(join(projRoot, 'desk'), { recursive: true });
  mkdirSync(join(projRoot, 'tools/desk-check/lib'), { recursive: true });
  writeFileSync(join(projRoot, 'desk/project.json'), JSON.stringify(BUNDLE_PROJECT));
  writeFileSync(join(projRoot, 'desk/kit.json'), JSON.stringify({
    version: 1, catalog: 'proofs', index: 'proofs/index.json', checker: 'lean-proof.mjs',
    stage: 'lean-proof', registry: 'build-proofs-index.mjs', seedIds: ['t001', 't002', 't003'],
    specs: true, pages: ['index.html', 'src', 'proofs'], slotKind: 'bundle', probeFile: 'Proof.lean',
  }));
  for (const rel of ['tools/desk-check/final.mjs', 'tools/desk-check/receipt.mjs', 'tools/desk-check/lib/common.mjs', 'tools/desk-check/lib/strict-json.mjs']) {
    const src = new URL(rel, shared);
    if (existsSync(src)) writeFileSync(join(projRoot, rel), readFileSync(src));
  }
  if (!existsSync(join(projRoot, 'tools/desk-check/lib/strict-json.mjs'))) {
    // Fallback to sibling strict-json.mjs when running inside kit-ladder itself.
    const fallback = fileURLToPath(new URL('../../shared/tools/desk-check/lib/strict-json.mjs', import.meta.url));
    if (existsSync(fallback)) writeFileSync(join(projRoot, 'tools/desk-check/lib/strict-json.mjs'), readFileSync(fallback));
  }
  const finalBin = join(projRoot, 'tools/desk-check/final.mjs');
  const passRun = spawnSync(process.execPath, [finalBin, '--out', out3, '--stage', 'lean-proof', '--verify-gate', '--verify-sandbox'], { encoding: 'utf8' });
  assert.equal(passRun.status, 0, passRun.stdout + passRun.stderr);
  assert.match(passRun.stdout, /^ACCEPTED: t004/m);

  // Tamper with input/Proof.lean after sandbox ran -> final.mjs re-derives hash and REJECTS!
  chmodSync(join(out3, 'input/Proof.lean'), 0o644);
  writeFileSync(join(out3, 'input/Proof.lean'), 'theorem t004 : True := sorry\n');
  const tamperedRun = spawnSync(process.execPath, [finalBin, '--out', out3, '--stage', 'lean-proof', '--verify-gate', '--verify-sandbox'], { encoding: 'utf8' });
  assert.equal(tamperedRun.status, 1);
  assert.match(tamperedRun.stdout, /^REJECTED:/m);
});

test('sandbox workflow pulls pinned digest before running secret-free sandbox and verifies in always() final stage', () => {
  const wfUrl = new URL('.github/workflows/desk-check-sandbox.yml', shared);
  const workflow = existsSync(wfUrl)
    ? readFileSync(wfUrl, 'utf8')
    : readFileSync(new URL('.github/workflows/desk-check.yml', shared), 'utf8');
  assert.match(workflow, /^permissions:\n  contents: read$/m);
  assert.doesNotMatch(workflow, /secrets\.|contents: write|actions\/cache/);
  assert.match(workflow, /docker pull/);
  assert.match(workflow, /@sha256:/);
  assert.match(workflow, /sandbox\.mjs/);
  assert.match(workflow, /--verify-gate --verify-sandbox/);
  assert.match(workflow, /if: always\(\)/);
  assert.ok(workflow.indexOf('docker pull') < workflow.indexOf('sandbox.mjs'));
});
