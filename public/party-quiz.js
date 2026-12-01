export function createPartyQuiz({panel, send, onSeal, onUnseal, clock = () => performance.now(),
  requestId = () => globalThis.crypto?.randomUUID?.() ||
    ('guess_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2))}) {
  const form = panel.querySelector('form');
  const status = panel.querySelector('[role=status]');
  const timerLabel = panel.querySelector('[role=timer]');
  const button = form.querySelector('button');
  const fields = ['artist', 'title'];
  const inputs = Object.fromEntries(fields.map(field => [field, form.elements.namedItem(field)]));
  let view, pending, timer, deadline = 0;
  const sealed = () => view?.phase === 'open' || view?.phase === 'closed';

  function reset() {
    clearTimeout(timer);
    panel.hidden = true;
    panel.parentElement.classList.remove('quiz-visible');
    view = pending = undefined;
    deadline = 0;
    for (const field of fields) {
      inputs[field].value = '';
      inputs[field].placeholder = '';
    }
  }

  function paint() {
    clearTimeout(timer);
    if (!view) return;
    panel.hidden = false;
    panel.parentElement.classList.add('quiz-visible');
    const remaining = Math.max(0, deadline - clock());
    const editable = view.eligible && view.phase === 'open' && remaining > 0;
    form.hidden = view.phase === 'reveal' || !view.eligible;
    for (const field of fields) {
      const input = inputs[field];
      const locked = view.lockedFields.includes(field);
      input.closest('label').hidden = !view.fields.includes(field);
      input.disabled = !editable || locked;
      input.placeholder = locked ? 'Answer accepted' : '';
      input.closest('label').querySelector('output').textContent = locked ? '✓ Correct' : '';
    }
    button.disabled = !editable || Boolean(pending) ||
      fields.every(field => inputs[field].disabled || !inputs[field].value.trim());
    timerLabel.hidden = !editable;
    if (view.phase === 'reveal') status.textContent = fields.map(field => view.answer?.[field]).filter(Boolean).join(' - ');
    else if (!editable) status.textContent = remaining && !view.eligible ? 'Waiting for the reveal' : 'Guessing closed. Waiting for the reveal.';
    else {
      status.textContent = '';
      timerLabel.textContent = Math.ceil(remaining / 1000) + ' seconds left';
      timer = setTimeout(paint, Math.min(1000, remaining));
    }
  }

  form.addEventListener('input', paint);
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!view || button.disabled || clock() >= deadline) return;
    const answers = {};
    for (const field of fields)
      if (!inputs[field].disabled && inputs[field].value.trim()) answers[field] = inputs[field].value.trim();
    if (!Object.keys(answers).length) return;
    const id = requestId();
    if (send({type:'party.quiz.guess', quizId:view.quizId, requestId:id, fields:answers})) {
      pending = id;
      paint();
    }
  });

  return {reset, get sealed() { return sealed(); }, handle(message) {
    if (message.type === 'party.quiz.state') {
      const wasSealed = sealed();
      if (message.phase === 'clear') {
        if (view?.quizId !== message.quizId) return true;
        reset();
        if (wasSealed) onUnseal?.();
        return true;
      }
      if (view?.quizId !== message.quizId) reset();
      const nextDeadline = clock() + Number(message.remainingMs || 0);
      deadline = deadline ? Math.min(deadline, nextDeadline) : nextDeadline;
      view = {...message, fields:message.fields || [], lockedFields:message.lockedFields || []};
      if (!wasSealed && sealed()) onSeal?.();
      else if (wasSealed && !sealed()) onUnseal?.();
      paint();
      return true;
    }
    if (message.type === 'party.quiz.result') {
      if (view?.quizId === message.quizId) {
        if (pending === message.requestId) pending = undefined;
        view.lockedFields = [...new Set([...view.lockedFields, ...(message.lockedFields || [])])];
        paint();
      }
      return true;
    }
    return false;
  }};
}
