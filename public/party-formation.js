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

const preferenceKey = 'usce.party.organizerPreferences.v1';
const newRequestId = () => globalThis.crypto?.randomUUID?.() ||
  'formation_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2);
const descriptions = {
  audience_reactions:'Let people in the room send reactions from their phones.',
  individual_highscores:'Choose which individual performances enter the game high scores.',
  team_highscores:'Choose how the game saves team scores.',
  guess_song:'Let people in the room guess the song on their phones.',
  audience_choice:'Let the room vote from their phones.',
  rapid_tap:'Give teams a phone tapping challenge.',
  choir:'Add backing choir rehearsal cues or a scored choir part.',
  hold_the_line:'Stay above the required rating to keep singing.',
  perfect_lines:'Score by singing complete lines accurately.',
  handicap:'Give the trailing team a scoring adjustment.',
  shared_lines:'Give the teams alternating lines to sing.',
  short_song:'Play a shorter section of the song.',
  pass_mic:'Take turns during the song.',
  hide_lyrics:'Chance to hide lyrics during a section of the song.',
  hide_notes:'Chance to hide pitch notes during a section of the song.',
  mute_music:'Chance to mute the music during a section of the song.',
  mute_vocals:'Chance to mute the original vocals during a section of the song.',
  speed_changes:'Allow rounds with changes in playback speed.'
};

function preferencesFor(fields, saved, defaults) {
  const values = Object.fromEntries(fields.filter(field => field.values.some(choice => choice.value === saved?.[field.key]))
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

export function createPartyFormation({panel, identity, send, canUseMic, canJoin = true}) {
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

  function finish() {
    clearTimeout(timer);
    pending = undefined;
  }
  function clearDraft() {
    finish();
    view = undefined;
    name.value = '';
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
    const changed = Object.fromEntries(Object.entries(defaults).filter(([key,value]) => previous[key] !== value));
    if (!Object.keys(changed).length) return;
    try {
      const saved = {...readPreferences(), ...changed};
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
      signupPanel.hidden = Boolean(view) || !canJoin || !signup?.eligible ||
        (signup.status === 'closed' && !signupRequest);
      signupButton.disabled = Boolean(signupRequest);
      signupButton.hidden = signup?.status !== 'available';
      signupStatus.textContent = signupRequest ? 'Opening team signup...'
        : signupError || (signup?.status === 'waiting' ? 'Team signup will open between rounds.'
          : 'Join a team for the next round. You can sing with a game microphone.');
    }
    panel.hidden = !view;
    panel.parentElement.classList.toggle('forming-party',Boolean(view));
    if (!view) return;
    title.textContent = view.micOnly ? 'Microphones for this round' : view.betweenRounds ? 'Next round teams' : 'Join the Party';
    const mine = view.participants.find(player => player.playerId === identity().playerId);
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
    join.hidden = view.status === 'ready' || view.micOnly || !canJoin || Boolean(mine && !mine.spectator);
    join.disabled = !enabled;
    join.textContent = view.betweenRounds ? 'Join next round' : 'Join as a singer';
    joinHelp.hidden = join.hidden;
    joinHelp.textContent = view.formTeamsTogether
      ? 'Join a team to sing with a game microphone. You can change teams or use your phone as a mic after joining.'
      : 'Join to choose a team and sing with a game microphone. You can use your phone as a mic after joining.';
    if (view.betweenRounds) joinHelp.textContent = 'Join a team for the next round. You can sing with a game microphone.';
    observe.hidden = view.status === 'ready' || view.micOnly || Boolean(mine?.spectator);
    observe.disabled = !enabled;
    observe.textContent = mine ? 'Switch to spectator' : 'Watch as spectator';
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
      fields.replaceChildren(...view.roundSchema.options.filter(field =>
        !field.activity || view.roundDefaults[field.activity] === 1).map(field => {
        const label = panel.ownerDocument.createElement('label');
        const toggle = field.values.length === 2 && field.values.some(choice => choice.value === 0) &&
          field.values.some(choice => choice.value === 1);
        const control = panel.ownerDocument.createElement(toggle ? 'input' : 'select');
        const words = panel.ownerDocument.createElement('span');
        words.textContent = field.label;
        if (descriptions[field.key]) {
          const description = panel.ownerDocument.createElement('small');
          description.textContent = descriptions[field.key];
          words.append(description);
        }
        if (toggle) {
          label.className = 'formation-toggle';
          control.type = 'checkbox';
          control.checked = view.roundDefaults[field.key] === 1;
          label.append(control, words);
        } else {
          control.append(...field.values.map(choice => option(choice.label, choice.value)));
          control.value = view.roundDefaults[field.key];
          label.append(words, control);
        }
        control.disabled = !enabled;
        control.addEventListener('change', () =>
          action('option', {key:field.key,value:toggle ? Number(control.checked) : Number(control.value)}));
        return label;
      }));
    }
    const requiredTeams = view.minTeams ?? 2;
    const needTeams = requiredTeams === 1 ? 'At least one singer needs to join a team.' : errors.need_teams;
    ready.textContent = view.micOnly ? 'Confirm microphones' : view.betweenRounds ? 'Confirm next round teams' : 'Confirm teams';
    ready.disabled = !enabled || unassigned.length > 0 || activeTeamCount < requiredTeams ||
      assigned.some(person => !person.connected);
    name.disabled = rename.disabled = !enabled;
    role.textContent = view.status === 'ready' ? (view.betweenRounds ? 'Roster ready for the next round.' : 'Teams are ready.') :
      view.status === 'checking' ? 'Waiting for the game to approve the teams.' :
      view.micOnly ? 'Singers can choose a game mic or their phone mic before the song.' :
      hosting && activeTeamCount < requiredTeams ? needTeams :
      hosting ? 'You organize this lobby.' : hostName ? hostName + ' organizes this lobby.' : 'The first player to join becomes the organizer.';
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

  signupButton?.addEventListener('click', () => {
    if (!signup?.eligible || signup.status !== 'available' || signupRequest || view) return;
    const requestId = newRequestId();
    if (!send({type:'party.formation.request',requestId,revision:signup.revision})) {
      signupError = errors.host_unavailable;
      paint();
      return;
    }
    signupError = undefined;
    signupRequest = requestId;
    signupTimer = setTimeout(() => {
      finishSignup();
      signupError = errors.host_timeout;
      paint();
    },7500);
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

  return {reset,handle(message) {
    if (message.type === 'party.formation.availability') {
      if (signup && message.revision < signup.revision) return true;
      if (signup?.revision !== message.revision) signupError = undefined;
      signup = message;
      paint();
      return true;
    }
    if (message.type === 'party.formation.request.result') {
      if (signupRequest === message.requestId && !message.accepted) {
        finishSignup();
        signupError = errors[message.reason] || 'The game could not open team signup.';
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
      if (signupRequest && view.betweenRounds && !view.micOnly && view.status === 'forming') {
        finishSignup();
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
