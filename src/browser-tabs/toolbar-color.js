'use strict';

// Rows from the top of the page that must share one colour before the toolbar takes it:
// a single row is a divider line, not a surface.
const MIN_SURFACE_ROWS = 2;
// Share of a row's opaque pixels the colour must cover (text and icons are ignored).
const MIN_ROW_SHARE = 0.6;
const SAMPLES_PER_ROW = 256;

function rowDominantColor(pixels, rowStart, width) {
  const step = Math.max(1, Math.floor(width / SAMPLES_PER_ROW));
  const counts = new Map();
  let samples = 0;
  let bestColor = null;
  let bestCount = 0;
  for (let x = 0; x < width; x += step) {
    const offset = rowStart + x * 4;
    samples++;
    if (pixels[offset + 3] !== 255) continue;
    const color = (pixels[offset + 2] << 16) | (pixels[offset + 1] << 8) | pixels[offset];
    const count = (counts.get(color) || 0) + 1;
    counts.set(color, count);
    if (count > bestCount) {
      bestColor = color;
      bestCount = count;
    }
  }
  return samples && bestCount / samples >= MIN_ROW_SHARE ? bestColor : null;
}

/**
 * Colour of the surface touching the toolbar, like Safari's tinted tab bar.
 * Read row by row from the top: pages that inset their content in a card under
 * a backdrop (PostHog, Linear…) mix several colours in a few pixels, so the
 * whole strip never has one majority colour even though its top edge is solid.
 */
function dominantToolbarColor(image) {
  if (image.isEmpty()) return null;
  const { width, height } = image.getSize();
  // Electron's bitmap uses BGRA on the supported desktop architectures.
  const pixels = image.toBitmap();
  if (!width || !height) return null;
  // A HiDPI capture holds more pixels than its size in points: derive the scale from the buffer.
  const scale = Math.sqrt(pixels.length / 4 / (width * height)) || 1;
  const rowWidth = Math.round(width * scale);
  const rows = Math.floor(pixels.length / 4 / rowWidth);
  let runColor = null;
  let runLength = 0;
  for (let y = 0; y < rows; y++) {
    const color = rowDominantColor(pixels, y * rowWidth * 4, rowWidth);
    if (color !== null && color === runColor) runLength++;
    else {
      runColor = color;
      runLength = color === null ? 0 : 1;
    }
    if (runLength >= MIN_SURFACE_ROWS) return `#${runColor.toString(16).padStart(6, '0')}`;
  }
  return null;
}

module.exports = { dominantToolbarColor };
