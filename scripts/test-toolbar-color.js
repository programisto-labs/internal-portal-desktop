'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { dominantToolbarColor } = require('../src/browser-tabs/toolbar-color');

/** Fake NativeImage: rows of [color, share] segments, BGRA, optional HiDPI scale. */
function image(rows, { width = 400, scale = 1 } = {}) {
  const w = width * scale;
  const pixelRows = [];
  for (const row of rows) for (let r = 0; r < scale; r++) pixelRows.push(row);
  const buffer = Buffer.alloc(w * pixelRows.length * 4);
  pixelRows.forEach((segments, y) => {
    let x = 0;
    for (const [color, share] of segments) {
      const end = Math.min(w, x + Math.round(w * share));
      for (; x < end; x++) {
        const o = (y * w + x) * 4;
        buffer[o] = color & 0xff;
        buffer[o + 1] = (color >> 8) & 0xff;
        buffer[o + 2] = (color >> 16) & 0xff;
        buffer[o + 3] = 255;
      }
    }
  });
  return { isEmpty: () => false, getSize: () => ({ width, height: rows.length }), toBitmap: () => buffer };
}

const solid = (color) => [[color, 1]];

test('a solid top surface gives its colour', () => {
  assert.equal(dominantToolbarColor(image(Array(8).fill(solid(0x1e1e2e)))), '#1e1e2e');
});

test('a backdrop above an inset card gives the backdrop (PostHog)', () => {
  const backdrop = 0xe5e7e0;
  const rows = [
    solid(backdrop), solid(backdrop), solid(backdrop),
    [[backdrop, 0.1], [0xd0d1cc, 0.9]],
    [[backdrop, 0.1], [0xf6f7f4, 0.9]],
    [[backdrop, 0.1], [0xf6f7f4, 0.9]],
    [[backdrop, 0.1], [0xf6f7f4, 0.9]],
    [[backdrop, 0.1], [0xf6f7f4, 0.9]],
  ];
  assert.equal(dominantToolbarColor(image(rows)), '#e5e7e0');
  assert.equal(dominantToolbarColor(image(rows, { scale: 2 })), '#e5e7e0');
});

test('a one-pixel divider on top is skipped', () => {
  const rows = [solid(0x000000), ...Array(7).fill(solid(0xffffff))];
  assert.equal(dominantToolbarColor(image(rows)), '#ffffff');
});

test('no uniform surface gives no colour', () => {
  const stripes = [[0xff0000, 0.3], [0x00ff00, 0.3], [0x0000ff, 0.4]];
  assert.equal(dominantToolbarColor(image(Array(8).fill(stripes))), null);
  assert.equal(dominantToolbarColor({ isEmpty: () => true }), null);
});
