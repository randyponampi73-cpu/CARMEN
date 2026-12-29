import assert from 'node:assert/strict';
import test from 'node:test';
import { createStreamTextDeltaNormalizer } from './streamDelta';

test('createStreamTextDeltaNormalizer strips cumulative replayed prefixes without duplicating text', () => {
  const norm = createStreamTextDeltaNormalizer();
  const emitted: string[] = [];
  for (const chunk of [
    'items',
    'items → budgets',
    'items → budgets + expenses',
    'items → budgets + expenses',
  ]) {
    const out = norm.push(chunk);
    if (out) emitted.push(out);
  }
  assert.equal(emitted.join(''), 'items → budgets + expenses');
  assert.equal(norm.isCumulativeMode(), true);
});

test('createStreamTextDeltaNormalizer preserves genuine repeated short tokens in incremental streams', () => {
  const norm = createStreamTextDeltaNormalizer();
  const chunks = ['hel', 'l', 'o ', '1', '0', '0', ' ', 'ha', 'ha', ' items', ' items'];
  const emitted = chunks.map((c) => norm.push(c)).join('');
  assert.equal(emitted, 'hello 100 haha items items');
  assert.equal(norm.isCumulativeMode(), false);
});

test('createStreamTextDeltaNormalizer handles provider switching from cumulative back to incremental', () => {
  const norm = createStreamTextDeltaNormalizer();
  const out = [
    norm.push('budgets'),
    norm.push('budgets + expenses'),
    norm.push('budgets'),
    norm.push(' = total'),
  ].join('');
  assert.equal(out, 'budgets + expenses = total');
});
