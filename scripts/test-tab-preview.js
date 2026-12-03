'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createThumbnailCache, processMemoryBytes, thumbnailForUrl } = require('../src/browser-tabs/tab-preview');

describe('tab hover preview', () => {
  it('reads the memory of the tab process in bytes', () => {
    const metrics = [
      { pid: 10, memory: { workingSetSize: 1000 } },
      { pid: 42, memory: { workingSetSize: 257024 } },
    ];
    assert.equal(processMemoryBytes(metrics, 42), 257024 * 1024);
    assert.equal(processMemoryBytes(metrics, 7), null);
    assert.equal(processMemoryBytes(metrics, 0), null);
    assert.equal(processMemoryBytes(null, 42), null);
    assert.equal(processMemoryBytes([{ pid: 42, memory: {} }], 42), null);
  });

  it('keeps the most recent thumbnails only', () => {
    const cache = createThumbnailCache({ max: 2 });
    cache.set('a', { dataUrl: 'a' });
    cache.set('b', { dataUrl: 'b' });
    assert.equal(cache.get('a').dataUrl, 'a');
    cache.set('c', { dataUrl: 'c' });
    assert.equal(cache.get('b'), null);
    assert.equal(cache.get('a').dataUrl, 'a');
    cache.delete('a');
    assert.equal(cache.size, 1);
  });

  it('drops a thumbnail taken on another address', () => {
    const shot = { dataUrl: 'data:image/jpeg;base64,x', width: 1, height: 1, capturedAt: 5, url: 'https://a.test/' };
    assert.equal(thumbnailForUrl(shot, 'https://b.test/'), null);
    assert.deepEqual(thumbnailForUrl(shot, 'https://a.test/'), {
      dataUrl: shot.dataUrl,
      width: 1,
      height: 1,
      capturedAt: 5,
    });
    assert.equal(thumbnailForUrl(null, 'https://a.test/'), null);
  });
});
