// A cabinet latch in two stages. No recorded material or audio libraries.
// Each mode is [frequency in Hz, level, decay time in ms].
export function latchStudy() {
  const rate = 48000;
  const contact = [new Float32Array(rate * 0.75), new Float32Array(rate * 0.75)];
  let seed = 271;

  function strike(out, ms, pan, grit, modes) {
    const start = Math.round(ms * rate / 1000);
    const left = Math.sqrt(1 - pan);
    const right = Math.sqrt(1 + pan);
    let last = 0;
    for (let i = start; i < out[0].length; i++) {
      const t = (i - start) / rate;
      seed = (1664525 * seed + 1013904223) >>> 0;
      const noise = seed / 2 ** 32 - 0.5;
      let hit = grit * (noise - last) * Math.exp(-t / 0.005);
      last = 0.72 * last + 0.28 * noise;
      const bend = -0.5 * Math.exp(-t * 260);
      for (const [hz, level, decay] of modes) {
        hit += level * Math.sin(2 * Math.PI * hz * t + bend) * Math.exp(-1000 * t / decay);
      }
      hit *= (1 - Math.exp(-t / 0.00025)) * Math.min(1, (out[0].length - 1 - i) / (rate * 0.02));
      out[0][i] += hit * left;
      out[1][i] += hit * right;
    }
  }

  // The first contact is identical in both takes.
  strike(contact, 60, -0.16, 0.85, [[4023, 0.082, 4], [2638, 0.17, 7], [1395, 0.105, 10]]);

  // A wooden case follows six milliseconds later. Short bursts trace the slide.
  const latch = contact.map(ch => ch.slice());
  strike(latch, 66, 0, 0.16, [[155, 0.22, 24], [296, 0.15, 22], [442, 0.10, 19], [716, 0.09, 11]]);
  strike(latch, 82, -0.12, 0.22, [[973, 0.047, 15], [1730, 0.084, 5]]);
  for (let i = 0; i < 5; i++) strike(latch, 103 + 8 * i, 0.08, 0.04 + 0.02 * i, []);

  // A softer return has its own pitch, weight and settling time.
  const catchMs = 148;
  strike(latch, catchMs, 0.15, 0.51, [[3370, 0.03, 6], [2113, 0.09, 10], [1460, 0.07, 12]]);
  strike(latch, catchMs + 4, 0.02, 0.12, [[108, 0.2, 32], [173, 0.13, 29], [247, 0.11, 21], [512, 0.05, 17]]);
  strike(latch, catchMs + 15, 0.2, 0.18, [[938, 0.08, 9], [2100, 0.06, 7]]);
  strike(latch, catchMs + 35, 0.16, 0.07, [[1225, 0.03, 11]]);

  // Slightly different reflection times in the two channels.
  for (const [side, channel] of latch.entries()) {
    const delay = 449 + side * 73;
    for (let i = delay; i < channel.length; i++) channel[i] -= 0.29 * channel[i - delay];
  }
  return { rate, contact, latch };
}
