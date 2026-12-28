const kinds = new Set(['vote', 'tap', 'reaction', 'challenge', 'cheer']);
const reactions = new Set(['heart', 'thumb', 'clap']);
const cheerSupportMs = 4000;
const reactionCapacity = 5;
const reactionRefillMs = 125;
export const hasReactionControls = kind => kind === 'reaction' || kind === 'cheer';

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
        durationMs < 1 || durationMs > (kind === 'cheer' ? 86400000 : 600000) ||
        !Array.isArray(targets) || !targets.length || targets.length > 24 ||
        targets.some(label => typeof label !== 'string' || !label || label.length > 120)) return false;
    if (id === this.id) return false;
    Object.assign(this, {id, kind, targets, end:this.now() + durationMs, spectators:new Set(spectators),
      counts:targets.map(() => 0), last:new Map(), requests:new Map(), burst:{}});
    this.medals = kind === 'vote' && message.medals === true ? new Map() : null;
    this.supporters = kind === 'cheer' ? new Map() : null;
    this.reactionLimits = kind === 'reaction' ? new Map() : null;
    this.targetBursts = hasReactionControls(kind) ? targets.map(() => new Map()) : null;
    return true;
  }

  remaining() { return Math.max(0, this.end - this.now()); }

  medalCount() { return this.targets.length === 2 ? 1 : Math.min(3,this.targets.length); }

  allVotesIn() {
    if (this.kind !== 'vote' || !this.spectators.size) return false;
    if (!this.medals) return this.last.size === this.spectators.size;
    return this.medals.size === this.spectators.size &&
      [...this.medals.values()].every(picks => picks.length === this.medalCount());
  }

  view(playerId) {
    return {type:'party.audience.state', id:this.id, kind:this.kind, targets:this.targets,
      remainingMs:this.remaining(), eligible:this.spectators.has(playerId),
      ...(this.suspended && {suspended:true}),
      ...(this.medals && {awards:[...(this.medals.get(playerId) || [])]}),
      voted:this.medals ? this.medals.get(playerId)?.length === this.medalCount() :
        ['vote', 'challenge'].includes(this.kind) && this.last.has(playerId)};
  }

  setReactionEligibility(playerId, eligible) {
    if (!hasReactionControls(this.kind) || this.spectators.has(playerId) === eligible) return false;
    if (eligible) this.spectators.add(playerId);
    else {
      this.spectators.delete(playerId);
      this.supporters?.delete(playerId);
    }
    return true;
  }

  nextCheerExpiry() {
    let next = Infinity;
    for (const {expires} of this.supporters.values()) next = Math.min(next, expires);
    return next;
  }

  act(playerId, {id, target, sequence, reaction}) {
    if (id !== this.id || this.suspended || !this.remaining() || !this.spectators.has(playerId) ||
        !Number.isSafeInteger(sequence) || sequence <= (this.requests.get(playerId) || 0) ||
        !Number.isInteger(target) || target < 0 || target >= this.targets.length ||
        (this.targetBursts && !reactions.has(reaction))) return false;
    this.requests.set(playerId, sequence);
    if (this.medals) {
      const picks = this.medals.get(playerId) || [];
      if (picks.length >= this.medalCount() || picks.includes(target)) return false;
      this.counts[target] += 3 - picks.length;
      picks.push(target);
      this.medals.set(playerId,picks);
      return true;
    }
    const last = this.last.get(playerId);
    const single = ['vote', 'challenge'].includes(this.kind);
    const now = this.now();
    if (this.reactionLimits) {
      const previous = this.reactionLimits.get(playerId);
      const tokens = previous
        ? Math.min(reactionCapacity, previous.tokens + (now - previous.at) / reactionRefillMs)
        : reactionCapacity;
      if (tokens < 1) return false;
      this.reactionLimits.set(playerId, {tokens:tokens - 1, at:now});
    } else if (last !== undefined && (single || now - last < 160)) return false;
    this.last.set(playerId, now);
    if (this.targetBursts) {
      const burst = this.targetBursts[target];
      burst.set(reaction, (burst.get(reaction) || 0) + 1);
    }
    if (this.kind === 'cheer') {
      this.supporters.set(playerId, {target, expires:now + cheerSupportMs});
      return true;
    }
    this.counts[target]++;
    if (this.kind === 'reaction') this.burst[reaction] = (this.burst[reaction] || 0) + 1;
    return true;
  }

  result(closed = false) {
    const bursts = this.targetBursts?.flatMap((burst, target) => {
      const entries = Array.from(burst, ([reaction, count]) => ({target, reaction, count}));
      burst.clear();
      return entries;
    });
    if (this.kind === 'cheer') {
      const now = this.now();
      const counts = this.targets.map(() => 0);
      for (const [playerId, {target, expires}] of this.supporters) {
        if (expires <= now || closed) this.supporters.delete(playerId);
        else counts[target]++;
      }
      return {type:'party.audience.result', id:this.id, kind:this.kind, counts,
        eligibleCount:this.spectators.size, bursts, closed};
    }
    const burst = this.burst;
    this.burst = {};
    const result = {type:'party.audience.result', id:this.id, kind:this.kind, counts:[...this.counts], burst, closed};
    if (this.medals) result.medalMax = 3 * this.medals.size;
    if (bursts) result.bursts = bursts;
    return result;
  }
}
