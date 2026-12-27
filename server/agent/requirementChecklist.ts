import crypto from 'node:crypto';
import { asyncDb } from '../db';
import { extractRequirementsFromPrompt, splitMandatoryAndOptionalRequirements, type AgentExecutionPlan } from './planner';

export interface RequirementEvidence {
  toolName: string;
  target: string;
  summary: string;
  verifiedAt: string;
}

export type RequirementStatus = 'pending' | 'in_progress' | 'verified' | 'blocked' | 'unmet';

export interface RequirementChecklistItem {
  id: string;
  text: string;
  kind: 'mandatory' | 'optional';
  status: RequirementStatus;
  evidence: RequirementEvidence[];
  linkedFiles: string[];
}

export interface ChecklistComplianceReport {
  complete: boolean;
  mandatoryTotal: number;
  mandatoryVerified: number;
  optionalTotal: number;
  optionalVerified: number;
  unmetMandatory: RequirementChecklistItem[];
  scopeDriftFiles: string[];
}

export interface RecordedToolOutcome {
  toolName: string;
  target: string;
  ok: boolean;
  summary?: string;
}

export function buildInitialRequirementChecklist(
  prompt: string,
  plan?: Pick<AgentExecutionPlan, 'requirements' | 'mandatoryRequirements' | 'optionalRequirements'> | null
): RequirementChecklistItem[] {
  const mandatory: string[] = [];
  const optional: string[] = [];

  if (plan?.mandatoryRequirements?.length || plan?.optionalRequirements?.length) {
    mandatory.push(...(plan.mandatoryRequirements || []));
    optional.push(...(plan.optionalRequirements || []));
  } else {
    const rawReqs = plan?.requirements?.length ? plan.requirements : extractRequirementsFromPrompt(prompt);
    const split = splitMandatoryAndOptionalRequirements(rawReqs);
    mandatory.push(...split.mandatoryRequirements);
    optional.push(...split.optionalRequirements);
  }

  const seen = new Set<string>();
  const items: RequirementChecklistItem[] = [];
  let idx = 1;

  for (const text of mandatory) {
    const clean = String(text || '').trim().slice(0, 300);
    const key = clean.toLowerCase();
    if (!clean || seen.has(key)) continue;
    seen.add(key);
    items.push({
      id: `req_${idx}`,
      text: clean,
      kind: 'mandatory',
      status: 'pending',
      evidence: [],
      linkedFiles: [],
    });
    idx += 1;
    if (items.length >= 25) break;
  }

  for (const text of optional) {
    if (items.length >= 30) break;
    const clean = String(text || '').trim().slice(0, 300);
    const key = clean.toLowerCase();
    if (!clean || seen.has(key)) continue;
    seen.add(key);
    items.push({
      id: `req_${idx}`,
      text: clean,
      kind: 'optional',
      status: 'pending',
      evidence: [],
      linkedFiles: [],
    });
    idx += 1;
  }

  return items;
}

/**
 * Updates a requirement checklist item with server-enforced evidence verification.
 * REFUSES transitioning an item to `verified` unless backed by a real succeeded tool outcome
 * recorded in `recordedTools` during execution (prevents unverified self-claims).
 */
export function verifyAndUpdateChecklistItem(
  items: RequirementChecklistItem[],
  update: {
    id: string;
    status: RequirementStatus;
    evidenceTool?: string;
    evidenceTarget?: string;
    evidenceSummary?: string;
    linkedFiles?: string[];
  },
  recordedTools: RecordedToolOutcome[]
): { ok: boolean; items: RequirementChecklistItem[]; error?: string } {
  const idx = items.findIndex((item) => item.id === update.id);
  if (idx === -1) {
    return {
      ok: false,
      items,
      error: `Item checklist "${update.id}" tidak ditemukan. ID tersedia: ${items.map((i) => i.id).join(', ') || '(kosong)'}`,
    };
  }

  const current = items[idx];
  const nextLinked = Array.from(
    new Set([
      ...current.linkedFiles,
      ...(Array.isArray(update.linkedFiles)
        ? update.linkedFiles.map((f) => String(f).trim()).filter(Boolean)
        : []),
    ])
  ).slice(0, 30);

  if (update.status === 'verified') {
    const reqTool = String(update.evidenceTool || '').trim();
    const reqTarget = String(update.evidenceTarget || '').trim();
    if (!reqTool) {
      return {
        ok: false,
        items,
        error: `CHECKLIST_EVIDENCE_REQUIRED: Item "${current.id}" tidak bisa ditandai verified tanpa evidence_tool yang benar-benar berhasil dijalankan.`,
      };
    }
    const matchingTool = recordedTools.find((t) => {
      if (!t.ok) return false;
      if (t.toolName !== reqTool) return false;
      if (!reqTarget) return true;
      return (
        t.target === reqTarget ||
        t.target.includes(reqTarget) ||
        reqTarget.includes(t.target)
      );
    });
    if (!matchingTool) {
      return {
        ok: false,
        items,
        error: `CHECKLIST_EVIDENCE_INVALID: Tidak ditemukan eksekusi sukses untuk tool "${reqTool}"${reqTarget ? ` pada "${reqTarget}"` : ''}. Jalankan verifikasi terlebih dahulu sebelum menandai verified.`,
      };
    }

    const evidenceEntry: RequirementEvidence = {
      toolName: matchingTool.toolName,
      target: matchingTool.target,
      summary: String(update.evidenceSummary || matchingTool.summary || 'verified').slice(0, 260),
      verifiedAt: new Date().toISOString(),
    };
    const nextItems = items.slice();
    nextItems[idx] = {
      ...current,
      status: 'verified',
      evidence: [...current.evidence.slice(-4), evidenceEntry],
      linkedFiles: nextLinked,
    };
    return { ok: true, items: nextItems };
  }

  const nextItems = items.slice();
  nextItems[idx] = {
    ...current,
    status: update.status,
    linkedFiles: nextLinked,
  };
  return { ok: true, items: nextItems };
}

/**
 * Evaluates full checklist compliance before turn completion.
 * Flags any unmet mandatory requirements and any mutated files not linked to any checklist item (scope drift).
 */
export function evaluateChecklistCompliance(
  items: RequirementChecklistItem[],
  changedFiles: string[],
  hasMutations: boolean
): ChecklistComplianceReport {
  const mandatory = items.filter((i) => i.kind === 'mandatory');
  const optional = items.filter((i) => i.kind === 'optional');
  const mandatoryVerified = mandatory.filter((i) => i.status === 'verified' && i.evidence.length > 0).length;
  const optionalVerified = optional.filter((i) => i.status === 'verified' && i.evidence.length > 0).length;
  const unmetMandatory = mandatory.filter((i) => i.status !== 'verified' || i.evidence.length === 0);

  const allLinked = new Set<string>();
  for (const item of items) {
    for (const f of item.linkedFiles) allLinked.add(f);
  }
  const scopeDriftFiles =
    hasMutations && allLinked.size > 0
      ? changedFiles.filter((f) => !allLinked.has(f))
      : [];

  return {
    complete: unmetMandatory.length === 0,
    mandatoryTotal: mandatory.length,
    mandatoryVerified,
    optionalTotal: optional.length,
    optionalVerified,
    unmetMandatory,
    scopeDriftFiles,
  };
}

export function formatChecklistForPrompt(items: RequirementChecklistItem[]): string {
  if (items.length === 0) return '';
  return items
    .map((item) => {
      const ev = item.evidence.length > 0 ? ` [bukti: ${item.evidence.map((e) => `${e.toolName}:${e.target}`).join(', ')}]` : '';
      return `- [${item.status}] ${item.id} (${item.kind}): ${item.text}${ev}`;
    })
    .join('\n');
}

export async function saveRequirementChecklistAsync(
  projectId: string,
  sessionId: string | null,
  items: RequirementChecklistItem[]
): Promise<string> {
  const id = sessionId ? `chklist_${projectId}_${sessionId}`.slice(0, 120) : `chklist_${crypto.randomUUID().slice(0, 12)}`;
  const nowIso = new Date().toISOString();
  await asyncDb.run(
    `INSERT INTO project_requirement_checklists (id, project_id, session_id, items_json, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET items_json = EXCLUDED.items_json, updated_at = EXCLUDED.updated_at`,
    id,
    projectId,
    sessionId,
    JSON.stringify(items),
    nowIso
  );
  return id;
}

export async function getLatestRequirementChecklistAsync(
  projectId: string
): Promise<RequirementChecklistItem[]> {
  const row = await asyncDb.get<{ items_json?: string }>(
    `SELECT items_json FROM project_requirement_checklists WHERE project_id = ? ORDER BY updated_at DESC LIMIT 1`,
    projectId
  );
  if (!row?.items_json) return [];
  try {
    const parsed = JSON.parse(row.items_json);
    return Array.isArray(parsed) ? (parsed as RequirementChecklistItem[]) : [];
  } catch {
    return [];
  }
}
