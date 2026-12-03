# Sound Bank Audio Format

Each slot `a001` through `a033` is claimed by adding a single UTF-8 JSON manifest at `sounds/<id>.json` (maximum `16384` bytes). Use UTF-8 without a byte-order mark and unique JSON keys. The tables list all supported fields.

## Manifest schema (`loopfunder-asset-manifest-v1`)

```json
{
  "format": "loopfunder-asset-manifest-v1",
  "slot": "a001",
  "title": "Crisp Wooden UI Click",
  "licence": "CC-BY-4.0",
  "provenance": {
    "origin": "synthesized",
    "generator": "sound-bank-audio-dsp-v1",
    "notes": "Deterministic woody damped transient synthesized at 44.1 kHz.",
    "attested_original": true
  },
  "assets": [
    {
      "role": "primary-audio",
      "sha256": "1e8bb9b90f1bd6489e0a602716db00db2c1d500fad6fc91086fc7b4e9116190b",
      "bytes": 22976,
      "media_type": "audio/wav",
      "licence": "CC-BY-4.0",
      "filename": "a001.wav"
    }
  ]
}
```

### Top-level fields

| Field | Type | Rules |
| --- | --- | --- |
| `format` | string | Must equal `"loopfunder-asset-manifest-v1"`. |
| `slot` | string | Must match the slot filename id (`a001`–`a033`). |
| `title` | string | One printable line describing the sound, 1–100 Unicode code points after trimming. |
| `licence` | string | Must be an approved licence identifier (`"CC-BY-4.0"`). |
| `provenance` | object | Must declare `attested_original: true` and a string `origin` chosen from `synthesized`, `rendered`, `recorded`, `procedural`, `captured`, or `public-domain-archive`. Optional `generator` is one line of text and optional `notes` may span several lines. |
| `assets` | array | Must contain exactly 1 asset entry for this project. |

### Asset entry fields

| Field | Type | Rules |
| --- | --- | --- |
| `role` | string | Must equal `"primary-audio"`. |
| `sha256` | string | Lowercase 64-character hexadecimal SHA-256 digest of the WAV bytes. |
| `bytes` | integer | Exact byte length of the WAV file (`<= 5242880` bytes). |
| `media_type` | string | Must equal `"audio/wav"`. |
| `licence` | string | Must equal `"CC-BY-4.0"`. |
| `filename` | string | 1–96 ASCII characters. Start with a letter or digit. The remaining characters may also include dots, underscores, and hyphens. Consecutive dots and trailing dots are forbidden. |

## Binary WAV requirements

- Container: standard RIFF/WAVE (`RIFF....WAVE`) whose declared size matches the file. Include one `fmt ` chunk before one `data` chunk, consistent byte rate and block alignment, and a zero padding byte after each odd-size chunk. A `fact` chunk, when present, must match the frame count. Use a single continuous sample stream without alternate playback lists.
- Encoding: uncompressed PCM (`audioFormat = 1` for 16-bit, 24-bit, or 32-bit integer PCM, or `audioFormat = 3` for 32-bit IEEE float PCM).
- Sample rate: `44100` Hz or `48000` Hz (as specified in `desk/items/<id>.json` `spec.sample_rates`).
- Channels: mono (`1`) or stereo (`2`), bounded by `spec.max_channels`.
- Maximum file size: `5242880` bytes (5 MiB).
- Whole sample frames only, no truncated chunks, and no NaN or infinite float samples.
