'use strict';

/**
 * Sélecteur de partage d'écran (screen-share-picker.html) : textes posés par textContent, miniatures en
 * data: (CSP), le processus principal ne retient qu'un identifiant qu'il a lui-même proposé.
 */
const { ipcRenderer } = require('electron');

const CHANNEL = 'lasco-screen-share-picker';
let selected = '';
/** Onglet affiché : `screen` (écrans) ou `window` (fenêtres). */
let tab = 'screen';
let lastState = null;

function send(action, extra) {
  ipcRenderer.send(CHANNEL, { action, ...(extra || {}) });
}

function render(state) {
  const s = state && typeof state === 'object' ? state : {};
  const t = s.texts || {};
  const $ = (id) => document.getElementById(id);
  document.title = t.title || 'Lasco';
  $('title').textContent = t.title || '';
  $('subtitle').textContent = String(t.subtitle || '').replace('{site}', String(s.site || ''));
  $('tab-screen').textContent = t.screens || '';
  $('tab-window').textContent = t.windows || '';
  $('share').textContent = t.share || '';
  $('cancel').textContent = t.cancel || '';
  $('audio-label').textContent = t.audio || '';
  $('audio-row').hidden = !s.audioAvailable;
  $('notice').hidden = !s.needsScreenPermission;
  $('notice-text').textContent = t.permission || '';
  $('open-settings').textContent = t.openSettings || '';

  const sources = Array.isArray(s.sources) ? s.sources : [];
  // Pas d'écran listé (rare) : l'onglet des fenêtres.
  if (tab === 'screen' && !sources.some((src) => src.kind === 'screen')) tab = 'window';
  for (const kind of ['screen', 'window']) {
    const list = $(kind === 'screen' ? 'screens' : 'windows');
    const items = sources.filter((src) => src.kind === kind);
    const shown = kind === tab;
    $(kind === 'screen' ? 'screens-section' : 'windows-section').hidden = !shown;
    $(`tab-${kind}`).setAttribute('aria-selected', String(shown));
    if (shown) {
      $('empty').hidden = items.length > 0;
      $('empty').textContent = t.empty || '';
    }
    list.replaceChildren(
      ...items.map((src) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'source';
        button.setAttribute('role', 'listitem');
        button.setAttribute('aria-pressed', 'false');
        button.dataset.id = src.id;
        const thumb = document.createElement('div');
        thumb.className = 'thumb';
        if (typeof src.thumbnail === 'string' && src.thumbnail.startsWith('data:image/')) {
          thumb.style.backgroundImage = `url("${src.thumbnail}")`;
        }
        const name = document.createElement('span');
        name.className = 'name';
        name.textContent = String(src.name || '');
        button.title = String(src.name || '');
        button.append(thumb, name);
        button.addEventListener('click', () => select(src.id));
        button.addEventListener('dblclick', () => {
          select(src.id);
          share();
        });
        return button;
      }),
    );
  }
  const first = document.querySelector(`#${tab === 'screen' ? 'screens' : 'windows'} .source`);
  if (first) first.focus();
}

function showTab(kind) {
  if (kind === tab) return;
  tab = kind;
  // La source choisie reste choisie ; elle n'est juste plus affichée.
  render(lastState);
  if (selected) select(selected);
}

function select(id) {
  selected = id;
  for (const el of document.querySelectorAll('.source')) el.setAttribute('aria-pressed', String(el.dataset.id === id));
  document.getElementById('share').disabled = !selected;
}

function share() {
  if (!selected) return;
  send('share', { id: selected, audio: document.getElementById('audio').checked });
}

window.addEventListener('DOMContentLoaded', () => {
  document.getElementById('share').addEventListener('click', share);
  document.getElementById('cancel').addEventListener('click', () => send('cancel'));
  document.getElementById('open-settings').addEventListener('click', () => send('open-settings'));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') send('cancel');
    if (event.key === 'Enter' && selected) share();
  });
  document.getElementById('tab-screen').addEventListener('click', () => showTab('screen'));
  document.getElementById('tab-window').addEventListener('click', () => showTab('window'));
  ipcRenderer.on(`${CHANNEL}-state`, (_event, state) => {
    lastState = state;
    render(state);
  });
  send('ready');
});
