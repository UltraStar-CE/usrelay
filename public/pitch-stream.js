// SPDX-License-Identifier: GPL-2.0-or-later
import {analyzePitch} from './usce-pitch.mjs';

const digest = (samples, base) =>
  samples.reduce((hash, sample) => (Math.imul(hash, base) + (sample & 0xffff)) >>> 0, 0);

export class PitchStream {
  constructor(onPrepared) {
    this.onPrepared = onPrepared;
    this.pcm = new Int16Array(262144);
    this.mask = this.pcm.length - 1;
    this.gates = new Uint8Array(1024);
    this.times = new Float64Array(this.gates.length);
    this.plans = new Map();
    this.gaps = new Set();
    this.end = 0;
    this.stats = {matched:0, different:0, unmatched:0, missed:0, timed:0, fifo:0, prepared:0, revised:0, onTime:0, byLine:0};
  }

  push({packet, captureEpoch, captureEndHostUs, gate}) {
    const header = new DataView(packet);
    if (header.getUint32(0, true) !== 0x31504155) return; // exclude calibration
    const offset = header.getUint32(16, true);
    const sequence = header.getUint32(4, true);
    if (this.epoch !== captureEpoch || this.next !== offset || this.sequence !== sequence) {
      this.end = 0;
      if (this.epoch !== undefined) this.plans.clear();
    }
    this.epoch = captureEpoch;
    this.next = (offset + 480) >>> 0;
    this.sequence = (sequence + 1) >>> 0;
    const packetIndex = (this.end / 480) & (this.gates.length - 1);
    this.gates[packetIndex] = gate;
    for (let i = 0; i < 480; ++i) this.pcm[this.end++ & this.mask] = header.getInt16(20 + i * 2, true);
    this.times[packetIndex] = captureEndHostUs;
    for (const plan of this.plans.values()) {
      if (!plan.result && captureEndHostUs >= plan.targetEndUs) this.prepare(plan);
    }
  }

  gateAt(end, count, timed, missing = 0) {
    // CaptureHistory ignores partial edge packets. The FIFO includes them.
    const start = timed ? Math.ceil((end - count) / 480) : Math.floor((end - count) / 480);
    const stop = timed ? Math.floor(end / 480) : Math.ceil(end / 480);
    let unknown = false, recoverable = false;
    for (let i = start; i < stop; ++i) {
      const gate = (missing & (1 << (stop - 1 - i))) ? 0 : this.gates[i & (this.gates.length - 1)];
      if (gate === 2) return 2;
      unknown ||= gate === 0;
      recoverable ||= gate === 3;
    }
    return unknown ? 0 : recoverable ? 3 : 1;
  }

  samplesAt(end, count) {
    const samples = new Int16Array(count);
    for (let i = 0; i < count; ++i) samples[i] = this.pcm[(end - count + i) & this.mask];
    return samples;
  }

  schedule(request) {
    const key = request.requestId ?? request.beat;
    if (!this.plans.has(key) && this.plans.size >= 64) this.plans.delete(this.plans.keys().next().value);
    const plan = {...request, timed:true};
    this.plans.set(key, plan);
    this.prepare(plan);
  }

  prepare(plan) {
    plan.result = this.analyze(plan);
    if (plan.result) this.onPrepared?.({type:'audio.pitch.prepared', targetEndUs:plan.targetEndUs,
      requestId:plan.requestId, beat:plan.beat, captureEpoch:this.epoch, ...plan.result});
  }

  // Match CaptureHistory::read using the stamps actually sent with UAP1.
  // Never look at the reference samples, pitch or checksum to choose a window.
  timedEnd(target, snapped) {
    const first = Math.max(0, Math.ceil((this.end - this.pcm.length) / 480));
    const time = i => this.times[i & (this.times.length - 1)];
    for (let i = this.end / 480 - 1; i >= first; --i) {
      const delta = time(i) - target;
      if (snapped) {
        // The game accepted the preceding packet before the next arrived.
        if (delta <= 0 && delta >= -7000) return (i + 1) * 480;
      } else if (i > first && delta >= 0 && delta < 20000) {
        const step = time(i) - time(i - 1);
        if (step >= 4000 && step <= 20000 && delta < step)
          return (i + 1) * 480 - Math.floor((delta * 480 + Math.floor(step / 2)) / step);
      }
    }
  }

  analyze(request) {
    const {count, timed, targetEndUs, snapped, endSample, threshold, measureBoost, missingPackets = 0} = request;
    if (!this.end || (request.captureEpoch !== undefined && request.captureEpoch !== this.epoch)) return;
    // FIFO has no capture-time target. Use the actual host read cursor, even
    // if several more packets were captured while the request was in flight.
    if (!timed && endSample === undefined) return;
    const end = timed ? this.timedEnd(targetEndUs, snapped) : this.end - ((this.next - endSample) >>> 0);
    if (!(end >= count && end <= this.end && end - count >= this.end - this.pcm.length)) return;
    const samples = this.samplesAt(end, count);
    if (missingPackets) {
      for (let i = 0; i < 9; ++i) {
        if (missingPackets & (1 << i))
          samples.fill(0, Math.max(0, count - (i+1)*480), Math.max(0, count - i*480));
      }
    }
    const gate = this.gateAt(end, count, timed, missingPackets);
    const decision = analyzePitch(samples, gate, threshold, measureBoost);
    if (request.beat < -128) {
      // Meter windows also serve unassigned backing singers. Choir uses
      // the ungated pitch, gated by the game's RMS threshold instead.
      decision.rms = Math.round(Math.sqrt(samples.reduce((sum, s) => sum + s*s, 0) / count));
      decision.choirTone = decision.rms < 96 ? -1 :
        (decision.valid ? decision.toneAbs : analyzePitch(samples, 2, threshold, false).toneAbs) % 12;
    }
    return {endSample:(this.next - (this.end - end)) >>> 0, gate,
      hash:digest(samples, 31), tail:digest(samples, 65599),
      ...decision};
  }

  compare(game) {
    const {seq, count, beat} = game;
    if (![2048,4096].includes(count) || !Number.isSafeInteger(seq) || seq < 1) return;
    // Relay retries may be overtaken by a direct result or arrive twice.
    if (seq <= this.lastSeq) {
      if (!this.gaps.delete(seq)) return;
      --this.stats.missed;
    } else {
      if (this.lastSeq && seq > this.lastSeq + 1) {
        this.stats.missed += seq - this.lastSeq - 1;
        for (let i = Math.max(this.lastSeq + 1, seq - 64); i < seq; ++i) this.gaps.add(i);
        while (this.gaps.size > 64) this.gaps.delete(this.gaps.values().next().value);
      }
      this.lastSeq = seq;
    }
    if (game.preparedMatch) {
      ++this.stats.byLine;
      if (game.replyWaitMs === undefined) ++this.stats.onTime;
    }
    let plan;
    for (const candidate of this.plans.values()) {
      if (candidate.beat !== beat) continue;
      if (candidate.targetEndUs === game.targetEndUs && candidate.count === count &&
          !!candidate.snapped === !!game.snapped && candidate.threshold === game.threshold &&
          candidate.measureBoost === game.measureBoost) {
        plan = candidate;
        break;
      }
      if (candidate.requestId === undefined) plan = candidate;
    }
    if (plan) this.plans.delete(plan.requestId ?? beat);
    let phone;
    if (plan?.result && game.timed && game.captureEpoch === this.epoch) {
      // Playback drift, seeks, short-window recovery and loss may change the
      // request. Re-evaluate the final time against retained mic samples.
      const end = this.timedEnd(game.targetEndUs, game.snapped);
      if (end !== undefined && plan.result.endSample === ((this.next - (this.end - end)) >>> 0) &&
          plan.count === count && plan.threshold === game.threshold && plan.measureBoost === game.measureBoost) {
        ++this.stats.prepared;
        phone = plan.result;
      } else ++this.stats.revised;
    }
    phone ??= this.analyze(game);
    if (!phone || game.endSample === undefined || !game.captureEpoch) {
      ++this.stats.unmatched;
      return this.stats;
    }
    if (game.timed) ++this.stats.timed;
    else ++this.stats.fifo;
    const fields = Object.keys(phone).filter(key => phone[key] !== game[key]);
    if (fields.length) {
      ++this.stats.different;
      this.stats.firstDifference ??= {beat, count, fields,
        game:fields.map(key => game[key]), phone:fields.map(key => phone[key])};
    } else ++this.stats.matched;
    return this.stats;
  }
}
