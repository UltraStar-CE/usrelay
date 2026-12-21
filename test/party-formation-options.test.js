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
  assert.equal(act(bob,'option',{values:{blind:3}}).reason,'organizer_required');
  assert.equal(act(alice,'option',{values:{min:3000,max:2000,blind:3}}).reason,'invalid_round_options');
  assert.deepEqual(formation.snapshot(players).roundDefaults,{min:1000,max:2000,blind:0});
  assert.deepEqual(act(alice,'option',{values:{min:3000,max:4000,blind:3}}),{});
  assert.deepEqual(formation.snapshot(players).roundDefaults,{min:3000,max:4000,blind:3});
  assert.deepEqual(act(alice,'option',{values:{min:1000,max:2000,blind:3}}),{});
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

test('between-round roster edits can update the session reaction setting without round preferences', () => {
  const alice = {playerId:'a',name:'Alice',conn:{}};
  const bob = {playerId:'b',name:'Bob',conn:{}};
  const players = new Map([['a',alice],['b',bob]]);
  const roundSchema = {label:'Party settings',options:[
    {key:'audience_reactions',label:'Audience reactions',default:0,values:[0,1].map(choice)},
  ]};
  const formation = PartyFormation.open({
    lobbyId:'next', maxTeams:3, maxPlayersPerTeam:4, maxParticipants:12, roundSchema,
    betweenRounds:{organizer:'a',teams:[
      {id:'blue', name:'Blue', localCount:0, players:[{playerId:'a',phoneMic:true}]},
      {id:'gold', name:'Gold', localCount:0, players:[{playerId:'b',phoneMic:true}]},
    ]},
  },players);
  const act = (action, fields = {}) => formation.apply(alice,{
    type:'party.formation.'+action,lobbyId:'next',revision:formation.revision,requestId:'next',...fields,
  },players);
  assert.equal(act('option',{values:{audience_reactions:1}}).reason,'invalid_round_options');
  assert.deepEqual(act('option',{key:'audience_reactions',value:1}),{});
  assert.deepEqual(act('ready').draft.roundDefaults,{audience_reactions:1});
});

test('expanded effect schema fits the bounded formation settings list', () => {
  const options = Array.from({length:37}, (_, i) =>
    ({key:'rule_' + i,label:'Rule',default:0,values:[0,1].map(choice)}));
  assert.ok(open({label:'Settings', options}));
  assert.equal(open({label:'Settings', options:options.concat(options.slice(0,12).map(
    field => ({...field,key:'extra_' + field.key})))}),null);
});
