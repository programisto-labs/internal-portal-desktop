'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { isIpcAllowed } = require('../src/security/ipc-gate');
const { parseStoreReference } = require('../src/extensions/store-client');
const {
  WEBSTORE_IPC_CHANNELS,
  isChromeWebStoreUrl,
  extensionIdFromStorePage,
  isInstallButtonLabel,
  shouldTakeOverInstallButton,
  webstoreIpcDecision,
} = require('../src/extensions/webstore-ipc');

const ADBLOCK = 'gighmmpiobklfepjocnamgkkbiglidom';
const DETAIL = `https://chromewebstore.google.com/detail/adblock-—-block-ads-acros/${ADBLOCK}`;

describe('origine du Chrome Web Store', () => {
  it('accepte seulement https://chromewebstore.google.com', () => {
    assert.equal(isChromeWebStoreUrl(DETAIL), true);
    assert.equal(isChromeWebStoreUrl('https://chromewebstore.google.com'), true);
    assert.equal(isChromeWebStoreUrl('https://chromewebstore.google.com/category/extensions'), true);
    assert.equal(isChromeWebStoreUrl('http://chromewebstore.google.com/detail/x'), false);
    assert.equal(isChromeWebStoreUrl('https://chrome.google.com/webstore/detail/x'), false);
    // L'ancien test par préfixe laissait passer un hôte qui commence pareil.
    assert.equal(isChromeWebStoreUrl('https://chromewebstore.google.com.evil.test/detail/x'), false);
    assert.equal(isChromeWebStoreUrl('https://evil.test/?next=https://chromewebstore.google.com'), false);
  });

  it("lit l'identifiant d'une page de détail, le même que le champ d'adresse", () => {
    assert.equal(extensionIdFromStorePage(DETAIL), ADBLOCK);
    assert.equal(extensionIdFromStorePage(DETAIL), parseStoreReference(DETAIL));
    assert.equal(extensionIdFromStorePage(`${DETAIL}?hl=fr`), ADBLOCK);
    assert.equal(extensionIdFromStorePage('https://chromewebstore.google.com/category/extensions'), null);
    assert.equal(extensionIdFromStorePage(`https://evil.test/detail/${ADBLOCK}`), null);
  });
});

describe("bouton « Ajouter à Google Chrome » grisé", () => {
  it('reconnaît le libellé d’installation, pas celui de suppression', () => {
    assert.equal(isInstallButtonLabel('Ajouter à Google Chrome'), true);
    assert.equal(isInstallButtonLabel('Ajouter à Chrome'), true);
    assert.equal(isInstallButtonLabel('Add to Chrome'), true);
    assert.equal(isInstallButtonLabel('Ajouter à Lasco'), true);
    assert.equal(isInstallButtonLabel('Supprimer de Chrome'), false);
    assert.equal(isInstallButtonLabel('Remove from Chrome'), false);
    assert.equal(isInstallButtonLabel('Chrome Web Store'), false);
  });

  it("reprend seulement un bouton d'installation désactivé sur une page de détail", () => {
    assert.equal(shouldTakeOverInstallButton({ pageUrl: DETAIL, label: 'Ajouter à Google Chrome', disabled: true }), true);
    assert.equal(shouldTakeOverInstallButton({ pageUrl: DETAIL, label: 'Ajouter à Google Chrome', disabled: false }), false);
    assert.equal(
      shouldTakeOverInstallButton({
        pageUrl: 'https://chromewebstore.google.com/category/extensions',
        label: 'Ajouter à Google Chrome',
        disabled: true,
      }),
      false,
    );
    assert.equal(shouldTakeOverInstallButton({ pageUrl: DETAIL, label: 'Supprimer de Chrome', disabled: true }), false);
  });
});

describe('barrière IPC', () => {
  const trusted = () => false;

  it('laisse passer les canaux du store depuis une page web, et rien d’autre', () => {
    const webChannels = new Set(WEBSTORE_IPC_CHANNELS);
    assert.equal(
      isIpcAllowed({
        channel: 'chromeWebstore.beginInstall',
        hasSender: true,
        sessionTrusted: false,
        frameUrl: DETAIL,
        isTrustedFrameUrl: trusted,
        webChannels,
      }),
      true,
    );
    assert.equal(
      isIpcAllowed({
        channel: 'chromeWebstore.beginInstall',
        hasSender: true,
        sessionTrusted: false,
        frameUrl: 'https://evil.test/',
        isTrustedFrameUrl: trusted,
        webChannels: new Set(),
      }),
      false,
    );
    assert.equal(
      isIpcAllowed({
        channel: 'update-install-now',
        hasSender: true,
        sessionTrusted: false,
        frameUrl: DETAIL,
        isTrustedFrameUrl: trusted,
        webChannels,
      }),
      false,
    );
  });

  it("ne traite le canal que si le cadre est le store, même une fois la barrière ouverte", () => {
    assert.equal(webstoreIpcDecision('chromeWebstore.beginInstall', DETAIL), 'handle');
    assert.equal(webstoreIpcDecision('chromeWebstore.getExtensionStatus', 'https://chromewebstore.google.com'), 'handle');
    assert.equal(webstoreIpcDecision('chromeWebstore.beginInstall', 'https://evil.test/'), 'drop');
    assert.equal(webstoreIpcDecision('chromeWebstore.beginInstall', 'https://chromewebstore.google.com.evil.test/'), 'drop');
    assert.equal(webstoreIpcDecision('settings-get', DETAIL), 'ignore');
  });

  it('est branché : canaux du gestionnaire, barrière, préchargement de la page', () => {
    const root = path.join(__dirname, '..');
    const index = fs.readFileSync(path.join(root, 'src/extensions/index.js'), 'utf8');
    const main = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
    for (const channel of WEBSTORE_IPC_CHANNELS) {
      assert.match(index, new RegExp(`handle\\('${channel.replace(/\./g, '\\.')}'`));
    }
    assert.match(index, /isChromeWebStoreUrl\(frame\.url\) \|\| isChromeWebStoreUrl\(frame\.origin\)/);
    assert.match(index, /webstore-ipc\.js/);
    assert.match(main, /WEBSTORE_IPC_CHANNELS/);
  });
});
