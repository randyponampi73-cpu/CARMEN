import test from 'node:test';
import assert from 'node:assert/strict';
import { COPY } from './i18n';
import { SERVER_COPY } from '../server/i18n';
import { extractPlanSection, parseMarkdownSegments, sanitizeChatMarkdown } from './lib/chatMarkdown';

function extractPlaceholders(value: string): string[] {
  const matches = value.match(/\{[a-zA-Z0-9_]+\}/g) || [];
  return Array.from(new Set(matches)).sort();
}

test('COPY.id and COPY.en have exact key parity, non-empty strings, and matching placeholders', () => {
  const idKeys = Object.keys(COPY.id).sort();
  const enKeys = Object.keys(COPY.en).sort();

  const missingInEn = idKeys.filter((k) => !(k in COPY.en));
  const missingInId = enKeys.filter((k) => !(k in COPY.id));
  assert.deepEqual(missingInEn, [], `Missing keys in COPY.en: ${missingInEn.join(', ')}`);
  assert.deepEqual(missingInId, [], `Missing keys in COPY.id: ${missingInId.join(', ')}`);

  for (const key of idKeys) {
    const idVal = COPY.id[key as keyof typeof COPY.id];
    const enVal = COPY.en[key as keyof typeof COPY.en];
    assert.equal(typeof idVal, 'string', `COPY.id.${key} must be string`);
    assert.equal(typeof enVal, 'string', `COPY.en.${key} must be string`);
    assert.ok(idVal.trim().length > 0, `COPY.id.${key} must not be empty`);
    assert.ok(enVal.trim().length > 0, `COPY.en.${key} must not be empty`);
    assert.deepEqual(
      extractPlaceholders(idVal),
      extractPlaceholders(enVal),
      `Placeholder mismatch for COPY key "${key}"`
    );
  }
});

test('COPY does not expose Coarena wording in general non-admin UI copy keys', () => {
  const allEntries = [
    ...Object.entries(COPY.id).map(([k, v]) => ({ lang: 'id', k, v })),
    ...Object.entries(COPY.en).map(([k, v]) => ({ lang: 'en', k, v })),
  ];
  const allowedAdminKeys = /coarena/i;
  const leaks = allEntries.filter(
    ({ k, v }) => !allowedAdminKeys.test(k) && /\bcoarena\b/i.test(v)
  );
  assert.deepEqual(leaks, [], `Unexpected Coarena leak in general COPY keys: ${JSON.stringify(leaks)}`);
});

test('SERVER_COPY.id and SERVER_COPY.en have exact key parity, non-empty strings, and matching placeholders', () => {
  const idKeys = Object.keys(SERVER_COPY.id).sort();
  const enKeys = Object.keys(SERVER_COPY.en).sort();

  const missingInEn = idKeys.filter((k) => !(k in SERVER_COPY.en));
  const missingInId = enKeys.filter((k) => !(k in SERVER_COPY.id));
  assert.deepEqual(missingInEn, [], `Missing keys in SERVER_COPY.en: ${missingInEn.join(', ')}`);
  assert.deepEqual(missingInId, [], `Missing keys in SERVER_COPY.id: ${missingInId.join(', ')}`);

  for (const key of idKeys) {
    const idVal = SERVER_COPY.id[key as keyof typeof SERVER_COPY.id];
    const enVal = SERVER_COPY.en[key as keyof typeof SERVER_COPY.en];
    assert.ok(idVal.trim().length > 0, `SERVER_COPY.id.${key} must not be empty`);
    assert.ok(enVal.trim().length > 0, `SERVER_COPY.en.${key} must not be empty`);
    assert.deepEqual(
      extractPlaceholders(idVal),
      extractPlaceholders(enVal),
      `Placeholder mismatch for SERVER_COPY key "${key}"`
    );
  }
});

test('sanitizeChatMarkdown strips internal XML tags and standalone raw tool JSON outside code fences', () => {
  const raw = [
    'Berikut hasilnya:',
    '<carmen_action tool="write_file">{"path":"a.js"}</carmen_action>',
    '<internal_engineering_guidance>secret playbook</internal_engineering_guidance>',
    '<skill_playbook name="x">internal instructions</skill_playbook>',
    '{"tool":"write_file","arguments":{"path":"secret.ts","content":"x"}}',
    '```json',
    '{"tool":"example","arguments":{"keep":true}}',
    '```',
    'Selesai.',
  ].join('\n');

  const cleaned = sanitizeChatMarkdown(raw);
  assert.doesNotMatch(cleaned, /<carmen_action/);
  assert.doesNotMatch(cleaned, /<internal_engineering_guidance/);
  assert.doesNotMatch(cleaned, /<skill_playbook/);
  assert.doesNotMatch(cleaned, /"secret\.ts"/);
  assert.match(cleaned, /```json\n\{"tool":"example","arguments":\{"keep":true\}\}\n```/);
  assert.match(cleaned, /Berikut hasilnya:/);
  assert.match(cleaned, /Selesai\./);
});

test('extractPlanSection splits ID and EN structured plans while leaving direct Q&A untouched', () => {
  const idText = [
    'Rencana Eksekusi Terstruktur:',
    '- [x] Baca struktur repo',
    '- [x] Perbarui handler API',
    '',
    '**Hasil**: Endpoint diperbarui.',
  ].join('\n');
  const idRes = extractPlanSection(idText);
  assert.ok(idRes.planMarkdown?.includes('Baca struktur repo'));
  assert.equal(idRes.answerMarkdown, '**Hasil**: Endpoint diperbarui.');

  const enText = [
    '**Structured Execution Plan:**',
    '1. Inspect codebase',
    '2. Run verification',
    '',
    '**Result**: All checks passed.',
  ].join('\n');
  const enRes = extractPlanSection(enText);
  assert.ok(enRes.planMarkdown?.includes('Inspect codebase'));
  assert.equal(enRes.answerMarkdown, '**Result**: All checks passed.');

  const plainQa = 'Gunakan `Array.isArray(x)` untuk memeriksa array di JavaScript.';
  const qaRes = extractPlanSection(plainQa);
  assert.equal(qaRes.planMarkdown, null);
  assert.equal(qaRes.answerMarkdown, plainQa);
});

test('parseMarkdownSegments parses code blocks with language, headings, tables, blockquotes, lists, and hr', () => {
  const md = [
    '# Title',
    '',
    'Paragraph line',
    '',
    '| Col A | Col B |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '> Quote line',
    '',
    '- item 1',
    '- item 2',
    '',
    '1. first',
    '2. second',
    '',
    '---',
    '',
    '```ts',
    'const x: number = 1;',
    '```',
  ].join('\n');

  const segs = parseMarkdownSegments(md);
  assert.deepEqual(
    segs.map((s) => s.type),
    ['heading', 'paragraph', 'table', 'blockquote', 'ul', 'ol', 'hr', 'code']
  );
  const codeSeg = segs.find((s) => s.type === 'code');
  assert.equal(codeSeg?.type, 'code');
  assert.equal(codeSeg.lang, 'ts');
  assert.equal(codeSeg.content, 'const x: number = 1;');

  const tableSeg = segs.find((s) => s.type === 'table');
  assert.equal(tableSeg?.type, 'table');
  assert.deepEqual(tableSeg.headers, ['Col A', 'Col B']);
  assert.deepEqual(tableSeg.rows, [['1', '2']]);
});
