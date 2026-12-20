import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import net from 'node:net';
import {rmSync, writeFileSync} from 'node:fs';
import {stageReleases} from '../tools/stage-test-releases.mjs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

test('live and reconnecting rooms veto recycling, including after reload',
  {skip: process.platform === 'win32', timeout:12000}, async t => {
  const a = '1'.repeat(40), b = '2'.repeat(40);
  const root = stageReleases(a,b);
  const point = rev => writeFileSync(join(root,'current'),rev);
  point(a);
  const reservation = net.createServer().listen(0,'127.0.0.1');
  await once(reservation,'listening');
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const child = spawn(process.execPath,['rolling.mjs'],{cwd:root,env:{
    ...process.env, USDX_PORT:String(port), USDX_BIND:'127.0.0.1', USDX_HOST_RESUME_TTL_MS:'1500'
  }});
  t.after(() => {
    if (child.exitCode === null) child.kill();
    rmSync(root,{recursive:true,force:true});
  });
  await once(child.stdout,'data');
  const url = '127.0.0.1:' + port;
  const health = async () => (await fetch('http://' + url + '/healthz')).json();
  const host = new WebSocket('ws://' + url + '/ws/host');
  await once(host,'open');
  host.send(JSON.stringify({type:'host.hello',protocol:1}));
  const [created] = await once(host,'message');
  const {displayCode} = JSON.parse(created.data);
  assert.equal((await health()).occupiedRooms,0);
  const phone = new WebSocket('ws://' + url + '/ws/client');
  await once(phone,'open');
  phone.send(JSON.stringify({type:'client.join',protocol:1,displayCode,name:'Test'}));
  const [joined] = await once(phone,'message');
  assert.equal(JSON.parse(joined.data).type,'client.joined');
  assert.equal((await health()).occupiedRooms,1);
  child.kill('SIGUSR2');
  await once(child.stderr,'data');
  assert.equal((await health()).rooms,1);
  point(b);
  child.kill('SIGHUP');
  for (let i=0;i<50 && (await health()).release!==b;i++) await delay(50);
  assert.equal((await health()).release,b);
  phone.close();
  await once(phone,'close');
  assert.equal((await health()).occupiedRooms,1);
  host.close();
  await once(host,'close');
  child.kill('SIGUSR2');
  await once(child.stderr,'data');
  assert.equal((await health()).draining,1);
  for (let i=0;i<80 && (await health()).rooms;i++) await delay(50);
  assert.equal((await health()).rooms,0);
  const empty = new WebSocket('ws://' + url + '/ws/host');
  await once(empty,'open');
  empty.send(JSON.stringify({type:'host.hello',protocol:1}));
  await once(empty,'message');
  assert.equal((await health()).rooms,1);
  assert.equal((await health()).occupiedRooms,0);
  child.kill('SIGUSR2');
  assert.deepEqual(await once(child,'exit'),[0,null]);
});
