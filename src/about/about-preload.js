'use strict';
/**
 * À propos de Lasco : modale dessinée par Desktop au-dessus de la fenêtre (vue `file:` séparée,
 * inaccessible au portail), à la place du panneau natif de macOS. Le main revérifie l'expéditeur.
 */
const { ipcRenderer } = require('electron');

const params = new URLSearchParams(globalThis.location ? globalThis.location.search : '');
const STANDALONE = params.get('standalone') === '1';

const $ = (id) => document.getElementById(id);

function close() {
  ipcRenderer.send('about-modal-close');
}

let copiedTimer = null;

window.addEventListener('DOMContentLoaded', async () => {
  if (STANDALONE) document.body.classList.add('standalone');
  const info = (await ipcRenderer.invoke('about-modal-info')) || {};
  $('name').textContent = info.name || 'Lasco';
  $('version').textContent = info.version ? `Version ${info.version}` : '';
  $('built').textContent = info.builtLabel || '';
  $('copyright').textContent = info.copyright || '';

  $('copy').onclick = async () => {
    await ipcRenderer.invoke('about-modal-copy');
    const btn = $('copy');
    btn.classList.add('copied');
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => btn.classList.remove('copied'), 1800);
  };
  $('website').onclick = () => ipcRenderer.send('about-modal-open', 'website');
  $('updates').onclick = () => ipcRenderer.send('about-modal-open', 'updates');
  $('close').onclick = close;
  $('backdrop').addEventListener('mousedown', (e) => {
    if (e.target === e.currentTarget && !STANDALONE) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  });
  requestAnimationFrame(() => document.body.classList.add('shown'));
  $('copy').focus();
});
