import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

function section(start, end) {
  const from = app.indexOf(start), to = app.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return app.slice(from, to);
}

function harness() {
  let now = 10000, position = 10, resolution = 0;
  const seeks = [];
  const audio = {
    readyState: 4, duration: 600, playbackRate: 1, paused: false, seeking: false,
    get currentTime() { return resolution ? Math.round(position / resolution) * resolution : position; },
    set currentTime(value) { position = value; seeks.push(value); },
    pause() { this.paused = true; }
  };
  const state = {
    deviceMusicAudio: audio, deviceMusicKey: 'song:1', gameState: 'singing',
    songSeq: 1, playerId: 1, songMediaRate: 1, hostSongStartUs: 1000000,
    settings: { playMusicOnDevice: true, targetDriftMs: 0 },
    clock: { synced: true, offsetUs: 1000000 }
  };
  const context = vm.createContext({ state, performance: { now: () => now },
    HTMLMediaElement: { HAVE_METADATA: 1, HAVE_FUTURE_DATA: 3 }, clientNowUs: () => now * 1000,
    setDeviceMusicStatus() {}, updateSongProgressView() {}, keepDeviceMusicPlaying() {},
    clearPitchQueue() {}, clearInterval() {}, clearTimeout() {} });
  vm.runInContext([
    section('const deviceMusicOutputLeadSec', 'const deviceMusicDecoderTimeoutMs'),
    app.match(/const songMediaDiscontinuityThresholdSec = .*?;/)[0],
    section('function noteSongDurationFromMessage(', 'function currentSongProgressSnapshot('),
    section('function pauseDeviceMusicBuffered(', 'function findSongForDeviceMusic('),
    section('function deviceMusicTargetKey(', 'function clearPitchQueue('),
    section('function currentGameAudioPositionSec(', 'function updateLyricSyncPoints('),
    section('function updateSongMediaAnchor(', 'function deviceMusicReadyLabel('),
    section('function clampDeviceMusicPosition(', 'function startDeviceMusicSync('),
    section('function reconcileDeviceMusic(', 'function activateDeviceMusic('),
    section('function hostClockEstimateUs(', 'function resetClockSync('),
    'function receivePosition(message) {' + section("if (message.type === 'song.position') {", "if (message.type === 'song.lyrics') {") + '}'
  ].join('\n'), context);
  return { audio, state, context, seeks, tick(ms, speed = 1) {
    now += ms;
    if (!audio.paused) position += ms / 1000 * audio.playbackRate * speed;
  }, target(seconds, hostStateUs = now * 1000 + state.clock.offsetUs) {
    state.scoreSnapshot = { songSeq: 1, mediaStartUs: seconds * 1e6, hostStateUs };
    context.updateSongClockFromMessage(state.scoreSnapshot, 'score.snapshot');
  }, slip(seconds) { position -= seconds; }, quantize(seconds) { resolution = seconds; },
  position: () => position, sync: () => context.syncDeviceMusicAudio(audio) };
}

test('seek recovery respects decoder activity and cooldown', () => {
  const h = harness();
  h.state.deviceMusicInitialSeekPending = true;
  h.target(20); h.sync();
  h.audio.seeking = true;
  assert.equal(h.sync(), null);
  h.audio.seeking = false;
  h.tick(1000); h.target(30); h.sync();
  assert.deepEqual(h.seeks, [20]);
  h.tick(1000); h.sync();
  assert.deepEqual(h.seeks, [20, 31]);
});

test('small drift changes rate within bounds, without seeking', () => {
  const h = harness();
  const rate = h.context.deviceMusicPlaybackRateForDrift;
  assert.equal(rate(0.005), 1);
  assert.equal(rate(10), 1.06);
  assert.equal(rate(-10), 0.94);
  h.target(10.1); h.sync();
  assert.ok(h.audio.playbackRate > 1);
  assert.equal(h.seeks.length, 0);
});

test('recover unreported decoder slips in both directions', () => {
  for (const slip of [0.08, 0.18, -0.2]) {
    const h = harness();
    h.target(10); h.sync(); h.slip(slip);
    for (let i = 0; i < 24; i++) { h.tick(250); h.sync(); }
    assert.ok(Math.abs(h.position() - 16) < 0.015, String(slip));
    assert.deepEqual(h.seeks, []);
  }
});

test('four minutes with clock skew or coarse browser timestamps', () => {
  for (const [speed, resolution] of [[1, 0], [1.0001, 0], [1, 0.1]]) {
    const h = harness();
    h.quantize(resolution); h.target(10); h.sync();
    for (let i = 1; i <= 960; ++i) {
      h.tick(250, speed); h.sync();
      assert.ok(Math.abs(h.position() - (10 + i / 4)) < 0.015);
      assert.ok(Math.abs(h.audio.playbackRate - 1) < 0.02);
    }
    assert.deepEqual(h.seeks, []);
  }
});

test('reconciliation cannot replay a cached start after a seek', () => {
  const h = harness();
  h.state.currentSongMessage = { songSeq: 1, hostStateUs: 1000000, mediaStartUs: 0 };
  h.target(10);
  const seek = { type: 'song.position', reason: 'seek', songSeq: 1, hostStateUs: 11000000, mediaStartUs: 40000000 };
  h.context.receivePosition(seek);
  for (let i = 1; i <= 6; i++) {
    for (let j = 0; j < 4; j++) { h.tick(250); h.sync(); }
    h.target(40 + i);
    h.context.reconcileDeviceMusic();
    assert.equal(h.position(), 40 + i);
  }
  h.context.receivePosition(seek);
  assert.deepEqual(h.seeks, [40]);
});

test('replaying the cached seek does not restart the decoder', () => {
  const h = harness();
  h.target(10);
  const seek = { type: 'song.position', reason: 'seek', songSeq: 1, hostStateUs: 11000000, mediaStartUs: 40000000 };
  h.context.receivePosition(seek);
  for (let i = 0; i < 5; i++) {
    h.tick(150);
    h.context.receivePosition(seek);
  }
  assert.deepEqual(h.seeks, [40]);
  h.context.receivePosition({ ...seek, mediaStartUs: 20000000 });
  assert.deepEqual(h.seeks, [40, 20.75]);
});

test('an explicit second seek can follow immediately, even across a pause', () => {
  const h = harness();
  h.target(10);
  const seek = { type: 'song.position', reason: 'seek', songSeq: 1, hostStateUs: 11000000, mediaStartUs: 40000000 };
  h.context.receivePosition(seek);
  h.state.gameState = 'paused'; h.audio.paused = true;
  h.tick(100);
  h.context.receivePosition({ ...seek, hostStateUs: 11100000, mediaStartUs: 5000000 });
  h.tick(500);
  assert.equal(h.context.currentGameAudioPositionSec(), 5);
  assert.deepEqual(h.seeks, [40, 5]);
});

test('no rewind on expired preview or missing clock, and late clock sync accounts for transit', () => {
  const h = harness();
  h.state.clock.synced = false;
  h.target(10, 10900000);
  assert.equal(h.sync(), null);
  h.state.clock.synced = true;
  assert.equal(h.context.currentGameAudioPositionSec(), 10.1);
  h.state.gameState = 'song_select';
  h.state.selectPreviewSongId = 1;
  h.state.selectPreviewAnchorSec = 10;
  h.state.selectPreviewAnchorClientUs = 10000000;
  h.state.selectPreviewAnchorExpiresMs = 10100;
  h.tick(250);
  assert.equal(h.sync(), null);
  assert.deepEqual(h.seeks, []);
});

test('periodic host jitter and late samples do not move playback to stale positions', () => {
  const h = harness();
  h.target(10);
  for (let i = 1; i <= 160; i++) {
    h.tick(250);
    const expected = 10 + i / 4;
    h.target(expected + (i % 2 ? 0.025 : -0.025));
    h.sync();
    assert.ok(Math.abs(h.position() - expected) < 0.01);
  }
  h.target(12, 13000000);
  assert.ok(Math.abs(h.context.currentGameAudioPositionSec() - 50) < 0.01);
  assert.deepEqual(h.seeks, []);
});

test('manual output offset stays separate from microphone timing', () => {
  const h = harness();
  h.target(10);
  h.state.hostScoringStartUs = 111000;
  h.state.settings.micDelayMs = 80;
  h.state.settings.targetDriftMs = 100;
  h.sync();
  assert.ok(h.audio.playbackRate > 1);
  assert.equal(h.state.hostScoringStartUs, 111000);
  assert.equal(h.state.settings.micDelayMs, 80);
});

test('K changes the phone stream once per switch without restarting the song clock', async () => {
  const {context:c,state}=harness();
  state.currentSongMessage = {songId:7,songSeq:1,audioSource:'audio'};
  state.roomId='room';
  state.deviceMusicAudio=null;
  Object.assign(c,{
    AbortController,radioDisplay:null,deviceMusicDecoderTimeoutMs:3500,setTimeout(){},isDeviceMusicErrorStatus:()=>false,
    probeDeviceMusicMedia:async()=>null,
    Audio:class extends EventTarget {
      readyState=0;
      pause(){this.paused=true;}
      removeAttribute(){this.src='';}
      load(){}
    }
  });
  vm.runInContext([
    section('function stopDeviceMusic(', 'function pauseDeviceMusicBuffered('),
    section('function findSongForDeviceMusic(', 'function deviceMusicTargetKey('),
    section('function maybeStartDeviceMusic(', 'async function readDeviceMusicBlob('),
    section('function deviceMusicFallbackExtensions(', 'async function probeDeviceMusicMedia('),
    section('async function startDeviceMusic(', 'function reconcileDeviceMusic(')
  ].join('\n'),c);
  await c.startDeviceMusic(state.currentSongMessage);
  const original=state.deviceMusicAudio;
  assert.match(original.src,/songSeq=1&audioSource=audio&/);
  c.updateMusicSource({songSeq:1,audioSource:'instrumental'});
  const instrumental=state.deviceMusicAudio;
  assert.equal(instrumental,original);
  assert.equal(original.paused,true);
  assert.match(instrumental.src,/songSeq=1&audioSource=instrumental&/);
  c.updateMusicSource({songSeq:1,audioSource:'instrumental'});
  c.updateMusicSource({songSeq:2,audioSource:'audio'});
  c.updateMusicSource({songSeq:1});
  assert.equal(state.deviceMusicAudio,instrumental);
  state.gameState='paused';
  c.updateMusicSource({songSeq:1,audioSource:'audio'});
  assert.equal(state.deviceMusicAudio,instrumental);
  state.gameState='singing';
  c.maybeStartDeviceMusic(state.currentSongMessage);
  assert.equal(state.deviceMusicAudio,original);
  assert.match(state.deviceMusicAudio.src,/audioSource=audio&/);
  assert.equal(state.hostSongStartUs,1000000);
  assert.equal(state.songSeq,1);
});

test('one late clock sample does not seek, sustained drift recovers', () => {
  const h = harness();
  h.target(10); h.sync();
  h.tick(250); h.target(10.65); h.sync();
  h.tick(250); h.target(10.5); h.sync();
  assert.deepEqual(h.seeks, []);
  assert.equal(h.audio.playbackRate, 1);
  h.slip(0.45); h.sync();
  h.tick(250); h.sync();
  assert.deepEqual(h.seeks, [10.75]);
});

test('single-track playback ignores brief clock errors and corrects lasting drift', () => {
  const h = harness();
  for (let i = 0; i < 32; ++i) {
    h.tick(250);
    h.target(h.position() + (i % 4 < 2 ? 0.025 : -0.025));
    h.sync();
    assert.equal(h.audio.playbackRate, 1);
  }
  h.target(h.position());
  h.slip(0.025);
  for (let i = 0; i < 24; ++i) { h.tick(250); h.sync(); }
  assert.ok(Math.abs(h.position() - 24) < 0.015);
  assert.deepEqual(h.seeks, []);
});

test('the middle K step mixes both tracks and releases the partner at zero or stop', async () => {
  const {context:c,state}=harness();
  const partners=[];
  state.currentSongMessage={songSeq:1,audioSource:'instrumental',vocalsPercent:43};
  const main=Object.assign(new EventTarget(),{volume:1,readyState:4,paused:false,currentTime:10,playbackRate:1});
  const controller=new AbortController();
  Object.assign(c,{URL,location:{href:'https://example.test/'},Audio:class extends EventTarget {
    constructor(){super();partners.push(this);}
    readyState=4;paused=true;currentTime=0;playbackRate=1;
    load(){}
    removeAttribute(){this.src='';}
    pause(){this.paused=true;}
    async play(){this.paused=false;}
  }});
  c.setupDeviceMusicMix(main,'/api/game-audio?songId=7&songSeq=1&audioSource=instrumental',
    'instrumental',controller.signal);
  const partner=partners[0];
  assert.match(partner.src,/songId=7&songSeq=1&audioSource=audio/);
  partner.dispatchEvent(new Event('canplay'));
  assert.equal(partner.currentTime,10);
  partner.dispatchEvent(new Event('seeked'));
  partner.dispatchEvent(new Event('playing'));
  assert.ok(Math.abs(partner.volume-0.43)<1e-6);
  assert.ok(Math.abs(main.volume-0.57)<1e-6);
  // Firefox may start the second output over 100 ms late. Re-seeking it
  // would recreate the output every 250 ms without letting it catch up.
  partner.currentTime = main.currentTime - 0.12;
  let position = partner.currentTime, seeks = 0;
  Object.defineProperty(partner, 'currentTime', {
    get() { return position; },
    set(value) { position = value; seeks++; }
  });
  for (let i = 0; i < 12; i++) {
    state.deviceMusicMix.align();
    if (i === 0) assert.equal(partner.volume, 0);
    main.currentTime += 0.25;
    position += 0.25 * partner.playbackRate;
  }
  assert.equal(seeks, 0);
  assert.ok(Math.abs(position - main.currentTime) < 0.005);
  assert.ok(Math.abs(partner.volume - 0.43) < 1e-6);
  main.paused=true; main.dispatchEvent(new Event('pause'));
  assert.equal(partner.paused,true);
  state.currentSongMessage.vocalsPercent=0; state.deviceMusicMix.update();
  assert.equal(main.volume,1);
  assert.equal(partner.src,'');
  state.currentSongMessage.vocalsPercent=43; state.deviceMusicMix.update();
  controller.abort();
  assert.equal(partners[1].src,'');
  assert.equal(state.deviceMusicMix,null);
});

test('a delayed Firefox tap unlocks the pair and K endpoints use native tracks', async () => {
  const {context:c,state} = harness();
  const starts = [], gains = [], requests = [];
  let stopped = 0, now = 5, target = 50, context, partner;
  const controller = new AbortController();
  const main = Object.assign(new EventTarget(), {
    volume:1, readyState:4, duration:300, paused:false, currentTime:50, playbackRate:1
  });
  state.currentSongMessage = {songSeq:1, audioSource:'audio', vocalsPercent:100, canPreloadMix:true};
  Object.assign(c, {desiredDeviceMusicPositionSec:()=>target, URL, location:{href:'https://example.test/'},
    fetch:async url => {
      requests.push(url.searchParams.get('audioSource'));
      return {ok:true,headers:{get:()=>100},arrayBuffer:async()=>new ArrayBuffer(100)};
    },
    Audio:class extends EventTarget {
      constructor(){super();partner=this;}
      readyState=4;paused=true;currentTime=50;playbackRate=1;
      load(){}
      removeAttribute(){this.src='';}
      pause(){this.paused=true;}
      async play(){this.paused=false;}
    },
    AudioContext:class {
      constructor(){context=this;}
      async resume(){}
      async suspend(){this.state='suspended';}
      get currentTime(){return now;}
      outputLatency=0.075;
      state='suspended';
      async decodeAudioData(){return {duration:300};}
      createGain(){
        const gain = {setTargetAtTime(v){this.value=v;},setValueAtTime(){},linearRampToValueAtTime(){}};
        gains.push(gain);
        return {gain,connect(){},disconnect(){}};
      }
      createBufferSource(){
        return {connect(){},playbackRate:{},start(...args){starts.push(args);},stop(){stopped++;}};
      }

    }
  });
  c.setupDeviceMusicMix(main,'/api/game-audio?songId=7&songSeq=1','audio',controller.signal);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(state.deviceMusicMix.waiting(), true);
  assert.equal(starts.length,0);
  assert.equal(main.volume,1);
  function set(percent) {
    Object.assign(state.currentSongMessage,{audioSource:percent<50?'instrumental':'audio',vocalsPercent:percent});
    state.deviceMusicMix.update();
    assert.equal(c.deviceMusicTargetKey(),'song:1:audio');
  }
  set(43);
  now += 3;
  context.state = 'running';
  state.deviceMusicMix.align();
  assert.equal(main.volume,0);
  assert.equal(partner.volume,0);
  main.playbackRate = 1.06;
  state.deviceMusicMix.align();
  assert.deepEqual(gains.slice(0,2).map(g=>g.value),[0.43,1-0.43]);
  assert.deepEqual(requests,['audio','instrumental']);
  assert.deepEqual(starts,[[8.025,50.1],[8.025,50.1]]);
  const mix = state.deviceMusicMix;
  assert.ok(Math.abs(mix.position() - target) < 1e-6);
  // A muted element stalling or jumping must not restart the real output.
  main.currentTime = 53;
  main.seeking = true;
  mix.align();
  main.seeking = false;
  target += 0.045;
  mix.align();
  now += 0.25; target += 0.25;
  mix.align();
  assert.equal(starts.length,2);
  now += 0.8; target += 0.8;
  mix.align();
  assert.equal(starts.length,4);
  assert.deepEqual(starts[2],starts[3]);
  assert.ok(Math.abs(mix.position() - target) < 1e-6);
  main.currentTime = partner.currentTime = target;
  set(0);
  assert.equal(stopped,4);
  assert.equal(mix.position(),null);
  assert.equal(main.volume,0);
  assert.equal(partner.volume,1);
  set(100);
  assert.equal(main.volume,1);
  assert.equal(partner.paused,true);
  assert.equal(starts.length,4);
  set(43);
  assert.equal(starts.length,6);
  assert.equal(main.volume,0);
  controller.abort();
  assert.equal(stopped,6);
  assert.equal(context.state,'suspended');
  assert.equal(main.volume,1);
});
