'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { FiltersEngine, Request } = require('@ghostery/adblocker');
const {
  DAY_MS,
  WEB_PAGE_CHANNELS,
  createAdblockSettingsStore,
  createAdblockEngineLoader,
  createAdblockRequestFilter,
  createCosmeticHandlers,
  createAdblockService,
  adblockActiveFor,
} = require('../src/browser-tabs/adblock');

const FILTERS = ['||ads.example.net^', '||tracker.example.org^$third-party', 'example.com##.ad-banner'].join('\n');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'lasco-adblock-'));
}

function run(filter, details) {
  let result;
  filter(details, (r) => {
    result = r;
  });
  return result;
}

const lasco = (url) => /^https:\/\/([a-z0-9-]+\.)*lascoapp\.com\//.test(url);

function setup({ pageUrl = 'https://news.example.com/article', enabled = true, allowed = [] } = {}) {
  const settings = createAdblockSettingsStore();
  settings.setEnabled(enabled);
  for (const origin of allowed) settings.setSiteAllowed(origin, true);
  const engine = FiltersEngine.parse(FILTERS);
  const blocked = [];
  const filter = createAdblockRequestFilter({
    getEngine: () => engine,
    settings,
    isProtectedUrl: lasco,
    pageUrlFor: () => pageUrl,
    onBlocked: (id, details) => blocked.push([id, details.url]),
    Request,
  });
  return { settings, filter, blocked, engine };
}

const req = (url, extra = {}) => ({ id: 1, url, resourceType: 'script', webContentsId: 7, ...extra });

describe('adblock settings store', () => {
  it('is enabled by default, keeps site exceptions and survives a reload', () => {
    const dir = tmpDir();
    const filePath = path.join(dir, 'browser-adblock.json');
    const store = createAdblockSettingsStore({ filePath });
    assert.equal(store.isEnabled(), true);
    assert.equal(store.setSiteAllowed('https://www.lemonde.fr', true), true);
    assert.equal(store.setSiteAllowed('https://www.lemonde.fr/page', true), false, 'origin only');
    assert.equal(store.setSiteAllowed('file:///tmp', true), false);
    store.setEnabled(false);
    const again = createAdblockSettingsStore({ filePath });
    assert.equal(again.isEnabled(), false);
    assert.equal(again.isSiteAllowed('https://www.lemonde.fr'), true);
    assert.deepEqual(again.listSites(), [{ origin: 'https://www.lemonde.fr', host: 'www.lemonde.fr' }]);
    again.setSiteAllowed('https://www.lemonde.fr', false);
    assert.deepEqual(createAdblockSettingsStore({ filePath }).listSites(), []);
  });

  it('notifies listeners on change only', () => {
    const store = createAdblockSettingsStore();
    let calls = 0;
    store.onChange(() => calls++);
    store.setEnabled(true);
    store.setSiteAllowed('https://a.fr', true);
    store.setSiteAllowed('https://a.fr', true);
    assert.equal(calls, 1);
  });

  it('reads a corrupt file as the defaults', () => {
    const dir = tmpDir();
    const filePath = path.join(dir, 'browser-adblock.json');
    fs.writeFileSync(filePath, '{not json');
    const store = createAdblockSettingsStore({ filePath });
    assert.equal(store.isEnabled(), true);
    assert.deepEqual(store.listSites(), []);
  });
});

describe('adblock request filter', () => {
  it('blocks ads and third-party trackers, counts them', () => {
    const { filter, blocked } = setup();
    assert.deepEqual(run(filter, req('https://ads.example.net/banner.js')), { cancel: true });
    assert.deepEqual(run(filter, req('https://tracker.example.org/pixel.gif', { resourceType: 'image' })), {
      cancel: true,
    });
    assert.deepEqual(run(filter, req('https://cdn.example.com/app.js')), {});
    assert.deepEqual(blocked, [
      [7, 'https://ads.example.net/banner.js'],
      [7, 'https://tracker.example.org/pixel.gif'],
    ]);
  });

  it('never blocks the main frame', () => {
    const { filter } = setup();
    assert.deepEqual(run(filter, req('https://ads.example.net/', { resourceType: 'mainFrame' })), {});
  });

  it('respects the global switch and the site exception', () => {
    assert.deepEqual(run(setup({ enabled: false }).filter, req('https://ads.example.net/a.js')), {});
    const { filter, blocked } = setup({ allowed: ['https://news.example.com'] });
    assert.deepEqual(run(filter, req('https://ads.example.net/a.js')), {});
    assert.equal(blocked.length, 0);
  });

  it('never filters Lasco pages nor requests to Lasco', () => {
    const onLasco = setup({ pageUrl: 'https://app.lascoapp.com/ws/contacts' });
    assert.deepEqual(run(onLasco.filter, req('https://ads.example.net/a.js')), {});
    const toLasco = setup();
    assert.deepEqual(run(toLasco.filter, req('https://api.lascoapp.com/ads.example.net^')), {});
  });

  it('lets requests without a tab through', () => {
    const { filter } = setup();
    assert.deepEqual(run(filter, req('https://ads.example.net/a.js', { webContentsId: undefined })), {});
  });

  it('lets everything through while the engine is not loaded', () => {
    const settings = createAdblockSettingsStore();
    const filter = createAdblockRequestFilter({
      getEngine: () => null,
      settings,
      pageUrlFor: () => 'https://news.example.com/',
      Request,
    });
    assert.deepEqual(run(filter, req('https://ads.example.net/a.js')), {});
  });

  it('decides activity per page', () => {
    const settings = createAdblockSettingsStore();
    assert.equal(adblockActiveFor({ settings, isProtectedUrl: lasco }, 'https://www.lemonde.fr/'), true);
    assert.equal(adblockActiveFor({ settings, isProtectedUrl: lasco }, 'about:blank'), false);
    assert.equal(adblockActiveFor({ settings, isProtectedUrl: lasco }, 'https://app.lascoapp.com/'), false);
  });
});

describe('adblock cosmetic handlers', () => {
  function sender(url, id = 7) {
    return { id, getURL: () => url, isDestroyed: () => false };
  }

  it('injects only for web tabs with the blocker active', async () => {
    const settings = createAdblockSettingsStore();
    let calls = 0;
    const engine = { config: { enableMutationObserver: true }, onInjectCosmeticFilters: async () => calls++ };
    const handlers = createCosmeticHandlers({
      getEngine: () => engine,
      settings,
      isProtectedUrl: lasco,
      isBrowserTabSender: (s) => s.id === 7,
    });
    await handlers.injectCosmeticFilters({ sender: sender('https://example.com/') }, 'https://example.com/');
    assert.equal(calls, 1);
    await handlers.injectCosmeticFilters({ sender: sender('https://example.com/', 8) }, 'https://example.com/');
    await handlers.injectCosmeticFilters({ sender: sender('https://app.lascoapp.com/') }, 'https://app.lascoapp.com/');
    settings.setSiteAllowed('https://example.com', true);
    await handlers.injectCosmeticFilters({ sender: sender('https://example.com/') }, 'https://example.com/');
    assert.equal(calls, 1);
    assert.equal(await handlers.isMutationObserverEnabled({ sender: sender('https://example.com/') }), false);
    assert.equal(await handlers.isMutationObserverEnabled({ sender: sender('https://other.fr/') }), true);
  });

  it('uses the same IPC handlers for each installed browser session', async (t) => {
    const userDataDir = tmpDir();
    t.after(() => fs.rmSync(userDataDir, { recursive: true, force: true }));
    const handlers = new Map();
    const service = createAdblockService({
      userDataDir,
      electron: {
        ipcMain: {
          handle(channel, handler) {
            assert.equal(handlers.has(channel), false, `duplicate handler for ${channel}`);
            handlers.set(channel, handler);
          },
        },
      },
    });
    const engine = {
      config: { enableMutationObserver: true },
      onInjectCosmeticFilters: async (event) => event.sender.id,
    };
    // Use a local engine so the test stays independent of downloads.
    service.loader.getEngine = () => engine;
    service.loader.start = async () => {};
    const makeSession = () => ({
      webRequest: { onBeforeRequest() {} },
      registerPreloadScript: t.mock.fn(),
    });
    const first = makeSession();
    const second = makeSession();
    assert.equal(service.install(first), true);
    assert.equal(service.install(second), true);
    assert.equal(service.install(first), false);
    assert.equal(first.registerPreloadScript.mock.callCount(), 1);
    assert.equal(second.registerPreloadScript.mock.callCount(), 1);

    const [inject, mutationObserver] = WEB_PAGE_CHANNELS.map((channel) => handlers.get(channel));
    const url = 'https://www.leboncoin.fr/';
    service.trackTab(7, () => {});
    service.trackTab(8, () => {});
    const firstTab = { sender: { ...sender(url, 7), session: first } };
    const secondTab = { sender: { ...sender(url, 8), session: second } };
    assert.equal(await inject(firstTab, url), 7);
    assert.equal(await inject(secondTab, url), 8);
    assert.equal(await mutationObserver(secondTab), true);
    assert.equal(await inject({ sender: { ...sender(url, 8), session: makeSession() } }, url), undefined);
    service.untrackTab(8);
    assert.equal(await mutationObserver(secondTab), false);
  });
});

describe('adblock engine loader', () => {
  function makeLoader({ dir, at, compile, version = 'v1' }) {
    const clock = { t: at };
    const loader = createAdblockEngineLoader({
      cacheDir: dir,
      compile,
      deserialize: (bytes) => FiltersEngine.deserialize(bytes),
      now: () => clock.t,
      version,
      log: () => {},
    });
    return { loader, clock };
  }

  it('compiles once, then reuses the disk cache for a day', async () => {
    const dir = tmpDir();
    let compiles = 0;
    const compile = async () => {
      compiles++;
      return FiltersEngine.parse(FILTERS).serialize();
    };
    const first = makeLoader({ dir, at: 1000, compile });
    await first.loader.start();
    assert.equal(compiles, 1);
    assert.ok(first.loader.getEngine());
    assert.equal(first.loader.getFetchedAt(), 1000);

    const second = makeLoader({ dir, at: 1000 + DAY_MS - 1, compile });
    await second.loader.start();
    assert.equal(compiles, 1, 'fresh cache: no download');
    assert.ok(second.loader.getEngine().match(Request.fromRawDetails({ url: 'https://ads.example.net/x.js', type: 'script', sourceUrl: 'https://a.fr/' })).match);

    second.clock.t = 1000 + DAY_MS;
    await second.loader.maybeRefresh();
    assert.equal(compiles, 2, 'a day later: refreshed');
  });

  it('keeps the cached engine and waits an hour after a failed download', async () => {
    const dir = tmpDir();
    const ok = makeLoader({ dir, at: 0, compile: async () => FiltersEngine.parse(FILTERS).serialize() });
    await ok.loader.start();
    let attempts = 0;
    const failing = makeLoader({
      dir,
      at: 2 * DAY_MS,
      compile: async () => {
        attempts++;
        throw new Error('offline');
      },
    });
    await failing.loader.start();
    assert.equal(attempts, 1);
    assert.ok(failing.loader.getEngine(), 'old lists still used');
    failing.clock.t += 10 * 60 * 1000;
    await failing.loader.maybeRefresh();
    assert.equal(attempts, 1);
    failing.clock.t += 60 * 60 * 1000;
    await failing.loader.maybeRefresh();
    assert.equal(attempts, 2);
  });

  it('refreshes a recent cache compiled with the old lists and uses it while waiting', async () => {
    const dir = tmpDir();
    const engineBytes = FiltersEngine.parse(FILTERS).serialize();
    fs.writeFileSync(path.join(dir, 'engine.bin'), engineBytes);
    fs.writeFileSync(path.join(dir, 'engine.json'), JSON.stringify({ version: 'v1', fetchedAt: 1000 }));
    const { loader } = makeLoader({
      dir,
      at: 1001,
      compile: async () => {
        assert.ok(loader.getEngine(), 'previous rules are available during the refresh');
        return engineBytes;
      },
    });
    await loader.start();
    assert.equal(loader.getFetchedAt(), 1001);
  });

  it('ignores a cache built by another engine version', async () => {
    const dir = tmpDir();
    let compiles = 0;
    const compile = async () => {
      compiles++;
      return FiltersEngine.parse(FILTERS).serialize();
    };
    await makeLoader({ dir, at: 0, compile, version: 'old' }).loader.start();
    await makeLoader({ dir, at: 1, compile, version: 'new' }).loader.start();
    assert.equal(compiles, 2);
  });
});

describe('adblock filter lists', () => {
  const { adsAndTrackingLists } = require('@ghostery/adblocker');
  const {
    UBO_BASE,
    LISTE_FR_URL,
    LASCO_FILTERS_URL,
    buildFilterLists,
    createFilterFetch,
  } = require('../src/browser-tabs/adblock-lists');
  const { LASCO_FILTERS } = require('../src/browser-tabs/adblock-lasco-filters');

  it('takes uBlock lists from uBlock, with the Ghostery copy as fallback, plus the recent yearly lists', () => {
    const { urls, fallbacks, optional } = buildFilterLists(adsAndTrackingLists, new Date('2026-12-18T12:00:00Z'));
    assert.ok(!urls.some((url) => /\/assets\/ublock-origin\//.test(url)), 'no Ghostery mirror of uBlock lists');
    assert.equal(fallbacks.get(`${UBO_BASE}quick-fixes.txt`).endsWith('/ublock-origin/quick-fixes.txt'), true);
    assert.ok(urls.includes(`${UBO_BASE}filters-2025.txt`));
    assert.ok(urls.includes(`${UBO_BASE}filters-2026.txt`));
    assert.ok(!urls.includes(`${UBO_BASE}filters-2027.txt`));
    assert.ok(optional.has(`${UBO_BASE}filters-2026.txt`));
    assert.ok(urls.some((url) => url.includes('/easylist/easylist.txt')), 'EasyList stays');
    assert.deepEqual(urls.slice(-2), [LISTE_FR_URL, LASCO_FILTERS_URL]);
    assert.equal(new Set(urls).size, urls.length);
  });

  it('serves Lasco rules offline, falls back to the mirror and skips a missing yearly list', async () => {
    const calls = [];
    const fetchImpl = async (url) => {
      calls.push(url);
      if (url.startsWith('https://down.example/')) return new Response('', { status: 503 });
      if (url.startsWith('https://missing.example/')) return new Response('', { status: 404 });
      return new Response(`! ${url}`);
    };
    const fetchFilterAsset = createFilterFetch({
      fetchImpl,
      fallbacks: new Map([['https://down.example/a.txt', 'https://mirror.example/a.txt']]),
      optional: new Set(['https://missing.example/filters-2027.txt']),
    });
    assert.equal(await (await fetchFilterAsset(LASCO_FILTERS_URL)).text(), LASCO_FILTERS);
    assert.equal(await (await fetchFilterAsset('https://down.example/a.txt')).text(), '! https://mirror.example/a.txt');
    assert.equal(await (await fetchFilterAsset('https://missing.example/filters-2027.txt')).text(), '');
    await assert.rejects(fetchFilterAsset('https://missing.example/other.txt'), /HTTP 404/);
    assert.ok(!calls.includes(LASCO_FILTERS_URL), 'Lasco rules never hit the network');
  });

  it('hides the Leboncoin anti-adblock inventory without generic rules', () => {
    const engine = FiltersEngine.parse(LASCO_FILTERS);
    const cosmetics = (url, hostname, domain) =>
      engine.getCosmeticsFilters({ url, hostname, domain, getBaseRules: true, getRulesFromHostname: true }).styles;
    const leboncoin = cosmetics('https://www.leboncoin.fr/recherche', 'www.leboncoin.fr', 'leboncoin.fr');
    for (const selector of ['.liberty-filled', '.teal-apn', '[id^="google_ads_iframe_"]', '#lht-space-ad', '.googleafs']) {
      assert.ok(leboncoin.includes(selector), selector);
    }
    assert.equal(cosmetics('https://news.example.com/', 'news.example.com', 'example.com').includes('liberty-filled'), false);
    const match = (url) =>
      engine.match(Request.fromRawDetails({ type: 'script', url, sourceUrl: 'https://www.leboncoin.fr/recherche' })).match;
    assert.equal(match('https://fsta.leboncoin.info/rp6t4n1rssvg7x6l.js'), true);
    assert.equal(match('https://www.leboncoin.fr/_next/static/chunks/app.js'), false);
    for (const line of LASCO_FILTERS.split('\n')) {
      if (line.startsWith('!') || line.startsWith('||')) continue;
      assert.match(line, /^[a-z0-9.-]+\.[a-z]+#/, `cosmetic rule scoped to a site: ${line}`);
    }
  });
});
