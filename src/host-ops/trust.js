'use strict';

const { urlOrigin } = require('../url-origin');

/**
 * Native, frontend-independent sender check for host operations.
 * Only the main frame of the main Lasco window, loaded from the exact portal origin.
 */
function isTrustedHostOpsSender({ isMainWindow, isMainFrame, frameUrl, allowedOrigins }) {
  if (!isMainWindow || !isMainFrame || typeof frameUrl !== 'string') return false;
  // `urlOrigin` : le front embarqué (`app://app.lascoapp.com`) a une vraie origine, jamais `"null"`.
  const origin = urlOrigin(frameUrl);
  if (!origin) return false;
  return Array.isArray(allowedOrigins) && allowedOrigins.includes(origin);
}

module.exports = { isTrustedHostOpsSender };
