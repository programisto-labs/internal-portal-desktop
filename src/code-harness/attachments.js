'use strict';

/**
 * Pièces jointes d'une demande à un harnais (capture d'écran, PDF…), envoyées par la page du portail.
 *
 * - La page ne donne qu'une URL de téléchargement courte (lien signé du stockage Lasco), jamais un chemin.
 * - Desktop télécharge chaque fichier dans un dossier temporaire à lui, hors du projet (rien n'entre dans git),
 *   puis ajoute les chemins à la consigne : le harnais lit le fichier lui-même (Claude Code lit une image par
 *   son chemin).
 * - 5 fichiers, 10 Mo chacun ; https seulement (http accepté pour une adresse locale, stockage de dev).
 * - Dossier supprimé au plus tard 24 h après (`cleanupStaleAttachments`, au démarrage du runner).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const MAX_FILES = 5;
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const DIR_PREFIX = 'lasco-harness-files-';
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function allowedUrl(raw) {
  let url;
  try {
    url = new URL(String(raw ?? ''));
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.protocol === 'https:') return url;
  if (url.protocol === 'http:' && LOOPBACK.has(url.hostname)) return url;
  return null;
}

/** Nom de fichier sûr : jamais de dossier, de chemin relatif ni de caractère de contrôle. */
function safeName(raw, index) {
  const base = path.basename(String(raw ?? '')).replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, '_').trim();
  const cleaned = base.replace(/^\.+/, '').slice(0, 120);
  return cleaned || `fichier-${index + 1}`;
}

/** Valide la liste reçue de la page ; `null` sans pièce jointe, `{ error }` si elle est refusée. */
function parseAttachments(raw) {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) return { error: 'Pièces jointes invalides.' };
  if (raw.length === 0) return null;
  if (raw.length > MAX_FILES) return { error: `${MAX_FILES} fichiers au plus.` };
  const items = [];
  for (const [index, item] of raw.entries()) {
    const url = allowedUrl(item && item.url);
    if (!url) return { error: 'Adresse de fichier refusée.' };
    items.push({ url: url.toString(), name: safeName(item.name, index) });
  }
  return { items };
}

async function readCapped(response) {
  const declared = Number(response.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > MAX_BYTES) throw new Error('too_large');
  const reader = response.body && response.body.getReader ? response.body.getReader() : null;
  if (!reader) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > MAX_BYTES) throw new Error('too_large');
    return buffer;
  }
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new Error('too_large');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

/**
 * Télécharge les pièces jointes dans un dossier temporaire neuf.
 * Renvoie `{ dir, files: [{ name, path }] }` ou `{ error }` (rien n'est gardé en cas d'échec).
 */
async function stageAttachments(items, { fetchImpl = fetch, tmpRoot = os.tmpdir() } = {}) {
  const dir = fs.mkdtempSync(path.join(tmpRoot, DIR_PREFIX));
  try {
    const files = [];
    const used = new Set();
    for (const item of items) {
      let response;
      try {
        response = await fetchImpl(item.url, { redirect: 'error' });
      } catch {
        throw new Error('download_failed');
      }
      if (!response.ok) throw new Error('download_failed');
      const buffer = await readCapped(response);
      if (buffer.length === 0) throw new Error('download_failed');
      let name = item.name;
      if (used.has(name.toLowerCase())) name = `${crypto.randomBytes(3).toString('hex')}-${name}`;
      used.add(name.toLowerCase());
      const target = path.join(dir, name);
      fs.writeFileSync(target, buffer, { flag: 'wx', mode: 0o600 });
      files.push({ name, path: target });
    }
    return { dir, files };
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true });
    return {
      error:
        error && error.message === 'too_large'
          ? 'Fichier trop volumineux (10 Mo au plus).'
          : 'Impossible de télécharger une pièce jointe.',
    };
  }
}

/** Consigne complétée des chemins des fichiers joints. */
function promptWithAttachments(prompt, files) {
  if (!files || files.length === 0) return prompt;
  const lines = files.map((file) => `- ${file.path}`);
  return `${prompt}\n\nFichiers joints par la personne (à lire avant de répondre) :\n${lines.join('\n')}`;
}

/** Supprime les dossiers de pièces jointes de plus de 24 h. */
function cleanupStaleAttachments({ tmpRoot = os.tmpdir(), now = Date.now() } = {}) {
  let entries = [];
  try {
    entries = fs.readdirSync(tmpRoot, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(DIR_PREFIX)) continue;
    const full = path.join(tmpRoot, entry.name);
    try {
      if (now - fs.statSync(full).mtimeMs > MAX_AGE_MS) fs.rmSync(full, { recursive: true, force: true });
    } catch {
      // Dossier déjà parti : rien à faire.
    }
  }
}

module.exports = {
  MAX_FILES,
  MAX_BYTES,
  parseAttachments,
  stageAttachments,
  promptWithAttachments,
  cleanupStaleAttachments,
};
