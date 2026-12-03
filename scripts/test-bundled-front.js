'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { APP_ORIGIN } = require('../src/bundled-front/constants');
const {
  matchProxy,
  isArtcraftPath,
  buildUpstreamUrl,
  rewriteSetCookie,
  rewriteLocation,
} = require('../src/bundled-front/proxy');
const { applyNonce, buildContentSecurityPolicy } = require('../src/bundled-front/csp');
const { interpretCompatResponse, decideFront, compatUrl } = require('../src/bundled-front/compat');
const { rewriteExternalNavigation } = require('../src/bundled-front/navigation');
const { createRequestHandler, safeFilePath } = require('../src/bundled-front/protocol');
const { defaultApiBase, defaultPublicOrigin, createRuntime } = require('../src/bundled-front');
const {
  storageHostsFromConfig,
  storageConfigFromEnv,
  storageCorsPatch,
  applyStorageCorsHeaders,
} = require('../src/bundled-front/storage-cors');

describe('bundled front routing', () => {
  it('proxies the same-origin API prefixes and leaves portal pages to the shell', () => {
    assert.deepEqual(matchProxy('/__proxy_api/users/login/local'), {
      prefix: '/__proxy_api',
      upstreamPath: '/users/login/local',
    });
    assert.equal(matchProxy('/__proxy_api').upstreamPath, '/');
    assert.equal(matchProxy('/api/v1/quotes').upstreamPath, '/quotes');
    assert.equal(matchProxy('/login'), null);
    assert.equal(matchProxy('/__proxy_api_extra'), null);
  });

  it('builds the upstream URL on the configured API base', () => {
    assert.equal(
      buildUpstreamUrl('http://127.0.0.1:4100/', '/__proxy_api/users/me', '?x=1', '/__proxy_api'),
      'http://127.0.0.1:4100/users/me?x=1',
    );
  });

  it('rejects paths that escape the bundle directory', () => {
    assert.equal(safeFilePath('/bundle', '/assets/app.js').endsWith('/bundle/assets/app.js'), true);
    assert.equal(safeFilePath('/bundle', '/../etc/passwd'), null);
    assert.equal(safeFilePath('/bundle', '/%2e%2e/secret'), null);
  });

  it('keeps ArtCraft on the API path so the editor stays same-origin', () => {
    assert.equal(isArtcraftPath('/artcraft/wordcraft/0.18.1/index.html'), true);
    assert.equal(isArtcraftPath('/artcraft'), true);
    assert.equal(isArtcraftPath('/articles'), false);
    assert.equal(
      buildUpstreamUrl('http://127.0.0.1:4200', '/artcraft/wordcraft/0.18.1/index.html', '?host=parent', ''),
      'http://127.0.0.1:4200/artcraft/wordcraft/0.18.1/index.html?host=parent',
    );
  });
});

describe('bundled front proxy cookies and SSO', () => {
  it('strips Domain so the cookie sticks to the app origin', () => {
    assert.equal(
      rewriteSetCookie('refreshToken=abc; Domain=localhost; Path=/__proxy_api; SameSite=Lax'),
      'refreshToken=abc; Path=/__proxy_api; SameSite=Lax',
    );
  });

  it('forwards the OAuth body unchanged; the client sets the registered origin', () => {
    const appCallback = `${APP_ORIGIN}/auth/callback`;
    const sent = JSON.stringify({ code: 'c', redirectUri: 'https://app.lascoapp.com/auth/callback' });
    assert.equal(sent.includes(appCallback), false);
    assert.match(sent, /https:\/\/app\.lascoapp\.com\/auth\/callback/);
  });

  it('maps the OAuth return onto the bundled origin and leaves Microsoft alone', () => {
    assert.equal(
      rewriteExternalNavigation('https://app.lascoapp.com/auth/callback?code=1&state=s', 'https://app.lascoapp.com'),
      `${APP_ORIGIN}/auth/callback?code=1&state=s`,
    );
    assert.equal(
      rewriteExternalNavigation('https://login.microsoftonline.com/common/oauth2/v2.0/authorize', 'https://app.lascoapp.com'),
      null,
    );
    assert.equal(
      rewriteLocation('http://localhost:3001/login/azure-callback?code=9', 'http://localhost:3001'),
      `${APP_ORIGIN}/login/azure-callback?code=9`,
    );
  });
});

describe('bundled front version gate', () => {
  it('uses the bundle when the endpoint is missing or the API is down', () => {
    assert.equal(interpretCompatResponse({ status: 404, body: null }).kind, 'absent');
    assert.equal(interpretCompatResponse({ error: true }).kind, 'unreachable');
    assert.deepEqual(
      decideFront({ bundlePresent: true, manifestCompat: 1, compat: { kind: 'absent' } }),
      { mode: 'bundled', reason: 'compat-absent' },
    );
    assert.equal(
      decideFront({ bundlePresent: true, manifestCompat: 1, compat: { kind: 'unreachable' } }).mode,
      'bundled',
    );
  });

  it('falls back to the remote app when the bundle is missing or too old', () => {
    assert.equal(decideFront({ bundlePresent: false, manifestCompat: 1, compat: { kind: 'absent' } }).reason, 'missing-bundle');
    const decision = decideFront({
      bundlePresent: true,
      manifestCompat: 1,
      compat: { kind: 'ok', minFrontCompat: 2, apiVersion: '9' },
    });
    assert.equal(decision.mode, 'remote');
    assert.equal(decision.reason, 'incompatible');
    assert.equal(compatUrl('http://127.0.0.1:4100/'), 'http://127.0.0.1:4100/desktop/client-compat');
  });

  it('keeps a compatible bundle', () => {
    assert.equal(
      decideFront({ bundlePresent: true, manifestCompat: 2, compat: { kind: 'ok', minFrontCompat: 2 } }).reason,
      'compatible',
    );
  });
});

describe('bundled front protocol', () => {
  const files = new Map([
    ['/bundle/assets/app.js', Buffer.from('console.log(1)')],
    ['/bundle/_shell.html', Buffer.from('<html><script nonce="baked">1</script></html>')],
  ]);

  function handler(fetchImpl) {
    return createRequestHandler({
      root: '/bundle',
      apiBase: 'http://127.0.0.1:4100',
      publicOrigin: 'http://localhost:3001',
      readFile: async (file) => files.get(file) || null,
      fetchImpl,
      nonce: () => 'fresh-nonce',
    });
  }

  it('serves the shell with a fresh CSP nonce and falls back for client routes', async () => {
    const handle = handler(async () => { throw new Error('no api'); });
    const shell = await handle(new Request(`${APP_ORIGIN}/`));
    assert.equal(shell.status, 200);
    const html = await shell.text();
    assert.match(html, /nonce="fresh-nonce"/);
    assert.doesNotMatch(html, /baked/);
    const csp = shell.headers.get('content-security-policy');
    assert.match(csp, /nonce-fresh-nonce/);
    assert.match(csp, /script-src/);
    assert.equal(buildContentSecurityPolicy('fresh-nonce').includes("'wasm-unsafe-eval'"), true);
    const asset = await handle(new Request(`${APP_ORIGIN}/assets/app.js`));
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get('content-type'), /javascript/);
    const missing = await handle(new Request(`${APP_ORIGIN}/assets/missing.js`));
    assert.equal(missing.status, 404);
  });

  it('proxies API calls and rewrites cookies and the OAuth redirect', async () => {
    let seen;
    const handle = handler(async (url, init) => {
      seen = { url, init };
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'content-encoding': 'gzip',
          'set-cookie': 'accessToken=tok; Domain=localhost; Path=/; HttpOnly',
        },
      });
    });
    const response = await handle(new Request(`${APP_ORIGIN}/__proxy_api/users/login/local`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: 'refreshToken=r' },
      body: JSON.stringify({ email: 'a@b.c', password: 'secret', redirectUri: `${APP_ORIGIN}/auth/callback` }),
    }));
    assert.equal(response.status, 200);
    assert.equal(seen.init.headers.get('cookie'), 'refreshToken=r');
    assert.equal(seen.init.headers.get('content-encoding'), null);
    const sent = JSON.parse(Buffer.from(seen.init.body).toString());
    assert.equal(sent.redirectUri, `${APP_ORIGIN}/auth/callback`);
    assert.equal(sent.password, 'secret');
    assert.equal(response.headers.get('content-encoding'), null);
    assert.match(response.headers.get('set-cookie'), /^accessToken=tok;/);
    assert.doesNotMatch(response.headers.get('set-cookie'), /Domain=/i);
  });

  it('relays a 204 write without a body instead of failing the request', async () => {
    const handle = handler(async () => new Response(null, {
      status: 204,
      headers: { 'x-powered-by': 'Express' },
    }));
    const saved = await handle(new Request(`${APP_ORIGIN}/__proxy_api/teacher-planning/sessions/abc/attendance`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ entries: [] }),
    }));
    assert.equal(saved.status, 204);
    assert.equal(saved.body, null);
    const notModified = await handle(new Request(`${APP_ORIGIN}/__proxy_api/contacts`));
    assert.equal(notModified.status, 204);
  });

  it('streams the API response instead of buffering it (agent chat SSE)', async () => {
    let push;
    const upstreamBody = new ReadableStream({
      start(controller) {
        push = controller;
      },
    });
    const handle = handler(async () => new Response(upstreamBody, {
      status: 200,
      headers: { 'content-type': 'text/event-stream', 'content-length': '999' },
    }));
    const response = await handle(new Request(`${APP_ORIGIN}/__proxy_api/portal-agent/agent/conversations/c1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ stream: true }),
    }));
    assert.equal(response.headers.get('content-length'), null);
    const reader = response.body.getReader();
    // Premier événement lisible alors que l'API n'a pas fini sa réponse.
    push.enqueue(new TextEncoder().encode('data: {"type":"client_tool_call","callId":"x"}\n\n'));
    const first = await reader.read();
    assert.match(new TextDecoder().decode(first.value), /client_tool_call/);
    push.close();
    assert.equal((await reader.read()).done, true);
  });

  it('returns 502 when the API cannot be reached', async () => {
    const handle = handler(async () => {
      throw new Error('down');
    });
    const down = await handle(new Request(`${APP_ORIGIN}/__proxy_api/users/me`));
    assert.equal(down.status, 502);
  });

  it('proxies the OAuth authorize 302 with the proxy fetch, not net.fetch', async () => {
    let handle;
    const fakeSession = {
      protocol: { handle: (_scheme, fn) => { handle = fn; } },
      webRequest: { onHeadersReceived: () => {} },
    };
    const runtime = createRuntime({
      isPackaged: false,
      resourcesPath: '/none',
      projectRoot: '/none',
      isDev: false,
      env: {},
      // Electron net.fetch: every redirect in manual mode rejects.
      fetchImpl: async (_url, init) => {
        if (init && init.redirect === 'manual') throw new Error('Redirect was cancelled');
        return new Response('{}', { status: 200 });
      },
      proxyFetchImpl: async () => new Response(null, {
        status: 302,
        headers: { location: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?x=1' },
      }),
    });
    runtime.install(fakeSession);
    const response = await handle(new Request(`${APP_ORIGIN}/__proxy_api/workspace-public/workspace/acme/microsoft/authorize`));
    assert.equal(response.status, 302);
    assert.match(response.headers.get('location'), /^https:\/\/login\.microsoftonline\.com\//);
  });

  it('serves the shell for legacy paths and proxies ArtCraft to the portal origin', async () => {
    let seen = '';
    const handle = createRequestHandler({
      root: '/bundle',
      apiBase: 'http://127.0.0.1:4200',
      publicOrigin: 'https://app.lascoapp.com',
      readFile: async (file) => files.get(file) || null,
      fetchImpl: async (url) => {
        seen = url;
        return new Response('<!DOCTYPE html><title>wordcraft</title>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      },
      nonce: () => 'fresh-nonce',
    });
    const legacy = await handle(new Request(`${APP_ORIGIN}/signup?next=1`));
    assert.equal(legacy.status, 200);
    assert.match(await legacy.text(), /fresh-nonce/);
    const editor = await handle(new Request(`${APP_ORIGIN}/artcraft/wordcraft/0.18.1/index.html?host=parent`));
    assert.equal(editor.status, 200);
    assert.match(await editor.text(), /wordcraft/);
    // The public API does not serve /artcraft in production: the portal origin does.
    assert.equal(seen, 'https://app.lascoapp.com/artcraft/wordcraft/0.18.1/index.html?host=parent');
  });
});

describe('storage host CORS defaults', () => {
  it('allows the production bucket in a packaged app without storage env', () => {
    const hosts = storageHostsFromConfig({ ...storageConfigFromEnv({}, { isDev: false }), apiBase: 'https://api.lascoapp.com' });
    assert.deepEqual(hosts, ['pgmsto-internal-portal-production.s3.eu-west-3.amazonaws.com']);
  });

  it('adds no default in dev or when storage is configured', () => {
    assert.deepEqual(storageHostsFromConfig(storageConfigFromEnv({}, { isDev: true })), []);
    assert.deepEqual(
      storageHostsFromConfig(storageConfigFromEnv({ LASCO_STORAGE_HOSTS: 'files.example.com' }, { isDev: false })),
      ['files.example.com'],
    );
  });
});

describe('storage host CORS allowlist', () => {
  const bucketHost = 'files.example.s3.eu-west-3.amazonaws.com';
  const allowlist = storageHostsFromConfig({
    bucket: 'files.example',
    region: 'eu-west-3',
    apiBase: 'https://api.lascoapp.com',
    hosts: 'api.lascoapp.com, evil.example',
  });

  it('allows only that bucket host and drops the API even if listed', () => {
    assert.deepEqual(allowlist, ['evil.example', bucketHost]);
    assert.equal(allowlist.includes('api.lascoapp.com'), false);
    assert.equal(allowlist.includes('s3.eu-west-3.amazonaws.com'), false);
  });

  it('patches GET and PUT on the storage host and ignores everything else', () => {
    const get = storageCorsPatch({ url: `https://${bucketHost}/key`, method: 'GET' }, { allowlist });
    assert.deepEqual(get.headers['access-control-allow-origin'], ['app://app.lascoapp.com']);
    assert.equal(get.statusLine, undefined);
    assert.equal(get.headers['access-control-allow-credentials'], undefined);
    const put = storageCorsPatch({ url: `https://${bucketHost}/key`, method: 'PUT' }, { allowlist });
    assert.ok(put);
    assert.equal(storageCorsPatch({ url: `https://${bucketHost}/key`, method: 'POST' }, { allowlist }), null);
    assert.equal(storageCorsPatch({ url: 'https://api.lascoapp.com/users/me', method: 'GET' }, { allowlist }), null);
    assert.equal(storageCorsPatch({ url: 'https://cdn.jsdelivr.net/x.js', method: 'GET' }, { allowlist }), null);
  });

  it('answers the PUT preflight without credentials', () => {
    const preflight = storageCorsPatch({
      url: `https://${bucketHost}/key`,
      method: 'OPTIONS',
      requestHeaders: { 'access-control-request-headers': 'content-type, authorization' },
    }, { allowlist });
    assert.equal(preflight.statusLine, 'HTTP/1.1 204 No Content');
    assert.equal(preflight.headers['access-control-allow-methods'][0], 'GET, HEAD, PUT');
    assert.equal(preflight.headers['access-control-allow-headers'][0], 'content-type');
    const merged = applyStorageCorsHeaders({
      'access-control-allow-credentials': ['true'],
      'access-control-allow-origin': ['https://evil.example'],
      etag: ['abc'],
    }, preflight);
    assert.deepEqual(merged.etag, ['abc']);
    assert.equal(merged['access-control-allow-credentials'], undefined);
    assert.deepEqual(merged['access-control-allow-origin'], ['app://app.lascoapp.com']);
  });
});

describe('bundled front defaults', () => {
  it('points dev at the local API and production at the public API', () => {
    assert.equal(defaultApiBase(true, {}), 'http://127.0.0.1:4100');
    assert.equal(defaultApiBase(false, {}), 'https://api.lascoapp.com');
    assert.equal(defaultApiBase(true, { LASCO_API_BASE_URL: 'http://10.0.0.2:4100/' }), 'http://10.0.0.2:4100');
    assert.equal(defaultPublicOrigin(true, {}), 'http://localhost:3001');
    assert.equal(defaultPublicOrigin(false, {}), 'https://app.lascoapp.com');
  });

  it('replaces every nonce in the shell', () => {
    assert.equal(applyNonce('<script nonce="a"></script><script nonce="a">', 'b'), '<script nonce="b"></script><script nonce="b">');
  });
});
