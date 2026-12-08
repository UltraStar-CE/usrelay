const rejectionMessages = {
  host_unavailable: 'The game is disconnected.',
  stale_roster: 'The roster changed. Choose your team again.',
  stale_revision: 'The roster changed. Choose your team again.',
  seat_unavailable: 'That singer position is no longer available.',
  seat_taken: 'That singer position is no longer available.',
  unknown_seat: 'That singer position is no longer available.',
  claim_pending: 'The game is still checking your last request.',
  lobby_closed: 'Team setup has closed.'
};

export function createPartySeats({panel, identity, send, canUseMic = true}) {
  const choices = panel.querySelector('select');
  const mic = panel.querySelector('input');
  const button = panel.querySelector('button');
  const help = panel.querySelector('[data-party-seat-help]');
  const status = panel.querySelector('[role=status]');
  const choir = panel.ownerDocument?.querySelector?.('[data-choir-opt-in]') ??
    panel.querySelector('[data-choir-opt-in]');
  const choirOption = choir?.closest('label');
  const cue = panel.ownerDocument?.getElementById('partyChoirCue');
  let songSeq = 0;
  let rehearsalAvailable = false;
  let activeCue, paused;
  function renderCue() {
    if (choirOption) choirOption.hidden = !rehearsalAvailable;
    if (!cue) return;
    const shown = activeCue && !paused && (activeCue.scored || choir?.checked);
    cue.hidden = !shown;
    cue.textContent = !shown ? '' : activeCue.team
      ? `${activeCue.team} · Mic ready · ${activeCue.text}` : activeCue.text;
  }
  choir?.addEventListener('change', renderCue);
  let roster, pending, timeout, claimed, confirmedMic;

  function finishRequest() {
    clearTimeout(timeout);
    pending = null;
  }

  function render() {
    const player = identity();
    panel.hidden = !roster?.seats.length;
    const selected = choices.value;
    const ownSelected = Boolean(claimed && claimed === selected);
    mic.closest('label').hidden = !canUseMic || !ownSelected || !(Number(player.slot) > 0);
    mic.checked = ownSelected && Boolean(confirmedMic);
    mic.disabled = Boolean(pending);
    button.hidden = ownSelected;
    button.disabled = Boolean(pending) || !selected;
    button.textContent = claimed ? 'Change team or singer' : 'Join as a singer';
    if (help) help.textContent = claimed
      ? 'You are on the team. You can sing with a game microphone.'
      : 'Choose a team and singer position to join. You can sing with a game microphone.';
  }

  function updateChoices() {
    const selected = choices.value;
    const {playerId} = identity();
    choices.replaceChildren(new Option('Choose a team and singer', ''));
    const previousClaim = claimed;
    claimed = undefined;
    for (const seat of roster?.seats || []) {
      const mine = seat.playerId === playerId;
      const title = `${seat.teamName} / ${seat.name}`;
      const option = new Option(title + (mine ? ' (you)' : seat.playerId ? ' (taken)' : ''), seat.seatId);
      option.disabled = Boolean(seat.playerId) && !mine;
      choices.add(option);
      if (mine) {
        claimed = seat.seatId;
        if (typeof seat.phoneMic === 'boolean' || previousClaim !== claimed) confirmedMic = seat.phoneMic === true;
      }
    }
    const available = [...choices.options].find(option => option.value === selected && !option.disabled);
    choices.value = claimed || available?.value || '';
    render();
  }

  choices.addEventListener('change', render);
  function claim(phoneMic, updatingMic) {
    if (!roster || pending || !choices.value) return;
    const requestId = globalThis.crypto?.randomUUID?.()
      || `seat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
    const seatId = choices.value;
    if (!send({type:'party.seat.claim', requestId, seatId, revision:roster.revision, phoneMic})) {
      status.textContent = 'The game is disconnected.';
      render();
      return;
    }
    pending = {requestId, seatId, phoneMic, updatingMic};
    status.textContent = updatingMic ? 'Updating microphone...' : 'Joining...';
    timeout = setTimeout(() => {
      finishRequest();
      status.textContent = 'The game did not respond. Check the roster and try again.';
      render();
    }, 8000);
    render();
  }
  button.addEventListener('click', () => {
    if (choices.value !== claimed) claim(false, false);
  });
  mic?.addEventListener?.('change', () => {
    if (!mic.closest('label').hidden && choices.value === claimed) claim(mic.checked, true);
  });

  return {
    handle(message) {
      if (message.type === 'song.started' || message.type === 'song.resumed' ||
          (message.type === 'game.state' && message.state === 'singing')) {
        if (message.type === 'song.started' || songSeq !== message.songSeq) {
          activeCue = undefined;
          rehearsalAvailable = false;
        }
        songSeq = message.songSeq;
        paused = false;
        renderCue();
      } else if (message.type === 'song.paused' ||
                 (message.type === 'game.state' && message.state === 'paused')) {
        paused = true;
        renderCue();
      } else if (['song.ended', 'audio.stop'].includes(message.type) || message.type === 'game.state') {
        songSeq = 0;
        activeCue = undefined;
        rehearsalAvailable = false;
        renderCue();
      }
      if (message.type === 'party.cue') {
        if (message.songSeq === songSeq && songSeq > 0) {
          if (message.phase === 'clear') activeCue = undefined;
          else if (message.phase === 'ready' || message.phase === 'sing') {
            activeCue = message;
            rehearsalAvailable = !message.scored;
          }
          renderCue();
        }
        return true;
      }
      if (message.type === 'party.seats') {
        roster = message;
        if (!roster.seats.length) {
          finishRequest();
          status.textContent = '';
        }
        updateChoices();
        return true;
      }
      if (message.type === 'party.seat.ack') {
        if (pending?.requestId !== message.requestId) return true;
        const {seatId, phoneMic, updatingMic} = pending;
        finishRequest();
        if (message.accepted && claimed === seatId) confirmedMic = phoneMic;
        status.textContent = message.accepted
          ? updatingMic ? phoneMic ? 'Phone microphone requested.' : 'Game microphone selected.' : 'You joined the team.'
          : rejectionMessages[message.reason] || 'The game could not make that change.';
        render();
        return true;
      }
      return false;
    },
    reset() {
      songSeq = 0;
      activeCue = undefined;
      rehearsalAvailable = false;
      paused = false;
      renderCue();
      finishRequest();
      roster = null;
      confirmedMic = false;
      mic.checked = false;
      status.textContent = '';
      updateChoices();
    },
    render
  };
}
