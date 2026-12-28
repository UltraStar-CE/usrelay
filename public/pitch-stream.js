// SPDX-License-Identifier: GPL-2.0-or-later
import {analyzePitch} from './usce-pitch.mjs';

// Match a game-selected window at any sample offset, including short notes
// and shifted retries. Prefix hashes avoid re-hashing 4096 samples per offset.
const power = (base, n) => {
  let value = 1;
  for (let i = 0; i < n; ++i) value = Math.imul(value, base);
  return value;
};

export class PitchStream {
  constructor(debug) {
    this.debug = debug;
    const capacity = debug ? 262144 : 8192;
    this.mask = capacity - 1;
    this.pcm = new Int16Array(capacity);
    this.gates = new Uint8Array(debug ? 1024 : 32);
    if (debug) {
      this.hash = new Uint32Array(capacity);
      this.tail = new Uint32Array(capacity);
    }
    this.end = 0;
    this.stats = {matched:0, different:0, unmatched:0, missed:0};
  }

  push({packet, captureEpoch, clientEndMs, gate}) {
    const header = new DataView(packet);
    if (header.getUint32(0, true) !== 0x31504155) return; // exclude calibration
    const offset = header.getUint32(16, true);
    if (this.epoch !== captureEpoch || this.next !== offset) {
      this.end = 0;
      if (this.debug) this.hash[0] = this.tail[0] = 0;
    }
    this.epoch = captureEpoch;
    this.next = (offset + 480) >>> 0;
    this.gates[(this.end / 480) & (this.gates.length - 1)] = gate;
    for (let i = 0; i < 480; ++i) {
      const sample = header.getInt16(20 + i * 2, true);
      const index = this.end++ & this.mask;
      this.pcm[index] = sample;
      if (this.debug) {
        this.hash[this.end & this.mask] = Math.imul(this.hash[index], 31) + (sample & 0xffff);
        this.tail[this.end & this.mask] = Math.imul(this.tail[index], 65599) + (sample & 0xffff);
      }
    }
    if (this.debug || this.end < 4096) return;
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

  gateAt(end, count, timed) {
    // CaptureHistory ignores partial edge packets. The FIFO includes them.
    const start = timed ? Math.ceil((end - count) / 480) : Math.floor((end - count) / 480);
    const stop = timed ? Math.floor(end / 480) : Math.ceil(end / 480);
    let unknown = false, recoverable = false;
    for (let i = start; i < stop; ++i) {
      const gate = this.gates[i & (this.gates.length - 1)];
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

  compare(game) {
    const {seq, count, beat, threshold, measureBoost} = game;
    if (!this.debug || ![2048,4096].includes(count) || seq <= this.lastSeq) return;
    if (this.lastSeq) this.stats.missed += seq - this.lastSeq - 1;
    this.lastSeq = seq;
    const a = power(31, count), b = power(65599, count);
    const first = Math.max(0, this.end - this.mask) + count;
    let found, decision;
    for (let end = this.end; end >= first; --end) {
      const from = (end - count) & this.mask, to = end & this.mask;
      if (((this.hash[to] - Math.imul(this.hash[from], a)) >>> 0) !== game.hash ||
          ((this.tail[to] - Math.imul(this.tail[from], b)) >>> 0) !== game.tail) continue;
      // Silence and other repeated samples can have multiple valid offsets.
      found = end;
      decision = this.gateAt(end, count, game.timed);
      if (decision === game.gate) break;
    }
    if (!found) {
      ++this.stats.unmatched;
      return this.stats;
    }
    const samples = this.samplesAt(found, count);
    const phone = {gate:decision, ...analyzePitch(samples, decision, threshold, measureBoost)};
    const fields = Object.keys(phone).filter(key => phone[key] !== game[key]);
    if (fields.length) {
      ++this.stats.different;
      this.stats.firstDifference ??= {beat, count, fields,
        game:fields.map(key => game[key]), phone:fields.map(key => phone[key])};
    } else ++this.stats.matched;
    return this.stats;
  }
}
