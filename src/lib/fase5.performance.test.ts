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

test('createStreamChunkCoalescer deduplicates replayed seq and overlapping offset chunks', () => {
  const flushes: string[] = [];
  const coalescer = createStreamChunkCoalescer((text) => {
    flushes.push(text);
  }, 48);

  // Normal chunks with legitimate repeated characters and words
  coalescer.push('items ', { seq: 1, offset: 0 });
  coalescer.push('→ ', { seq: 2, offset: 6 });
  coalescer.push('budgets', { seq: 3, offset: 8 });
  // Duplicate seq replay must be ignored
  coalescer.push('budgets', { seq: 3, offset: 8 });
  // Overlapping chunk replay on reconnect (offset 11 overlaps "gets")
  coalescer.push('gets + expenses', { seq: 4, offset: 11 });
  coalescer.flushNow();
  assert.equal(coalescer.getText(), 'items → budgets + expenses');

  // Reset with seq invalidates stale out-of-order text_delta
  coalescer.reset('items → ', { seq: 5 });
  coalescer.push('OLD_STALE_TEXT', { seq: 4, offset: 8 });
  coalescer.push('budgets + expenses', { seq: 6, offset: 8 });
  coalescer.flushNow();
  assert.equal(coalescer.getText(), 'items → budgets + expenses');

  // Legitimate repeated chars without overlap metadata (browser-direct fallback)
  const plain = createStreamChunkCoalescer(() => {}, 48);
  plain.push('hel');
  plain.push('l');
  plain.push('o 1');
  plain.push('0');
  plain.push('0');
  assert.equal(plain.getText(), 'hello 100');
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
