const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {
  OVERSCROLL_THRESHOLD_PX,
  OVERSCROLL_END_MS,
  HISTORY_HINT_MS,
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

/**
 * Pastilles de la page : l'opacité inline gagne sur la classe. Visible seulement
 * tant que le geste est en cours.
 */
function arrowShown(node) {
  const inline = node && node.style ? node.style.opacity : '';
  if (inline !== '' && inline != null) return Number(inline) > 0;
  return Boolean(node && node.classList && node.classList.contains('on'));
}

function loadHintPreload() {
  const sent = [];
  const hints = [];
  const listeners = new Map();
  const arrows = {
    back: { style: { opacity: '' }, classes: new Set(['arrow', 'back']) },
    forward: { style: { opacity: '' }, classes: new Set(['arrow', 'forward']) },
  };
  for (const node of Object.values(arrows)) {
    node.classList = {
      add: (name) => { node.classes.add(name); },
      remove: (name) => { node.classes.delete(name); },
      contains: (name) => node.classes.has(name),
    };
  }
  const shadow = {
    innerHTML: '',
    querySelector(sel) {
      if (sel === '.back') return arrows.back;
      if (sel === '.forward') return arrows.forward;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '.arrow') return [arrows.back, arrows.forward];
      return [];
    },
  };
  const add = (type, fn) => {
    const list = listeners.get(type) || [];
    list.push(fn);
    listeners.set(type, list);
  };
  const fire = (type, event) => {
    for (const fn of listeners.get(type) || []) fn(event);
  };
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  const clock = {
    setTimeout(fn, ms) {
      const id = nextId;
      nextId += 1;
      timers.set(id, { fn, at: now + Number(ms || 0) });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    advance(ms) {
      now += ms;
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= now)
        .sort((a, b) => a[1].at - b[1].at || a[0] - b[0]);
      for (const [id, timer] of due) {
        if (!timers.has(id)) continue;
        timers.delete(id);
        timer.fn();
      }
    },
  };
  const target = box({ scrollLeft: 0, scrollWidth: 100, clientWidth: 100, overflowX: 'visible' });
  const sandbox = {
    require: (name) => {
      if (name !== 'electron') throw new Error(name);
      return {
        ipcRenderer: {
          send(_channel, payload) { sent.push(payload); },
          on(channel, fn) { hints.push({ channel, fn }); },
        },
      };
    },
    window: {
      top: null,
      addEventListener: add,
    },
    document: {
      documentElement: { appendChild() {}, addEventListener: add },
      body: null,
      scrollingElement: null,
      createElement() {
        return {
          id: '',
          setAttribute() {},
          attachShadow() { return shadow; },
        };
      },
    },
    getComputedStyle: (el) => el.style,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
  };
  sandbox.window.top = sandbox.window;
  vm.runInNewContext(buildHistoryGesturePreloadSource(), sandbox, { filename: 'history-gesture-preload.js' });
  const wheel = (deltaX, deltaY = 1) => fire('wheel', {
    deltaX,
    deltaY,
    deltaMode: 0,
    target,
    composedPath: () => [target],
  });
  return { arrows, sent, hints, fire, wheel, clock };
}

test('history arrows show during overscroll and hide when the gesture ends', () => {
  const shown = loadHintPreload();
  shown.wheel(-50);
  assert.equal(arrowShown(shown.arrows.back), true);
  assert.equal(arrowShown(shown.arrows.forward), false);

  // Geste annulé : le défilement devient vertical, la pastille part tout de suite.
  const cancelled = loadHintPreload();
  cancelled.wheel(-50);
  assert.equal(arrowShown(cancelled.arrows.back), true);
  cancelled.wheel(-10, 200);
  assert.equal(arrowShown(cancelled.arrows.back), false);
  assert.equal(arrowShown(cancelled.arrows.forward), false);

  // Silence des wheel : fin de geste, qu'on navigue ou non.
  const ended = loadHintPreload();
  ended.wheel(-50);
  ended.wheel(-50);
  assert.equal(arrowShown(ended.arrows.back), true);
  ended.clock.advance(OVERSCROLL_END_MS - 1);
  assert.equal(arrowShown(ended.arrows.back), true);
  ended.clock.advance(1);
  assert.equal(arrowShown(ended.arrows.back), false);
  assert.equal(arrowShown(ended.arrows.forward), false);
  assert.equal(ended.sent.at(-1).phase, 'end');
  ended.clock.advance(HISTORY_HINT_MS);
  assert.equal(arrowShown(ended.arrows.back), false);

  // Sous le seuil : annulé, mais la pastille avait été montrée.
  const short = loadHintPreload();
  short.wheel(-50);
  assert.equal(arrowShown(short.arrows.back), true);
  short.clock.advance(OVERSCROLL_END_MS);
  assert.equal(arrowShown(short.arrows.back), false);
  assert.equal(short.sent.at(-1).phase, 'end');
});

test('history arrows hide on navigation, mouse leave, window blur, and after the swipe flash', () => {
  const navigated = loadHintPreload();
  navigated.wheel(-60);
  assert.equal(arrowShown(navigated.arrows.back), true);
  navigated.fire('pagehide', {});
  assert.equal(arrowShown(navigated.arrows.back), false);
  navigated.clock.advance(OVERSCROLL_END_MS + HISTORY_HINT_MS);
  assert.equal(arrowShown(navigated.arrows.back), false);

  const sameDocument = loadHintPreload();
  sameDocument.wheel(-60);
  sameDocument.fire('popstate', {});
  assert.equal(arrowShown(sameDocument.arrows.back), false);

  const left = loadHintPreload();
  left.wheel(-60);
  left.fire('mouseleave', {});
  assert.equal(arrowShown(left.arrows.back), false);

  const blurred = loadHintPreload();
  blurred.wheel(-60);
  blurred.fire('blur', {});
  assert.equal(arrowShown(blurred.arrows.back), false);

  const flash = loadHintPreload();
  assert.equal(flash.hints.length, 1);
  flash.hints[0].fn({}, { action: 'back' });
  assert.equal(arrowShown(flash.arrows.back), true);
  flash.clock.advance(HISTORY_HINT_MS - 1);
  assert.equal(arrowShown(flash.arrows.back), true);
  flash.clock.advance(1);
  assert.equal(arrowShown(flash.arrows.back), false);

  const flashThenLeave = loadHintPreload();
  flashThenLeave.hints[0].fn({}, { action: 'forward' });
  assert.equal(arrowShown(flashThenLeave.arrows.forward), true);
  flashThenLeave.fire('pagehide', {});
  assert.equal(arrowShown(flashThenLeave.arrows.forward), false);
  flashThenLeave.clock.advance(HISTORY_HINT_MS);
  assert.equal(arrowShown(flashThenLeave.arrows.forward), false);
});
