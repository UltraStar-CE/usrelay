import assert from 'node:assert/strict';
import test from 'node:test';
import {createMicThreshold, lyricFrameKind, micGate, micThresholdPercent} from '../public/mic-threshold.js';
import {NativePcmSender} from '../public/native-pcm.js';

test('known lyric coverage distinguishes pitched notes, gaps and unknown audio', () => {
  const track = {
    notes: [
      {startUs: 10000, endUs: 50000, pitched: true},
      {startUs: 90000, endUs: 150000, pitched: false},
    ],
    restUntilUs: 225000,
  };
  assert.equal(lyricFrameKind(track, 0, 10000), null);
  assert.equal(lyricFrameKind(track, 10000, 20000), 'singing');
  assert.equal(lyricFrameKind(track, 40000, 60000), null);
  assert.equal(lyricFrameKind(track, 60000, 70000), 'rest');
  assert.equal(lyricFrameKind(track, 110000, 120000), null);
  assert.equal(lyricFrameKind(track, 190000, 200000), 'rest');
  assert.equal(lyricFrameKind(track, 225000, 235000), null);
});

test('auto threshold uses the two percentiles, ignores overlap and waits for data', () => {
  const threshold = createMicThreshold();
  const observe = (kind, n, peak) => {
    for (let i = 0; i < n; ++i) threshold.observe(kind, peak);
  };
  observe('singing', 199, 0.2);
  observe('rest', 76, 0.04);
  assert.equal(threshold.value, 10);
  observe('singing', 1, 0.2);
  observe('rest', 24, 0.04);
  assert.equal(threshold.value, 12);
  threshold.reset(true);
  assert.equal(threshold.value, 12);
  observe('rest', 75, 0.3);
  observe('singing', 200, 0.16);
  assert.equal(threshold.value, 16);
  threshold.reset();
  observe('singing', 400, 0.30);
  assert.equal(threshold.value, 25);
});

test('auto threshold never opens the mic for the Galaxy noise floor alone', () => {
  const threshold = createMicThreshold();
  for (let i = 0; i < 500; ++i) {
    const peak = (i % 3 + 1) * 2 / 32768;
    threshold.observe(i % 5 ? 'singing' : 'rest', peak);
    assert.equal(micGate(peak, threshold.value, true), 1);
  }
  threshold.reset();
  for (let i = 0; i < 400; ++i) threshold.observe('singing', 0);
  assert.equal(micGate(6 / 32768, threshold.value, true), 1);
});

test('automatic gain lifting the background during notes and rests does not open the gate', () => {
  const threshold = createMicThreshold();
  for (let i = 0; i < 500; ++i) {
    const peak = i % 23 === 0 ? 0.06 : 0.005 + (i % 4) * 0.001;
    threshold.observe(i % 5 ? 'singing' : 'rest', peak, true);
    assert.equal(micGate(0.008, threshold.value, true), 1);
  }
  for (let i = 0; i < 250; ++i) threshold.observe('singing', 0.04, true);
  assert.equal(micGate(0.04, threshold.value, true), 2);
  assert.equal(micGate(0.008, threshold.value, true), 1);
});

test('with browser gain, wait for rests or a clear rise over ambient before lowering the gate', () => {
  const threshold = createMicThreshold();
  for (let i = 0; i < 400; ++i) threshold.observe('singing', 0.006, true);
  assert.equal(threshold.value, 10);
  threshold.reset();
  for (let i = 0; i < 50; ++i) threshold.observe('ambient', 0.004, true);
  for (let i = 0; i < 25; ++i) threshold.observe('singing', 0.05, true);
  assert.equal(micGate(0.05, threshold.value, true), 2);
  assert.equal(micGate(0.004, threshold.value, true), 1);
});

test('a quiet voice above a measured quiet background can pass during the first line', () => {
  const threshold = createMicThreshold();
  for (let i = 0; i < 60; ++i) threshold.observe('ambient', 6 / 32768);
  threshold.reset(true);
  for (let i = 0; i < 30; ++i) threshold.observe('singing', 180 / 32768);
  assert.equal(micGate(180 / 32768, threshold.value, true), 2);
  assert.equal(micGate(6 / 32768, threshold.value, true), 1);
  threshold.reset();
  for (let i = 0; i < 60; ++i) threshold.observe('ambient', 180 / 32768);
  threshold.reset(true);
  for (let i = 0; i < 30; ++i) threshold.observe('singing', 180 / 32768);
  assert.equal(micGate(180 / 32768, threshold.value, true), 1);
});

test('a brief handling click does not mask sustained quiet syllables on the first line', () => {
  const threshold = createMicThreshold();
  for (let i = 0; i < 50; i++) threshold.observe('ambient', (i === 20 ? 300 : 6) / 32768);
  threshold.reset(true);
  for (let i = 0; i < 25; i++) threshold.observe('singing', (i < 8 ? 50 : 6) / 32768);
  assert.equal(threshold.value, 0.1);
  assert.equal(micGate(50 / 32768, threshold.value, true), 2);
  assert.equal(micGate(12 / 32768, threshold.value, true), 1);
});

test('a late first attack can lower the gate, but a boost reset forgets the old background', () => {
  const threshold = createMicThreshold();
  const feed = (kind, n, peak) => {
    for (let i = 0; i < n; ++i) threshold.observe(kind, peak);
  };
  feed('ambient', 30, 0.0002);
  threshold.reset(true);
  feed('singing', 24, 0.0002);
  feed('singing', 1, 0.01);
  assert.equal(threshold.value, 10);
  feed('singing', 25, 0.005);
  assert.equal(micGate(0.005, threshold.value, true), 2);
  threshold.reset();
  feed('singing', 100, 0.005);
  assert.equal(threshold.value, 10);
});

test('manual gate allows quiet signal at zero and identifies when boost could pass a gate', () => {
  assert.equal(micThresholdPercent(33), 25);
  assert.equal(micThresholdPercent(-1), 0);
  assert.equal(micGate(0, 0, false), 1);
  assert.equal(micGate(0.001, 0, false), 2);
  assert.equal(micGate(0.08, 10, false), 3);
  assert.equal(micGate(0.08, 10, true), 1);
  assert.equal(micGate(0.1, 10, true), 2);
});

test('direct and relay routes carry the same gate with intact PCM', () => {
  const packet = new ArrayBuffer(980);
  new DataView(packet).setUint32(0, 0x31504155, true);
  new DataView(packet).setInt16(20, -987, true);
  const sent = [], relayed = [];
  const dc = {readyState: 'open', bufferedAmount: 0, send: bytes => sent.push(bytes)};
  const sender = new NativePcmSender({active: () => true, channel: () => dc,
    relay: message => relayed.push(message)});
  sender.submit(packet, {captureEndHostUs: 80000, captureEpoch: 2, micGate: 3});
  assert.equal(sent[0].byteLength, 993);
  assert.equal(new DataView(sent[0]).getUint8(992), 3);
  assert.equal(new DataView(sent[0]).getInt16(20, true), -987);
  assert.equal(relayed[0].micGate, 3);
  assert.deepEqual(Buffer.from(relayed[0].pcm, 'base64'), Buffer.from(packet));
  sender.submit(packet, {captureEndHostUs: 90000, captureEpoch: 2});
  assert.equal(sent[1].byteLength, 992);
  assert.equal(relayed[1].micGate, undefined);
});
