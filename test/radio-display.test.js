import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {radioTracks,createRadioDisplay} from '../public/radio-display.js';

test('radio renders every native voice and rejects obsolete lyric performances',()=>{
  const tracks=[{track:0,text:'First'},{track:1,text:'Second'},{track:2,text:'Third'}];
  assert.deepEqual(radioTracks({songSeq:8,tracks},8),tracks);
  assert.deepEqual(radioTracks({songSeq:8,tracks},9),[]);
  assert.deepEqual(radioTracks(null,8),[]);
});
test('radio startMic path never asks for microphone access',async()=>{
  const source=fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
  const start=source.indexOf('async function startMic() {');
  // Capture globals are deliberately unavailable: this path must return first.
  const context={state:{radioView:true}};vm.createContext(context);
  const functionBody=source.slice(start,source.indexOf('\n}',start)+2);
  vm.runInContext(functionBody,context);
  await context.startMic();
});


test('radio clears a stale disconnect warning after the game recovers',()=>{
  const elements=new Map();
  const document={getElementById(id){
    if(!elements.has(id))elements.set(id,{children:[],textContent:'',addEventListener(){}});
    return elements.get(id);
  }};
  const current={hostRecovering:true,songSeq:1};
  const display=createRadioDisplay({document,state:()=>current,position:()=>0,progress:()=>0,renderLyrics(){},control(){},music(){},wake(){}});
  display.render();
  assert.match(elements.get('radioStatus').textContent,/Reconnecting/);
  current.hostRecovering=false;
  display.render();
  assert.equal(elements.get('radioStatus').textContent,'');
});

test('radio transport controls follow controller role, game phase, and native capabilities', () => {
  const elements = new Map();
  const document = {getElementById(id) {
    if (!elements.has(id)) elements.set(id,{children:[],textContent:'',addEventListener() {}});
    return elements.get(id);
  }};
  const current = {role:'singer',gameState:'singing',continuousActive:true,
    songSelect:{apiCapabilities:['game.pause','continuous.skip']}};
  const display = createRadioDisplay({document,state:()=>current,position:()=>0,progress:()=>0,
    renderLyrics(){},control(){},music(){},wake(){}});
  display.render();
  assert.equal(elements.get('radioPause').hidden,true);
  assert.equal(elements.get('radioNext').hidden,true);
  current.role = 'controller';
  display.render();
  assert.equal(elements.get('radioPause').hidden,false);
  assert.equal(elements.get('radioNext').hidden,false);
  assert.equal(elements.get('radioPrevious').hidden,true);
  current.gameState = 'song_select';
  current.continuousActive = false;
  display.render();
  assert.equal(elements.get('radioPause').hidden,true);
  assert.equal(elements.get('radioNext').hidden,true);
});

test('radio shows music, actual screen lock and game scores including empty rounds', () => {
  const elements = new Map();
  const document = {getElementById(id) {
    if (!elements.has(id)) elements.set(id, {children:[], textContent:'', addEventListener(_,fn){this.click=fn;}});
    return elements.get(id);
  }};
  const current = {settings:{}, gameState:'singing'};
  const display = createRadioDisplay({document, state:()=>current, position:()=>0, progress:()=>0,
    renderLyrics(){}, control(){}, music(){current.settings.playMusicOnDevice=true;},
    wake(){current.settings.wakeLock=true;}});
  display.render();
  const status = elements.get('radioPlayback');
  assert.match(status.textContent, /Music off/);
  elements.get('radioMusic').click();
  elements.get('radioWake').click();
  elements.get('radioShowScores').checked=true;
  display.render();
  assert.match(status.textContent, /waiting for playback.*did not keep/);
  assert.equal(elements.get('radioScores').textContent,'No player scores yet');
  current.scoreSnapshot={players:[{name:'Ada',scoreTotal:2300}]};
  current.wakeLockHandle={};
  current.deviceMusicAudio=Object.assign(new EventTarget(),{paused:false,readyState:4,playbackRate:1});
  display.render();
  assert.match(status.textContent,/Music playing.*Screen kept awake/);
  assert.equal(elements.get('radioScores').textContent,'Ada: 2300');
  current.wakeLockHandle=null;
  current.wakeLockUnsupported=true;
  current.deviceMusicAudio.readyState=2;
  display.render();
  assert.match(status.textContent,/Buffering.*unavailable/);
  assert.equal(elements.get('radioWake').disabled,true);
  const old = current.deviceMusicAudio;
  for (const event of ['seeking','waiting','waiting','playing']) old.dispatchEvent(new Event(event));
  display.render();
  assert.match(elements.get('radioTiming').textContent,/Waits: 1 .*Seeks: 1/);
  current.deviceMusicAudio=Object.assign(new EventTarget(),{playbackRate:1});
  display.render();
  old.dispatchEvent(new Event('seeking'));
  display.render();
  assert.match(elements.get('radioTiming').textContent,/Waits: 0 .*Seeks: 0/);
});
