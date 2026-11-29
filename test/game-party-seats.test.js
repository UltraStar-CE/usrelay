import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import net from 'node:net';

test('desktop seat requests use the joined identity and receive private results', {timeout:10000}, async t => {
  const reservation = net.createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const {port} = reservation.address();
  await new Promise(resolve => reservation.close(resolve));
  const server = spawn(process.execPath, ['server.js'], {
    env:{...process.env, USDX_BIND:'127.0.0.1', USDX_PORT:String(port)},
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

  const host = await open('host');
  host.send({type:'host.hello', maxPlayers:4});
  const room = await host.read('room.created');
  const seats = [
    {seatId:'1/1', name:'Alice', teamName:'Blue', playerId:''},
    {seatId:'2/1', name:'Bob', teamName:'Green', playerId:''}
  ];
  host.send({type:'party.seats', revision:3, seats});
  async function phone(name, preferredSlot = 0) {
    const client = await open('client');
    client.send({type:'client.join', displayCode:room.displayCode, name, preferredSlot});
    return {client, identity:await client.read('client.joined')};
  }
  const {client: first, identity: singer} = await phone('Phone singer', 2);
  const {client: second, identity: controller} = await phone('Phone controller');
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
  host.send({type:'party.seats', revision:4, seats:[{...seats[0], playerId:singer.playerId}, seats[1]]});
  assert.equal((await second.read('party.seats', msg => msg.revision === 4)).seats[0].playerId, singer.playerId);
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
