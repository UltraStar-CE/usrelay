import {maxPartyParticipants} from './party-formation.mjs';

const allowedFields = ['artist', 'title'];
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);

export class PartyQuiz {
  constructor(clock = () => performance.now()) {
    this.clock = clock;
    this.previous = new Set();
  }

  get sealed() { return this.phase === 'open' || this.phase === 'closed'; }

  interrupt() {
    if (!this.phase) return;
    this.interrupted = true;
    this.phase = 'closed';
    this.answer = undefined;
  }

  state(message) {
    const {quizId, phase} = message;
    if (!validId(quizId) || !['open', 'closed', 'reveal', 'clear'].includes(phase)) return false;
    if (this.interrupted && phase !== 'clear') return false;
    if (phase === 'open') {
      if (this.phase && (this.phase !== 'open' || this.id !== quizId)) return false;
      const fields = Array.isArray(message.fields) ? [...new Set(message.fields)] : [];
      const ids = message.eligiblePlayerIds;
      if (!fields.length || fields.some(field => !allowedFields.includes(field)) ||
          !Array.isArray(ids) || ids.length > maxPartyParticipants || !ids.every(validId) ||
          !Number.isInteger(message.remainingMs) || message.remainingMs < 1 || message.remainingMs > 60000) return false;
      if (!this.phase) {
        if (this.previous.has(quizId) || this.previous.size >= 1024) return false;
        this.previous.add(quizId);
        this.id = quizId;
        this.fields = fields;
        this.eligible = new Set(ids);
        this.entries = new Map();
        this.locked = new Map();
        this.deadline = this.clock() + message.remainingMs;
        this.started = this.deadline - 60000;
      } else {
        this.deadline = Math.min(this.deadline, this.clock() + message.remainingMs);
      }
    } else {
      if (this.id !== quizId) return false;
      if (phase === 'clear' && !this.phase) return this.previous.has(quizId);
      if (!this.phase) return false;
      if (phase === this.phase) return true;
      if (phase === 'clear') {
        this.phase = undefined;
        this.interrupted = false;
        this.entries.clear();
        this.locked.clear();
        this.answer = undefined;
        return true;
      }
      if (phase === 'closed' && this.phase !== 'open') return false;
      if (phase === 'reveal') {
        if (this.phase !== 'closed' && (this.phase !== 'open' || this.clock() < this.deadline)) return false;
        this.answer = Object.fromEntries(allowedFields.filter(field =>
          typeof message.answer?.[field] === 'string').map(field => [field, message.answer[field].slice(0,240)]));
      }
    }
    this.phase = phase;
    return true;
  }

  view(playerId) {
    if (!this.phase) return {type:'party.quiz.state', quizId:this.id, phase:'clear'};
    const remainingMs = this.phase === 'open' ? Math.max(0, Math.ceil(this.deadline - this.clock())) : 0;
    return {type:'party.quiz.state', quizId:this.id,
      phase:this.phase === 'open' && !remainingMs ? 'closed' : this.phase,
      fields:this.fields, eligible:this.eligible.has(playerId), remainingMs,
      lockedFields:[...(this.locked.get(playerId) || [])],
      ...(this.phase === 'reveal' ? {answer:this.answer} : {})};
  }

  guess(playerId, message) {
    const {quizId, requestId} = message;
    const received = this.clock();
    if (quizId !== this.id || !validId(requestId) || !this.eligible?.has(playerId) ||
        this.phase !== 'open' || received >= this.deadline) return null;
    const entries = this.entries.get(playerId) || new Map();
    if (entries.has(requestId) || entries.size >= 64) return null;
    const fields = {};
    for (const field of this.fields) {
      const value = message.fields?.[field];
      if (typeof value === 'string' && value.trim() && value.length <= 120 &&
          !this.locked.get(playerId)?.has(field)) fields[field] = value.trim();
    }
    if (!Object.keys(fields).length) return null;
    entries.set(requestId, Object.keys(fields));
    this.entries.set(playerId, entries);
    return {type:'party.quiz.guess', quizId, requestId, playerId, fields,
      elapsedMs:Math.floor(received - this.started)};
  }

  result(message) {
    const {quizId, requestId, targetPlayerId} = message;
    const entry = this.entries?.get(targetPlayerId)?.get(requestId);
    if (this.interrupted || !this.sealed || quizId !== this.id || !entry || !Array.isArray(message.lockedFields)) return null;
    const locked = this.locked.get(targetPlayerId) || new Set();
    if (message.lockedFields.some(field => !entry.includes(field) && !locked.has(field))) return null;
    for (const field of message.lockedFields) locked.add(field);
    this.locked.set(targetPlayerId, locked);
    this.entries.get(targetPlayerId).set(requestId, null);
    return {type:'party.quiz.result', quizId, requestId, lockedFields:[...locked]};
  }
}
