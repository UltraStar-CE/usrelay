import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import net from 'node:net';
import test from 'node:test';
import {followCompanionView} from '../public/companion-views.js';

async function connect(t, port, route) {
  const socket = new WebSocket('ws://127.0.0.1:' + port + '/ws/' + route);
  const messages = [];
  const arrived = new EventTarget();
  socket.addEventListener('message', event => {
    messages.push(JSON.parse(event.data));
    arrived.dispatchEvent(new Event('message'));
  });
  t.after(() => socket.close());
  await once(socket, 'open', {signal:t.signal});
  return {
    close: () => socket.close(),
    send: message => socket.send(JSON.stringify({protocol:1, ...message})),
    async read(match) {
      while (true) {
        const index = messages.findIndex(match);
        if (index >= 0) return messages.splice(index, 1)[0];
        await once(arrived, 'message', {signal:t.signal});
      }
    }
  };
}

async function startRelay(t) {
  const reservation = net.createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const relay = spawn(process.execPath, ['server.js'], {
    env:{...process.env, USDX_BIND:'127.0.0.1', USDX_PORT:String(port)},
    stdio:['ignore', 'pipe', 'inherit'],
  });
  t.after(() => relay.kill());
  await new Promise((resolve, reject) => {
    relay.stdout.on('data', bytes => {
      if (String(bytes).includes('server.listen')) resolve();
    });
    relay.once('exit', code => reject(Error('Relay exited ' + code)));
  });
  return port;
}

test('the host controls companion view routes, joins and live revocation', {timeout:15000}, async t => {
  const port = await startRelay(t);
  const host = await connect(t, port, 'host');
  host.send({type:'host.hello', companionViews:{enabled:['radio','catalog'], default:'full'}});
  assert.equal((await host.read(m => m.type === 'error')).code, 'companion_views.invalid');
  host.send({type:'host.hello', companionViews:{enabled:['radio','catalog'], default:'radio'}});
  const room = await host.read(m => m.type === 'room.created');
  assert.equal(room.companionViews.default, 'radio');
  const code = room.displayCode;
  const get = path => fetch('http://127.0.0.1:' + port + path, {redirect:'manual', signal:t.signal});
  assert.equal((await get('/' + code)).headers.get('location'), '/' + code + '?view=radio');
  assert.equal((await get('/' + code + '?view=full')).status, 403);
  assert.equal((await get('/?app=default&room=' + code)).status, 403);
  assert.match(await (await get('/' + code + '?view=radio')).text(), /id="radioPanel"/);
  assert.match(await (await get('/' + code + '?app=catalog')).text(), /catalog\.js/);

  const client = await connect(t, port, 'client');
  const join = {type:'client.join', displayCode:code, name:'Fixture'};
  client.send(join);
  assert.equal((await client.read(m => m.type === 'error')).code, 'join.view_disabled');
  client.send({...join, companionView:'full', useDefaultView:true});
  assert.equal((await client.read(m => m.type === 'join.use_default')).displayCode, code);
  client.send({...join, companionView:'radio'});
  const player = await client.read(m => m.type === 'client.joined');
  assert.deepEqual(player.companionViews.enabled, ['radio','catalog']);
  const following = await connect(t, port, 'client');
  following.send({...join, companionView:'radio', followHostView:true});
  const follower = await following.read(m => m.type === 'client.joined');

  host.send({type:'host.views', companionViews:{enabled:['catalog'], default:'catalog'}});
  assert.equal((await client.read(m => m.type === 'error')).code, 'join.view_disabled');
  assert.equal((await following.read(m => m.type === 'join.use_default')).view,'catalog');
  assert.equal((await get('/' + code + '?view=radio')).status, 403);
  assert.match(await (await get('/' + code)).text(), /catalog\.js/);
  const retry = await connect(t, port, 'client');
  retry.send({...join, companionView:'radio', playerId:player.playerId, playerToken:player.playerToken});
  assert.equal((await retry.read(m => m.type === 'error')).code, 'join.view_disabled');
  retry.send({...join, companionView:'catalog', followHostView:true,
    playerId:follower.playerId, playerToken:follower.playerToken});
  const transferred = await retry.read(m => m.type === 'client.joined');
  assert.equal(transferred.playerId,follower.playerId);
  assert.equal(transferred.role,follower.role);
  assert.equal(transferred.resumed,true);
  retry.send({type:'player.requestSlot',slot:1});
  assert.equal((await retry.read(m => m.type === 'error')).code,'player.bad_slot');

  const oldHost = await connect(t, port, 'host');
  oldHost.send({type:'host.hello', webApp:'catalog'});
  const oldRoom = await oldHost.read(m => m.type === 'room.created');
  assert.equal(oldRoom.companionViews.default, 'catalog');
  assert.equal((await get('/' + oldRoom.displayCode + '?view=radio')).status, 200);
  const oldClient = await connect(t, port, 'client');
  oldClient.send({...join, displayCode:oldRoom.displayCode});
  assert.equal((await oldClient.read(m => m.type === 'client.joined')).webApp, 'catalog');

  host.send({type:'game.state', state:'singing', songSeq:7});
  host.send({type:'party.audience.state', phase:'open', kind:'reaction', id:'reaction-7',
    targets:['Singer'], durationMs:60000});
  assert.equal((await retry.read(m => m.id === 'reaction-7')).eligible,true);
  host.close();
  const suspended = await retry.read(m => m.id === 'reaction-7' && m.suspended);
  assert.ok(suspended.remainingMs > 0);
  await retry.read(m => m.type === 'host.disconnected');

  const returned = await connect(t, port, 'host');
  returned.send({type:'host.hello', roomId:room.roomId, hostToken:room.hostToken});
  await returned.read(m => m.type === 'room.resumed');
  await retry.read(m => m.type === 'host.resumed');
  returned.send({type:'game.state', state:'singing', songSeq:7});
  const restored = await retry.read(m => m.id === 'reaction-7' && !m.suspended);
  assert.ok(restored.remainingMs > 0 && restored.remainingMs <= suspended.remainingMs);
  retry.send({type:'party.audience.action', id:'reaction-7', target:0, reaction:'heart', sequence:1});
  assert.deepEqual((await returned.read(m => m.id === 'reaction-7')).burst,{heart:1});

  returned.close();
  await retry.read(m => m.id === 'reaction-7' && m.suspended);
  const afterSong = await connect(t, port, 'host');
  afterSong.send({type:'host.hello', roomId:room.roomId, hostToken:room.hostToken});
  await afterSong.read(m => m.type === 'room.resumed');
  afterSong.send({type:'game.state', state:'singing', songSeq:8});
  assert.equal((await retry.read(m => m.id === 'reaction-7' && !m.suspended)).remainingMs,0);

  afterSong.send({type:'host.views', companionViews:{enabled:['radio'], default:'radio'}});
  assert.equal((await retry.read(m => m.type === 'join.use_default')).view,'radio');
  const canonicalRadio = await get('/' + code);
  assert.equal(canonicalRadio.status,200);
  assert.match(await canonicalRadio.text(), /data-companion-view="radio"/);
});

test('managed companion roles isolate shared controls and recover them after controller loss', {timeout:15000}, async t => {
  const port = await startRelay(t);
  const host = await connect(t, port, 'host');
  host.send({type:'host.hello', capabilities:['managedCompanionRolesV1']});
  const room = await host.read(m => m.type === 'room.created');
  assert.equal(room.managedCompanionRolesV1,true);
  const join = {type:'client.join', displayCode:room.displayCode, companionView:'full', followHostView:true};
  const controller = await connect(t, port, 'client');
  controller.send({...join,name:'Organizer'});
  const admin = await controller.read(m => m.type === 'client.joined');
  const guest = await connect(t, port, 'client');
  guest.send({...join,name:'Singer',role:'controller'});
  const member = await guest.read(m => m.type === 'client.joined');
  assert.equal(admin.role,'controller');
  assert.equal(member.role,'controller');
  assert.equal(member.managedCompanionRolesV1,true);
  assert.equal(member.controllerPlayerId,admin.playerId);
  await guest.read(m => m.type === 'player.assigned' && m.playerId === member.playerId && m.role === 'controller');
  guest.send({type:'control.command',commandId:'outside',command:'game.pause'});
  assert.equal((await host.read(m => m.commandId === 'outside')).role,'controller');

  host.send({type:'game.state',state:'party_lobby',partyActive:true});
  await guest.read(m => m.type === 'player.assigned' && m.playerId === member.playerId && m.role === 'singer');
  const activeParty = await guest.read(m => m.type === 'game.state' && m.partyActive);
  assert.equal(activeParty.players.find(player=>player.playerId===member.playerId).role,'singer');
  for (const command of ['game.pause','song.start','playlist.create','party.stop','player.kick']) {
    guest.send({type:'control.command', commandId:command, command, role:'controller'});
    const reply = await guest.read(m => m.type === 'ack' && m.commandId === command);
    assert.equal(reply.accepted,false);
    assert.equal(reply.reason,'not_controller');
  }
  guest.send({type:'player.requestController',commandId:'role'});
  assert.equal((await guest.read(m => m.commandId === 'role')).reason,'not_controller');
  guest.send({type:'room.setMaxPlayers',commandId:'capacity',maxPlayers:8});
  assert.equal((await guest.read(m => m.commandId === 'capacity')).reason,'not_controller');
  guest.send({type:'player.roster.apply',targetPlayerId:admin.playerId,profile:{name:'New name'}});
  assert.equal((await guest.read(m => m.type === 'roster.ack')).reason,'not_controller');

  guest.send({type:'player.requestSlot',slot:2});
  assert.equal((await guest.read(m => m.type === 'player.assigned' && m.playerId === member.playerId && m.slot === 2)).role,'singer');
  guest.send({type:'control.command',commandId:'read',command:'song.list',args:{offset:0,limit:10},role:'controller'});
  const read = await host.read(m => m.type === 'control.command' && m.commandId === 'read');
  assert.equal(read.playerId,member.playerId);
  assert.equal(read.role,'singer');
  guest.send({type:'wish.add',text:'A song to add next time'});
  assert.equal((await guest.read(m => m.type === 'wish.ack')).accepted,true);
  host.send({type:'party.audience.state', phase:'open', kind:'reaction', id:'guest-cheer',
    targets:['Organizer'], durationMs:2000});
  assert.equal((await guest.read(m => m.id === 'guest-cheer')).eligible,true);
  guest.send({type:'party.audience.action', id:'guest-cheer', target:0, reaction:'clap', sequence:1});
  assert.deepEqual((await host.read(m => m.id === 'guest-cheer')).burst,{clap:1});

  controller.close();
  await guest.read(m => m.type === 'player.assigned' && m.playerId === member.playerId && m.role === 'controller');
  guest.send({type:'control.command',commandId:'inherited',command:'game.pause'});
  assert.equal((await host.read(m => m.commandId === 'inherited')).role,'controller');
  const returning = await connect(t, port, 'client');
  const credentials = ({playerId,playerToken}) => ({playerId,playerToken});
  returning.send({...join,...credentials(admin)});
  assert.equal((await returning.read(m => m.type === 'client.joined')).role,'singer');

  host.send({type:'host.views',companionViews:{enabled:['catalog'],default:'catalog'}});
  await guest.read(m => m.type === 'join.use_default');
  await returning.read(m => m.type === 'join.use_default');
  const catalogJoin = {...join,companionView:'catalog'};
  const catalogGuest = await connect(t, port, 'client');
  catalogGuest.send({...catalogJoin,...credentials(admin)});
  assert.equal((await catalogGuest.read(m => m.type === 'client.joined')).role,'singer');
  const catalogController = await connect(t, port, 'client');
  catalogController.send({...catalogJoin,...credentials(member)});
  assert.equal((await catalogController.read(m => m.type === 'client.joined')).role,'controller');
  host.send({type:'game.state',state:'main_menu',partyActive:false});
  const regular = await catalogGuest.read(m=>m.type==='game.state' && m.state==='main_menu');
  assert.deepEqual(regular.players.map(player=>player.role),['controller','controller']);
  catalogGuest.send({type:'control.command',commandId:'exited',command:'game.pause'});
  assert.equal((await host.read(m=>m.commandId==='exited')).role,'controller');
  catalogGuest.send({type:'client.leave'});
  const left = await catalogController.read(m => m.type === 'player.left' && m.playerId === admin.playerId);
  assert.equal(left.reason,'left');

  const legacyHost = await connect(t, port, 'host');
  legacyHost.send({type:'host.hello'});
  const legacyRoom = await legacyHost.read(m => m.type === 'room.created');
  for (const name of ['One','Two']) {
    const client = await connect(t, port, 'client');
    client.send({...join,displayCode:legacyRoom.displayCode,name});
    assert.equal((await client.read(m => m.type === 'client.joined')).role,'controller');
  }
});

test('companion redirects follow the room entry once and reject invalid view hints', () => {
  const paths = [];
  const location = {pathname:'/XABC', search:'?view=radio', replace:path => paths.push(path)};
  assert.equal(followCompanionView({displayCode:'XABC',view:'catalog'},'radio',location),true);
  assert.deepEqual(paths,['/XABC']);
  assert.equal(followCompanionView({displayCode:'XABC',view:'catalog'},'catalog',location),false);
  assert.equal(followCompanionView({displayCode:'XABC',view:'unknown'},'catalog',location),false);
  location.search = '';
  assert.equal(followCompanionView({displayCode:'XABC'},'catalog',location),false);
});
