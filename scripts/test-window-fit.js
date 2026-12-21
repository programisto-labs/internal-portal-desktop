'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { fitBoundsToArea, fitWindowToDisplay, installWindowDisplayFit } = require('../src/window-fit');

const laptop = { x: 0, y: 38, width: 1512, height: 944 };

test('a window that already fits is left alone', () => {
  assert.equal(fitBoundsToArea({ x: 100, y: 60, width: 1200, height: 800 }, laptop), null);
});

test('a window taller and wider than the screen shrinks into it', () => {
  // Fenêtre du grand moniteur, rouverte sur le portable : le bas et la droite sortaient de l'écran.
  assert.deepEqual(fitBoundsToArea({ x: 0, y: 38, width: 3008, height: 1582 }, laptop), laptop);
});

test('a window past the bottom edge moves up before it shrinks', () => {
  assert.deepEqual(fitBoundsToArea({ x: 200, y: 400, width: 1000, height: 700 }, laptop), { x: 200, y: 282, width: 1000, height: 700 });
});

test('a window on a display at negative coordinates stays on it', () => {
  const left = { x: -1920, y: 0, width: 1920, height: 1050 };
  assert.deepEqual(fitBoundsToArea({ x: -1900, y: 10, width: 1800, height: 1400 }, left), { x: -1900, y: 0, width: 1800, height: 1050 });
});

test('no work area: nothing to do', () => {
  assert.equal(fitBoundsToArea({ x: 0, y: 0, width: 10, height: 10 }, { x: 0, y: 0, width: 0, height: 0 }), null);
});

function fakeWindow(bounds, state = {}) {
  return {
    bounds,
    isDestroyed: () => false,
    isFullScreen: () => Boolean(state.fullScreen),
    isMinimized: () => Boolean(state.minimized),
    isVisible: () => state.visible !== false,
    getBounds() { return this.bounds; },
    setBounds(next) { this.bounds = next; },
  };
}
const fakeScreen = Object.assign(new EventEmitter(), { getDisplayMatching: () => ({ workArea: laptop }) });

test('full screen and minimized windows are not touched', () => {
  for (const state of [{ fullScreen: true }, { minimized: true }]) {
    const win = fakeWindow({ x: 0, y: 0, width: 3000, height: 1600 }, state);
    assert.equal(fitWindowToDisplay(win, fakeScreen), false);
    assert.equal(win.bounds.height, 1600);
  }
});

test('unplugging a display fits every window, once', async () => {
  const big = fakeWindow({ x: 0, y: 38, width: 3008, height: 1582 });
  const small = fakeWindow({ x: 100, y: 100, width: 900, height: 600 });
  const screen = Object.assign(new EventEmitter(), { getDisplayMatching: () => ({ workArea: laptop }) });
  const dispose = installWindowDisplayFit({ screen, BrowserWindow: { getAllWindows: () => [big, small] }, delayMs: 5 });
  screen.emit('display-removed');
  screen.emit('display-metrics-changed');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(big.bounds, laptop);
  assert.deepEqual(small.bounds, { x: 100, y: 100, width: 900, height: 600 });
  dispose();
  assert.equal(screen.listenerCount('display-removed'), 0);
});

test('a hidden window (Lasco in the menu bar) is fitted too, before it shows again', () => {
  const win = fakeWindow({ x: 0, y: 38, width: 3008, height: 1582 }, { visible: false });
  assert.equal(fitWindowToDisplay(win, fakeScreen), true);
  assert.deepEqual(win.bounds, laptop);
});
