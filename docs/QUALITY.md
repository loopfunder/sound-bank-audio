# Sound Bank Audio Quality Checks

Every submitted audio asset is decoded and inspected inside an isolated, network-free container using `tools/desk-check/inspectors/audio.mjs` and `tools/desk-check/audio-asset.mjs`.

Try the [illustrated listening guide](LISTENING.md) to hear a sound in layers and audition your own WAV locally.

## Objective checks

Every slot in `desk/items/<id>.json` declares numeric bounds in `spec` that the binary inspector enforces deterministically:

1. **Hash and byte integrity**: the fetched quarantine object matches the manifest `sha256` and `bytes` byte-for-byte.
2. **Container and PCM validation**: valid RIFF/WAVE header, supported PCM format (`1` = 16/24/32-bit int PCM, `3` = 32-bit IEEE float PCM), aligned `data` chunk frames, zero non-finite samples.
3. **Sample rate and channels**: sample rate is within `spec.sample_rates` (`44100` or `48000` Hz) and channel count does not exceed `spec.max_channels`.
4. **Duration window**: total decoded duration in milliseconds falls within `[min_duration_ms, max_duration_ms]`.
5. **Peak ceiling and silence floor**: peak sample magnitude in dBFS falls within `[min_peak_dbfs, max_peak_dbfs]` (default `-24` to `-0.5` dBFS), rejecting both silence and clipping.
6. **Loudness window**: the full-clip, unweighted RMS estimate (`-0.691 + 10 × log10(mean square)`) falls within `[min_lufs, max_lufs]`. The slot thresholds are calibrated to this estimate.
7. **DC offset limit**: the absolute mean sample value in each channel does not exceed `max_dc_offset` (default `0.02`).
8. **Audible signal**: at least 1 ms of frames must reach −60 dBFS in some channel, and the clip must pass a check for energy concentrated near the Nyquist frequency.
9. **Seed reuse**: the checker compares decoded channels against the published seeds to catch exact reuse and close copies after common edits. All three original seed files remain valid in their own slots.
10. **Waveform summary**: the inspector computes a 64-bin envelope from the highest absolute sample across channels. Measurements are rounded for display after checking the limits.

A maintainer must listen for the slot brief and review the originality declaration before authorizing publication. Technical measurements and seed matching leave unrelated tones, rearranged clips, and misrepresented provenance possible.

## Rejection reasons

Submissions fail with a single clear, sanitized reason when any check fails:
- `invalid audio: ...` or `unsupported audio format`
- `audio duration ... ms is shorter than minimum ...` or `exceeds maximum ...`
- `sample rate ... Hz is not allowed` or `channel count ... exceeds limit ...`
- `audio peak ... dBFS clips above ceiling ...` or `is too quiet or silent`
- `integrated loudness ... LUFS is below minimum ...` or `exceeds maximum ...`
- `DC offset ... exceeds limit ...`
- `audio SHA-256 ... does not match` or `audio size ... does not match`
