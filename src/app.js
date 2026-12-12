// Sound Bank Audio client: interactive Browser SFX Soundboard + full 33-slot catalog.
// All data strings are rendered strictly via textContent (never raw HTML injection).

import { SoundboardEngine } from './pad-engine.js';
import {
  buildPresetPatterns,
  catalogFollowsPad,
  clampBpm,
  clampGain,
  clampRate,
  createEmptyPattern,
  createPadSettings,
  DEFAULT_BPM,
  formatDurationMs,
  mapReadySoundsToPads,
  matchesCatalog,
  normalizePadKey,
  padKeyLegend,
  rateToSemitones,
  SEQUENCER_PRESETS,
  STEP_COUNT,
} from './pad-map.js';
import { mediaDurationIndex, mediaDurationMs, registryFacts, unmeasuredNote, verifiedCredit } from './sound-facts.js';
import { buildStoreZip } from './zip-builder.js';

const siteRoot = new URL('../', import.meta.url);
const narrowLayout = window.matchMedia('(max-width: 960px)');

const state = {
  data: null,
  status: 'all',
  tier: 'all',
  category: 'all',
  query: '',
  selectedId: null,
  // Soundboard state
  pads: [],
  padByKey: new Map(),
  padById: new Map(),
  selectedPadId: null,
  padSettings: new Map(),
  selectedForZip: new Set(),
  flashTimers: new Map(),
  patterns: new Map(),
  presetIndex: 0,
  bpm: DEFAULT_BPM,
  activeStep: -1,
  zipBusy: false,
  shortcuts: true,
  lastTriggeredTitle: '',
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

const engine = new SoundboardEngine({
  siteRoot,
  onVoiceChange: () => syncVoiceIndicators(),
  onStep: (step, triggeredIds) => handleSequencerStep(step, triggeredIds),
});

function getPadSettings(soundId) {
  if (!state.padSettings.has(soundId)) {
    state.padSettings.set(soundId, createPadSettings());
  }
  return state.padSettings.get(soundId);
}

function getPattern(soundId) {
  if (!state.patterns.has(soundId)) {
    state.patterns.set(soundId, createEmptyPattern(STEP_COUNT));
  }
  return state.patterns.get(soundId);
}

function categoryClass(category) {
  const slug = String(category || 'other').toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return `cat-${slug}`;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = el('a', { href: url, download: filename, className: 'sr-only' });
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function downloadSingleWav(sound) {
  const statusEl = document.getElementById('zip-status');
  try {
    statusEl.textContent = `Downloading ${sound.audio.filename}...`;
    const bytes = await engine.fetchRawBytes(sound);
    triggerBlobDownload(new Blob([bytes], { type: 'audio/wav' }), sound.audio.filename);
    statusEl.textContent = `Saved ${sound.audio.filename} (${formatBytes(bytes.length)})`;
  } catch (err) {
    statusEl.textContent = `Download error for ${sound.id}: ${err.message}`;
  }
}

async function fetchOptionalText(relPath) {
  try {
    const res = await fetch(new URL(relPath, siteRoot));
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

async function downloadSelectedZip() {
  if (state.zipBusy || state.selectedForZip.size === 0) return;
  const statusEl = document.getElementById('zip-status');
  const btn = document.getElementById('download-zip-btn');
  const chosenPads = state.pads.filter((p) => state.selectedForZip.has(p.sound.id));
  if (!chosenPads.length) return;

  state.zipBusy = true;
  btn.disabled = true;
  statusEl.textContent = `Fetching ${chosenPads.length} WAV ${chosenPads.length === 1 ? 'clip' : 'clips'}...`;

  try {
    const [wavResults, licenseText, noticeText] = await Promise.all([
      Promise.all(chosenPads.map(async (pad) => ({
        pad,
        bytes: await engine.fetchRawBytes(pad.sound),
      }))),
      fetchOptionalText('LICENSE-SOUNDS'),
      fetchOptionalText('NOTICE'),
    ]);

    const prefix = 'sound-bank-audio-pack';
    const entries = [];
    const manifestSounds = [];
    const creditLines = [
      'Sound Bank Audio — Selected Pack Credits',
      `Exported ${chosenPads.length} verified PCM WAV ${chosenPads.length === 1 ? 'clip' : 'clips'}`,
      'Audio licence: CC-BY-4.0 (see LICENSE-SOUNDS)',
      '',
    ];

    const usedNames = new Set();
    for (const { pad, bytes } of wavResults) {
      const s = pad.sound;
      const baseName = s.audio.filename || `${s.id}.wav`;
      const uniqueName = usedNames.has(baseName) ? `${s.id}-${baseName}` : baseName;
      usedNames.add(uniqueName);
      entries.push({ name: `${prefix}/sounds/${uniqueName}`, data: bytes });
      const settings = getPadSettings(s.id);
      manifestSounds.push({
        id: s.id,
        key: pad.key,
        title: s.title,
        category: s.category,
        author: s.audio.author,
        licence: s.audio.licence,
        sha256: s.audio.sha256,
        filename: `sounds/${uniqueName}`,
        bytes: bytes.length,
        duration_ms: s.audio.stats?.duration_ms ?? null,
        pad_controls: {
          playback_rate: settings.rate,
          gain: settings.gain,
          loop: settings.loop,
        },
      });
      creditLines.push(`  [${pad.key}] ${s.id}  ${s.title}  by ${s.audio.author}  (${s.audio.licence})`);
    }

    const manifestJson = JSON.stringify({
      schema: 'sound-bank-audio-pack-v1',
      project: state.data?.project ?? 'sound-bank-audio',
      exported_at: new Date().toISOString(),
      count: manifestSounds.length,
      licence: 'CC-BY-4.0',
      sounds: manifestSounds,
    }, null, 2);

    entries.push({ name: `${prefix}/manifest.json`, data: `${manifestJson}\n` });
    entries.push({ name: `${prefix}/CREDITS.txt`, data: `${creditLines.join('\n')}\n` });
    if (licenseText) entries.push({ name: `${prefix}/LICENSE-SOUNDS`, data: licenseText });
    if (noticeText) entries.push({ name: `${prefix}/NOTICE`, data: noticeText });

    const zipBytes = buildStoreZip(entries, { date: new Date() });
    const filename = `sound-bank-audio-selected-${chosenPads.length}.zip`;
    triggerBlobDownload(new Blob([zipBytes], { type: 'application/zip' }), filename);
    statusEl.textContent = `Downloaded ${filename} (${formatBytes(zipBytes.length)})`;
  } catch (err) {
    statusEl.textContent = `ZIP export failed: ${err.message}`;
  } finally {
    state.zipBusy = false;
    syncSelectionToolbar();
  }
}

function flashPad(soundId, durationMs = 240) {
  const card = document.querySelector(`.sfx-pad[data-pad-id="${soundId}"]`);
  if (!card) return;
  card.classList.add('triggered');
  card.setAttribute('data-active', 'true');
  const prev = state.flashTimers.get(soundId);
  if (prev) window.clearTimeout(prev);
  const timer = window.setTimeout(() => {
    card.classList.remove('triggered');
    card.setAttribute('data-active', 'false');
    state.flashTimers.delete(soundId);
  }, durationMs);
  state.flashTimers.set(soundId, timer);
}

function syncVoiceIndicators() {
  const count = engine.activeVoiceCount();
  const voiceEl = document.getElementById('voice-count');
  if (voiceEl) {
    const label = `${count} ${count === 1 ? 'voice' : 'voices'}`;
    if (voiceEl.textContent !== label) voiceEl.textContent = label;
    voiceEl.classList.toggle('active', count > 0);
  }
  const statusEl = document.getElementById('scope-status');
  if (statusEl) {
    if (count > 0) {
      statusEl.textContent = `Active · ${count} ${count === 1 ? 'voice' : 'voices'}${state.lastTriggeredTitle ? ` · ${state.lastTriggeredTitle}` : ''}`;
    } else if (engine.seqRunning) {
      statusEl.textContent = `Sequencer running · ${state.bpm} BPM`;
    } else {
      statusEl.textContent = 'Ready · Tap a pad';
    }
  }
  for (const pad of state.pads) {
    const card = document.querySelector(`.sfx-pad[data-pad-id="${pad.sound.id}"]`);
    if (!card) continue;
    const looping = engine.hasActiveLoop(pad.sound.id);
    card.classList.toggle('looping', looping);
    card.setAttribute('data-looping', String(looping));
  }
}

function triggerPadById(soundId, { select = true, toggleLoop = false } = {}) {
  const pad = state.padById.get(soundId);
  if (!pad) return;
  if (select) selectPad(soundId, { syncCatalog: true });
  const settings = getPadSettings(soundId);
  state.lastTriggeredTitle = pad.sound.title;
  flashPad(soundId, Math.max(180, Math.min(480, Math.round((pad.sound.audio.stats?.duration_ms ?? 260) / settings.rate))));

  engine.trigger(pad.sound, settings, { toggleLoop }).then(result => {
    if (result.cancelled) return;
    syncVoiceIndicators();
    if (state.selectedPadId === soundId) {
      const label = document.getElementById('preview-source-label');
      if (label && engine.getDecodedPeaks(soundId)) {
        label.textContent = 'Decoded PCM peaks';
      }
    }
  }).catch((err) => {
    const statusEl = document.getElementById('scope-status');
    if (statusEl) statusEl.textContent = `Audio error: ${err.message}`;
  });
}

function selectPad(soundId, { syncCatalog = false } = {}) {
  const pad = state.padById.get(soundId);
  if (!pad) return;
  state.selectedPadId = soundId;

  for (const card of document.querySelectorAll('.sfx-pad[data-pad-id]')) {
    const isSelected = card.dataset.padId === soundId;
    card.classList.toggle('selected', isSelected);
    card.setAttribute('data-selected', String(isSelected));
    card.querySelector('.sfx-trigger').setAttribute('aria-current', String(isSelected));
  }

  renderPadInspector();
  renderSequencerSteps();
  renderSequencerLanes();

  if (syncCatalog && state.selectedId !== soundId) {
    if (catalogFollowsPad(pad.sound, state, location.hash)) selectSound(soundId);
    else if (document.querySelector('#detail-panel audio')?.paused === false) stopCatalogAudio();
  }
}

function syncSelectionToolbar() {
  const total = state.pads.length;
  const count = state.selectedForZip.size;
  const countEl = document.getElementById('selection-count');
  const dlBtn = document.getElementById('download-zip-btn');
  if (countEl) countEl.textContent = `${count} of ${total} selected`;
  if (dlBtn) {
    dlBtn.disabled = state.zipBusy || count === 0;
    dlBtn.textContent = count > 0 ? `Download Selected (${count}) .zip` : 'Download Selected (.zip)';
  }
  for (const pad of state.pads) {
    const id = pad.sound.id;
    const checked = state.selectedForZip.has(id);
    const box = document.querySelector(`.pad-select-check[data-select-id="${id}"]`);
    if (box && box.checked !== checked) box.checked = checked;
    const card = document.querySelector(`.sfx-pad[data-pad-id="${id}"]`);
    if (card) card.classList.toggle('checked', checked);
  }
}

function renderSoundboard() {
  const grid = document.getElementById('soundboard-grid');
  grid.replaceChildren();

  for (const pad of state.pads) {
    const s = pad.sound;
    const id = s.id;
    const isSelected = state.selectedPadId === id;
    const isChecked = state.selectedForZip.has(id);

    const peaks = Array.isArray(s.audio.stats?.waveform) ? s.audio.stats.waveform : [];
    const miniBars = [];
    const sampleCount = 16;
    for (let i = 0; i < sampleCount; i++) {
      const idx = peaks.length ? Math.floor((i * peaks.length) / sampleCount) : 0;
      const amp = peaks.length ? peaks[idx] : 0.2;
      const bar = el('span', { className: 'mini-bar', 'aria-hidden': 'true' });
      bar.style.height = `${Math.max(18, Math.round(amp * 100))}%`;
      miniBars.push(bar);
    }

    const checkbox = el('input', {
      type: 'checkbox',
      className: 'pad-select-check',
      'data-select-id': id,
      'aria-label': `Select ${s.title} for ZIP export`,
      onChange: (ev) => {
        if (ev.target.checked) state.selectedForZip.add(id);
        else state.selectedForZip.delete(id);
        syncSelectionToolbar();
      },
    });
    checkbox.checked = isChecked;

    const dlBtn = el('button', {
      type: 'button',
      className: 'pad-dl-btn',
      title: `Download ${s.audio.filename}`,
      'aria-label': `Download ${s.audio.filename}`,
      text: '.wav',
      onClick: () => downloadSingleWav(s),
    });

    const card = el('div', {
      className: `sfx-pad${isSelected ? ' selected' : ''}${isChecked ? ' checked' : ''}`,
      'data-pad-id': id,
      'data-key': pad.key,
      'data-active': 'false',
      'data-looping': 'false',
      'data-selected': String(isSelected),
    }, [
      // Each card has three sibling actions. The play target covers the card
      // behind the download and checkbox, with no keyboard event forwarding.
      el('button', {
        type: 'button',
        className: 'sfx-trigger',
        'aria-label': `${s.title}, play pad ${pad.key}, ${s.category}, ${formatDurationMs(s)}`,
        'aria-current': String(isSelected),
        'aria-keyshortcuts': state.shortcuts ? pad.key : null,
        onClick: () => triggerPadById(id, { select: true, toggleLoop: getPadSettings(id).loop }),
        onKeydown: ev => {
          if (ev.repeat && (ev.key === 'Enter' || ev.key === ' ')) ev.preventDefault();
        },
      }, [el('span', { className: 'sfx-pad-title', text: s.title })]),
      el('div', { className: 'sfx-pad-head' }, [
        el('span', { className: 'keycap', text: pad.key }),
        el('span', { className: 'pad-loop-led', text: 'LOOP', 'aria-hidden': 'true' }),
        el('label', { className: 'pad-check-wrap' }, [checkbox]),
      ]),
      el('div', { className: 'mini-scope', 'aria-hidden': 'true' }, miniBars),
      el('div', { className: 'sfx-pad-foot' }, [
        el('span', { className: `cat-tag ${categoryClass(s.category)}`, text: s.category }),
        el('span', { className: 'pad-dur', text: formatDurationMs(s) }),
        dlBtn,
      ]),
    ]);

    grid.append(card);
  }

  syncSelectionToolbar();
}

function renderPadInspector() {
  const pad = state.padById.get(state.selectedPadId);
  const details = document.getElementById('pad-details-btn');
  details.disabled = !pad;
  if (!pad) return;
  const s = pad.sound;
  const settings = getPadSettings(s.id);
  const st = rateToSemitones(settings.rate);
  const stSign = st > 0 ? '+' : '';

  document.getElementById('inspector-key').textContent = pad.key;
  details.setAttribute('aria-label', `Details & credit for ${s.title}`);
  document.getElementById('inspector-id').textContent = s.id;
  document.getElementById('inspector-title').textContent = s.title;

  const catEl = document.getElementById('inspector-category');
  catEl.textContent = s.category;
  catEl.className = `cat-tag ${categoryClass(s.category)}`;

  const hz = s.audio.stats?.sample_rate;
  document.getElementById('inspector-sub').textContent = [
    s.audio.author, formatDurationMs(s), Number.isFinite(hz) && hz > 0 ? `${hz} Hz` : null, s.audio.licence,
  ].filter(Boolean).join(' · ');

  const rateInput = document.getElementById('pad-rate');
  rateInput.value = String(settings.rate);
  document.getElementById('pad-rate-value').textContent = `${settings.rate.toFixed(2)}x (${stSign}${st.toFixed(1)} st)`;

  const gainInput = document.getElementById('pad-gain');
  const gainPct = Math.round(settings.gain * 100);
  gainInput.value = String(gainPct);
  document.getElementById('pad-gain-value').textContent = `${gainPct}%`;

  const loopBtn = document.getElementById('pad-loop-btn');
  loopBtn.textContent = settings.loop ? 'Loop: On' : 'Loop: Off';
  loopBtn.setAttribute('aria-pressed', String(settings.loop));
  loopBtn.classList.toggle('btn-active-loop', settings.loop);

  const previewLabel = document.getElementById('preview-source-label');
  previewLabel.textContent = engine.getDecodedPeaks(s.id) ? 'Decoded PCM peaks' : 'Registry peak profile';
}

function renderSequencerLanes() {
  const lanesBox = document.getElementById('seq-lanes');
  const focusedLane = lanesBox.contains(document.activeElement) ? document.activeElement.dataset.lane : null;
  lanesBox.replaceChildren();
  let activeCount = 0;

  for (const pad of state.pads) {
    const pattern = getPattern(pad.sound.id);
    const armedSteps = pattern.filter(Boolean).length;
    if (!armedSteps) continue;
    activeCount += 1;
    const isCurrent = pad.sound.id === state.selectedPadId;
    lanesBox.append(el('button', {
      type: 'button',
      className: `seq-lane-chip${isCurrent ? ' active' : ''}`,
      'data-lane': pad.sound.id,
      'aria-pressed': String(isCurrent),
      onClick: () => selectPad(pad.sound.id, { syncCatalog: false }),
    }, [
      el('span', { className: 'lane-key', text: pad.key }),
      el('span', { text: pad.sound.title }),
      el('span', { className: 'lane-count', text: String(armedSteps) }),
    ]));
  }

  if (focusedLane) {
    const lane = Array.from(lanesBox.children).find(node => node.dataset.lane === focusedLane);
    lane?.focus({ preventScroll: true });
  }

  if (!activeCount) {
    lanesBox.append(el('span', { className: 'seq-empty-hint', text: 'No armed steps yet. Toggle steps below or click Load Preset Groove.' }));
  }
}

function renderSequencerSteps() {
  const pad = state.padById.get(state.selectedPadId);
  const label = document.getElementById('seq-pad-label');
  const grid = document.getElementById('seq-steps');
  grid.replaceChildren();

  if (!pad) {
    label.textContent = 'Select a pad to edit steps';
    return;
  }

  label.textContent = `Editing lane: [${pad.key}] ${pad.sound.title}`;
  const pattern = getPattern(pad.sound.id);

  for (let i = 0; i < STEP_COUNT; i++) {
    const armed = Boolean(pattern[i]);
    const isBeatStart = i % 4 === 0;
    const isPlayhead = state.activeStep === i;
    const btn = el('button', {
      type: 'button',
      className: `seq-step${armed ? ' armed' : ''}${isBeatStart ? ' beat-start' : ''}${isPlayhead ? ' playhead' : ''}`,
      'data-step': String(i),
      'aria-pressed': String(armed),
      'aria-label': `Step ${i + 1} for ${pad.sound.title}`,
      text: String(i + 1),
      onClick: () => {
        pattern[i] = !pattern[i];
        btn.classList.toggle('armed', pattern[i]);
        btn.setAttribute('aria-pressed', String(pattern[i]));
        renderSequencerLanes();
      },
    });
    grid.append(btn);
  }
}

function handleSequencerStep(step, triggeredIds) {
  state.activeStep = step;
  for (const node of document.querySelectorAll('#seq-steps .seq-step')) {
    node.classList.toggle('playhead', Number(node.dataset.step) === step);
  }
  for (const id of triggeredIds) {
    flashPad(id, 140);
  }
  syncVoiceIndicators();
}

function loadSequencerPreset(index) {
  const preset = SEQUENCER_PRESETS[index % SEQUENCER_PRESETS.length];
  state.presetIndex = index % SEQUENCER_PRESETS.length;
  state.patterns = buildPresetPatterns(preset, state.pads.map((p) => p.sound.id), STEP_COUNT);
  state.bpm = clampBpm(preset.bpm);
  engine.setBpm(state.bpm);

  const bpmInput = document.getElementById('seq-bpm');
  bpmInput.value = String(state.bpm);
  document.getElementById('seq-bpm-value').textContent = String(state.bpm);
  document.getElementById('seq-preset-btn').textContent = `Preset: ${preset.name}`;

  renderSequencerLanes();
  renderSequencerSteps();
}

function syncSequencerPlayButton() {
  const btn = document.getElementById('seq-play-btn');
  btn.textContent = engine.seqRunning ? 'Stop Groove' : 'Play Groove';
  btn.setAttribute('aria-pressed', String(engine.seqRunning));
  btn.classList.toggle('btn-active-loop', engine.seqRunning);
}

function stopCatalogAudio() {
  const audio = document.querySelector('#detail-panel audio');
  if (!audio) return;
  audio.pause();
  if (audio.currentTime > 0) audio.currentTime = 0;
}

function stopAllPlayback() {
  engine.stopAll();
  stopCatalogAudio();
  syncSequencerPlayButton();
  syncVoiceIndicators();
}

function wireStudioControls() {
  const masterInput = document.getElementById('master-volume');
  const masterOut = document.getElementById('master-volume-value');
  masterInput.addEventListener('input', () => {
    const pct = Number(masterInput.value);
    masterOut.textContent = `${pct}%`;
    engine.setMasterVolume(pct / 100);
  });

  document.getElementById('panic-btn').addEventListener('click', stopAllPlayback);
  window.addEventListener('pagehide', stopAllPlayback);
  const toggle = document.getElementById('shortcut-toggle');
  const legend = document.getElementById('shortcut-legend');
  legend.textContent = `${padKeyLegend(state.pads)} · Esc to stop`;
  toggle.addEventListener('click', () => {
    state.shortcuts = !state.shortcuts;
    toggle.setAttribute('aria-pressed', String(state.shortcuts));
    toggle.textContent = state.shortcuts ? 'Pad keys on' : 'Pad keys off';
    legend.textContent = state.shortcuts ? `${padKeyLegend(state.pads)} · Esc to stop` : 'Esc to stop';
    for (const button of document.querySelectorAll('.sfx-trigger')) {
      if (state.shortcuts) button.setAttribute('aria-keyshortcuts', button.closest('.sfx-pad').dataset.key);
      else button.removeAttribute('aria-keyshortcuts');
    }
    syncVoiceIndicators();
  });

  document.getElementById('select-all-btn').addEventListener('click', () => {
    for (const pad of state.pads) state.selectedForZip.add(pad.sound.id);
    syncSelectionToolbar();
  });

  document.getElementById('clear-selection-btn').addEventListener('click', () => {
    state.selectedForZip.clear();
    syncSelectionToolbar();
  });

  document.getElementById('download-zip-btn').addEventListener('click', () => {
    downloadSelectedZip();
  });

  document.getElementById('pad-play-btn').addEventListener('click', () => {
    if (state.selectedPadId) triggerPadById(state.selectedPadId, { select: false, toggleLoop: false });
  });

  document.getElementById('pad-stop-btn').addEventListener('click', () => {
    if (state.selectedPadId) engine.stopPad(state.selectedPadId);
    if (state.selectedId === state.selectedPadId) stopCatalogAudio();
  });

  document.getElementById('pad-loop-btn').addEventListener('click', () => {
    if (!state.selectedPadId) return;
    const settings = getPadSettings(state.selectedPadId);
    settings.loop = !settings.loop;
    engine.updateLivePadSettings(state.selectedPadId, settings);
    if (!settings.loop) engine.stopPad(state.selectedPadId);
    renderPadInspector();
    syncVoiceIndicators();
  });

  document.getElementById('pad-reset-btn').addEventListener('click', () => {
    if (!state.selectedPadId) return;
    const fresh = createPadSettings();
    state.padSettings.set(state.selectedPadId, fresh);
    engine.updateLivePadSettings(state.selectedPadId, fresh);
    renderPadInspector();
  });

  document.getElementById('pad-details-btn').addEventListener('click', () => {
    if (state.selectedPadId) selectSound(state.selectedPadId, { updateHash: true, showDetail: true });
  });

  document.getElementById('pad-download-btn').addEventListener('click', () => {
    const pad = state.padById.get(state.selectedPadId);
    if (pad) downloadSingleWav(pad.sound);
  });

  document.getElementById('pad-rate').addEventListener('input', (ev) => {
    if (!state.selectedPadId) return;
    const settings = getPadSettings(state.selectedPadId);
    settings.rate = clampRate(ev.target.value);
    engine.updateLivePadSettings(state.selectedPadId, settings);
    renderPadInspector();
  });

  document.getElementById('pad-gain').addEventListener('input', (ev) => {
    if (!state.selectedPadId) return;
    const settings = getPadSettings(state.selectedPadId);
    settings.gain = clampGain(Number(ev.target.value) / 100);
    engine.updateLivePadSettings(state.selectedPadId, settings);
    renderPadInspector();
  });

  document.getElementById('seq-play-btn').addEventListener('click', () => {
    if (engine.seqRunning) {
      engine.stopSequencer();
    } else {
      engine.setBpm(state.bpm);
      engine.startSequencer({
        getStepTriggers: (step) => {
          const out = [];
          for (const pad of state.pads) {
            const pattern = getPattern(pad.sound.id);
            if (pattern[step]) {
              out.push({ sound: pad.sound, settings: getPadSettings(pad.sound.id) });
            }
          }
          return out;
        },
      });
    }
    syncSequencerPlayButton();
    syncVoiceIndicators();
  });

  document.getElementById('seq-bpm').addEventListener('input', (ev) => {
    state.bpm = clampBpm(ev.target.value);
    document.getElementById('seq-bpm-value').textContent = String(state.bpm);
    engine.setBpm(state.bpm);
  });

  document.getElementById('seq-preset-btn').addEventListener('click', () => {
    loadSequencerPreset(state.presetIndex + 1);
  });

  document.getElementById('seq-clear-lane-btn').addEventListener('click', () => {
    if (!state.selectedPadId) return;
    state.patterns.set(state.selectedPadId, createEmptyPattern(STEP_COUNT));
    renderSequencerLanes();
    renderSequencerSteps();
  });

  document.getElementById('seq-clear-all-btn').addEventListener('click', () => {
    for (const pad of state.pads) {
      state.patterns.set(pad.sound.id, createEmptyPattern(STEP_COUNT));
    }
    renderSequencerLanes();
    renderSequencerSteps();
  });

  // Escape can stop a loop from a slider or search field. Idle search
  // fields retain the browser's native Escape behavior.
  window.addEventListener('keydown', (ev) => {
    if (ev.metaKey || ev.ctrlKey || ev.altKey || ev.isComposing || ev.defaultPrevented) return;
    if (ev.key === 'Escape') {
      const nativePlaying = document.querySelector('#detail-panel audio')?.paused === false;
      if (nativePlaying || engine.seqRunning || engine.activeVoiceCount() || engine.hasPendingTriggers()) {
        ev.preventDefault();
        stopAllPlayback();
      }
      return;
    }
    if (!state.shortcuts || ev.target?.isContentEditable ||
        ev.target?.matches?.('input, textarea, select, audio, [role="slider"]')) return;
    const mapped = normalizePadKey(ev.key, ev.code);
    if (!mapped) return;
    const pad = state.padByKey.get(mapped);
    if (!pad) return;
    if (ev.repeat) return;
    ev.preventDefault();
    triggerPadById(pad.sound.id, { select: true, toggleLoop: getPadSettings(pad.sound.id).loop });
  });
}

// --- Live Canvas Render Loop (Oscilloscope + Stereo dB Level Meter + Selected Pad Preview) ---

function drawOscilloscope(canvas, telemetry) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const mid = h / 2;

  ctx.fillStyle = '#070c14';
  ctx.fillRect(0, 0, w, h);

  // Subtle studio graticule
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.12)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let gx = 1; gx < 8; gx++) {
    const x = Math.round((gx * w) / 8) + 0.5;
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
  }
  for (const frac of [0.25, 0.5, 0.75]) {
    const y = Math.round(h * frac) + 0.5;
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
  }
  ctx.stroke();

  // Reference silhouette of selected pad in background
  const selectedPad = state.padById.get(state.selectedPadId);
  const bgPeaks = selectedPad
    ? (engine.getDecodedPeaks(selectedPad.sound.id) ?? selectedPad.sound.audio.stats?.waveform ?? [])
    : [];
  if (bgPeaks.length) {
    ctx.fillStyle = 'rgba(56, 189, 248, 0.09)';
    const stepW = w / bgPeaks.length;
    for (let i = 0; i < bgPeaks.length; i++) {
      const amp = Math.min(1, bgPeaks[i]) * (h * 0.36);
      ctx.fillRect(i * stepW, mid - amp, Math.max(1, stepW - 1), amp * 2);
    }
  }

  // Live time-domain oscilloscope trace
  const data = telemetry.timeData;
  ctx.save();
  ctx.strokeStyle = telemetry.hasSignal ? '#38bdf8' : 'rgba(125, 211, 252, 0.55)';
  ctx.lineWidth = telemetry.hasSignal ? 2.2 : 1.5;
  ctx.shadowColor = telemetry.hasSignal ? 'rgba(56, 189, 248, 0.75)' : 'transparent';
  ctx.shadowBlur = telemetry.hasSignal ? 8 : 0;
  ctx.beginPath();
  const len = data.length;
  for (let i = 0; i < len; i++) {
    const x = (i / (len - 1)) * w;
    const y = mid - data[i] * (h * 0.44);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.restore();
}

function drawStereoMeter(canvas, telemetry) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;

  ctx.fillStyle = '#070c14';
  ctx.fillRect(0, 0, w, h);

  const dbToNorm = (db) => Math.max(0, Math.min(1, (db + 48) / 48));
  const channels = [
    { label: 'L', rms: dbToNorm(telemetry.leftRmsDb), peak: dbToNorm(telemetry.leftPeakDb), y: 22 },
    { label: 'R', rms: dbToNorm(telemetry.rightRmsDb), peak: dbToNorm(telemetry.rightPeakDb), y: 66 },
  ];

  const padLeft = 28;
  const padRight = 14;
  const trackW = w - padLeft - padRight;
  const segments = 24;
  const gap = 2;
  const segW = (trackW - gap * (segments - 1)) / segments;
  const barH = 26;

  ctx.font = '700 11px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textBaseline = 'middle';

  for (const ch of channels) {
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(ch.label, 10, ch.y + barH / 2);

    const litCount = Math.round(ch.rms * segments);
    const peakIdx = Math.min(segments - 1, Math.floor(ch.peak * segments));

    for (let i = 0; i < segments; i++) {
      const x = padLeft + i * (segW + gap);
      const frac = (i + 1) / segments;
      const litColor = frac > 0.88 ? '#f43f5e' : frac > 0.68 ? '#f59e0b' : '#34d399';
      const dimColor = frac > 0.88 ? 'rgba(244, 63, 94, 0.14)' : frac > 0.68 ? 'rgba(245, 158, 11, 0.14)' : 'rgba(52, 211, 153, 0.13)';
      const isPeakHold = ch.peak > 0.02 && i === peakIdx;
      ctx.fillStyle = (i < litCount || isPeakHold) ? litColor : dimColor;
      ctx.fillRect(x, ch.y, segW, barH);
    }
  }

  // Scale ticks (-48 to 0 dB)
  const ticks = [-48, -36, -24, -12, -6, 0];
  ctx.fillStyle = '#64748b';
  ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  for (const db of ticks) {
    const x = padLeft + dbToNorm(db) * trackW;
    ctx.fillText(db === 0 ? '0' : String(db), Math.min(w - 10, Math.max(padLeft + 6, x)), h - 14);
  }
  ctx.textAlign = 'left';

  const dbLabel = document.getElementById('meter-db');
  if (dbLabel) {
    const peak = Math.max(telemetry.leftPeakDb, telemetry.rightPeakDb);
    dbLabel.textContent = peak <= -59 ? '-inf dB' : `${peak.toFixed(1)} dB`;
    dbLabel.classList.toggle('hot', peak > -3);
  }
}

function drawSelectedPadPreview(canvas) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const mid = h / 2;

  ctx.fillStyle = '#070c14';
  ctx.fillRect(0, 0, w, h);

  // Centerline
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.18)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, mid + 0.5);
  ctx.lineTo(w, mid + 0.5);
  ctx.stroke();

  const pad = state.padById.get(state.selectedPadId);
  if (!pad) return;

  const decoded = engine.getDecodedPeaks(pad.sound.id);
  const peaks = decoded ?? pad.sound.audio.stats?.waveform ?? [];
  if (!peaks.length) return;

  const progress = engine.getPadProgress(pad.sound.id);
  const gap = 1.5;
  const barW = Math.max(1.5, (w - gap * (peaks.length - 1)) / peaks.length);

  for (let i = 0; i < peaks.length; i++) {
    const x = i * (barW + gap);
    const amp = Math.max(0.05, Math.min(1, peaks[i]));
    const halfH = amp * (h * 0.43);
    const frac = i / peaks.length;
    const played = progress !== null && frac <= progress;
    ctx.fillStyle = played ? '#34d399' : (decoded ? '#38bdf8' : '#7dd3fc');
    ctx.fillRect(x, mid - halfH, barW, halfH * 2);
  }

  if (progress !== null) {
    const px = Math.round(progress * w) + 0.5;
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, 2);
    ctx.lineTo(px, h - 2);
    ctx.stroke();
  }
}

function startVisualizerLoop() {
  const scopeCanvas = document.getElementById('live-scope-canvas');
  const meterCanvas = document.getElementById('level-meter-canvas');
  const previewCanvas = document.getElementById('pad-preview-canvas');

  const frame = () => {
    const telemetry = engine.readTelemetry();
    drawOscilloscope(scopeCanvas, telemetry);
    drawStereoMeter(meterCanvas, telemetry);
    drawSelectedPadPreview(previewCanvas);
    window.requestAnimationFrame(frame);
  };
  window.requestAnimationFrame(frame);
}

// --- Full 33-Slot Bank & Slot Specification Inspector (preserved contract) ---

function resetFilters() {
  Object.assign(state, { query: '', status: 'all', tier: 'all', category: 'all' });
  document.getElementById('search-input').value = '';
  renderBank();
}

function renderBank() {
  const grid = document.getElementById('pad-grid');
  const caption = document.getElementById('bank-caption');
  const list = state.data.sounds.filter(sound => matchesCatalog(sound, state));
  grid.replaceChildren();
  const readyCount = list.filter(s => s.status === 'ready' && s.audio).length;
  caption.textContent = `Showing ${list.length} of ${state.data.total} pads · ${readyCount} ready · ${list.length - readyCount} open`;
  for (const chip of document.querySelectorAll('.controls button[data-filter]')) {
    const selected = state[chip.dataset.filter] === chip.dataset.value;
    chip.classList.toggle('active', selected);
    chip.setAttribute('aria-pressed', String(selected));
  }
  document.getElementById('reset-filters').disabled = !state.query &&
    state.status === 'all' && state.tier === 'all' && state.category === 'all';

  // Keep typing silent. If a filter removes the inspected sound, clear
  // its stale detail without selecting or loading another clip.
  if (state.selectedId && !list.some(sound => sound.id === state.selectedId)) {
    if (location.hash === `#${state.selectedId}`) history.replaceState(null, '', location.pathname + location.search);
    selectSound(null);
  }
  // A filter change either brings the linked sound into view or clears it.
  document.getElementById('outside-filters')?.remove();
  if (!list.length) {
    grid.append(el('div', { className: 'detail-empty', role: 'listitem' }, [
      el('p', { text: 'No sounds match. Try a shorter title or reset the filters.' }),
    ]));
    return;
  }

  for (const s of list) {
    const ready = s.status === 'ready' && s.audio;
    const mappedPad = state.padById.get(s.id);
    const button = el('button', {
      type: 'button',
      'data-sound-id': s.id,
      className: `pad${ready ? ' ready' : ''}${state.selectedId === s.id ? ' selected' : ''}`,
      'aria-pressed': state.selectedId === s.id ? 'true' : 'false',
      onClick: () => selectSound(s.id, { updateHash: true, showDetail: true }),
    }, [
      el('div', { className: 'pad-top' }, [
        el('span', { className: 'pad-id', text: mappedPad ? `${s.id} · [${mappedPad.key}]` : s.id }),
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

function detailNavigation(sound) {
  // Share only the public site path and sound ID, never a search or query.
  const link = new URL(siteRoot);
  link.hash = sound.id;
  const fallback = el('input', { type: 'text', readOnly: '', hidden: '' });
  const status = el('span', { className: 'link-status', role: 'status' });
  let attempt = 0;
  const copy = async (value, label) => {
    fallback.hidden = true;
    try {
      await navigator.clipboard.writeText(value);
      status.textContent = `${label} copied`;
    } catch {
      if (!status.isConnected) return;
      status.textContent = 'Copy the selected text';
      fallback.value = value;
      fallback.setAttribute('aria-label', label);
      fallback.hidden = false;
      fallback.focus();
      fallback.select();
    }
  };
  const copyLink = el('button', {
    type: 'button', className: 'chip', id: 'copy-sound-link', text: 'Copy sound link',
    onClick: () => {
      attempt++;
      return copy(link.href, 'Link');
    },
  });
  const copyCredit = sound.status === 'ready' && sound.audio ? el('button', {
    type: 'button', className: 'chip', id: 'copy-sound-credit', text: 'Copy credit',
    onClick: async () => {
      const current = ++attempt;
      fallback.hidden = true;
      status.textContent = 'Checking credit…';
      try {
        const response = await fetch(new URL('catalog.json', siteRoot));
        const credit = response.ok && verifiedCredit(sound, await response.json());
        if (!credit) throw new Error('Missing matching credit');
        if (current === attempt && status.isConnected) await copy(credit, 'Credit');
      } catch {
        if (current === attempt) status.textContent = 'Credit unavailable. Check the published catalog.';
      }
    },
  }) : null;
  function focusResult() {
    const target = document.querySelector('#pad-grid .selected') ||
      document.querySelector('#pad-grid button') || document.getElementById('search-input');
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'center' });
  }
  const back = el('button', {
    type: 'button', className: 'chip', id: 'return-to-results', text: 'Back to sounds', onClick: focusResult,
  });
  const outside = matchesCatalog(sound, state) ? null : el('div', {
    id: 'outside-filters', className: 'detail-summary',
  }, [
    el('span', { id: 'filter-note', text: 'This sound is outside your filters.' }),
    el('button', {
      type: 'button', className: 'chip', text: 'Reset filters and show in list', 'aria-describedby': 'filter-note',
      onClick: () => {
        resetFilters();
        focusResult();
      },
    }),
  ]);
  return el('div', { className: 'detail-nav' }, [outside, back, copyLink, copyCredit, status, fallback]);
}

function renderDetail() {
  stopCatalogAudio();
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
    detailNavigation(s),
    el('p', { className: 'detail-summary', text: s.summary }),
  ];

  if (ready) {
    const audioUrl = new URL(s.audio.audio_url, siteRoot);
    const facts = registryFacts(s.audio);
    const issue = el('div', { className: 'media-issue', hidden: '' }, [
      el('span', { role: 'status', text: 'Audio unavailable. Check your connection.' }),
      el('button', {
        type: 'button', id: 'retry-audio', className: 'chip', text: 'Retry audio',
        onClick: () => {
          issue.hidden = true;
          audioEl.load();
          audioEl.play().catch(error => {
            if (error.name !== 'AbortError') issue.hidden = false;
          });
        },
      }),
    ]);
    const audioEl = el('audio', {
      className: 'audio-native',
      controls: 'controls',
      // Reading a credit or browsing pads should not fetch a measured WAV.
      preload: facts.needsMediaDuration ? 'metadata' : 'none',
      onError: () => { issue.hidden = false; },
      onPlaying: () => { issue.hidden = true; },
      src: audioUrl,
      'aria-label': `Audio player for ${s.title}`,
    });
    const peaks = s.audio.stats?.waveform;
    const scrubber = Array.isArray(peaks) && peaks.length ? createScrubber(audioEl, peaks, s.title, s.audio.stats?.duration_ms) : null;
    const specRel = s.spectrogram ?? `thumbs/${s.id}-spectrogram.png`;
    const spectrogramImg = el('img', {
      className: 'detail-spectrogram',
      src: new URL(specRel, siteRoot),
      alt: `Spectrogram preview for ${s.title}`,
      width: '256',
      height: '128',
      loading: 'lazy',
    });
    nodes.push(el('div', { className: 'player-card' }, [scrubber, spectrogramImg, audioEl, issue]));

    // Only numbers the registry measured are listed; a missing one is left out, never guessed.
    const grid = el('dl', { className: 'kv-grid' }, facts.rows.map(factRow));
    nodes.push(grid);
    if (facts.missing.length) {
      const note = el('p', { className: 'kv-note', text: unmeasuredNote(facts.missing, false) });
      nodes.push(note);
      if (facts.needsMediaDuration) showMediaDuration(audioEl, grid, note, facts);
    }
    const mapped = state.padById.get(s.id);
    const ctaNodes = [];
    if (mapped) {
      ctaNodes.push(el('button', {
        type: 'button',
        className: 'btn btn-primary',
        text: `Trigger on Pad [${mapped.key}]`,
        onClick: () => triggerPadById(s.id, { select: true }),
      }));
    }
    ctaNodes.push(el('a', {
      className: 'btn btn-ghost',
      href: audioUrl,
      download: s.audio.filename,
      text: `Download ${s.audio.filename}`,
      onClick: (ev) => {
        ev.preventDefault();
        downloadSingleWav(s);
      },
    }));
    nodes.push(el('div', { className: 'detail-cta' }, ctaNodes));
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

function createScrubber(audio, peaks, title, measuredMs) {
  const bars = peaks.map((amp) => {
    const bar = el('div', { className: 'scrub-bar', 'aria-hidden': 'true' });
    bar.style.height = `${Math.max(3, Math.round(amp * 66))}px`;
    return bar;
  });
  // A measured duration allows silent keyboard positioning before the first
  // play. Prefer the media clock once the actual file has loaded.
  const duration = () => Number.isFinite(audio.duration) && audio.duration > 0
    ? audio.duration : Number.isFinite(measuredMs) && measuredMs > 0 ? measuredMs / 1000 : 0;
  const position = () => duration() ? Math.min(1, audio.currentTime / duration()) : 0;
  function seek(fraction) {
    if (!duration()) return false;
    audio.currentTime = Math.max(0, Math.min(1, fraction)) * duration();
    showPosition();
    return true;
  }
  const scrubBox = el('div', {
    className: 'scrubber-box',
    role: 'slider',
    tabindex: '0',
    'aria-label': `Audio scrubber for ${title}`,
    'aria-valuemin': '0',
    'aria-valuemax': '100',
    'aria-valuenow': '0',
    onClick: (event) => {
      const rect = scrubBox.getBoundingClientRect();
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
  function showPosition() {
    const fraction = position();
    scrubBox.setAttribute('aria-valuenow', String(Math.round(fraction * 100)));
    bars.forEach((bar, i) => bar.classList.toggle('played', i < fraction * bars.length));
  }
  audio.addEventListener('timeupdate', showPosition);
  return scrubBox;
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
  // Reopening the same result can restore its pad after auditioning another.
  if (state.padById.has(id) && state.selectedPadId !== id) {
    selectPad(id, { syncCatalog: false });
  }
  if (updateHash && window.location.hash !== `#${id}`) history.replaceState(null, '', `#${id}`);
  if (showDetail) {
    const panel = document.getElementById('detail-panel');
    panel.scrollTop = 0;
    panel.querySelector('h2')?.focus({ preventScroll: true });
    const top = panel.getBoundingClientRect().top;
    if (narrowLayout.matches || top < 0 || top > window.innerHeight / 3) {
      panel.scrollIntoView({ block: 'start' });
    }
  }
}

function wireCatalogControls() {
  const cats = [...new Set(state.data.sounds.map((s) => s.category))].sort();
  const catBox = document.getElementById('cat-filters');
  for (const c of cats) {
    catBox.append(el('button', { type: 'button', className: 'chip', 'data-filter': 'category', 'data-value': c, text: c }));
  }
  document.querySelector('.controls').addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-filter]');
    if (!btn) return;
    state[btn.getAttribute('data-filter')] = btn.getAttribute('data-value');
    renderBank();
  });
  const search = document.getElementById('search-input');
  document.getElementById('reset-filters').addEventListener('click', () => {
    resetFilters();
    search.focus();
  });
  search.addEventListener('input', (ev) => {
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
  document.querySelector('.stats-bar').removeAttribute('aria-busy');
  const kickerEl = document.querySelector('.studio-kicker');
  if (kickerEl) kickerEl.textContent = `Interactive Sampler · ${state.data.ready} Verified Clips`;
  const selectAllBtn = document.getElementById('select-all-btn');
  if (selectAllBtn) selectAllBtn.textContent = `Select All ${state.data.ready}`;
  const gridEl = document.getElementById('soundboard-grid');
  if (gridEl) gridEl.setAttribute('aria-label', `${state.data.ready} keyboard-mapped sound pads`);

  state.pads = mapReadySoundsToPads(state.data.sounds);
  state.padByKey = new Map(state.pads.map((p) => [p.key, p]));
  state.padById = new Map(state.pads.map((p) => [p.sound.id, p]));
  for (const pad of state.pads) {
    state.padSettings.set(pad.sound.id, createPadSettings());
  }

  wireStudioControls();
  wireCatalogControls();

  const hashId = window.location.hash.replace(/^#/, '');
  const initialCatalog = state.data.sounds.find((s) => s.id === hashId)?.id ?? state.data.sounds[0]?.id ?? null;
  const initialPad = state.padById.has(hashId) ? hashId : (state.pads[0]?.sound.id ?? null);

  state.selectedPadId = initialPad;
  renderSoundboard();
  syncVoiceIndicators();
  loadSequencerPreset(0);
  if (initialPad) selectPad(initialPad, { syncCatalog: false });

  renderBank();
  selectSound(initialCatalog, { showDetail: initialCatalog === hashId });
  startVisualizerLoop();
}

boot().catch((err) => {
  document.getElementById('bank-caption').textContent = `Could not load sound bank: ${err.message}`;
  const statusEl = document.getElementById('scope-status');
  if (statusEl) statusEl.textContent = `Load error: ${err.message}`;
});
