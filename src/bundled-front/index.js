'use strict';

const fs = require('fs');
const path = require('path');
const { APP_ORIGIN, APP_SCHEME, FRONT_COMPAT } = require('./constants');
const { normalizeManifest, compatUrl, interpretCompatResponse, decideFront } = require('./compat');
const { createRequestHandler } = require('./protocol');
const { rewriteExternalNavigation } = require('./navigation');
const { SHELL_FILE } = require('./constants');
const {
  storageConfigFromEnv,
  storageHostsFromConfig,
  storageCorsPatch,
  applyStorageCorsHeaders,
} = require('./storage-cors');

function registerPrivilegedScheme() {
  const { protocol } = require('electron');
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
      },
    },
  ]);
}

function frontRootFrom({ isPackaged, resourcesPath, projectRoot, env }) {
  if (env && env.LASCO_FRONT_ROOT) return path.resolve(env.LASCO_FRONT_ROOT);
  if (isPackaged) return path.join(resourcesPath, 'front');
  return path.join(projectRoot, 'resources', 'front');
}

function defaultApiBase(isDev, env) {
  const fromEnv = env && env.LASCO_API_BASE_URL;
  if (fromEnv && fromEnv.trim()) return fromEnv.trim().replace(/\/+$/, '');
  return isDev ? 'http://127.0.0.1:4100' : 'https://api.lascoapp.com';
}

function defaultPublicOrigin(isDev, env) {
  const fromEnv = env && env.LASCO_OAUTH_REDIRECT_ORIGIN;
  if (fromEnv && fromEnv.trim()) return fromEnv.trim().replace(/\/+$/, '');
  // Matches PORTAL_FRONTEND_URL in local API env (the origin Azure already has for dev).
  return isDev ? 'http://localhost:3001' : 'https://app.lascoapp.com';
}

function readManifestFile(root) {
  try {
    const raw = fs.readFileSync(path.join(root, 'front-manifest.json'), 'utf8');
    return normalizeManifest(JSON.parse(raw));
  } catch (_) {
    return normalizeManifest(null);
  }
}

function bundlePresent(root) {
  try {
    return fs.existsSync(path.join(root, SHELL_FILE));
  } catch (_) {
    return false;
  }
}

async function readFileOrNull(file) {
  try {
    return await fs.promises.readFile(file);
  } catch (_) {
    return null;
  }
}

/**
 * @param {{
 *   isPackaged: boolean,
 *   resourcesPath: string,
 *   projectRoot: string,
 *   isDev: boolean,
 *   env: NodeJS.ProcessEnv,
 *   fetchImpl?: typeof fetch,
 *   proxyFetchImpl?: typeof fetch,
 * }} options
 */
function createRuntime(options) {
  const env = options.env || {};
  const root = frontRootFrom(options);
  const apiBase = defaultApiBase(options.isDev, env);
  const publicOrigin = defaultPublicOrigin(options.isDev, env);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  // The proxy needs `redirect: 'manual'` (OAuth authorize answers 302 to Microsoft).
  // Electron's net.fetch rejects every redirect in that mode ("Redirect was cancelled"),
  // so the proxy keeps Node's fetch, which returns the 302 as is.
  const proxyFetchImpl = options.proxyFetchImpl || globalThis.fetch;
  const manifest = readManifestFile(root);
  const present = bundlePresent(root);

  async function queryCompat() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const response = await fetchImpl(compatUrl(apiBase), {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: controller.signal,
      });
      let body = null;
      try {
        body = await response.json();
      } catch (_) {
        body = null;
      }
      return interpretCompatResponse({ status: response.status, body });
    } catch (_) {
      return interpretCompatResponse({ error: true });
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    root,
    apiBase,
    publicOrigin,
    manifest,
    appOrigin: APP_ORIGIN,
    async decide() {
      if (env.LASCO_BUNDLED_FRONT === '0') return { mode: 'remote', reason: 'disabled' };
      const compat = present ? await queryCompat() : { kind: 'absent' };
      return decideFront({
        bundlePresent: present,
        manifestCompat: manifest.compat || FRONT_COMPAT,
        compat,
      });
    },
    install(electronSession) {
      const handler = createRequestHandler({
        root,
        apiBase,
        publicOrigin,
        readFile: readFileOrNull,
        fetchImpl: proxyFetchImpl,
      });
      electronSession.protocol.handle(APP_SCHEME, handler);
      const allowlist = storageHostsFromConfig({ ...storageConfigFromEnv(env, { isDev: options.isDev }), apiBase });
      electronSession.webRequest.onHeadersReceived({ urls: ['https://*/*', 'http://*/*'] }, (details, callback) => {
        const patch = storageCorsPatch(details, { allowlist, appOrigin: APP_ORIGIN });
        if (!patch) {
          callback({});
          return;
        }
        const response = { responseHeaders: applyStorageCorsHeaders(details.responseHeaders, patch) };
        if (patch.statusLine) response.statusLine = patch.statusLine;
        callback(response);
      });
    },
  };
}

module.exports = {
  APP_ORIGIN,
  registerPrivilegedScheme,
  createRuntime,
  rewriteExternalNavigation,
  frontRootFrom,
  defaultApiBase,
  defaultPublicOrigin,
};
