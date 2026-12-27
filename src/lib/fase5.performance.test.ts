import assert from 'node:assert/strict';
import test from 'node:test';
import { createStreamChunkCoalescer } from './streamThrottle';
import { computeVirtualWindow } from './virtualList';

test('createStreamChunkCoalescer batches 5,000 token chunks into bounded flushes with exact output', async () => {
  const flushes: string[] = [];
  const coalescer = createStreamChunkCoalescer((text) => {
    flushes.push(text);
  }, 48);

  let expected = '';
  for (let i = 0; i < 5_000; i += 1) {
    const tok = `t${i} `;
    expected += tok;
    coalescer.push(tok);
  }

  // Wait for at most one scheduled flush and then flush remaining immediately
  coalescer.flushNow();
  assert.equal(coalescer.getText(), expected);
  assert.equal(flushes[flushes.length - 1], expected);
  assert.ok(flushes.length <= 5, `Expected coalesced flushes <= 5, got ${flushes.length}`);

  // Reset clears buffer and notifies immediately
  coalescer.reset('');
  assert.equal(coalescer.getText(), '');
  assert.equal(flushes[flushes.length - 1], '');
});

test('computeVirtualWindow bounds rendered items and preserves total scroll height across 1,000 items', () => {
  const itemCount = 1_000;
  const est = 120;
  const measured: Record<number, number> = { 0: 200, 10: 180, 500: 260 };

  const expectedTotal =
    itemCount * est + (200 - est) + (180 - est) + (260 - est);

  const topWin = computeVirtualWindow({
    itemCount,
    scrollTop: 0,
    viewportHeight: 600,
    estimatedItemHeight: est,
    overscan: 4,
    measuredHeights: measured,
  });
  assert.equal(topWin.startIndex, 0);
  assert.equal(topWin.topSpacerPx, 0);
  assert.ok(topWin.endIndex - topWin.startIndex <= 30);
  assert.equal(topWin.totalHeightPx, expectedTotal);

  const midWin = computeVirtualWindow({
    itemCount,
    scrollTop: 60_000,
    viewportHeight: 600,
    estimatedItemHeight: est,
    overscan: 4,
    measuredHeights: measured,
  });
  assert.ok(midWin.startIndex > 450 && midWin.startIndex < 520);
  assert.ok(midWin.endIndex - midWin.startIndex <= 30);
  assert.ok(midWin.topSpacerPx > 0);
  assert.ok(midWin.bottomSpacerPx > 0);
  assert.equal(midWin.totalHeightPx, expectedTotal);

  const botWin = computeVirtualWindow({
    itemCount,
    scrollTop: expectedTotal,
    viewportHeight: 600,
    estimatedItemHeight: est,
    overscan: 4,
    measuredHeights: measured,
  });
  assert.equal(botWin.endIndex, itemCount);
  assert.equal(botWin.bottomSpacerPx, 0);
  assert.ok(botWin.endIndex - botWin.startIndex <= 30);
  assert.equal(botWin.totalHeightPx, expectedTotal);
});
