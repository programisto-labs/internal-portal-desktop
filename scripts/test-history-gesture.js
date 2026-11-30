const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {
  OVERSCROLL_THRESHOLD_PX,
  actionFromSwipe,
  actionFromAppCommand,
  describeHorizontalWheel,
  createOverscrollTracker,
  applyShownHistory,
  createGestureCooldown,
  portalHistoryKeyEvents,
  buildHistoryGesturePreloadSource,
} = require('../src/browser-tabs/history-gesture');

function box({ scrollLeft, scrollWidth, clientWidth, overflowX, parent = null }) {
  return {
    nodeType: 1,
    scrollLeft,
    scrollWidth,
    clientWidth,
    parentElement: parent,
    style: { overflowX },
  };
}

test('macOS swipe: fingers right go back, fingers left go forward', () => {
  assert.equal(actionFromSwipe('right'), 'back');
  assert.equal(actionFromSwipe('left'), 'forward');
  assert.equal(actionFromSwipe('up'), null);
  assert.equal(actionFromSwipe('down'), null);
  assert.equal(actionFromSwipe(''), null);
});

test('app-command browser-backward / browser-forward', () => {
  assert.equal(actionFromAppCommand('browser-backward'), 'back');
  assert.equal(actionFromAppCommand('browser-forward'), 'forward');
  assert.equal(actionFromAppCommand('browser-home'), null);
  assert.equal(actionFromAppCommand('BROWSER-BACKWARD'), null);
});

test('navigate only when that direction is possible', () => {
  const moves = [];
  const cooldown = createGestureCooldown(500);
  const run = (action, history, now) => applyShownHistory({
    action,
    shown: true,
    canGoBack: history.canGoBack,
    canGoForward: history.canGoForward,
    goBack: () => moves.push('back'),
    goForward: () => moves.push('forward'),
    cooldown,
    now,
  });
  assert.deepEqual(run('back', { canGoBack: true, canGoForward: false }, 0), { shown: true, navigated: true });
  assert.deepEqual(run('forward', { canGoBack: true, canGoForward: false }, 10), { shown: true, navigated: false });
  // Le geste suivant (wheel + swipe) ne change pas la page deux fois.
  assert.deepEqual(run('back', { canGoBack: true, canGoForward: true }, 20), { shown: true, navigated: false });
  assert.deepEqual(run('forward', { canGoBack: false, canGoForward: true }, 600), { shown: true, navigated: true });
  assert.deepEqual(moves, ['back', 'forward']);
  assert.deepEqual(applyShownHistory({
    action: 'back',
    shown: false,
    canGoBack: true,
    canGoForward: false,
    goBack: () => moves.push('nope'),
    goForward: () => moves.push('nope'),
  }), { shown: false, navigated: false });
  assert.deepEqual(moves, ['back', 'forward']);
});

test('portal history relay is Alt+Left / Alt+Right', () => {
  assert.deepEqual(portalHistoryKeyEvents('back'), [
    { type: 'keyDown', keyCode: 'Left', modifiers: ['alt'] },
    { type: 'keyUp', keyCode: 'Left', modifiers: ['alt'] },
  ]);
  assert.deepEqual(portalHistoryKeyEvents('forward')[0].keyCode, 'Right');
  assert.deepEqual(portalHistoryKeyEvents('reload'), []);
});

test('horizontal overscroll at the left edge goes back; scrolling inside the page does not', () => {
  global.getComputedStyle = (el) => el.style;
  const wide = box({ scrollLeft: 400, scrollWidth: 2000, clientWidth: 800, overflowX: 'auto' });
  const atStart = box({ scrollLeft: 0, scrollWidth: 800, clientWidth: 800, overflowX: 'visible' });
  const inner = describeHorizontalWheel({ deltaX: -40, deltaY: 1, deltaMode: 0, target: wide });
  assert.equal(inner.atStart, false);
  const edge = describeHorizontalWheel({ deltaX: -40, deltaY: 2, deltaMode: 0, target: atStart });
  assert.equal(edge.atStart, true);
  assert.equal(edge.atEnd, false);

  const scrolling = createOverscrollTracker();
  scrolling.begin();
  for (let i = 0; i < 6; i += 1) scrolling.wheel(inner);
  assert.equal(scrolling.end(), null);

  const overscroll = createOverscrollTracker();
  overscroll.begin();
  for (let i = 0; i < 4; i += 1) overscroll.wheel({ deltaX: -40, deltaY: 1, atStart: true, atEnd: false });
  assert.ok(overscroll.preview());
  assert.equal(overscroll.preview().action, 'back');
  assert.equal(overscroll.end(), 'back');
  assert.equal(overscroll.end(), null);

  const forward = createOverscrollTracker();
  forward.wheel({ deltaX: OVERSCROLL_THRESHOLD_PX, deltaY: 0, atStart: false, atEnd: true });
  assert.equal(forward.end(), 'forward');

  // Molette en lignes, ou geste surtout vertical : pas une navigation.
  assert.equal(describeHorizontalWheel({ deltaX: -80, deltaY: 0, deltaMode: 1, target: atStart }), null);
  const vertical = createOverscrollTracker();
  vertical.wheel({ deltaX: -20, deltaY: 80, atStart: true, atEnd: false });
  vertical.wheel({ deltaX: -20, deltaY: 80, atStart: true, atEnd: false });
  vertical.wheel({ deltaX: -20, deltaY: 80, atStart: true, atEnd: false });
  vertical.wheel({ deltaX: -20, deltaY: 80, atStart: true, atEnd: false });
  vertical.wheel({ deltaX: -20, deltaY: 80, atStart: true, atEnd: false });
  assert.equal(vertical.end(), null);
});

test('a gesture that starts mid-scroll does not navigate when it later hits the edge', () => {
  const tracker = createOverscrollTracker();
  tracker.begin();
  tracker.wheel({ deltaX: -80, deltaY: 0, atStart: false, atEnd: false });
  tracker.wheel({ deltaX: -80, deltaY: 0, atStart: false, atEnd: false });
  tracker.wheel({ deltaX: -80, deltaY: 0, atStart: true, atEnd: false });
  tracker.wheel({ deltaX: -80, deltaY: 0, atStart: true, atEnd: false });
  assert.equal(tracker.end(), null);
});

test('preload reports wheel facts and a gesture end, without deciding navigation itself', () => {
  const sent = [];
  const listeners = {};
  const source = buildHistoryGesturePreloadSource();
  assert.match(source, /lasco-nav:wheel/);
  assert.match(source, /gesture/);
  const target = box({ scrollLeft: 0, scrollWidth: 100, clientWidth: 100, overflowX: 'visible' });
  const document = {
    documentElement: { appendChild() {} },
    body: null,
    scrollingElement: null,
    createElement() {
      return { id: '', setAttribute() {}, attachShadow() { return { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] }; } };
    },
    getElementById: () => null,
  };
  const sandbox = {
    require: (name) => {
      if (name !== 'electron') throw new Error(name);
      return { ipcRenderer: { send(_channel, payload) { sent.push(payload); }, on() {} } };
    },
    window: {
      top: null,
      addEventListener(type, fn) { listeners[type] = fn; },
    },
    document,
    getComputedStyle: (el) => el.style,
    setTimeout: (fn) => { sandbox._end = fn; return 1; },
    clearTimeout() { sandbox._end = null; },
  };
  sandbox.window.top = sandbox.window;
  vm.runInNewContext(source, sandbox, { filename: 'history-gesture-preload.js' });
  assert.equal(typeof listeners.wheel, 'function');
  listeners.wheel({ deltaX: -50, deltaY: 1, deltaMode: 0, target, composedPath: () => [target] });
  listeners.wheel({ deltaX: -50, deltaY: 1, deltaMode: 0, target, composedPath: () => [target] });
  assert.equal(sent.at(-1).phase, 'sample');
  assert.equal(sent.at(-1).atStart, true);
  assert.equal(typeof sandbox._end, 'function');
  sandbox._end();
  assert.equal(sent.at(-1).phase, 'end');
  // Le preload envoie les faits ; il ne contient pas l'ordre de navigation.
  assert.equal(sent.some((payload) => payload.action), false);
});
