import test from 'node:test';
import assert from 'node:assert/strict';
import {PartyAudience} from '../party-audience.mjs';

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

test('reaction kinds are validated and bursts reset independently of totals', () => {
  const audience = new PartyAudience(() => 0);
  audience.open({id:'react',kind:'reaction',targets:['Alex'],durationMs:1000},['one','two']);
  assert.equal(audience.act('one',{id:'react',target:0,reaction:'thumb',sequence:1}),true);
  assert.equal(audience.act('two',{id:'react',target:0,reaction:'unknown',sequence:1}),false);
  assert.deepEqual(audience.result().burst,{thumb:1});
  assert.deepEqual(audience.result(true),{type:'party.audience.result',id:'react',kind:'reaction',
    counts:[1],burst:{},closed:true});
});
