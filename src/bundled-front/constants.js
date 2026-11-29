'use strict';

/** Custom scheme. Registered privileged (standard, secure, fetch) before app ready. */
const APP_SCHEME = 'app';

/**
 * Host of the bundled origin. `app.lascoapp.com` is already a long-URL canonical host
 * in the portal (`isPortalLongUrlCanonicalHost`), so workspace URLs stay `/{ws}/{entity}/…`
 * without a front change. The origin is `app://app.lascoapp.com`, not https.
 */
const APP_HOST = 'app.lascoapp.com';

const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;

/** Integer shipped in front-manifest.json. The API may require a higher one. */
const FRONT_COMPAT = 1;

/** Proposed API route. Absent (404) means the API has not published a requirement yet. */
const CLIENT_COMPAT_PATH = '/desktop/client-compat';

const PROXY_PREFIXES = ['/__proxy_api', '/api/v1'];

const SHELL_FILE = '_shell.html';

module.exports = {
  APP_SCHEME,
  APP_HOST,
  APP_ORIGIN,
  FRONT_COMPAT,
  CLIENT_COMPAT_PATH,
  PROXY_PREFIXES,
  SHELL_FILE,
};
