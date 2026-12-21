'use strict';

/**
 * Keeps windows inside the screen they are on.
 *
 * macOS lets a window run past the bottom and right edges of its display. It happens when an
 * external monitor is unplugged (its windows move to the laptop at their old size) or when a
 * display's resolution changes. The bottom of the page is then off screen: the list toolbar,
 * the agent's composer and the status bars disappear with no way to reach them.
 * Saved bounds are already clamped at startup; this does the same while Lasco is running.
 */

/** `bounds` clamped to `area` (size first, then position). Null when it already fits. */
function fitBoundsToArea(bounds, area) {
  if (!bounds || !area || !(area.width > 0) || !(area.height > 0)) return null;
  const width = Math.min(bounds.width, area.width);
  const height = Math.min(bounds.height, area.height);
  const x = Math.min(Math.max(bounds.x, area.x), area.x + area.width - width);
  const y = Math.min(Math.max(bounds.y, area.y), area.y + area.height - height);
  if (x === bounds.x && y === bounds.y && width === bounds.width && height === bounds.height) return null;
  return { x, y, width, height };
}

/** Moves and shrinks `win` into the work area of the display it is mostly on. True when it changed. */
function fitWindowToDisplay(win, screen) {
  if (!win || win.isDestroyed() || win.isFullScreen() || win.isMinimized()) return false;
  const bounds = win.getBounds();
  let area;
  try {
    area = screen.getDisplayMatching(bounds).workArea;
  } catch (_) {
    return false;
  }
  const fitted = fitBoundsToArea(bounds, area);
  if (!fitted) return false;
  win.setBounds(fitted);
  return true;
}

/** Display removed or changed: fit every window once macOS has moved them (it does so after the event). */
function installWindowDisplayFit({ screen, BrowserWindow, delayMs = 400 }) {
  let timer = null;
  const fitAll = () => {
    timer = null;
    for (const win of BrowserWindow.getAllWindows()) fitWindowToDisplay(win, screen);
  };
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(fitAll, delayMs);
  };
  screen.on('display-removed', schedule);
  screen.on('display-metrics-changed', schedule);
  return () => {
    if (timer) clearTimeout(timer);
    screen.removeListener('display-removed', schedule);
    screen.removeListener('display-metrics-changed', schedule);
  };
}

module.exports = { fitBoundsToArea, fitWindowToDisplay, installWindowDisplayFit };
