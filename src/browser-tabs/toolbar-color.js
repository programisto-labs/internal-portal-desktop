'use strict';

/** Match a solid surface across the top of the viewport, ignoring text and icons. */
function dominantToolbarColor(image) {
  if (image.isEmpty()) return null;
  // Electron's bitmap uses BGRA on the supported desktop architectures.
  const pixels = image.toBitmap();
  const step = Math.max(1, Math.floor(pixels.length / 4 / 512)) * 4;
  const counts = new Map();
  let samples = 0;
  let bestColor = 0;
  let bestCount = 0;
  for (let offset = 0; offset < pixels.length; offset += step) {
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
  return samples && bestCount / samples >= 0.6
    ? `#${bestColor.toString(16).padStart(6, '0')}`
    : null;
}

module.exports = { dominantToolbarColor };
