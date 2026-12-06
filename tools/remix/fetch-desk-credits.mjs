// Fetch the authoritative contributor credit ledger from the Loopfunder Desk API.
//
//   node tools/remix/fetch-desk-credits.mjs --out _site/credits.json
//   node tools/remix/fetch-desk-credits.mjs --out desk/credits.json
//
// If the Desk API is unreachable offline, falls back cleanly to a validated checked-in
// desk/credits.json (never to git author history).
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertCleanMaker, isMainModule, loadDeskCredits, PROJECT_SLUG, stableStringify, syncDeskCreditsFromBoard,
} from './lib.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DEFAULT_API = 'https://loopfunder.com/api/desk';

export async function fetchDeskCredits({
  slug = PROJECT_SLUG,
  apiBase = DEFAULT_API,
  outPath = join(ROOT, 'desk/credits.json'),
  fallbackPath = join(ROOT, 'desk/credits.json'),
  fetchImpl = globalThis.fetch,
  timeoutMs = 8000,
} = {}) {
  const targetUrl = `${apiBase.replace(/\/+$/, '')}?action=board&project=${encodeURIComponent(slug)}`;
  const resolvedOut = resolve(outPath);
  const resolvedFallback = fallbackPath ? resolve(fallbackPath) : null;

  let fetchError = null;
  if (typeof fetchImpl === 'function') {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller && timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetchImpl(targetUrl, {
        headers: { accept: 'application/json' },
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!res || !res.ok) {
        fetchError = new Error(`Desk API returned HTTP ${res?.status ?? 'network_error'} for ${targetUrl}`);
      } else {
        const board = await res.json();
        const credits = syncDeskCreditsFromBoard(board, slug);
        mkdirSync(dirname(resolvedOut), { recursive: true });
        writeFileSync(resolvedOut, stableStringify(credits), 'utf8');
        return { source: 'live', count: Object.keys(credits.items).length, outPath: resolvedOut, credits };
      }
    } catch (err) {
      fetchError = err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  } else {
    fetchError = new Error('fetch is unavailable');
  }

  if (resolvedFallback && existsSync(resolvedFallback)) {
    const map = loadDeskCredits(ROOT, resolvedFallback);
    for (const [id, entry] of map.entries()) {
      assertCleanMaker(entry.maker, { verifiedDeskMaker: true, context: `${slug}/${id}` });
      for (const h of entry.makers) {
        assertCleanMaker(h, { verifiedDeskMaker: true, context: `${slug}/${id}` });
      }
    }
    if (resolvedOut !== resolvedFallback) {
      mkdirSync(dirname(resolvedOut), { recursive: true });
      copyFileSync(resolvedFallback, resolvedOut);
    }
    return { source: 'fallback', count: map.size, outPath: resolvedOut, reason: fetchError?.message ?? 'offline' };
  }

  throw new Error(`Failed to fetch Desk credits (${fetchError?.message ?? 'unknown error'}) and no fallback exists at ${resolvedFallback}`);
}

if (isMainModule(import.meta.url)) {
  const argv = process.argv.slice(2);
  const opt = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback; };
  try {
    const res = await fetchDeskCredits({
      slug: opt('--slug', PROJECT_SLUG),
      apiBase: opt('--api', DEFAULT_API),
      outPath: opt('--out', join(ROOT, 'desk/credits.json')),
      fallbackPath: opt('--fallback', join(ROOT, 'desk/credits.json')),
    });
    if (res.source === 'fallback') {
      console.error(`DESK CREDITS FALLBACK (${res.reason}): using checked-in ledger (${res.count} items) -> ${res.outPath}`);
    } else {
      console.log(`DESK CREDITS OK: ${res.count} merged items -> ${res.outPath}`);
    }
  } catch (error) {
    console.error(`DESK CREDITS FAILED: ${error.message}`);
    process.exitCode = 1;
  }
}
