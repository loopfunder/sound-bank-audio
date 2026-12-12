// Facts listed under the player for a ready piece. Pure functions, no DOM and no network.
//
// Policy:
// - Measured numbers come from one place only: `audio.stats` in the built registry, which the
//   trusted build fills from the project checker. Nothing is read from the manifest, the
//   provenance block or any other field a contributor writes, and nothing is estimated.
// - A row whose number is missing is left out. No placeholder text is printed.
// - When the registry has no duration, the player may show the duration the browser itself
//   reports for the audio element (see `mediaDurationMs`). That row is marked `data-source="media"`.
// - Sample rate, loudness and peak cannot be read from an audio element, so they are never
//   derived in the browser.

const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const isPositive = (value) => isNumber(value) && value > 0;
const isText = (value) => typeof value === 'string' && value.length > 0;

export function registryFacts(audio) {
  const st = audio.stats !== null && typeof audio.stats === 'object' && !Array.isArray(audio.stats) ? audio.stats : {};
  const rows = [
    { label: 'Crafted by', value: audio.seed ? `${audio.author} (seed)` : audio.author },
    { label: 'Licence', value: audio.licence },
  ];
  const missing = [];

  if (isPositive(st.duration_ms)) rows.push({ label: 'Duration', value: `${st.duration_ms} ms` });
  else missing.push('duration');

  if (isPositive(st.sample_rate)) {
    rows.push({ label: 'Sample rate', value: isPositive(st.bits_per_sample) ? `${st.sample_rate} Hz · ${st.bits_per_sample}-bit` : `${st.sample_rate} Hz` });
  } else missing.push('sample rate');

  if (isPositive(st.channels)) {
    rows.push({ label: 'Channels', value: st.channels === 1 ? '1 (mono)' : st.channels === 2 ? '2 (stereo)' : String(st.channels) });
  }

  if (isNumber(st.lufs)) rows.push({ label: 'Loudness', value: `${st.lufs} LUFS` });
  else missing.push('loudness');

  if (isNumber(st.peak_dbfs)) {
    rows.push({ label: 'Peak / DC', value: isNumber(st.dc_offset) ? `${st.peak_dbfs} dBFS · DC ${st.dc_offset}` : `${st.peak_dbfs} dBFS` });
  } else missing.push('peak');

  if (isNumber(st.rms_db)) {
    rows.push({ label: 'RMS', value: `${st.rms_db} dBFS` });
  }

  const origin = audio.provenance?.origin;
  const generator = audio.provenance?.generator;
  if (isText(origin)) {
    rows.push({ label: 'Origin', value: isText(generator) ? `${origin} (${generator})` : origin });
  } else if (isText(generator)) {
    rows.push({ label: 'Generator', value: generator });
  }
  rows.push({ label: 'SHA-256', value: `${audio.sha256.slice(0, 16)}...` });

  return { rows, missing, needsMediaDuration: missing.includes('duration') };
}

// Keep the publisher's exact credit. A cached catalog can lag a replacement
// WAV or a maker correction, even when the slot ID stays the same.
export function verifiedCredit(sound, catalog) {
  if (catalog?.project?.slug !== 'sound-bank-audio' || !Array.isArray(catalog.sounds)) return null;
  const audio = sound?.audio;
  if (sound?.status !== 'ready' || !audio || !/^[a-f0-9]{64}$/.test(audio.sha256)) return null;
  const row = catalog.sounds.find(entry => entry?.id === sound.id);
  if (!row || row.title !== sound.title || row.files?.wav?.sha256 !== audio.sha256 ||
      row.maker !== audio.author || row.licence !== audio.licence) return null;
  return isText(row.credit) && row.credit.trim() ? row.credit : null;
}

// `seconds` is HTMLMediaElement.duration. It is NaN before metadata loads and Infinity for a
// stream with no known length. Only a real, positive length becomes a number on the page.
export function mediaDurationMs(seconds) {
  if (!isPositive(seconds)) return null;
  const ms = Math.round(seconds * 1000);
  return ms >= 1 ? ms : null;
}

// Where a browser-read duration row goes: the place the registry duration would have had.
export function mediaDurationIndex(rows) {
  return rows.findIndex((row) => row.label === 'Licence') + 1;
}

// One short line that says where a browser-read duration came from and what is not measured.
export function unmeasuredNote(missing, hasMediaDuration) {
  const fromMedia = hasMediaDuration && missing.includes('duration');
  const absent = missing.filter((name) => !(fromMedia && name === 'duration'));
  const parts = [];
  if (fromMedia) parts.push('Duration is read from the audio file by your browser.');
  if (absent.length) {
    const list = absent.length > 1 ? `${absent.slice(0, -1).join(', ')} or ${absent.at(-1)}` : absent[0];
    parts.push(`This bank publishes no measured ${list} for this piece.`);
  }
  return parts.length ? parts.join(' ') : null;
}
