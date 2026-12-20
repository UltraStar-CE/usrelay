import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');

function fixture() {
  const room = {}, previewRequests = new Map(), chunks = [];
  let ended = false;
  const res = {
    write(chunk) {
      assert.equal(ended, false);
      chunks.push(chunk.toString());
      // A false return still accepts these bytes. Wait for drain before writing more.
      return chunk.length === 0;
    },
    end() { ended = true; }
  };
  const ctx = vm.createContext({previewRequests, Buffer});
  vm.runInContext(server.slice(server.indexOf('function endPreviewRequest('), server.indexOf('function handleHostMessage(')),ctx);
  const request = {room, purpose:'game-audio', res, started:true, queue:[], queuedBytes:0};
  previewRequests.set('test',request);
  return {
    send(data) {ctx.handlePreviewHostMessage(room, {requestId:'test',type:'song.preview.chunk', data:Buffer.from(data).toString('base64')});},
    end() {ctx.handlePreviewHostMessage(room,{requestId:'test',type:'song.preview.end'});},
    drain() {ctx.flushPreviewQueue('test',previewRequests.get('test'));},
    bytes:()=>chunks.join(''), ended:()=>ended
  };
}

test('repeated HTTP backpressure delivers each game audio chunk exactly once',()=>{
  const stream=fixture();
  stream.send('A'); stream.send('B'); stream.send('C');
  stream.drain(); stream.drain(); stream.drain();
  assert.equal(stream.bytes(),'ABC');
  stream.end();
  assert.ok(stream.ended());
});

test('host completion waits for queued audio on a slow phone',()=>{
  const stream=fixture();
  stream.send('A'); stream.send('B'); stream.send('C');
  stream.end();
  assert.equal(stream.ended(),false);
  stream.drain(); stream.drain(); stream.drain();
  assert.equal(stream.bytes(),'ABC');
  assert.ok(stream.ended());
});
