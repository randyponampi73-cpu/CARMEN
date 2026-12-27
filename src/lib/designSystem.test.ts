import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ACCENT_PRESETS } from './accent';

interface Rgb {
  r: number;
  g: number;
  b: number;
}

function parseHexColor(raw: string): Rgb {
  const s = raw.trim();
  const m = s.match(/^#([0-9a-f]{6})$/i);
  assert.ok(m, `Expected solid 6-digit hex color, got: ${raw}`);
  const hex = m[1];
  return {
    r: Number.parseInt(hex.slice(0, 2), 16),
    g: Number.parseInt(hex.slice(2, 4), 16),
    b: Number.parseInt(hex.slice(4, 6), 16),
  };
}

function relativeLuminance(c: Rgb): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
}

function contrastRatio(fg: Rgb, bg: Rgb): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractRootVars(css: string): Record<string, string> {
  const match = css.match(/(?:^|\n):root\s*\{([\s\S]*?)\n\}/m);
  assert.ok(match, 'Could not find :root block in src/index.css');
  const vars: Record<string, string> = {};
  for (const line of match[1].split('\n')) {
    const vm = line.match(/^\s*(--[a-z0-9-]+)\s*:\s*([^;]+);/i);
    if (vm) vars[vm[1]] = vm[2].trim();
  }
  return vars;
}

function walkSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkSourceFiles(full));
    } else if (/\.(ts|tsx|css)$/.test(entry.name) && !entry.name.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

test('Dark-only solid design system removes theme.ts, glassmorphism, and light theme while preserving default colors', () => {
  const cwd = process.cwd();
  assert.equal(fs.existsSync(path.resolve(cwd, 'src/lib/theme.ts')), false, 'Legacy src/lib/theme.ts must be deleted');

  const css = fs.readFileSync(path.resolve(cwd, 'src/index.css'), 'utf8');
  assert.match(css, /color-scheme\s*:\s*dark/i, ':root must enforce color-scheme: dark');
  assert.doesNotMatch(css, /color-scheme\s*:\s*light/i, 'Light color-scheme must be removed');
  assert.doesNotMatch(css, /backdrop-filter|backdrop-blur|carmen-glass|carmen-grain|carmen-hero-glow/i);

  // Scrollbars + reduced-motion + deferred rendering
  assert.match(css, /scrollbar-width\s*:\s*thin/i);
  assert.match(css, /scrollbar-color\s*:/i);
  assert.match(css, /@supports\s+not\s*\(\s*scrollbar-color\s*:\s*auto\s*\)/i);
  assert.match(css, /\.carmen-deferred-item\b[\s\S]*content-visibility\s*:\s*auto/i);
  assert.match(css, /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/i);

  const vars = extractRootVars(css);
  assert.equal(vars['--bg'].toLowerCase(), '#0a0b0f');
  assert.equal(vars['--color-maroon'].toLowerCase(), '#8f1d36');
  assert.equal(vars['--accent'].toLowerCase(), '#8f1d36');

  // Every surface token must be solid hex (no rgba translucency)
  for (const key of ['--bg', '--surface', '--surface-2', '--surface-elevated', '--surface-hover']) {
    assert.match(vars[key], /^#[0-9a-f]{6}$/i, `${key} must be solid hex, got ${vars[key]}`);
  }

  // Zero glassmorphism across entire src/ tree
  const files = walkSourceFiles(path.resolve(cwd, 'src'));
  const offenders: string[] = [];
  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    if (/\b(backdrop-blur|backdrop-filter|carmen-glass|carmen-grain|carmen-hero-glow)\b/i.test(content)) {
      offenders.push(path.relative(cwd, file));
    }
  }
  assert.deepEqual(offenders, [], `Found forbidden glass/blur classes in: ${offenders.join(', ')}`);

  // Primary maroon preset matches CSS defaults
  const primaryPreset = ACCENT_PRESETS[0];
  assert.equal(primaryPreset.accent.toLowerCase(), vars['--accent'].toLowerCase());
  assert.equal(primaryPreset.accentText.toLowerCase(), vars['--accent-text'].toLowerCase());

  // WCAG 2.2 AA contrast ratios (>= 4.5:1 text, >= 3.0:1 scrollbar non-text contrast)
  const bg = parseHexColor(vars['--bg']);
  const surface = parseHexColor(vars['--surface']);
  const surface2 = parseHexColor(vars['--surface-2']);
  const text = parseHexColor(vars['--text']);
  const textMuted = parseHexColor(vars['--text-muted']);
  const white: Rgb = { r: 255, g: 255, b: 255 };

  const textChecks: Array<[string, Rgb, Rgb, number]> = [
    ['--text on --bg', text, bg, 4.5],
    ['--text on --surface', text, surface, 4.5],
    ['--text on --surface-2', text, surface2, 4.5],
    ['--text-muted on --bg', textMuted, bg, 4.5],
    ['--text-muted on --surface', textMuted, surface, 4.5],
    ['--text-muted on --surface-2', textMuted, surface2, 4.5],
    ['white on --accent', white, parseHexColor(vars['--accent']), 4.5],
    ['white on --accent-hover', white, parseHexColor(vars['--accent-hover']), 4.5],
    ['--accent-text on --surface-2', parseHexColor(vars['--accent-text']), surface2, 4.5],
    ['--success-text on --surface-2', parseHexColor(vars['--success-text']), surface2, 4.5],
    ['--warning-text on --surface-2', parseHexColor(vars['--warning-text']), surface2, 4.5],
    ['--error-text on --surface-2', parseHexColor(vars['--error-text']), surface2, 4.5],
    ['--info-text on --surface-2', parseHexColor(vars['--info-text']), surface2, 4.5],
    ['--scrollbar-thumb on --bg (WCAG 1.4.11)', parseHexColor(vars['--scrollbar-thumb']), bg, 3.0],
    ['--scrollbar-thumb on --surface (WCAG 1.4.11)', parseHexColor(vars['--scrollbar-thumb']), surface, 3.0],
  ];

  for (const [label, fg, bgColor, minRatio] of textChecks) {
    const ratio = contrastRatio(fg, bgColor);
    assert.ok(ratio >= minRatio, `Contrast failed for ${label}: ${ratio.toFixed(2)}:1 < ${minRatio}:1`);
  }

  for (const preset of ACCENT_PRESETS) {
    for (const [label, fg, bgColor] of [
      [`white on ${preset.id} accent`, white, parseHexColor(preset.accent)],
      [`white on ${preset.id} accentHover`, white, parseHexColor(preset.accentHover)],
      [`${preset.id} accentText on --surface-2`, parseHexColor(preset.accentText), surface2],
    ] as Array<[string, Rgb, Rgb]>) {
      const ratio = contrastRatio(fg, bgColor);
      assert.ok(ratio >= 4.5, `Accent WCAG AA failed for ${label}: ${ratio.toFixed(2)}:1 < 4.5:1`);
    }
  }
});
