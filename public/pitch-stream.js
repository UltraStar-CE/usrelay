// SPDX-License-Identifier: GPL-2.0-or-later
import {analyzePitch} from './usce-pitch.mjs';

const digest = (samples, base) =>
  samples.reduce((hash, sample) => (Math.imul(hash, base) + (sample & 0xffff)) >>> 0, 0);

export class PitchStream {
  constructor(debug, onPrepared) {
    this.onPrepared = onPrepared;
    this.debug = debug;
    const capacity = debug ? 262144 : 8192;
    this.mask = capacity - 1;
    this.pcm = new Int16Array(capacity);
    this.gates = new Uint8Array(debug ? 1024 : 32);
    if (debug) {
      this.times = new Float64Array(this.gates.length);
      this.plans = new Map();
    }
    this.end = 0;
    this.stats = {matched:0, different:0, unmatched:0, missed:0, timed:0, fifo:0, prepared:0, revised:0, onTime:0, byLine:0};
  }

  push({packet, captureEpoch, captureEndHostUs, clientEndMs, gate}) {
    const header = new DataView(packet);
    if (header.getUint32(0, true) !== 0x31504155) return; // exclude calibration
    const offset = header.getUint32(16, true);
    const sequence = header.getUint32(4, true);
    if (this.epoch !== captureEpoch || this.next !== offset || this.sequence !== sequence) {
      this.end = 0;
      if (this.debug && this.epoch !== undefined) this.plans.clear();
    }
    this.epoch = captureEpoch;
    this.next = (offset + 480) >>> 0;
    this.sequence = (sequence + 1) >>> 0;
    const packetIndex = (this.end / 480) & (this.gates.length - 1);
    this.gates[packetIndex] = gate;
    for (let i = 0; i < 480; ++i) this.pcm[this.end++ & this.mask] = header.getInt16(20 + i * 2, true);
    if (this.debug) {
      this.times[packetIndex] = captureEndHostUs;
      for (const plan of this.plans.values()) {
        if (!plan.result && captureEndHostUs >= plan.targetEndUs) this.prepare(plan);
      }
      return;
    }
    if (this.end < 4096) return;
    // Older hosts have no beat-window requests. Timestamp the centre of each
    // complete 48 kHz window on the capture clock, independent of worker lag.
    const samples = this.samplesAt(this.end, 4096);
    // Send both decisions for the same centre. Only the game knows which
    // chart fragment and playback tempo will be scored here.
    const cents = (window, end) => {
      const gate = this.gateAt(end, window.length, true);
      const result = analyzePitch(window, gate, 0, false);
      return result.valid ? 3600 + result.toneAbs * 100 : 0;
    };
    const f0Cents = cents(samples, this.end);
    const shortCents = cents(samples.subarray(1024, 3072), this.end - 1024);
    let energy = 0;
    for (const sample of samples) energy += sample * sample;
    return {clientAudioUs: Math.round(clientEndMs * 1000 - 2048 * 1e6 / 48000),
      durUs:10000, voiced:f0Cents > 0, f0Cents, shortCents,
      rmsDb:energy ? 10 * Math.log10(energy / (4096 * 32768 ** 2)) : -120};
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
    if (!this.debug) return;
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
    return {endSample:(this.next - (this.end - end)) >>> 0, gate,
      hash:digest(samples, 31), tail:digest(samples, 65599),
      ...analyzePitch(samples, gate, threshold, measureBoost)};
  }

  compare(game) {
    const {seq, count, beat} = game;
    if (!this.debug || ![2048,4096].includes(count) || seq <= this.lastSeq) return;
    if (this.lastSeq) this.stats.missed += seq - this.lastSeq - 1;
    this.lastSeq = seq;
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
