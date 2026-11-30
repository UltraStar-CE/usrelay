const errors = {
  wrong_lobby:'Team setup has changed.',
  lobby_busy:'The game is checking the roster.',
  stale_roster:'The roster changed. Try again.',
  lobby_full:'The player limit has been reached.',
  spectator:'Join as a player to choose a team.',
  unknown_team:'That team is no longer available.',
  round_roster_incompatible:'The remaining rounds need a different number of teams or singers.',
  teams_fixed:'Team names stay fixed between rounds.',
  player_connected:'That player has reconnected.',
  unknown_player:'That player is no longer in the roster.',
  team_full:'That team is full.',
  organizer_required:'Only the Party organizer can do that.',
  invalid_round_options:'That round setting is unavailable.',
  invalid_name:'Enter a team name of up to 32 characters.',
  duplicate_team:'That team name is already in use.',
  team_limit:'The team limit has been reached.',
  choose_teams:'Each player needs to choose a team or switch to spectator.',
  need_teams:'At least two teams need a player.',
  player_disconnected:'Wait for all the players on teams to reconnect.',
  lobby_closed:'Team setup is closed.',
  host_timeout:'The game did not respond. Try again.'
};

const preferenceKey = 'usce.party.organizerPreferences.v1';

function preferencesFor(fields, saved) {
  return Object.fromEntries(fields.filter(field => field.values.some(choice => choice.value === saved?.[field.key]))
    .map(field => [field.key, saved[field.key]]));
}

export function createPartyFormation({panel, identity, send, canUseMic, canJoin = true}) {
  const title = panel.querySelector('h2');
  const role = panel.querySelector('[data-formation-role]');
  const players = panel.querySelector('[data-formation-players]');
  const join = panel.querySelector('[data-formation-join]');
  const observe = panel.querySelector('[data-formation-observe]');
  const choice = panel.querySelector('[data-formation-team]');
  const mic = panel.querySelector('[data-formation-mic]');
  const organizer = panel.querySelector('[data-formation-organizer]');
  const rename = organizer.querySelector('select');
  const name = organizer.querySelector('input');
  const saveName = organizer.querySelector('[data-formation-save]');
  const ready = organizer.querySelector('[data-formation-ready]');
  const status = panel.querySelector('[role=status]');
  const settings = panel.ownerDocument.createElement('details');
  const heading = panel.ownerDocument.createElement('summary');
  const fields = panel.ownerDocument.createElement('div');
  fields.className = 'formation-round-options';
  const savePreferences = panel.ownerDocument.createElement('button');
  const applyPreferences = panel.ownerDocument.createElement('button');
  savePreferences.type = applyPreferences.type = 'button';
  savePreferences.textContent = 'Save preferences on this device';
  applyPreferences.textContent = 'Apply saved preferences';
  const preferences = panel.ownerDocument.createElement('div');
  preferences.className = 'inline-actions';
  preferences.append(savePreferences, applyPreferences);
  settings.append(heading, fields, preferences);
  ready.before(settings);
  let view, pending, timer;

  function finish() {
    clearTimeout(timer);
    pending = undefined;
  }
  function reset() {
    finish();
    view = undefined;
    name.value = '';
    settings.open = false;
    mic.checked = false;
    status.textContent = '';
    paint();
  }
  function option(text, id) {
    const item = panel.ownerDocument.createElement('option');
    item.textContent = text;
    item.value = id;
    return item;
  }
  function readPreferences() {
    try {
      return JSON.parse(panel.ownerDocument.defaultView.localStorage.getItem(preferenceKey));
    } catch {
      return null;
    }
  }

  function paint() {
    panel.hidden = !view;
    panel.parentElement.classList.toggle('forming-party',Boolean(view));
    if (!view) return;
    title.textContent = view.betweenRounds ? 'Edit next round roster' : 'Form teams';
    const mine = view.participants.find(player => player.playerId === identity().playerId);
    const hosting = view.hostPlayerId === identity().playerId;
    const hostName = view.participants.find(player => player.playerId === view.hostPlayerId)?.name;
    const enabled = view.status === 'forming' && !pending;
    const oldRename = rename.value;
    choice.replaceChildren(option('Choose your team',''), ...view.teams.map(team => option(team.name,team.id)));
    rename.replaceChildren(option('New team',''), ...view.teams.map(team => option(team.name,team.id)));
    rename.value = !view.betweenRounds && view.teams.some(team => team.id === oldRename) ? oldRename : '';
    choice.value = mine?.teamId || '';
    mic.checked = mine?.phoneMic || (!mine && mic.checked);
    join.hidden = view.status === 'ready' || !canJoin || Boolean(mine && !mine.spectator);
    join.disabled = !enabled;
    observe.hidden = view.status === 'ready' || Boolean(mine?.spectator);
    observe.disabled = !enabled;
    observe.textContent = mine ? 'Switch to spectator' : 'Watch as spectator';
    choice.closest('label').hidden = view.status === 'ready' || !mine || mine.spectator;
    choice.disabled = !enabled;
    mic.closest('label').hidden = view.status === 'ready' || !canUseMic || Boolean(mine?.spectator);
    mic.disabled = !enabled;
    organizer.hidden = view.status === 'ready' || !hosting;
    saveName.disabled = !enabled;
    rename.closest('label').hidden = Boolean(view.betweenRounds);
    saveName.hidden = name.closest('label').hidden = Boolean(view.betweenRounds && !view.allowNewTeams);
    settings.hidden = !view.roundSchema;
    if (view.roundSchema) {
      preferences.hidden = Boolean(view.betweenRounds);
      savePreferences.disabled = !enabled || !hosting;
      applyPreferences.disabled = !enabled || !hosting ||
        Object.keys(preferencesFor(view.roundSchema.options, readPreferences())).length === 0;
      heading.textContent = view.roundSchema.label;
      fields.replaceChildren(...view.roundSchema.options.filter(field =>
        !field.activity || view.roundDefaults[field.activity] === 1).map(field => {
        const label = panel.ownerDocument.createElement('label');
        const select = panel.ownerDocument.createElement('select');
        select.append(...field.values.map(choice => option(choice.label, choice.value)));
        select.value = view.roundDefaults[field.key];
        select.disabled = !enabled;
        select.addEventListener('change', () => action('option', {key:field.key,value:Number(select.value)}));
        label.append(field.label, select);
        return label;
      }));
    }
    const assigned = view.participants.filter(person => person.teamId && !person.spectator);
    const unassigned = view.participants.filter(person => !person.teamId && !person.spectator);
    const activeTeamCount = view.teams.filter(team =>
      team.localCount || assigned.some(person => person.teamId === team.id)).length;
    ready.disabled = !enabled || unassigned.length > 0 || activeTeamCount < 2 ||
      assigned.some(person => !person.connected);
    name.disabled = rename.disabled = !enabled;
    role.textContent = view.status === 'ready' ? (view.betweenRounds ? 'Roster ready for the next round.' : 'Teams are ready.') :
      view.status === 'checking' ? 'Waiting for the game to approve the teams.' :
      view.betweenRounds && activeTeamCount < 2 ? 'At least two teams need a singer before the next round.' :
      hosting ? 'You organize this lobby.' : hostName ? hostName + ' organizes this lobby.' : 'The first player to join becomes the organizer.';
    players.replaceChildren();
    for (const team of view.teams) {
      const row = panel.ownerDocument.createElement('li');
      const members = view.participants.filter(person => person.teamId === team.id && !person.spectator);
      const names = members.map(person => person.name + (person.connected ? '' : ' (disconnected)'));
      if (team.localCount) names.unshift(team.localCount === 1 ? '1 local singer' : team.localCount + ' local singers');
      row.textContent = team.name + ' - ' + (names.join(', ') || 'empty');
      addRemovals(row, members, hosting, enabled);
      players.append(row);
    }
    if (unassigned.length) {
      const row = panel.ownerDocument.createElement('li');
      row.textContent = 'Choosing a team: ' + unassigned.map(person =>
        person.name + (person.connected ? '' : ' (disconnected)')).join(', ');
      addRemovals(row, unassigned, hosting, enabled);
      players.append(row);
    }
  }
  function addRemovals(row, members, hosting, enabled) {
    if (!view.betweenRounds || !hosting) return;
    for (const member of members) {
      if (member.connected) continue;
      const remove = panel.ownerDocument.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Remove ' + member.name;
      remove.disabled = !enabled;
      remove.addEventListener('click', () => action('remove', {targetPlayerId:member.playerId}));
      row.append(remove);
    }
  }
  function action(type, payload = {}) {
    if (!view || pending) return;
    const requestId = globalThis.crypto?.randomUUID?.() ||
      'formation_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2);
    if (!send({type:'party.formation.'+type,requestId,lobbyId:view.lobbyId,revision:view.revision,...payload})) {
      status.textContent = 'The game is disconnected.';
      return;
    }
    pending = {requestId, type};
    timer = setTimeout(() => {
      finish();
      status.textContent = 'The game did not respond.';
      paint();
    },8500);
    paint();
  }

  join.addEventListener('click',() => action('join',{spectator:false,phoneMic:mic.checked}));
  observe.addEventListener('click',() => action('join',{spectator:true}));
  choice.addEventListener('change',() => action('team',{teamId:choice.value,phoneMic:mic.checked}));
  mic.addEventListener('change',() => {
    if (view?.participants.some(player => player.playerId === identity().playerId && !player.spectator))
      action('team',{teamId:choice.value,phoneMic:mic.checked});
  });
  rename.addEventListener('change',() => { name.value = view?.teams.find(team=>team.id===rename.value)?.name || ''; });
  saveName.addEventListener('click',() => action('name',{teamId:rename.value,name:name.value}));
  ready.addEventListener('click',() => action('ready'));
  savePreferences.addEventListener('click', () => {
    if (!view?.roundSchema || view.betweenRounds || view.hostPlayerId !== identity().playerId || pending) return;
    try {
      panel.ownerDocument.defaultView.localStorage.setItem(preferenceKey, JSON.stringify(view.roundDefaults));
      status.textContent = 'Party preferences saved on this device.';
      paint();
    } catch {
      status.textContent = 'This browser could not save Party preferences.';
    }
  });
  applyPreferences.addEventListener('click', () => {
    if (!view?.roundSchema || view.betweenRounds || view.hostPlayerId !== identity().playerId || pending) return;
    const values = preferencesFor(view.roundSchema.options, readPreferences());
    if (Object.keys(values).length > 0) action('option', {values});
  });

  return {reset,handle(message) {
    if (message.type === 'party.formation.state') {
      if (message.status === 'closed') { if (view?.lobbyId === message.lobbyId) reset(); return true; }
      if (view && view.lobbyId === message.lobbyId && message.revision < view.revision) return true;
      if (view?.lobbyId !== message.lobbyId) reset();
      view = message;
      paint();
      return true;
    }
    if (message.type === 'party.formation.ack') {
      if (view?.lobbyId === message.lobbyId && pending?.requestId === message.requestId) {
        const type = pending.type;
        finish();
        status.textContent = message.accepted ? '' : errors[message.reason] || 'The game rejected this change.';
        if (message.accepted && type === 'name') name.value = '';
        paint();
      }
      return true;
    }
    return false;
  }};
}
