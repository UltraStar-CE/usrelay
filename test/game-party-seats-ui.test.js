import test from 'node:test';
import assert from 'node:assert/strict';
import {createPartySeats} from '../public/party-seats.js';

test('the phone roster works without secure-context IDs and recovers after rejected claims', () => {
  const originalOption = Object.getOwnPropertyDescriptor(globalThis, 'Option');
  const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'Option', {
    configurable:true,
    value:class { constructor(text, value) { Object.assign(this, {text, value}); } }
  });
  Object.defineProperty(globalThis, 'crypto', {configurable:true, value:{}});
  try {
    const micLabel = {};
    const mic = {checked:true, closest:() => micLabel, addEventListener(_name, change) { this.change = change; }};
    const status = {};
    const button = {addEventListener(_name, click) { this.click = click; }};
    const choices = {
      value:'',
      addEventListener(_name, change) { this.change = change; },
      replaceChildren(...options) { this.options = options; },
      add(option) { this.options.push(option); }
    };
    const lookup = {select:choices, input:mic, button, '[role=status]':status};
    const panel = {querySelector:selector => lookup[selector]};
    const player = {playerId:'joined', slot:0};
    let request;
    let connected = false;
    const seats = createPartySeats({
      panel, identity:() => player,
      send(message) { request = message; return connected; }
    });
    seats.handle({type:'party.seats', revision:4, seats:[
      {seatId:'1/1', name:'Singer', teamName:'Blue', playerId:''},
      {seatId:'2/1', name:'Other singer', teamName:'Green', playerId:'someone-else'}
    ]});
    assert.equal(panel.hidden, false);
    assert.equal(micLabel.hidden, true);
    assert.equal(choices.options[2].disabled, true);
    assert.equal(button.disabled, true);
    choices.value = '1/1';
    choices.change();
    button.click();
    assert.equal(status.textContent, 'The game is disconnected.');
    connected = true;
    button.click();
    assert.match(request.requestId, /^seat_[a-z0-9_]+$/);
    assert.equal(request.phoneMic, false, 'a controller can claim without mic intent');
    assert.equal(button.disabled, true);
    seats.handle({type:'party.seat.ack', requestId:request.requestId, accepted:false, reason:'stale_revision'});
    assert.match(status.textContent, /roster changed/);
    assert.equal(button.disabled, false);
    player.slot = 2;
    seats.render();
    assert.equal(micLabel.hidden, true, 'mic activation is separate from joining');
    button.click();
    assert.equal(request.phoneMic, false, 'a singer with an available phone slot still joins without mic');
    seats.handle({type:'party.seats', revision:5, seats:[
      {seatId:'1/1', name:'Singer', teamName:'Blue', playerId:'joined', phoneMic:false}
    ]});
    seats.handle({type:'party.seat.ack', requestId:request.requestId, accepted:true});
    assert.equal(micLabel.hidden, false);
    assert.equal(mic.checked, false);
    mic.checked = true;
    mic.change();
    assert.equal(request.phoneMic, true);
    assert.equal(request.seatId, '1/1');
    seats.handle({type:'party.seats', revision:6, seats:[]});
    assert.equal(panel.hidden, true);
    assert.equal(status.textContent, '');
  } finally {
    if (originalOption) Object.defineProperty(globalThis, 'Option', originalOption);
    else delete globalThis.Option;
    if (originalCrypto) Object.defineProperty(globalThis, 'crypto', originalCrypto);
    else delete globalThis.crypto;
  }
});
test('choir prompts require opt-in and an active matching song', () => {
  const addEventListener = () => {};
  const choirOption = {hidden:true};
  const choir = {checked:false, closest:() => choirOption,
    addEventListener(_name, listener) { this.change = listener; }};
  const cue = {hidden:true};
  const fields = {select:{addEventListener}, button:{addEventListener}, '[data-choir-opt-in]':choir};
  const panel = {querySelector:key => fields[key], ownerDocument:{getElementById:() => cue}};
  const seats = createPartySeats({panel, identity:()=>({}), send:()=>false});
  const message = {type:'party.cue', phase:'ready', text:'Get ready', songSeq:4};
  seats.handle({type:'song.started', songSeq:4});
  seats.handle({...message, songSeq:3});
  assert.ok(choirOption.hidden);
  assert.ok(cue.hidden);
  seats.handle({...message, scored:true});
  assert.ok(choirOption.hidden);
  assert.equal(cue.hidden, false, 'scored prompts do not require opt-in');
  seats.handle(message);
  assert.equal(choirOption.hidden, false, 'a rehearsal cue offers opt-in to its recipient');
  assert.ok(cue.hidden);
  choir.checked = true;
  choir.change();
  assert.equal(cue.textContent, 'Get ready');
  assert.equal(cue.hidden, false);
  seats.handle({...message, phase:'sing', text:'Your turn'});
  assert.equal(cue.textContent, 'Your turn');
  seats.handle({...message, phase:'clear'});
  assert.ok(cue.hidden);
  assert.equal(choirOption.hidden, false, 'opt-in stays available between phrases');
  seats.handle(message);
  seats.handle({type:'song.ended', songSeq:4});
  seats.handle(message);
  assert.ok(cue.hidden);
  assert.ok(choirOption.hidden);
});
