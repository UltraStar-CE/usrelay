import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {PitchStream} from '../public/pitch-stream.js';
import {analyzePitch} from '../public/usce-pitch.mjs';

const source = name => readFileSync(new URL('../public/' + name, import.meta.url), 'utf8');

function capture(rate, seconds) {
  let Processor;
  const packets = [];
  const context = vm.createContext({sampleRate:rate, currentFrame:0, currentTime:0,
    AudioWorkletProcessor:class {constructor() {this.port = {postMessage:m => packets.push(m)};}},
    registerProcessor:(_, cls) => { Processor = cls; }});
  vm.runInContext(source('pcm-worklet.js'), context);
  const worklet = new Processor({processorOptions:{reportCaptureTime:true}});
  for (let frame = 0; frame < rate * seconds; frame += 128) {
    context.currentFrame = frame;
    context.currentTime = frame / rate;
    worklet.process([[Float32Array.from({length:128}, (_, i) =>
      0.6 * Math.sin((frame+i) * 2 * Math.PI * (180 + (frame+i) / rate * 50) / rate))]]);
  }
  const pcm = new Int16Array(packets.length * 480);
  packets.forEach(({packet}, i) => pcm.set(new Int16Array(packet, 20), i * 480));
  return {packets, pcm};
}

function scored(samples, seq, gate, timed = true) {
  const digest = multiplier => samples.reduce((h, s) => (h * multiplier + (s & 65535)) >>> 0, 0);
  return {type:'audio.pitch.result', beat:42, seq, count:samples.length, gate, timed,
    threshold:0.1, measureBoost:true, hash:digest(31), tail:digest(65599),
    ...analyzePitch(samples, gate, 0.1, true)};
}

test('phone fallback follows each full PCM window and timestamps its centre', () => {
  const {packets, pcm} = capture(44100, 0.3);
  const stream = new PitchStream(false);
  for (const [i, frame] of packets.entries()) {
    const end = (i + 1) * 480;
    const result = stream.push({...frame, clientEndMs:frame.captureEndSeconds * 1000, gate:2});
    if (end < 4096) { assert.equal(result, undefined); continue; }
    const reference = analyzePitch(pcm.slice(end - 4096, end), 2, 0.1, false);
    assert.equal(result.f0Cents, 3600 + reference.toneAbs * 100);
    const short = analyzePitch(pcm.slice(end - 3072, end - 1024), 2, 0.1, false);
    assert.equal(result.shortCents, 3600 + short.toneAbs * 100);
    assert.equal(result.clientAudioUs, Math.round((end - 2048) * 1e6 / 48000));
    assert.equal(result.durUs, 10000);
  }
  assert.equal(stream.push({...packets[0], captureEpoch:2, gate:2}), undefined);
  for (const frame of packets.slice(1,9)) stream.push({...frame, captureEpoch:2, gate:1});
  assert.equal(stream.push({...packets[9], captureEpoch:2, gate:1}).voiced, false);
});

test('debug matches unaligned windows across ring wrap and distinguishes gates, errors and loss', () => {
  const {packets, pcm} = capture(48000, 5.6);
  const stream = new PitchStream(true);
  const start = 261655;
  for (const [i, frame] of packets.entries()) {
    assert.equal(stream.push({...frame, gate:i === Math.floor(start / 480) ? 2 : 3}), undefined);
  }
  const long = pcm.slice(start, start+4096), short = pcm.slice(start, start+2048);
  assert.equal(stream.compare(scored(long, 1, 3)).matched, 1);
  assert.equal(stream.compare(scored(short, 2, 2, false)).matched, 2);
  assert.equal(stream.compare(scored(short, 2, 2, false)), undefined);
  const stats = stream.compare({...scored(long, 4, 3), peak:123});
  assert.equal(stats.different, 1);
  assert.deepEqual(stats.firstDifference.fields, ['peak']);
  assert.equal(stats.missed, 1);
  assert.equal(stream.compare(scored(pcm.slice(0,4096), 5, 2)).unmatched, 1);
  stream.push({...packets[0], captureEpoch:2});
  assert.equal(stream.compare(scored(long, 6, 3)).unmatched, 2);
});

test('only opt-in PCM starts comparisons, fallback starts CAMDF, failure leaves PCM running', () => {
  const app = source('app.js');
  for (const enabled of [false,true]) {
    const state = {p2p:{}, slot:1}, sent = [], output = {};
    const ctx = vm.createContext({state, viewQuery:new URLSearchParams('pitchDebug=' + Number(enabled)),
      appVersion:'test', nativeAudioActive:()=>true, $:()=>output, clearPitchQueue(){},
      sendRelay:m => sent.push(m.enabled), Worker:class {
        postMessage(m) {this.init = m;}
        terminate() {this.closed = true;}
      }});
    vm.runInContext(app.slice(app.indexOf('const pitchDebug ='), app.indexOf('const micGestures =')), ctx);
    ctx.setMicrophoneCapabilities({type:'client.joined', rawPcmV1:true, pitchDebugV1:true});
    ctx.configurePitchWorker();
    assert.equal(Boolean(state.pitchWorker), enabled);
    if (enabled) {
      const worker = state.pitchWorker;
      assert.equal(worker.init.debug, true);
      worker.onerror();
      assert.ok(worker.closed);
      assert.equal(state.rawPcmV1, true);
      assert.match(output.textContent, /unavailable/);
    }
    ctx.setMicrophoneCapabilities({type:'host.resumed', rawPcmV1:false});
    ctx.configurePitchWorker();
    assert.equal(state.pitchWorker.init.debug, false);
    assert.deepEqual(sent, enabled ? [true,false] : []);
  }
});

test('fallback batch carries both centred decisions and explicit silence, PCM sends no pitch', () => {
  const app = source('app.js');
  const sent = [];
  const state = {slot:1, songSeq:7, gameState:'singing', ws:{readyState:1}, p2p:{},
    pitchLastFlushMs:0, pitchFramesSent:0, pitchQueue:[]};
  const ctx = vm.createContext({state, WebSocket:{OPEN:1}, performance:{now:()=>200},
    maxPitchQueueAgeSec:0.5, rawSongPositionSec:(us=200000)=>us/1e6,
    applyLyricSyncPoint(){}, updateMicTransportStatus(){}, clearPitchQueue(){state.pitchQueue=[];},
    send:m=>sent.push(m)});
  vm.runInContext(app.slice(app.indexOf('function flushPitchBatch('), app.indexOf('function loadImageFromUrl(')), ctx);
  const silent = {seq:1, clientAudioUs:100000, durUs:10000, f0Cents:0, shortCents:7200,
    rmsDb:-30, voiced:false};
  state.pitchQueue.push(silent, {...silent, seq:2, clientAudioUs:110000, voiced:true, f0Cents:6900});
  ctx.flushPitchBatch();
  assert.equal(sent[0].camdfV1, true);
  assert.equal(sent[0].baseSongTimeUs, 100000);
  assert.deepEqual(structuredClone(sent[0].frames), [[0,0,-300,255,0,7200],[10000,6900,-300,255,1,7200]]);
  state.rawPcmV1 = true;
  state.pitchLastFlushMs = 0;
  state.pitchQueue.push(silent);
  ctx.flushPitchBatch();
  assert.equal(sent.length, 1);
  assert.equal(state.pitchQueue.length, 0);
});
