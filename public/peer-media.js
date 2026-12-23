// The page owns WebRTC. The service worker keeps native <audio> range requests
// working, including browsers that seek before the initial stream completes.
export function createPeerMedia(send, badge, worker = globalThis.navigator?.serviceWorker) {
  let session, peer, retry, serial = 0, failures = 0;
  let mediaController;
  const transfers = new Map();
  const status = route => {
    if (!badge) return;
    if (route === 'Direct' && (!mediaController || mediaController !== worker?.controller)) route = 'Relay';
    badge.hidden = !route;
    badge.dataset.route = route;
    badge.textContent = route ? 'Media · ' + route : '';
    badge.title = 'Covers, song previews and music. Room controls use the server.';
  };
  function signal(type, fields = {}) {
    return send({type: 'p2p.' + type, purpose: 'media', attempt: peer.attempt, ...fields});
  }
  function finish(id, type) {
    const port = transfers.get(id);
    if (!port) return;
    transfers.delete(id);
    if (type) port.postMessage({type});
    port.close();
  }
  function reset(closing) {
    clearTimeout(retry);
    if (peer) {
      clearTimeout(peer.timer);
      if (closing || peer.dc?.readyState === 'open') signal('close');
      const old = peer;
      peer = null;
      old.pc.close();
      old.ready(false);
    }
    for (const id of transfers.keys()) finish(id, closing ? 'abort' : 'fallback');
  }
  function close() {
    reset(true);
    session = null;
    status('');
  }
  function failed(current) {
    if (peer !== current) return;
    reset(false);
    status('Relay');
    retry = setTimeout(connect, Math.min(60000, 3000 * 2 ** Math.min(failures++, 5)));
  }
  async function connect() {
    if (!session?.enabled || peer || !worker?.controller || !globalThis.RTCPeerConnection) return;
    let pc;
    try {
      // Only STUN is needed. A TURN hop would make a "Direct" badge misleading.
      const iceServers = session.iceServers.flatMap(server => {
        const urls = [].concat(server.urls || []).filter(url => /^stuns?:/i.test(url));
        return urls.length ? [{urls}] : [];
      });
      pc = new RTCPeerConnection({iceServers});
    } catch { return; }
    const current = peer = {pc, attempt: ++serial, pending: []};
    current.open = new Promise(resolve => { current.ready = resolve; });
    current.timer = setTimeout(() => failed(current), 6000);
    try {
      const dc = current.dc = pc.createDataChannel('usce-media-v1', {ordered:true});
      pc.onicecandidate = ({candidate}) => {
        if (peer === current && candidate) signal('ice', {candidate: candidate.toJSON()});
      };
      pc.onconnectionstatechange = () => {
        if (['failed','closed','disconnected'].includes(pc.connectionState)) failed(current);
      };
      dc.onerror = dc.onclose = () => failed(current);
      dc.onopen = () => {
        if (peer !== current) return;
        clearTimeout(current.timer);
        failures = 0;
        current.ready(true);
        status('Direct');
      };
      dc.onmessage = ({data}) => {
        if (peer !== current) return;
        try {
          const message = JSON.parse(data);
          const id = message.requestId;
          const port = transfers.get(id);
          if (!port) return;
          switch (message.type) {
            case 'song.preview.meta': port.postMessage(message); break;
            case 'song.preview.chunk': {
              const bytes = Uint8Array.from(atob(message.data), c => c.charCodeAt(0));
              port.postMessage({type:'chunk', bytes}, [bytes.buffer]);
              if (badge?.dataset.route !== 'Direct') status('Direct');
              break;
            }
            case 'song.preview.error': status('Relay'); finish(id, 'fallback'); break;
            case 'song.preview.end': finish(id, 'end'); break;
          }
        } catch { failed(current); }
      };
      await pc.setLocalDescription(await pc.createOffer());
      if (peer === current) signal('offer', {description: pc.localDescription.toJSON()});
    } catch { failed(current); }
  }
  async function receive(message) {
    const current = peer;
    if (!current || message.attempt !== current.attempt || message.roomId !== session.roomId) return;
    const {pc, pending} = current;
    try {
      if (message.type === 'p2p.answer') {
        await pc.setRemoteDescription(message.description);
        for (const ice of pending.splice(0)) await pc.addIceCandidate(ice);
      } else if (message.type === 'p2p.ice') {
        if (!pc.remoteDescription) pending.push(message.candidate);
        else await pc.addIceCandidate(message.candidate);
      } else if (['p2p.close','p2p.error'].includes(message.type)) failed(current);
    } catch { failed(current); }
  }
  function checkController() {
    mediaController = null;
    if (session) status('Relay');
    worker?.controller?.postMessage({type:'peer.media.probe'});
    connect();
  }
  worker?.addEventListener('controllerchange', checkController);
  worker?.addEventListener('message', event => {
    const {data, ports} = event;
    if (event.source !== worker.controller) return;
    if (data?.type === 'peer.media.ready') {
      mediaController = event.source;
      if (peer?.dc?.readyState === 'open') status('Direct');
      return;
    }
    if (data?.type !== 'peer.media' || !ports[0]) return;
    mediaController = event.source;
    request(data, ports[0]);
  });
  async function request(data, port) {
    const current = peer;
    if (!session || data.roomId !== session.roomId) {
      port.postMessage({type:'abort'});
      port.close();
      return;
    }
    if (!current || transfers.size >= 4) {
      status('Relay');
      port.postMessage({type:'fallback'});
      port.close();
      return;
    }
    const id = 'web' + (++serial);
    transfers.set(id, port);
    const write = (type, fields = {}) => {
      if (peer !== current || !transfers.has(id)) return;
      try { current.dc.send(JSON.stringify({...fields, type:'song.preview.' + type, requestId:id})); }
      catch { failed(current); }
    };
    port.onmessage = ({data}) => {
      if (data.type === 'credit') write('credit', {bytes:data.bytes});
      else {
        if (data.type !== 'complete' && current.dc?.readyState === 'open') write('cancel');
        if (data.type === 'fallback') status('Relay');
        finish(id);
      }
    };
    if (!await current.open || !transfers.has(id)) return;
    write('request', {...data.request, creditEnabled:true});
    write('credit', {bytes:131072});
  }

  // Catalog pages use the same flow control without passing through HTTP.
  // Leave controller commands, votes and other state changes to the relay.
  async function page(args, signal) {
    const {port1, port2} = new MessageChannel();
    const room = session;
    return new Promise((resolve, reject) => {
      const chunks = [];
      let received = 0, expected;
      function finish(result) {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        port1.postMessage({type:result ? 'complete' : 'cancel'});
        port1.close();
        if (signal?.aborted || room !== session) reject(new DOMException('Session ended','AbortError'));
        else resolve(result);
      }
      const abort = () => finish(null);
      const timer = setTimeout(abort, 5000);
      if (signal?.aborted) return abort();
      signal?.addEventListener('abort', abort, {once:true});
      port1.onmessage = ({data}) => {
        if (data.type === 'song.preview.meta' && data.contentType === 'application/json' &&
            data.contentLength > 0 && data.contentLength <= 4 * 1024 * 1024) {
          expected = data.contentLength;
        } else if (data.type === 'chunk' && expected && received + data.bytes.length <= expected) {
          received += data.bytes.length;
          chunks.push(data.bytes);
          port1.postMessage({type:'credit', bytes:data.bytes.length});
        } else if (data.type === 'end' && received === expected) {
          new Blob(chunks).text().then(text => JSON.parse(text)).then(finish, abort);
        } else abort();
      };
      request({roomId:room.roomId, request:{...args, purpose:'song-list'}}, port2);
    });
  }
  return {
    close, receive,
    withCatalog(api) {
      return {...api, async request(command, args, options) {
        if (command === 'song.list' && peer) {
          const data = await page(args, options?.signal);
          if (data) return {accepted:!data.error, reason:data.error, data};
        }
        return api.request(command, args, options);
      }};
    },
    join(message) {
      close();
      session = {roomId:message.roomId, enabled:message.p2p?.peerMediaV1 === true,
        iceServers:message.p2p?.iceServers || []};
      failures = 0;
      checkController();
    }
  };
}
