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
  addEventListener(name, handler) { this.handlers[name] = handler; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  before(element) { this.previous = element; }
}

test('saved organizer preferences require an explicit action by the current organizer', () => {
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
    'role', 'players', 'join', 'observe', 'team', 'mic', 'organizer',
  ].map(name => `[data-formation-${name}]`)].map(name => [name, document.createElement()]));
  const organizer = panel.querySelector('[data-formation-organizer]');
  organizer.childrenBySelector = new Map(['select', 'input', '[data-formation-save]', '[data-formation-ready]']
    .map(name => [name, document.createElement()]));
  const sent = [];
  const ui = createPartyFormation({panel, identity:()=>({playerId:'local'}),
    send: message => { sent.push(message); return false; }, canUseMic:true});
  const view = {
    type:'party.formation.state', status:'forming', lobbyId:'lobby', revision:1,
    participants:[], teams:[], roundDefaults:{choir:0, cues:0, team_highscores:1},
    roundSchema:{label:'Settings', options:[
      {key:'choir', label:'Choir', values:[{value:0,label:'Off'}, {value:1,label:'Rehearsal'}]},
      {key:'cues', label:'Cues', values:[{value:0,label:'All'}, {value:3,label:'None'}]},
      {key:'team_highscores', label:'Save team highscores', values:[{value:0,label:'Yes'}, {value:1,label:'Ask'}]},
    ]},
  };
  const settings = organizer.querySelector('[data-formation-ready]').previous;
  const [save, apply] = settings.children[2].children;

  ui.handle({...view, hostPlayerId:'other'});
  assert.equal(apply.disabled,true);
  apply.handlers.click();
  assert.deepEqual(sent,[]);
  ui.handle({...view, hostPlayerId:'local'});
  assert.equal(apply.disabled,false);
  assert.equal(settings.children[1].children.length, 1, 'Hide the retired setting even with an older game');
  assert.deepEqual(sent,[], 'taking over a lobby must keep its existing settings');
  apply.handlers.click();
  assert.equal(sent.length,1);
  assert.deepEqual(sent[0].values,{cues:3}, 'omit incompatible values from this game schema');
  save.handlers.click();
  assert.deepEqual(JSON.parse(stored.values().next().value),view.roundDefaults);
  ui.handle({...view, hostPlayerId:'local', betweenRounds:true});
  assert.equal(settings.children[2].hidden,true);
  apply.handlers.click();
  assert.equal(sent.length,1);
});
