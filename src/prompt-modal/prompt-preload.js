'use strict';
/**
 * Question de Lasco (src/prompt-modal) : vue `file:` séparée, inaccessible au portail et aux
 * pages web. Textes posés en `textContent`, jamais en HTML. Le main revérifie l'expéditeur.
 */
const { ipcRenderer } = require('electron');

/** Un clic arrivé juste à l'apparition (page qui fait cliquer au bon moment) n'est pas une réponse. */
const ARM_DELAY_MS = 300;

const $ = (id) => document.getElementById(id);

let answered = false;
function answer(response) {
  if (answered) return;
  answered = true;
  const input = $('check-input');
  ipcRenderer.send('prompt-modal-answer', { response, checkboxChecked: Boolean(input && input.checked) });
}

window.addEventListener('DOMContentLoaded', async () => {
  const view = await ipcRenderer.invoke('prompt-modal-info');
  if (!view) return;
  document.title = view.title;
  $('title').textContent = view.title;
  const detail = $('detail');
  detail.textContent = view.detail || '';
  if (view.detailBlock) detail.classList.add('block');
  if (view.site) {
    $('site').textContent = view.site;
    $('site').hidden = false;
  }
  if (view.icon) {
    const badge = $('badge');
    $('badge-use').setAttribute('href', `#i-${view.icon}`);
    badge.classList.add('on');
    if (view.icon === 'warning') badge.classList.add('warning');
  }
  if (view.checkbox) {
    $('check-label').textContent = view.checkbox.label;
    $('check-input').checked = view.checkbox.checked;
    $('check').hidden = false;
  }

  const actions = $('actions');
  const buttons = view.buttons.map((button, index) => {
    const el = document.createElement('button');
    el.type = 'button';
    el.textContent = button.label;
    if (button.role !== 'default') el.classList.add(button.role);
    el.disabled = true;
    el.addEventListener('click', () => answer(index));
    actions.appendChild(el);
    return el;
  });
  setTimeout(() => {
    for (const el of buttons) el.disabled = false;
    const focus = buttons[view.defaultId] || buttons[0];
    if (focus && !document.activeElement?.closest?.('.check')) focus.focus();
  }, ARM_DELAY_MS);

  $('close').onclick = () => answer(view.cancelId);
  // Un clic hors de la fenêtre ne répond pas : elle attire l'attention, comme une feuille macOS.
  $('backdrop').addEventListener('mousedown', (e) => {
    if (e.target !== e.currentTarget) return;
    document.body.classList.remove('nudge');
    void document.body.offsetWidth;
    document.body.classList.add('nudge');
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      answer(view.cancelId);
    }
  });
  requestAnimationFrame(() => document.body.classList.add('shown'));
  $('close').focus();
});
