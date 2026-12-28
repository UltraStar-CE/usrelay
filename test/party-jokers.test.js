import test from 'node:test';
import assert from 'node:assert/strict';
import {createPartyJokers} from '../public/party-jokers.js';

function setup() {
  const panel = {hidden:true, ownerDocument:{createElement:()=>({})},
    replaceChildren(){this.nodes=[];}, append(node){this.nodes.push(node);}};
  const commands = [];
  const {handle, reset} = createPartyJokers(panel, (...args)=>commands.push(args));
  const gameState = {type:'game.state',state:'song_select',partyActive:true};
  const selection = {type:'song.select.state', screenActive:true, currentSong:{title:'Test'},
    apiCapabilities:['song.joker'], jokers:{revision:7,teams:[
      {name:'Blue',left:0,available:false}, {name:'Red',left:0,free:true,available:true}]}};
  return {panel, commands, handle, reset, gameState, selection};
}

test('joker buttons follow Party, role, capability and the current picker across reconnects', () => {
  const {panel, commands, handle, reset, gameState, selection} = setup();
  handle({type:'client.joined',playerId:'me',role:'singer',gameState});
  handle(selection);
  assert.ok(panel.hidden);
  handle({type:'player.assigned',playerId:'me',role:'controller'});
  assert.equal(panel.hidden,false);
  assert.ok(panel.nodes[1].disabled);
  const free = panel.nodes[2];
  assert.match(free.textContent,/Red .*Free/);
  handle(selection);
  assert.equal(panel.nodes[2],free);
  free.onclick();
  handle({...selection,jokers:{revision:8,choosing:1}});
  free.onclick();
  panel.nodes[2].onclick();
  assert.deepEqual(commands,[['song.joker',{index:1,itemIndex:7,text:'use'}],
    ['song.joker',{index:1,itemIndex:8,text:'next'}]]);
  handle({type:'host.disconnected'});
  assert.ok(panel.hidden);
  handle(gameState);
  handle({...selection,apiCapabilities:[]});
  assert.ok(panel.hidden);
  handle(selection);
  assert.equal(panel.hidden,false);
  handle({...gameState,state:'singing'});
  assert.ok(panel.hidden);
  reset();
  handle(gameState);
  handle(selection);
  assert.ok(panel.hidden);
});

test('selection deltas retain joker controls until the game withdraws them', () => {
  const {panel, commands, handle, gameState, selection} = setup();
  const delta = {type:'song.select.state', screenActive:true, selectedSongId:4};
  handle({type:'client.joined',playerId:'me',role:'controller',gameState});
  handle(selection);
  const free = panel.nodes[2];
  handle(delta);
  handle(gameState);
  assert.equal(panel.hidden,false);
  assert.equal(panel.nodes[2],free);
  free.onclick();
  handle({...delta,jokers:{revision:8,choosing:1}});
  assert.equal(panel.nodes[0].textContent,'Test');
  panel.nodes[2].onclick();
  assert.deepEqual(commands,[['song.joker',{index:1,itemIndex:7,text:'use'}],
    ['song.joker',{index:1,itemIndex:8,text:'next'}]]);

  for (const withdrawal of [{apiCapabilities:[]}, {screenActive:false}, {jokers:null}]) {
    handle(selection);
    assert.equal(panel.hidden,false);
    handle({...delta,...withdrawal});
    assert.ok(panel.hidden);
    handle(delta);
    assert.ok(panel.hidden);
  }
});
