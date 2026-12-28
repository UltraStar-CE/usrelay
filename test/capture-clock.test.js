import test from 'node:test';
import assert from 'node:assert/strict';
import { CaptureClock } from '../public/capture-clock.js';

test('capture time comes from the browser audio clock, including across a worklet reset', () => {
  const clock = new CaptureClock();
  const browserOffsetMs = 2300;
  for (let audioMs = 0; audioMs <= 6500; audioMs += 500) {
    clock.observe(audioMs, audioMs + browserOffsetMs - 0.1, audioMs + browserOffsetMs + 0.1);
  }
  assert.equal(clock.renderTime(6400), 8700);
  assert.equal(clock.renderTimeNearRead(6400, 6500, 8799.9, 8800.1), 8700);
  clock.reset();
  assert.equal(clock.renderTime(6400), null);
  assert.equal(clock.renderTimeNearRead(20, 60, 9000, 9000), 8960);
  assert.equal(clock.renderTimeNearRead(20, 240, 9200, 9200), null);
});

test('contiguous packets keep sample timing through burst delivery, drift and clock refits', () => {
  const clock = new CaptureClock();
  let previous;
  for (let i = 1; i <= 1600; i++) {
    const audio = i * 10;
    // Several callbacks arrive together and the render clock is block-quantized.
    const read = Math.ceil(i / 4) * 40;
    const now = 1000 + read * 1.001 + (i % 8 < 4 ? 7 : -7);
    clock.observe(read, now, now);
    const mapped = clock.renderTimeNearRead(audio, read, now, now);
    if (previous !== undefined) assert.ok(Math.abs(mapped - previous - 10) <= 0.201);
    if (i > 120) assert.ok(Math.abs(mapped - (1000 + audio * 1.001)) < 2);
    previous = mapped;
  }
  // A suspended context must start a new mapping immediately.
  clock.observe(16010, 25000, 25000);
  assert.equal(clock.renderTimeNearRead(16010, 16010, 25000, 25000), 25000);
});
