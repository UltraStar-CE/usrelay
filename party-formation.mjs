import {randomUUID} from 'node:crypto';

export const maxTeamSize = 24;
export const maxTeams = 24;
export const maxPartyParticipants = maxTeamSize * maxTeams;

const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
const limit = (value, upper, lower = 1) => Number.isInteger(value) && value >= lower && value <= upper;
const named = value => typeof value === 'string' && value.trim().length >= 1 &&
  value.trim().length <= 32 && !/[\p{Cc}\p{Cf}]/u.test(value);
const usesPhoneMic = (member, player) => member.phoneMic && player?.companionView === 'full';
const sameName = (left, right) => left.toLocaleLowerCase('en') === right.toLocaleLowerCase('en');

function roundSchema(schema) {
  if (!schema || typeof schema.label !== 'string' || !Array.isArray(schema.options) ||
      schema.options.length === 0 || schema.options.length > 32) return null;
  const options = new Map();
  const paired = new Set();
  for (const option of schema.options) {
    if (!option || !validId(option.key) || typeof option.label !== 'string' || options.has(option.key) ||
        !Array.isArray(option.values) || option.values.length === 0 || option.values.length > 128 ||
        !option.values.every(choice => choice && Number.isSafeInteger(choice.value) && typeof choice.label === 'string') ||
        new Set(option.values.map(choice => choice.value)).size !== option.values.length ||
        !option.values.some(choice => choice.value === option.default)) return null;
    options.set(option.key, {key:option.key, label:option.label, default:option.default,
      values:option.values.map(({value,label}) => ({value,label})), ...(option.maximum && {maximum:option.maximum}),
      ...(validId(option.activity) && {activity:option.activity})});
  }
  for (const option of options.values()) {
    if (option.maximum === undefined) continue;
    const upper = options.get(option.maximum);
    if (!upper || upper === option || paired.has(upper.key) || paired.has(option.key) ||
        option.default > upper.default) return null;
    paired.add(option.key);
    paired.add(upper.key);
  }
  return {label:schema.label, options:[...options.values()]};
}

function setRoundOption(schema, defaults, key, value) {
  const option = schema?.options.find(option => option.key === key);
  if (!option?.values.some(choice => choice.value === value)) return false;
  for (const lower of schema.options) {
    if (!lower.maximum) continue;
    const upper = schema.options.find(option => option.key === lower.maximum);
    let replacement;
    if (key === lower.key && value > defaults[upper.key]) {
      replacement = Math.min(...upper.values.map(choice => choice.value).filter(choice => choice >= value));
      if (!Number.isFinite(replacement)) return false;
      defaults[upper.key] = replacement;
    } else if (key === upper.key && value < defaults[lower.key]) {
      replacement = Math.max(...lower.values.map(choice => choice.value).filter(choice => choice <= value));
      if (!Number.isFinite(replacement)) return false;
      defaults[lower.key] = replacement;
    }
  }
  defaults[key] = value;
  return true;
}

function applyRoundPreferences(schema, defaults, values) {
  if (!schema || !values || typeof values !== 'object' || Array.isArray(values)) return false;
  const entries = Object.entries(values);
  if (entries.length === 0 || entries.length > schema.options.length) return false;
  const updated = {...defaults};
  for (const [key, value] of entries)
    if (!setRoundOption(schema, updated, key, value)) return false;
  // An explicitly supplied field must survive linked-bound adjustments.
  if (entries.some(([key, value]) => updated[key] !== value)) return false;
  Object.assign(defaults, updated);
  return true;
}

export class PartyFormation {
  constructor({lobbyId,minTeams = 2,maxTeams,maxParticipants,maxPlayersPerTeam,formTeamsTogether}) {
    this.id = lobbyId;
    this.minTeams = minTeams;
    this.maxTeams = maxTeams;
    this.maxParticipants = maxParticipants;
    this.maxPlayersPerTeam = maxPlayersPerTeam;
    this.revision = 1;
    this.hostPlayerId = '';
    this.desktopHost = false;
    this.members = new Map();
    this.teams = [];
    this.nextTeam = 1;
    this.status = 'forming';
    this.formTeamsTogether = formTeamsTogether === true;
  }

  static open(message, players = new Map()) {
    const minTeams = message.minTeams === undefined ? 2 : message.minTeams;
    if (!validId(message.lobbyId) || !limit(minTeams,2) || !limit(message.maxTeams,maxTeams,minTeams) ||
        !limit(message.maxParticipants,maxPartyParticipants,minTeams) ||
        !limit(message.maxPlayersPerTeam,maxTeamSize)) return null;
    const formation = new PartyFormation(message);
    if (message.roundSchema !== undefined) {
      formation.roundSchema = roundSchema(message.roundSchema);
      if (!formation.roundSchema) return null;
      formation.roundDefaults = Object.fromEntries(formation.roundSchema.options.map(option => [option.key, option.default]));
    }
    if (message.betweenRounds !== undefined) {
      if (!formation.seed(message.betweenRounds, players)) return null;
    } else if (formation.formTeamsTogether) {
      const count = Math.min(2, formation.maxTeams, formation.maxParticipants);
      for (let i = 0; i < count; i++) formation.addDefaultTeam();
    }
    return formation;
  }

  seed(seed, players) {
    if (!Array.isArray(seed?.teams) || seed.teams.length < this.minTeams || seed.teams.length > this.maxTeams)
      return false;
    const used = new Set();
    this.micOnly = seed.micOnly === true;
    for (const team of seed.teams) {
      if (!validId(team?.id) || typeof team.name !== 'string' || !team.name ||
          this.teams.some(existing => existing.id === team.id) ||
          !Number.isInteger(team.localCount) || team.localCount < 0 || !Array.isArray(team.players) ||
          team.localCount + team.players.length > this.maxPlayersPerTeam) return false;
      this.teams.push({id:team.id,name:team.name,localCount:team.localCount});
      for (const entry of team.players) {
        if (!validId(entry?.playerId) || typeof entry.phoneMic !== 'boolean' || used.has(entry.playerId))
          return false;
        used.add(entry.playerId);
        const player = players.get(entry.playerId);
        if (this.micOnly || (player && player.role !== 'spectator'))
          this.members.set(entry.playerId,{teamId:team.id,phoneMic:entry.phoneMic,spectator:false});
      }
    }
    if (used.size + this.teams.reduce((sum,team) => sum + team.localCount,0) > this.maxParticipants)
      return false;
    this.betweenRounds = true;
    this.allowNewTeams = !this.micOnly && seed.allowNewTeams === true;
    const organizer = players.get(seed.organizer);
    if (organizer?.conn && !organizer.conn.closed) {
      if (!this.members.has(seed.organizer))
        this.members.set(seed.organizer,{teamId:'',phoneMic:false,spectator:true});
      this.hostPlayerId = seed.organizer;
      this.desktopHost = true;
    }
    this.chooseHost(players);
    return true;
  }

  snapshot(players) {
    return {type:'party.formation.state',lobbyId:this.id,revision:this.revision,
      ...(this.betweenRounds && {betweenRounds:true}),
      ...(this.micOnly && {micOnly:true}),
      ...(this.allowNewTeams && {allowNewTeams:true}),
      ...(this.minTeams !== 2 && {minTeams:this.minTeams}),
      ...(this.formTeamsTogether && {formTeamsTogether:true}),
      ...(this.preferenceOwner && this.preferenceOwner === this.hostPlayerId && {offerPreferences:true}),
      ...(this.roundSchema && {roundSchema:this.roundSchema, roundDefaults:{...this.roundDefaults}}),
      hostPlayerId:this.hostPlayerId,status:this.status,maxTeams:this.maxTeams,maxParticipants:this.maxParticipants,
      maxPlayersPerTeam:this.maxPlayersPerTeam,teams:this.teams.map(team => ({...team})),
      participants:[...this.members].map(([playerId,member]) => {
        const player = players.get(playerId);
        return {playerId,name:player?.name || '',connected:Boolean(player?.conn && !player.conn.closed),
          spectator:member.spectator || player?.role === 'spectator',
          teamId:member.teamId,phoneMic:usesPhoneMic(member,player)};
      })};
  }

  chooseHost(players) {
    if (this.hostPlayerId && this.members.has(this.hostPlayerId)) return;
    this.hostPlayerId = [...this.members].find(([id,member]) => !member.spectator &&
      players.get(id)?.role !== 'spectator' && players.get(id)?.conn && !players.get(id).conn.closed)?.[0] || '';
    this.desktopHost = false;
  }

  teamSize(team) {
    let size = team.localCount || 0;
    for (const member of this.members.values()) if (member.teamId === team.id) size++;
    return size;
  }

  addDefaultTeam() {
    let id, name;
    do {
      const number = this.nextTeam++;
      name = 'Team ' + number;
      id = this.betweenRounds ? 'party-' + randomUUID() : 'team-' + number;
    } while (this.teams.some(team => sameName(team.name,name)));
    const team = {id,name,...(this.betweenRounds && {localCount:0})};
    this.teams.push(team);
    return team;
  }

  defaultTeam() {
    let available, smallest = this.maxPlayersPerTeam;
    for (const team of this.teams) {
      const size = this.teamSize(team);
      if (size >= smallest) continue;
      smallest = size;
      available = team;
    }
    if (!available && this.teams.length < this.maxTeams && (!this.betweenRounds || this.allowNewTeams))
      available = this.addDefaultTeam();
    return available;
  }

  transfer(targetId, players) {
    const player = players.get(targetId);
    if (this.status !== 'forming' || !this.members.has(targetId) || !player?.conn || player.conn.closed) return false;
    this.hostPlayerId = targetId;
    this.desktopHost = true;
    this.preferenceOwner = '';
    this.revision++;
    return true;
  }

  remove(playerId, players) {
    if (this.status !== 'forming' || this.micOnly || !this.members.delete(playerId)) return false;
    if (this.preferenceOwner === playerId) this.preferenceOwner = '';
    if (this.hostPlayerId === playerId) this.chooseHost(players);
    this.revision++;
    return true;
  }

  apply(actor, message, players) {
    if (message.lobbyId !== this.id) return {reason:'wrong_lobby'};
    if (this.status !== 'forming') return {reason:'lobby_busy'};
    if (message.revision !== this.revision) return {reason:'stale_roster'};
    const id = actor.playerId;
    let member = this.members.get(id);
    const isHost = this.hostPlayerId === id;
    const action = message.type;
    if (this.micOnly && action !== 'party.formation.ready' &&
        (action !== 'party.formation.team' || message.teamId !== member?.teamId))
      return {reason:'mic_only'};
    if (action === 'party.formation.join') {
      const spectator = message.spectator === true || actor.role === 'spectator' || actor.companionView === 'radio';
      const count = [...this.members.values()].filter(value => !value.spectator).length +
        this.teams.reduce((sum, team) => sum + (team.localCount || 0), 0);
      if (!spectator && (!member || member.spectator) && count >= this.maxParticipants) return {reason:'lobby_full'};
      let teamId = spectator ? '' : member?.teamId || '';
      if (this.formTeamsTogether && !spectator && !teamId) {
        const team = this.defaultTeam();
        if (!team) return {reason:'team_full'};
        teamId = team.id;
      }
      const firstOrganizer = this.formTeamsTogether && !this.betweenRounds && !this.hostPlayerId &&
        !this.hadOrganizer;
      member = {spectator,teamId,
        phoneMic:!spectator && message.phoneMic === true && actor.companionView === 'full'};
      this.members.set(id,member);
      if (spectator && isHost && !this.desktopHost) {
        this.hostPlayerId = '';
        this.preferenceOwner = '';
      }
      this.chooseHost(players);
      if (firstOrganizer && this.hostPlayerId) this.preferenceOwner = this.hostPlayerId;
      if (this.hostPlayerId) this.hadOrganizer = true;
    } else if (action === 'party.formation.team') {
      if (!member || member.spectator || actor.role === 'spectator') return {reason:'spectator'};
      const teamId = message.teamId;
      const target = this.teams.find(team => team.id === teamId);
      if (teamId !== '' && !target) return {reason:'unknown_team'};
      if (target && teamId !== member.teamId && this.teamSize(target) >= this.maxPlayersPerTeam)
        return {reason:'team_full'};
      member.teamId = teamId;
      if (actor.companionView === 'full' && typeof message.phoneMic === 'boolean') member.phoneMic = message.phoneMic;
    } else if (action === 'party.formation.remove') {
      if (!this.betweenRounds || !isHost) return {reason:'organizer_required'};
      const target = players.get(message.targetPlayerId);
      if (target?.conn && !target.conn.closed) return {reason:'player_connected'};
      if (!this.remove(message.targetPlayerId,players)) return {reason:'unknown_player'};
      return {};
    } else if (action === 'party.formation.name') {
      if (this.betweenRounds && (!this.allowNewTeams || message.teamId)) return {reason:'teams_fixed'};
      const createAndJoin = this.formTeamsTogether && !message.teamId && message.join === true;
      if (!createAndJoin && !isHost) return {reason:'organizer_required'};
      if (createAndJoin && (!member || member.spectator || actor.role === 'spectator'))
        return {reason:'spectator'};
      if (!named(message.name)) return {reason:'invalid_name'};
      const name = message.name.trim();
      if (this.teams.some(team => team.id !== message.teamId &&
          sameName(team.name,name))) return {reason:'duplicate_team'};
      if (message.teamId) {
        const team = this.teams.find(team => team.id === message.teamId);
        if (!team) return {reason:'unknown_team'};
        team.name = name;
      } else {
        if (this.teams.length >= this.maxTeams) {
          const occupied = new Set([...this.members.values()].map(member => member.teamId));
          const vacant = this.teams.findIndex(team => !team.localCount && !occupied.has(team.id));
          if (!(this.formTeamsTogether || this.allowNewTeams) || vacant < 0) return {reason:'team_limit'};
          this.teams.splice(vacant,1);
        }
        const id = this.betweenRounds ? 'party-' + randomUUID() : 'team-' + this.nextTeam++;
        this.teams.push({id,name,...(this.betweenRounds && {localCount:0})});
        if (createAndJoin) member.teamId = id;
      }
    } else if (action === 'party.formation.option') {
      if (!isHost) return {reason:'organizer_required'};
      const updated = message.values === undefined
        ? setRoundOption(this.roundSchema, this.roundDefaults, message.key, message.value)
        : !this.betweenRounds && applyRoundPreferences(this.roundSchema, this.roundDefaults, message.values);
      if (!updated) return {reason:'invalid_round_options'};
      this.preferenceOwner = '';
    } else if (action === 'party.formation.ready') {
      if (!isHost) return {reason:'organizer_required'};
      for (const [playerId, member] of this.members) {
        if (!member.spectator && !member.teamId && players.get(playerId)?.role !== 'spectator')
          return {reason:'choose_teams'};
      }
      const teams = this.teams.map(team => ({
        id:team.id,
        name:team.name,
        ...(this.betweenRounds && {localCount:team.localCount}),
        players:[...this.members].filter(([playerId,value]) => value.teamId === team.id &&
          !value.spectator && players.get(playerId)?.role !== 'spectator')
          .map(([playerId,member]) => {
            const player = players.get(playerId);
            return {playerId,name:player?.name || '',phoneMic:usesPhoneMic(member,player)};
          })
      })).filter(team => team.players.length || team.localCount);
      if (teams.length < this.minTeams) return {reason:'need_teams'};
      if (teams.some(team => team.players.some(({playerId}) => {
        const player = players.get(playerId);
        return !player?.conn || player.conn.closed;
      }))) return {reason:'player_disconnected'};
      this.status = 'checking';
      this.preferenceOwner = '';
      this.pending = {requestId:message.requestId,hostPlayerId:id,teams,
        ...(this.betweenRounds && {betweenRounds:true}),
        ...(this.roundDefaults && {roundDefaults:{...this.roundDefaults}})};
      this.revision++;
      return {draft:{type:action,lobbyId:this.id,revision:this.revision,...this.pending}};
    } else return {reason:'unknown_action'};
    this.revision++;
    return {};
  }

  result(message, players) {
    if (message.lobbyId !== this.id || this.status !== 'checking' ||
        message.requestId !== this.pending.requestId || typeof message.accepted !== 'boolean') return null;
    const pending = this.pending;
    this.pending = null;
    if (message.accepted) {
      this.teams = this.teams.filter(team => pending.teams.some(accepted => accepted.id === team.id));
      this.status = 'ready';
    } else {
      this.status = 'forming';
      if (!this.micOnly)
        for (const id of this.members.keys()) {
          if (!players.has(id)) this.members.delete(id);
        }
      this.chooseHost(players);
    }
    this.revision++;
    return pending.hostPlayerId;
  }
}
