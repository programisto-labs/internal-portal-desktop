'use strict';

/**
 * Document redirects the Start middleware applies before the shell, limited to the
 * login and legacy entry URLs that have no client route of their own.
 * Deeper canonical redirects stay in `resolvePortalPageRedirect` on the front
 * (see the report): copying that table here would drift from the portal.
 */

function enc(value) {
  return encodeURIComponent(value);
}

/**
 * @param {string} pathname
 * @param {string} search raw query without a leading `?`, or with one
 * @returns {string | null} absolute path (and query) on the app origin
 */
function navigationRedirect(pathname, search) {
  const path = (pathname || '/').split('?')[0] || '/';
  const parts = path.split('/').filter(Boolean);
  const raw = search.startsWith('?') ? search.slice(1) : search || '';
  const params = new URLSearchParams(raw);

  if (path === '/signup') {
    return raw ? `/new?${raw}` : '/new';
  }
  if (parts.length === 2 && parts[1].toLowerCase() === 'choose-entity') {
    return `/${enc(parts[0])}/dashboard`;
  }
  if (parts.length === 2 && parts[1] === 'login') {
    return `/login?redirectUrl=${enc(`/${parts[0]}`)}`;
  }
  if (parts.length === 3 && parts[1] === 'login' && parts[2] === 'magic-complete') {
    const token = params.get('token');
    return `/${enc(parts[0])}/magic-link/complete${token ? `?token=${enc(token)}` : ''}`;
  }
  if (parts.length === 3 && parts[1] === 'workspace' && parts[2] === 'login') {
    return `/${enc(parts[0])}${raw ? `?${raw}` : ''}`;
  }
  if (parts.length === 3 && parts[1] !== 'workspace' && parts[2] === 'login') {
    const next = new URLSearchParams(raw);
    next.set('entitySlug', parts[1]);
    return `/${enc(parts[0])}?${next.toString()}`;
  }
  return null;
}

module.exports = { navigationRedirect };
