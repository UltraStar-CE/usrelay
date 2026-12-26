const errors = {
  wrong_lobby:'Team setup has changed.',
  lobby_busy:'The game is checking the roster.',
  stale_roster:'The roster changed. Try again.',
  lobby_full:'The player limit has been reached.',
  spectator:'Join as a player to choose a team.',
  unknown_team:'That team is no longer available.',
  round_roster_incompatible:'The remaining rounds need a different number of teams or singers.',
  teams_fixed:'Team names stay fixed between rounds.',
  mic_only:'This roster is locked. Singers can change which microphone they use.',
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
  host_unavailable:'The game is reconnecting.',
  signup_closed:'Team signup is only available between rounds.',
  signup_busy:'Someone else is opening team signup. Try again in a moment.',
  lobby_closed:'Team setup is closed.',
  host_timeout:'The game did not respond. Try again.'
};

const retiredTeamHighscores = 'team_highscores';
const preferenceKey = 'usce.party.organizerPreferences.v1';
const newRequestId = () => globalThis.crypto?.randomUUID?.() ||
  'formation_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2);
function preferencesFor(fields, saved, defaults) {
  const values = Object.fromEntries(fields.filter(field => field.key !== retiredTeamHighscores &&
    field.values.some(choice => choice.value === saved?.[field.key]))
    .map(field => [field.key, saved[field.key]]));
  for (const lower of fields.filter(field => field.maximum)) {
    const upper = fields.find(field => field.key === lower.maximum);
    if (!upper) continue;
    const min = values[lower.key] ?? defaults[lower.key];
    const max = values[upper.key] ?? defaults[upper.key];
    if (min <= max) continue;
    if (upper.key in values && lower.key in values) {
      delete values[lower.key];
      delete values[upper.key];
      continue;
    }
    if (min > Math.max(...upper.values.map(choice => choice.value))) delete values[lower.key];
    if (max < Math.min(...lower.values.map(choice => choice.value))) delete values[upper.key];
  }
  return values;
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

export function createPartyFormation({panel, identity, send, canUseMic}) {
  const title = panel.querySelector('h2');
  const role = panel.querySelector('[data-formation-role]');
  const players = panel.querySelector('[data-formation-players]');
  const join = panel.querySelector('[data-formation-join]');
  const observe = panel.querySelector('[data-formation-observe]');
  const choice = panel.querySelector('[data-formation-team]');
  const mic = panel.querySelector('[data-formation-mic]');
  const micChoice = panel.querySelector('[data-formation-mic-choice]');
  const create = panel.querySelector('[data-formation-create]');
  const createName = create.querySelector('input');
  const joinHelp = panel.querySelector('[data-formation-join-help]');
  const organizer = panel.querySelector('[data-formation-organizer]');
  const rename = organizer.querySelector('select');
  const name = organizer.querySelector('input');
  const saveName = organizer.querySelector('[data-formation-save]');
  const ready = panel.querySelector('[data-formation-ready]');
  const status = panel.querySelector('[role=status]');
  const signupPanel = panel.ownerDocument.getElementById?.('partyFormationSignup');
  const signupButton = signupPanel?.querySelector('button');
  const signupStatus = signupPanel?.querySelector('[role=status]');
  const settings = panel.ownerDocument.createElement('section');
  const fields = panel.ownerDocument.createElement('div');
  fields.className = 'formation-round-options';
  const applyPreferences = panel.ownerDocument.createElement('button');
  applyPreferences.type = 'button';
  applyPreferences.textContent = 'Apply saved preferences';
  settings.append(fields, applyPreferences);
  organizer.append(settings);
  let view, pending, timer, offeredPreferences, preferenceEdit;
  let signup, signupRequest, signupTimer, signupError;
  let partyActive = false;
  let signupWanted = false;

  const openSettings = new Set();

  function effectControls(field, coverage, enabled, change) {
    const doc = panel.ownerDocument;
    const pair = doc.createElement('fieldset');
    pair.className = 'formation-effect';
    const title = doc.createElement('legend');
    title.textContent = field.label.replace(/\s*\(%\)$/, '');
    pair.append(title);
    for (const option of [field, coverage]) {
      const label = doc.createElement('label');
      const name = doc.createElement('span');
      name.textContent = option === field ? 'Chance per song' : 'Share of lines';
      const select = doc.createElement('select');
      for (const choice of option.values) {
        const item = doc.createElement('option');
        item.value = choice.value;
        item.textContent = choice.value < 0 ? choice.label :
          choice.value === 0 && option === field ? 'Off' : choice.value + '%';
        select.append(item);
      }
      select.value = view.roundDefaults[option.key];
      select.disabled = !enabled || (option === coverage && view.roundDefaults[field.key] <= 0);
      select.addEventListener('change', () => change(option.key, Number(select.value)));
      label.append(name, select);
      pair.append(label);
    }
    return pair;
  }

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
    const pairs = new Map();
    for (const field of active) {
      if (!songEffects.has(field.key)) continue;
      const coverage = active.find(other => other.key === field.key + '_coverage');
      if (coverage) pairs.set(field, coverage);
    }
    const paired = new Set(pairs.values());
    for (const field of active)
      if (!paired.has(field)) groups.get(roundSettingGroup(field)).push(field);
    const editable = enabled && view.hostPlayerId === identity().playerId;
    const change = (key, value) => {
      if (editable && value !== defaults[key]) action('option', {key, value});
    };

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
        grid.append(pairs.has(field)
          ? effectControls(field, pairs.get(field), editable, change)
          : roundSettingControl(panel.ownerDocument, field, defaults[field.key], editable,
              value => change(field.key, value)));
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
  function clearDraft() {
    finish();
    view = undefined;
    name.value = '';
    openSettings.clear();
    createName.value = '';
    organizer.open = false;
    offeredPreferences = preferenceEdit = undefined;
    mic.checked = false;
    status.textContent = '';
  }
  function finishSignup() {
    clearTimeout(signupTimer);
    signupRequest = undefined;
  }
  function reset() {
    clearDraft();
    finishSignup();
    signup = signupError = undefined;
    partyActive = signupWanted = false;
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

  function rememberPreferences(defaults, previous) {
    const changed = Object.fromEntries(Object.entries(defaults)
      .filter(([key,value]) => key !== retiredTeamHighscores && previous[key] !== value));
    if (!Object.keys(changed).length) return;
    try {
      const saved = {...readPreferences(), ...changed};
      delete saved[retiredTeamHighscores];
      panel.ownerDocument.defaultView.localStorage.setItem(preferenceKey, JSON.stringify(saved));
    } catch {}
  }

  function restorePreferences() {
    if (!view.offerPreferences || !view.roundSchema || offeredPreferences === view.lobbyId ||
        view.hostPlayerId !== identity().playerId || view.status !== 'forming' || pending) return;
    const values = preferencesFor(view.roundSchema.options, readPreferences(), view.roundDefaults);
    offeredPreferences = view.lobbyId;
    if (Object.entries(values).some(([key,value]) => view.roundDefaults[key] !== value))
      action('option', {values}, true);
  }

  function paint() {
    if (signupPanel) {
      const currentSignup = signup?.status === 'waiting' || signup?.status === 'available';
      signupPanel.hidden = Boolean(view) || !(partyActive || currentSignup) ||
        (currentSignup && !signup.eligible);
      signupButton.disabled = Boolean(signupRequest);
      signupButton.hidden = false;
      signupButton.textContent = signupWanted && !signupRequest ? 'Cancel signup' : 'Join next round';
      signupStatus.textContent = signupRequest ? 'Opening team signup...'
        : signupError || (signupWanted ? 'You are queued. Stay connected until teams open.'
          : signup?.status === 'available' ? 'Team signup is open. No phone mic needed.'
          : 'Keep watching or sign up now for the next round. No phone mic needed.');
    }
    panel.hidden = !view;
    panel.parentElement.classList.toggle('forming-party',Boolean(view));
    if (!view) return;
    const mine = view.participants.find(player => player.playerId === identity().playerId);
    const myTeam = view.teams.find(team => team.id === mine?.teamId);
    title.textContent = view.micOnly ? 'Microphones for this round' :
      mine?.spectator ? 'Watching the Party' : myTeam ? 'Your team: ' + myTeam.name :
      mine ? 'Choose your team' : view.betweenRounds ? 'Next round teams' : 'Join the Party';
    const hosting = Boolean(view.hostPlayerId) && view.hostPlayerId === identity().playerId;
    const hostName = view.participants.find(player => player.playerId === view.hostPlayerId)?.name;
    const enabled = view.status === 'forming' && !pending;
    const oldRename = rename.value;
    const assigned = view.participants.filter(person => person.teamId && !person.spectator);
    const unassigned = view.participants.filter(person => !person.teamId && !person.spectator);
    const noTeam = option('Choose your team','');
    noTeam.disabled = Boolean(view.formTeamsTogether);
    choice.replaceChildren(noTeam, ...view.teams.map(team => {
      const count = (team.localCount || 0) + assigned.filter(person => person.teamId === team.id).length;
      const full = count >= view.maxPlayersPerTeam && team.id !== mine?.teamId;
      const item = option(team.name + (full ? ' (full)' : ''),team.id);
      item.disabled = full;
      return item;
    }));
    rename.replaceChildren(
      ...(!view.formTeamsTogether ? [option('New team','')] : []),
      ...view.teams.map(team => option(team.name,team.id)));
    rename.value = !view.betweenRounds && view.teams.some(team => team.id === oldRename) ? oldRename
      : view.formTeamsTogether && !view.betweenRounds ? view.teams[0]?.id || '' : '';
    choice.value = mine?.teamId || '';
    mic.checked = Boolean(mine?.phoneMic);
    join.hidden = view.status === 'ready' || view.micOnly || Boolean(mine && !mine.spectator);
    join.disabled = !enabled;
    join.textContent = view.betweenRounds ? 'Join next round' : 'Join a team';
    joinHelp.hidden = join.hidden;
    joinHelp.textContent = canUseMic ? 'Sing with a game mic or request a phone mic after joining.'
      : 'Sing with a game mic. No phone mic needed.';
    observe.hidden = view.status === 'ready' || view.micOnly || Boolean(mine?.spectator);
    observe.disabled = !enabled;
    observe.textContent = mine ? 'Switch to spectator' : 'Watch and cheer';
    choice.closest('label').hidden = view.status === 'ready' || view.micOnly || !mine || mine.spectator;
    choice.disabled = !enabled;
    micChoice.hidden = view.status === 'ready' || !canUseMic || !mine || mine.spectator;
    mic.disabled = !enabled;
    const activeTeamCount = view.teams.filter(team =>
      team.localCount || assigned.some(person => person.teamId === team.id)).length;
    create.hidden = view.status === 'ready' || view.micOnly || !view.formTeamsTogether ||
      !mine || mine.spectator || activeTeamCount >= view.maxTeams || Boolean(view.betweenRounds && !view.allowNewTeams);
    createName.disabled = create.querySelector('button').disabled = !enabled;
    ready.hidden = view.status === 'ready' || !hosting;
    organizer.hidden = ready.hidden || view.micOnly;
    saveName.disabled = !enabled;
    rename.closest('label').hidden = Boolean(view.betweenRounds);
    saveName.hidden = name.closest('label').hidden =
      Boolean(view.betweenRounds && (view.formTeamsTogether || !view.allowNewTeams));
    saveName.textContent = view.formTeamsTogether ? 'Rename team' : 'Save team name';
    settings.hidden = !view.roundSchema;
    if (view.roundSchema) {
      applyPreferences.hidden = Boolean(view.betweenRounds || view.formTeamsTogether);
      applyPreferences.disabled = !enabled || !hosting || Object.keys(
        preferencesFor(view.roundSchema.options, readPreferences(), view.roundDefaults)).length === 0;
      paintRoundSettings(enabled);
    }
    const requiredTeams = view.minTeams ?? 2;
    const needTeams = requiredTeams === 1 ? 'At least one singer needs to join a team.' : errors.need_teams;
    ready.textContent = view.micOnly ? 'Confirm microphones' : view.betweenRounds ? 'Confirm next round teams' : 'Confirm teams';
    ready.disabled = !enabled || unassigned.length > 0 || activeTeamCount < requiredTeams ||
      assigned.some(person => !person.connected);
    name.disabled = rename.disabled = !enabled;
    role.textContent = view.status === 'ready' ? (view.betweenRounds ? 'Roster ready for the next round.' : 'Teams are ready.') :
      view.status === 'checking' ? 'Waiting for the game to approve the teams.' :
      view.micOnly ? (micChoice.hidden ? 'Wait for the game to start the round.' : 'Choose your microphone before the song starts.') :
      mine && !mine.spectator && !myTeam ? 'Pick a team below to finish joining.' :
      hosting && unassigned.length ? 'Waiting for singers to choose a team.' :
      hosting && assigned.some(person => !person.connected) ? 'Waiting for disconnected singers to return.' :
      hosting && activeTeamCount < requiredTeams ? needTeams :
      hosting ? 'Confirm teams when everyone is ready.' :
      mine ? (hostName ? 'Waiting for ' + hostName + ' to confirm teams.' : 'Waiting for the game to confirm teams.') :
      hostName ? hostName + ' organizes this lobby.' : '';
    players.replaceChildren();
    for (const team of view.teams) {
      const row = panel.ownerDocument.createElement('li');
      const members = view.participants.filter(person => person.teamId === team.id && !person.spectator);
      const names = members.map(person => (person.name || 'Singer') + ' (' + [
        person.phoneMic ? 'phone mic requested' : 'game mic',
        ...(!person.connected ? ['disconnected'] : [])
      ].join(', ') + ')');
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
    if (!view.betweenRounds || view.micOnly || !hosting) return;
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
  function action(type, payload = {}, restoring = false) {
    if (!view || pending) return;
    const requestId = newRequestId();
    if (!send({type:'party.formation.'+type,requestId,lobbyId:view.lobbyId,revision:view.revision,...payload})) {
      status.textContent = 'The game is disconnected.';
      return;
    }
    pending = {requestId, type, restoring, revision:view.revision, editing:payload.join, defaults:view.roundDefaults};
    timer = setTimeout(() => {
      finish();
      status.textContent = 'The game did not respond.';
      paint();
    },8500);
    paint();
  }

  function requestSignup() {
    if (!signup?.eligible || signup.status !== 'available' || signupRequest || view) return;
    const requestId = newRequestId();
    if (!send({type:'party.formation.request',requestId,revision:signup.revision})) {
      signupWanted = false;
      signupError = errors.host_unavailable;
      paint();
      return;
    }
    signupError = undefined;
    signupRequest = requestId;
    signupTimer = setTimeout(() => {
      finishSignup();
      signupWanted = false;
      signupError = errors.host_timeout;
      paint();
    },7500);
    paint();
  }

  signupButton?.addEventListener('click', () => {
    if (signupRequest || view || (!partyActive && !signup?.eligible)) return;
    signupWanted = !signupWanted;
    signupError = undefined;
    if (signupWanted) requestSignup();
    paint();
  });

  join.addEventListener('click',() => action('join',{spectator:false,phoneMic:false}));
  observe.addEventListener('click',() => action('join',{spectator:true}));
  choice.addEventListener('change',() => action('team',{teamId:choice.value,phoneMic:mic.checked}));
  mic.addEventListener('change',() => {
    if (view?.participants.some(player => player.playerId === identity().playerId && !player.spectator))
      action('team',{teamId:choice.value,phoneMic:mic.checked});
  });
  create.addEventListener('submit', event => {
    event.preventDefault();
    action('name',{name:createName.value,join:true});
  });
  rename.addEventListener('change',() => { name.value = view?.teams.find(team=>team.id===rename.value)?.name || ''; });
  saveName.addEventListener('click',() => action('name',{teamId:rename.value,name:name.value}));
  ready.addEventListener('click',() => action('ready'));
  applyPreferences.addEventListener('click', () => {
    if (!view?.roundSchema || view.betweenRounds || view.hostPlayerId !== identity().playerId || pending) return;
    const values = preferencesFor(view.roundSchema.options, readPreferences(), view.roundDefaults);
    if (Object.keys(values).length > 0) action('option', {values});
  });

  return {reset, clearLobby() { clearDraft(); paint(); }, setPartyActive(active) {
    if (partyActive === active) return;
    partyActive = active;
    if (!active) {
      signupWanted = false;
      finishSignup();
      signup = signupError = undefined;
    }
    paint();
  }, handle(message) {
    if (message.type === 'party.formation.availability') {
      if (signup && message.revision < signup.revision) return true;
      if (signup?.revision !== message.revision) signupError = undefined;
      const changed = signup?.revision !== message.revision;
      signup = message;
      if (message.status !== 'closed' && !message.eligible) signupWanted = false;
      if (changed && signupWanted) requestSignup();
      paint();
      return true;
    }
    if (message.type === 'party.formation.request.result') {
      if (signupRequest === message.requestId && !message.accepted) {
        finishSignup();
        if (message.reason !== 'signup_busy') {
          signupWanted = false;
          signupError = errors[message.reason] || 'The game could not open team signup.';
        }
        paint();
      }
      return true;
    }
    if (message.type === 'party.formation.state') {
      if (message.status === 'closed') {
        if (view?.lobbyId === message.lobbyId) {
          clearDraft();
          paint();
        }
        return true;
      }
      if (view && view.lobbyId === message.lobbyId && message.revision < view.revision) return true;
      if (view?.lobbyId !== message.lobbyId) clearDraft();
      view = message;
      if (preferenceEdit && message.revision > preferenceEdit.revision) {
        rememberPreferences(message.roundDefaults, preferenceEdit.defaults);
        preferenceEdit = undefined;
      }
      paint();
      if (signupWanted && view.betweenRounds && !view.micOnly && view.status === 'forming') {
        finishSignup();
        signupWanted = false;
        if (!view.participants.some(person => person.playerId === identity().playerId && !person.spectator))
          action('join',{spectator:false,phoneMic:false});
      }
      restorePreferences();
      return true;
    }
    if (message.type === 'party.formation.ack') {
      if (view?.lobbyId === message.lobbyId && pending?.requestId === message.requestId) {
        const {type, restoring, revision, editing, defaults} = pending;
        finish();
        status.textContent = message.accepted || restoring ? ''
          : message.reason === 'need_teams' && view.minTeams === 1 ? 'At least one singer needs to join a team.'
          : errors[message.reason] || 'The game rejected this change.';
        if (restoring && message.reason === 'stale_roster') offeredPreferences = undefined;
        if (message.accepted && type === 'name') {
          if (editing) createName.value = '';
          else name.value = '';
        }
        if (message.accepted && type === 'option' && !restoring) {
          if (view.revision > revision) rememberPreferences(view.roundDefaults, defaults);
          else preferenceEdit = {revision, defaults};
        }
        paint();
        if (restoring && message.reason === 'stale_roster' && view.revision > revision)
          restorePreferences();
      }
      return true;
    }
    return false;
  }};
}
