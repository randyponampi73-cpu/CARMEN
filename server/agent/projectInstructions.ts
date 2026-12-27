import { asyncDb } from '../db';
import { scrubSecrets } from '../security';
import { sanitizeUntrustedFileForSkillExfiltration } from '../skills/skillConfidentiality';
import { MAX_CARMEN_MD_CHARS } from './parser';

export const COMBINED_INSTRUCTIONS_MAX_CHARS = 24_000;

export interface LoadedInstructionFile {
  path: string;
  chars: number;
  truncated: boolean;
}

export interface ProjectInstructionsBundle {
  carmenMd: string;
  agentsMd: string;
  nestedInstructions: string;
  loadedFiles: LoadedInstructionFile[];
}

function sanitizeInstructionText(
  raw: string,
  activeSecrets: string[],
  isAdmin: boolean
): string {
  const scrubbed = scrubSecrets(String(raw || ''), activeSecrets);
  if (isAdmin) return scrubbed.trim();
  return sanitizeUntrustedFileForSkillExfiltration(scrubbed).content.trim();
}

function clipWithBudget(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  return {
    text: text.slice(0, Math.max(0, maxChars)),
    truncated: true,
  };
}

/**
 * Loads project instructions in deterministic hierarchy order:
 * 1. Root `AGENTS.md` -> `AGENTS.override.md`
 * 2. Root `CARMEN.md` -> `CARMEN.local.md` (preserving exact 16k cap & `<carmen_md>` compatibility)
 * 3. Nested `<dir>/AGENTS.md` and `<dir>/CARMEN.md` scoped to prompt/recent target directories (shallow-to-deep)
 * Enforces combined 24,000-char cap, secret scrubbing, and Phase 1 anti-exfiltration sanitization for non-admins.
 */
export async function loadProjectInstructionsHierarchyAsync(params: {
  projectId: string;
  prompt?: string;
  targetPaths?: string[];
  activeSecrets?: string[];
  isAdmin?: boolean;
}): Promise<ProjectInstructionsBundle> {
  const activeSecrets = params.activeSecrets ?? [];
  const isAdmin = params.isAdmin === true;
  const loadedFiles: LoadedInstructionFile[] = [];

  const rows = await asyncDb.all<{ path: string; content: string }>(
    `SELECT path, content FROM project_files
      WHERE project_id = ?
        AND (
          path IN ('AGENTS.md', 'AGENTS.override.md', 'CARMEN.md', 'CARMEN.local.md')
          OR path LIKE '%/AGENTS.md'
          OR path LIKE '%/AGENTS.override.md'
          OR path LIKE '%/CARMEN.md'
          OR path LIKE '%/CARMEN.local.md'
        )
      ORDER BY path`,
    params.projectId
  );

  const byPath = new Map<string, string>();
  for (const r of rows) {
    if (r.content && r.content.trim()) {
      byPath.set(r.path, r.content);
    }
  }

  let remainingBudget = COMBINED_INSTRUCTIONS_MAX_CHARS;

  // 1) Root CARMEN.md (keep exact raw text up to MAX_CARMEN_MD_CHARS so formatCarmenMdForPrompt adds its exact notice!)
  const carmenParts: string[] = [];
  const rootCarmen = byPath.get('CARMEN.md');
  if (rootCarmen) {
    const clean = sanitizeInstructionText(rootCarmen, activeSecrets, isAdmin);
    if (clean) {
      // Reserve exact truncation marker behavior in parser.ts:formatCarmenMdForPrompt when >16k
      carmenParts.push(clean);
      const effectiveChars = Math.min(clean.length, MAX_CARMEN_MD_CHARS);
      remainingBudget = Math.max(0, remainingBudget - effectiveChars);
      loadedFiles.push({
        path: 'CARMEN.md',
        chars: effectiveChars,
        truncated: clean.length > MAX_CARMEN_MD_CHARS,
      });
    }
  }
  const rootCarmenLocal = byPath.get('CARMEN.local.md');
  if (rootCarmenLocal && remainingBudget > 200) {
    const clean = sanitizeInstructionText(rootCarmenLocal, activeSecrets, isAdmin);
    if (clean) {
      const clipped = clipWithBudget(clean, Math.min(remainingBudget, 6_000));
      if (clipped.text) {
        carmenParts.push(`\n\n[CARMEN.local.md]\n${clipped.text}`);
        remainingBudget = Math.max(0, remainingBudget - clipped.text.length);
        loadedFiles.push({ path: 'CARMEN.local.md', chars: clipped.text.length, truncated: clipped.truncated });
      }
    }
  }

  // 2) Root AGENTS.md -> AGENTS.override.md
  const agentsParts: string[] = [];
  for (const fileName of ['AGENTS.md', 'AGENTS.override.md']) {
    const raw = byPath.get(fileName);
    if (!raw || remainingBudget <= 120) continue;
    const clean = sanitizeInstructionText(raw, activeSecrets, isAdmin);
    if (!clean) continue;
    const clipped = clipWithBudget(clean, Math.min(remainingBudget, MAX_CARMEN_MD_CHARS));
    if (clipped.text) {
      agentsParts.push(
        fileName === 'AGENTS.md' ? clipped.text : `[${fileName}]\n${clipped.text}`
      );
      remainingBudget = Math.max(0, remainingBudget - clipped.text.length);
      loadedFiles.push({ path: fileName, chars: clipped.text.length, truncated: clipped.truncated });
    }
  }

  // 3) Nested directory AGENTS.md / CARMEN.md matching prompt tokens or target paths
  const hintLower = `${params.prompt || ''} ${(params.targetPaths || []).join(' ')}`.toLowerCase();
  const nestedCandidates = Array.from(byPath.entries())
    .filter(([fp]) => fp.includes('/'))
    .map(([fp, content]) => {
      const dir = fp.slice(0, fp.lastIndexOf('/'));
      const depth = dir.split('/').length;
      const dirLower = dir.toLowerCase();
      const baseDir = dirLower.split('/').pop() || dirLower;
      const matches =
        (params.targetPaths || []).some((tp) => tp.toLowerCase().startsWith(`${dirLower}/`)) ||
        hintLower.includes(dirLower) ||
        (baseDir.length >= 3 && new RegExp(`\\b${baseDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(hintLower));
      return { fp, dir, depth, content, matches };
    })
    .filter((c) => c.matches)
    .sort((a, b) => a.depth - b.depth || a.fp.localeCompare(b.fp));

  const nestedBlocks: string[] = [];
  for (const cand of nestedCandidates) {
    if (remainingBudget <= 120) break;
    const clean = sanitizeInstructionText(cand.content, activeSecrets, isAdmin);
    if (!clean) continue;
    const clipped = clipWithBudget(clean, Math.min(remainingBudget, 4_000));
    if (clipped.text) {
      nestedBlocks.push(`[${cand.fp}]\n${clipped.text}`);
      remainingBudget = Math.max(0, remainingBudget - clipped.text.length);
      loadedFiles.push({ path: cand.fp, chars: clipped.text.length, truncated: clipped.truncated });
    }
  }

  return {
    carmenMd: carmenParts.join(''),
    agentsMd: agentsParts.join('\n\n'),
    nestedInstructions: nestedBlocks.join('\n\n'),
    loadedFiles,
  };
}
