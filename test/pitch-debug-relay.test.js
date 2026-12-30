import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {generation} from '../server.js';

function peer() {
  const messages = [];
  return {
    req: {socket: {remoteAddress:'127.0.0.1'}},
    sendJson(message) { messages.push(message); return true; },
    close() { this.closed = true; },
    received(type) { return messages.filter(message => message.type === type); }
  };
}

const debug = {type:'audio.pitch.debug', protocol:1, enabled:true};
const capabilities = ['rawPcmV1','pitchDebugV1'];

test('pitch diagnostics are private to the consenting connection and its current microphone', async () => {
  const host = peer();
  generation.host(host, {type:'host.hello', capabilities});
  const {roomId, displayCode, hostToken} = host.received('room.created')[0];
  const join = async (options = {}) => {
    const phone = peer();
    await generation.client(phone, {type:'client.join', displayCode, ...options});
    return phone;
  };
  const phone = await join({preferredSlot:2});
  const observer = await join();
  const other = await join({preferredSlot:1});
  const {playerId, playerToken, slot, pitchDebugV1} = phone.received('client.joined')[0];
  assert.equal(pitchDebugV1, true);
  assert.equal(slot, 2);
  const result = {type:'audio.pitch.result', protocol:1, playerId, slot, count:4096, gate:2,
    threshold:0.1, measureBoost:true, valid:true, toneAbs:33, recoverableTone:-1,
    aboveHalf:true, peak:32768, hash:0xffffffff, tail:0, beat:-1, seq:1, timed:true};
  generation.host(host, result);
  assert.equal(phone.received(result.type).length, 0);
  await generation.client(observer, {...debug, playerId, slot});
  await generation.client(phone, {...debug, enabled:'yes'});
  assert.equal(host.received(debug.type).length, 0);
  await generation.client(phone, {...debug, playerId:'forged', slot:1, peak:1000});
  assert.deepEqual(host.received(debug.type), [{...debug, roomId, playerId, slot}]);
  const request = {type:'audio.pitch.window',protocol:1,playerId,slot,count:2048,beat:23,
    targetEndUs:19000901,threshold:0.1,measureBoost:true};
  generation.host(host, {...request, targetEndUs:-5});
  generation.host(host, {...request, pcm:'never forward'});
  generation.host(host, {...request, snapped:false});
  assert.deepEqual(phone.received(request.type), [{...request,requestId:1}]);
  assert.deepEqual(observer.received(request.type), []);
  const answer = {type:'audio.pitch.prepared',protocol:1,requestId:1,beat:23,targetEndUs:request.targetEndUs,
    captureEpoch:1,endSample:8000,gate:2,valid:true,toneAbs:33,recoverableTone:-1,
    peak:21000,aboveHalf:true,hash:415,tail:2500};
  await generation.client(other, answer);
  await generation.client(phone, {...answer, targetEndUs:19000902});
  await generation.client(phone, {...answer, hash:-1});
  assert.equal(host.received(answer.type).length, 0);
  await generation.client(phone, {...answer,slot:1,playerId:'other',pcm:'never forward'});
  await generation.client(phone, answer);
  const {requestId, ...decision} = answer;
  assert.deepEqual(host.received(answer.type), [{...decision,roomId,playerId,slot,count:2048}]);
  generation.host(host, request);
  const revision = {...request, targetEndUs:request.targetEndUs+20000, snapped:true};
  generation.host(host, revision);
  assert.deepEqual(phone.received(request.type).at(-1), {...revision,requestId:3});
  generation.host(host, {...request, snapped:true});
  assert.equal(phone.received(request.type).at(-1).requestId, 4);
  await generation.client(phone, answer);
  assert.equal(host.received(answer.type).length, 1);
  await generation.client(phone, {...answer,requestId:3,targetEndUs:revision.targetEndUs});
  await generation.client(phone, {...answer,requestId:2});
  await generation.client(phone, {...answer,requestId:4,endSample:7920});
  await generation.client(phone, {...answer,requestId:4,endSample:7920});
  assert.deepEqual(host.received(answer.type).map(m => m.endSample), [8000,8000,8000,7920]);
  for (const invalid of [{slot:1}, {count:4000}, {gate:4}, {hash:-1}, {seq:0}, {valid:1}]) {
    generation.host(host, {...result, ...invalid});
  }
  result.alignment = {base:140, shift:90, wait:40, limit:160, phrases:2, confidence:85, reviewed:3};
  result.preparedMatch = true;
  result.replyWaitMs = 1050;
  generation.host(host, {...result, alignment:{...result.alignment, pcm:'private'}, pcm:'never forward'});
  assert.deepEqual(phone.received(result.type), [result]);
  assert.deepEqual(other.received(result.type), []);
  assert.deepEqual(observer.received(result.type), []);
  await generation.client(phone, {...debug, enabled:false});
  assert.equal(host.received(debug.type).at(-1).enabled, false);
  generation.host(host, result);
  assert.equal(phone.received(result.type).length, 1);
  await generation.client(phone, debug);
  generation.host(host, {type:'player.assigned', protocol:1, playerId, slot:3});
  assert.deepEqual(host.received(debug.type).at(-1), {...debug, roomId, playerId, slot, enabled:false});
  generation.host(host, {type:'player.assigned', protocol:1, playerId, slot});
  generation.host(host, result);
  assert.equal(phone.received(result.type).length, 1, 'reclaiming a slot requires fresh consent');

  await generation.client(phone, debug);
  const reconnected = await join({playerId, playerToken});
  assert.equal(host.received(debug.type).at(-1).enabled, false);
  assert.equal(reconnected.received('client.joined')[0].pitchDebugV1, true);
  generation.host(host, result);
  assert.deepEqual(reconnected.received(result.type), [], 'no replay or inherited subscription');
  await generation.client(reconnected, debug);
  const replacement = peer();
  generation.host(replacement, {type:'host.hello', roomId, hostToken, capabilities});
  assert.equal(reconnected.received('host.resumed').at(-1).pitchDebugV1, true);
  generation.host(replacement, result);
  assert.deepEqual(reconnected.received(result.type), []);
  await generation.client(reconnected, debug);
  generation.host(host, result);
  assert.deepEqual(reconnected.received(result.type), [], 'ignore replaced host');
  generation.host(replacement, result);
  assert.deepEqual(reconnected.received(result.type), [result]);
  const legacy = peer();
  generation.host(legacy, {type:'host.hello', roomId, hostToken, capabilities:[]});
  assert.equal(reconnected.received('host.resumed').at(-1).rawPcmV1, false);
  assert.equal(reconnected.received('host.resumed').at(-1).pitchDebugV1, false);
  await generation.client(reconnected, debug);
  assert.deepEqual(legacy.received(debug.type), []);
  assert.equal((await join()).received('client.joined')[0].pitchDebugV1, false);
  generation.host(legacy, {type:'room.close', protocol:1});
});

test('pitch-only scoring accepts one reply per authorized request and binds the host token', async () => {
  const host = peer(), phone = peer();
  generation.host(host, {type:'host.hello', capabilities:[...capabilities,'pitchRecoveryV1']});
  const {displayCode} = host.received('room.created')[0];
  await generation.client(phone, {type:'client.join',displayCode,preferredSlot:1});
  const {playerId,slot,pitchRecoveryV1} = phone.received('client.joined')[0];
  assert.equal(pitchRecoveryV1,true);
  await generation.client(phone, {...debug,recovery:true,compare:false});
  const plan = {type:'audio.pitch.window',protocol:1,playerId,slot,count:4096,beat:15,
    targetEndUs:900001,threshold:0.1,measureBoost:true};
  generation.host(host, plan);
  assert.equal(phone.received(plan.type).length,0);
  generation.host(host, {...plan,recovery:30});
  const request = phone.received(plan.type)[0];
  assert.equal(request.recovery,undefined);
  generation.host(host, {...plan,recovery:30});
  assert.equal(phone.received(plan.type)[1].requestId,request.requestId);
  const reply = {type:'audio.pitch.prepared',protocol:1,requestId:request.requestId,beat:15,
    targetEndUs:900001,captureEpoch:2,endSample:8000,gate:2,valid:true,toneAbs:33,
    recoverableTone:-1,peak:21000,aboveHalf:true,hash:415,tail:2500,recovery:19};
  await generation.client(phone,reply);
  await generation.client(phone,reply);
  assert.deepEqual(host.received(reply.type).map(r=>r.recovery),[30]);
  generation.host(host, {type:'room.close',protocol:1});
});

test('the browser can import the pitch module as JavaScript', async t => {
  const server = generation.server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/usce-pitch.mjs');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/javascript/);
  await response.body.cancel();
});
