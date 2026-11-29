import test from 'node:test';
import assert from 'node:assert/strict';
import {PartyFormation} from '../party-formation.mjs';

const choice = value => ({value,label:String(value)});
const schema = {label:'Custom round',options:[
  {key:'min',label:'Minimum',default:1000,values:[1000,3000,9000].map(choice),maximum:'max'},
  {key:'max',label:'Maximum',default:5000,values:[2000,4000,5000].map(choice)},
  {key:'blind',label:'Cues',default:0,values:[0,3].map(choice)}
]};
const open = roundSchema => PartyFormation.open({
  lobbyId:'fixture',maxTeams:3,maxPlayersPerTeam:4,maxParticipants:12,roundSchema
});

test('organizer round defaults validate, preserve linked bounds and transfer with the ready draft', () => {
  const formation = open(schema);
  const alice = {playerId:'a',name:'Alice',conn:{}};
  const bob = {playerId:'b',name:'Bob',conn:{}};
  const players = new Map([['a',alice],['b',bob]]);
  const act = (actor, action, fields = {}) => formation.apply(actor,{
    type:'party.formation.'+action, lobbyId:'fixture', revision:formation.revision,
    requestId:'request', ...fields
  },players);

  assert.deepEqual(act(alice,'join'), {});
  assert.deepEqual(act(bob,'join'), {});
  assert.equal(act(bob,'option',{key:'blind',value:3}).reason,'organizer_required');
  assert.equal(act(alice,'option',{key:'min',value:9000}).reason,'invalid_round_options');
  assert.deepEqual(formation.snapshot(players).roundDefaults,{min:1000,max:5000,blind:0});
  assert.deepEqual(act(alice,'option',{key:'max',value:2000}),{});
  assert.deepEqual(act(alice,'option',{key:'min',value:3000}),{});
  assert.deepEqual(formation.snapshot(players).roundDefaults,{min:3000,max:4000,blind:0});
  assert.deepEqual(act(alice,'option',{key:'max',value:2000}),{});
  assert.deepEqual(formation.snapshot(players).roundDefaults,{min:1000,max:2000,blind:0});
  assert.deepEqual(act(alice,'option',{key:'blind',value:3}),{});
  assert.equal(formation.transfer('b',players),true);
  assert.equal(act(alice,'option',{key:'blind',value:0}).reason,'organizer_required');
  assert.equal(act(bob,'option',{key:'blind',value:0,revision:formation.revision-1}).reason,'stale_roster');
  assert.deepEqual(act(bob,'name',{name:'Blue'}),{});
  assert.deepEqual(act(bob,'name',{name:'Gold'}),{});
  assert.deepEqual(act(alice,'team',{teamId:'team-1'}),{});
  assert.deepEqual(act(bob,'team',{teamId:'team-2'}),{});
  const {draft} = act(bob,'ready',{roundDefaults:{blind:0}});
  assert.equal(draft.hostPlayerId,'b');
  assert.deepEqual(draft.roundDefaults,{min:1000,max:2000,blind:3});
});

test('older native lobbies still open without options and malformed range schemas are rejected', () => {
  assert.equal(open(undefined).snapshot(new Map()).roundDefaults,undefined);
  const malformed=structuredClone(schema);
  malformed.options[0].maximum='missing';
  assert.equal(open(malformed),null);
});
