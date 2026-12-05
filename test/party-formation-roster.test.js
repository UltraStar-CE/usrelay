import test from 'node:test';
import assert from 'node:assert/strict';
import {PartyFormation} from '../party-formation.mjs';

test('opted-in formation assigns default teams, supports one singer, and lets singers form their own teams', () => {
  const singer = (playerId) => ({playerId, name:playerId, companionView:'full', conn:{}});
  const alice = singer('a');
  const bob = singer('b');
  const players = new Map([['a',alice],['b',bob]]);
  const lobby = {lobbyId:'open',maxTeams:3,maxPlayersPerTeam:2,maxParticipants:4,formTeamsTogether:true,minTeams:1};
  const act = (formation, who, what, fields={}) => formation.apply(who,{type:'party.formation.'+what,
    lobbyId:formation.id,revision:formation.revision,requestId:'next',...fields},players);
  const solo = PartyFormation.open({...lobby,maxTeams:1,maxParticipants:1});
  assert.deepEqual(act(solo,alice,'join'),{});
  assert.deepEqual(act(solo,alice,'ready').draft.teams,[{id:'team-1',name:'Team 1',
    players:[{playerId:'a',name:'a',phoneMic:false}]}]);
  assert.equal(PartyFormation.open({...lobby,minTeams:undefined,maxTeams:1,maxParticipants:1}),null);

  const formation = PartyFormation.open(lobby);
  assert.deepEqual(formation.teams.map(team=>team.name),['Team 1','Team 2']);
  assert.deepEqual(act(formation,alice,'join'),{});
  assert.deepEqual(act(formation,bob,'join'),{});
  assert.notEqual(formation.members.get('a').teamId,formation.members.get('b').teamId);
  assert.equal(act(formation,bob,'name',{teamId:'team-1',name:'Reserved',join:true}).reason,'organizer_required');
  assert.deepEqual(act(formation,bob,'name',{name:'Blue',join:true}),{});
  const blue = formation.teams.find(team=>team.name==='Blue');
  assert.deepEqual(act(formation,bob,'team',{teamId:blue.id,phoneMic:true}),{});
  assert.deepEqual(act(formation,alice,'ready').draft.teams.map(team =>
    [team.name,...team.players.map(player=>player.phoneMic)]),[['Team 1',false],['Blue',true]]);
});

test('mic repair retains the committed roster and accepts only microphone changes', () => {
  const alice = {playerId:'a',name:'Alice',conn:{},companionView:'full'};
  const late = {playerId:'b',name:'Late',conn:{},companionView:'full'};
  const players = new Map([['a',alice],['b',late]]);
  const formation = PartyFormation.open({lobbyId:'mics',maxTeams:2,maxPlayersPerTeam:2,maxParticipants:4,minTeams:1,
    betweenRounds:{organizer:'a',micOnly:true,teams:[
      {id:'blue',name:'Blue',localCount:0,players:[{playerId:'a',phoneMic:false}]}
    ]}},players);
  const act = (who,what,fields={}) => formation.apply(who,{type:'party.formation.'+what,
    lobbyId:'mics',revision:formation.revision,requestId:'next',...fields},players);
  assert.equal(formation.snapshot(players).micOnly,true);
  assert.equal(act(late,'join').reason,'mic_only');
  assert.equal(act(alice,'team',{teamId:''}).reason,'mic_only');
  assert.deepEqual(act(alice,'team',{teamId:'blue',phoneMic:true}),{});
  assert.equal(act(alice,'ready').draft.teams[0].players[0].phoneMic,true);
});

test('between-round roster seeds stable teams, protects local seats, and retires empty teams on Ready', () => {
  const alice={playerId:'a',name:'Alice',companionView:'full',conn:{}};
  const bob={playerId:'b',name:'Bob',conn:{}};
  const carol={playerId:'c',name:'Carol',conn:null};
  const dana={playerId:'d',name:'Dana',conn:{}};
  const players=new Map([['a',alice],['b',bob],['c',carol],['d',dana]]);
  const formation=PartyFormation.open({lobbyId:'intermission',maxTeams:3,maxPlayersPerTeam:2,maxParticipants:6,
    betweenRounds:{organizer:'a',teams:[
      {id:'blue',name:'Blue',localCount:1,players:[{playerId:'a',phoneMic:true}]},
      {id:'red',name:'Red',localCount:0,players:[{playerId:'b',phoneMic:false}]},
      {id:'gold',name:'Gold',localCount:0,players:[{playerId:'c',phoneMic:true}]}
    ]}},players);
  const act=(actor,action,fields={})=>formation.apply(actor,{
    type:'party.formation.'+action,lobbyId:'intermission',revision:formation.revision,
    requestId:'ready',...fields},players);
  assert.equal(formation.snapshot(players).betweenRounds,true);
  assert.equal(formation.snapshot(players).hostPlayerId,'a');
  assert.equal(act(bob,'remove',{targetPlayerId:'c'}).reason,'organizer_required');
  assert.equal(act(alice,'remove',{targetPlayerId:'b'}).reason,'player_connected');
  assert.equal(act(alice,'ready').reason,'player_disconnected');
  assert.deepEqual(act(alice,'remove',{targetPlayerId:'c'}),{});
  assert.equal(act(alice,'name',{teamId:'red',name:'Changed'}).reason,'teams_fixed');
  assert.deepEqual(act(bob,'join',{spectator:true}),{});
  assert.equal(act(alice,'ready').reason,'need_teams');
  assert.equal(formation.status,'forming');
  assert.deepEqual(act(dana,'join',{}),{});
  assert.equal(act(dana,'team',{teamId:'blue'}).reason,'team_full');
  assert.deepEqual(act(dana,'team',{teamId:'red'}),{});
  const {draft}=act(alice,'ready');
  assert.equal(draft.betweenRounds,true);
  assert.deepEqual(draft.teams.map(team=>[team.id,team.localCount,team.players]),[
    ['blue',1,[{playerId:'a',name:'Alice',phoneMic:true}]],
    ['red',0,[{playerId:'d',name:'Dana',phoneMic:false}]]
  ]);
  assert.equal(act(dana,'join',{spectator:true}).reason,'lobby_busy');
  assert.equal(formation.result({lobbyId:'intermission',requestId:'ready',accepted:true}, players),'a');
  assert.deepEqual(formation.snapshot(players).teams.map(team=>team.id),['blue','red']);
});

test('a rejected Ready removes departed identities and preserves resumable members', () => {
  const organizer = {playerId:'a',name:'Organizer',conn:{}};
  const removed = {playerId:'b',name:'Removed',conn:{}};
  const remaining = {playerId:'c',name:'Remaining',conn:{}};
  const players = new Map([['a', organizer], ['b', removed], ['c', remaining]]);
  const formation = PartyFormation.open({lobbyId:'fixture',maxTeams:2,maxPlayersPerTeam:2,maxParticipants:4});
  const act = (who, action, fields = {}) => formation.apply(who,{
    type:'party.formation.'+action,lobbyId:'fixture',revision:formation.revision,requestId:'ready',...fields
  },players);
  for (const player of players.values()) assert.deepEqual(act(player,'join'), {});
  for (const name of ['Blue','Red']) assert.deepEqual(act(organizer,'name',{name}), {});
  assert.deepEqual(act(organizer,'team',{teamId:'team-1'}), {});
  for (const player of [removed, remaining]) assert.deepEqual(act(player,'team',{teamId:'team-2'}), {});
  assert(act(organizer,'ready').draft);
  players.delete(removed.playerId);
  assert.equal(formation.remove(removed.playerId,players), false);
  remaining.conn = null;
  assert.equal(formation.result({lobbyId:'fixture',requestId:'ready',accepted:false}, players), 'a');
  assert.equal(formation.members.has(removed.playerId), false);
  assert.equal(act(organizer,'ready').reason, 'player_disconnected');
  remaining.conn = {};
  assert(act(organizer,'ready').draft);
});

test('a new team can replace a deserted team without inheriting its standings', () => {
  const alice = {playerId:'a',role:'singer',conn:{},name:'Alice'};
  const bob = {...alice,playerId:'b',name:'Bob'};
  const players = new Map([['a',alice],['b',bob]]);
  const formation = PartyFormation.open({lobbyId:'edit',maxTeams:2,maxPlayersPerTeam:2,maxParticipants:4,
    betweenRounds:{organizer:'a',allowNewTeams:true,teams:[
      {id:'old-a',name:'Blue',localCount:0,players:[{playerId:'a',phoneMic:true}]},
      {id:'old-b',name:'Gold',localCount:0,players:[{playerId:'b',phoneMic:false}]}
    ]}},players);
  const act = (who,what,fields={}) => formation.apply(who,{type:'party.formation.'+what,
    lobbyId:'edit',revision:formation.revision,requestId:'next',...fields},players);
  assert.equal(formation.snapshot(players).allowNewTeams,true);
  assert.equal(act(alice,'name',{name:'Green'}).reason,'team_limit');
  assert.deepEqual(act(bob,'team',{teamId:''}),{});
  assert.equal(act(bob,'name',{name:'Green'}).reason,'organizer_required');
  assert.deepEqual(act(alice,'name',{name:'Green'}),{});
  const green = formation.teams.find(team=>team.name==='Green');
  assert.match(green.id,/^party-/);
  assert.deepEqual(act(bob,'team',{teamId:green.id}),{});
  const {draft} = act(alice,'ready');
  assert.deepEqual(draft.teams.map(team=>team.id),['old-a',green.id]);
  assert.deepEqual(draft.teams[1].players,[{playerId:'b',name:'Bob',phoneMic:false}]);
});
