'use strict';

const { APP_ORIGIN } = require('./constants');

/**
 * While the bundle is active, a navigation to the registered portal origin
 * (OAuth return, or an absolute https link) is loaded on app:// instead.
 * Microsoft and the API host are left alone.
 */
function rewriteExternalNavigation(urlString, publicOrigin) {
  if (!publicOrigin) return null;
  let url;
  let pub;
  try {
    url = new URL(urlString);
    pub = new URL(publicOrigin);
  } catch (_) {
    return null;
  }
  if (url.origin !== pub.origin) return null;
  return `${APP_ORIGIN}${url.pathname}${url.search}${url.hash}`;
}

module.exports = { rewriteExternalNavigation };
