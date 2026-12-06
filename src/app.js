// Sound Bank Audio client: real HTML5 audio player + interactive waveform bar for every piece.
// All data strings are rendered strictly via textContent (never raw HTML injection).

import { mediaDurationIndex, mediaDurationMs, registryFacts, unmeasuredNote } from './sound-facts.js';

const siteRoot = new URL('../', import.meta.url);
const narrowLayout = window.matchMedia('(max-width: 960px)');

const state = {
  data: null,
  status: 'all',
  tier: 'all',
  category: 'all',
  query: '',
  selectedId: null,
};

const el = (tag, props = {}, children = []) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'className') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v !== null && v !== undefined) node.setAttribute(k, String(v));
  }
  for (const c of children) if (c !== null && c !== undefined) node.append(c);
  return node;
};

function filteredSounds() {
  if (!state.data) return [];
  const q = state.query.trim().toLowerCase();
  return state.data.sounds.filter((s) => {
    if (state.status !== 'all' && s.status !== state.status) return false;
    if (state.tier !== 'all' && s.tier !== state.tier) return false;
    if (state.category !== 'all' && s.category !== state.category) return false;
    if (q) {
      const hay = `${s.id} ${s.title} ${s.category} ${s.audio?.author ?? ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderBank() {
  const grid = document.getElementById('pad-grid');
  const caption = document.getElementById('bank-caption');
  const list = filteredSounds();
  grid.replaceChildren();
  caption.textContent = `Showing ${list.length} of ${state.data.total} pads (${state.data.ready} ready to play, ${state.data.open} open)`;

  if (!list.length) {
    grid.append(el('p', { className: 'detail-empty', text: 'No sound pads match the current filters.' }));
    return;
  }

  for (const s of list) {
    const ready = s.status === 'ready' && s.audio;
    const button = el('button', {
      type: 'button',
      'data-sound-id': s.id,
      className: `pad${ready ? ' ready' : ''}${state.selectedId === s.id ? ' selected' : ''}`,
      'aria-pressed': state.selectedId === s.id ? 'true' : 'false',
      onClick: () => selectSound(s.id, { updateHash: true, showDetail: true }),
    }, [
      el('div', { className: 'pad-top' }, [
        el('span', { className: 'pad-id', text: s.id }),
        el('span', { className: `badge ${ready ? 'badge-ready' : `badge-${s.tier}`}`, text: ready ? 'ready' : `${s.tier} · ${s.points}pt` }),
      ]),
      el('img', {
        className: 'pad-thumb',
        src: new URL(s.preview, siteRoot),
        alt: `${s.id}: ${s.title} (${ready ? `crafted by ${s.audio.author}` : `open ${s.tier} sound slot`})`,
        width: '160',
        height: '124',
        loading: 'lazy',
      }),
      el('h3', { className: 'pad-title', text: s.title }),
      el('div', { className: 'pad-meta' }, [
        el('span', { text: s.category }),
        ready
          ? el('span', { className: 'crafter-handle', text: s.audio.seed ? `seed · ${s.audio.author}` : s.audio.author })
          : el('span', { text: `${s.spec.min_duration_ms}–${s.spec.max_duration_ms} ms` }),
      ]),
    ]);
    grid.append(el('div', { role: 'listitem' }, [button]));
  }
}

function renderDetail() {
  const box = document.getElementById('detail-content');
  const s = state.data?.sounds.find((x) => x.id === state.selectedId);
  if (!s) {
    box.replaceChildren(el('p', { className: 'detail-empty', text: 'Select any pad to listen or inspect its slot specification.' }));
    return;
  }

  const ready = s.status === 'ready' && s.audio;
  const nodes = [
    el('div', { className: 'detail-header' }, [
      el('span', { className: 'pad-id', text: s.id }),
      el('span', { className: `badge ${ready ? 'badge-ready' : `badge-${s.tier}`}`, text: ready ? 'ready' : 'open slot' }),
      el('span', { className: `badge badge-${s.tier}`, text: `${s.tier} · ${s.points} ${s.points === 1 ? 'point' : 'points'}` }),
      el('span', { className: 'badge', text: s.category }),
    ]),
    el('h2', { tabindex: '-1', text: s.title }),
    el('p', { className: 'detail-summary', text: s.summary }),
  ];

  if (ready) {
    const audioUrl = new URL(s.audio.audio_url, siteRoot);
    const audioEl = el('audio', {
      className: 'audio-native',
      controls: 'controls',
      preload: 'metadata',
      src: audioUrl,
      'aria-label': `Audio player for ${s.title}`,
    });
    const peaks = s.audio.stats?.waveform;
    const waveform = Array.isArray(peaks) && peaks.length ? createWaveform(audioEl, peaks, s.title) : null;
    const specRel = s.spectrogram ?? `thumbs/${s.id}-spectrogram.png`;
    const spectrogramImg = el('img', {
      className: 'detail-spectrogram',
      src: new URL(specRel, siteRoot),
      alt: `Spectrogram preview for ${s.title}`,
      width: '256',
      height: '128',
      loading: 'lazy',
    });
    nodes.push(el('div', { className: 'player-card' }, [waveform, spectrogramImg, audioEl]));

    // Only numbers the registry measured are listed; a missing one is left out, never guessed.
    const facts = registryFacts(s.audio);
    const grid = el('dl', { className: 'kv-grid' }, facts.rows.map(factRow));
    nodes.push(grid);
    if (facts.missing.length) {
      const note = el('p', { className: 'kv-note', text: unmeasuredNote(facts.missing, false) });
      nodes.push(note);
      if (facts.needsMediaDuration) showMediaDuration(audioEl, grid, note, facts);
    }
    nodes.push(el('div', { className: 'detail-cta' }, [
      el('a', { className: 'btn btn-ghost', href: audioUrl, download: s.audio.filename, text: `Download ${s.audio.filename}` }),
    ]));
  } else {
    const kvs = [
      ['Manifest path', s.slot_path],
      ['Duration window', `${s.spec.min_duration_ms}–${s.spec.max_duration_ms} ms`],
      ['Loudness target', `${s.spec.min_lufs} to ${s.spec.max_lufs} LUFS`],
      ['Estimated effort', s.effort ? `${s.effort.minutes} min (${s.effort.model})` : 'unspecified'],
    ];
    nodes.push(el('dl', { className: 'kv-grid' }, kvs.map(([k, v]) => el('div', { className: 'kv-item' }, [el('dt', { text: k }), el('dd', { text: v })]))));
    if (s.effort?.why) {
      nodes.push(el('h3', { className: 'section-label', text: 'Design Guidance' }));
      nodes.push(el('p', { className: 'detail-summary', text: s.effort.why }));
    }
    if (s.needs?.length) {
      nodes.push(el('h3', { className: 'section-label', text: 'What This Slot Needs' }));
      nodes.push(el('ul', { className: 'needs-list' }, s.needs.map((n) => el('li', { text: n }))));
    }
    nodes.push(el('h3', { className: 'section-label', text: 'Check Locally' }));
    nodes.push(el('pre', { className: 'code-block' }, [el('code', { text: `node tools/desk-check/local.mjs ${s.slot_path}` })]));
    nodes.push(el('div', { className: 'detail-cta' }, [
      el('a', { className: 'btn btn-primary', href: 'https://loopfunder.com/help-build/sound-bank-audio', text: 'Craft this sound with your own agent' }),
    ]));
  }

  box.replaceChildren(...nodes);
}

const factRow = ({ label, value }) => el('div', { className: 'kv-item' }, [el('dt', { text: label }), el('dd', { text: value })]);

// The registry has no duration for this piece, so show the one the browser reads from the audio
// element's own metadata. Nothing else is derived from the audio, and its bytes are never read.
function showMediaDuration(audio, grid, note, facts) {
  const value = el('dd', {});
  const row = el('div', { className: 'kv-item', 'data-source': 'media' }, [el('dt', { text: 'Duration' }), value]);
  const next = grid.children[mediaDurationIndex(facts.rows)] ?? null;
  let shown = null;
  const update = () => {
    const ms = mediaDurationMs(audio.duration);
    if (ms === shown) return;
    shown = ms;
    if (ms === null) row.remove();
    else {
      value.textContent = `${ms} ms`;
      if (row.parentNode !== grid) grid.insertBefore(row, next);
    }
    note.textContent = unmeasuredNote(facts.missing, ms !== null);
  };
  audio.addEventListener('loadedmetadata', update);
  audio.addEventListener('durationchange', update);
  update();
}

function createWaveform(audio, peaks, title) {
  const bars = peaks.map((amp) => {
    const bar = el('div', { className: 'wave-bar', 'aria-hidden': 'true' });
    bar.style.height = `${Math.max(3, Math.round(amp * 66))}px`;
    return bar;
  });
  const position = () => audio.duration > 0 ? audio.currentTime / audio.duration : 0;
  function seek(fraction) {
    if (!Number.isFinite(audio.duration) || audio.duration <= 0) return false;
    audio.currentTime = Math.max(0, Math.min(1, fraction)) * audio.duration;
    return true;
  }
  const waveBox = el('div', {
    className: 'waveform-box',
    role: 'slider',
    tabindex: '0',
    'aria-label': `Waveform scrubber for ${title}`,
    'aria-valuemin': '0',
    'aria-valuemax': '100',
    'aria-valuenow': '0',
    onClick: (event) => {
      const rect = waveBox.getBoundingClientRect();
      if (seek((event.clientX - rect.left) / rect.width)) audio.play().catch(() => {});
    },
    onKeydown: (event) => {
      const positions = {
        ArrowLeft: position() - 0.05, ArrowDown: position() - 0.05,
        ArrowRight: position() + 0.05, ArrowUp: position() + 0.05,
        Home: 0, End: 1,
      };
      if (!Object.hasOwn(positions, event.key)) return;
      event.preventDefault();
      seek(positions[event.key]);
    },
  }, bars);
  audio.addEventListener('timeupdate', () => {
    const fraction = position();
    waveBox.setAttribute('aria-valuenow', String(Math.round(fraction * 100)));
    bars.forEach((bar, i) => bar.classList.toggle('played', i < fraction * bars.length));
  });
  return waveBox;
}

function selectSound(id, { updateHash = false, showDetail = false } = {}) {
  if (id !== state.selectedId) {
    state.selectedId = id;
    for (const pad of document.querySelectorAll('[data-sound-id]')) {
      const selected = pad.dataset.soundId === id;
      pad.classList.toggle('selected', selected);
      pad.setAttribute('aria-pressed', String(selected));
    }
    renderDetail();
  }
  if (updateHash && window.location.hash !== `#${id}`) history.replaceState(null, '', `#${id}`);
  if (showDetail && narrowLayout.matches) {
    document.querySelector('#detail-panel h2')?.focus({ preventScroll: true });
    document.getElementById('detail-panel').scrollIntoView({ block: 'start' });
  }
}

function wireControls() {
  const cats = [...new Set(state.data.sounds.map((s) => s.category))].sort();
  const catBox = document.getElementById('cat-filters');
  for (const c of cats) {
    catBox.append(el('button', { type: 'button', className: 'chip', 'data-filter': 'category', 'data-value': c, text: c }));
  }
  document.querySelector('.controls').addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-filter]');
    if (!btn) return;
    state[btn.getAttribute('data-filter')] = btn.getAttribute('data-value');
    for (const sib of btn.parentElement.querySelectorAll('button[data-filter]')) sib.classList.toggle('active', sib === btn);
    renderBank();
  });
  document.getElementById('search-input').addEventListener('input', (ev) => {
    state.query = ev.target.value;
    renderBank();
  });
  window.addEventListener('hashchange', () => {
    const id = window.location.hash.replace(/^#/, '');
    if (state.data.sounds.some((s) => s.id === id)) selectSound(id, { showDetail: true });
  });
}

async function boot() {
  const res = await fetch(new URL('sounds/index.json', siteRoot));
  if (!res.ok) throw new Error(`Failed to load sounds/index.json (${res.status})`);
  state.data = await res.json();
  document.getElementById('stat-ready').textContent = String(state.data.ready);
  document.getElementById('stat-open').textContent = String(state.data.open);
  document.getElementById('stat-total').textContent = String(state.data.total);
  wireControls();
  const hashId = window.location.hash.replace(/^#/, '');
  const initial = state.data.sounds.find((s) => s.id === hashId)?.id ?? state.data.sounds[0]?.id ?? null;
  renderBank();
  selectSound(initial, { showDetail: initial === hashId });
}

boot().catch((err) => {
  document.getElementById('bank-caption').textContent = `Could not load sound bank: ${err.message}`;
});
