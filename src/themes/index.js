'use strict';

/**
 * Apparence de la fenêtre par profil de navigation (docs/themes.md) : thème Lasco, Verre, ou un
 * thème du Chrome Web Store.
 *
 * `userData/themes/<profil>/state.json` : `{ choice: 'lasco' | 'glass' | 'chrome:<id>',
 * installed: [{ id, name, version, dir, installedAt, usedAt }] }`, paquets dans
 * `userData/themes/<profil>/<id>/<version>/`.
 *
 * La coquille ne lit jamais un fichier : les images lui arrivent en data URL (`getState`), en
 * mémoire. Installer un thème le rend actif, comme dans Chrome.
 */

const fs = require('fs');
const path = require('path');
const { normalizeChromeTheme } = require('./chrome-theme');
const { sanitizeProfileId } = require('../extensions/registry');

const CHOICES_BUILTIN = new Set(['lasco', 'glass']);
const MAX_INSTALLED = 30;
/** Image servie à la coquille : réduite au-delà (une image d'écran 4K pèse vite 10 Mo). */
const MAX_IMAGE_WIDTH = 2560;
const PREVIEW_WIDTH = 360;
const RECENT_COUNT = 3;

function isThemeId(value) {
  return typeof value === 'string' && /^[a-p]{32}$/.test(value);
}

function normalizeChoice(value) {
  if (CHOICES_BUILTIN.has(value)) return value;
  if (typeof value === 'string' && value.startsWith('chrome:') && isThemeId(value.slice(7))) return value;
  return 'lasco';
}

function createThemesService({ electron, userDataDir }) {
  const { nativeImage } = electron;
  const rootDir = path.join(userDataDir, 'themes');
  const states = new Map();
  /** Cache des thèmes prêts pour la coquille : `<dir>` → { theme, images, preview }. */
  const rendered = new Map();
  const listeners = new Set();

  function profileDir(profileId) {
    return path.join(rootDir, sanitizeProfileId(profileId));
  }

  function load(profileId) {
    const key = sanitizeProfileId(profileId);
    if (states.has(key)) return states.get(key);
    const state = { choice: 'lasco', installed: [] };
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(profileDir(key), 'state.json'), 'utf8'));
      state.choice = normalizeChoice(raw && raw.choice);
      for (const item of Array.isArray(raw && raw.installed) ? raw.installed : []) {
        if (!item || !isThemeId(item.id) || typeof item.dir !== 'string') continue;
        if (!fs.existsSync(path.join(item.dir, 'manifest.json'))) continue;
        state.installed.push({
          id: item.id,
          name: typeof item.name === 'string' ? item.name.slice(0, 120) : item.id,
          version: typeof item.version === 'string' ? item.version : '',
          dir: item.dir,
          installedAt: Number(item.installedAt) || Date.now(),
          usedAt: Number(item.usedAt) || Number(item.installedAt) || Date.now(),
        });
      }
    } catch (_) {
      // Pas encore de thème : apparence Lasco.
    }
    if (state.choice.startsWith('chrome:') && !state.installed.some((t) => `chrome:${t.id}` === state.choice)) {
      state.choice = 'lasco';
    }
    states.set(key, state);
    return state;
  }

  function save(profileId) {
    const key = sanitizeProfileId(profileId);
    const state = load(key);
    const dir = profileDir(key);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'state.json');
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, choice: state.choice, installed: state.installed }, null, 2));
    fs.renameSync(tmp, file);
  }

  function emit(profileId) {
    for (const listener of listeners) {
      try {
        listener({ profileId: sanitizeProfileId(profileId) });
      } catch (_) {
        // Abonné en erreur : ignoré.
      }
    }
  }

  // --- Images ---

  function readImage(file) {
    try {
      const image = nativeImage.createFromPath(file);
      return image && !image.isEmpty() ? image : null;
    } catch (_) {
      return null;
    }
  }

  function averageColor(image) {
    if (!image) return null;
    try {
      const bitmap = image.resize({ width: 1, height: 1, quality: 'good' }).toBitmap();
      // BGRA sur macOS et Windows.
      return { r: bitmap[2], g: bitmap[1], b: bitmap[0], a: 1 };
    } catch (_) {
      return null;
    }
  }

  function dataUrl(image, { maxWidth = MAX_IMAGE_WIDTH, jpeg = false } = {}) {
    if (!image) return null;
    const size = image.getSize();
    const scaled = size.width > maxWidth ? image.resize({ width: maxWidth, quality: 'good' }) : image;
    if (jpeg) return `data:image/jpeg;base64,${scaled.toJPEG(82).toString('base64')}`;
    return scaled.toDataURL();
  }

  function readManifest(dir) {
    return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8').replace(/^﻿/, ''));
  }

  /** Thème prêt pour la coquille (images en data URL), gardé en mémoire par dossier. */
  function render(entry) {
    const cached = rendered.get(entry.dir);
    if (cached) return cached;
    const manifest = readManifest(entry.dir);
    const raw = normalizeChromeTheme(manifest, { dir: entry.dir });
    if (!raw) return null;
    const imgs = {};
    for (const [key, file] of Object.entries(raw.images)) imgs[key] = readImage(file);
    const theme = normalizeChromeTheme(manifest, {
      dir: entry.dir,
      averageFrameColor: averageColor(imgs.frame),
      averageNtpColor: averageColor(imgs.ntpBackground),
    });
    const images = {};
    for (const [key, image] of Object.entries(imgs)) {
      // Le fond du nouvel onglet est une photo : JPEG, bien plus léger que le PNG d'origine.
      images[key] = dataUrl(image, { jpeg: key === 'ntpBackground' });
    }
    const preview = {
      ntpBackground: dataUrl(imgs.ntpBackground, { maxWidth: PREVIEW_WIDTH, jpeg: true }),
      frame: dataUrl(imgs.frame, { maxWidth: PREVIEW_WIDTH }),
    };
    const result = { theme: { ...theme, images }, preview };
    rendered.set(entry.dir, result);
    return result;
  }

  function summary(entry) {
    let preview = null;
    let colors = null;
    let dark = false;
    try {
      const out = render(entry);
      if (out) {
        preview = out.preview;
        colors = out.theme.colors;
        dark = out.theme.dark;
      }
    } catch (_) {
      // Paquet illisible : listé sans aperçu.
    }
    return { id: entry.id, name: entry.name, version: entry.version, installedAt: entry.installedAt, usedAt: entry.usedAt, colors, dark, preview };
  }

  // --- API ---

  /**
   * État du profil. `active` : thème Chrome actif avec ses images ; `installed` : tous les thèmes
   * (aperçus réduits), les plus récemment utilisés d'abord ; `recent` : leurs 3 premiers identifiants.
   */
  function getState(profileId) {
    const state = load(profileId);
    const installed = [...state.installed].sort((a, b) => b.usedAt - a.usedAt);
    let active = null;
    if (state.choice.startsWith('chrome:')) {
      const entry = installed.find((t) => `chrome:${t.id}` === state.choice);
      try {
        const out = entry ? render(entry) : null;
        if (out) active = { id: entry.id, name: entry.name, ...out.theme };
      } catch (error) {
        console.warn('[themes] cannot read theme', entry && entry.id, error && error.message);
      }
    }
    return {
      ok: true,
      choice: active || !state.choice.startsWith('chrome:') ? state.choice : 'lasco',
      active,
      installed: installed.map(summary),
      recent: installed.slice(0, RECENT_COUNT).map((t) => t.id),
    };
  }

  function setChoice(profileId, choice) {
    const state = load(profileId);
    const next = normalizeChoice(choice);
    if (next.startsWith('chrome:')) {
      const entry = state.installed.find((t) => `chrome:${t.id}` === next);
      if (!entry) return { ok: false, error: 'unknown-theme' };
      entry.usedAt = Date.now();
    }
    state.choice = next;
    save(profileId);
    emit(profileId);
    return { ok: true, choice: next };
  }

  /**
   * Paquet téléchargé et vérifié (`dir`, à déplacer) → thème installé et actif.
   * Une nouvelle version d'un thème déjà installé remplace l'ancienne.
   */
  function install(profileId, { id, dir, version, name }) {
    if (!isThemeId(id)) return { ok: false, error: 'invalid_id' };
    const manifest = readManifest(dir);
    if (!normalizeChromeTheme(manifest, { dir })) return { ok: false, error: 'not_a_theme' };
    const state = load(profileId);
    const target = path.join(profileDir(profileId), id, String(version || '0').replace(/[^0-9a-zA-Z._-]/g, '_'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.rmSync(target, { recursive: true, force: true });
    try {
      fs.renameSync(dir, target);
    } catch (_) {
      fs.cpSync(dir, target, { recursive: true });
      fs.rmSync(dir, { recursive: true, force: true });
    }
    const previous = state.installed.find((t) => t.id === id);
    if (previous && previous.dir !== target) {
      rendered.delete(previous.dir);
      fs.rmSync(previous.dir, { recursive: true, force: true });
    }
    const now = Date.now();
    state.installed = [
      { id, name: String(name || id).slice(0, 120), version: String(version || ''), dir: target, installedAt: previous ? previous.installedAt : now, usedAt: now },
      ...state.installed.filter((t) => t.id !== id),
    ].slice(0, MAX_INSTALLED);
    state.choice = `chrome:${id}`;
    save(profileId);
    emit(profileId);
    return { ok: true, id, name };
  }

  function uninstall(profileId, id) {
    const state = load(profileId);
    const entry = state.installed.find((t) => t.id === id);
    if (!entry) return { ok: false, error: 'unknown-theme' };
    state.installed = state.installed.filter((t) => t.id !== id);
    if (state.choice === `chrome:${id}`) state.choice = 'lasco';
    rendered.delete(entry.dir);
    fs.rmSync(path.join(profileDir(profileId), id), { recursive: true, force: true });
    save(profileId);
    emit(profileId);
    return { ok: true };
  }

  /** Thèmes installés, sans lire les images (page du Chrome Web Store). */
  function listInstalled(profileId) {
    const state = load(profileId);
    return state.installed.map((t) => ({ id: t.id, name: t.name, version: t.version, active: state.choice === `chrome:${t.id}` }));
  }

  /** Choix du profil, sans lire les images (matière de la fenêtre). */
  function getChoice(profileId) {
    return load(profileId).choice;
  }

  function isInstalled(profileId, id) {
    return load(profileId).installed.some((t) => t.id === id);
  }

  return {
    getState,
    setChoice,
    install,
    uninstall,
    isInstalled,
    getChoice,
    listInstalled,
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

let shared = null;

function getThemesService(options) {
  if (!shared) shared = createThemesService(options);
  return shared;
}

module.exports = { createThemesService, getThemesService, normalizeChoice };
