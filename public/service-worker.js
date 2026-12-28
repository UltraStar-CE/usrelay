// No media or credentials in the cache. Never skipWaiting or reload active games.
// Claim first-install pages so their first song can use the direct connection.
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('message', event => {
  if (event.data?.type === 'peer.media.probe') event.source?.postMessage({type:'peer.media.ready'});
});

self.addEventListener('fetch', event => {
  const {request, clientId} = event;
  const media = clientId && request.method === 'GET' && mediaRequest(request);
  event.respondWith(media ? routeMedia(request, clientId, media) : fetch(request));
});

function mediaRequest(request) {
  const url = new URL(request.url);
  const match = /^\/api\/(song-cover|song-preview|game-audio)(?:\.([a-z0-9]+))?$/i.exec(url.pathname);
  const params = url.searchParams;
  if (url.origin !== self.location.origin || !match || !params.get('roomId') ||
      !/^\d+$/.test(params.get('songId'))) return;
  const fields = {purpose:match[1], songId:Number(params.get('songId'))};
  const hint = params.get('formatHint') || match[2];
  if (hint) fields.formatHint = hint.toLowerCase();
  if (params.get('audioSource')) {
    fields.audioSource = params.get('audioSource');
    fields.songSeq = Number(params.get('songSeq'));
  }
  const range = request.headers.get('range');
  if (range) {
    const bytes = /^bytes=(\d+)-(\d*)$/.exec(range);
    if (!bytes) return;
    fields.rangeStart = Number(bytes[1]);
    if (bytes[2]) fields.rangeEnd = Number(bytes[2]);
  }
  return {type:'peer.media', roomId:params.get('roomId'), request:fields};
}

async function routeMedia(request, clientId, media) {
  const page = await self.clients.get(clientId);
  if (!page) return fetch(request);
  const {port1:port, port2} = new MessageChannel();
  const queue = [];
  let waiter, timer, closed = false;
  function deliver(message) {
    if (closed) return;
    if (!waiter) return queue.push(message);
    const resolve = waiter;
    clearTimeout(timer);
    waiter = null;
    resolve(message);
  }
  function next() {
    if (queue.length) return queue.shift();
    return new Promise(resolve => {
      waiter = resolve;
      timer = setTimeout(() => deliver({type:'fallback'}), 4500);
    });
  }
  function stop(type) {
    if (closed) return;
    deliver({type:'abort'});
    closed = true;
    request.signal.removeEventListener('abort', abort);
    port.postMessage({type});
    port.close();
  }
  function abort() { stop('cancel'); }
  if (request.signal.aborted) return Response.error();
  request.signal.addEventListener('abort', abort, {once:true});
  port.onmessage = event => deliver(event.data);
  page.postMessage(media, [port2]);
  const meta = await next();
  if (meta.type !== 'song.preview.meta' || !Number.isSafeInteger(meta.contentLength) ||
      meta.contentLength <= 0 || ![200,206].includes(meta.statusCode) ||
      !/^(?:image\/(?:png|jpeg|webp)|audio\/[a-z0-9.+-]+|application\/octet-stream)$/i.test(meta.contentType)) {
    stop('fallback');
    return meta.type === 'abort' ? Response.error() : fetch(request);
  }
  const headers = new Headers({'Content-Type':meta.contentType, 'Content-Length':String(meta.contentLength),
    'Cache-Control':'no-store', 'Accept-Ranges':'bytes', 'X-Content-Type-Options':'nosniff'});
  if (meta.statusCode === 206) headers.set('Content-Range', meta.contentRange);
  let received = 0, reader;
  const stream = new ReadableStream({
    async pull(controller) {
      if (!reader) {
        const part = await next();
        if (part.type === 'abort') return controller.error(new Error('Media session ended'));
        if (part.type === 'chunk' && part.bytes?.length && received + part.bytes.length <= meta.contentLength) {
          received += part.bytes.length;
          controller.enqueue(part.bytes);
          if (received === meta.contentLength) {
            stop('complete');
            controller.close();
          } else port.postMessage({type:'credit', bytes:part.bytes.length});
          return;
        }
        // Resume at the next byte. Never append an entire second copy on a failed seek.
        stop('fallback');
        const start = (media.request.rangeStart || 0) + received;
        const end = start + meta.contentLength - received - 1;
        // An audio element uses no-cors. Rebuilding that request with new headers
        // strips Range in Chromium, so resume with a fresh same-origin GET.
        const response = await fetch(request.url, {
          mode:'same-origin', credentials:request.credentials, signal:request.signal,
          cache:'no-store', headers:{Range:'bytes=' + start + '-' + end}
        });
        const total = meta.contentRange?.split('/')[1] || meta.contentLength;
        if (response.status !== 206 || response.headers.get('Content-Range') !== 'bytes ' + start + '-' + end + '/' + total) {
          await response.body?.cancel();
          throw new Error('Media range changed');
        }
        reader = response.body.getReader();
      }
      const part = await reader.read();
      if (part.done) controller.close();
      else controller.enqueue(part.value);
    },
    cancel() { stop('cancel'); return reader?.cancel(); }
  });
  return new Response(stream, {status:meta.statusCode, headers});
}
