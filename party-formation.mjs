export const maxTeamSize = 24;
export const maxTeams = 24;
export const maxPartyParticipants = maxTeamSize * maxTeams;

const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
const limit = (value, upper) => Number.isInteger(value) && value >= 2 && value <= upper;
const named = value => typeof value === 'string' && value.trim().length >= 1 &&
  value.trim().length <= 32 && !/[\p{Cc}\p{Cf}]/u.test(value);

export class PartyFormation {
  constructor({lobbyId,maxTeams,maxParticipants,maxPlayersPerTeam}) {
    this.id = lobbyId;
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
  }

  static open(message) {
    if (!validId(message.lobbyId) || !limit(message.maxTeams,maxTeams) ||
        !limit(message.maxParticipants,maxPartyParticipants) || !Number.isInteger(message.maxPlayersPerTeam) ||
        message.maxPlayersPerTeam < 1 || message.maxPlayersPerTeam > maxTeamSize) return null;
    return new PartyFormation(message);
  }

  snapshot(players) {
    return {type:'party.formation.state',lobbyId:this.id,revision:this.revision,
      hostPlayerId:this.hostPlayerId,status:this.status,maxTeams:this.maxTeams,maxParticipants:this.maxParticipants,
      maxPlayersPerTeam:this.maxPlayersPerTeam,teams:this.teams.map(team => ({...team})),
      participants:[...this.members].map(([playerId,member]) => {
        const player = players.get(playerId);
        return {playerId,name:player?.name || '',connected:Boolean(player?.conn && !player.conn.closed),
          spectator:member.spectator || player?.role === 'spectator',
          teamId:member.teamId,phoneMic:member.phoneMic};
      })};
  }

  chooseHost(players) {
    if (this.hostPlayerId && this.members.has(this.hostPlayerId)) return;
    this.hostPlayerId = [...this.members].find(([id,member]) => !member.spectator &&
      players.get(id)?.role !== 'spectator' && players.get(id)?.conn && !players.get(id).conn.closed)?.[0] || '';
    this.desktopHost = false;
  }

  transfer(targetId, players) {
    const player = players.get(targetId);
    if (this.status !== 'forming' || !this.members.has(targetId) || !player?.conn || player.conn.closed) return false;
    this.hostPlayerId = targetId;
    this.desktopHost = true;
    this.revision++;
    return true;
  }

  remove(playerId, players) {
    if (this.status !== 'forming' || !this.members.delete(playerId)) return false;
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
    if (action === 'party.formation.join') {
      const spectator = message.spectator === true || actor.role === 'spectator' || actor.companionView === 'radio';
      const count = [...this.members.values()].filter(value => !value.spectator).length;
      if (!spectator && (!member || member.spectator) && count >= this.maxParticipants) return {reason:'lobby_full'};
      member = {spectator,teamId:spectator ? '' : member?.teamId || '',
        phoneMic:!spectator && message.phoneMic === true && actor.companionView === 'full'};
      this.members.set(id,member);
      if (spectator && isHost && !this.desktopHost) this.hostPlayerId = '';
      this.chooseHost(players);
    } else if (action === 'party.formation.team') {
      if (!member || member.spectator || actor.role === 'spectator') return {reason:'spectator'};
      const teamId = message.teamId;
      if (teamId !== '' && !this.teams.some(team => team.id === teamId)) return {reason:'unknown_team'};
      if (teamId !== '' && teamId !== member.teamId &&
          [...this.members.values()].filter(value => value.teamId === teamId).length >= this.maxPlayersPerTeam)
        return {reason:'team_full'};
      member.teamId = teamId;
      if (typeof message.phoneMic === 'boolean') member.phoneMic = message.phoneMic && actor.companionView === 'full';
    } else if (action === 'party.formation.name') {
      if (!isHost) return {reason:'organizer_required'};
      if (!named(message.name)) return {reason:'invalid_name'};
      const name = message.name.trim();
      if (this.teams.some(team => team.id !== message.teamId &&
          team.name.toLocaleLowerCase('en') === name.toLocaleLowerCase('en'))) return {reason:'duplicate_team'};
      if (message.teamId) {
        const team = this.teams.find(team => team.id === message.teamId);
        if (!team) return {reason:'unknown_team'};
        team.name = name;
      } else {
        if (this.teams.length >= this.maxTeams) return {reason:'team_limit'};
        this.teams.push({id:'team-' + this.nextTeam++,name});
      }
    } else if (action === 'party.formation.ready') {
      if (!isHost) return {reason:'organizer_required'};
      for (const [playerId, member] of this.members) {
        if (!member.spectator && !member.teamId && players.get(playerId)?.role !== 'spectator')
          return {reason:'choose_teams'};
      }
      const teams = this.teams.map(team => ({
        id:team.id,
        name:team.name,
        players:[...this.members].filter(([playerId,value]) => value.teamId === team.id &&
          !value.spectator && players.get(playerId)?.role !== 'spectator')
          .map(([playerId,value]) => ({playerId,name:players.get(playerId)?.name || '',phoneMic:value.phoneMic}))
      })).filter(team => team.players.length);
      if (teams.length < 2) return {reason:'need_teams'};
      if (teams.some(team => team.players.some(({playerId}) => {
        const player = players.get(playerId);
        return !player?.conn || player.conn.closed;
      }))) return {reason:'player_disconnected'};
      this.status = 'checking';
      this.pending = {requestId:message.requestId,hostPlayerId:id,teams};
      this.revision++;
      return {draft:{type:action,lobbyId:this.id,revision:this.revision,...this.pending}};
    } else return {reason:'unknown_action'};
    this.revision++;
    return {};
  }

  result(message) {
    if (message.lobbyId !== this.id || this.status !== 'checking' ||
        message.requestId !== this.pending.requestId || typeof message.accepted !== 'boolean') return null;
    const pending = this.pending;
    this.pending = null;
    if (message.accepted) {
      this.teams = this.teams.filter(team => pending.teams.some(accepted => accepted.id === team.id));
      this.status = 'ready';
    } else this.status = 'forming';
    this.revision++;
    return pending.hostPlayerId;
  }
}
