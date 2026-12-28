import test from 'node:test';
import assert from 'node:assert/strict';
import {PartyAudience} from '../party-audience.mjs';
import {createPartyAudience} from '../public/party-audience.js';

test('audience ballot is stable across reconnects and closes without a forced winner', () => {
  let now = 100;
  const audience = new PartyAudience(() => now);
  const options = {id:'first', kind:'vote', targets:['Blue','Gold'], durationMs:1000};
  assert.equal(audience.open(options,['one','two']),true);
  assert.deepEqual(audience.result().counts,[0,0]);
  assert.equal(audience.act('singer',{id:'first',target:0,sequence:1}),false);
  assert.equal(audience.act('one',{id:'first',target:0,sequence:1}),true);
  assert.equal(audience.view('one').voted,true);
  assert.equal(audience.act('one',{id:'first',target:1,sequence:2}),false);
  assert.equal(audience.act('two',{id:'first',target:1,sequence:1}),true);
  now += 1000;
  assert.deepEqual(audience.result(true).counts,[1,1]);
  assert.equal(audience.act('two',{id:'first',target:0,sequence:2}),false);
});

test('rapid taps are timed per identity and cannot be replayed into another window', () => {
  let now = 0;
  const audience = new PartyAudience(() => now);
  const options = {id:'first', kind:'tap', targets:['Blue','Gold'], durationMs:1000};
  audience.open(options,['one','two']);
  assert.equal(audience.act('one',{id:'first',target:0,sequence:1}),true);
  assert.equal(audience.act('one',{id:'first',target:0,sequence:2}),false);
  assert.equal(audience.act('two',{id:'first',target:1,sequence:1}),true);
  now += 160;
  assert.equal(audience.act('one',{id:'first',target:0,sequence:2}),false);
  assert.equal(audience.act('one',{id:'first',target:0,sequence:3}),true);
  assert.deepEqual(audience.result().counts,[2,1]);
  audience.open({...options,id:'second',kind:'challenge'},['one']);
  assert.equal(audience.act('one',{id:'first',target:0,sequence:4}),false);
  assert.equal(audience.act('one',{id:'second',target:0,sequence:5}),true);
  assert.equal(audience.act('one',{id:'second',target:0,sequence:6}),false);
});

test('ordinary reactions preserve aggregate bursts alongside their per-target deltas', () => {
  const audience = new PartyAudience(() => 0);
  audience.open({id:'react',kind:'reaction',targets:['Alex','Chris'],durationMs:1000},['one','two']);
  assert.equal(audience.act('one',{id:'react',target:0,reaction:'thumb',sequence:1}),true);
  assert.equal(audience.act('two',{id:'react',target:0,reaction:'unknown',sequence:1}),false);
  assert.equal(audience.act('two',{id:'react',target:1,reaction:'thumb',sequence:1}),true);
  const result = audience.result();
  assert.deepEqual(result.burst,{thumb:2});
  assert.deepEqual(result.bursts,[{target:0,reaction:'thumb',count:1},{target:1,reaction:'thumb',count:1}]);
  assert.deepEqual(audience.result(true),{type:'party.audience.result',id:'react',kind:'reaction',
    counts:[1,1],burst:{},bursts:[],closed:true});
});

test('ordinary reaction taps allow a short burst and refill at a bounded per-player rate', () => {
  let now = 0;
  const audience = new PartyAudience(() => now);
  audience.open({id:'react',kind:'reaction',targets:['Alex'],durationMs:1000},['one','two']);
  const tap = (player, sequence) => audience.act(player,{id:'react',target:0,reaction:'heart',sequence});
  for (let sequence = 1; sequence <= 5; sequence++) assert.equal(tap('one',sequence),true);
  assert.equal(tap('one',6),false);
  assert.equal(tap('two',1),true);
  now = 124;
  assert.equal(tap('one',7),false);
  now = 125;
  assert.equal(tap('one',7),false,'a rate-limited sequence cannot be replayed');
  assert.equal(tap('one',8),true);
  assert.deepEqual(audience.result().bursts,[{target:0,reaction:'heart',count:7}]);
});

test('cheers batch by target and reaction while a player supports only their last target', () => {
  let now = 0;
  const audience = new PartyAudience(() => now);
  assert.equal(audience.open({id:'live',kind:'cheer',targets:['Blue','Gold'],durationMs:86400000},['one','two']),true);
  const act = (player, target, reaction, sequence) => audience.act(player,{id:'live',target,reaction,sequence});
  assert.equal(act('one',0,'heart',1),true);
  assert.equal(act('two',0,'heart',1),true);
  assert.equal(act('three',1,'clap',1),false);
  now = 159;
  assert.equal(act('one',1,'clap',2),false);
  now = 160;
  assert.equal(act('one',1,'clap',3),true);
  assert.deepEqual(audience.result(),{type:'party.audience.result',id:'live',kind:'cheer',counts:[1,1],
    eligibleCount:2,bursts:[{target:0,reaction:'heart',count:2},{target:1,reaction:'clap',count:1}],closed:false});
  assert.equal(audience.nextCheerExpiry(),4000);
  now = 4000;
  assert.deepEqual(audience.result().counts,[0,1]);
  assert.deepEqual(audience.result().bursts,[]);
  audience.setReactionEligibility('one',false);
  audience.setReactionEligibility('three',true);
  assert.equal(audience.view('three').eligible,true);
  assert.equal(audience.view('one').eligible,false);
  assert.deepEqual(audience.result().counts,[0,0]);
  assert.equal(audience.result().eligibleCount,2);
  audience.setReactionEligibility('one',true);
  assert.equal(act('one',1,'clap',3),false,'reconnecting does not reset the sequence');
});

test('phone cheer buttons expose team and reaction and send repeated taps', () => {
  const document = {createElement: () => ({setAttribute(key,value) { this[key] = value; }})};
  const panel = {ownerDocument:document,dataset:{},children:[],
    append(child) { this.children.push(child); }, replaceChildren() { this.children = []; }};
  const sent = [];
  const ui = createPartyAudience({panel,send:action => sent.push(action)});
  try {
    ui.handle({type:'party.audience.state', id:'live',kind:'cheer',targets:['Blue','Gold'],eligible:true,remainingMs:86400000});
    assert.equal(panel.hidden,false);
    assert.equal(panel.dataset.kind,'cheer');
    assert.equal(panel.children.length,7);
    assert.equal(panel.children[4]['aria-label'],'Heart for Gold');
    panel.children[4].onclick();
    panel.children[4].onclick();
    assert.deepEqual(sent[1],{type:'party.audience.action',id:'live',target:1,reaction:'heart',sequence:sent[0].sequence + 1});
    const heart = panel.children[4];
    ui.suspend();
    assert.equal(panel.hidden,false);
    assert.equal(heart.disabled,true);
    heart.onclick();
    assert.equal(sent.length,2);
    ui.handle({type:'party.audience.state',id:'previous',remainingMs:0});
    assert.equal(panel.children[4],heart);
    ui.handle({type:'party.audience.state', id:'live',kind:'cheer',targets:['Blue','Gold'],eligible:true,remainingMs:86000000});
    assert.equal(heart.disabled,false);
    assert.equal(panel.children[4],heart);
    heart.onclick();
    assert.equal(sent[2].sequence,sent[1].sequence + 1);
    ui.handle({type:'party.audience.state',id:'live',remainingMs:0});
    assert.equal(panel.hidden,true);
    assert.deepEqual(panel.children,[]);
  } finally {
    ui.reset();
  }
});

test('medals are private and distinct, partial votes survive rejoin and timeout', () => {
  let now = 0;
  const a = new PartyAudience(() => now);
  a.open({id:'m',kind:'vote',medals:true,targets:['A','B','C','D'],durationMs:30000},['one','two']);
  const pick = (player,target,sequence) => a.act(player,{id:'m',target,sequence});
  assert.equal(pick('performer',0,1),false);
  assert.equal(pick('one',2,1),true);
  assert.equal(pick('one',1,1),false);
  assert.equal(pick('one',2,2),false);
  assert.deepEqual(a.view('one').awards,[2]);
  assert.deepEqual(a.view('two').awards,[]);
  assert.equal(pick('one',1,3),true);
  assert.equal(pick('one',3,4),true);
  assert.equal(pick('one',0,5),false);
  assert.equal(pick('two',0,1),true);
  now = 30000;
  assert.equal(pick('two',1,2),false);
  assert.deepEqual(a.result(true).counts,[3,2,3,1]);
  assert.equal(a.result(true).medalMax,6);
});

test('phone confirms each medal from private state and stops at gold for two teams', () => {
  const panel = {ownerDocument:{createElement:()=>({})},dataset:{},children:[],
    append(child){ this.children.push(child); },replaceChildren(){ this.children=[]; }};
  const a = new PartyAudience();
  a.open({id:'m',kind:'vote',medals:true,targets:['Blue','Red'],durationMs:30000},['one']);
  const ui = createPartyAudience({panel,send:action=>a.act('one',action)});
  try {
    ui.handle(a.view('one'));
    const [title,blue,red] = panel.children;
    assert.match(title.textContent,/Choose Gold/);
    red.onclick();
    assert.equal(blue.disabled,true);
    ui.handle(a.view('one'));
    ui.handle({type:'party.audience.ack',id:'m',accepted:true});
    assert.equal(red.disabled,true);
    assert.equal(blue.disabled,true);
    assert.equal(a.act('one',{id:'m',target:0,sequence:Number.MAX_SAFE_INTEGER}),false);
    assert.match(title.textContent,/Awards saved/);
    assert.deepEqual(a.result().counts,[0,3]);

    ui.handle({type:'party.audience.state',id:'single',kind:'vote',targets:['Blue','Red'],eligible:true,remainingMs:30000});
    assert.match(panel.children[0].textContent,/Gold.*30s/);
    ui.handle({type:'party.audience.ack',id:'single',accepted:true});
    assert.match(panel.children[0].textContent,/Vote recorded.*30s/);
  } finally { ui.reset(); }
});
