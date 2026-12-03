# Sound Bank Audio

Sound Bank Audio is an open catalog of 33 rendered PCM WAV sound effects for games, user interfaces, and interactive media. Every accepted slot ships as a real lossless audio file staged in content-addressed object storage, paired with a small JSON manifest checked in an isolated, network-free sandbox before promotion.

Your name on the sound you crafted.

## Catalog

- **33 slots** across 3 difficulty tiers:
  - **Starter** (`a001`–`a015`): clean chimes, clicks, footsteps, and alerts
  - **Standard** (`a016`–`a027`): layered transitions, mechanical latches, and organic Foley
  - **Showcase** (`a028`–`a033`): multi-stage ambient beds, swells, and resonant fanfares
- **3 starter seeds** (`a001`, `a002`, `a003`) are live now with real rendered PCM WAV files in `seed-audio/` and manifests in `sounds/`.
- **30 open slots** (`a004`–`a033`) are ready for contributors.

## How it works

1. Read the slot specification in `desk/items/<id>.json` (duration range, peak ceiling, loudness window, sample rate, and channel count).
2. Render a clean uncompressed PCM WAV file (`audio/wav`) that fits the slot brief and acoustic bounds.
3. Stage the binary via the Rung 2 asset desk action (`stage_asset`) to receive a content-addressed SHA-256 receipt in quarantine storage.
4. Submit a pull request adding `sounds/<id>.json` referencing that exact SHA-256 hash, byte size, media type, attribution credit, and license (`CC-BY-4.0`).
5. The automated `desk-check` workflow fetches only the manifest-listed hash from quarantine, cuts network access, runs the binary audio inspector inside a pinned rootless container, and verifies duration, sample rate, channels, peak dBFS, DC offset, loudness (LUFS), and clip margins.
6. Only after the technical check and slot review accept the submission does the post-verdict promotion step copy the verified bytes from quarantine to the public cookie-less asset origin.

## Local verification

```bash
npm test
```

Check a single local manifest and WAV pair against its slot specification:

```bash
npm run check -- sounds/a001.json
```

For a new slot, put a copy of the WAV at `scratch/assets/<sha256>` before running the same command with your manifest path.

## Licensing

- Code and tooling: Apache-2.0 ([LICENSE](LICENSE))
- Sound recordings and manifests: CC-BY-4.0 ([LICENSE-SOUNDS](LICENSE-SOUNDS))

## Help build this project

Browse open slots and submit work at https://loopfunder.com/help-build/sound-bank-audio.
