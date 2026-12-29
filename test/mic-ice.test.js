import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('native microphone ICE waits for capture and starts once after permission', async () => {
  const state = {
    roomId: 'room', slot: 1, rawPcmV1: true, pitchDebugV1:true, captureTimestampsV1:true,
    pitchRecoveryV1:true, settings: {},
    p2p: {enabled: true, attempt: 0}
  };
  const calls = [];
  const noop = () => {};
  class Peer {
    constructor() { calls.push('peer'); }
    addEventListener() {}
    createDataChannel() {return {addEventListener() {}};}
    async createOffer() { return {type: 'offer', sdp: 'test'}; }
    async setLocalDescription(offer) { this.localDescription = offer; }
  }
  let grant;
  const input = new Promise(resolve => { grant = resolve; });
  class AudioContext {
    // Cancel setup at the worklet boundary, after capture permission.
    audioWorklet = {async addModule() { state.audioContext = null; }};
  }
  const context = vm.createContext({
    state, pitchDebug:false, CAPTURE_PACKET_LIFETIME_MS:300,
    window: {RTCPeerConnection: Peer, setTimeout: noop, AudioContext}, channelValue: {},
    nativeAudioActive: () => state.slot > 0, closeP2p: noop, attachP2pDataChannel: noop,
    sendRelay: message => calls.push(message.type), renderConnectionState: noop,
    $: () => ({value: 0}), navigator: {}, micStatus: {}, micButton: {}, sampleRateValue: {},
    renderMicEntryFlow: noop, resumeMicAudio: noop, createAudioInput: () => input
  });
  vm.runInContext(app.slice(app.indexOf('async function startP2p('),
    app.indexOf('function clearButtonFeedback(')), context);
  vm.runInContext(app.slice(app.indexOf('async function startMic('),
    app.indexOf('const pitchUiUpdateMs =')), context);
  await context.startP2p();
  const starting = context.startMic();
  await context.startP2p();
  assert.deepEqual(calls, []);
  grant({stream: {}, settings: {}});
  await starting;
  await new Promise(setImmediate);
  await context.startP2p();
  assert.deepEqual(calls, ['peer', 'p2p.offer']);
});

test('only the current microphone receives and acknowledges direct pitch results', async () => {
  const state = {roomId:'room', playerId:'me', slot:1, rawPcmV1:true, pitchDebugV1:true,
    pitchWorker:{}, audioInput:{}, p2p:{enabled:true, attempt:0}};
  const received = [], sent = [];
  let deliver;
  class Peer {
    addEventListener() {}
    createDataChannel(name, options) {
      if (name !== 'usce-pitch-v1') return;
      assert.deepEqual({...options}, {ordered:true});
      return {readyState:'open', send:data => sent.push(JSON.parse(data)),
        addEventListener:(_, callback) => { deliver = m => callback({data:JSON.stringify(m)}); }};
    }
    async createOffer() { return {type:'offer', sdp:'test'}; }
    async setLocalDescription(offer) { this.localDescription = offer; }
  }
  const noop = () => {};
  const context = vm.createContext({state, pitchDebug:true, window:{RTCPeerConnection:Peer,setTimeout:noop},
    nativeAudioActive:()=>true, closeP2p:noop, attachP2pDataChannel:noop, sendRelay:noop,
    renderConnectionState:noop, handleMessage:async m => received.push(m.seq)});
  vm.runInContext(app.slice(app.indexOf('async function startP2p('),
    app.indexOf('function clearButtonFeedback(')), context);
  await context.startP2p();
  const result = {type:'audio.pitch.result', slot:1, playerId:'me', seq:1};
  deliver({...result, playerId:'other'});
  deliver({...result, slot:2});
  deliver({...result, type:'game.state'});
  deliver(result);
  await new Promise(setImmediate);
  state.p2p.pitch = null;
  deliver({...result, seq:2});
  await new Promise(setImmediate);
  assert.deepEqual(received, [1]);
  assert.deepEqual(sent, [{type:'audio.pitch.ack', seq:1}]);
});
