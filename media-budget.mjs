// Charge the larger, base64-encoded host leg. Leave the rest of the 100 Mbit/s
// full-duplex link for microphones, control, envelopes and non-media traffic.
const limits = {
  total: [48, 12],
  'song-preview': [12, 4],
  'song-cover': [4, 1]
};
const chunk = 32768;
function buckets(index, now) {
  return Object.fromEntries(Object.entries(limits).map(([name, rates]) => {
    const rate = rates[index] * 125; // bytes/ms
    const capacity = Math.max(45000, rate * 100);
    return [name, {rate, capacity, available: capacity, at: now}];
  }));
}

export class MediaBudget {
  constructor(clock = () => performance.now()) {
    this.clock = clock;
    this.global = buckets(0, clock());
    this.rooms = new WeakMap();
    this.active = new Set();
    this.rejected = 0;
    this.inBytes = 0;
    this.outBytes = 0;
    this.samples = [];
  }

  admit(request) {
    const room = [...this.active].filter(r => r.room === request.room);
    // Keep two of the four native transfer slots free for paired music.
    const music = request.purpose === 'game-audio';
    if (room.length >= 4 || this.active.size >= 64 ||
        (!music && (room.filter(r => r.purpose !== 'game-audio').length >= 2 ||
          [...this.active].filter(r => r.purpose !== 'game-audio').length >= 32))) {
      this.rejected++;
      return false;
    }
    this.active.add(request);
    return true;
  }

  charge(request, bytes) {
    const now = this.clock();
    if (!this.rooms.has(request.room)) this.rooms.set(request.room, buckets(1, now));
    const budgets = [this.global, this.rooms.get(request.room)];
    const targets = budgets.flatMap(b => b[request.purpose] ? [b.total, b[request.purpose]] : [b.total]);
    for (const b of targets) {
      b.available = Math.min(b.capacity, b.available + (now - b.at) * b.rate);
      b.at = now;
    }
    if (targets.some(b => b.available < bytes)) return false;
    for (const b of targets) b.available -= bytes;
    return true;
  }

  tick() {
    // At most four chunks outstanding per stream. Rotate after a grant to
    // prevent the first stream in a busy room taking every refill.
    for (const r of [...this.active]) {
      if (!r.creditEnabled) {
        if (!r.blocked && r.queue.length) r.flush();
        continue;
      }
      if (!r.started || r.hostEnded || r.blocked || r.queuedBytes ||
          r.res.destroyed || r.outstanding >= 4 * chunk || r.remaining <= r.outstanding) continue;
      const bytes = Math.min(chunk, r.remaining - r.outstanding);
      if (!this.charge(r, 4 * Math.ceil(bytes / 3))) continue;
      r.outstanding += bytes;
      this.active.delete(r);
      this.active.add(r);
      r.grant(bytes);
    }
    const now = this.clock();
    if (!this.samples.length || now - this.samples.at(-1).time >= 250) {
      this.samples.push({time: now, input: this.inBytes, output: this.outBytes});
      if (this.samples.length > 21) this.samples.shift();
    }
  }

  receive(request, encodedBytes, bytes) {
    this.inBytes += encodedBytes;
    if (request.creditEnabled) {
      if (bytes > request.outstanding || bytes > request.remaining) return false;
      request.outstanding -= bytes;
      request.remaining -= bytes;
      return true;
    }
    // Older hosts are paced when draining the bounded HTTP queue.
    return true;
  }

  stats() {
    const first = this.samples[0];
    const elapsed = first ? Math.max(this.clock() - first.time, 1) : 1;
    return {
      limitsMbps: limits,
      active: this.active.size,
      rejected: this.rejected,
      hostBase64Bytes: this.inBytes,
      httpMediaBytes: this.outBytes,
      hostBase64Mbps: first ? (this.inBytes - first.input) * .008 / elapsed : 0,
      httpMediaMbps: first ? (this.outBytes - first.output) * .008 / elapsed : 0
    };
  }
}
