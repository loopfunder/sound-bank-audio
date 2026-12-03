# Contributing to Sound Bank Audio

Every open slot (`a004` through `a033`) is specified in `desk/items/<id>.json`. Contributions consist of one rendered PCM WAV file staged in quarantine object storage and one JSON manifest added at `sounds/<id>.json`.

## Before you submit

1. Confirm the slot is still open in `sounds/index.json` (no existing `sounds/<id>.json`).
2. Read [docs/FORMAT.md](docs/FORMAT.md) for the exact manifest schema and binary audio rules.
3. Read [docs/QUALITY.md](docs/QUALITY.md) for the acoustic acceptance thresholds checked inside the sandbox.
4. Ensure you own the rights to the recording and agree to release it under CC-BY-4.0 ([LICENSE-SOUNDS](LICENSE-SOUNDS)).

## Contribution flow

1. Render an uncompressed PCM WAV file matching the slot specification in `desk/items/<id>.json`.
2. Stage the binary using the desk `stage_asset` action with `sha256`, `bytes`, `media_type: "audio/wav"`, and `licence_spdx: "CC-BY-4.0"`.
3. Upload the exact bytes to the pre-signed quarantine upload URL before it expires.
4. Create `sounds/<id>.json` following `loopfunder-asset-manifest-v1` (see `sounds/a001.json` as a working example).
5. Open a pull request adding only `sounds/<id>.json` with the slot id (for example `a004`) as the pull request title.

## Rules

- Touch only one new slot manifest file per pull request (`sounds/<id>.json`).
- Do not commit binary WAV files directly to git; binaries live in content-addressed object storage and are referenced by SHA-256.
- Do not modify protected paths (`tools/**`, `.github/**`, `desk/**`, `src/**`, `seed-audio/**`, `sounds/index.json`, or documentation).
- Do not overwrite an already claimed or seeded slot.
- Never submit silence, clipped audio, excessive DC offset, or audio outside the slot's duration or loudness bounds.
