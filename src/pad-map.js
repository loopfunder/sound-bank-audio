// Pure soundboard key-mapping, parameter clamping, and sequencer preset definitions.
// No DOM or Web Audio dependencies so every rule is directly unit-testable.

export const ROW_1_KEYS = Object.freeze(['1', '2', '3', '4', '5', '6', '7', '8', '9']);
export const ROW_2_KEYS = Object.freeze(['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O']);
export const ROW_3_KEYS = Object.freeze(['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L']);
export const ROW_4_KEYS = Object.freeze(['Z', 'X', 'C', 'V', 'B', 'N']);
export const PAD_KEYS = Object.freeze([...ROW_1_KEYS, ...ROW_2_KEYS, ...ROW_3_KEYS, ...ROW_4_KEYS]);

const PAD_KEY_SET = new Set(PAD_KEYS);
const CODE_TO_KEY = Object.freeze({
  Digit1: '1', Digit2: '2', Digit3: '3', Digit4: '4', Digit5: '5',
  Digit6: '6', Digit7: '7', Digit8: '8', Digit9: '9',
  KeyQ: 'Q', KeyW: 'W', KeyE: 'E', KeyR: 'R', KeyT: 'T',
  KeyY: 'Y', KeyU: 'U', KeyI: 'I', KeyO: 'O',
  KeyA: 'A', KeyS: 'S', KeyD: 'D', KeyF: 'F', KeyG: 'G',
  KeyH: 'H', KeyJ: 'J', KeyK: 'K', KeyL: 'L',
  KeyZ: 'Z', KeyX: 'X', KeyC: 'C', KeyV: 'V', KeyB: 'B', KeyN: 'N',
});

export const MIN_RATE = 0.5;
export const MAX_RATE = 2.0;
export const DEFAULT_RATE = 1.0;

export const MIN_GAIN = 0;
export const MAX_GAIN = 1.5;
export const DEFAULT_GAIN = 1.0;

export const STEP_COUNT = 16;
export const MIN_BPM = 60;
export const MAX_BPM = 180;
export const DEFAULT_BPM = 116;

export function normalizePadKey(key, code = '') {
  if (typeof key === 'string' && key.length === 1) {
    const upper = key.toUpperCase();
    if (PAD_KEY_SET.has(upper)) return upper;
  }
  if (typeof code === 'string' && Object.hasOwn(CODE_TO_KEY, code)) {
    return CODE_TO_KEY[code];
  }
  return null;
}

export function mapReadySoundsToPads(sounds) {
  if (!Array.isArray(sounds)) return [];
  const ready = sounds.filter((s) => s && s.status === 'ready' && s.audio);
  return ready.map((sound, index) => ({
    index,
    row: Math.floor(index / ROW_1_KEYS.length),
    col: index % ROW_1_KEYS.length,
    key: PAD_KEYS[index] ?? `P${index + 1}`,
    sound,
  }));
}

// The sampler and the catalog use the same visibility rule.
export function matchesCatalog(sound, { status, tier, category, query }) {
  if (status !== 'all' && sound.status !== status) return false;
  if (tier !== 'all' && sound.tier !== tier) return false;
  if (category !== 'all' && sound.category !== category) return false;
  const terms = query.trim().toLowerCase();
  if (!terms) return true;
  const text = `${sound.id} ${sound.title} ${sound.category} ${sound.audio?.author ?? ''}`.toLowerCase();
  return terms.split(/\s+/).every(term => text.includes(term));
}

export function catalogFollowsPad(sound, catalog, hash) {
  // A sound link pins its details. Section anchors still allow pad previews.
  if (catalog.selectedId && hash === `#${catalog.selectedId}`) return false;
  return matchesCatalog(sound, catalog);
}

export function padKeyLegend(pads) {
  const rows = [];
  for (const { row, key } of pads) {
    if (!PAD_KEY_SET.has(key)) continue;
    (rows[row] ??= []).push(key);
  }
  return rows.map(keys => keys.length === 1 ? keys[0] : `${keys[0]}–${keys.at(-1)}`).join(' · ');
}

export function clampRate(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_RATE;
  return Math.round(Math.max(MIN_RATE, Math.min(MAX_RATE, n)) * 100) / 100;
}

export function clampGain(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_GAIN;
  return Math.round(Math.max(MIN_GAIN, Math.min(MAX_GAIN, n)) * 100) / 100;
}

export function clampBpm(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_BPM;
  return Math.round(Math.max(MIN_BPM, Math.min(MAX_BPM, n)));
}

export function rateToSemitones(rate) {
  const safe = clampRate(rate);
  return Math.round(12 * Math.log2(safe) * 10) / 10;
}

export function createPadSettings(overrides = {}) {
  return {
    rate: clampRate(overrides.rate ?? DEFAULT_RATE),
    gain: clampGain(overrides.gain ?? DEFAULT_GAIN),
    loop: Boolean(overrides.loop),
  };
}

export function createEmptyPattern(stepCount = STEP_COUNT) {
  return Array.from({ length: stepCount }, () => false);
}

export const SEQUENCER_PRESETS = Object.freeze([
  {
    id: 'tactile-ui',
    name: 'Tactile UI Pulse',
    bpm: 118,
    lanes: {
      a007: [0, 6, 10],
      a001: [0, 4, 8, 12],
      a004: [2, 14],
      a005: [7, 15],
      a013: [3, 9, 13],
      a010: [12],
    },
  },
  {
    id: 'foley-pocket',
    name: 'Foley Pocket',
    bpm: 108,
    lanes: {
      a008: [0, 8],
      a011: [4, 12],
      a014: [2, 6, 10, 14],
      a009: [3, 11, 15],
      a012: [0, 9],
    },
  },
  {
    id: 'chime-arcade',
    name: 'Chime Arcade',
    bpm: 124,
    lanes: {
      a006: [0, 8],
      a015: [4, 12],
      a013: [2, 5, 10, 13],
      a017: [6, 14],
      a001: [1, 3, 7, 9, 11, 15],
    },
  },
]);

export function buildPresetPatterns(preset, padIds, stepCount = STEP_COUNT) {
  const validIds = new Set(padIds);
  const patterns = new Map();
  for (const id of validIds) {
    patterns.set(id, createEmptyPattern(stepCount));
  }
  if (!preset || !preset.lanes) return patterns;
  for (const [id, steps] of Object.entries(preset.lanes)) {
    if (!validIds.has(id) || !Array.isArray(steps)) continue;
    const row = patterns.get(id);
    for (const step of steps) {
      if (Number.isInteger(step) && step >= 0 && step < stepCount) {
        row[step] = true;
      }
    }
  }
  return patterns;
}

export function formatDurationMs(sound) {
  const ms = sound?.audio?.stats?.duration_ms;
  if (typeof ms === 'number' && Number.isFinite(ms) && ms > 0) {
    return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)} ms`;
  }
  return 'WAV';
}
