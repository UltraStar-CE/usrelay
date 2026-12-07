const labels = {full: 'Full client', catalog: 'Catalog', radio: 'Radio'};

export function partyActiveFromState(message, previous) {
  if (typeof message?.partyActive === 'boolean') return message.partyActive;
  if (message?.state === 'main_menu') return false;
  return typeof message?.state === 'string' && message.state.startsWith('party_') ? true : previous;
}

export function renderPartyHome(active, name) {
  const home = document.getElementById('partyHome');
  home.hidden = !active;
  home.querySelector('[data-party-name]').textContent = active ? name : '';
}

export function followCompanionView(message, current, location = window.location) {
  const {displayCode, view} = message;
  if (!/^[A-Z2-9]{4}$/.test(displayCode || '')) return false;
  if (view && (!Object.hasOwn(labels, view) || view === current)) return false;
  const path = '/' + displayCode;
  if (!view && location.pathname === path && !location.search) return false;
  location.replace(path);
  return true;
}

export function renderCompanionViews(code, policy, current) {
  const nav = document.getElementById('companionViews');
  nav.replaceChildren();
  nav.hidden = true;
  if (!/^[A-Z2-9]{4}$/.test(code || '') || !Array.isArray(policy?.enabled)) return;

  for (const view of policy.enabled) {
    if (view === current || !Object.hasOwn(labels, view)) continue;
    if (nav.childNodes.length) nav.append(' · ');
    const link = document.createElement('a');
    link.href = '/' + code + '?view=' + view;
    link.textContent = labels[view];
    nav.append(link);
  }
  nav.hidden = nav.childNodes.length === 0;
}
