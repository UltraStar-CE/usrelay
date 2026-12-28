// Shared by Full, Radio and Catalog. Only the game can change a balance.
export function createPartyJokers(panel, sendControl) {
  let playerId, controller, active, snapshot, rendered;
  function reset() {
    playerId = null;
    controller = false;
    suspend();
  }
  function suspend() {
    snapshot = rendered = null;
    active = false;
    panel.hidden = true;
    panel.replaceChildren();
  }
  function game(message) {
    active = message?.state === 'song_select' && message.partyActive === true;
    if (!active) snapshot = null;
  }
  function handle(message) {
    switch (message.type) {
      case 'client.joined':
        reset();
        playerId = message.playerId;
        controller = message.role === 'controller';
        game(message.gameState);
        break;
      case 'player.assigned':
        if (message.playerId !== playerId) return;
        controller = message.role === 'controller';
        break;
      case 'game.state':
        game(message);
        break;
      case 'song.select.state': {
        // Live messages can be deltas. Keep only the fields this panel uses,
        // never the full song library that can accompany a selection.
        const {screenActive, apiCapabilities, jokers, currentSong} = {...snapshot, ...message};
        snapshot = screenActive && apiCapabilities?.includes('song.joker')
          ? {screenActive, apiCapabilities, jokers, currentSong} : null;
        break;
      }
      case 'host.disconnected':
        return suspend();
      default:
        return;
    }
    const data = active && controller && snapshot?.jokers;
    if (!Number.isInteger(data?.revision)) {
      if (rendered == null) return;
      panel.hidden = true;
      rendered = null;
      panel.replaceChildren();
      return;
    }
    if (rendered === data.revision) return;
    rendered = data.revision;
    panel.replaceChildren();
    const title = panel.ownerDocument.createElement('strong');
    panel.append(title);
    function button(label, index, text, disabled = false) {
      const control = panel.ownerDocument.createElement('button');
      control.type = 'button';
      control.disabled = disabled;
      if (text === 'start' || text === 'use') control.className = 'joker-action';
      control.textContent = label;
      control.onclick = () => {
        if (rendered === data.revision && !disabled)
          sendControl('song.joker', {index, itemIndex:data.revision, text});
      };
      panel.append(control);
    }
    const song = [snapshot.currentSong?.artist, snapshot.currentSong?.title].filter(Boolean).join(' - ');
    if (Number.isInteger(data.choosing)) {
      title.textContent = song || 'Choose a song';
      button('Previous', data.choosing, 'previous');
      button('Next', data.choosing, 'next');
      button('Cancel', data.choosing, 'cancel');
      button('Sing this song', data.choosing, 'start');
    } else {
      title.textContent = song ? 'Use a joker - ' + song : 'Use a joker';
      data.teams?.forEach((team, index) => {
        button(team.name + (team.free ? ' (Free)' : ' (' + team.left + ' left)'),
          index, 'use', !team.available);
      });
    }
    panel.hidden = false;
  }
  return {handle, reset, suspend};
}
