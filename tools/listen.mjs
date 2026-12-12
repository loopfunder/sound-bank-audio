// Local audition copies. The project inspector owns decoding and all slot checks.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { latchStudy } from './listen-demo.mjs';
import { inspectAudio } from './desk-check/inspectors/audio.mjs';
import { isMainModule, loadProject, readBoundedFile, safeText } from './desk-check/lib/common.mjs';

// Encode equal-length passages as 16-bit PCM. Silence separates A/B comparisons.
// Use the same gain for both so a quiet fold stays quiet.
function render(parts, rate, gain = 1, gap = 0) {
  const channels = parts[0].length;
  const frames = parts[0][0].length;
  const stride = 2 * channels;
  const dataSize = (parts.length * frames + (parts.length - 1) * gap) * stride;
  const wav = Buffer.alloc(44 + dataSize);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(channels, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * stride, 28);
  wav.writeUInt16LE(stride, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(dataSize, 40);
  for (const [part, samples] of parts.entries()) {
    let pos = 44 + part * (frames + gap) * stride;
    for (let i = 0; i < frames; i++) {
      for (const channel of samples) {
        wav.writeInt16LE(Math.round(channel[i] * gain * 32768), pos);
        pos += 2;
      }
    }
  }
  return wav;
}

function foldDown([left, right]) {
  const mono = new Float64Array(left.length);
  let stereoPower = 0;
  let monoPower = 0;
  for (let i = 0; i < mono.length; i++) {
    mono[i] = (left[i] + right[i]) / 2;
    monoPower += mono[i] ** 2;
    stereoPower += (left[i] ** 2 + right[i] ** 2) / 2;
  }
  const change = !stereoPower ? 'silent source' : !monoPower ? 'silent fold'
    : (10 * Math.log10(monoPower / stereoPower)).toFixed(2) + ' dB';
  return { mono, change };
}

function listen(args) {
  const usage = 'Usage: node tools/listen.mjs --demo  or  node tools/listen.mjs path/to/mix.wav';
  if (args.length === 1 && args[0] === '--help') {
    console.log(usage);
    console.log('Writes local repeat and stereo-to-mono comparisons under scratch/. See docs/LISTENING.md.');
    return;
  }
  if (args.length !== 1) throw new Error(usage);
  const { assets } = loadProject(new URL('../desk/project.json', import.meta.url));
  const study = args[0] === '--demo' ? latchStudy() : null;
  const bytes = study ? render([study.latch], study.rate) : readBoundedFile(args[0], assets.max_asset_bytes);
  const source = inspectAudio(bytes, { wavOnly: true, captureSamples: true, allowedSampleRates: [44100, 48000] });
  if (!source.ok) throw new Error(source.reason);

  mkdirSync('scratch', { recursive: true });
  const dir = mkdtempSync(join('scratch', 'listen-'));
  const { samples, peakLinear, peakDbfs, sampleRate, channels, durationMs, dcOffset } = source;
  const gain = peakLinear > 0.8 ? 0.8 / peakLinear : 1;
  const peak = peakLinear ? (peakDbfs > 0 ? '+' : '') + peakDbfs.toFixed(2) + ' dBFS' : 'silent source';
  const edge = fn => Math.max(...samples.map(ch => Math.abs(fn(ch)))).toPrecision(4);
  const first = edge(ch => ch[0]);
  const last = edge(ch => ch.at(-1));
  const wrap = edge(ch => ch[0] - ch.at(-1));
  console.log(`${sampleRate} Hz, ${channels} ch, ${durationMs.toFixed(2)} ms`);
  console.log(`Sample peak ${peak}, max absolute DC ${dcOffset.toPrecision(4)}`);
  console.log(`First ${first}, last ${last}, wrap ${wrap} (full scale = 1)`);
  console.log(`Preview gain ×${gain.toPrecision(4)} · ${dir}`);

  if (study) {
    writeFileSync(join(dir, 'layers.wav'), render([study.contact, study.latch], sampleRate, gain, sampleRate / 4));
    console.log('layers.wav   Bare contact, 250 ms pause, complete latch');
  }
  writeFileSync(join(dir, 'repeat.wav'), render([samples, samples], sampleRate, gain));
  console.log('repeat.wav   Two plays with no gap');
  if (channels === 2) {
    const { mono, change } = foldDown(samples);
    writeFileSync(join(dir, 'mono.wav'), render([samples, [mono, mono]], sampleRate, gain, sampleRate / 4));
    console.log('mono.wav     Stereo, 250 ms pause, mono (' + change + ')');
  }
}

if (isMainModule(import.meta)) {
  try { listen(process.argv.slice(2)); }
  catch (error) { console.error(safeText(error.message)); process.exitCode = 1; }
}
