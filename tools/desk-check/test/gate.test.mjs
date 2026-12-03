import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const installedRoot = new URL('../../../', import.meta.url);
const shared = existsSync(new URL('tools/desk-check/gate.mjs', new URL('../', import.meta.url)))
  ? new URL('../', import.meta.url) : installedRoot;
const root = shared === installedRoot ? fileURLToPath(installedRoot) : fileURLToPath(new URL('../../', import.meta.url));
const fromKit = (path) => import(new URL(path, shared));
const source = (path) => readFileSync(new URL(path, shared), 'utf8');
const project = {
  slug: 'fixture', check_name: 'desk-check', desk_bot_id: 42,
  slots: [{ pattern: '^items/(?<item>[a-z0-9-]+)\\.json$', item_id: '{item}', max_bytes: 100 }],
  protected: ['items/index.json'],
};
const config = { catalog: 'items', index: 'items/index.json', stage: 'entry', seedIds: ['a001'] };
const bytes = Buffer.from('{}');
const tree = { mode: '100644', type: 'blob', oid: 'a'.repeat(40) };
const repo = {
  entryAt: () => tree, existsOnBase: () => false, size: () => bytes.length, read: () => bytes,
};
const add = { project, nameStatus: 'A\0items/a002.json\0', title: 'a002', pr: {}, git: repo };
function fixture(t) {
  const dir = mkdtempSync(join(root, '.kit-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'items'));
  return dir;
}

test('gate accepts a legal add and rejects oversized bytes before parsing or tree lookup', async t => {
  const { evaluateGate, readChangeList } = await fromKit('tools/desk-check/gate.mjs');
  assert.equal(evaluateGate(add).ok, true);
  const file = join(fixture(t), 'changes');
  writeFileSync(file, Buffer.alloc(203));
  assert.equal(readChangeList(file).length, 203);
  writeFileSync(file, Buffer.alloc(204));
  assert.throws(() => readChangeList(file), /change list too large/);
  assert.match(evaluateGate({ ...add, nameStatus: Buffer.alloc(204),
    git: { entryAt: () => assert.fail('must not inspect tree') },
  }).reason, /change list too large/);
  assert.equal(evaluateGate({ ...add, nameStatus: 'A\0items/a002.json\n\0' }).ok, false);
});

test('merge identity requires the exact event commit and exactly two ordered parents', async () => {
  const { verifyMerge } = await fromKit('tools/desk-check/gate.mjs');
  const [base, head, merge] = ['a', 'b', 'c'].map(letter => letter.repeat(40));
  const snapshot = { commit: merge, parents: [base, head] };
  const event = { base, head, merge };
  assert.doesNotThrow(() => verifyMerge(snapshot, event));
  for (const bad of [
    { ...snapshot, parents: [base] }, { ...snapshot, parents: [head, base] },
    { ...snapshot, parents: [base, head, merge] }, { ...snapshot, commit: head },
  ]) assert.throws(() => verifyMerge(bad, event), /merge/);
});

test('removal requires desk identity, same repo, exact slot branch and one deletion', async () => {
  const { evaluateGate } = await fromKit('tools/desk-check/gate.mjs');
  const pr = { authorId: '42', headRepo: 'org/repo', baseRepo: 'org/repo', headRef: 'desk/remove-a002-deadbeef' };
  const removal = { ...add, pr, nameStatus: 'D\0items/a002.json\0',
    git: { entryAt: () => null, existsOnBase: () => true, baseEntryAt: () => tree, read: () => assert.fail('must not read removed blob') },
  };
  assert.equal(evaluateGate(removal).kind, 'remove');
  for (const headRef of ['desk/remove-a002', 'desk/remove-a002-deadbeef-more', 'desk/remove-a003-deadbeef']) {
    assert.equal(evaluateGate({ ...removal, pr: { ...pr, headRef } }).ok, false);
  }
  for (const facts of [{ authorId: '43' }, { headRepo: 'other/repo' }]) {
    assert.equal(evaluateGate({ ...removal, pr: { ...pr, ...facts } }).ok, false);
  }
  assert.equal(evaluateGate({ ...removal, nameStatus: removal.nameStatus + 'A\0items/a003.json\0' }).ok, false);
});

test('final requires an explicit checker stage and a typed accepted verdict', async () => {
  const { requireAccepted } = await fromKit('tools/desk-check/final.mjs');
  const accepted = { stage: 'entry', accepted: true, item_id: 'a002' };
  assert.equal(requireAccepted(accepted, 'entry'), 'a002');
  for (const [verdict, stage] of [
    [{ accepted: true, item_id: 'a002' }, undefined], [accepted, 'other'], [accepted, ''],
    [{ ...accepted, accepted: 'true' }, 'entry'], [{ ...accepted, item_id: undefined }, 'entry'],
    [{ ...accepted, stage: 'gate' }, 'gate'], [null, 'entry'],
  ]) assert.throws(() => requireAccepted(verdict, stage));
});

test('gate and local reject executable, symlink and gitlink or submodule modes', async t => {
  const { evaluateGate } = await fromKit('tools/desk-check/gate.mjs');
  const { readLocalSlot } = await fromKit('tools/desk-check/local.mjs');
  for (const [mode, type] of [['100755', 'blob'], ['120000', 'blob'], ['160000', 'commit']]) {
    assert.equal(evaluateGate({ ...add, git: { ...repo, entryAt: () => ({ ...tree, mode, type }) } }).ok, false);
  }
  const dir = fixture(t);
  const file = join(dir, 'items/a002.json');
  writeFileSync(file, bytes, { mode: 0o644 });
  assert.equal(readLocalSlot(dir, file, project).text, '{}');
  chmodSync(file, 0o655);
  assert.throws(() => readLocalSlot(dir, file, project), /executable/);
  rmSync(file);
  symlinkSync(join(dir, 'target'), file);
  assert.throws(() => readLocalSlot(dir, file, project), /symlink/);
  rmSync(file);
  mkdirSync(file);
  assert.throws(() => readLocalSlot(dir, file, project), /regular/);
  rmSync(file, { recursive: true });
  writeFileSync(file, bytes);
  writeFileSync(join(dir, 'items/.git'), 'gitdir: fake');
  assert.throws(() => readLocalSlot(dir, file, project), /submodule/);
});

test('a deleted seed stays reserved for additions, including against an empty base', async () => {
  const { evaluateGate } = await fromKit('tools/desk-check/gate.mjs');
  assert.match(evaluateGate({ ...add, nameStatus: 'A\0items/a001.json\0', title: 'a001',
    seedIds: config.seedIds }).reason, /seed.*reserved/);
});

test('registry checks all published slots with the project copy rule before writing', async t => {
  const { buildRegistry } = await fromKit('tools/registry/registry.mjs');
  const dir = fixture(t);
  const catalog = join(dir, 'items');
  const content = ['Echo', 'ECHO', 'unique'];
  for (const [i, title] of content.entries()) writeFileSync(join(catalog, 'a00' + (i + 1) + '.json'), JSON.stringify({ title }));
  const index = join(dir, config.index);
  writeFileSync(index, 'original index');
  const check = ({ text, file, itemId }) => {
    const key = JSON.parse(text).title.toLowerCase();
    const peer = content.findIndex((title, i) => i !== Number(itemId.at(-1)) - 1 && title.toLowerCase() === key);
    assert.equal(readFileSync(file, 'utf8'), text);
    return { accepted: peer === -1, stage: 'entry', item_id: itemId, reason: 'copy collision' };
  };
  const build = () => writeFileSync(index, 'new index');
  await assert.rejects(buildRegistry({ root: dir, project, config, check, build }), /a001.*copy collision/);
  assert.equal(readFileSync(index, 'utf8'), 'original index');
  content[1] = 'Other';
  writeFileSync(join(catalog, 'a002.json'), JSON.stringify({ title: content[1] }));
  await buildRegistry({ root: dir, project, config, check, build });
  assert.equal(readFileSync(index, 'utf8'), 'new index');
});

test('workflow uses the trusted base and passes all event identities before judging', () => {
  const workflow = source('.github/workflows/desk-check.yml');
  assert.match(workflow, /\bpull_request:/);
  assert.doesNotMatch(workflow, /\bpull_request_target:/);
  assert.match(workflow, /ref: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
  assert.match(workflow, /--base .*--head .*--merge/);
  assert.match(workflow, /--filter=blob:limit=/);
  assert.match(workflow, /GIT_NO_LAZY_FETCH/);
  assert.match(workflow, /if: always\(\)/);
  assert.match(source('.github/workflows/main.yml'), /node tools\/registry\//);
});

test('the shared stylesheet gives long titles and their layout containers a wrap opportunity', () => {
  assert.match(source('src/desk-kit.css'), /overflow-wrap:\s*anywhere/);
  assert.match(source('src/desk-kit.css'), /min-inline-size:\s*0/);
});

test('receipt ties immutable data to the slot before the project checker runs', async t => {
  const { verifyReceipt } = await fromKit('tools/desk-check/receipt.mjs');
  const out = fixture(t);
  const gate = { kind: 'add', item_id: 'a002', path: 'items/a002.json', file: 'submission.json', bytes: 2,
    sha256: '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a' };
  const file = join(out, gate.file);
  writeFileSync(file, '{}');
  assert.equal(verifyReceipt({ out, project, gate }), 'a002');
  writeFileSync(file, '[]');
  assert.throws(() => verifyReceipt({ out, project, gate }), /digest/);
  assert.throws(() => verifyReceipt({ out, project, gate: { ...gate, file: '../submission.json' } }), /receipt/);
  assert.equal(verifyReceipt({ out, project, gate: { kind: 'remove', item_id: 'a002', path: 'items/a002.json' } }), 'a002');
});

test('repository plumbing caps the diff stream and forbids lazy fetches', async () => {
  const { gitLookup } = await fromKit('tools/desk-check/gate.mjs');
  const run = (program, args, options) => {
    assert.equal(program, 'git');
    assert.deepEqual(args.slice(-3), ['HEAD^1', 'HEAD', '--']);
    assert.ok(args.includes('--no-renames'));
    assert.equal(options.maxBuffer, 203);
    assert.equal(options.env.GIT_NO_LAZY_FETCH, '1');
    assert.equal(options.env.GIT_ALLOW_PROTOCOL, '');
    return Buffer.alloc(204);
  };
  assert.throws(() => gitLookup('fixture', run).changeList(), /change list too large/);
});

test('registry credit only recognizes the configured desk account and the latest addition', async () => {
  const { credit, parseLog } = await fromKit('tools/registry/history.mjs');
  const record = parseLog('42+loopfunder-desk[bot]@users.noreply.github.com\0desk\0Title\n\nBuilder: ~Ada\x1e\nolder\0Old\0Prior');
  assert.equal(credit(record, 42), '~ada');
  assert.equal(credit({ ...record, name: 'desk' }, 43), 'desk');
  assert.equal(credit({ ...record, email: '123+alice@users.noreply.github.com' }, 42), 'alice');
});

test('registry refuses an index symlink before invoking its writer', async t => {
  const { buildRegistry } = await fromKit('tools/registry/registry.mjs');
  const dir = fixture(t);
  const target = join(dir, 'outside.json');
  writeFileSync(target, 'protected');
  symlinkSync(target, join(dir, config.index));
  await assert.rejects(buildRegistry({ root: dir, project, config,
    check: () => assert.fail('must not check'), build: () => assert.fail('must not write') }), /index must be a regular file/);
  assert.equal(readFileSync(target, 'utf8'), 'protected');
});

test('shared diagnostics strip bidi controls and render checker prose as literal text', async t => {
  const { safeText } = await fromKit('tools/desk-check/lib/common.mjs');
  assert.equal(safeText('before\u202eafter'), 'before after');
  const workflow = source('.github/workflows/desk-check.yml');
  assert.ok(workflow.indexOf('unset GITHUB_STEP_SUMMARY') < workflow.indexOf('--gate "$RUNNER_TEMP/scratch/gate.json"'));
  assert.ok(workflow.includes('unset GITHUB_STEP_SUMMARY'));

  const out = fixture(t);
  const file = join(out, 'summary.md');
  writeFileSync(join(out, 'verdict.json'), JSON.stringify({ stage: 'entry', accepted: false, reason: '[link](target)' }));
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('tools/desk-check/final.mjs', shared)),
    '--out', out, '--stage', 'entry'], {
    env: { ...process.env, GITHUB_STEP_SUMMARY: file },
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(readFileSync(file, 'utf8'), /^    \[link\]\(target\)$/m);
});
