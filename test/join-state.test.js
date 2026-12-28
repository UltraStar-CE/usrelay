import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
const app=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
test('joining or resuming consumes the current game snapshot before rendering',async()=>{
  const received=[], redirected=[], sent=[];const state={p2p:{},roomId:'old-room',songSelect:{libraryHash:'old',library:[{songId:1,title:'Previous game'}]},party:{likedSongIdsByPlayer:{phone:[1]}},localLikedSongIds:new Set([1])};
  const noop=()=>{};
  const context=vm.createContext({state,peerMedia:{close(){},join(){}},radioView:false,nameInput:{value:'Singer'},
    handleMessage:async message=>{received.push(message);state.gameState=message.state;},
    cancelRelayRecovery:noop,renderHostRecoveryNotice:noop,requestSongState:noop,
    applyOwnProfileFromMessage:noop,rememberLastMicSlot:noop,setRoomScreenVisible:noop,renderCompanionViews:noop,
    updateIdentity:noop,updateGameStateView:()=>assert.equal(state.gameState,'main_menu'),
    renderSongSelectState:noop,
    saveSession:noop,startClientHeartbeat:noop,send:message=>sent.push(message),ensureCachedAvatarOnServer:noop,
    sendClockPing:noop,persistSettings:noop,startP2p:noop,logLine:noop,
    window:{setTimeout:noop,location:{replace:url=>redirected.push(url)}}});
  const start=app.indexOf("  if (message.type === 'client.joined') {");
  const end=app.indexOf("  if (message.type === 'host.disconnected')",start);
  vm.runInContext(app.slice(app.indexOf('function setMicrophoneCapabilities('), app.indexOf('function pitchDebugStatus(')),context);
  vm.runInContext('async function join(message){'+app.slice(start,end)+'}',context);
  for(const resumed of [false,true]) {
    state.gameState='waiting';
    await context.join({type:'client.joined',roomId:'room',slot:0,resumed,
      gameState:{state:'main_menu',seq:17,players:[{playerId:'phone',slot:0}]}});
    assert.equal(state.songSelect,null);
    assert.equal(state.party,null);
    assert.equal(state.localLikedSongIds.size,0);
    assert.equal(received.at(-1).type,'game.state');
    assert.equal(received.at(-1).seq,17);
    assert.equal(received.at(-1).players[0].playerId,'phone');
  }
  context.radioView=true;
  const readyBefore=sent.length;
  await context.join({type:'client.joined',roomId:'room',webApp:'catalog',displayCode:'ABCDE'});
  assert.equal(redirected.length,0);
  assert.equal(sent.length,readyBefore+1);
  assert.equal(sent.at(-1).type,'client.ready');
  context.radioView=false;
  await context.join({type:'client.joined',roomId:'room',webApp:'catalog',displayCode:'ABCDE'});
  assert.deepEqual(redirected,['/ABCDE']);
});

test('join cannot synchronize last-room cached numeric song IDs before native validation',()=>{
  const start=app.indexOf("  if (message.type === 'client.joined') {");
  const join=app.slice(start,app.indexOf("  if (message.type === 'host.disconnected')",start));
  assert.doesNotMatch(join,/hydrateCachedCatalog/);
  assert.match(join,/ensureCatalogRequested\('client-joined'\)/);
  assert.doesNotMatch(app,/syncPersistentLikesToBridge\(`cache-/);
});

function companionNavigation(state, radioView = false) {
  const preference = {}, visibility = new Map(), selections = new Map(), remembered = [];
  const leaveRoomButton = {}, changeRoomButton = {};
  const tabs = ['mic','songs','party','control','settings'];
  const buttons = tabs.map(tab => ({dataset:{tab},classList:{toggle(name,value) {
    if (name === 'hidden') visibility.set(tab,!value);
  }}}));
  const noop = () => {};
  const home = [], radioMoves = [];
  const radioPanel = {before:() => radioMoves.push('party'), prepend:() => radioMoves.push('radio')};
  const classes = new Set();
  const appScreen = {classList:{contains:name => classes.has(name), toggle(name,value) {
    if (value) classes.add(name);
    else classes.delete(name);
  }}};
  const context = vm.createContext({state,leaveRoomButton,changeRoomButton,
    appScreen,radioView,closePlaylistOverlay:noop,stopPhonePreview:noop,stopDeviceMusic:noop,
    renderPartyHome:(active,name) => home.push([active,name]),
    $:id => ({adminControlsPreference:preference,radioPanel})[id] ??
      {classList:{toggle:(_name,value) => selections.set(id,!value)}},
    document:{querySelectorAll:() => buttons,body:{classList:{toggle:noop}}},
    ensureCatalogRequested:noop,renderSongSelectState:noop,renderPartyState:noop,
    window:{scrollY:0,scrollTo:noop}, localStorage:{setItem:(_key,value) => remembered.push(value)},tabKey:'tab'});
  const start = app.indexOf('function canShowAdmin(');
  vm.runInContext(app.slice(start,app.indexOf('function applyRoomRole(',start)),context);
  const tabStart = app.indexOf('const tabScrollPositions');
  vm.runInContext(app.slice(tabStart,app.indexOf('function clientNowUs(',tabStart)),context);
  return {context,preference,visibility,selections,remembered,leaveRoomButton,changeRoomButton,home,radioMoves};
}

test('a guest cannot show Admin even with the preference stored on the phone', () => {
  const state = {role:'singer',settings:{showAdminControls:true}};
  const {context,preference,visibility,selections} = companionNavigation(state);
  context.renderCompanionNavigation();
  context.setTab('control');
  assert.equal(preference.hidden,true);
  assert.equal(visibility.get('control'),false);
  assert.equal(selections.get('settingsPanel'),true);
  state.role = 'controller';
  context.renderCompanionNavigation();
  assert.equal(preference.hidden,false);
  assert.equal(visibility.get('control'),true);
});

test('managed Party falls back to participation when the current tab leaves the stage', () => {
  const state = {managedCompanionRoles:true,role:'singer',slot:0,settings:{showAdminControls:true}};
  const {context,visibility,selections,remembered,leaveRoomButton,changeRoomButton} = companionNavigation(state);
  context.renderCompanionNavigation();
  context.setTab('songs');
  assert.ok(visibility.get('songs'));
  state.partyActive = true;
  state.gameState = 'party_lobby';
  context.renderCompanionNavigation();
  assert.deepEqual([...visibility].filter(([,visible]) => visible).map(([name]) => name),['party','settings']);
  assert.equal(selections.get('partyPanel'),true);
  assert.equal(selections.get('songsPanel'),false);
  assert.deepEqual(remembered,['songs']);
  assert.equal(leaveRoomButton.hidden,false);
  assert.equal(changeRoomButton.hidden,true);

  state.slot = 3;
  state.gameState = 'singing';
  context.renderCompanionNavigation();
  assert.ok(visibility.get('mic'));
  context.setTab('mic');
  state.slot = 0;
  context.renderCompanionNavigation();
  assert.equal(selections.get('partyPanel'),true);
  assert.equal(selections.get('micPanel'),false);

  state.role = 'controller';
  context.renderCompanionNavigation();
  assert.equal(visibility.get('songs'),false);
  assert.equal(visibility.get('control'),false);
  context.setTab('control');
  state.gameState = 'party_quiz';
  context.renderCompanionNavigation();
  assert.equal(visibility.get('control'),false);
  assert.equal(selections.get('partyPanel'),true);
  context.setTab('settings');
  assert.equal(selections.get('settingsPanel'),true);
  state.gameState = 'song_select';
  context.renderCompanionNavigation();
  assert.equal(visibility.get('songs'),false);
  state.partyActive = false;
  context.renderCompanionNavigation();
  assert.ok(visibility.get('songs'));
  assert.ok(visibility.get('control'));
  assert.equal(selections.get('songsPanel'),true);
  assert.deepEqual(remembered,['songs']);
});

test('a Radio phone enters Party even when it came from another tab', () => {
  const state = {name:'Singer', role:'controller', slot:3, settings:{showAdminControls:true}};
  const {context,visibility,selections,home,radioMoves} = companionNavigation(state, true);
  context.setTab('settings');
  state.partyActive = true;
  context.renderCompanionNavigation();
  assert.equal(selections.get('partyPanel'),true);
  assert.equal(visibility.get('mic'),false);
  assert.equal(visibility.get('control'),false);
  assert.deepEqual(home.at(-1),[true,'Singer']);
  assert.deepEqual(radioMoves,['party']);
  state.partyActive = false;
  context.renderCompanionNavigation();
  assert.deepEqual(home.at(-1),[false,'Singer']);
  assert.deepEqual(radioMoves,['party','radio']);
});

test('leaving a managed room clears the room link before a reload', () => {
  const calls = [];
  const context = vm.createContext({
    sendRelay:message => calls.push(message.type),leaveClosedRoom:() => calls.push('clear room'),
    history:{replaceState:(_state,_title,path) => calls.push(path)}
  });
  const start = app.indexOf('function leaveJoinedRoom(');
  vm.runInContext(app.slice(start,app.indexOf('function showJoinScreenForRoomChange(',start)),context);
  context.leaveJoinedRoom();
  assert.deepEqual(calls,['client.leave','clear room','/']);
});
