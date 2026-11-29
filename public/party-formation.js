const errors = {
  wrong_lobby:'Team setup has changed.',
  lobby_busy:'The game is checking the roster.',
  stale_roster:'The roster changed. Try again.',
  lobby_full:'The player limit has been reached.',
  spectator:'Join as a player to choose a team.',
  unknown_team:'That team is no longer available.',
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

export function createPartyFormation({panel, identity, send, canUseMic, canJoin = true}) {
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
  settings.append(heading, fields);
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
  function paint() {
    panel.hidden = !view;
    panel.parentElement.classList.toggle('forming-party',Boolean(view));
    if (!view) return;
    const mine = view.participants.find(player => player.playerId === identity().playerId);
    const hosting = view.hostPlayerId === identity().playerId;
    const hostName = view.participants.find(player => player.playerId === view.hostPlayerId)?.name;
    const enabled = view.status === 'forming' && !pending;
    const oldRename = rename.value;
    choice.replaceChildren(option('Choose your team',''), ...view.teams.map(team => option(team.name,team.id)));
    rename.replaceChildren(option('New team',''), ...view.teams.map(team => option(team.name,team.id)));
    rename.value = view.teams.some(team => team.id === oldRename) ? oldRename : '';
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
    settings.hidden = !view.roundSchema;
    if (view.roundSchema) {
      heading.textContent = view.roundSchema.label;
      fields.replaceChildren(...view.roundSchema.options.map(field => {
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
    ready.disabled = !enabled || unassigned.length > 0 || new Set(assigned.map(person => person.teamId)).size < 2 ||
      assigned.some(person => !person.connected);
    name.disabled = rename.disabled = !enabled;
    role.textContent = view.status === 'ready' ? 'Teams are ready.' :
      view.status === 'checking' ? 'Waiting for the game to approve the teams.' :
      hosting ? 'You organize this lobby.' : hostName ? hostName + ' organizes this lobby.' : 'The first player to join becomes the organizer.';
    players.replaceChildren();
    for (const team of view.teams) {
      const row = panel.ownerDocument.createElement('li');
      const members = view.participants.filter(person => person.teamId === team.id && !person.spectator);
      row.textContent = team.name + ' - ' + (members.map(person =>
        person.name + (person.connected ? '' : ' (disconnected)')).join(', ') || 'empty');
      players.append(row);
    }
    if (unassigned.length) {
      const row = panel.ownerDocument.createElement('li');
      row.textContent = 'Choosing a team: ' + unassigned.map(person => person.name).join(', ');
      players.append(row);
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
