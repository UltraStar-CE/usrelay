import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {createPeerMedia} from '../public/peer-media.js';

function setup(t, respond) {
  const handlers = {}, events = {}, controller = {postMessage() {}}, relayed = [], sent = [], badge = {dataset:{}};
  const worker = {controller, addEventListener(name, fn) {handlers[name] = fn;}};
  const page = {postMessage(data, ports) {handlers.message({data, ports, source:controller});}};
  const self = {location:{origin:'https://test.invalid'}, clients:{get:async () => page},
    addEventListener(name, fn) {events[name] = fn;}};
  vm.runInNewContext(readFileSync(new URL('../public/service-worker.js', import.meta.url),'utf8'), {
    self, setTimeout, clearTimeout, MessageChannel, Headers, URL, Response, ReadableStream,
    fetch(request, init) {
      const range = (init?.headers || request.headers).get('range');
      relayed.push(range);
      return range === 'bytes=5-7' ? new Response('fgh',{status:206,headers:{'Content-Range':'bytes 5-7/8'}})
        : new Response('relay');
    }
  });
  const old = globalThis.RTCPeerConnection;
  globalThis.RTCPeerConnection = class {
    createDataChannel(name) {
      assert.equal(name, 'usce-media-v1');
      const dc = {readyState:'open',send(text) {
        const req = JSON.parse(text);
        sent.push(req);
        if (req.type !== 'song.preview.request') return;
        queueMicrotask(() => respond(req, (type,fields) => dc.onmessage({data:JSON.stringify({
          requestId:req.requestId, type:'song.preview.' + type, ...fields
        })}), dc));
      }};
      queueMicrotask(() => dc.onopen());
      return dc;
    }
    async createOffer() {return {};}
    async setLocalDescription() {this.localDescription = {toJSON:()=>({})};}
    close() {}
  };
  const media = createPeerMedia(()=>true, badge, worker);
  t.after(() => {media.close(); globalThis.RTCPeerConnection = old;});
  media.join({roomId:'abc',p2p:{peerMediaV1:true}});
  function get(path, headers={}, query="") {
    let result;
    const request = new Request('https://test.invalid/api/' + path + '?roomId=abc&songId=0'+query,{headers});
    events.fetch({clientId:'client', request, respondWith(p){result=p;}});
    return result;
  }
  return {media,get,sent,relayed,badge};
}

test('direct cover, preview and game audio use bounded credits without HTTP', async t => {
  const h = setup(t, (req,reply) => {
    reply('meta',{statusCode:200,contentType:'audio/mpeg',contentLength:3});
    reply('chunk',{data:btoa('abc')});
    reply('end');
  });
  for (const name of ['song-cover','song-preview.mp3','game-audio']) {
    assert.equal(await (await h.get(name)).text(),'abc');
  }
  assert.deepEqual(h.sent.filter(m=>m.bytes).map(m=>m.bytes),[131072,131072,131072]);
  assert.equal(h.badge.dataset.route,'Direct');
  assert.deepEqual(h.relayed,[]);
});

test('direct media keeps format hints on extension and query retries', async t => {
  const hints = [];
  const h = setup(t, (req,reply) => {
    hints.push(req.formatHint);
    reply('meta',{statusCode:200,contentType:'audio/ogg',contentLength:3});
    reply('chunk',{data:btoa('abc')});
    reply('end');
  });
  await (await h.get('game-audio.OGG')).text();
  await (await h.get('song-preview.mp3', {}, '&formatHint=OPUS')).text();
  assert.deepEqual(hints,['ogg','opus']);
});

test('a failed peer resumes the exact unconsumed range via HTTP', async t => {
  const h = setup(t, (req,reply,dc) => {
    assert.equal(req.rangeStart,2);
    reply('meta',{statusCode:206,contentType:'audio/mpeg',contentLength:6,contentRange:'bytes 2-7/8'});
    reply('chunk',{data:btoa('cde')});
    dc.onclose();
  });
  const response = await h.get('game-audio',{Range:'bytes=2-'});
  assert.equal(await response.text(),'cdefgh');
  assert.deepEqual(h.relayed,['bytes=5-7']);
  assert.equal(h.badge.dataset.route,'Relay');
});

test('old hosts use the original relay request and the badge clears on leave', async t => {
  const h = setup(t, assert.fail);
  h.media.join({roomId:'abc'});
  assert.equal(await (await h.get('song-preview')).text(),'relay');
  assert.equal(h.badge.dataset.route,'Relay');
  h.media.close();
  assert.ok(h.badge.hidden);
});

test('only read-only catalog pages use the peer, commands remain authoritative', async t => {
  const h = setup(t, (req,reply) => {
    assert.equal(req.purpose,'song-list');
    const text = JSON.stringify({snapshotId:'s',offset:req.offset,total:0,songs:[]});
    reply('meta',{contentType:'application/json',contentLength:text.length});
    reply('chunk',{data:btoa(text)});
    reply('end');
  });
  const api = h.media.withCatalog({request:async command=>command});
  assert.equal((await api.request('song.list',{offset:0,limit:100})).data.snapshotId,'s');
  assert.equal(await api.request('continuous.start',{}),'continuous.start');
});

test('an older controlling worker keeps the media badge on Relay despite an open peer', async t => {
  const h = setup(t, () => assert.fail('no transfer expected'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.badge.dataset.route, 'Relay');
});
