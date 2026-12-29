/*
 * SPDX-License-Identifier: GPL-2.0-or-later
 * JavaScript port of TCaptureBuffer's phone CAMDF path in UltraStar Community
 * Edition, derived from UltraStar Deluxe. Copyright the respective developers.
 * https://github.com/UltraStar-CE/USCE/blob/8d9774dead06f943e74a9e8a794310d5c3003afa/src/base/URecord.pas
 * See /pitch-COPYRIGHT.txt for authorship and /pitch-LICENSE.txt for terms.
 * Distributed without warranty.
 */

// UPhoneAudio.pas. Below (1) never opens the gate.
const unknown = 0, above = 2, recoverable = 3;

// C2 through C6 inclusive. The phone input is always 48 kHz mono S16.
const delays = Array.from({length: 49}, (_, tone) => {
  const frequency = 440 * 2 ** ((tone - 33) / 12);
  const period = 48000 / frequency;
  const delay = Math.trunc(period);
  return {delay, fraction: period - delay, lag: Math.round(period)};
});

function camdf(samples) {
  const count = samples.length;
  const mask = count - 1;
  let minimum = Infinity;
  let best = -1;
  for (let tone = 0; tone < delays.length; ++tone) {
    const {delay, fraction} = delays[tone];
    let sum = 0;
    for (let i = 0; i < count; ++i) {
      const delayed = (1 - fraction) * samples[(i + delay) & mask] +
        fraction * samples[(i + delay + 1) & mask];
      sum += Math.abs(delayed - samples[i]);
    }
    // ArrayIndexOfMinimum breaks ties in favor of the higher tone.
    const correlation = sum / count;
    if (correlation <= minimum) {
      minimum = correlation;
      best = tone;
    }
  }
  // Match URecord.ResolveRepeatedPeriod. Test shorter periods on the
  // central half, away from adjacent notes and the circular seam.
  if (best + 12 >= delays.length) return best;
  const first = count / 4, stop = count - first;
  let mean = 0;
  for (let i = first; i < stop; ++i) mean += samples[i];
  mean /= stop - first;
  let budget = 0;
  for (let i = first; i < stop; ++i) budget += Math.abs(samples[i] - mean);
  if (!budget) return best;
  budget *= 0.01;
  for (let n = 16; n >= 2; --n) {
    const tone = best + Math.round(12 * Math.log2(n));
    if (tone >= delays.length) continue;
    const lag = (delays[best].delay + delays[best].fraction) / n;
    const d = Math.trunc(lag), fraction = lag - d;
    let error = 0;
    for (let i = first; i + d + 1 < stop; ++i) {
      error += Math.abs((1 - fraction) * samples[i + d] + fraction * samples[i + d + 1] - samples[i]);
      if (error > budget) break;
    }
    if (error <= budget) return tone;
  }
  return best;
}

// Boost feedback uses the rounded lag without circular wrap or interpolation.
function periodic(samples, lag) {
  let magnitude = 0, difference = 0;
  for (let i = lag; i < samples.length; ++i) {
    magnitude += Math.abs(samples[i]) + Math.abs(samples[i - lag]);
    difference += Math.abs(samples[i] - samples[i - lag]);
  }
  return magnitude > 0 && difference * 3 < magnitude;
}

// Pass the aggregate phone gate for the window and the normalized game
// threshold. Browser gain has already been applied to the incoming PCM.
export function analyzePitch(samples, gate, threshold, measureBoost = true) {
  if (!(samples instanceof Int16Array)) throw new TypeError('Expected mono S16 PCM');
  if (samples.length !== 4096 && samples.length !== 2048) {
    throw new RangeError('Expected 4096 or 2048 samples');
  }
  let peak = 0;
  for (let i = 0; i < samples.length; ++i) peak = Math.max(peak, Math.abs(samples[i]));
  const volume = peak / 32768;
  const aboveHalf = measureBoost && volume > 0.5;
  let toneAbs = -1, recoverableTone = -1;
  if (peak > 0 && (gate === above || (gate === unknown && volume >= Math.fround(threshold)))) {
    toneAbs = camdf(samples);
  } else if (measureBoost && gate === recoverable && peak > 0) {
    const tone = camdf(samples);
    if (periodic(samples, delays[tone].lag)) recoverableTone = tone % 12;
  }
  return {toneAbs, valid: toneAbs >= 0, recoverableTone, aboveHalf, peak};
}
