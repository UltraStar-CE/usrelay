export function createPartyAudience({panel, send}) {
  const document = panel.ownerDocument;
  let snapshot, sequence = Date.now() * 1000, timer, title;
  const titles = {
    vote:'Audience Choice', tap:'Rapid Tap', reaction:'Cheer for a singer',
    challenge:'Vote to hide lyrics for the next phrase', cheer:'Cheer for a team'
  };
  const reset = () => {
    clearTimeout(timer);
    panel.replaceChildren();
    panel.hidden = true;
    delete panel.dataset.kind;
    snapshot = null;
    title = null;
  };
  const updateButtons = () => {
    title.textContent = snapshot.voted ? 'Vote recorded' : titles[snapshot.kind];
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
    message.targets.forEach((label, target) => {
      const choices = ['reaction', 'cheer'].includes(message.kind) ?
        [['heart','♥','Heart'], ['thumb','👍','Thumbs up'], ['clap','👏','Clap']] : [['', '']];
      for (const [reaction, icon, description] of choices) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = icon ? `${label} ${icon}` : label;
        if (description) button.setAttribute('aria-label', `${description} for ${label}`);
        if (message.kind === 'tap') button.style.minHeight = '3rem';
        button.onclick = () => {
          if (snapshot?.id !== message.id || snapshot.suspended || snapshot.voted) return;
          send({type:'party.audience.action', id:message.id, target, reaction, sequence:++sequence});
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
      if (snapshot?.id === message.id && message.accepted &&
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
