// The assistant with the cat face. The conversation lives only on this page and is gone when it is closed.
import { h, api, setAskTab, setAskShown } from './lib.js';

export async function startAssistant() {
  const state = await api('/api/assistant').catch(() => null);
  if (!state?.enabled) return;
  const messages = [];
  const log = h('div', { class: 'chat', 'aria-live': 'polite' });
  const input = h('input', { maxlength: '500', placeholder: 'Ask about our items', 'aria-label': 'Your question', required: true });
  const send = h('button', { type: 'submit' }, 'Ask');
  const say = (text, mine, items = []) => {
    log.append(h('div', { class: `msg ${mine ? 'mine' : ''}` }, h('div', {}, h('div', { class: 'pre' }, text),
      items.map((i) => h('div', {}, h('a', { href: `#/item/${i.id}` }, `${i.title} · KES ${i.price.toLocaleString('en-KE')}`))))));
    log.scrollTop = log.scrollHeight;
  };
  const panel = h('section', { class: 'assistant-panel', 'aria-label': 'Shop assistant', hidden: true },
    h('div', { class: 'row' }, h('strong', { class: 'grow' }, 'Ask the assistant'), h('button', { type: 'button', class: 'ghost', onclick: () => open(false) }, 'Close')),
    h('p', { class: 'muted' }, 'An AI helper. It can make mistakes. Do not type passwords, PINs or personal details.'),
    log,
    h('form', { class: 'row', onsubmit: async (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text || send.disabled) return;
      input.value = '';
      send.disabled = true;
      say(text, true);
      messages.push({ role: 'user', content: text });
      try {
        const r = await api('/api/assistant', { method: 'POST', body: { messages: messages.slice(-8) } });
        messages.push({ role: 'assistant', content: r.reply });
        say(r.reply, false, r.items);
      } catch (err) {
        messages.pop();
        say(err.message, false);
      }
      send.disabled = false;
      input.focus();
    } }, h('div', { class: 'grow' }, input), send));
  const bubble = h('button', { type: 'button', class: 'assistant-bubble', onclick: () => open(true) });
  const cat = h('button', { type: 'button', class: 'assistant-cat', 'aria-label': 'Ask the assistant', onclick: () => open(panel.hidden) },
    h('img', { src: '/img/cat.svg', alt: '' }));
  function open(yes) {
    panel.hidden = !yes;
    setAskShown(yes);
    bubble.hidden = true;
    if (!yes) return;
    if (!log.children.length) say('Hello. What are you looking for?', false);
    input.focus();
  }
  // Always visible under the cat, even after the speech bubble has gone.
  const hint = h('button', { type: 'button', class: 'assistant-hint', onclick: () => open(true) }, "Can't find what you're looking for? Let me help");
  window.addEventListener('hashchange', () => { panel.hidden = true; setAskShown(false); }); // out of the way on a new page
  // Tapping anywhere outside the assistant closes it, not only its Close button. (Its own button, the cat and the phone tab open it.)
  document.addEventListener('click', (e) => {
    if (panel.hidden || e.target.closest('.assistant, #tabbar')) return;
    open(false);
  });
  bubble.textContent = state.offHours ? 'It is off hours. I can help you: ask the assistant.' : 'Ask the assistant for help';
  document.body.append(h('div', { class: 'assistant' }, panel, bubble, cat, hint));
  setAskTab(() => open(panel.hidden)); // on phones the cat lives in the bottom bar
  setTimeout(() => { bubble.hidden = true; }, 12000); // get out of the way of the page
}
