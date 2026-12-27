import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluateHiddenAcceptance } from './evaluators';
import { FASE8_BENCHMARK_TASKS, exportManualComparisonBundle } from './tasks';

/**
 * Offline sanity check for the Fase 8 benchmark harness.
 * NOTE: usedRealLlm is FALSE here — this verifies task specs, >300-file fixtures,
 * non-trivial hidden acceptance tests, and manual prompt bundle generation.
 */

function materialize(root: string, files: Array<{ path: string; content: string }>): void {
  for (const f of files) {
    const dest = path.join(root, f.path);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, f.content, 'utf8');
  }
}

test('Fase 8 harness defines 15 tasks (4 small, 4 medium, 4 heavy, 3 very_large >300 files)', () => {
  assert.equal(FASE8_BENCHMARK_TASKS.length, 15);
  assert.equal(FASE8_BENCHMARK_TASKS.filter((t) => t.tier === 'small').length, 4);
  assert.equal(FASE8_BENCHMARK_TASKS.filter((t) => t.tier === 'medium').length, 4);
  assert.equal(FASE8_BENCHMARK_TASKS.filter((t) => t.tier === 'heavy').length, 4);
  const xl = FASE8_BENCHMARK_TASKS.filter((t) => t.tier === 'very_large');
  assert.equal(xl.length, 3);

  for (const task of xl) {
    const files = task.buildSeedFiles();
    assert.ok(files.length > 300, `${task.id} must have >300 seed files, got ${files.length}`);
  }
  const xl1 = FASE8_BENCHMARK_TASKS.find((t) => t.id === 'XL1');
  assert.equal(xl1?.requiresMidRunRestart, true);
});

test('All 15 unedited seed workspaces FAIL hidden acceptance tests (no trivial checks)', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'carmen-f8-sanity-'));
  try {
    for (const task of FASE8_BENCHMARK_TASKS) {
      const dir = path.join(tmpRoot, task.id);
      fs.mkdirSync(dir, { recursive: true });
      materialize(dir, task.buildSeedFiles());
      const res = evaluateHiddenAcceptance(task.id, dir);
      assert.ok(res.checksTotal >= 1, `${task.id} must have at least 1 hidden check`);
      assert.equal(
        res.passed,
        false,
        `Seed workspace for ${task.id} must NOT pass hidden acceptance checks before agent work`
      );
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Manual comparison bundle exports identical prompts for all 15 tasks', () => {
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'carmen-f8-bundle-'));
  try {
    const { jsonPath, markdownPath } = exportManualComparisonBundle(tmpOut);
    assert.ok(fs.existsSync(jsonPath));
    assert.ok(fs.existsSync(markdownPath));

    const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as { tasks: Array<{ id: string; prompt: string }> };
    const md = fs.readFileSync(markdownPath, 'utf8');
    assert.equal(parsed.tasks.length, 15);
    for (const task of FASE8_BENCHMARK_TASKS) {
      const match = parsed.tasks.find((t) => t.id === task.id);
      assert.ok(match, `Missing ${task.id} in prompts.json`);
      assert.equal(match.prompt, task.prompt);
      assert.ok(md.includes(`## ${task.id} `), `Missing ${task.id} section in Markdown bundle`);
    }
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});
