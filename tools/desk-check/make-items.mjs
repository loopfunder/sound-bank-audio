// Deterministic generator for all 33 audio slots in Sound Bank Audio (a001-a003 seeds, a004-a033 open).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const ITEMS_DIR = join(ROOT, 'desk/items');

export const SLOTS = [
  // ---- 3 SOLVED SEEDS (one per tier) ----
  {
    id: 'a001', seed: true, tier: 'starter', points: 1, category: 'UI',
    title: 'Crisp Wooden UI Click',
    minMs: 150, maxMs: 600, minLufs: -28, maxLufs: -10, minPeak: -18, maxPeak: -0.5,
    minutes: 5, model: 'light',
    why: 'Short damped transient with warm wood resonance around 900 Hz.',
    summary: 'A tactile wooden interface click with fast attack and clean decay. As the starter seed, it demonstrates clean headroom, zero DC offset, and crisp envelope shaping for short UI cues.',
  },
  {
    id: 'a002', seed: true, tier: 'standard', points: 3, category: 'Musical',
    title: 'Brass Harbor Bell',
    minMs: 900, maxMs: 2600, minLufs: -26, maxLufs: -10, minPeak: -15, maxPeak: -0.5,
    minutes: 15, model: 'standard',
    why: 'Inharmonic metallic partial stack with distinct decay curves per overtone.',
    summary: 'A resonant brass bell strike with realistic inharmonic partials and shimmer decay. Sets the standard-tier bar for layered metallic synthesis.',
  },
  {
    id: 'a003', seed: true, tier: 'showcase', points: 6, category: 'Nature',
    title: 'Rainstorm on Tin Roof',
    minMs: 2000, maxMs: 5000, minLufs: -28, maxLufs: -11, minPeak: -15, maxPeak: -0.5,
    minutes: 35, model: 'heavy',
    why: 'Multi-band filtered noise bed layered with stochastic metallic raindrop pings.',
    summary: 'An atmospheric rainstorm on corrugated tin combining filtered rainfall hiss with resonant droplet impacts. Anchors the showcase tier for textured environmental Foley.',
  },

  // ---- 12 STARTER OPEN SLOTS (a004 - a015, 1 point each) ----
  { id: 'a004', tier: 'starter', points: 1, category: 'UI', title: 'Soft Toggle Switch On', minMs: 150, maxMs: 600, minLufs: -28, maxLufs: -10, minPeak: -18, maxPeak: -0.5, minutes: 5, model: 'light', why: 'Two-part micro-click with upward pitch cue.', summary: 'A gentle mechanical toggle switch snapping into the active position, suited for dashboards and mobile controls.' },
  { id: 'a005', tier: 'starter', points: 1, category: 'UI', title: 'Soft Toggle Switch Off', minMs: 150, maxMs: 600, minLufs: -28, maxLufs: -10, minPeak: -18, maxPeak: -0.5, minutes: 5, model: 'light', why: 'Paired downward transient click.', summary: 'The companion downward click for turning a switch off, slightly darker and softer than the activation cue.' },
  { id: 'a006', tier: 'starter', points: 1, category: 'UI', title: 'Warm Notification Chime', minMs: 250, maxMs: 900, minLufs: -28, maxLufs: -10, minPeak: -18, maxPeak: -0.5, minutes: 8, model: 'light', why: 'Two-note fifth interval with bell envelope.', summary: 'A calm two-note chime indicating a completed action without startling the listener.' },
  { id: 'a007', tier: 'starter', points: 1, category: 'UI', title: 'Muted Error Thud', minMs: 180, maxMs: 700, minLufs: -28, maxLufs: -10, minPeak: -18, maxPeak: -0.5, minutes: 6, model: 'light', why: 'Low-frequency damped pulse avoiding harsh buzz.', summary: 'A restrained low thud signaling a blocked action or invalid form input cleanly without grating distortion.' },
  { id: 'a008', tier: 'starter', points: 1, category: 'Foley', title: 'Single Gravel Footstep', minMs: 180, maxMs: 700, minLufs: -30, maxLufs: -10, minPeak: -18, maxPeak: -0.5, minutes: 8, model: 'light', why: 'Band-passed granular burst with heel-toe envelope.', summary: 'One crisp boot step crunching on dry gravel, useful as a building block for walking cycles.' },
  { id: 'a009', tier: 'starter', points: 1, category: 'Foley', title: 'Water Droplet Plink', minMs: 200, maxMs: 800, minLufs: -30, maxLufs: -10, minPeak: -18, maxPeak: -0.5, minutes: 8, model: 'light', why: 'Upward pitch-swept sine bubble resonance.', summary: 'A single water droplet falling into a still basin, characterized by a fast upward frequency chirp.' },
  { id: 'a010', tier: 'starter', points: 1, category: 'Mechanical', title: 'Brass Coin Drop', minMs: 250, maxMs: 900, minLufs: -28, maxLufs: -10, minPeak: -18, maxPeak: -0.5, minutes: 8, model: 'light', why: 'High-frequency metallic ring with two micro-bounces.', summary: 'A small brass coin striking a wooden table and settling after two brief bounces.' },
  { id: 'a011', tier: 'starter', points: 1, category: 'Mechanical', title: 'Camera Shutter Click', minMs: 180, maxMs: 650, minLufs: -28, maxLufs: -10, minPeak: -18, maxPeak: -0.5, minutes: 8, model: 'light', why: 'Tight double-curtain mechanical snap.', summary: 'A crisp analog camera shutter snap capturing both the opening mirror slap and closing curtain.' },
  { id: 'a012', tier: 'starter', points: 1, category: 'Musical', title: 'Plucked Harp String', minMs: 350, maxMs: 1200, minLufs: -28, maxLufs: -10, minPeak: -18, maxPeak: -0.5, minutes: 8, model: 'light', why: 'Karplus-Strong plucked waveguide decay.', summary: 'A single concert harp string plucked cleanly in the middle register with natural high-frequency damping.' },
  { id: 'a013', tier: 'starter', points: 1, category: 'Musical', title: 'Wooden Marimba Note', minMs: 300, maxMs: 1100, minLufs: -28, maxLufs: -10, minPeak: -18, maxPeak: -0.5, minutes: 8, model: 'light', why: 'Fundamental plus 4x overtone with soft mallet strike.', summary: 'A warm rosewood marimba bar struck with a yarn mallet, carrying a short mallet knock and woody bloom.' },
  { id: 'a014', tier: 'starter', points: 1, category: 'Foley', title: 'Crisp Paper Flip', minMs: 200, maxMs: 800, minLufs: -30, maxLufs: -10, minPeak: -18, maxPeak: -0.5, minutes: 8, model: 'light', why: 'Swept high-pass noise burst mimicking card stock.', summary: 'A single thick book page turning briskly with a soft flutter at the end.' },
  { id: 'a015', tier: 'starter', points: 1, category: 'UI', title: 'Success Triad Bloom', minMs: 350, maxMs: 1100, minLufs: -28, maxLufs: -10, minPeak: -18, maxPeak: -0.5, minutes: 8, model: 'light', why: 'Arpeggiated major triad with gentle release.', summary: 'An uplifting three-note triad signaling a milestone or saved work item without overstaying its welcome.' },

  // ---- 12 STANDARD OPEN SLOTS (a016 - a027, 2-3 points each) ----
  { id: 'a016', tier: 'standard', points: 2, category: 'Foley', title: 'Wooden Door Latch and Shut', minMs: 450, maxMs: 1800, minLufs: -28, maxLufs: -10, minPeak: -16, maxPeak: -0.5, minutes: 15, model: 'standard', why: 'Three distinct mechanical phases: latch click, frame thump, bolt settle.', summary: 'A solid oak door swinging shut with a brass latch click followed by a low timber thud.' },
  { id: 'a017', tier: 'standard', points: 2, category: 'Foley', title: 'Glass Bottle Clink', minMs: 400, maxMs: 1600, minLufs: -28, maxLufs: -10, minPeak: -16, maxPeak: -0.5, minutes: 15, model: 'standard', why: 'Narrow high-Q glassy formants with subtle double tap.', summary: 'Two thick glass apothecary bottles tapping lightly together with a clear ringing decay.' },
  { id: 'a018', tier: 'standard', points: 3, category: 'Mechanical', title: 'Heavy Iron Gate Creak', minMs: 800, maxMs: 2400, minLufs: -28, maxLufs: -10, minPeak: -16, maxPeak: -0.5, minutes: 20, model: 'standard', why: 'Stick-slip FM friction curve sweeping through resonant hinge modes.', summary: 'A weathered wrought-iron garden gate swinging slowly on dry hinges with organic stick-slip grain.' },
  { id: 'a019', tier: 'standard', points: 2, category: 'Foley', title: 'Match Strike and Flare', minMs: 500, maxMs: 1900, minLufs: -28, maxLufs: -10, minPeak: -16, maxPeak: -0.5, minutes: 15, model: 'standard', why: 'Gritty friction scrape transitioning into warm crackle.', summary: 'A wooden safety match scraping across the striker strip and blooming into a brief warm flame.' },
  { id: 'a020', tier: 'standard', points: 3, category: 'Foley', title: 'Ceramic Cup Shatter', minMs: 600, maxMs: 2200, minLufs: -28, maxLufs: -10, minPeak: -16, maxPeak: -0.5, minutes: 20, model: 'standard', why: 'Initial impact burst followed by cascading high-pitched shard bounces.', summary: 'A stoneware mug hitting a tile floor and scattering into a brief cascade of settling ceramic shards.' },
  { id: 'a021', tier: 'standard', points: 2, category: 'Musical', title: 'Taut Bowstring Twang', minMs: 500, maxMs: 1800, minLufs: -28, maxLufs: -10, minPeak: -16, maxPeak: -0.5, minutes: 15, model: 'standard', why: 'Downward pitch bend on plucked string plus brief air whoosh.', summary: 'A wooden longbow string releasing an arrow with a taut low twang and quick air whip.' },
  { id: 'a022', tier: 'standard', points: 2, category: 'Mechanical', title: 'Pressurized Steam Release', minMs: 700, maxMs: 2200, minLufs: -28, maxLufs: -10, minPeak: -16, maxPeak: -0.5, minutes: 15, model: 'standard', why: 'Sharp valve pop into sweeping filtered hiss.', summary: 'A brass boiler relief valve snapping open and venting a short plume of pressurized steam.' },
  { id: 'a023', tier: 'standard', points: 3, category: 'Mechanical', title: 'Pocket Coin Cascade', minMs: 700, maxMs: 2400, minLufs: -28, maxLufs: -10, minPeak: -16, maxPeak: -0.5, minutes: 20, model: 'standard', why: 'Overlapping metallic clinks with staggered timing and stereo spread.', summary: 'A handful of metal coins spilling onto a counter with natural overlapping clinks and settling spins.' },
  { id: 'a024', tier: 'standard', points: 2, category: 'Mechanical', title: 'Brass Compass Lid Snap', minMs: 400, maxMs: 1500, minLufs: -28, maxLufs: -10, minPeak: -16, maxPeak: -0.5, minutes: 15, model: 'standard', why: 'Precision spring catch plus tiny brass resonance.', summary: 'A hinged pocket compass snapping shut with a tidy brass latch ping.' },
  { id: 'a025', tier: 'standard', points: 2, category: 'Mechanical', title: 'Industrial Relay Clack', minMs: 400, maxMs: 1400, minLufs: -28, maxLufs: -10, minPeak: -16, maxPeak: -0.5, minutes: 15, model: 'standard', why: 'Electromagnetic coil hum tailing a crisp solenoid slam.', summary: 'A heavy electrical panel relay engaging with a decisive metallic clack and brief transformer hum.' },
  { id: 'a026', tier: 'standard', points: 3, category: 'Nature', title: 'Distant Rolling Thunder', minMs: 1200, maxMs: 3000, minLufs: -28, maxLufs: -10, minPeak: -16, maxPeak: -0.5, minutes: 20, model: 'standard', why: 'Low-passed brown-noise rumble with multi-peak valley echoes.', summary: 'A low distant thunderclap rolling across hills with organic sub-bass swells and fading rumbles.' },
  { id: 'a027', tier: 'standard', points: 2, category: 'Musical', title: 'Singing Bowl Strike', minMs: 1000, maxMs: 2800, minLufs: -28, maxLufs: -10, minPeak: -16, maxPeak: -0.5, minutes: 18, model: 'standard', why: 'Closely spaced beating partials producing gentle acoustic tremolo.', summary: 'A bronze singing bowl struck with a felt mallet, unfolding into slow shimmering harmonic beats.' },

  // ---- 6 SHOWCASE OPEN SLOTS (a028 - a033, 5-8 points each) ----
  { id: 'a028', tier: 'showcase', points: 5, category: 'Nature', title: 'Coastal Surf Swell and Wash', minMs: 2200, maxMs: 5000, minLufs: -28, maxLufs: -11, minPeak: -15, maxPeak: -0.5, minutes: 35, model: 'heavy', why: 'Dynamic low-pass sweep shaping wave crest, foam crash, and pebble retreat.', summary: 'A full ocean wave rolling onto a shingle beach, cresting with frothy spray and retreating over pebbles.' },
  { id: 'a029', tier: 'showcase', points: 6, category: 'Mechanical', title: 'Clockwork Pendulum and Escapement', minMs: 2200, maxMs: 5000, minLufs: -28, maxLufs: -11, minPeak: -15, maxPeak: -0.5, minutes: 40, model: 'heavy', why: 'Precise tick-tock asymmetry over subtle wooden case resonance and gear whirr.', summary: 'A grandfather clock escapement ticking steadily inside a resonant mahogany case with subtle brass gear motion.' },
  { id: 'a030', tier: 'showcase', points: 6, category: 'Foley', title: 'Blacksmith Forge Ambience', minMs: 2200, maxMs: 5000, minLufs: -28, maxLufs: -11, minPeak: -15, maxPeak: -0.5, minutes: 45, model: 'heavy', why: 'Bellows airflow, crackling coal bed, and distant anvil ring layered cleanly.', summary: 'A vivid workshop vignette combining glowing coal crackle, leather bellows breath, and a clear anvil strike.' },
  { id: 'a031', tier: 'showcase', points: 5, category: 'Nature', title: 'Hollow Limestone Cave Wind', minMs: 2200, maxMs: 5000, minLufs: -28, maxLufs: -11, minPeak: -15, maxPeak: -0.5, minutes: 35, model: 'heavy', why: 'Slow resonant bandpass modulation mimicking subterranean air currents.', summary: 'Deep drifting airflow through a limestone cavern with eerie whistling formants and subtle drip echoes.' },
  { id: 'a032', tier: 'showcase', points: 7, category: 'Nature', title: 'Forest Dawn Chorus Snippet', minMs: 2500, maxMs: 5000, minLufs: -28, maxLufs: -11, minPeak: -15, maxPeak: -0.5, minutes: 50, model: 'heavy', why: 'Multiple distinct FM birdsong phrases placed across stereo width over leaf rustle.', summary: 'Early morning woodland ambience weaving distinct melodic bird calls over soft breeze in the canopy.' },
  { id: 'a033', tier: 'showcase', points: 8, category: 'Musical', title: 'Grand Mechanical Music Box Phrase', minMs: 2500, maxMs: 5000, minLufs: -28, maxLufs: -11, minPeak: -15, maxPeak: -0.5, minutes: 55, model: 'heavy', why: 'Plucked steel-comb arpeggio over tiny wind-up cylinder clicks and resonance.', summary: 'An original eight-bar mechanical music box melody combining glistening steel-tooth plucks with delicate winding mechanism texture.' },
];

const TONAL_SLOTS = new Set(['a002', 'a012', 'a013', 'a021', 'a027', 'a033']);
const BROADBAND_SLOTS = new Set(['a003', 'a008', 'a014', 'a019', 'a022', 'a026', 'a028', 'a031']);
const DYNAMIC_SLOTS = new Set([...TONAL_SLOTS, ...BROADBAND_SLOTS, 'a029', 'a030', 'a032']);

function buildItem(s) {
  const tierLabel = s.tier === 'starter' ? 'Starter' : s.tier === 'standard' ? 'Standard' : 'Showcase';
  const tonal = TONAL_SLOTS.has(s.id);
  const broadband = BROADBAND_SLOTS.has(s.id);
  const dynamic = DYNAMIC_SLOTS.has(s.id);
  const acousticNote = tonal
    ? 'Acoustic floor: dynamic envelope (crest >= 4.5 dB, envelope CV >= 0.08, >= 4/16 active windows) with tonal harmonic structure (spectral flatness <= 0.35).'
    : broadband
      ? 'Acoustic floor: dynamic envelope (crest >= 4.5 dB, envelope CV >= 0.08, >= 4/16 active windows) with broadband texture (spectral flatness >= 0.01).'
      : dynamic
        ? 'Acoustic floor: dynamic envelope (crest >= 4.5 dB, envelope CV >= 0.08, >= 4/16 active windows; rejects steady flat tones and silence padding).'
        : null;
  return {
    item_id: s.id,
    title: s.title,
    brief: [
      `${s.title} (${s.category}, ${tierLabel} tier).`,
      '',
      s.summary,
      '',
      `Upload a rendered PCM WAV file (44100 or 48000 Hz, 16/24/32-bit integer or 32-bit float, 1–2 channels, ${s.minMs}–${s.maxMs} ms) to quarantine via POST /api/desk?action=stage_asset&lease=<lease>, then commit the small JSON manifest at sounds/${s.id}.json.`,
      'Your name on the sound you crafted.',
    ].join('\n'),
    acceptance: [
      `1. Manifest at sounds/${s.id}.json follows loopfunder-asset-manifest-v1 with role "primary-audio", licence CC-BY-4.0, and provenance.attested_original = true.`,
      `2. Quarantined WAV matches manifest sha256 and exact bytes (<= 5 MB).`,
      `3. PCM WAV sample rate 44100 or 48000 Hz, 1–2 channels, duration ${s.minMs}..${s.maxMs} ms.`,
      `4. Peak between ${s.minPeak} and ${s.maxPeak} dBFS (no silence, no clipping), estimated loudness ${s.minLufs}..${s.maxLufs} LUFS, DC offset <= 0.02.`,
      ...(acousticNote ? [`5. ${acousticNote}`] : []),
    ].join('\n'),
    slot_path: `sounds/${s.id}.json`,
    check_kind: 'auto',
    points: s.points,
    depends_on: [],
    spec: {
      tier: s.tier,
      category: s.category,
      sample_rates: [44100, 48000],
      max_channels: 2,
      min_duration_ms: s.minMs,
      max_duration_ms: s.maxMs,
      min_peak_dbfs: s.minPeak,
      max_peak_dbfs: s.maxPeak,
      min_lufs: s.minLufs,
      max_lufs: s.maxLufs,
      max_dc_offset: 0.02,
      ...(dynamic ? { min_crest_db: 4.5, min_env_cv: 0.08, min_active_windows: 4 } : {}),
      ...(tonal ? { max_flatness: 0.35 } : {}),
      ...(broadband ? { min_flatness: 0.01 } : {}),
      max_asset_bytes: 5242880,
    },
    detail: {
      summary: s.summary,
      tier: s.tier,
      effort: { minutes: s.minutes, model: s.model, why: s.why },
      preview: s.seed ? `thumbs/${s.id}.svg` : `thumbs/slot-${s.id}.svg`,
      needs: [
        `PCM WAV (44.1 kHz or 48 kHz, ${s.minMs}–${s.maxMs} ms)`,
        `Loudness ${s.minLufs} to ${s.maxLufs} LUFS, peak <= ${s.maxPeak} dBFS`,
        `Zero clipping, DC offset <= 0.02`,
        `Provenance manifest at sounds/${s.id}.json`,
      ],
    },
  };
}

export function generateItems(dir = ITEMS_DIR) {
  mkdirSync(dir, { recursive: true });
  for (const s of SLOTS) {
    writeFileSync(join(dir, `${s.id}.json`), `${JSON.stringify(buildItem(s), null, 2)}\n`);
  }
  return SLOTS.length;
}

if (import.meta.main) {
  const n = generateItems();
  console.log(`Generated ${n} audio slots in desk/items/ (3 seeds + ${n - 3} open slots).`);
}
