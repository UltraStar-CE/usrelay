import test from 'node:test';
import assert from 'node:assert/strict';
import {MediaBudget} from '../media-budget.mjs';

test('encoded host budget limits rooms, reserves music capacity and refills', () => {
  let now = 0;
  const budget = new MediaBudget(() => now);
  const room = {};
  const cover = {room, purpose:'song-cover'};
  assert.ok(budget.charge(cover, 43692));
  assert.equal(budget.charge(cover, 43692), false);
  assert.ok(budget.charge({room, purpose:'game-audio'}, 43692));
  assert.equal(budget.charge({room:{}, purpose:'song-cover'}, 43692), false);
  now = 350;
  assert.ok(budget.charge(cover, 43692));
  for (let i=0; i<10; i++) assert.ok(budget.charge({room:{}, purpose:'game-audio'}, 55000));
  assert.equal(budget.charge({room:{}, purpose:'game-audio'}, 55000), false);
});

test('blocked streams receive no new credit and cannot exceed their window', () => {
  const budget = new MediaBudget();
  let granted = 0;
  const request = {room:{}, purpose:'game-audio', creditEnabled:true, remaining:1e6,
    started:true, res:{}, blocked:true, outstanding:0, grant(n) { granted += n; }};
  budget.admit(request);
  budget.tick();
  assert.equal(granted, 0);
  request.blocked = false;
  budget.tick();
  assert.equal(granted, 32768);
  assert.equal(budget.receive(request,43692,32769),false);
  assert.ok(budget.receive(request,43692,32768));
  assert.equal(request.outstanding,0);
  request.hostEnded = true;
  budget.tick();
  assert.equal(granted,32768);
});
