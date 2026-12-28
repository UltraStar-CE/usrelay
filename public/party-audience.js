export function createPartyAudience({panel, send}) {
  const document = panel.ownerDocument;
  let snapshot, sequence = Date.now() * 1000, timer, title;
  const medals = ['Gold','Silver','Bronze'];
  let countdown, deadline, pending;
  const titles = {
    vote:'Audience Choice', tap:'Rapid Tap', reaction:'Cheer for a singer',
    challenge:'Vote to hide lyrics for the next phrase', cheer:'Cheer for a team'
  };
  const reset = () => {
    clearTimeout(timer);
    clearInterval(countdown);
    pending = false;
    panel.replaceChildren();
    panel.hidden = true;
    delete panel.dataset.kind;
    snapshot = null;
    title = null;
  };
  const timed = kind => ['vote','challenge','tap'].includes(kind);
  const updateButtons = () => {
    const seconds = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
    if (snapshot.awards) {
      const {awards,targets,suspended,voted} = snapshot;
      const prompt = suspended ? 'Reconnecting' : pending ? 'Saving' :
        voted ? 'Awards saved' : 'Choose ' + medals[awards.length];
      title.textContent = prompt + ' · ' + seconds + 's';
      for (const button of panel.children) {
        if (button.type !== 'button') continue;
        const rank = awards.indexOf(button.awardTarget);
        button.textContent = (rank < 0 ? '' : medals[rank] + ' · ') + targets[button.awardTarget];
        button.disabled = Boolean(suspended || voted || pending || rank >= 0);
      }
      return;
    }
    const gold = snapshot.kind === 'vote' && snapshot.targets.length === 2;
    const prompt = snapshot.suspended ? 'Reconnecting' : snapshot.voted ? 'Vote recorded' :
      gold ? 'Choose Gold' : titles[snapshot.kind];
    title.textContent = timed(snapshot.kind) ? prompt + ' · ' + seconds + 's' : prompt;
    for (const button of panel.children) {
      if (button.type !== 'button') continue;
      button.disabled = Boolean(snapshot.voted || snapshot.suspended);
    }
  };
  const suspend = () => {
    if (!snapshot) return;
    snapshot = {...snapshot, suspended:true};
    updateButtons();
  };
  const onState = message => {
    if (!message.eligible || !message.remainingMs) {
      if (!message.id || message.id === snapshot?.id) reset();
      return;
    }
    deadline = performance.now() + message.remainingMs;
    pending = false;
    if (snapshot?.id === message.id) {
      snapshot = message;
      updateButtons();
      clearTimeout(timer);
      timer = setTimeout(reset, message.remainingMs);
      return;
    }
    reset();
    snapshot = message;
    panel.dataset.kind = message.kind;
    title = document.createElement('h3');
    panel.append(title);
    if (timed(message.kind)) countdown = setInterval(updateButtons,1000);
    message.targets.forEach((label, target) => {
      const choices = ['reaction', 'cheer'].includes(message.kind) ?
        [['heart','♥','Heart'], ['thumb','👍','Thumbs up'], ['clap','👏','Clap']] : [['', '']];
      for (const [reaction, icon, description] of choices) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = icon ? `${label} ${icon}` : label;
        if (description) button.setAttribute('aria-label', `${description} for ${label}`);
        if (message.kind === 'tap') button.style.minHeight = '3rem';
        button.awardTarget = target;
        button.onclick = () => {
          if (button.disabled) return;
          if (snapshot?.id !== message.id || snapshot.suspended || snapshot.voted) return;
          if (snapshot.awards) {
            pending = true;
            updateButtons();
          }
          if (send({type:'party.audience.action', id:message.id, target, reaction, sequence:++sequence}) === false)
            suspend();
        };
        panel.append(button);
      }
    });
    updateButtons();
    panel.hidden = false;
    timer = setTimeout(reset, message.remainingMs);
  };
  return {reset, suspend, handle(message) {
    if (message.type === 'party.audience.ack') {
      if (snapshot?.id === message.id && !snapshot.awards && message.accepted &&
          ['vote', 'challenge'].includes(snapshot.kind)) {
        snapshot = {...snapshot,voted:true};
        updateButtons();
      }
      return true;
    }
    if (message.type !== 'party.audience.state') return false;
    onState(message);
    return true;
  }};
}
