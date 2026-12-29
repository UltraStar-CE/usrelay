import assert from 'node:assert/strict';
import test from 'node:test';
import {analyzePitch} from '../public/usce-pitch.mjs';
import {micGate} from '../public/mic-threshold.js';

function sine(count, hz, amplitude) {
  return Int16Array.from({length: count}, (_, i) =>
    Math.round(amplitude * Math.sin(2 * Math.PI * hz * i / 48000)));
}

test('CAMDF returns the raw C2-C6 index for normal and short phone windows', () => {
  for (const count of [4096, 2048]) {
    for (let tone = 0; tone <= 48; ++tone) {
      const pcm = sine(count, 440 * 2 ** ((tone - 33) / 12), 4096);
      // At these low frequencies the short circular window favors C6.
      const expected = count === 2048 && [0, 3, 4].includes(tone) ? 48 : tone;
      assert.equal(analyzePitch(pcm, 2, 0.1).toneAbs, expected, `tone ${tone}, ${count} samples`);
    }
  }
});

test('a detuned 550 Hz note is not a 110 Hz note with five cycles per period', () => {
  for (const count of [2048, 4096]) {
    const pcm = sine(count, 550, 8192);
    assert.equal(analyzePitch(pcm, 2, 0).toneAbs, 37);
    const transition = pcm.slice();
    transition.set(sine(count / 8, 330, 8192));
    assert.equal(analyzePitch(transition, 2, 0).toneAbs % 12, 1);
    const bass = sine(count, 110, 8192);
    for (let i = 0; i < count; ++i) pcm[i] += bass[i];
    assert.equal(analyzePitch(pcm, 2, 0).toneAbs, 9);
  }
});

test('only an unknown gate consults the game threshold, and silence stays invalid', () => {
  const pcm = new Int16Array(4096);
  for (const gate of [0, 1, 2, 3]) {
    assert.deepEqual(analyzePitch(pcm, gate, 0), {
      toneAbs: -1, valid: false, recoverableTone: -1, aboveHalf: false, peak: 0,
    });
  }
  // A nonzero constant signal ties all 49 candidates. The last one wins.
  pcm.fill(8192);
  assert.equal(analyzePitch(pcm, 0, 0.25).toneAbs, 48);
  assert.equal(analyzePitch(pcm, 0, 0.30).valid, false);
  assert.equal(analyzePitch(pcm, 2, 0.30).valid, true);
  assert.equal(analyzePitch(pcm, 1, 0).valid, false);
});

test('a recoverable tone gives boost feedback in pitch classes only', () => {
  const pcm = sine(4096, 440, 2048);
  const gate = micGate(2048 / 32768, 10, false);
  assert.deepEqual(analyzePitch(pcm, gate, 0.05), {
    toneAbs: -1, valid: false, recoverableTone: 9, aboveHalf: false, peak: 2048,
  });
  assert.equal(analyzePitch(pcm, gate, 0.05, false).recoverableTone, -1);
  assert.equal(analyzePitch(pcm, micGate(2048 / 32768, 10, true), 0.05).recoverableTone, -1);
});

test('fractional CAMDF picks a raw minimum even for aperiodic PCM, boost rejects it', () => {
  let seed = 123456;
  const pcm = Int16Array.from({length: 4096}, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    return seed >> 16;
  });
  assert.equal(analyzePitch(pcm.subarray(0, 2048), 2, 0.1).toneAbs, 32);
  assert.equal(analyzePitch(pcm, 2, 0.1).toneAbs, 15);
  assert.equal(analyzePitch(pcm, 3, 0.1).recoverableTone, -1);
});

test('meter uses the absolute peak of the selected window and a strict half threshold', () => {
  const pcm = new Int16Array(4096);
  const window = pcm.subarray(2048);
  pcm[0] = -32768;
  pcm[4095] = -16384;
  assert.equal(analyzePitch(window, 1, 0).aboveHalf, false);
  pcm[4095] = -16385;
  assert.equal(analyzePitch(window, 1, 0).aboveHalf, true);
  assert.deepEqual(analyzePitch(pcm, 1, 0, false), {
    toneAbs: -1, valid: false, recoverableTone: -1, aboveHalf: false, peak: 32768,
  });
});

test('rejects non-S16 input and window lengths incompatible with the circular mask', () => {
  assert.throws(() => analyzePitch(new Float32Array(4096), 2, 0.1), TypeError);
  assert.throws(() => analyzePitch(new Int16Array(3000), 2, 0.1), RangeError);
});
