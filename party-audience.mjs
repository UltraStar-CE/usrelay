const kinds = new Set(['vote', 'tap', 'reaction', 'challenge']);
const reactions = new Set(['heart', 'thumb', 'clap']);

// The game chooses the targets and owns the round. The relay owns the phone
// window, per-connection authority, and aggregates sent to the game.
export class PartyAudience {
  constructor(now = Date.now) {
    this.now = now;
  }

  open(message, spectators) {
    const {id, kind, targets, durationMs} = message;
    if (typeof id !== 'string' || !id || id.length > 100 ||
        !kinds.has(kind) || !Number.isInteger(durationMs) ||
        durationMs < 1 || durationMs > 600000 ||
        !Array.isArray(targets) || !targets.length || targets.length > 24 ||
        targets.some(label => typeof label !== 'string' || !label || label.length > 120)) return false;
    if (id === this.id) return false;
    Object.assign(this, {id, kind, targets, end:this.now() + durationMs, spectators:new Set(spectators),
      counts:targets.map(() => 0), last:new Map(), requests:new Map(), burst:{}});
    return true;
  }

  remaining() { return Math.max(0, this.end - this.now()); }

  view(playerId) {
    return {type:'party.audience.state', id:this.id, kind:this.kind, targets:this.targets,
      remainingMs:this.remaining(), eligible:this.spectators.has(playerId),
      voted:['vote', 'challenge'].includes(this.kind) && this.last.has(playerId)};
  }

  act(playerId, {id, target, sequence, reaction}) {
    if (id !== this.id || !this.remaining() || !this.spectators.has(playerId) ||
        !Number.isSafeInteger(sequence) || sequence <= (this.requests.get(playerId) || 0) ||
        !Number.isInteger(target) || target < 0 || target >= this.targets.length ||
        (this.kind === 'reaction' && !reactions.has(reaction))) return false;
    this.requests.set(playerId, sequence);
    const last = this.last.get(playerId);
    const single = ['vote', 'challenge'].includes(this.kind);
    if (last !== undefined && (single || this.now() - last < (this.kind === 'tap' ? 160 : 550))) return false;
    this.last.set(playerId, this.now());
    this.counts[target]++;
    if (this.kind === 'reaction') this.burst[reaction] = (this.burst[reaction] || 0) + 1;
    return true;
  }

  result(closed = false) {
    const burst = this.burst;
    this.burst = {};
    return {type:'party.audience.result', id:this.id, kind:this.kind, counts:[...this.counts], burst, closed};
  }
}
