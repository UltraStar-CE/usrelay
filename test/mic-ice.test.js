import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('native microphone ICE waits for capture and starts once after permission', async () => {
  const state = {
    roomId: 'room', slot: 1, rawPcmV1: true, settings: {},
    p2p: {enabled: true, attempt: 0}
  };
  const calls = [];
  const noop = () => {};
  class Peer {
    constructor() { calls.push('peer'); }
    addEventListener() {}
    createDataChannel() {}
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
    state, window: {RTCPeerConnection: Peer, setTimeout: noop, AudioContext}, channelValue: {},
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
