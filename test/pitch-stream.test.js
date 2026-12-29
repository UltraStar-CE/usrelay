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

test('select by host timestamps across ring wrap, revise predictions and reject wrong cursors', () => {
  const {packets, pcm} = capture(48000, 5.6);
  const stream = new PitchStream(true);
  const answers = [];
  stream.onPrepared = value => answers.push(value);
  const start = 261655;
  const time = end => Math.round(end / 48 * 1000);
  const request = (end, count, seq) => ({...scored(pcm.slice(end-count,end), seq, 3),
    targetEndUs:time(end), captureEpoch:13, endSample:end, snapped:false});
  const first = request(start+4096,4096,1);
  stream.schedule(first);
  for (const [i, frame] of packets.entries())
    stream.push({...frame, captureEpoch:13, captureEndHostUs:time((i+1)*480), gate:i === Math.floor(start / 480) ? 2 : 3});
  assert.equal(answers.length, 1);
  assert.equal(answers[0].endSample, first.endSample);
  assert.equal(answers[0].toneAbs, first.toneAbs);
  assert.equal(stream.compare({...first, preparedMatch:true}).matched, 1);
  assert.equal(stream.stats.onTime, 1);
  assert.equal(stream.stats.byLine, 1);
  assert.equal(stream.stats.prepared, 1);
  stream.schedule(first);
  assert.equal(stream.compare({...request(start+4100,4096,2), preparedMatch:true, replyWaitMs:0}).matched, 2);
  assert.equal(stream.stats.revised, 1);
  assert.equal(stream.compare(first), undefined);
  assert.equal(stream.stats.onTime, 1);
  assert.equal(stream.stats.byLine, 2);
  const stats = stream.compare({...first, seq:4, endSample:first.endSample+1});
  assert.equal(stats.different, 1);
  assert.deepEqual(stats.firstDifference.fields, ['endSample']);
  assert.equal(stats.missed, 1);
  assert.equal(stream.compare(request(4096,4096,5)).unmatched, 1);
  stream.push({...packets[0], captureEpoch:14});
  assert.equal(stream.compare({...first, seq:6}).unmatched, 2);
});

test('one beat can have simultaneous interpolated, snapped and recalibrated requests', () => {
  const replies = [];
  const stream = new PitchStream(true, reply => replies.push(reply));
  const plan = {beat:17, count:2048, threshold:0.1, measureBoost:false, targetEndUs:93000};
  stream.schedule({...plan, requestId:1});
  stream.schedule({...plan, requestId:2, snapped:true});
  stream.schedule({...plan, requestId:3, targetEndUs:103000});
  for (const [i, frame] of capture(48000, 0.12).packets.entries())
    stream.push({...frame, captureEpoch:1, captureEndHostUs:10000*(i+1), gate:2});
  assert.deepEqual(replies.map(r => [r.requestId, r.endSample]), [[1,4464],[2,4320],[3,4944]]);
});

test('updating the final window keeps the other pending beats intact', () => {
  const stream = new PitchStream(true);
  const replies = [];
  stream.onPrepared = reply => replies.push(reply);
  const plan = {count:2048, threshold:0.1, measureBoost:false, targetEndUs:90000};
  for (let beat=0; beat<64; beat++) stream.schedule({...plan, beat});
  stream.schedule({...plan, beat:9, targetEndUs:93000, snapped:true});
  for (const [i, frame] of capture(48000, 0.12).packets.entries())
    stream.push({...frame, captureEpoch:1, captureEndHostUs:10000*(i+1), gate:2});
  assert.equal(replies.length, 64);
  assert.equal(replies.find(reply => reply.beat === 9).endSample, 9*480);
  assert.equal(replies.find(reply => reply.beat === 9).targetEndUs, 93000);
});

test('FIFO uses the earlier game cursor, restores lost packets and includes partial edge gates', () => {
  const {packets, pcm} = capture(48000, 0.4);
  const stream = new PitchStream(true);
  for (const [i, frame] of packets.entries())
    stream.push({...frame, captureEpoch:8, gate:i===11?2:1, captureEndHostUs:10000*(i+1)});
  const end = 20*480;
  const samples = pcm.slice(end-4096, end);
  samples.fill(0,4096-960,4096-480);
  assert.equal(stream.compare({...scored(samples,1,2,false), captureEpoch:8, endSample:end, missingPackets:2}).matched,1);
  assert.equal(stream.stats.fifo,1);
  assert.equal(stream.compare({...scored(pcm.slice(end-2048,end),2,1), captureEpoch:8,
    endSample:end, targetEndUs:205500, snapped:true}).matched,2);
  assert.equal(stream.compare({...scored(pcm.slice(end-2048,end),3,1), captureEpoch:8,
    endSample:end, targetEndUs:205500, snapped:false}).different,1);
  assert.equal(stream.compare({...scored(samples,4,2,false), captureEpoch:9, endSample:end}).unmatched,1);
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
