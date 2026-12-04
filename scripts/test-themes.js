'use strict';

/** Thèmes de la fenêtre (docs/themes.md) : lecture des thèmes Chrome, état par profil. */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { normalizeChromeTheme, safeImagePath, cssAlignment, cssRepeat } = require('../src/themes/chrome-theme');
const { createThemesService, normalizeChoice } = require('../src/themes');

const THEME_ID = 'iiihlpikmpijdopbaegjibndhpgjmjfa';
const OTHER_ID = 'kbfnbcaeplbcioakkpcpgfkobkghlhen';

function themePackage(root, manifest) {
  const dir = fs.mkdtempSync(path.join(root, 'pkg-'));
  fs.mkdirSync(path.join(dir, 'images'));
  fs.writeFileSync(path.join(dir, 'images', 'ntp.png'), 'png');
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  return dir;
}

const fakeElectron = {
  nativeImage: {
    createFromPath: () => ({ isEmpty: () => true }),
  },
};

describe('thème Chrome : manifeste', () => {
  it('lit les couleurs et déduit celles qui manquent', () => {
    const theme = normalizeChromeTheme(
      { theme: { colors: { frame: [20, 40, 60], toolbar: [250, 250, 250], ntp_background: [10, 10, 10, 0.5] } } },
      { dir: '/tmp/x' },
    );
    assert.equal(theme.colors.frame, '#14283c');
    assert.equal(theme.colors.toolbar, '#fafafa');
    assert.equal(theme.dark, true);
    assert.equal(theme.toolbarDark, false);
    // Textes absents : lisibles sur leur fond.
    assert.equal(theme.colors.tabBackgroundText, '#f5f5f5');
    assert.equal(theme.colors.tabText, '#1c1c1e');
    assert.equal(theme.colors.ntpText, '#f5f5f5');
  });

  it('prend la couleur moyenne de l’image du cadre sans couleur de cadre', () => {
    const theme = normalizeChromeTheme({ theme: { images: {} } }, { dir: '/tmp/x', averageFrameColor: { r: 200, g: 100, b: 50, a: 1 } });
    assert.equal(theme.colors.frame, '#c86432');
  });

  it('remplace un texte illisible sur l’image du cadre', () => {
    // Texte gris foncé du thème sur une image sombre : texte clair.
    const theme = normalizeChromeTheme(
      { theme: { colors: { frame: [70, 130, 210], tab_background_text: [64, 64, 64], ntp_text: [0, 0, 0] }, images: { theme_frame: 'images/ntp.png', theme_ntp_background: 'images/ntp.png' } } },
      { dir: '/tmp/x', averageFrameColor: { r: 40, g: 60, b: 35, a: 1 }, averageNtpColor: { r: 30, g: 30, b: 30, a: 1 } },
    );
    assert.equal(theme.colors.tabBackgroundText, '#f5f5f5');
    assert.equal(theme.colors.frameSurface, '#283c23');
    assert.equal(theme.colors.ntpText, '#f5f5f5');
    assert.equal(theme.dark, true);
    // Texte lisible : gardé.
    const kept = normalizeChromeTheme({ theme: { colors: { frame: [255, 255, 255], tab_background_text: [10, 80, 10] } } }, { dir: '/tmp/x' });
    assert.equal(kept.colors.tabBackgroundText, '#0a500a');
  });

  it('refuse un manifeste sans thème et des couleurs invalides', () => {
    assert.equal(normalizeChromeTheme({ name: 'x' }, { dir: '/tmp' }), null);
    const theme = normalizeChromeTheme({ theme: { colors: { frame: 'red', toolbar: [1, 2] } } }, { dir: '/tmp' });
    assert.equal(theme.colors.frame, '#dee1e6');
  });

  it('ne lit que les images du paquet', () => {
    const dir = '/tmp/pkg';
    assert.equal(safeImagePath(dir, 'images/ntp.png'), path.resolve(dir, 'images/ntp.png'));
    assert.equal(safeImagePath(dir, '../secret.png'), null);
    assert.equal(safeImagePath(dir, '/etc/passwd.png'), null);
    assert.equal(safeImagePath(dir, 'https://evil.test/a.png'), null);
    assert.equal(safeImagePath(dir, 'images/script.js'), null);
  });

  it('garde des propriétés CSS sûres pour le nouvel onglet', () => {
    assert.equal(cssAlignment('bottom right'), 'bottom right');
    assert.equal(cssAlignment('top; background:url(x)'), 'center');
    assert.equal(cssRepeat('repeat-x'), 'repeat-x');
    assert.equal(cssRepeat('url(x)'), 'no-repeat');
  });
});

describe('thèmes : état par profil', () => {
  it('installe, active, remplace et retire un thème', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lasco-themes-'));
    const service = createThemesService({ electron: fakeElectron, userDataDir: root });
    let changes = 0;
    service.onChange(() => {
      changes += 1;
    });
    assert.equal(service.getState('default').choice, 'lasco');

    const dir = themePackage(root, { name: 'Spring Flowers', version: '1', theme: { colors: { frame: [10, 120, 60] }, images: { theme_ntp_background: 'images/ntp.png' } } });
    assert.equal(service.install('default', { id: THEME_ID, dir, version: '1', name: 'Spring Flowers' }).ok, true);
    assert.equal(fs.existsSync(dir), false, 'paquet déplacé dans le dossier des thèmes');
    let state = service.getState('default');
    assert.equal(state.choice, `chrome:${THEME_ID}`);
    assert.equal(state.active.name, 'Spring Flowers');
    assert.equal(state.active.colors.frame, '#0a783c');
    assert.deepEqual(state.recent, [THEME_ID]);
    // Page du store : thème listé (bouton « Supprimer »), actif.
    assert.deepEqual(service.listInstalled('default'), [{ id: THEME_ID, name: 'Spring Flowers', version: '1', active: true }]);

    // Autre profil : intact.
    assert.equal(service.getState('owner-bp_0123456789abcdef').choice, 'lasco');

    // Relu depuis le disque.
    const again = createThemesService({ electron: fakeElectron, userDataDir: root });
    assert.equal(again.getState('default').choice, `chrome:${THEME_ID}`);

    assert.equal(service.setChoice('default', 'glass').ok, true);
    assert.equal(service.getState('default').choice, 'glass');
    assert.equal(service.getState('default').active, null);
    assert.equal(service.setChoice('default', `chrome:${OTHER_ID}`).ok, false);

    // Nouvelle version : remplace l'ancienne, redevient actif.
    const v2 = themePackage(root, { name: 'Spring Flowers', version: '2', theme: { colors: { frame: [1, 2, 3] } } });
    service.install('default', { id: THEME_ID, dir: v2, version: '2', name: 'Spring Flowers' });
    state = service.getState('default');
    assert.equal(state.installed.length, 1);
    assert.equal(state.installed[0].version, '2');
    assert.equal(state.active.colors.frame, '#010203');

    assert.equal(service.uninstall('default', THEME_ID).ok, true);
    state = service.getState('default');
    assert.equal(state.choice, 'lasco');
    assert.equal(state.installed.length, 0);
    assert.equal(changes, 4);
  });

  it('refuse un paquet qui n’est pas un thème', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lasco-themes-'));
    const service = createThemesService({ electron: fakeElectron, userDataDir: root });
    const dir = themePackage(root, { name: 'Not a theme', version: '1' });
    assert.equal(service.install('default', { id: THEME_ID, dir, version: '1' }).error, 'not_a_theme');
    assert.equal(service.install('default', { id: '../x', dir, version: '1' }).error, 'invalid_id');
  });

  it('normalise le choix', () => {
    assert.equal(normalizeChoice('glass'), 'glass');
    assert.equal(normalizeChoice(`chrome:${THEME_ID}`), `chrome:${THEME_ID}`);
    assert.equal(normalizeChoice('chrome:../../x'), 'lasco');
    assert.equal(normalizeChoice(null), 'lasco');
  });
});
