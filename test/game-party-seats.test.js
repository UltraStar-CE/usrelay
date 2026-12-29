import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import net from 'node:net';

async function startRelay(t, env = {}) {
  const reservation = net.createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const {port} = reservation.address();
  await new Promise(resolve => reservation.close(resolve));
  const server = spawn(process.execPath, ['server.js'], {
    env:{...process.env, ...env, USDX_BIND:'127.0.0.1', USDX_PORT:String(port)},
    stdio:['ignore','pipe','pipe']
  });
  t.after(() => server.kill());
  await new Promise((resolve, reject) => {
    server.stdout.on('data', data => { if (String(data).includes('server.listen')) resolve(); });
    server.once('exit', code => reject(new Error(`Relay exited with code ${code}`)));
  });

  async function open(kind) {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/${kind}`);
    const messages = [];
    const readers = [];
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      messages.push(message);
      for (const read of readers.splice(0)) read();
    });
    t.after(() => socket.close());
    await once(socket, 'open');
    return {
      socket,
      messages,
      send: message => socket.send(JSON.stringify({protocol:1, ...message})),
      async read(type, match = () => true) {
        for (;;) {
          const message = messages.find(value => value.type === type && match(value));
          if (message) return message;
          await new Promise(resolve => readers.push(resolve));
        }
      }
    };
  }

  async function createRoom(hello = {}) {
    const host = await open('host');
    host.send({type:'host.hello', maxPlayers:4, capabilities:['rawPcmV1'], ...hello});
    return {host, room:await host.read('room.created')};
  }
  async function phone(room, name, preferredSlot = 0, companionView = 'full') {
    const client = await open('client');
    client.send({type:'client.join', displayCode:room.displayCode, name, preferredSlot, companionView});
    return {client, identity:await client.read('client.joined')};
  }
  return {open, createRoom, phone, port};
}

test('phone audio follows the active game source on late join and rejects stale source requests',
  {timeout:10000}, async t => {
    const {createRoom,phone,port}=await startRelay(t);
    const {host,room}=await createRoom();
    host.send({type:'song.started',songSeq:8,songId:11,audioSource:'audio'});
    host.send({type:'score.snapshot',songSeq:8,players:[],audioSource:'instrumental'});
    host.send({type:'score.snapshot',songSeq:7,players:[],audioSource:'audio'});
    const {client}=await phone(room,'Radio listener',0,'radio');
    assert.equal((await client.read('song.started')).audioSource,'instrumental');
    const url=`http://127.0.0.1:${port}/api/game-audio?roomId=${room.roomId}&songId=11`;
    assert.equal((await fetch(url+'&songSeq=7&audioSource=instrumental')).status,404);
    assert.equal((await fetch(url+'&songSeq=8&audioSource=audio')).status,404);
    const pending=fetch(url+'&songSeq=8&audioSource=instrumental');
    const req=await host.read('song.preview.request');
    assert.equal(req.songSeq,8);
    assert.equal(req.audioSource,'instrumental');
    host.send({type:'song.preview.error',requestId:req.requestId});
    assert.equal((await pending).status,404);
    host.send({type:'score.snapshot',songSeq:8,players:[],audioSource:'instrumental',vocalsPercent:43});
    const {client:late}=await phone(room,'Second listener',0,'radio');
    assert.equal((await late.read('song.started')).vocalsPercent,43);
    assert.equal((await fetch(url.replace('songId=11','songId=12')+'&songSeq=8&audioSource=audio')).status,404);
    const companion=fetch(url+'&songSeq=8&audioSource=audio');
    const original=await host.read('song.preview.request',m=>m.audioSource==='audio');
    host.send({type:'song.preview.error',requestId:original.requestId});
    assert.equal((await companion).status,404);
    host.send({type:'score.snapshot',songSeq:8,players:[],audioSource:'audio',vocalsPercent:100});
    const {client:joining}=await phone(room,'Preload',0,'radio');
    assert.equal((await joining.read('song.started')).canPreloadMix,true);
    const preload=fetch(url+'&songSeq=8&audioSource=instrumental');
    const alt=await host.read('song.preview.request',m=>m.audioSource==='instrumental'&&m.requestId!==req.requestId);
    host.send({type:'song.preview.error',requestId:alt.requestId});
    assert.equal((await preload).status,404);
    const legacy=fetch(url);
    const fallback=await host.read('song.preview.request',m=>m.requestId!==req.requestId&&m.requestId!==original.requestId&&m.requestId!==alt.requestId);
    assert.equal(fallback.audioSource,undefined);
    host.send({type:'song.preview.error',requestId:fallback.requestId});
    assert.equal((await legacy).status,404);
  });

test('wide phone mic slots negotiate at handshake and keep the assigned lane during PCM and calibration',
  {timeout:10000}, async t => {
    const {open, createRoom, phone} = await startRelay(t);
    const legacy = await createRoom({maxPlayers:24});
    assert.equal(legacy.room.maxPhoneMicSlots, 12);
    const legacySinger = await phone(legacy.room, 'Legacy singer', 24);
    assert.equal(legacySinger.identity.maxPlayers, 12);
    assert.ok(legacySinger.identity.slot <= 12);

    const capabilities = ['rawPcmV1', 'audioCalibrationV1', 'wideMicSlotsV1'];
    const {host, room} = await createRoom({maxPlayers:24, capabilities});
    assert.equal(room.maxPhoneMicSlots, 24);
    const {client, identity} = await phone(room, 'Phone singer');
    assert.equal(identity.maxPhoneMicSlots, 24);
    const inputs = Array.from({length:12}, (_, index) => ({slot:index + 1, local:true}));
    host.send({type:'input.state', inputs});
    await client.read('game.state', message => message.inputs?.length === 12);

    const packet = Buffer.alloc(980);
    packet.write('UAP1');
    packet.writeUInt32LE(48000, 8);
    packet.writeUInt32LE(480, 12);
    let fromSlot = identity.slot;
    for (const slot of [13, 24]) {
      const requestId = 'wide-' + slot;
      host.send({type:'party.mic.assign', requestId, assignments:[{playerId:identity.playerId, fromSlot, slot}]});
      assert.equal((await host.read('party.mic.ack', message => message.requestId === requestId)).accepted, true);
      await client.read('player.assigned', message => message.playerId === identity.playerId && message.slot === slot);
      client.send({type:'audio.pcm', slot:fromSlot, pcm:packet.toString('base64')});
      await host.read('audio.pcm', message => message.playerId === identity.playerId && message.slot === slot);
      fromSlot = slot;
    }

    host.send({type:'input.state', inputs:[...inputs, {slot:24, local:false}]});
    await client.read('game.state', message => message.inputs?.some(input => input.slot === 24 && !input.local));
    client.send({type:'audio.calibration.request', requestId:'cal-wide', clockUncertaintyMs:5});
    const calibration = await host.read('audio.calibration.request');
    assert.equal(calibration.slot, 24);
    assert.equal(calibration.playerId, identity.playerId);
    host.socket.close();
    await client.read('host.disconnected');
    const resumed = await open('host');
    resumed.send({type:'host.hello', roomId:room.roomId, hostToken:room.hostToken, maxPlayers:24, capabilities});
    assert.equal((await resumed.read('room.resumed')).maxPhoneMicSlots, 24);
    assert.equal((await client.read('host.resumed')).maxPhoneMicSlots, 24);
    const snapshot = await resumed.read('remote.players.snapshot');
    assert.equal(snapshot.players.find(player => player.playerId === identity.playerId).slot, 24);
  });

test('resuming with a legacy host releases only mic slots over twelve', {timeout:10000},
  t => checkLegacyResume(t, {capabilities:['rawPcmV1']}));

test('resuming without capabilities releases wide mic slots', {timeout:10000},
  t => checkLegacyResume(t, {}));

async function checkLegacyResume(t, hello) {
  const {open, createRoom, phone} = await startRelay(t);
  const {host, room} = await createRoom({maxPlayers:24, capabilities:['rawPcmV1','wideMicSlotsV1']});
  const wide = await phone(room, 'Wide mic', 24);
  const legacy = await phone(room, 'Legacy mic', 12);
  assert.equal(wide.identity.slot, 24);
  assert.equal(legacy.identity.slot, 12);

  host.socket.close();
  await wide.client.read('host.disconnected');
  const resumed = await open('host');
  resumed.send({type:'host.hello', roomId:room.roomId, hostToken:room.hostToken, maxPlayers:24, ...hello});
  assert.equal((await resumed.read('room.resumed')).maxPhoneMicSlots, 12);
  const ready = await wide.client.read('host.resumed');
  assert.equal(ready.maxPhoneMicSlots, 12);
  const events = wide.client.messages.slice(0, wide.client.messages.indexOf(ready));
  assert.ok(events.some(message => message.type==='player.assigned' &&
    message.playerId===wide.identity.playerId && message.slot===0), 'released phone receives its mic cleanup event before resuming');
  await legacy.client.read('host.resumed');
  assert.ok(!legacy.client.messages.some(message => message.type==='player.assigned' && message.slot===0),
    'other phones do not receive the released phone\'s event');
  const {players} = await resumed.read('remote.players.snapshot');
  assert.equal(players.find(player => player.playerId===wide.identity.playerId).slot, 0);
  assert.equal(players.find(player => player.playerId===legacy.identity.playerId).slot, 12);
}

test('a mixed-view draft supports optional mics, a late spectator, and desktop organizer transfer',{timeout:10000},async t=>{
  const {open,createRoom,phone} = await startRelay(t);
  const {host,room} = await createRoom();
  const full = await phone(room,'Full player');
  const catalog = await phone(room,'Catalog player',0,'catalog');
  const lobbyId = 'mixed';
  host.send({type:'party.formation.open',lobbyId,requestId:'open',maxTeams:2,maxParticipants:4,maxPlayersPerTeam:2,
    roundSchema:{label:'Custom',options:[{key:'cues',label:'Cues',default:0,
      values:[{value:0,label:'On'},{value:1,label:'Off'}]}]}});
  let revision = 0;
  async function update() {
    const snapshot = await host.read('party.formation.state',m=>m.lobbyId===lobbyId && m.revision>revision);
    revision = snapshot.revision;
    return snapshot;
  }
  const act = (phone, type, payload = {}) => phone.client.send({type:`party.formation.${type}`,
    lobbyId,requestId:`${type}-${revision}`,revision,...payload});
  await update();
  act(full,'join',{phoneMic:true});
  assert.equal((await update()).hostPlayerId,full.identity.playerId);
  act(full,'name',{name:'Blue'});
  const blue = (await update()).teams[0].id;
  act(full,'name',{name:'Gold'});
  const gold = (await update()).teams[1].id;
  act(full,'team',{teamId:blue,phoneMic:true});
  await update();
  act(catalog,'join',{phoneMic:true});
  await update();
  act(catalog,'team',{teamId:gold,phoneMic:true});
  await update();

  const radio = await phone(room,'Radio observer',0,'radio');
  const lateSnapshot = await radio.client.read('party.formation.state');
  assert.deepEqual(lateSnapshot.teams.map(team=>team.name),['Blue','Gold']);
  act(radio,'join',{spectator:true});
  assert.equal((await update()).participants.at(-1).spectator,true);
  host.send({type:'party.formation.transfer',lobbyId,requestId:'transfer',targetPlayerId:radio.identity.playerId});
  assert.equal((await update()).hostPlayerId,radio.identity.playerId);
  act(radio,'option',{key:'cues',value:1});
  assert.deepEqual((await update()).roundDefaults,{cues:1});

  host.socket.close();
  await catalog.client.read('host.disconnected');
  const resumed = await open('host');
  resumed.send({type:'host.hello',roomId:room.roomId,hostToken:room.hostToken,maxPlayers:4});
  await catalog.client.read('host.resumed');
  const restored = await resumed.read('party.formation.state');
  assert.equal(restored.hostPlayerId,radio.identity.playerId);
  assert.deepEqual(restored.roundDefaults,{cues:1});
  act(radio,'ready');
  const draft = await resumed.read('party.formation.ready');
  assert.deepEqual(draft.teams.map(team=>team.players.map(({name,phoneMic})=>[name,phoneMic])),
    [[['Full player',true]],[['Catalog player',false]]]);
  resumed.send({type:'party.formation.result',lobbyId,requestId:draft.requestId,accepted:true});
  assert.equal((await radio.client.read('party.formation.ack',m=>m.requestId===draft.requestId)).accepted,true);
});

test('switching companion views preserves a roster identity and checks its available mic at Ready',{timeout:8000},async t=>{
  const {open,createRoom,phone} = await startRelay(t);
  const {host,room} = await createRoom();
  const alice = await phone(room,'Alice',1);
  const bob = await phone(room,'Bob');
  const lobbyId = 'switch-views';
  host.send({type:'party.formation.open',lobbyId,requestId:'open',maxTeams:2,maxPlayersPerTeam:2,
    maxParticipants:4,betweenRounds:{organizer:alice.identity.playerId,teams:[
      {id:'blue',name:'Blue',localCount:0,players:[{playerId:alice.identity.playerId,phoneMic:true}]},
      {id:'red',name:'Red',localCount:0,players:[{playerId:bob.identity.playerId,phoneMic:false}]}
    ]}});
  const initial = await host.read('party.formation.state', m => m.lobbyId === lobbyId);
  assert.equal(initial.participants[0].phoneMic,true);
  async function switchView(companionView, phoneMic) {
    const client = await open('client');
    const {name,playerId,playerToken} = alice.identity;
    client.send({type:'client.join',displayCode:room.displayCode,name,playerId,playerToken,companionView});
    assert.equal((await client.read('client.joined')).playerId,playerId);
    const state = await client.read('party.formation.state', m => m.lobbyId === lobbyId);
    assert.equal(state.hostPlayerId,playerId);
    assert.equal(state.participants[0].teamId,'blue');
    assert.equal(state.participants[0].phoneMic,phoneMic);
    return {client,state};
  }
  await switchView('catalog',false);
  await switchView('full',true);
  const {client,state} = await switchView('catalog',false);
  client.send({type:'party.formation.ready',requestId:'ready',lobbyId,revision:state.revision});
  const draft = await host.read('party.formation.ready', m => m.requestId === 'ready');
  assert.equal(draft.teams[0].players[0].phoneMic,false);
});

test('a phone can claim the last seat in a full 24-by-24 desktop roster',{timeout:10000},async t=>{
  const {createRoom,phone} = await startRelay(t);
  const {host,room} = await createRoom();
  const seats = Array.from({length:24},(_,team)=>Array.from({length:24},(_,seat)=>({
    seatId:`${team+1}/${seat+1}`,
    teamName:`Team ${team+1} ${'â™«'.repeat(12)}`,
    name:`Singer ${seat+1} ${'â™«'.repeat(12)}`,
    playerId:''
  }))).flat();
  const roster = {type:'party.seats',revision:1,seats};
  const bytes = Buffer.byteLength(JSON.stringify(roster));
  assert.ok(bytes > 65535 && bytes < 1048576,'use extended WebSocket lengths within the native message cap');
  host.send(roster);
  const {client,identity} = await phone(room,'Late singer');
  assert.deepEqual((await client.read('party.seats')).seats,seats);
  client.send({type:'party.seat.claim',requestId:'last',seatId:'24/24',revision:1});
  const claim = await host.read('party.seat.claim');
  assert.equal(claim.seatId,'24/24');
  assert.equal(claim.playerId,identity.playerId);
  host.send({type:'party.seat.ack',targetPlayerId:identity.playerId,requestId:'last',seatId:'24/24',accepted:true});
  assert.equal((await client.read('party.seat.ack')).accepted,true);
});

test('desktop seat requests use the joined identity and receive private results', {timeout:10000}, async t => {
  const {open, createRoom, phone} = await startRelay(t);
  const {host, room} = await createRoom();
  const seats = [
    {seatId:'1/1', name:'Alice', teamName:'Blue', playerId:''},
    {seatId:'2/1', name:'Bob', teamName:'Green', playerId:''}
  ];
  host.send({type:'party.seats', revision:3, seats});
  const {client: first, identity: singer} = await phone(room, 'Phone singer', 2);
  const {client: second, identity: controller} = await phone(room, 'Phone controller');
  assert.deepEqual((await first.read('party.seats')).seats, seats);
  assert.equal((await second.read('party.seats')).revision, 3);

  first.send({type:'party.seat.claim', requestId:'stale', seatId:'1/1', revision:2});
  assert.equal((await first.read('party.seat.ack', msg => msg.requestId === 'stale')).reason, 'stale_roster');
  first.send({type:'party.seat.claim', requestId:'unknown', seatId:'3/1', revision:3});
  assert.equal((await first.read('party.seat.ack', msg => msg.requestId === 'unknown')).reason, 'seat_unavailable');

  first.send({type:'party.seat.claim', requestId:'claim-a', seatId:'1/1', revision:3,
    playerId:controller.playerId, roomId:'another-room', displayName:'spoof', slot:4, phoneMic:true});
  const claim = await host.read('party.seat.claim');
  assert.deepEqual(claim, {type:'party.seat.claim', protocol:1, requestId:'claim-a', seatId:'1/1',
    revision:3, roomId:room.roomId, playerId:singer.playerId, displayName:singer.name, slot:singer.slot, phoneMic:true});
  first.send({type:'party.seat.claim', requestId:'second-while-pending', seatId:'2/1', revision:3});
  assert.equal((await first.read('party.seat.ack', msg => msg.requestId === 'second-while-pending')).reason, 'claim_pending');
  host.send({type:'party.seat.ack', targetPlayerId:controller.playerId, requestId:'claim-a', seatId:'1/1', accepted:true});
  host.send({type:'party.seat.ack', targetPlayerId:singer.playerId, requestId:'claim-a', seatId:'1/1', accepted:true});
  assert.equal((await first.read('party.seat.ack', msg => msg.requestId === 'claim-a')).accepted, true);
  host.send({type:'party.seats', revision:4, seats:[{...seats[0], playerId:singer.playerId, phoneMic:true}, seats[1]]});
  const updatedSeat = (await second.read('party.seats', msg => msg.revision === 4)).seats[0];
  assert.equal(updatedSeat.playerId, singer.playerId);
  assert.equal(updatedSeat.phoneMic, true);
  assert.equal(second.messages.some(msg => msg.type === 'party.seat.ack'), false);

  second.send({type:'party.seat.claim', requestId:'claim-b', seatId:'2/1', revision:4, slot:3, phoneMic:true});
  const controllerClaim = await host.read('party.seat.claim', msg => msg.requestId === 'claim-b');
  assert.equal(controllerClaim.playerId, controller.playerId);
  assert.equal(controllerClaim.slot, 0);
  assert.equal(controllerClaim.phoneMic, false);
  host.send({type:'party.seat.ack', targetPlayerId:controller.playerId, requestId:'claim-b', seatId:'2/1',
    accepted:false, reason:'seat_unavailable'});
  assert.equal((await second.read('party.seat.ack', msg => msg.requestId === 'claim-b')).reason, 'seat_unavailable');

  first.send({type:'party.seat.claim', requestId:'before-reconnect', seatId:'1/1', revision:4});
  await host.read('party.seat.claim', msg => msg.requestId === 'before-reconnect');
  const reconnect = await open('client');
  reconnect.send({type:'client.join', displayCode:room.displayCode, name:singer.name,
    playerId:singer.playerId, playerToken:singer.playerToken});
  assert.equal((await reconnect.read('client.joined')).playerId, singer.playerId);
  assert.equal((await reconnect.read('party.seats')).revision, 4);
  host.send({type:'party.seat.ack', targetPlayerId:singer.playerId, requestId:'before-reconnect', seatId:'1/1', accepted:true});
  reconnect.send({type:'party.seat.claim', requestId:'before-close', seatId:'1/1', revision:4});
  await host.read('party.seat.claim', msg => msg.requestId === 'before-close');
  host.send({type:'party.seats', revision:5, seats:[]});
  assert.deepEqual((await reconnect.read('party.seats', msg => msg.revision === 5)).seats, []);
  assert.equal((await reconnect.read('party.seat.ack', msg => msg.requestId === 'before-close')).reason, 'lobby_closed');
  assert.equal(reconnect.messages.some(msg => msg.requestId === 'before-reconnect'), false);
  host.socket.close();
  await reconnect.read('host.disconnected');
  reconnect.send({type:'party.seat.claim', requestId:'disconnected', seatId:'1/1', revision:5});
  assert.equal((await reconnect.read('party.seat.ack', msg => msg.requestId === 'disconnected')).reason, 'host_unavailable');
});

test('desktop microphone handoffs validate and move slots in one room transaction', {timeout:10000}, async t => {
  const {open, createRoom, phone} = await startRelay(t);
  const {host, room} = await createRoom({capabilities:['rawPcmV1','managedCompanionRolesV1']});
  host.send({type:'game.state', state:'song_select', partyActive:true});
  const {client:first, identity:a} = await phone(room, 'A', 2);
  const {client:second, identity:b} = await phone(room, 'B', 3);
  const {client:unrelatedPhone, identity:unrelated} = await phone(room, 'Unrelated microphone', 4);
  const {client:spectator, identity:controller} = await phone(room, 'Controller');
  host.send({type:'input.state', inputs:[{slot:1, local:true}], seq:1});
  await spectator.read('game.state', msg => msg.inputs.some(input => input.slot === 1));
  const move = (identity, fromSlot, slot) => ({playerId:identity.playerId, fromSlot, slot});
  const swap = [move(a, 2, 3), move(b, 3, 2)];
  async function assign(requestId, assignments) {
    host.send({type:'party.mic.assign', requestId, assignments});
    return host.read('party.mic.ack', msg => msg.requestId === requestId);
  }

  const {host:otherHost} = await createRoom();
  otherHost.send({type:'party.mic.assign', roomId:room.roomId, requestId:'wrong-room', assignments:swap});
  assert.equal((await otherHost.read('party.mic.ack')).reason, 'stale_assignment');
  first.send({type:'party.mic.assign', requestId:'client-forgery', assignments:swap});
  assert.equal((await first.read('error', msg => msg.code === 'host.required')).code, 'host.required');
  assert.equal((await assign('stale', [move(a, 2, 0), move(b, 4, 2)])).reason, 'stale_assignment');
  assert.equal((await assign('local', [move(a, 2, 1), move(b, 3, 0)])).reason, 'slot_unavailable');
  assert.equal((await assign('occupied', [move(a, 2, 4), move(b, 3, 0)])).reason, 'slot_unavailable');
  assert.equal((await assign('duplicate', [move(a, 2, 3), move(b, 3, 3)])).reason, 'invalid_request');
  assert.equal((await assign('noop', [])).accepted, true);
  assert.equal((await assign('swap', swap)).accepted, true);

  const snapshot = await host.read('remote.players.snapshot', msg =>
    msg.players.find(p => p.playerId === a.playerId)?.slot === 3);
  assert.ok(host.messages.indexOf(snapshot) < host.messages.findIndex(msg => msg.requestId === 'swap'));
  const actual = snapshot.players.map(p => [p.playerId, p.name, p.role, p.slot]);
  assert.deepEqual(actual, [a,b,unrelated,controller].map((p, i) => [p.playerId,p.name,p.role,[3,2,4,0][i]]));
  assert.equal((await first.read('player.assigned', msg => msg.playerId === a.playerId && msg.slot === 3)).name, a.name);
  assert.equal((await second.read('player.assigned', msg => msg.playerId === b.playerId && msg.slot === 2)).name, b.name);
  assert.equal(first.messages.some(msg => msg.type === 'party.mic.ack'), false);
  assert.equal((await assign('replay-stale', swap)).reason, 'stale_assignment');

  const packet = Buffer.alloc(980);
  packet.write('UAP1');
  packet.writeUInt32LE(48000, 8);
  packet.writeUInt32LE(480, 12);
  const sendPcm = () => first.send({type:'audio.pcm', slot:2, pcm:packet.toString('base64')});
  sendPcm();
  const forwarded = await host.read('audio.pcm', msg => msg.playerId === a.playerId);
  assert.equal(forwarded.slot, 3, 'PCM follows the authoritative slot after swapping');
  assert.equal((await assign('park', [move(a, 3, 0)])).accepted, true);
  assert.equal((await first.read('player.assigned', msg => msg.playerId === a.playerId && msg.slot === 0)).role, a.role);
  sendPcm();
  assert.equal((await first.read('error', msg => msg.code === 'audio.invalid')).code, 'audio.invalid');
  const disconnected = once(unrelatedPhone.socket, 'close');
  unrelatedPhone.socket.close();
  await disconnected;
  assert.equal((await assign('reserved-for-reconnect', [move(a, 0, 4)])).reason, 'slot_unavailable');
  assert.equal((await assign('restore', [move(a, 0, 3)])).accepted, true);
  await host.read('player.disconnected', msg => msg.playerId === unrelated.playerId);
  const restored = host.messages.filter(msg => msg.type === 'remote.players.snapshot').at(-1);
  const reservation = restored.players.find(p => p.playerId === unrelated.playerId);
  assert.equal(reservation?.slot, 4);
  assert.equal(reservation.connected, false);
  assert.equal((await assign('offline-move', [move(unrelated, 4, 3)])).reason, 'stale_assignment');
  assert.equal((await assign('wrong-source', [move(unrelated, 2, 0)])).reason, 'stale_assignment');
  const handoff = [move(a, 3, 4), move(unrelated, 4, 0)];
  assert.equal((await assign('release', handoff)).accepted, true);
  assert.equal((await assign('release-replay', handoff)).reason, 'stale_assignment');
  const resumed = await open('client');
  resumed.send({type:'client.join', displayCode:room.displayCode, name:unrelated.name,
    playerId:unrelated.playerId, playerToken:unrelated.playerToken});
  assert.equal((await resumed.read('client.joined')).slot, 0);
  await host.read('remote.players.snapshot', msg =>
    msg.players.some(p => p.playerId === a.playerId && p.slot === 4) &&
    msg.players.some(p => p.playerId === unrelated.playerId && p.slot === 0));
});
test('backing choir cues reach only the designated participant in the same room', {timeout:10000}, async t => {
  const {createRoom, phone} = await startRelay(t);
  const {host, room} = await createRoom();
  const {host: otherHost} = await createRoom();
  const {client: waiting, identity} = await phone(room, 'Waiting');
  const {client: singing} = await phone(room, 'Lead');
  const cue = {type:'party.cue', songSeq:2, targetPlayerId:identity.playerId, phase:'sing'};
  otherHost.send({...cue, text:'Wrong room'});
  singing.send({...cue, text:'Wrong sender'});
  host.send({...cue, text:'Sing the chorus'});
  assert.equal((await waiting.read('party.cue')).text, 'Sing the chorus');
  host.send({...cue, text:'Sing the scored chorus', scored:true, team:'Blue'});
  const scored = await waiting.read('party.cue', message => message.text === 'Sing the scored chorus');
  assert.equal(scored.scored,true);
  assert.equal(scored.team,'Blue');
  host.send({type:'party.seats', revision:4, seats:[]});
  await singing.read('party.seats', message => message.revision === 4);
  assert.equal(singing.messages.some(message => message.type === 'party.cue'), false);
});

test('a Catalog participant without a phone mic guesses privately while metadata and media stay sealed', {timeout:10000}, async t => {
  const {open, createRoom, phone, port} = await startRelay(t);
  const {host, room} = await createRoom();
  const {client: player, identity} = await phone(room, 'Participant', 0, 'catalog');
  assert.equal(room.partyQuizV1, true);
  const {client: other, identity: spectator} = await phone(room, 'Spectator');
  const {host: unrelatedHost, room: unrelatedRoom} = await createRoom();
  const {client: unrelated} = await phone(unrelatedRoom, 'Different room');
  const secret = 'unreleased title';
  host.send({type:'song.started',songSeq:7,title:secret});
  await player.read('song.started');
  host.send({type:'party.quiz.state',quizId:'quiz-7',phase:'open',fields:['artist','title'],
    eligiblePlayerIds:[identity.playerId],remainingMs:60000, answer:{title:secret}});
  assert.equal((await host.read('party.quiz.ack', m => m.phase === 'open')).accepted,true);
  const publicView = await other.read('party.quiz.state');
  assert.equal(publicView.eligible,false);
  assert.equal(publicView.answer,undefined);
  unrelatedHost.send({type:'song.started',songSeq:1,title:'ordinary title'});
  assert.equal((await unrelated.read('song.started')).title,'ordinary title');
  for (const type of ['song.started','song.lyrics','song.select.state','screen.info','catalog.manifest','api.state','game.state']) {
    host.send({type,title:secret,metadata:{title:secret},songSeq:9});
  }
  const late = await phone(room,'Late');
  const lateState = await late.client.read('party.quiz.state', msg => msg.quizId === 'quiz-7');
  assert.equal(lateState.eligible,false);
  assert.equal(JSON.stringify(late.client.messages).includes(secret),false);
  const denied = await fetch('http://127.0.0.1:' + port + '/api/song-cover?roomId=' + room.roomId + '&songId=7');
  assert.equal(denied.status,404);
  other.send({type:'party.quiz.guess',quizId:'quiz-7',requestId:'spoof',
    playerId:identity.playerId,fields:{title:secret}});
  assert.equal((await other.read('party.quiz.result',msg => msg.requestId === 'spoof')).rejected,true);
  player.send({type:'party.quiz.guess',quizId:'quiz-7',requestId:'guess',playerId:spectator.playerId,
    elapsedMs:59999,fields:{title:'private guess'}});
  const guess = await host.read('party.quiz.guess');
  assert.equal(guess.playerId,identity.playerId);
  assert(guess.elapsedMs >= 0 && guess.elapsedMs < 59999);
  host.send({type:'party.quiz.result',quizId:'quiz-7',requestId:'guess',targetPlayerId:identity.playerId,lockedFields:['title']});
  assert.deepEqual((await player.read('party.quiz.result')).lockedFields,['title']);
  const resumed = await open('client');
  resumed.send({type:'client.join',displayCode:room.displayCode,name:identity.name,
    playerId:identity.playerId,playerToken:identity.playerToken,companionView:'catalog'});
  assert.deepEqual((await resumed.read('party.quiz.state')).lockedFields,['title']);
  assert.equal(JSON.stringify(resumed.messages).includes(secret),false);
  assert.equal(other.messages.some(msg => msg.requestId === 'guess'),false);
  assert.equal(host.messages.some(msg => msg.requestId === 'spoof'),false);
  host.send({type:'party.quiz.state',quizId:'quiz-7',phase:'closed'});
  assert.equal((await host.read('party.quiz.ack', m => m.phase === 'closed')).accepted,true);
  assert.equal((await resumed.read('party.quiz.state',msg => msg.phase === 'closed')).answer,undefined);
  host.send({type:'party.quiz.state',quizId:'quiz-7',phase:'reveal',answer:{title:secret,path:'/local/file'}});
  assert.deepEqual((await resumed.read('party.quiz.state',msg => msg.phase === 'reveal')).answer,{title:secret});
  host.send({type:'party.quiz.state',quizId:'quiz-7',phase:'clear'});
  await resumed.read('party.quiz.state',msg => msg.phase === 'clear');
  host.send({type:'party.quiz.state',quizId:'quiz-7',phase:'open',fields:['title'],
    eligiblePlayerIds:[identity.playerId],remainingMs:60000});
  await host.read('party.quiz.ack', m => m.phase === 'open' && !m.accepted);
});

test('phone drafts respect organizer authority, roles, stable teams and native Ready acknowledgement', {timeout:10000}, async t => {
  const {open,createRoom,phone} = await startRelay(t);
  const {host,room} = await createRoom();
  assert.equal(room.partyFormationV1,true);
  const {client:observer,identity:observerId} = await phone(room,'Observer');
  const {client:alice,identity:aliceId} = await phone(room,'Alice',1);
  const {client:bob,identity:bobId} = await phone(room,'Bob',2);
  const lobbyId = 'draft-A';
  let state;
  host.send({type:'party.formation.open',lobbyId,requestId:'open',maxTeams:3,maxPlayersPerTeam:2,maxParticipants:3});
  assert.equal((await host.read('party.formation.ack', m=>m.requestId==='open')).accepted,true);
  state = await host.read('party.formation.state');
  async function action(peer, kind, requestId, args = {}, reason) {
    const revision = state.revision;
    peer.send({type:'party.formation.'+kind,lobbyId,requestId,revision,...args});
    const reply = await peer.read('party.formation.ack', m=>m.requestId===requestId);
    assert.equal(reply.reason,reason);
    if (!reason) state = await host.read('party.formation.state', m=>m.revision > revision);
  }

  await action(observer,'join','watch',{spectator:true,phoneMic:true});
  assert.equal(state.hostPlayerId,'');
  assert.equal(state.participants[0].phoneMic,false);
  await action(alice,'join','alice-mic',{spectator:false,phoneMic:true,playerId:observerId.playerId});
  assert.equal(state.hostPlayerId,aliceId.playerId);
  await action(bob,'join','bob-usb',{spectator:false,phoneMic:false});
  await action(bob,'name','guest-mutation',{name:'Spoof',playerId:aliceId.playerId},'organizer_required');
  await action(alice,'name','name-first',{name:'Blue'});
  const firstTeam = state.teams[0].id;
  await action(alice,'name','rename-first',{teamId:firstTeam,name:'Azure'});
  assert.deepEqual(state.teams[0],{id:firstTeam,name:'Azure'});
  await action(alice,'name','name-second',{name:'Green'});
  const secondTeam = state.teams[1].id;
  await action(alice,'name','blank-team',{name:'Unused'});
  await action(alice,'name','over-limit',{name:'Extra'},'team_limit');

  await action(alice,'team','alice-choose',{teamId:firstTeam,phoneMic:true});
  await action(bob,'team','bob-choose',{teamId:secondTeam,phoneMic:false,targetPlayerId:aliceId.playerId});
  assert.equal(state.participants.find(player=>player.playerId===aliceId.playerId).teamId,firstTeam);
  await action(observer,'team','observer-team',{teamId:firstTeam},'spectator');
  await action(observer,'join','observer-enroll',{spectator:false,phoneMic:false});
  await action(alice,'ready','waiting-for-observer',{},'choose_teams');
  assert(!host.messages.some(m => m.type === 'party.formation.ready'));
  await action(observer,'team','observer-select',{teamId:secondTeam});
  await action(observer,'join','observer-return',{spectator:true});

  const replacement = await open('client');
  replacement.send({type:'client.join',displayCode:room.displayCode,name:observerId.name,
    playerId:observerId.playerId,playerToken:observerId.playerToken});
  const resumed = await replacement.read('party.formation.state');
  assert.equal(resumed.participants.find(player=>player.playerId===observerId.playerId).spectator,true);
  assert.equal(resumed.hostPlayerId,aliceId.playerId);

  host.send({type:'party.formation.transfer',lobbyId,requestId:'transfer',targetPlayerId:observerId.playerId});
  assert.equal((await host.read('party.formation.ack', m=>m.requestId==='transfer')).accepted,true);
  state = await host.read('party.formation.state',m=>m.hostPlayerId===observerId.playerId);
  await action(alice,'ready','old-organizer',{},'organizer_required');
  replacement.send({type:'party.formation.ready',lobbyId,requestId:'ready',revision:state.revision});
  const draft = await host.read('party.formation.ready');
  assert.deepEqual(draft.teams,[
    {id:firstTeam,name:'Azure',players:[{playerId:aliceId.playerId,name:'Alice',phoneMic:true}]},
    {id:secondTeam,name:'Green',players:[{playerId:bobId.playerId,name:'Bob',phoneMic:false}]}
  ]);
  assert.equal(draft.hostPlayerId,observerId.playerId);
  assert.equal((await replacement.read('party.formation.state',m=>m.status==='checking')).teams.length,3);
  assert(!replacement.messages.some(m=>m.type==='party.formation.ack' && m.requestId==='ready'));
  host.send({type:'party.formation.result',lobbyId,requestId:'different',accepted:true});
  host.send({type:'party.formation.result',lobbyId,requestId:'ready',accepted:true});
  assert.equal((await replacement.read('party.formation.ack',m=>m.requestId==='ready')).accepted,true);
  assert.equal((await alice.read('party.formation.state',m=>m.status==='ready')).teams.length,2);
  host.send({type:'party.formation.close',lobbyId,requestId:'close'});
  await alice.read('party.formation.state',m=>m.status==='closed');
});
for (const interruption of ['closed', 'takeover', 'heartbeat']) {
  test(`interrupted quiz stays sealed until the resumed host clears it (${interruption})`, {timeout:10000}, async t => {
    const {open, createRoom, phone} = await startRelay(t, interruption === 'heartbeat' ? {USDX_HOST_HEARTBEAT_TIMEOUT_MS:'1000'} : {});
    const {host, room} = await createRoom();
    const {client, identity} = await phone(room, 'Singer', 1);
    const question = {type:'party.quiz.state', phase:'open', fields:['title'],
      eligiblePlayerIds:[identity.playerId], remainingMs:60000};
    host.send({...question, quizId:'original'});
    await client.read('party.quiz.state', m => m.phase === 'open');
    if (interruption !== 'takeover') {
      if (interruption === 'closed') host.socket.close();
      await client.read('party.quiz.state', m => m.phase === 'closed');
    }
    const resumed = await open('host');
    resumed.send({type:'host.hello', roomId:room.roomId, hostToken:room.hostToken});
    assert.equal((await resumed.read('room.resumed')).interruptedQuizId, 'original');
    assert.equal((await client.read('party.quiz.state', m => m.phase === 'closed')).answer, undefined);
    resumed.send({type:'party.quiz.state', phase:'reveal', quizId:'original', answer:{title:'secret'}});
    assert.equal((await resumed.read('party.quiz.ack', m => m.phase === 'reveal')).accepted, false);
    resumed.send({...question, quizId:'next'});
    await resumed.read('party.quiz.ack', m => m.quizId === 'next' && !m.accepted);
    resumed.send({type:'party.quiz.state', phase:'clear', quizId:'original'});
    await client.read('party.quiz.state', m => m.phase === 'clear' && m.quizId === 'original');
    resumed.send({...question, quizId:'next'});
    await client.read('party.quiz.state', m => m.phase === 'open' && m.quizId === 'next');
    client.send({type:'party.quiz.guess', quizId:'next', requestId:'fresh', fields:{title:'new guess'}});
    assert.equal((await resumed.read('party.quiz.guess')).playerId, identity.playerId);
  });
}
test('native audience windows authenticate ballots, retain reconnect votes and seal on time', {timeout:10000}, async t => {
  const {open, createRoom, phone} = await startRelay(t);
  const {host, room} = await createRoom();
  assert.equal(room.partyAudienceV1,true);
  const {client:singer, identity:performer} = await phone(room,'Singer',1);
  const {client:first, identity:one} = await phone(room,'First');
  const {client:second} = await phone(room,'Second');
  const state = {type:'party.audience.state',phase:'open',kind:'vote',targets:['Blue','Gold'],
    performing:[performer.playerId]};
  const {client:gone, identity:offline} = await phone(room,'Already gone');
  gone.socket.close();
  await host.read('player.disconnected', p => p.playerId === offline.playerId);
  host.send({...state,id:'vote-16',durationMs:30000});
  const visible = await first.read('party.audience.state', m => m.id === 'vote-16');
  assert.equal(visible.eligible,true);
  assert.equal(visible.remainingMs > 0,true);
  assert.equal((await singer.read('party.audience.state')).eligible,false);
  const ballot = {type:'party.audience.action',id:'vote-16',target:0,sequence:1};
  singer.send({...ballot,playerId:one.playerId});
  await singer.read('party.audience.ack', m => !m.accepted);
  first.send(ballot);
  await first.read('party.audience.ack', m => m.accepted);
  const resumed = await open('client');
  resumed.send({type:'client.join',displayCode:room.displayCode,name:one.name,
    playerId:one.playerId,playerToken:one.playerToken});
  assert.equal((await resumed.read('party.audience.state', m => m.id === 'vote-16')).voted,true);
  resumed.send({...ballot,target:1,sequence:2});
  await resumed.read('party.audience.ack', m => !m.accepted);
  second.send({...ballot,target:1});
  await second.read('party.audience.ack', m => m.accepted);
  const sealed = await host.read('party.audience.result', m => m.id === 'vote-16' && m.closed);
  assert.deepEqual(sealed.counts,[1,1]);
  assert.equal((await second.read('party.audience.state', m => m.id === 'vote-16' && !m.remainingMs)).remainingMs,0);
  host.send({...state,id:'vote-17',durationMs:120});
  await second.read('party.audience.state', m => m.id === 'vote-17');
  second.send({...ballot,sequence:2}); // delayed previous round
  const noVotes = await host.read('party.audience.result', m => m.id === 'vote-17' && m.closed);
  assert.deepEqual(noVotes.counts,[0,0]);

  host.send({...state,id:'medals',medals:true,durationMs:1200});
  await resumed.read('party.audience.state', m => m.id === 'medals' && m.eligible);
  resumed.send({...ballot,id:'medals',target:1,sequence:3});
  await resumed.read('party.audience.state', m => m.id === 'medals' && m.voted);
  const medals = await host.read('party.audience.result', m => m.id === 'medals' && m.closed);
  assert.deepEqual(medals.counts,[0,3]);
  assert.equal(medals.medalMax,3);

  host.send({...state,id:'ranked',targets:['A','B','C'],medals:true,durationMs:30000});
  for (const voter of [resumed,second]) {
    await voter.read('party.audience.state', m => m.id === 'ranked' && m.eligible);
    for (let target=0; target<3; target++) {
      voter.send({...ballot,id:'ranked',target,sequence:target+1});
      const view = await voter.read('party.audience.state', m => m.id === 'ranked' && m.awards?.length === target+1);
      assert.equal(view.voted,target === 2);
    }
  }
  const ranked = await host.read('party.audience.result', m => m.id === 'ranked' && m.closed);
  assert.deepEqual(ranked.counts,[6,4,2]);
  assert.equal(ranked.medalMax,6);

  const empty = await createRoom();
  empty.host.send({...state,id:'vote-empty',durationMs:100});
  assert.deepEqual((await empty.host.read('party.audience.result', m => m.closed)).counts,[0,0]);
});

test('a host can shut down a room during a private quiz', {timeout:5000}, async t => {
  const {createRoom, phone} = await startRelay(t);
  const {host, room} = await createRoom();
  const {client, identity} = await phone(room, 'Participant', 1);
  host.send({type:'party.quiz.state', quizId:'shutdown', phase:'open', fields:['title'],
    eligiblePlayerIds:[identity.playerId], remainingMs:60000});
  await client.read('party.quiz.state', msg => msg.phase === 'open');
  host.send({type:'host.shutdown'});
  await client.read('error', msg => msg.code === 'room.closed');
});

test('room shutdown closes the active audience window before disconnecting clients', {timeout:5000}, async t => {
  const {createRoom, phone} = await startRelay(t);
  const {host, room} = await createRoom();
  const {client} = await phone(room, 'Spectator');
  host.send({type:'party.audience.state', phase:'open', kind:'reaction', id:'open-window',
    durationMs:60000, targets:['Singer']});
  await client.read('party.audience.state', msg => msg.id === 'open-window' && msg.remainingMs > 0);
  host.send({type:'room.close'});
  await client.read('error', msg => msg.code === 'room.closed');
  assert(client.messages.some(msg => msg.type === 'party.audience.state' &&
    msg.id === 'open-window' && msg.remainingMs === 0));
});

test('phone-led formation sends a one-team draft and late singers join the next editable roster',
  {timeout:8000}, async t => {
    const {createRoom,phone} = await startRelay(t);
    const {host,room} = await createRoom();
    const alice = await phone(room,'Alice');
    const lobby = {maxTeams:2,maxPlayersPerTeam:2,maxParticipants:4,minTeams:1,formTeamsTogether:true};
    host.send({type:'party.formation.open',lobbyId:'initial',requestId:'open',...lobby});
    const state = (peer,id,after=0) => peer.read('party.formation.state',
      message => message.lobbyId === id && message.revision > after);
    const act = (peer, snapshot, action) => peer.send({type:`party.formation.${action}`,
      lobbyId:snapshot.lobbyId, revision:snapshot.revision, requestId:`${snapshot.lobbyId}-${action}`});
    let initial = await state(alice.client,'initial');
    assert.deepEqual(initial.teams.map(team => team.name),['Team 1','Team 2']);
    act(alice.client,initial,'join');
    initial = await state(alice.client,'initial',initial.revision);
    assert.equal(initial.participants[0].phoneMic,false);
    assert.equal(initial.participants[0].teamId,initial.teams[0].id);
    act(alice.client,initial,'ready');
    const draft = await host.read('party.formation.ready', message => message.lobbyId === 'initial');
    assert.equal(draft.teams.length,1);
    host.send({type:'party.formation.result',lobbyId:'initial',requestId:draft.requestId,accepted:true});
    assert.equal((await alice.client.read('party.formation.ack', message =>
      message.requestId === draft.requestId)).accepted,true);
    host.send({type:'party.formation.close',lobbyId:'initial',requestId:'close'});
    await host.read('party.formation.ack', message => message.requestId === 'close');
    host.send({type:'party.formation.availability',status:'waiting',playerIds:[alice.identity.playerId]});
    const availability = (peer,status) => peer.read('party.formation.availability',message => message.status === status);
    assert.equal((await availability(alice.client,'waiting')).eligible,false);
    const bob = await phone(room,'Bob',0,'radio');
    const waiting = await availability(bob.client,'waiting');
    assert.equal(waiting.eligible,true,'reconnected or late clients receive current availability');
    const request = (peer,requestId,revision,fields = {}) => peer.send({type:'party.formation.request',
      requestId,revision,...fields});
    const result = (peer,requestId) => peer.read('party.formation.request.result',
      message => message.requestId === requestId);
    request(bob.client,'waiting',waiting.revision);
    assert.equal((await result(bob.client,'waiting')).reason,'signup_closed');
    host.send({type:'party.formation.availability',status:'available',playerIds:[alice.identity.playerId]});
    const available = await availability(bob.client,'available');
    request(alice.client,'already-singing',available.revision);
    assert.equal((await result(alice.client,'already-singing')).reason,'signup_closed');
    request(bob.client,'join-next',available.revision,{playerId:alice.identity.playerId});
    const forwarded = await host.read('party.formation.request');
    assert.equal(forwarded.playerId,bob.identity.playerId);
    assert.equal(forwarded.requestId,'join-next');
    host.send({type:'party.formation.request.result',requestId:'join-next',playerId:alice.identity.playerId,accepted:false});
    host.send({type:'party.formation.open',lobbyId:'next',requestId:'open-next',...lobby,
      betweenRounds:{organizer:alice.identity.playerId,teams:draft.teams.map(team => ({...team,localCount:0}))}});
    host.send({type:'party.formation.request.result',requestId:'join-next',playerId:bob.identity.playerId,accepted:true});
    const next = await state(bob.client,'next');
    assert.equal(next.betweenRounds,true);
    assert.equal((await result(bob.client,'join-next')).accepted,true);
    act(bob.client,next,'join');
    const updated = await state(alice.client,'next',next.revision);
    const joined = updated.participants.find(player => player.playerId === bob.identity.playerId);
    assert.equal(joined.teamId,draft.teams[0].id);
    assert.equal(joined.spectator,false);
    assert.equal(joined.phoneMic,false);
    act(alice.client,updated,'ready');
    const nextDraft = await host.read('party.formation.ready', message => message.lobbyId === 'next');
    assert.deepEqual(nextDraft.teams.map(team => [team.id,team.players.map(player => player.name)]),
      [[draft.teams[0].id,['Alice','Bob']]]);
  });

test('declared audience targets, reaction bursts and phrase boundaries stay scoped to their windows', {timeout:10000}, async t => {
  const {createRoom, phone} = await startRelay(t);
  const {host, room} = await createRoom();
  const {client} = await phone(room,'Spectator');
  const start = {type:'party.audience.state',phase:'open',durationMs:1000,targets:['Alex']};
  const act = {type:'party.audience.action',target:0};
  host.send({...start,id:'song-1',kind:'reaction'});
  await client.read('party.audience.state', m => m.id === 'song-1');
  client.send({...act,id:'song-1',sequence:1,reaction:'clap'});
  client.send({...act,id:'song-1',sequence:2,reaction:'thumb'});
  const received = await host.read('party.audience.result', m => m.id === 'song-1');
  assert.deepEqual(received.counts,[2]);
  assert.deepEqual(received.burst,{clap:1,thumb:1});
  host.send({type:'party.audience.state',phase:'close',id:'song-1'});
  await client.read('party.audience.state', m => m.id === 'song-1' && !m.remainingMs);

  host.send({...start,id:'phrase-1',kind:'challenge',targets:['Hide lyrics']});
  await client.read('party.audience.state', m => m.id === 'phrase-1');
  client.send({...act,id:'song-1',sequence:3,reaction:'clap'});
  client.send({...act,id:'phrase-1',sequence:3});
  await client.read('party.audience.ack', m => m.id === 'phrase-1' && m.accepted);
  assert.deepEqual((await host.read('party.audience.result', m => m.id === 'phrase-1')).counts,[1]);
  host.send({type:'party.audience.state',phase:'close',id:'phrase-1'});
  await client.read('party.audience.state', m => m.id === 'phrase-1' && !m.remainingMs);

  host.send({...start,id:'phrase-2',durationMs:120,kind:'challenge',targets:['Hide lyrics']});
  await client.read('party.audience.state', m => m.id === 'phrase-2');
  client.send({...act,id:'phrase-1',sequence:4});
  assert.deepEqual((await host.read('party.audience.result', m => m.id === 'phrase-2')).counts,[0]);
});

test('host Party assignments can raise a low room capacity within the negotiated slot limit', {timeout:10000}, async t => {
  const {createRoom,phone} = await startRelay(t);
  const {host,room} = await createRoom();
  const {client,identity} = await phone(room,'Singer',2);
  assert.equal(identity.maxPlayers,4);
  client.send({type:'player.requestSlot',slot:6});
  assert.equal((await client.read('error')).code,'player.bad_slot');
  const move = async (slot, requestId) => {
    host.send({type:'party.mic.assign',requestId,assignments:[{playerId:identity.playerId,fromSlot:2,slot}]});
    return host.read('party.mic.ack', msg=>msg.requestId===requestId);
  };
  assert.equal((await move(13,'above-legacy-limit')).reason,'invalid_request');
  assert.equal((await move(6,'raise-capacity')).accepted,true);
  const state = await client.read('game.state', msg=>msg.maxPlayers===6);
  assert.equal(state.players.find(player=>player.playerId===identity.playerId).slot,6);
});

test('a fresh valid host lobby replaces a stale one after resuming', {timeout:10000}, async t => {
  const {open,createRoom,phone} = await startRelay(t);
  const {host,room} = await createRoom();
  const {client} = await phone(room,'Organizer');
  const opening = {type:'party.formation.open',lobbyId:'old',requestId:'open-old',
    minTeams:1,maxTeams:2,maxPlayersPerTeam:2,maxParticipants:4,formTeamsTogether:true};
  host.send(opening);
  const first = await client.read('party.formation.state', msg=>msg.lobbyId==='old');
  client.send({type:'party.formation.join',lobbyId:'old',requestId:'join',revision:first.revision});
  const joined = await client.read('party.formation.state', msg=>msg.lobbyId==='old'&&msg.revision>first.revision);
  client.send({type:'party.formation.ready',lobbyId:'old',requestId:'pending-ready',revision:joined.revision});
  await host.read('party.formation.ready', msg=>msg.requestId==='pending-ready');
  host.socket.close();
  await client.read('host.disconnected');

  const resumed = await open('host');
  resumed.send({type:'host.hello',roomId:room.roomId,hostToken:room.hostToken});
  await resumed.read('room.resumed');
  const openNew = { ...opening,lobbyId:'new',requestId:'open-new' };
  resumed.send({...openNew,maxTeams:0,requestId:'invalid'});
  assert.equal((await resumed.read('party.formation.ack', msg=>msg.requestId==='invalid')).reason,'invalid_lobby');
  assert.ok(!client.messages.some(msg=>msg.type==='party.formation.state'&&msg.lobbyId==='old'&&msg.status==='closed'));

  resumed.send(openNew);
  assert.equal((await resumed.read('party.formation.ack', msg=>msg.requestId==='open-new')).accepted,true);
  assert.equal((await client.read('party.formation.ack', msg=>msg.requestId==='pending-ready')).reason,'lobby_closed');
  const closed = await client.read('party.formation.state', msg=>msg.lobbyId==='old'&&msg.status==='closed');
  const fresh = await client.read('party.formation.state', msg=>msg.lobbyId==='new');
  assert.ok(client.messages.indexOf(closed)<client.messages.indexOf(fresh));

  resumed.send({type:'party.formation.result',lobbyId:'old',requestId:'pending-ready',accepted:true});
  resumed.send({...opening,requestId:'replayed'});
  assert.equal((await resumed.read('party.formation.ack', msg=>msg.requestId==='replayed')).reason,'invalid_lobby');
  resumed.send({...openNew,requestId:'retry-current'});
  assert.equal((await resumed.read('party.formation.ack', msg=>msg.requestId==='retry-current')).accepted,true);
});

test('direct continuous start waits until native Party has exited', {timeout:10000}, async t => {
  const {createRoom,phone} = await startRelay(t);
  const {host,room} = await createRoom();
  const {client} = await phone(room,'Controller');
  host.send({type:'game.state',state:'song_select',partyActive:true});
  await client.read('game.state', msg=>msg.partyActive===true);
  client.send({type:'control.command',commandId:32,command:'continuous.start',args:{songIds:[7]}});
  assert.equal((await client.read('ack', msg=>msg.commandId===32)).reason,'native_party_active');
  assert.ok(!host.messages.some(msg=>msg.type==='control.command'&&msg.commandId===32));
  host.send({type:'game.state',state:'song_select',partyActive:false});
  await client.read('game.state', msg=>msg.partyActive===false);
  client.send({type:'control.command',commandId:33,command:'continuous.start',args:{songIds:[7]}});
  assert.deepEqual((await host.read('control.command', msg=>msg.commandId===33)).args.songIds,[7]);
});

test('Party reserves an offline mic through mode changes and capacity edits', {timeout:8000}, async t => {
  const {createRoom, phone, open} = await startRelay(t);
  const {host, room} = await createRoom({capabilities:['rawPcmV1','managedCompanionRolesV1']});
  const {client:control} = await phone(room, 'Controller');
  const {client, identity} = await phone(room, 'Singer', 4);
  client.socket.close();
  await host.read('player.disconnected', p => p.playerId === identity.playerId);
  async function changeMode(partyActive) {
    host.messages.length = 0;
    host.send({type:'game.state', state:'song_select', partyActive});
    const snapshot = await host.read('remote.players.snapshot');
    return snapshot.players.find(p => p.playerId === identity.playerId);
  }
  assert.equal((await changeMode(true))?.slot, 4);
  const other = await phone(room, 'Other', 4);
  assert.equal(other.identity.slot, 0);
  for (const type of ['player.requestSlot','player.slotProfile.set']) {
    other.client.messages.length = 0;
    other.client.send({type, slot:4});
    await other.client.read('error', m => m.code === 'player.slot_taken');
  }
  control.send({type:'room.setMaxPlayers', commandId:42, maxPlayers:2});
  assert.equal((await control.read('ack', m => m.commandId === 42)).accepted, true);
  const probe = await phone(room, 'Probe');
  assert.equal(probe.identity.maxPlayers, 4);
  await host.read('remote.players.snapshot', m => m.players.some(p => p.playerId === probe.identity.playerId));
  assert.equal(await changeMode(false), undefined);
  const replacement = await phone(room, 'Replacement', 4);
  assert.equal(replacement.identity.slot, 4);
  const resumed = await open('client');
  resumed.send({type:'client.join', displayCode:room.displayCode, name:'Singer',
    playerId:identity.playerId, playerToken:identity.playerToken});
  assert.equal((await resumed.read('client.joined')).slot, 0);
});

test('local HTTP playback preserves a ranged response across multiple WebSocket chunks',
  {timeout:10000}, async t => {
    const {createRoom,port} = await startRelay(t);
    const {host,room} = await createRoom();
    const data = Buffer.alloc(512*1024);
    for(let i=0;i<data.length;i++) data[i]=(i*7+i%241)%256;
    const pending = fetch(`http://127.0.0.1:${port}/api/game-audio?roomId=${room.roomId}&songId=12`,
      {headers:{Range:'bytes=0-524287'}});
    const {requestId,rangeEnd} = await host.read('song.preview.request');
    assert.equal(rangeEnd, data.length-1);
    host.send({type:'song.preview.meta',requestId,statusCode:206,contentLength:data.length,
      contentRange:'bytes 0-524287/1048576'});
    for(let i=0;i<data.length;i+=16384) {
      host.send({type:'song.preview.chunk',requestId,data:data.subarray(i,i+16384).toString('base64')});
    }
    host.send({type:'song.preview.end',requestId});
    const result = await pending;
    assert.equal(result.status,206);
    assert.ok(Buffer.from(await result.arrayBuffer()).equals(data));
  });

test('paced legacy covers keep their timeout alive after the host finishes',
  {timeout:15000}, async t => {
    const {createRoom,port} = await startRelay(t);
    const {host,room} = await createRoom({});
    const data = Buffer.alloc(512 * 1024, 42);
    const pending = fetch('http://127.0.0.1:' + port +
      '/api/song-cover?roomId=' + room.roomId + '&songId=12&timeoutMs=3000');
    const {requestId} = await host.read('song.preview.request');
    host.send({type:'song.preview.meta',requestId,contentLength:data.length,contentType:'image/png'});
    for (let i=0; i<data.length; i+=16384)
      host.send({type:'song.preview.chunk',requestId,data:data.subarray(i,i+16384).toString('base64')});
    host.send({type:'song.preview.end',requestId});
    assert.ok(Buffer.from(await (await pending).arrayBuffer()).equals(data));
  });

test('fallback media requests are paced, reserve playback slots and report private aggregate stats',
  {timeout:10000}, async t => {
    const {createRoom,port} = await startRelay(t, {USDX_DEBUG_TOKEN:'fixture'});
    const {host,room} = await createRoom({capabilities:['mediaCreditV1']});
    const base = 'http://127.0.0.1:' + port;
    const fetchSong = id => fetch(base + '/api/song-cover?roomId=' + room.roomId + '&songId=' + id);
    const first = fetchSong(1);
    const second = fetchSong(2);
    const {requestId,creditEnabled} = await host.read('song.preview.request', m=>m.songId===1);
    assert.ok(creditEnabled);
    const other = await host.read('song.preview.request', m=>m.songId===2);
    assert.equal((await fetchSong(3)).status,503);
    host.send({type:'song.preview.error',requestId:other.requestId});
    assert.equal((await second).status,404);
    host.send({type:'song.preview.meta',requestId,contentLength:3,contentType:'image/png'});
    const credit = await host.read('song.preview.credit', m=>m.requestId===requestId);
    assert.equal(credit.bytes,3);
    host.send({type:'song.preview.chunk',requestId,data:'YWJj'});
    host.send({type:'song.preview.end',requestId});
    assert.equal(await (await first).text(),'abc');
    assert.equal((await fetch(base+'/debug/media')).status,403);
    const stats = await (await fetch(base+'/debug/media',{headers:{authorization:'Bearer fixture'}})).json();
    assert.equal(stats.active,0);
    assert.equal(stats.rejected,1);
    assert.equal(stats.httpMediaBytes,3);
    assert.equal(stats.hostBase64Bytes,4);
    assert.ok(!JSON.stringify(stats).includes(room.roomId));
  });

test('all views may negotiate media bound to their own identity, with quiz gating', {timeout:10000}, async t => {
  const {createRoom,phone} = await startRelay(t);
  const {host,room} = await createRoom({capabilities:['peerMediaV1']});
  assert.equal((await host.read('media.sealed')).sealed,false);
  for (const view of ['full','catalog','radio']) {
    const {client,identity} = await phone(room,view,0,view);
    assert.ok(identity.p2p.peerMediaV1);
    client.send({type:'p2p.offer',purpose:'media',attempt:1,playerId:'wrong',description:{sdp:view}});
    const offer = await host.read('p2p.offer',m=>m.description.sdp===view);
    assert.equal(offer.playerId,identity.playerId);
    host.send({type:'p2p.answer',purpose:'media',attempt:1,playerId:offer.playerId});
    assert.equal((await client.read('p2p.answer')).purpose,'media');
  }
  const {client,identity} = await phone(room,'player');
  host.send({type:'party.quiz.state',quizId:'quiz-media',phase:'open',fields:['title'],
    eligiblePlayerIds:[identity.playerId],remainingMs:60000});
  await host.read('media.sealed',m=>m.sealed);
  await client.read('party.quiz.state');
  client.send({type:'p2p.offer',purpose:'media',attempt:2});
  client.send({type:'p2p.offer',attempt:3});
  await host.read('p2p.offer',m=>m.attempt===3);
  assert.ok(!host.messages.some(m=>m.type==='p2p.offer' && m.attempt===2));
});

test('only the controller may use a current joker during native Party song selection', {timeout:10000}, async t => {
  const {createRoom,phone} = await startRelay(t);
  const {host,room} = await createRoom({capabilities:['managedCompanionRolesV1']});
  const {client} = await phone(room,'Controller');
  const {client:guest} = await phone(room,'Guest',2);
  const request = {type:'control.command', command:'song.joker', commandId:61,
    args:{index:0,itemIndex:5,text:'use'}};
  host.send({type:'game.state',state:'song_select',partyActive:true});
  await client.read('game.state', msg=>msg.partyActive===true);
  client.send(request);
  assert.equal((await client.read('ack', msg=>msg.commandId===61)).reason,'joker_unavailable');
  host.send({type:'song.select.state',apiCapabilities:['song.joker'],jokers:{revision:5}});
  await client.read('song.select.state', msg=>msg.jokers?.revision===5);
  guest.send({...request,commandId:62});
  assert.equal((await guest.read('ack', msg=>msg.commandId===62)).reason,'not_controller');
  client.send({...request,commandId:63,args:{...request.args,itemIndex:4}});
  assert.equal((await client.read('ack', msg=>msg.commandId===63)).reason,'joker_unavailable');
  client.send({...request,commandId:64});
  assert.deepEqual((await host.read('control.command', msg=>msg.commandId===64)).args,request.args);
  assert.ok(!host.messages.some(msg=>msg.type==='control.command' && [61,62,63].includes(msg.commandId)));
});

test('phone buzzer exchanges private turns with the game through the real relay', async t => {
  const {createRoom, phone} = await startRelay(t);
  const {host, room} = await createRoom();
  assert(room.partyQuizBuzzerV1);
  const {client:alice, identity:a} = await phone(room, 'Alice', 0, 'catalog');
  const {client:bob, identity:b} = await phone(room, 'Bob');
  const quizId = 'buzz-test';
  const state = {type:'party.quiz.state', quizId, phase:'open', fields:['title'],
    eligiblePlayerIds:[a.playerId,b.playerId], remainingMs:60000, turn:0};
  host.send(state);
  await alice.read('party.quiz.state');
  const buzz = {type:'party.quiz.buzz', quizId, requestId:'b', turn:0};
  alice.send({...buzz, playerId:b.playerId});
  assert.equal((await host.read('party.quiz.buzz')).playerId, a.playerId);
  host.send({...state, turn:1, answerPlayerId:a.playerId, remainingMs:20000});
  assert((await alice.read('party.quiz.state', m => m.turn === 1)).answering);
  assert(!(await bob.read('party.quiz.state', m => m.turn === 1)).answering);
  const guess = {type:'party.quiz.guess', quizId, requestId:'g', turn:1, fields:{title:'Guess'}};
  bob.send(guess);
  assert((await bob.read('party.quiz.result')).rejected);
  alice.send(guess);
  assert.equal((await host.read('party.quiz.guess')).turn, 1);
  host.send({...state, turn:2, remainingMs:55000});
  assert((await alice.read('party.quiz.state', m => m.turn === 2)).cooldownMs > 0);
  alice.send({...buzz, turn:2});
  assert((await alice.read('party.quiz.result')).rejected);
  bob.send({...buzz, turn:2});
  assert.equal((await host.read('party.quiz.buzz', m => m.turn === 2)).playerId, b.playerId);
});
