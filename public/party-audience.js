export function createPartyAudience({panel, send}) {
  const document = panel.ownerDocument;
  let snapshot, sequence = Date.now() * 1000, timer;
  const reset = () => {
    clearTimeout(timer);
    panel.replaceChildren();
    panel.hidden = true;
    delete panel.dataset.kind;
    snapshot = null;
  };
  return {reset, handle(message) {
    if (message.type === 'party.audience.ack') {
      if (snapshot?.id === message.id && message.accepted &&
          ['vote', 'challenge'].includes(snapshot.kind)) {
        for (const button of panel.querySelectorAll('button')) button.disabled = true;
        panel.firstElementChild.textContent = 'Vote recorded';
      }
      return true;
    }
    if (message.type !== 'party.audience.state') return false;
    reset();
    if (!message.eligible || !message.remainingMs) return true;
    snapshot = message;
    panel.dataset.kind = message.kind;
    const title = document.createElement('h3');
    title.textContent = message.voted ? 'Vote recorded' : {
      vote:'Audience Choice', tap:'Rapid Tap', reaction:'Cheer for a singer',
      challenge:'Vote to hide lyrics for the next phrase', cheer:'Cheer for a team'
    }[message.kind];
    panel.append(title);
    message.targets.forEach((label, target) => {
      const choices = ['reaction', 'cheer'].includes(message.kind) ?
        [['heart','♥','Heart'], ['thumb','👍','Thumbs up'], ['clap','👏','Clap']] : [['', '']];
      for (const [reaction, icon, description] of choices) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = icon ? `${label} ${icon}` : label;
        if (description) button.setAttribute('aria-label', `${description} for ${label}`);
        button.disabled = message.voted;
        if (message.kind === 'tap') button.style.minHeight = '3rem';
        button.onclick = () => send({type:'party.audience.action', id:message.id, target, reaction, sequence:++sequence});
        panel.append(button);
      }
    });
    panel.hidden = false;
    timer = setTimeout(reset, message.remainingMs);
    return true;
  }};
}
