import test from 'node:test';
import assert from 'node:assert/strict';
import {createPartyFormation} from '../public/party-formation.js';

class Element {
  constructor(document) {
    this.ownerDocument = document;
    this.children = [];
    this.handlers = {};
  }
  querySelector(selector) {
    return this.childrenBySelector.get(selector);
  }
  closest() { return this; }
  setAttribute(name, value) { this[name] = value; }
  addEventListener(name, handler) { this.handlers[name] = handler; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  before(element) { this.previous = element; }
}

function setupFormation(canUseMic = true) {
  const stored = new Map([['usce.party.organizerPreferences.v1', JSON.stringify({choir:2, cues:3, team_highscores:0})]]);
  const document = {
    createElement: () => new Element(document),
    defaultView: {
      localStorage: {
        getItem: key => stored.get(key),
        setItem: (key, value) => stored.set(key, value),
      },
    },
  };
  const panel = document.createElement();
  panel.parentElement = {classList:{toggle(){}}};
  panel.childrenBySelector = new Map(['h2', '[role=status]', ...[
    'role', 'players', 'join', 'observe', 'team', 'mic', 'organizer', 'mic-choice', 'ready', 'create', 'join-help',
  ].map(name => `[data-formation-${name}]`)].map(name => [name, document.createElement()]));
  const organizer = panel.querySelector('[data-formation-organizer]');
  organizer.childrenBySelector = new Map(['select', 'input', '[data-formation-save]']
    .map(name => [name, document.createElement()]));
  const create = panel.querySelector('[data-formation-create]');
  create.childrenBySelector = new Map(['input','button']
    .map(name => [name, document.createElement()]));
  const signup = document.createElement();
  signup.childrenBySelector = new Map(['button','[role=status]'].map(name => [name, document.createElement()]));
  document.getElementById = () => signup;
  const sent = [];
  const ui = createPartyFormation({panel, identity:()=>({playerId:'local'}),
    send: message => { sent.push(message); return true; }, canUseMic});
  return {stored,panel,organizer,signup,sent,ui};
}

test('joining uses the game mic and shows the confirmed team across companion views', () => {
  for (const canUseMic of [true, false]) {
    const {panel, organizer, sent, ui} = setupFormation(canUseMic);
    const field = name => panel.querySelector(`[data-formation-${name}]`);
    const host = {playerId:'host', name:'Jo', connected:true, teamId:'red'};
    const view = {type:'party.formation.state', lobbyId:'lobby', status:'forming', revision:1,
      formTeamsTogether:true, hostPlayerId:'host', participants:[host],
      teams:[{id:'red', name:'Red'}, {id:'blue', name:'Blue'}]};
    ui.handle(view);
    assert.equal(field('join').textContent, 'Join a team');
    assert.equal(field('observe').textContent, 'Watch and cheer');
    assert.equal(field('mic-choice').hidden, true);
    assert.equal(organizer.hidden, true);
    field('join').handlers.click();
    assert.equal(sent[0].phoneMic, false);
    assert.equal(sent[0].spectator, false);
    assert.equal(panel.querySelector('h2').textContent, 'Join the Party');
    ui.handle({type:'party.formation.ack', lobbyId:'lobby', requestId:sent[0].requestId, accepted:true});
    const me = {playerId:'local', connected:true, teamId:'blue', spectator:false};
    ui.handle({...view, revision:2, participants:[host, me]});
    assert.equal(panel.querySelector('h2').textContent, 'Your team: Blue');
    assert.equal(field('role').textContent, 'Waiting for Jo to confirm teams.');
    assert.equal(field('mic-choice').hidden, !canUseMic);
    assert.equal(field('mic').checked, false);
    ui.handle({...view, revision:3, participants:[host, {...me, spectator:true, teamId:''}]});
    assert.equal(panel.querySelector('h2').textContent, 'Watching the Party');
    assert.equal(field('mic-choice').hidden, true);
    assert.equal(field('join').hidden, false);
    ui.reset();
  }
});

test('new organizers restore compatible preferences and remember accepted changes on this device', () => {
  const {stored,panel,organizer,sent,ui} = setupFormation();
  const view = {
    type:'party.formation.state', status:'forming', lobbyId:'lobby', revision:1,
    formTeamsTogether:true, offerPreferences:true, minTeams:1,
    participants:[{playerId:'local',connected:true,teamId:'team-1'}], teams:[{id:'team-1',name:'Team 1'}],
    roundDefaults:{choir:0, cues:0, team_highscores:1},
    roundSchema:{label:'Settings', options:[
      {key:'choir', label:'Choir', values:[{value:0,label:'Off'}, {value:1,label:'Rehearsal'}]},
      {key:'cues', label:'Cues', values:[{value:0,label:'All'}, {value:3,label:'None'}]},
      {key:'team_highscores', label:'Save team highscores', values:[{value:0,label:'Yes'}, {value:1,label:'Ask'}]},
    ]},
  };
  const [fields, apply] = organizer.children[0].children;
  ui.handle({...view, hostPlayerId:'other'});
  assert.equal(apply.disabled,true);
  apply.handlers.click();
  assert.deepEqual(sent,[]);
  ui.handle({...view, hostPlayerId:'local', offerPreferences:false});
  assert.equal(fields.children.length, 1, 'Keep the retired highscore setting hidden');
  assert.deepEqual(sent,[], 'taking over a lobby must keep its existing settings');
  assert.equal(panel.querySelector('[data-formation-ready]').disabled,false,'a single participant can confirm');
  ui.handle({...view, lobbyId:'new', hostPlayerId:'local'});
  assert.equal(sent.length,1);
  assert.deepEqual(sent[0].values,{cues:3}, 'omit incompatible values from this game schema');
  ui.handle({type:'party.formation.ack',lobbyId:'new',requestId:sent[0].requestId,accepted:true});
  const restored = {...view,lobbyId:'new',hostPlayerId:'local', revision:2,
    offerPreferences:false,roundDefaults:{choir:0,cues:3}};
  ui.handle(restored);
  const singingOptions = fields.children[0].children[1];
  const choirChoices = singingOptions.children[0];
  const rehearsal = choirChoices.children[2].children[0];
  assert.equal(rehearsal.type,'radio');
  rehearsal.checked = true;
  rehearsal.handlers.change();
  ui.handle({type:'party.formation.ack',lobbyId:'new',requestId:sent[1].requestId,accepted:true});
  ui.handle({...restored,revision:3,roundDefaults:{choir:1,cues:3}});
  assert.deepEqual(JSON.parse(stored.values().next().value),{choir:1,cues:3});
  ui.reset();
});

test('late singers can wait, request the next round and join the opened roster without a phone mic', () => {
  const {signup,sent,ui} = setupFormation();
  const button = signup.querySelector('button');
  const availability = {type:'party.formation.availability',status:'waiting',revision:1,eligible:true};
  ui.handle(availability);
  assert.equal(signup.hidden,false);
  assert.equal(button.hidden,false);
  ui.handle({...availability,status:'available',revision:2,eligible:false});
  assert.equal(signup.hidden,true,'existing singers do not need to join again');
  ui.handle({...availability,status:'available',revision:3});
  button.handlers.click();
  assert.equal(sent[0].type,'party.formation.request');
  assert.equal(sent[0].revision,3);
  assert.equal(button.disabled,true);
  ui.handle({...availability,status:'closed',revision:4});
  const edit = {type:'party.formation.state',lobbyId:'next',status:'forming',revision:1,
    betweenRounds:true,minTeams:1,formTeamsTogether:true,teams:[{id:'one',name:'One'}],
    participants:[],hostPlayerId:'host'};
  ui.handle(edit);
  assert.equal(signup.hidden,true);
  assert.deepEqual(sent[1],{type:'party.formation.join',lobbyId:'next',revision:1,
    requestId:sent[1].requestId,spectator:false,phoneMic:false});
  ui.reset();
  assert.equal(signup.hidden,true);
});

test('a guest can queue and cancel signup during play, then joins when teams open', () => {
  const {signup,sent,ui} = setupFormation();
  const button = signup.querySelector('button');
  ui.setPartyActive(true);
  assert.equal(signup.hidden,false);
  button.handlers.click();
  assert.equal(button.textContent,'Cancel signup');
  assert.deepEqual(sent,[], 'a running round is never interrupted by signup');
  button.handlers.click();
  assert.equal(button.textContent,'Join next round');
  button.handlers.click();
  ui.clearLobby();
  ui.handle({type:'party.formation.availability',status:'available',revision:4,eligible:true});
  assert.equal(sent[0].type,'party.formation.request');
  ui.handle({type:'party.formation.state',lobbyId:'open',status:'forming',revision:1,
    betweenRounds:true,teams:[{id:'one',name:'One'}],participants:[],hostPlayerId:'host'});
  assert.equal(sent[1].type,'party.formation.join');
  assert.equal(sent[1].phoneMic,false);
  ui.reset();
  assert.equal(signup.hidden,true);
});

test('paired chance and coverage follow the host and game defaults', () => {
  const {organizer,sent,ui} = setupFormation();
  const values = [0,5,10,50,100].map(value => ({value,label:String(value)}));
  const effect = {key:'hide_lyrics', label:'Hide lyrics (%)', values};
  const coverage = {key:'hide_lyrics_coverage', label:'Share of lines', values};
  const state = {
    type:'party.formation.state', status:'forming', lobbyId:'effects', revision:1,
    hostPlayerId:'local', formTeamsTogether:true, minTeams:1,
    participants:[{playerId:'local',connected:true,teamId:'one'}], teams:[{id:'one',name:'One'}],
    roundDefaults:{hide_lyrics:50,hide_lyrics_coverage:5},
    roundSchema:{label:'Settings', options:[effect,coverage]},
  };
  const grid = () => organizer.children[0].children[0].children[0].children[1];
  ui.handle({...state,hostPlayerId:'other'});
  assert.equal(grid().children[0].children[2].children[1].disabled,true);
  ui.handle(state);
  assert.equal(grid().children.length,1);
  const [title,chance,lines] = grid().children[0].children;
  assert.equal(title.textContent,'Hide lyrics');
  assert.equal(chance.children[1].value, 50);
  assert.equal(lines.children[1].value, 5);
  lines.children[1].value = '10';
  lines.children[1].handlers.change();
  assert.equal(sent[0].key,'hide_lyrics_coverage');
  assert.equal(sent[0].value,10);
  ui.handle({type:'party.formation.ack',lobbyId:'effects',requestId:sent[0].requestId,accepted:true});
  ui.handle({...state,revision:2,roundDefaults:{hide_lyrics:0,hide_lyrics_coverage:10}});
  assert.equal(grid().children[0].children[2].children[1].disabled,true);
  ui.handle({...state,revision:3,roundSchema:{label:'Settings',options:[effect]}});
  assert.equal(grid().children[0].className,'formation-slider');
  ui.reset();
});
