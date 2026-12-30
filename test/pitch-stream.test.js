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

test('select by host timestamps across ring wrap, revise predictions and reject wrong cursors', () => {
  const {packets, pcm} = capture(48000, 5.6);
  const stream = new PitchStream();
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
  const retry = {...first, seq:3};
  assert.equal(stream.compare(retry).missed, 0);
  assert.equal(stream.compare(retry), undefined);
  assert.equal(stream.stats.matched, 3);
  assert.equal(stream.compare(request(4096,4096,5)).unmatched, 1);
  stream.push({...packets[0], captureEpoch:14});
  assert.equal(stream.compare({...first, seq:6}).unmatched, 2);
});

test('one beat can have simultaneous interpolated, snapped and recalibrated requests', () => {
  const replies = [];
  const stream = new PitchStream(reply => replies.push(reply));
  const plan = {beat:17, count:2048, threshold:0.1, measureBoost:false, targetEndUs:93000};
  stream.schedule({...plan, requestId:1});
  stream.schedule({...plan, requestId:2, snapped:true});
  stream.schedule({...plan, requestId:3, targetEndUs:103000});
  for (const [i, frame] of capture(48000, 0.12).packets.entries())
    stream.push({...frame, captureEpoch:1, captureEndHostUs:10000*(i+1), gate:2});
  assert.deepEqual(replies.map(r => [r.requestId, r.endSample]), [[1,4464],[2,4320],[3,4944]]);
});

test('updating the final window keeps the other pending beats intact', () => {
  const stream = new PitchStream();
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
  const stream = new PitchStream();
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

test('one second without requests retains the same samples and ungated choir level', () => {
  const {packets,pcm} = capture(44100, 1.5);
  const replies = [];
  const stream = new PitchStream(r => replies.push(r));
  const plan = {beat:13, count:4096, targetEndUs:300000, threshold:0.1, measureBoost:true};
  stream.schedule({...plan, requestId:-1});
  for (const [i,frame] of packets.entries())
    stream.push({...frame, captureEpoch:4, gate:1, captureEndHostUs:10000*(i+1)});
  stream.schedule({...plan,requestId:2});
  assert.equal(replies.length,2);
  assert.deepEqual(replies[1], {...replies[0],requestId:2});
  stream.schedule({...plan,beat:-129,requestId:3});
  const samples = pcm.slice(14400-4096,14400);
  assert.equal(replies[2].valid,false);
  assert.equal(replies[2].choirTone,analyzePitch(samples,2,0.1).toneAbs % 12);
  assert.equal(replies[2].rms,Math.round(Math.sqrt(samples.reduce((s,x)=>s+x*x,0)/4096)));
});

test('capture never forwards singing PCM by default, even on startup or worker failure', () => {
  const app = source('app.js');
  for (const debug of [false,true]) {
    const audio = [], pitch = [], state = {pcmSender:{submit:p=>audio.push(p)}};
    const ctx = vm.createContext({state,directClockReady:()=>false,viewQuery:new URLSearchParams('pitchDebug='+Number(debug))});
    vm.runInContext(app.slice(app.indexOf('const pitchDebug ='), app.indexOf('const micGestures =')),ctx);
    const mic = Uint8Array.from([85,65,80,49]).buffer, calibration = Uint8Array.from([85,65,67,49]).buffer;
    const stamp = {captureEpoch:3,captureEndHostUs:50000,micGate:2};
    ctx.submitMicPacket(mic,stamp);
    state.pitchWorker = {postMessage:m=>pitch.push(m)};
    ctx.submitMicPacket(mic);
    ctx.submitMicPacket(mic,stamp);
    ctx.submitMicPacket(calibration);
    state.pitchWorker = null;
    ctx.submitMicPacket(mic,stamp);
    assert.deepEqual(audio,debug ? [mic,calibration] : [calibration]);
    assert.deepEqual(pitch.map(m=>m.captureEndHostUs),[50000]);
  }
});

test('a clock resync preserves old pitch windows without forwarding estimated audio', () => {
  const stream = new PitchStream();
  const state = {pitchWorker:{postMessage:m=>stream.push(m)},pcmSender:{submit:()=>assert.fail('local only')}};
  const ctx = vm.createContext({state, classifyMicPacket:()=>2, viewQuery:new URLSearchParams('pitchDebug=1')});
  const app = source('app.js');
  vm.runInContext(app.slice(app.indexOf('const pitchDebug ='), app.indexOf('const micGestures =')),ctx);
  const {packets} = capture(48000, 0.4);
  const anchor = {worker:state.pitchWorker,seconds:0.2,endUs:200000};
  packets.forEach(({packet},i)=>{
    if (i >= 20 && i < 30)
      ctx.submitMicPacket(packet,ctx.localPitchStamp(anchor,4,{captureEndSeconds:(i+1)/100}));
    else stream.push({packet,captureEpoch:4,captureEndHostUs:(i+1)*10000,gate:2});
  });
  assert.equal(stream.timedEnd(150000,false),7200);
  assert.equal(stream.timedEnd(250000,false),12000);
  assert.equal(ctx.localPitchStamp(anchor,4,{captureEndSeconds:6}),undefined);
  state.pitchWorker = null;
  assert.equal(ctx.localPitchStamp(anchor,4,{captureEndSeconds:0.3}),undefined);
});

test('ordinary microphones start phone pitch without opting into audio comparison, including on resume', () => {
  const app = source('app.js'), state = {slot:1,p2p:{}}, sent = [];
  const ctx = vm.createContext({state, viewQuery:new URLSearchParams(), appVersion:'test',
    nativeAudioActive:()=>true, sendRelay:m => sent.push(m), resetPitchPlans(){},
    Worker:class {postMessage() {} terminate(){ this.closed = true; }}});
  vm.runInContext(app.slice(app.indexOf('const pitchDebug ='), app.indexOf('const micGestures =')),ctx);
  for (const type of ['client.joined','host.resumed']) {
    const old = state.pitchWorker;
    ctx.setMicrophoneCapabilities({type, rawPcmV1:true,captureTimestampsV1:true,pitchDebugV1:true,pitchRecoveryV1:true});
    ctx.configurePitchWorker();
    assert.ok(state.pitchWorker);
    if (old) assert.ok(old.closed);
    assert.equal(sent.at(-1).compare,false);
    assert.equal(sent.at(-1).recovery,true);
    const retained = state.pitchWorker;
    const before = sent.length;
    ctx.configurePitchWorker(true);
    assert.equal(state.pitchWorker,retained);
    assert.ok(!retained.closed);
    assert.equal(sent.length,before + 1);
    assert.equal(sent.at(-1).enabled,true);
  }
});

test('comparison is opt-in on hosts without timestamped phone pitch', () => {
  const app = source('app.js');
  for (const enabled of [false,true]) {
    const state = {p2p:{}, slot:1}, sent = [], output = {};
    const ctx = vm.createContext({state, viewQuery:new URLSearchParams('pitchDebug=' + Number(enabled)),
      appVersion:'test', nativeAudioActive:()=>true, $:()=>output, resetPitchPlans(){},
      sendRelay:m => sent.push(m.enabled ?? m.requestId), Worker:class {
        postMessage(m) {this.init = m;}
        terminate() {this.closed = true;}
      }});
    vm.runInContext(app.slice(app.indexOf('const pitchDebug ='), app.indexOf('const micGestures =')), ctx);
    ctx.setMicrophoneCapabilities({type:'client.joined', rawPcmV1:true, pitchDebugV1:true});
    ctx.configurePitchWorker();
    assert.equal(Boolean(state.pitchWorker), enabled);
    if (enabled) {
      const worker = state.pitchWorker;
      assert.equal(worker.init.type, 'start');
      const direct = [];
      state.p2p.pitch = {readyState:'open', bufferedAmount:0, send:s => direct.push(JSON.parse(s))};
      const reply = requestId => worker.onmessage({data:{type:'audio.pitch.prepared', requestId}});
      reply(-1);
      reply(1);
      state.p2p.pitch.readyState = 'closed';
      reply(-2);
      assert.deepEqual(direct, [{type:'audio.pitch.prepared',requestId:-1}]);
      worker.onerror();
      assert.ok(worker.closed);
      assert.equal(state.rawPcmV1, true);
      assert.match(output.textContent, /unavailable/);
    }
    ctx.setMicrophoneCapabilities({type:'host.resumed', rawPcmV1:false});
    ctx.configurePitchWorker();
    assert.ok(!state.pitchWorker);
    assert.deepEqual(sent, enabled ? [true,1,false] : []);
  }
});
