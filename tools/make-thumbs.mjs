// Deterministic SVG waveform thumbnail generator for Sound Bank Audio (Spec 25 Part 3).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildIndexData } from './registry/registry-format.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CAT_COLORS = {
  UI: { accent: '#38bdf8', glow: '#7dd3fc', tint: '#10212e' },
  Foley: { accent: '#f59e0b', glow: '#fcd34d', tint: '#281d0e' },
  Mechanical: { accent: '#a78bfa', glow: '#d8b4fe', tint: '#1d162c' },
  Nature: { accent: '#34d399', glow: '#6ee7b7', tint: '#0f251e' },
  Musical: { accent: '#fb7185', glow: '#fda4af', tint: '#2a131a' },
};

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function renderSoundThumb(s) {
  const pal = CAT_COLORS[s.category] ?? CAT_COLORS.Foley;
  const ready = s.status === 'ready' && s.audio;
  const characters = [...s.title];
  const title = characters.length > 22 ? `${characters.slice(0, 21).join('')}...` : s.title;
  const bars = ready && Array.isArray(s.audio.stats?.waveform)
    ? s.audio.stats.waveform.filter((_, i) => i % 2 === 0).map((amp, i) => {
        const h = Math.max(3, Math.round(amp * 34));
        const x = 12 + i * 4.25;
        const y = 78 - Math.round(h / 2);
        return `<rect x="${x.toFixed(1)}" y="${y}" width="2.8" height="${h}" rx="1.2" fill="${pal.glow}" opacity="0.9"/>`;
      }).join('')
    : Array.from({ length: 32 }, (_, i) => {
        const env = Math.sin((i / 31) * Math.PI) * (0.4 + 0.35 * Math.sin(i * 0.9 + s.id.charCodeAt(3)));
        const h = Math.max(3, Math.round(Math.abs(env) * 26));
        const x = 12 + i * 4.25;
        const y = 78 - Math.round(h / 2);
        return `<rect x="${x.toFixed(1)}" y="${y}" width="2.4" height="${h}" rx="1" fill="${pal.accent}" opacity="0.35"/>`;
      }).join('');

  const meta = ready
    ? `${s.audio.stats?.duration_ms ?? '?'} MS · ${s.audio.stats?.lufs ?? '?'} LUFS`
    : `${s.spec.min_duration_ms}-${s.spec.max_duration_ms} MS · ${s.tier.toUpperCase()}`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 124" width="160" height="124" role="img" aria-label="${esc(s.id)} ${esc(s.title)}">
  <rect x="1" y="1" width="158" height="122" rx="8" fill="${ready ? pal.tint : '#12161f'}" stroke="${pal.accent}" stroke-width="${ready ? '1.8' : '1'}" stroke-opacity="${ready ? '0.95' : '0.45'}"/>
  <text x="12" y="20" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="10" font-weight="700" fill="${pal.glow}">${esc(s.id)}</text>
  <text x="148" y="20" text-anchor="end" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="8" fill="${pal.accent}">${esc(s.category.toUpperCase())}</text>
  <text x="12" y="38" font-family="system-ui, -apple-system, sans-serif" font-size="10.5" font-weight="600" fill="#f1f5f9">${esc(title)}</text>
  <line x1="12" y1="78" x2="148" y2="78" stroke="${pal.accent}" stroke-opacity="0.25" stroke-width="1"/>
  ${bars}
  <text x="12" y="114" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="7.5" font-weight="600" fill="${ready ? pal.glow : '#94a3b8'}">${esc(meta)}</text>
</svg>\n`;
}

export function generateThumbs(root = ROOT, preloaded = null) {
  const dir = join(root, 'thumbs');
  mkdirSync(dir, { recursive: true });
  const data = preloaded ?? buildIndexData(root, { local: true });
  let count = 0;
  for (const s of data.sounds) {
    const name = s.status === 'ready' ? `${s.id}.svg` : `slot-${s.id}.svg`;
    const svg = renderSoundThumb(s);
    if (Buffer.byteLength(svg, 'utf8') >= 20_000) throw new Error(`thumbnail ${name} exceeds 20 KB`);
    writeFileSync(join(dir, name), svg, 'utf8');
    count += 1;
  }
  return count;
}

if (import.meta.main) {
  const n = generateThumbs(ROOT);
  console.log(`Generated ${n} SVG waveform thumbnails in thumbs/.`);
}
