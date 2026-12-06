'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildAboutInfo } = require('../src/about/about-info');

describe('buildAboutInfo', () => {
  const base = {
    version: '2.20.2',
    builtAt: '2026-12-03T10:00:00Z',
    arch: 'arm64',
    platform: 'darwin',
    osVersion: '15.6',
    versions: { electron: '45.1.0', chrome: '150.0.1', node: '24.2.0' },
  };

  it('shows the version, build date and copyright', () => {
    const info = buildAboutInfo(base);
    assert.equal(info.name, 'Lasco');
    assert.equal(info.version, '2.20.2');
    assert.equal(info.builtLabel, 'Compilée le 3 décembre 2026');
    assert.equal(info.copyright, 'Copyright © 2026 Lasco / Programisto');
  });

  it('copies everything support needs, one item per line', () => {
    assert.equal(
      buildAboutInfo(base).versionText,
      'Lasco 2.20.2 (arm64)\nElectron 45.1.0 · Chromium 150.0.1 · Node 24.2.0\nmacOS 15.6\nCompilée le 3 décembre 2026'
    );
  });

  it('drops what is unknown instead of printing blanks', () => {
    const info = buildAboutInfo({ version: '1.0.0', builtAt: 'nope' });
    assert.equal(info.builtLabel, '');
    assert.equal(info.versionText, 'Lasco 1.0.0');
  });
});
