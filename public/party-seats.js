const rejectionMessages = {
  host_unavailable: 'The game is disconnected.',
  stale_roster: 'The roster changed. Choose your seat again.',
  stale_revision: 'The roster changed. Choose your seat again.',
  seat_unavailable: 'That seat is no longer available.',
  seat_taken: 'That seat is no longer available.',
  unknown_seat: 'That seat is no longer available.',
  claim_pending: 'The game is still processing your earlier seat request.',
  lobby_closed: 'Team setup has closed.'
};

export function createPartySeats({panel, identity, send}) {
  const choices = panel.querySelector('select');
  const mic = panel.querySelector('input');
  const button = panel.querySelector('button');
  const status = panel.querySelector('[role=status]');
  const choir = panel.ownerDocument?.querySelector?.('[data-choir-opt-in]') ??
    panel.querySelector('[data-choir-opt-in]');
  const cue = panel.ownerDocument?.getElementById('partyChoirCue');
  let songSeq = 0;
  let activeCue, paused;
  function renderCue() {
    if (!cue) return;
    const shown = activeCue && !paused && (activeCue.scored || choir?.checked);
    cue.hidden = !shown;
    cue.textContent = !shown ? '' : activeCue.team
      ? `${activeCue.team} · Mic ready · ${activeCue.text}` : activeCue.text;
  }
  choir?.addEventListener('change', renderCue);
  let roster;
  let pending;
  let timeout;

  function finishRequest() {
    clearTimeout(timeout);
    pending = null;
  }

  function render() {
    const player = identity();
    panel.hidden = !roster?.seats.length;
    mic.closest('label').hidden = !(Number(player.slot) > 0);
    const selected = choices.value;
    button.disabled = Boolean(pending) || !selected;
  }

  function updateChoices() {
    const selected = choices.value;
    const {playerId} = identity();
    choices.replaceChildren(new Option('Choose your seat', ''));
    let claimed;
    for (const seat of roster?.seats || []) {
      const mine = seat.playerId === playerId;
      const title = `${seat.teamName} / ${seat.name}`;
      const option = new Option(title + (mine ? ' (your seat)' : seat.playerId ? ' (taken)' : ''), seat.seatId);
      option.disabled = Boolean(seat.playerId) && !mine;
      choices.add(option);
      if (mine) claimed = seat.seatId;
    }
    const available = [...choices.options].find(option => option.value === selected && !option.disabled);
    choices.value = claimed || available?.value || '';
    render();
  }

  choices.addEventListener('change', render);
  button.addEventListener('click', () => {
    if (!roster || pending || !choices.value) return;
    const requestId = globalThis.crypto?.randomUUID?.()
      || `seat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
    const seatId = choices.value;
    if (!send({type:'party.seat.claim', requestId, seatId, revision:roster.revision,
      phoneMic:!mic.closest('label').hidden && mic.checked})) {
      status.textContent = 'The game is disconnected.';
      return;
    }
    pending = requestId;
    status.textContent = 'Joining…';
    timeout = setTimeout(() => {
      finishRequest();
      status.textContent = 'The game did not respond. Check the roster and try again.';
      render();
    }, 8000);
    render();
  });

  return {
    handle(message) {
      if (message.type === 'song.started' || message.type === 'song.resumed' ||
          (message.type === 'game.state' && message.state === 'singing')) {
        if (message.type === 'song.started' || songSeq !== message.songSeq) activeCue = undefined;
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
        renderCue();
      }
      if (message.type === 'party.cue') {
        if (message.songSeq === songSeq && songSeq > 0) {
          if (message.phase === 'clear') activeCue = undefined;
          else if (message.phase === 'ready' || message.phase === 'sing') activeCue = message;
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
        if (pending !== message.requestId) return true;
        finishRequest();
        status.textContent = message.accepted
          ? 'You joined the seat.'
          : rejectionMessages[message.reason] || 'The game could not assign that seat.';
        render();
        return true;
      }
      return false;
    },
    reset() {
      songSeq = 0;
      activeCue = undefined;
      paused = false;
      renderCue();
      finishRequest();
      roster = null;
      mic.checked = false;
      status.textContent = '';
      updateChoices();
    },
    render
  };
}
