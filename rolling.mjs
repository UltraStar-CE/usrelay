// The listener stays up during releases. Each immutable directory gets its own
// module graph, room tables, media requests and heartbeat loop.
import http from 'node:http';
import fs from 'node:fs';
import {pathToFileURL, fileURLToPath} from 'node:url';
import path from 'node:path';

export function createPool() {
  const live = new Set();
  let current;
  const pool = {
    joinAttempts: new Map(),
    byCode(code) { return [...live].find(g => g.roomsByCode.has(code)); },
    byId(id) { return [...live].find(g => g.roomsById.has(id)); },
    count() { return [...live].reduce((n,g) => n + g.roomsById.size, 0); },
    occupied() {
      let count = 0;
      for (const generation of live) {
        for (const room of generation.roomsById.values()) {
          // Disconnected companions retain their seat during the resume window.
          if (room.players.size) count++;
        }
      }
      return count;
    },
    status() { return {release:current.release, draining:live.size - 1, occupiedRooms:pool.occupied()}; },
    owner(kind, message) {
      if (kind === 'host' && message.type === 'host.hello' && message.roomId) {
        const owner = pool.byId(message.roomId);
        if (owner && owner.roomsById.get(message.roomId).hostToken === message.hostToken) return owner;
      }
      if (kind === 'client' && message.type === 'client.join') {
        return pool.byCode(current.sanitizeCode(message.displayCode)) || current;
      }
      return current;
    },
    retire(g) {
      if (g && g !== current && !g.roomsById.size && live.delete(g)) g.stop();
    },
    async activate(root, release) {
      if (!/^[a-f0-9]{40}$/.test(release)) throw Error('Expected an immutable git revision');
      const file = path.join(root, 'releases', release, 'server.js');
      const {generation: next} = await import(pathToFileURL(file));
      if (!next?.server || !next.host || !next.client || !next.disconnect || !next.sanitizeCode ||
          !next.roomsByCode || !next.roomsById || !next.stop) throw Error('Incompatible relay');
      next.release = release;
      next.start(pool);
      const old = current;
      current = next;
      live.add(next);
      pool.retire(old);
    },
    request(req, res) {
      let url;
      try { url = new URL(req.url, 'http://localhost'); }
      catch { res.writeHead(400).end(); return; }
      const code = url.pathname.length === 5 ? url.pathname.slice(1) : url.searchParams.get('room');
      const owner = url.pathname === '/healthz' ? current :
        pool.byId(url.searchParams.get('roomId')) || pool.byCode(current.sanitizeCode(code)) || current;
      owner.server.emit('request', req, res);
    },
    upgrade(...args) { current.server.emit('upgrade', ...args); }
  };
  return pool;
}

export async function serve(root) {
  const pool = createPool();
  const server = http.createServer(pool.request);
  server.on('upgrade', pool.upgrade);
  const load = () => pool.activate(root, fs.readFileSync(path.join(root, 'current'), 'utf8').trim());
  await load();
  let loading = Promise.resolve();
  process.on('SIGHUP', () => {
    loading = loading.then(load).then(() => console.log('relay activated', pool.status()))
      .catch(error => console.error('relay reload failed', error.message));
  });
  // An idle recycle clears the Node module cache when upgrading this listener.
  // Check and exit in the same event-loop turn, so no room can slip in.
  process.on('SIGUSR2', () => {
    if (pool.occupied() === 0) process.exit(0);
    else console.warn('Skipped restart: live or reconnecting rooms');
  });
  server.listen(Number(process.env.USDX_PORT || 8080), process.env.USDX_BIND || '127.0.0.1',
    () => console.log('server.listen', pool.status()));
  return server;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await serve(path.dirname(fileURLToPath(import.meta.url)));
}
