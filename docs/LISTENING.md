# Listen before you submit

Hide the title and play your sound. What happened? What was it made of? Play it twice in a row. A clipped ending, a missing beat or a stray click gives you a specific edit to try.

## Three sounds, three decisions

Select a title or image, then press play. Read each spectrogram left to right, with high frequencies at the top. Each image has its own brightness scale. Compare shapes and timing across sounds.

### [Still Water · Felt on Bronze](https://loopfunder.github.io/sound-bank-audio/#a027) · 2.795 s

[![One bright onset gives way to horizontal bands that dim, brighten and fade.](../thumbs/a027-spectrogram.png)](https://loopfunder.github.io/sound-bank-audio/#a027)

**Let one strike keep moving.** Around 1.2 s the ring swells again without another hit. The score uses seven pairs of nearby pitches. The lowest two are just 0.81 Hz apart.

Mute the impact in your own sound. Can you still recognize the material from the decay?

### [Four Ticks in a Mahogany Case](https://loopfunder.github.io/sound-bank-audio/#a029) · 4 s

[![Four narrow attacks a second apart, each leaving a short low resonance.](../thumbs/a029-spectrogram.png)](https://loopfunder.github.io/sound-bank-audio/#a029)

**Keep time without copying the same tick.** The strongest contacts land near 0.14, 1.15, 2.14 and 3.15 s. Alternate strokes differ in pitch. Listen for a quieter second click and the low ring of the case.

Count from tick four back to tick one. Does it still feel like a second? Even a loop with no jump in sample value can stumble.

### [A Key for the Little Wren](https://loopfunder.github.io/sound-bank-audio/#a033) · 4.995 s

[![A short wind-up precedes a sequence of pitched bands and a long final chord.](../thumbs/a033-spectrogram.png)](https://loopfunder.github.io/sound-bank-audio/#a033)

**Leave time for the ending.** A ratchet winds up before the first pluck at about 0.12 s. At 3.87 s the last of eight bars begins. Four staggered notes form a D major chord, with about a second left for it to ring.

If your mechanism obscures the tune, lower that layer or move a click just ahead of a note.

All three examples by `~loopfunder-team` for Sound Bank Audio · [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/). Each player has a **Copy credit** button.

## Build a cabinet latch by ear

Run this offline study from the repository root with Node 22 or later. It needs no samples or extra packages.

```sh
node tools/listen.mjs --demo
```

Open **layers.wav** in the new `scratch/listen-…/` folder printed by the command. Keep the playback volume fixed. The [study](../tools/listen-demo.mjs) plays two takes with the same opening contact at the same gain.

| Time in the file | What to listen for |
| --- | --- |
| 0.060 s | A bare metal click. |
| 1.060 s | The same click, now followed 6 ms later by the wooden case. |
| 1.103–1.135 s | Five short noise bursts trace the slide. |
| 1.148 s | The spring catches. A lower knock and two small rebounds follow. |

Which layer makes the object feel heavy? In your own sound, try moving the return later while keeping its level fixed. Listen for the point where a single action becomes two.

## Check the final WAV

Replace the example path with your uncompressed [project-format WAV](FORMAT.md#binary-wav-requirements).

```sh
node tools/listen.mjs path/to/mix.wav
```

The command creates 16-bit copies at the source sample rate in a fresh folder. Nothing plays or uploads automatically. The original stays untouched. Demo mode uses the complete latch.

- **repeat.wav** joins two plays with no fade or gap. Listen at the midpoint for a click or a broken rhythm. To test overlapping hits, retrigger the original in the player before it ends.
- **mono.wav** plays stereo, pauses for 250 ms, then sends `(L + R) / 2` to both channels. Listen for a disappearing detail or a hollow tone. Mono inputs only need the repeat file.

Readings describe the source. One shared gain limits previews to 0.8 of full scale without boosting quiet sounds. Replay the original for very quiet details.

| Reading | How to use it |
| --- | --- |
| Sample peak and DC | These show the highest sample magnitude and largest absolute channel mean. They can miss earlier clipping and peaks between samples. |
| First, last and wrap | Largest absolute start value, end value and end-to-start jump across channels. Full scale is 1. A small jump can hide a slope change. |
| Mono change | Folded power compared with mean channel power over the whole clip, in dB. A silent fold means cancellation. Silence in both channels gives no ratio. |

For the clock, the wrap is zero and the mono change is −0.12 dB. Neither number tells you whether every tick survived. Listen through the join.

Use the [slot checks](QUALITY.md) for technical acceptance. Stage only your final original WAV and use its exact byte count and SHA-256 in the [manifest](FORMAT.md). Keep listening copies local.
