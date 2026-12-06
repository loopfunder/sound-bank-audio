// Build the release bundle: dist/<slug>-<commit12>.zip
//
//   node tools/remix/build-release.mjs            build catalogue & release zip for the project kind
//   node tools/remix/build-release.mjs --usdz     also USDZ for 3D glTF kits (needs Blender 5.3+ or --blender)
//
// The zip holds one folder with catalog.json, use.txt, the licence files, CREDITS.txt and
// the built piece directories (<catalog>/<id>/...). Entries are sorted and carry a fixed
// date, so the same commit gives the same zip (USDZ bytes depend on the Blender build).
// Maker credit comes from desk/credits.json (the Desk credit ledger), never git author history.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';
import {
  assertCleanMaker, assertCreditMatchesMaker, CATALOG_DIR, COMPANION_FILES, gitCommit, GLTF_FILE, isMainModule,
  LICENCE, META_FILE, PIECE_ID, PROJECT, PROJECT_SLUG, PROJECT_TITLE,
} from './lib.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DOS_DATE_1980_01_01 = (0 << 9) | (1 << 5) | 1;
const DEFAULT_CREDIT_LINE = 'Credit attribution follows each entry in catalog.json.';

function catalogItems(catalog) {
  return catalog.pieces ?? catalog.poses ?? catalog.records ?? catalog.shots ?? catalog.sounds ?? [];
}

export function creditsText(catalog, creditLine = DEFAULT_CREDIT_LINE) {
  const lines = [
    `${PROJECT_TITLE}: credits`,
    `Built from commit ${catalog.commit}`,
    '',
    ...LICENCE.credits_intro,
    '',
    `  ${creditLine}`,
    '',
    'Entries and their makers (verified against the Desk credit ledger):',
    '',
  ];
  for (const p of catalogItems(catalog)) {
    assertCleanMaker(p.maker, { verifiedDeskMaker: true, context: p.id });
    assertCreditMatchesMaker({ maker: p.maker, credit: p.credit, context: p.id });
    lines.push(`  ${p.id}  ${p.title}  by ${p.maker}  (${p.licence})`);
  }
  lines.push('', `The code in the repository is ${LICENCE.code} (see LICENSE).`, `Repository: ${catalog.links.repo}`, '');
  return lines.join('\n');
}

function walk(dir, prefix = '') {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const abs = join(dir, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    if (statSync(abs).isDirectory()) out.push(...walk(abs, rel));
    else out.push(rel);
  }
  return out;
}

function copyTree(srcDir, dstDir) {
  if (!existsSync(srcDir)) return;
  mkdirSync(dstDir, { recursive: true });
  for (const name of readdirSync(srcDir).sort()) {
    const src = join(srcDir, name);
    const dst = join(dstDir, name);
    if (statSync(src).isDirectory()) copyTree(src, dst);
    else copyFileSync(src, dst);
  }
}

export function writeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const packed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(DOS_DATE_1980_01_01, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(DOS_DATE_1980_01_01, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, packed);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + packed.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

export function readZipEntries(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('no end of central directory');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central directory entry');
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localAt = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const dataAt = localAt + 30 + buf.readUInt16LE(localAt + 26) + buf.readUInt16LE(localAt + 28);
    const raw = buf.subarray(dataAt, dataAt + csize);
    const data = method === 8 ? inflateRawSync(raw) : Buffer.from(raw);
    if (crc32(data) !== crc) throw new Error(`crc mismatch in ${name}`);
    entries.push({ name, data });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function stageMatchingThumbnails(root, stage, ids) {
  const thumbDir = join(root, 'thumbs');
  if (!existsSync(thumbDir)) return;
  const idSet = new Set(ids);
  for (const name of readdirSync(thumbDir).sort()) {
    const rawStem = name.replace(/\.[a-z0-9]+$/i, '');
    const stem = rawStem.replace(/-(?:spectrogram|spec)$/i, '');
    if (idSet.has(rawStem) || idSet.has(stem) || PIECE_ID.test(rawStem) || PIECE_ID.test(stem)) {
      mkdirSync(join(stage, 'thumbs'), { recursive: true });
      copyFileSync(join(thumbDir, name), join(stage, 'thumbs', name));
    }
  }
}

export async function buildRelease({
  root = ROOT,
  index: rawIndex = null,
  outDir,
  commit,
  usdz = false,
  blender = 'blender',
  verify = false,
  creditsPath = null,
  log = () => {},
}) {
  const kind = PROJECT.kind ?? 'gltf-bundle';
  const name = `${PROJECT_SLUG}-${commit.slice(0, 12)}`;
  const stage = join(outDir, name);
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });

  let catalog;
  let text;
  let creditLine = LICENCE.credit_line ?? DEFAULT_CREDIT_LINE;

  if (kind === 'pose-set') {
    const { buildPoseCatalog, poseCatalogText, poseIds } = await import('./build-pose-catalog.mjs');
    const ids = poseIds(root);
    for (const id of ids) copyTree(join(root, CATALOG_DIR, id), join(stage, CATALOG_DIR, id));
    if (existsSync(join(root, 'rig'))) copyTree(join(root, 'rig'), join(stage, 'rig'));
    const rigSpecRel = PROJECT.rig_spec ?? 'tools/rig/rig-spec.json';
    if (existsSync(join(root, rigSpecRel))) {
      mkdirSync(dirname(join(stage, rigSpecRel)), { recursive: true });
      copyFileSync(join(root, rigSpecRel), join(stage, rigSpecRel));
    }
    stageMatchingThumbnails(root, stage, ids);
    catalog = buildPoseCatalog({ root, siteDir: stage, commit, baseUrl: `${name}/`, creditsPath });
    text = poseCatalogText(catalog);
  } else if (kind === 'data-atlas') {
    const { buildDataCatalog, dataCatalogText, discoverRecords } = await import('./build-data-catalog.mjs');
    const records = discoverRecords(root);
    for (const rec of records) {
      const src = join(root, rec.rel);
      const dst = join(stage, rec.rel);
      mkdirSync(dirname(dst), { recursive: true });
      copyFileSync(src, dst);
    }
    if (existsSync(join(root, 'datapackage.json'))) {
      copyFileSync(join(root, 'datapackage.json'), join(stage, 'datapackage.json'));
    }
    stageMatchingThumbnails(root, stage, records.map((r) => r.id));
    catalog = buildDataCatalog({ root, siteDir: stage, commit, baseUrl: `${name}/`, creditsPath });
    text = dataCatalogText(catalog);
  } else if (kind === 'cycles-film') {
    const { buildFilmCatalog, filmCatalogText, shotIds } = await import('./build-film-catalog.mjs');
    const ids = shotIds(root);
    for (const id of ids) copyTree(join(root, CATALOG_DIR, id), join(stage, CATALOG_DIR, id));
    stageMatchingThumbnails(root, stage, ids);
    catalog = buildFilmCatalog({ root, siteDir: stage, commit, baseUrl: `${name}/`, creditsPath });
    text = filmCatalogText(catalog);
  } else if (kind === 'audio-bank') {
    const { audioCatalogText, buildAudioCatalog, soundIds } = await import('./build-audio-catalog.mjs');
    const ids = soundIds(root);
    for (const id of ids) {
      const slotDir = join(root, CATALOG_DIR, id);
      const flatJson = join(root, CATALOG_DIR, `${id}.json`);
      if (existsSync(slotDir) && statSync(slotDir).isDirectory()) {
        copyTree(slotDir, join(stage, CATALOG_DIR, id));
      } else if (existsSync(flatJson) && statSync(flatJson).isFile()) {
        mkdirSync(join(stage, CATALOG_DIR), { recursive: true });
        copyFileSync(flatJson, join(stage, CATALOG_DIR, `${id}.json`));
      }
      for (const ext of ['wav', 'ogg', 'flac']) {
        const seedSrc = join(root, 'seed-audio', `${id}.${ext}`);
        if (existsSync(seedSrc)) {
          mkdirSync(join(stage, 'seed-audio'), { recursive: true });
          copyFileSync(seedSrc, join(stage, 'seed-audio', `${id}.${ext}`));
        }
        const flatAudioSrc = join(root, CATALOG_DIR, `${id}.${ext}`);
        if (existsSync(flatAudioSrc)) {
          mkdirSync(join(stage, CATALOG_DIR), { recursive: true });
          copyFileSync(flatAudioSrc, join(stage, CATALOG_DIR, `${id}.${ext}`));
        }
      }
    }
    stageMatchingThumbnails(root, stage, ids);
    catalog = buildAudioCatalog({ root, siteDir: stage, commit, baseUrl: `${name}/`, creditsPath });
    text = audioCatalogText(catalog);
  } else {
    const { buildCatalog, catalogText, CREDIT_LINE, indexFromDisk, normalizeIndex } = await import('./build-catalog.mjs');
    const { buildFormats, verifyFormats } = await import('./build-formats.mjs');
    creditLine = CREDIT_LINE;
    const index = normalizeIndex(rawIndex ?? indexFromDisk(root, { creditsPath }));
    const ids = index.items.filter((i) => i.built).map((i) => i.id).sort();
    for (const id of ids) {
      mkdirSync(join(stage, CATALOG_DIR, id), { recursive: true });
      for (const f of [GLTF_FILE, META_FILE]) copyFileSync(join(root, CATALOG_DIR, id, f), join(stage, CATALOG_DIR, id, f));
      for (const cf of COMPANION_FILES) {
        const src = join(root, CATALOG_DIR, id, cf);
        if (existsSync(src)) copyFileSync(src, join(stage, CATALOG_DIR, id, cf));
      }
    }
    const results = buildFormats({ root, outDir: stage, ids, usdz, blender, log });
    if (verify) {
      const { problems } = verifyFormats({ root, results, blender });
      if (problems.length) throw new Error(`verification failed:\n${problems.join('\n')}`);
      log(`verified ${results.length} pieces in Blender`);
    }
    // Hash the files exactly as staged: this catalogue describes this zip and nothing else.
    catalog = buildCatalog({
      root,
      index,
      siteDir: stage,
      commit,
      served: ['gltf', 'glb'],
      releaseRoot: `${name}/`,
      creditsPath,
    });
    text = catalogText(catalog);
  }

  writeFileSync(join(stage, 'catalog.json'), text);
  writeFileSync(join(stage, 'CREDITS.txt'), creditsText(catalog, creditLine));
  copyFileSync(join(root, 'use.txt'), join(stage, 'use.txt'));
  for (const f of [...new Set([...LICENCE.files, 'LICENSE-SOUNDS', 'NOTICE'])]) {
    if (existsSync(join(root, f))) copyFileSync(join(root, f), join(stage, f));
  }
  const zip = writeZip(walk(stage).map((rel) => ({ name: `${name}/${rel}`, data: readFileSync(join(stage, rel)) })));
  const zipPath = join(outDir, `${name}.zip`);
  writeFileSync(zipPath, zip);
  return { zipPath, stage, catalog };
}

// The registry builds the index; a project without one yet is listed from disk.
async function releaseIndex(root, { creditsPath = null } = {}) {
  const kind = PROJECT.kind ?? 'gltf-bundle';
  if (kind !== 'gltf-bundle') return null;
  const registry = join(root, 'tools/registry/registry-format.mjs');
  if (!existsSync(registry)) {
    const { indexFromDisk } = await import('./build-catalog.mjs');
    return indexFromDisk(root, { creditsPath });
  }
  const { buildIndexData } = await import(pathToFileURL(registry).href);
  return buildIndexData(root, { local: false });
}

if (isMainModule(import.meta.url)) {
  const argv = process.argv.slice(2);
  const opt = (flag, fallback) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : fallback; };
  try {
    const creditsPath = opt('--credits', null);
    const { zipPath, catalog } = await buildRelease({
      index: await releaseIndex(ROOT, { creditsPath }),
      outDir: resolve(opt('--out', join(ROOT, 'dist'))),
      commit: opt('--commit') ?? gitCommit(ROOT),
      usdz: argv.includes('--usdz'),
      verify: argv.includes('--verify'),
      blender: opt('--blender', process.env.BLENDER ?? 'blender'),
      creditsPath,
      log: (line) => console.log(line),
    });
    const count = catalogItems(catalog).length;
    console.log(`RELEASE OK: ${zipPath} (${statSync(zipPath).size} bytes, ${count} entries)`);
  } catch (error) {
    console.error(`RELEASE FAILED: ${error.message}`);
    process.exitCode = 1;
  }
}
