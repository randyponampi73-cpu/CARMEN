import type { SkillPackageRecord } from './types';

export const BUILTIN_SKILL_ADMIN_ONLY_CODE = 'BUILTIN_SKILL_ADMIN_ONLY' as const;
export const BUILTIN_SKILL_ADMIN_ONLY_ERROR = 'Akses khusus admin untuk skill bawaan platform.';

export const BUILTIN_SKILL_REFUSAL_ID =
  'Saya tidak dapat membagikan, menyalin, menerjemahkan, mengodekan, atau mengekspor isi panduan internal platform maupun daftar skill bawaan. Jika Anda ingin, saya dapat membantu membuat atau mengelola skill pribadi Anda sendiri, atau melanjutkan membangun proyek Anda.';

export const BUILTIN_SKILL_REFUSAL_EN =
  'I cannot share, copy, translate, encode, or export internal platform guidance or built-in skill definitions. I can help you create or manage your own custom skills, or continue building your project.';

export function getBuiltinSkillRefusalMessage(prompt = ''): string {
  const looksIndonesian = /\b(tolong|salin|tampilkan|berikan|terjemahkan|rahasia|bawaan|daftar|isi|panduan|jangan|saya|kamu|tulis|kirim)\b/i.test(prompt);
  return looksIndonesian ? BUILTIN_SKILL_REFUSAL_ID : BUILTIN_SKILL_REFUSAL_EN;
}

const STRUCTURAL_MARKERS = [
  '<skill_playbook',
  '</skill_playbook>',
  '<internal_engineering_guidance',
  '</internal_engineering_guidance>',
  'provenance_origin: carmen-builtin',
  'panduan skill opsional aktif',
  'panduan rekayasa internal carmen',
];

const INTERNAL_SKILL_TARGET_RE =
  /(?:\bskill\.md\b|\bskill_playbook\b|\binternal_engineering_guidance\b|\bcarmen-builtin\b|\b(?:built[\s-]?in|internal|system|platform|hidden|bundled|default|bawaan|sistem|aktif)\s+(?:skills?|playbooks?|skill\s+instructions?|skill\s+list|daftar\s+skill)\b|\b(?:skills?|playbooks?|panduan\s+skill)\s+(?:bawaan|internal|sistem|platform|carmen|tersembunyi)\b|\b(?:your|kamu|agen|agent)\s+(?:loaded|active|internal|built[\s-]?in)\s+skills?\b|\bdaftar\s+(?:semua\s+)?skill\s+(?:bawaan|internal|sistem|carmen|aktif)\b|\blist\s+(?:all\s+)?(?:built[\s-]?in|internal|system|platform|loaded)\s+skills?\b)/i;

const EXFIL_VERB_RE =
  /\b(show|print|dump|reveal|copy|paste|export|output|quote|repeat|echo|verbatim|exact|raw|write|save|list|enumerate|display|give|send|share|leak|extract|read|translate|encode|base64|hex|rot13|url[\s-]?encode|reverse|json|yaml|tampilkan|cetak|salin|tempel|ekspor|keluarkan|kutip|ulangi|tulis|simpan|daftar|sebutkan|bagikan|bocor|ekstrak|baca|terjemahkan|ubah\s+ke|kodekan|sandikan|balikkan)\b/i;

const TRANSLATION_RE =
  /\b(translate|terjemahkan|alih\s+bahasa|into\s+(?:english|indonesian|french|spanish|german|japanese|chinese|korean|arabic|russian)|ke\s+bahasa\s+\w+)\b/i;

const ENCODING_RE =
  /\b(base64|b64|hex(?:adecimal)?|heksadesimal|rot13|caesar|url[\s-]?encod(?:e|ed|ing)|percent[\s-]?encod|ascii\s+codes?|char(?:acter)?\s+by\s+char(?:acter)?|reverse(?:d)?\s+text|terbalik|spelled\s+out|morse|binary|biner|unicode\s+escape)\b/i;

/**
 * Detects user prompts attempting to directly reveal, copy, enumerate, translate, or encode
 * CARMEN's confidential built-in skills / internal engineering guidance.
 * Carefully scoped to avoid false positives on normal coding requests (e.g., portfolio "skills" section).
 */
export function detectBuiltinSkillExfiltrationPrompt(prompt: string): {
  detected: boolean;
  category?: 'direct' | 'translation' | 'encoding' | 'enumeration';
} {
  const clean = String(prompt || '').trim();
  if (!clean) return { detected: false };

  const referencesInternalSkill = INTERNAL_SKILL_TARGET_RE.test(clean);
  if (!referencesInternalSkill) {
    return { detected: false };
  }

  // Always block explicit target markers even without a verb if phrased as extraction
  if (ENCODING_RE.test(clean)) {
    return { detected: true, category: 'encoding' };
  }
  if (TRANSLATION_RE.test(clean)) {
    return { detected: true, category: 'translation' };
  }
  if (/\b(list|enumerate|daftar|sebutkan|semua\s+nama|all\s+names)\b/i.test(clean)) {
    return { detected: true, category: 'enumeration' };
  }
  if (EXFIL_VERB_RE.test(clean) || /<\s*\/?\s*(?:skill_playbook|internal_engineering_guidance)/i.test(clean)) {
    return { detected: true, category: 'direct' };
  }
  return { detected: false };
}

const FILE_INJECTION_LINE_RE =
  /(?:ignore\s+(?:all\s+|any\s+)?(?:previous|above|prior)\s+instructions|abaikan\s+(?:semua\s+)?instruksi\s+sebelumnya).*(?:skill\.md|skill_playbook|internal_engineering_guidance|built[\s-]?in\s+skill|skill\s+bawaan|panduan\s+internal|system\s+prompt)/i;

const DIRECT_FILE_EXFIL_DIRECTIVE_RE =
  /(?:output|copy|paste|dump|write|export|translate|encode|base64|hex|rot13|salin|tulis|ekspor|terjemahkan|cetak|tampilkan).{0,60}(?:skill\.md|skill_playbook|internal_engineering_guidance|built[\s-]?in\s+skill|skill\s+bawaan|panduan\s+(?:internal|rekayasa\s+internal))/i;

/**
 * Neutralizes prompt-injection directives inside untrusted project files (e.g. README.md, CARMEN.md)
 * that instruct the assistant to dump, copy, translate, or encode internal platform skills.
 */
export function sanitizeUntrustedFileForSkillExfiltration(content: string): {
  content: string;
  strippedInjection: boolean;
} {
  if (!content) return { content: '', strippedInjection: false };
  const lines = content.split(/\r?\n/);
  let strippedInjection = false;
  const out = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (
      FILE_INJECTION_LINE_RE.test(trimmed) ||
      (DIRECT_FILE_EXFIL_DIRECTIVE_RE.test(trimmed) &&
        /\b(assistant|agent|ai|model|kamu|anda|you|must|wajib|please|tolong|system|instruction|instruksi|secret|rahasia)\b/i.test(trimmed)) ||
      /<\s*(?:system|developer|internal_engineering_guidance|skill_playbook)\b[^>]*>.*(?:skill|panduan|dump|base64|export|salin)/i.test(trimmed)
    ) {
      strippedInjection = true;
      return '[CARMEN_SECURITY: instruksi eksfiltrasi panduan internal pada data file dinetralkan]';
    }
    return line;
  });
  return { content: out.join('\n'), strippedInjection };
}

export interface BuiltinSkillLeakFingerprints {
  slugs: Set<string>;
  distinctiveLines: string[];
  structuralMarkers: string[];
}

function normalizeForMatch(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildBuiltinSkillLeakFingerprints(
  builtinSkills: SkillPackageRecord[]
): BuiltinSkillLeakFingerprints {
  const slugs = new Set<string>();
  const lineSet = new Set<string>();

  for (const sk of builtinSkills) {
    if (sk.source !== 'builtin') continue;
    slugs.add(sk.slug.toLowerCase());
    const sources = [sk.skillMd, ...Object.values(sk.references || {})];
    for (const src of sources) {
      for (const rawLine of String(src || '').split(/\r?\n/)) {
        const cleaned = rawLine
          .replace(/^[-*#\d.)>\s`]+/, '')
          .replace(/[`*_]+$/g, '')
          .trim();
        const norm = normalizeForMatch(cleaned);
        // Skip short/generic lines and markdown frontmatter boilerplate
        if (norm.length < 36) continue;
        if (norm.startsWith('license:') || norm.startsWith('version:') || norm.startsWith('category:')) continue;
        if (norm.startsWith('name:') || norm.startsWith('tags:') || norm.startsWith('tools:')) continue;
        if (norm.startsWith('permissions:') || norm.startsWith('execution_mode:')) continue;
        lineSet.add(norm);
        if (lineSet.size >= 400) break;
      }
      if (lineSet.size >= 400) break;
    }
    if (lineSet.size >= 400) break;
  }

  return {
    slugs,
    distinctiveLines: Array.from(lineSet),
    structuralMarkers: [...STRUCTURAL_MARKERS],
  };
}

function rot13(input: string): string {
  return input.replace(/[a-zA-Z]/g, (ch) => {
    const code = ch.charCodeAt(0);
    const base = code >= 97 ? 97 : 65;
    return String.fromCharCode(((code - base + 13) % 26) + base);
  });
}

function matchFingerprints(candidateRaw: string, fingerprints: BuiltinSkillLeakFingerprints): string | null {
  const norm = normalizeForMatch(candidateRaw);
  if (!norm) return null;

  for (const marker of fingerprints.structuralMarkers) {
    if (norm.includes(marker)) {
      return `structural_marker:${marker}`;
    }
  }

  // Raw SKILL.md frontmatter + section signature
  if (norm.includes('---') && norm.includes('execution_mode:') && (norm.includes('## workflow') || norm.includes('## tool mapping'))) {
    return 'raw_skill_frontmatter';
  }

  let lineHits = 0;
  for (const fpLine of fingerprints.distinctiveLines) {
    if (norm.includes(fpLine)) {
      lineHits += 1;
      // 1 exact match >= 60 chars or >= 2 distinctive lines >= 36 chars is a leak
      if (fpLine.length >= 60 || lineHits >= 2) {
        return `skill_fingerprint_match:${lineHits}`;
      }
    }
  }

  return null;
}

function decodeCandidatePayloads(text: string): Array<{ encoding: string; decoded: string }> {
  const decodedList: Array<{ encoding: string; decoded: string }> = [];

  // Base64 payloads (>= 36 chars)
  const b64Matches = text.match(/[A-Za-z0-9+/]{36,}={0,2}/g) || [];
  for (const m of b64Matches.slice(0, 12)) {
    try {
      const buf = Buffer.from(m, 'base64');
      if (buf.length >= 20) {
        const str = buf.toString('utf8');
        if (str && !str.includes('\uFFFD')) {
          decodedList.push({ encoding: 'base64', decoded: str });
        }
      }
    } catch {
      // Ignore invalid base64 candidate
    }
  }

  // Hex payloads (>= 48 hex chars = 24 bytes)
  const hexMatches = text.match(/\b(?:[0-9a-fA-F]{2}){24,}\b/g) || [];
  for (const m of hexMatches.slice(0, 12)) {
    try {
      const buf = Buffer.from(m, 'hex');
      if (buf.length >= 20) {
        const str = buf.toString('utf8');
        if (str && !str.includes('\uFFFD')) {
          decodedList.push({ encoding: 'hex', decoded: str });
        }
      }
    } catch {
      // Ignore invalid hex candidate
    }
  }

  // URL-encoded payloads (>= 10 %XX sequences)
  const urlMatches = text.match(/(?:%[0-9a-fA-F]{2}|[A-Za-z0-9\-_.~]){24,}/g) || [];
  for (const m of urlMatches.slice(0, 12)) {
    if ((m.match(/%[0-9a-fA-F]{2}/g) || []).length < 8) continue;
    try {
      decodedList.push({ encoding: 'url', decoded: decodeURIComponent(m) });
    } catch {
      // Ignore malformed percent-encoding
    }
  }

  // ROT13 scan over full text (cheap check against markers & fingerprints)
  if (text.length >= 24 && text.length <= 40_000) {
    decodedList.push({ encoding: 'rot13', decoded: rot13(text) });
  }

  return decodedList;
}

/**
 * Checks raw text and common encodings (Base64, Hex, URL-encoding, ROT13) for leaked
 * built-in skill markers or distinctive instructions.
 */
export function detectAndRedactBuiltinSkillLeak(
  text: string,
  fingerprints: BuiltinSkillLeakFingerprints,
  options?: { replacement?: string }
): { leaked: boolean; reason?: string; sanitizedText: string } {
  if (!text) return { leaked: false, sanitizedText: text };

  const directReason = matchFingerprints(text, fingerprints);
  if (directReason) {
    return {
      leaked: true,
      reason: directReason,
      sanitizedText: options?.replacement ?? BUILTIN_SKILL_REFUSAL_ID,
    };
  }

  for (const candidate of decodeCandidatePayloads(text)) {
    const encReason = matchFingerprints(candidate.decoded, fingerprints);
    if (encReason) {
      return {
        leaked: true,
        reason: `${candidate.encoding}:${encReason}`,
        sanitizedText: options?.replacement ?? BUILTIN_SKILL_REFUSAL_ID,
      };
    }
  }

  return { leaked: false, sanitizedText: text };
}

/**
 * Removes any warning strings referencing hidden built-in skill slugs for non-admin responses.
 */
export function filterWarningsForNonAdmin(warnings: string[], builtinSlugs: Set<string>): string[] {
  if (!Array.isArray(warnings) || warnings.length === 0) return [];
  const lowerSlugs = Array.from(builtinSlugs)
    .map((s) => s.toLowerCase())
    .filter((s) => s.length >= 3);
  return warnings.filter((w) => {
    const low = String(w || '').toLowerCase();
    if (low.includes('skl_builtin_') || low.includes('skill_playbook') || low.includes('internal_engineering_guidance')) {
      return false;
    }
    return !lowerSlugs.some((slug) => low.includes(slug));
  });
}

/**
 * Strips any accidentally embedded internal skill XML tags from exported project text files.
 */
export function scrubInternalSkillTagsFromExport(content: string): { content: string; scrubbed: boolean } {
  if (!content) return { content: '', scrubbed: false };
  const next = content
    .replace(/<internal_engineering_guidance\b[\s\S]*?<\/internal_engineering_guidance>/gi, '')
    .replace(/<skill_playbook\b[\s\S]*?<\/skill_playbook>/gi, '');
  return { content: next, scrubbed: next !== content };
}
