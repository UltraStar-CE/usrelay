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

const retiredTeamHighscores = 'team_highscores';
const preferenceKey = 'usce.party.organizerPreferences.v1';

function preferencesFor(fields, saved) {
  return Object.fromEntries(fields.filter(field => field.key !== retiredTeamHighscores &&
    field.values.some(choice => choice.value === saved?.[field.key]))
    .map(field => [field.key, saved[field.key]]));
}

const singingOptions = new Set([
  'team_voices', 'cues', 'hold_the_line', 'perfect_lines', 'handicap', 'shared_lines',
  'choir', 'short_song', 'pass_mic', 'speed_changes',
]);
const songEffects = new Set(['hide_lyrics', 'hide_notes', 'mute_music', 'mute_vocals']);
const activityOptions = new Set([
  'guess_song', 'audience_choice', 'rapid_tap', 'spectator_challenge', 'audience_reactions',
]);
const numericOptions = new Set([
  'min_target', 'max_target', 'team_voices', 'medley_songs', 'micro_seconds',
  ...songEffects,
]);
const switchOptions = new Set([
  'hold_the_line', 'perfect_lines', 'handicap', 'shared_lines', 'short_song', 'pass_mic',
  'speed_changes', 'speed_highscores', ...activityOptions,
]);

function roundSettingGroup({key, activity}) {
  if (key === 'min_target' || key === 'max_target') return 'Score target';
  if (singingOptions.has(key)) return 'Possible Rounds';
  if (songEffects.has(key)) return 'What can disappear?';
  if (['pass_medley', 'medley_songs', 'micro_seconds'].includes(key)) return 'Medleys';
  if (activity || activityOptions.has(key)) return 'Quiz & audience';
  if (key.endsWith('highscores')) return 'Highscores';
  return 'Other options';
}

function roundSettingControl(document, field, value, enabled, update) {
  const values = field.values;
  const name = document.createElement('span');
  name.textContent = field.key === 'team_voices' && field.label === 'Voices per team'
    ? 'Singers per team' : field.label;
  if (field.key === 'team_voices')
    name.title = 'How many people sing at the same time for each team. Each singer gets a different song part.';
  const on = field.key === 'choir' ? 2 : 1;
  const binary = values.length === 2 && values.some(choice => choice.value === 0) &&
    values.some(choice => choice.value === on);

  if ((field.key === 'choir' || switchOptions.has(field.key)) && binary) {
    const label = document.createElement('label');
    label.className = 'formation-switch';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = value === on;
    input.disabled = !enabled;
    input.addEventListener('change', () => update(input.checked ? on : 0));
    label.append(input, name);
    return label;
  }

  if ((numericOptions.has(field.key) || field.key.endsWith('_songs')) && values.length > 1) {
    const label = document.createElement('label');
    label.className = 'formation-slider';
    const caption = document.createElement('span');
    const readout = document.createElement('span');
    const input = document.createElement('input');
    input.type = 'range';
    input.min = 0;
    input.max = values.length - 1;
    input.step = 1;
    input.value = Math.max(0, values.findIndex(choice => choice.value === value));
    input.disabled = !enabled;
    input.setAttribute('aria-label', name.textContent);
    function showValue() {
      const current = values[Number(input.value)];
      readout.textContent = current.label;
      input.setAttribute('aria-valuetext', current.label);
    }
    input.addEventListener('input', showValue);
    input.addEventListener('change', () => update(values[Number(input.value)].value));
    showValue();
    caption.append(name, readout);
    label.append(caption, input);
    return label;
  }

  if (values.length > 1 && values.length <= 4) {
    const choices = document.createElement('fieldset');
    choices.className = 'formation-choices';
    const legend = document.createElement('legend');
    legend.textContent = field.label;
    choices.append(legend);
    for (const choice of values) {
      const label = document.createElement('label');
      const radio = document.createElement('input');
      const caption = document.createElement('span');
      radio.type = 'radio';
      radio.name = 'formation-option-' + field.key;
      radio.checked = value === choice.value;
      radio.disabled = !enabled;
      radio.addEventListener('change', () => { if (radio.checked) update(choice.value); });
      caption.textContent = choice.label;
      label.append(radio, caption);
      choices.append(label);
    }
    return choices;
  }

  const label = document.createElement('label');
  label.className = 'formation-option-select';
  const select = document.createElement('select');
  for (const choice of values) {
    const item = document.createElement('option');
    item.textContent = choice.label;
    item.value = choice.value;
    select.append(item);
  }
  select.value = value;
  select.disabled = !enabled || values.length === 1;
  select.addEventListener('change', () => update(Number(select.value)));
  label.append(name, select);
  return label;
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

  const openSettings = new Set();

  function paintRoundSettings(enabled) {
    const defaults = view.roundDefaults;
    const groups = new Map([
      ['Score target', []], ['Possible Rounds', []], ['What can disappear?', []], ['Medleys', []],
      ['Quiz & audience', []], ['Highscores', []], ['Other options', []],
    ]);
    const active = view.roundSchema.options.filter(({key, activity}) => {
      if (key === retiredTeamHighscores || (activity && defaults[activity] !== 1)) return false;
      if (key === 'medley_songs') return defaults.pass_medley !== 0;
      if (key === 'micro_seconds') return ![0, 1].includes(defaults.pass_medley);
      if (key === 'speed_highscores') return defaults.speed_changes !== 0;
      return true;
    });
    for (const field of active) groups.get(roundSettingGroup(field)).push(field);

    const sections = [];
    for (const [title, options] of groups) {
      if (!options.length) continue;
      const collapsible = title !== 'Score target' && title !== 'Possible Rounds';
      const section = panel.ownerDocument.createElement(collapsible ? 'details' : 'section');
      section.className = 'formation-option-section';
      const heading = panel.ownerDocument.createElement(collapsible ? 'summary' : 'h3');
      heading.textContent = title;
      if (collapsible) {
        section.open = openSettings.has(title);
        section.addEventListener('toggle', () => {
          if (section.open) openSettings.add(title);
          else openSettings.delete(title);
        });
      }
      const grid = panel.ownerDocument.createElement('div');
      grid.className = 'formation-option-grid';
      for (const field of options) {
        const update = value => {
          if (value !== defaults[field.key]) action('option', {key:field.key, value});
        };
        grid.append(roundSettingControl(panel.ownerDocument, field, defaults[field.key],
          enabled && view.hostPlayerId === identity().playerId, update));
      }
      section.append(heading, grid);
      sections.push(section);
    }
    fields.replaceChildren(...sections);
  }

  function finish() {
    clearTimeout(timer);
    pending = undefined;
  }
  function reset() {
    finish();
    view = undefined;
    name.value = '';
    settings.open = false;
    openSettings.clear();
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
      paintRoundSettings(enabled);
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
