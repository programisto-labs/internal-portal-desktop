'use strict';

/**
 * Thème du Chrome Web Store (manifeste `theme`) : lecture et normalisation (docs/themes.md).
 *
 * Un thème n'a aucun code : des couleurs, des images du paquet, des teintes et quelques propriétés.
 * On n'en garde que ce que la coquille sait dessiner (cadre, barre d'outils, onglets, favoris,
 * nouvel onglet). Fonctions pures, sans Electron.
 */

const path = require('path');

/** Couleurs Chrome lues → clés de Lasco. */
const COLOR_KEYS = {
  frame: 'frame',
  frame_inactive: 'frameInactive',
  toolbar: 'toolbar',
  tab_text: 'tabText',
  tab_background_text: 'tabBackgroundText',
  background_tab: 'backgroundTab',
  bookmark_text: 'bookmarkText',
  toolbar_text: 'toolbarText',
  toolbar_button_icon: 'toolbarIcon',
  omnibox_background: 'omniboxBackground',
  omnibox_text: 'omniboxText',
  ntp_background: 'ntpBackground',
  ntp_text: 'ntpText',
  ntp_link: 'ntpLink',
};

/** Images Chrome lues → clés de Lasco. */
const IMAGE_KEYS = {
  theme_frame: 'frame',
  theme_toolbar: 'toolbar',
  theme_tab_background: 'tabBackground',
  theme_ntp_background: 'ntpBackground',
};

const MAX_IMAGE_PATH = 512;

function clampByte(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(255, n));
}

/** `[r, g, b]` ou `[r, g, b, a]` (a de 0 à 1) → `{ r, g, b, a }`, sinon null. */
function parseColor(value) {
  if (!Array.isArray(value) || value.length < 3) return null;
  const [r, g, b] = value.slice(0, 3).map(clampByte);
  if (r === null || g === null || b === null) return null;
  let a = value.length > 3 ? Number(value[3]) : 1;
  if (!Number.isFinite(a)) a = 1;
  return { r, g, b, a: Math.max(0, Math.min(1, a)) };
}

function toHex({ r, g, b }) {
  return `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
}

/** Luminance relative WCAG (0 noir, 1 blanc). */
function luminance({ r, g, b }) {
  const lin = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function isDark(color) {
  return luminance(color) < 0.36;
}

/** Texte lisible sur `background` quand le thème n'en donne pas. */
function readableOn(background) {
  return isDark(background) ? { r: 245, g: 245, b: 245, a: 1 } : { r: 28, g: 28, b: 30, a: 1 };
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Texte du thème gardé s'il se lit sur son fond (contraste ≥ 3), sinon texte lisible. Le fond
 * effectif d'une zone avec image est la couleur moyenne de l'image : le cadre Lasco (barre
 * latérale) est bien plus grand que la barre d'onglets de Chrome.
 */
function keepReadable(text, background) {
  if (text && contrast(text, background) >= 3) return text;
  return readableOn(background);
}

/**
 * Chemin d'image du paquet, relatif et confiné au dossier du thème. Rien hors du paquet,
 * jamais une URL.
 */
function safeImagePath(dir, value) {
  if (typeof value !== 'string' || !value || value.length > MAX_IMAGE_PATH) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) || path.isAbsolute(value)) return null;
  const resolved = path.resolve(dir, value);
  const root = path.resolve(dir) + path.sep;
  if (!resolved.startsWith(root)) return null;
  if (!/\.(png|jpe?g|webp|gif|bmp)$/i.test(resolved)) return null;
  return resolved;
}

/** `"bottom right"`, `"center"` → position CSS sûre. */
function cssAlignment(value) {
  const words = String(value || '')
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => ['top', 'bottom', 'left', 'right', 'center'].includes(w))
    .slice(0, 2);
  return words.length ? words.join(' ') : 'center';
}

function cssRepeat(value) {
  const v = String(value || '').toLowerCase();
  return ['repeat', 'repeat-x', 'repeat-y', 'no-repeat'].includes(v) ? v : 'no-repeat';
}

/**
 * Manifeste → thème normalisé. `dir` : dossier du paquet (chemins d'images absolus, vérifiés).
 * Les couleurs absentes sont déduites : cadre ← barre d'outils ← fond du nouvel onglet ;
 * textes ← contraste du fond. `averageFrameColor` (facultatif) : couleur moyenne de l'image
 * du cadre, calculée par l'appelant.
 */
function normalizeChromeTheme(manifest, { dir, averageFrameColor = null, averageNtpColor = null } = {}) {
  const raw = manifest && typeof manifest.theme === 'object' && manifest.theme ? manifest.theme : null;
  if (!raw) return null;
  const colors = {};
  const sourceColors = raw.colors && typeof raw.colors === 'object' ? raw.colors : {};
  for (const [chromeKey, key] of Object.entries(COLOR_KEYS)) {
    const color = parseColor(sourceColors[chromeKey]);
    if (color) colors[key] = color;
  }
  const images = {};
  const sourceImages = raw.images && typeof raw.images === 'object' ? raw.images : {};
  for (const [chromeKey, key] of Object.entries(IMAGE_KEYS)) {
    const file = dir ? safeImagePath(dir, sourceImages[chromeKey]) : null;
    if (file) images[key] = file;
  }
  const props = raw.properties && typeof raw.properties === 'object' ? raw.properties : {};

  const frame = colors.frame || averageFrameColor || colors.toolbar || colors.ntpBackground || { r: 222, g: 225, b: 230, a: 1 };
  const toolbar = colors.toolbar || frame;
  const ntpBackground = colors.ntpBackground || averageNtpColor || toolbar;
  // Fond réellement vu sous le texte : l'image quand il y en a une.
  const frameSurface = (images.frame && averageFrameColor) || frame;
  const ntpSurface = (images.ntpBackground && averageNtpColor) || ntpBackground;
  const resolved = {
    frame,
    frameInactive: colors.frameInactive || frame,
    toolbar,
    tabText: keepReadable(colors.tabText || colors.toolbarText, toolbar),
    tabBackgroundText: keepReadable(colors.tabBackgroundText, frameSurface),
    bookmarkText: keepReadable(colors.bookmarkText || colors.toolbarText, toolbar),
    toolbarText: keepReadable(colors.toolbarText || colors.tabText, toolbar),
    toolbarIcon: keepReadable(colors.toolbarIcon || colors.toolbarText || colors.tabText, toolbar),
    omniboxBackground: colors.omniboxBackground || null,
    omniboxText: colors.omniboxText || null,
    ntpBackground,
    ntpText: keepReadable(colors.ntpText, ntpSurface),
    ntpLink: keepReadable(colors.ntpLink || colors.ntpText, ntpSurface),
    // Couleur moyenne réellement vue (image comprise) : base des teintes dérivées de la coquille.
    frameSurface,
    ntpSurface,
  };
  const hex = {};
  for (const [key, value] of Object.entries(resolved)) hex[key] = value ? toHex(value) : null;
  return {
    colors: hex,
    dark: isDark(frameSurface),
    toolbarDark: isDark(toolbar),
    images,
    ntp: {
      alignment: cssAlignment(props.ntp_background_alignment),
      repeat: cssRepeat(props.ntp_background_repeat),
    },
  };
}

module.exports = { normalizeChromeTheme, parseColor, toHex, luminance, isDark, safeImagePath, cssAlignment, cssRepeat };
