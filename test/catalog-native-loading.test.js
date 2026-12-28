import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {loadSongs} from '../public/song-query.js';
import {partyActiveFromState} from '../public/companion-views.js';
const source=readFileSync(new URL('../public/catalog/catalog.js',import.meta.url),'utf8');
function harness(request){
 const state={ws:{readyState:1},playerId:'p',roomId:'a',catalogInFlight:false,songSelect:{playlists:[{index:4,name:'Saved'}],curPlaylist:4}};
 const completed=[];
 const partyQuiz={sealed:false};
 const context=vm.createContext({state,partyQuiz,WebSocket:{OPEN:1},shortRequestId:()=> 'test',render:()=>{},updateStatus:()=>{},loadSongs,apiRequests:{request},
  finishCatalogTransfer:async message=>{completed.push(message);state.catalogInFlight=false;}});
 vm.runInContext(source.slice(source.indexOf('async function requestCatalog('),source.indexOf('async function finishCatalogTransfer(')),context);
 return {state,context,completed,partyQuiz};
}
test('catalog frontend consumes generic song query and retains playlist metadata',async()=>{
 const h=harness(async(command,args)=>{assert.equal(command,'song.list');return {accepted:true,data:{snapshotId:'s',offset:args.offset,total:1,songs:[{songId:2,title:'Fixture'}]}};});
 assert.equal(await h.context.requestCatalog(),true);
 assert.equal(h.state.transfer.chunks[0].songId,2);
 assert.equal(h.completed[0].state.curPlaylist,4);
 assert.equal(h.completed[0].state.playlists[0].name,'Saved');
});
test('catalog ignores old query completion after switching rooms',async()=>{
 let resolve;const h=harness(()=>new Promise(r=>{resolve=r;}));
 const pending=h.context.requestCatalog();h.state.roomId='b';
 resolve({accepted:true,data:{snapshotId:'s',offset:0,total:0,songs:[]}});
 assert.equal(await pending,false);assert.equal(h.completed.length,0);
});
test('catalog query failure clears loading and exposes retryable error',async()=>{
 const h=harness(async()=>({accepted:false,reason:'disconnected'}));
 assert.equal(await h.context.requestCatalog(),false);
 assert.equal(h.state.catalogInFlight,false);assert.match(h.state.progress.message,/disconnected/);
});
test('catalog defers loading during a private quiz and can load after the reveal',async()=>{
 let requested=0;
 const h=harness(async()=>{requested++;return {accepted:true,data:{snapshotId:'s',offset:0,total:0,songs:[]}};});
 h.partyQuiz.sealed=true;
 assert.equal(await h.context.requestCatalog(),false);
 assert.equal(requested,0);
 assert.equal(h.state.catalogRefreshAfterQuiz,true);
 h.partyQuiz.sealed=false;
 assert.equal(await h.context.requestCatalog(),true);
 assert.equal(requested,1);
 assert.equal(h.state.catalogRefreshAfterQuiz,false);
});

test('catalog retries an authenticated room without discarding its current browsing state', async () => {
  const filters = {searchText:'ABBA', resultLimit:120, modalSong:{songId:4}};
  const state = {...filters, roomId:'room', pendingCommands:new Map(),
    ws:{close:() => calls.push('close')}};
  const calls = [], timers = new Map();
  const noop = () => {};
  const context = vm.createContext({state,peerMedia:{close(){},join(){}}, performance:{now:() => 100},
    partyJokers:{reset:noop,suspend:noop,handle:noop},
    partyAudience:{suspend:() => calls.push('suspend'), reset:noop, handle:noop},
    partySeats:{reset:noop,handle:noop}, partyQuiz:{reset:noop,handle:noop},
    partyFormation:{reset:noop,clearLobby:noop,handle:noop}, apiRequests:{disconnect:noop},
    ui:{joinScreen:{classList:{add:noop}},appScreen:{classList:{remove:noop}}},
    saveSession:noop, send:noop, render:noop, updateStatus:noop, renderCompanionViews:noop,
    partyActiveFromState, renderPartyHome:noop,
    stopPreview:noop, requestCatalog:noop,
    connectAndJoin:(...args) => calls.push(args),
    window:{setInterval:noop,clearInterval:noop,setTimeout:fn => {
      timers.set(1,fn);
      return 1;
    },clearTimeout:id => timers.delete(id)}});
  const start = source.indexOf('function updatePartyView(');
  vm.runInContext(source.slice(start,source.indexOf('function leaveClosedRoom(',start)),context);
  await context.handleMessage({type:'client.joined',roomId:'room',displayCode:'ABCD',
    role:'controller',playerId:'original',playerToken:'secret',name:'Singer'});
  context.reconnect();
  context.reconnect();
  assert.equal(timers.size,1);
  assert.equal(state.hostRecovering,true);
  assert.deepEqual(calls,['suspend','close']);
  const retry = timers.get(1);
  retry();
  assert.deepEqual(JSON.parse(JSON.stringify(calls[2])),['ABCD','Singer',{playerId:'original',playerToken:'secret'},null]);
  for (const [key,value] of Object.entries(filters)) assert.equal(state[key],value);
});

test('catalog stops a preview and pending library request on entry to Party, then restores browsing', async () => {
  const calls = [];
  const state = {catalogInFlight:true, requestId:'old', partyActive:false, name:'Singer'};
  const home = [];
  const context = vm.createContext({state,
    partyActiveFromState, renderPartyHome:(active,name) => home.push([active,name]),
    ui:{appScreen:{classList:{toggle:(name,value) => calls.push([name,value])}}},
    partyFormation:{setPartyActive:active => calls.push(['formation',active])},
    apiRequests:{disconnect:() => calls.push('cancel catalog')},
    closeModal:() => calls.push('close preview'),
    requestCatalog:() => calls.push('load catalog'),
  });
  const start = source.indexOf('function updatePartyView(');
  vm.runInContext(source.slice(start,source.indexOf('async function handleMessage(',start)),context);
  context.updatePartyView({state:'party_options'});
  assert.equal(state.catalogInFlight,false);
  assert.equal(state.requestId,'');
  context.updatePartyView({partyActive:true});
  context.updatePartyView({partyActive:false});
  assert.deepEqual(calls,[
    ['native-party',true], ['formation',true], 'close preview', 'cancel catalog',
    ['native-party',false], ['formation',false], 'load catalog',
  ]);
  assert.deepEqual(home,[[true,'Singer'],[true,'Singer'],[false,'Singer']]);
});
