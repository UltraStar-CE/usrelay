export const defaultMicThreshold = 10;

export function micThresholdPercent(value) {
  return Number.isFinite(value) ? Math.max(0, Math.min(25, Math.round(value))) : defaultMicThreshold;
}

export function lyricFrameKind(track, startUs, endUs) {
  const notes = track?.notes;
  if (!notes?.length || startUs < notes[0].startUs || !(endUs > startUs)) return null;
  const lastEnd = notes[notes.length - 1].endUs;
  if (endUs > Math.max(lastEnd, track.restUntilUs || 0)) return null;
  for (const note of notes) {
    if (startUs >= note.endUs || endUs <= note.startUs) continue;
    return note.pitched === true && startUs >= note.startUs && endUs <= note.endUs ? 'singing' : null;
  }
  return 'rest';
}

function percentile(histogram, count, fraction) {
  const rank = Math.ceil(count * fraction);
  let seen = 0;
  for (let i = 0; i < histogram.length; i++) {
    seen += histogram[i];
    if (seen >= rank) return i;
  }
}

export function createMicThreshold() {
  // Tenths of a percent keep quiet inputs distinct from digital silence.
  const singing = new Uint32Array(1001);
  const rest = new Uint32Array(1001);
  const ambient = new Float32Array(50);
  let ambientCount = 0;
  let sung = 0, rested = 0;
  let value = defaultMicThreshold;
  return {
    get value() { return value; },
    reset(keepThreshold = false) {
      singing.fill(0);
      rest.fill(0);
      sung = rested = 0;
      if (!keepThreshold) {
        ambientCount = 0;
        value = defaultMicThreshold;
      }
    },
    observe(kind, peak, browserGain = false) {
      if (kind === null || !Number.isFinite(peak)) return;
      if (kind === 'ambient') {
        ambient[ambientCount++ % ambient.length] = peak;
        return;
      }
      const bin = Math.min(1000, Math.max(0, Math.floor(peak * 1000)));
      if (kind === 'singing') { singing[bin]++; sung++; }
      else { rest[bin]++; rested++; }
      // On a quiet mic, waiting several seconds for the first rests can
      // discard the entire first line. Require a sustained rise above the
      // preceding 250-500 ms. A late attack may leave the first few
      // packets quiet, so retry during the first second of pitched notes.
      if (kind === 'singing' && sung <= 100 && sung % 25 === 0 && ambientCount >= 25) {
        // A single handling click should not mask the first line. Quiet
        // syllables can occupy the first nonzero 0.1% bin on Android.
        const levels = ambient.slice(0, ambientCount).sort();
        const background = levels[Math.ceil(levels.length * 0.9) - 1] * 1000;
        const signal = percentile(singing, sung, 0.75);
        if (signal >= 1 && signal < 10 * value && signal > 3 * background)
          value = Math.max(1, Math.ceil(2 * background), Math.round(signal / 4)) / 10;
      }
      // A packet represents 10 ms. Wait for evidence before using a percentile.
      if (sung < 200 || (rested < 50 && sung < 400)) return;
      if ((sung + rested) % 25) return;
      if (browserGain && rested < 50) return;
      const voice = percentile(singing, sung, 0.10);
      const noise = rested >= 50 ? percentile(rest, rested, 0.90) : voice;
      // Only a deliberate manual choice of 0% should pass every nonzero sample.
      const target = noise < voice ? (noise + voice) / 2 : voice;
      value = target < 10 ? Math.max(1, Math.round(target)) / 10 : micThresholdPercent(target / 10);
      // Browser AGC raises room noise during pauses. Keep 6 dB above
      // typical rests, ignoring short transients and late syllables.
      if (browserGain) {
        const background = percentile(rest, rested, 0.50) / 10;
        value = Math.max(value, Math.min(defaultMicThreshold, Math.ceil(2 * background)));
      }
    }
  };
}

export function micGate(peak, thresholdPercent, boost) {
  if (peak === 0) return 1;
  const threshold = thresholdPercent / 100;
  if (peak >= threshold) return 2;
  if (!boost && peak * 2 >= threshold) return 3;
  return 1;
}
