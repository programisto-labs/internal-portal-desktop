'use strict';

const { extractPortalTarget } = require('./link-handling');
const { sameOrigin } = require('./url-origin');

// Stripe serves hosted Checkout under a one-letter prefix that varies by
// account and integration (`/c/pay/cs_…`, `/g/pay/cs_live_…`).
const HOSTED_CHECKOUT_PATH = /^\/[a-z]\/pay\/cs_/;

function isHostedCheckoutUrl(url) {
  const parsed = URL.parse(url);
  return parsed?.origin === 'https://checkout.stripe.com' && HOSTED_CHECKOUT_PATH.test(parsed.pathname);
}

function onboardingCheckoutReturn(url) {
  const returnUrl = URL.parse(url);
  if (returnUrl?.protocol !== 'lasco:' || returnUrl.hostname !== 'open') return null;
  const target = extractPortalTarget(url);
  if (!target) return null;
  const { pathname, searchParams, search } = new URL(target, 'https://portal.invalid');
  const status = searchParams.get('checkout');
  if (pathname !== '/new' || searchParams.get('onboarding') !== '1') return null;
  if (status !== 'success' && status !== 'cancel') return null;
  return pathname + search;
}

function createOnboardingCheckoutOpener({ BrowserWindow, portalWindow, portalUrl, returnToPortal }) {
  let checkoutWindow;

  return (url) => {
    if (!isHostedCheckoutUrl(url)) return false;
    const currentPage = URL.parse(portalWindow.webContents.getURL());
    if (currentPage?.pathname !== '/new' || !sameOrigin(currentPage, portalUrl)) return false;
    if (checkoutWindow && !checkoutWindow.isDestroyed()) {
      checkoutWindow.focus();
      return true;
    }

    // /new has no tab strip to receive a browser-tab-open-request. Give the
    // hosted checkout its own top-level window without the portal preload.
    const payment = new BrowserWindow({
      parent: portalWindow,
      width: 1060,
      height: 800,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        partition: 'stripe-onboarding',
      },
    });
    checkoutWindow = payment;
    payment.webContents.session.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
    payment.webContents.session.setPermissionCheckHandler(() => false);
    const keepWebNavigation = (event) => {
      if (event.isMainFrame === false) return;
      const target = onboardingCheckoutReturn(event.url);
      if (target) {
        event.preventDefault();
        returnToPortal(target);
        payment.close();
      } else if (!event.url.startsWith('https://')) {
        event.preventDefault();
      }
    };
    payment.webContents.on('will-navigate', keepWebNavigation);
    payment.webContents.on('will-redirect', keepWebNavigation);
    payment.webContents.setWindowOpenHandler(({ url: popupUrl }) => ({
      action: popupUrl.startsWith('https://') || popupUrl === 'about:blank' ? 'allow' : 'deny',
    }));
    void payment.loadURL(url).catch(() => {
      // The onboarding page keeps the existing checkout link for retry.
      if (!payment.isDestroyed()) payment.close();
    });
    return true;
  };
}

module.exports = { createOnboardingCheckoutOpener };
