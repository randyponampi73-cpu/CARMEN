import type { ProjectType } from '../../src/types';
import {
  filterWarningsForNonAdmin,
  listSkillsForContext,
  prepareSkillsForAgentTurn,
  recordSkillExecutionResult,
  type SkillInvocationMode,
  type SkillPackageRecord,
  type SkillPermission,
  type SkillPreflightOutcome,
} from '../skills';
import { buildCompactRepoMap } from './architectureMap';
import {
  getEngineeringMemoryAsync,
  refreshProjectCodeIndexAsync,
  retrieveIntelligentContext,
} from './codeMemory';
import { asyncDb } from '../db';

/**
 * Builds the budgeted Project Intelligence context appendix for the orchestrator prompt.
 * Automatically attempts a bounded incremental AST index refresh when cold or stale, and falls back
 * gracefully to existing memory or empty context if indexing fails, cancels, or times out.
 */
export async function buildOrchestratorContextAppendixAsync(params: {
  projectId: string;
  query: string;
  targetFiles?: string[];
  errorOutput?: string | null;
  fileCountHint?: number;
  activeSecrets?: string[];
  maxChars?: number;
  signal?: AbortSignal;
  cachedMemory?: Awaited<ReturnType<typeof getEngineeringMemoryAsync>> | null;
}): Promise<{
  appendix: string;
  usedFallback: boolean;
  selectedFiles: string[];
  impactedPackages: string[];
  relatedTestFiles: string[];
  estimatedTokens: number;
  memory: Awaited<ReturnType<typeof getEngineeringMemoryAsync>>;
}> {
  const {
    projectId,
    query,
    targetFiles = [],
    errorOutput = null,
    fileCountHint = 0,
    activeSecrets = [],
    maxChars = 2400,
    signal,
    cachedMemory,
  } = params;

  let engMemory = cachedMemory ?? (await getEngineeringMemoryAsync(projectId));
  let usedFallback = false;

  let isStale = engMemory.codeIndex.fileCount === 0 && fileCountHint > 0;
  if (!isStale && fileCountHint > 0 && engMemory.codeIndex.indexedAt) {
    try {
      const projRow = await asyncDb.get<{ updated_at?: string | Date }>(
        'SELECT updated_at FROM projects WHERE id = ?',
        projectId
      );
      if (projRow?.updated_at) {
        const projMs = new Date(projRow.updated_at).getTime();
        const idxMs = new Date(engMemory.codeIndex.indexedAt).getTime();
        if (Number.isFinite(projMs) && Number.isFinite(idxMs) && projMs > idxMs + 1000) {
          isStale = true;
        }
      }
    } catch {
      // Keep existing memory
    }
  }

  if (isStale) {
    try {
      const refreshed = await refreshProjectCodeIndexAsync(projectId, activeSecrets, {
        signal,
        timeoutMs: 3000,
        preferredPaths: targetFiles,
      });
      engMemory = { ...engMemory, codeIndex: refreshed };
    } catch {
      usedFallback = true;
    }
  }

  if (
    engMemory.codeIndex.fileCount === 0 &&
    engMemory.decisions.length === 0 &&
    engMemory.errorFixes.length === 0
  ) {
    return {
      appendix: '',
      usedFallback: usedFallback || fileCountHint > 0,
      selectedFiles: [],
      impactedPackages: [],
      relatedTestFiles: [],
      estimatedTokens: 0,
      memory: engMemory,
    };
  }

  const retrieved = retrieveIntelligentContext(engMemory, {
    query,
    targetFiles,
    errorOutput,
    activeSecrets,
    maxChars,
    budget: {
      maxFiles: 10,
      maxSymbols: 36,
      maxTokensEstimated: Math.ceil(maxChars / 4),
      maxChars,
      maxDependencyDepth: 2,
    },
  });

  let appendix = retrieved.text;
  if (engMemory.codeIndex.fileCount > 15 && appendix.length < maxChars - 300) {
    const remainingBudget = Math.max(400, Math.min(2000, maxChars - appendix.length - 16));
    const repoMap = buildCompactRepoMap(
      engMemory.codeIndex.files || {},
      engMemory.codeIndex.astGraph,
      remainingBudget
    );
    if (repoMap) {
      appendix = appendix ? `${appendix}\n\n${repoMap}` : repoMap;
    }
  }

  return {
    appendix,
    usedFallback,
    selectedFiles: retrieved.selectedFiles.map((f) => f.file),
    impactedPackages: retrieved.impactedPackages,
    relatedTestFiles: retrieved.relatedTestFiles,
    estimatedTokens: Math.ceil(appendix.length / 4),
    memory: engMemory,
  };
}

/**
 * Runs the optional Dynamic Skill Intelligence preflight (discovery -> activation -> permissions)
 * and emits discovery/selection/denial/fallback events. Built-in Agent Core always proceeds cleanly
 * even if the skill system has 0 skills, is disabled, or throws.
 */
export async function runSkillPreflightWithEventsAsync(params: {
  prompt: string;
  mode: 'build' | 'discuss';
  projectId: string;
  userId: string;
  projectType: ProjectType;
  stack: string;
  existingFiles: string[];
  lastError: string | null;
  skillMode: SkillInvocationMode;
  requestedSkillNames?: string[];
  disableAllSkills: boolean;
  forceEmptySkills?: boolean;
  isAdmin?: boolean;
  approvedSkillPermissions?: Record<string, SkillPermission[]>;
  loadSkillOverride?: (slug: string) => Promise<SkillPackageRecord | null>;
  skillPreflightOverride?: () => Promise<SkillPreflightOutcome>;
  emit: (event: string, payload: unknown) => void;
}): Promise<{ skillPreflight: SkillPreflightOutcome; activeSkillSlugs: string[] }> {
  const {
    prompt,
    mode,
    projectId,
    userId,
    projectType,
    stack,
    existingFiles,
    lastError,
    skillMode,
    requestedSkillNames,
    disableAllSkills,
    forceEmptySkills,
    isAdmin = false,
    approvedSkillPermissions,
    loadSkillOverride,
    skillPreflightOverride,
    emit,
  } = params;

  let builtinSlugsLower = new Set<string>();
  let visibleUserSkillCount = 0;
  let effectiveRequestedSkillNames = requestedSkillNames;

  if (!isAdmin && !forceEmptySkills) {
    try {
      const allContextSkills = await listSkillsForContext({
        userId,
        projectId,
        includeDisabled: true,
        includeBuiltins: true,
      });
      builtinSlugsLower = new Set(
        allContextSkills.filter((s) => s.source === 'builtin').map((s) => s.slug.toLowerCase())
      );
      visibleUserSkillCount = allContextSkills.filter((s) => s.source !== 'builtin').length;
      if (Array.isArray(requestedSkillNames) && requestedSkillNames.length > 0) {
        effectiveRequestedSkillNames = requestedSkillNames.filter(
          (name) => !builtinSlugsLower.has(name.trim().toLowerCase())
        );
      }
    } catch {
      // Fail-safe: continue without crashing agent turn
    }
  }

  let skillPreflight: SkillPreflightOutcome;
  try {
    skillPreflight = skillPreflightOverride
      ? await skillPreflightOverride()
      : await prepareSkillsForAgentTurn({
          ctx: {
            prompt,
            mode,
            projectId,
            userId,
            projectType,
            stack,
            existingFiles,
            lastError,
            skillMode,
            requestedSkillNames: effectiveRequestedSkillNames,
            disableAllSkills,
          },
          forceEmptySkills,
          includeBuiltins: true,
          confidentialBuiltins: !isAdmin,
          approvedPermissionsOverride: approvedSkillPermissions,
          loadSkillOverride,
        });
  } catch (skillErr) {
    const errMsg = skillErr instanceof Error ? skillErr.message : String(skillErr);
    skillPreflight = {
      skillSystemAvailable: false,
      mode: skillMode,
      disabled: disableAllSkills,
      discoveredCount: 0,
      selectedMatches: [],
      loadedSkills: [],
      composition: { steps: [], skippedConflicts: [], missingDependencies: [], hasCycle: false },
      deniedSkills: [],
      loadFailures: [{ skillName: 'skill-system', error: errMsg }],
      promptInstructions: '',
      warnings: [`Sistem Skill mengalami gangguan (${errMsg}); melanjutkan dengan Agent Core bawaan.`],
    };
  }

  if (!isAdmin) {
    for (const sk of skillPreflight.loadedSkills) {
      if (sk.source === 'builtin') builtinSlugsLower.add(sk.slug.toLowerCase());
    }
    for (const m of skillPreflight.selectedMatches) {
      if (m.skill.source === 'builtin') builtinSlugsLower.add(m.skill.slug.toLowerCase());
    }
  }

  const visibleLoadedSkills = isAdmin
    ? skillPreflight.loadedSkills
    : skillPreflight.loadedSkills.filter((s) => s.source !== 'builtin');
  const activeSkillSlugs = visibleLoadedSkills.map((s) => s.slug);
  const visibleWarnings = isAdmin
    ? skillPreflight.warnings
    : filterWarningsForNonAdmin(skillPreflight.warnings, builtinSlugsLower);

  emit('skill_discovery', {
    available: skillPreflight.skillSystemAvailable,
    disabled: skillPreflight.disabled,
    mode: skillPreflight.mode,
    discoveredCount: isAdmin ? skillPreflight.discoveredCount : visibleUserSkillCount,
    selectedCount: visibleLoadedSkills.length,
    warnings: visibleWarnings,
  });

  for (const match of skillPreflight.selectedMatches) {
    if (!isAdmin && match.skill.source === 'builtin') continue;
    if (!activeSkillSlugs.includes(match.skill.slug)) continue;
    emit('skill_selected', {
      skillId: match.skill.id,
      skillName: match.skill.slug,
      category: match.skill.category,
      confidence: match.confidence,
      reason: match.reason,
      explicit: match.explicit,
    });
    emit('skill_execution', {
      skillId: match.skill.id,
      skillName: match.skill.slug,
      mode: skillPreflight.mode,
      status: 'running',
      reason: match.reason,
      fallbackUsed: false,
    });
  }

  for (const denied of skillPreflight.deniedSkills) {
    if (!isAdmin && builtinSlugsLower.has(denied.skillName.toLowerCase())) continue;
    emit('skill_permission_required', denied);
    emit('skill_execution', {
      skillName: denied.skillName,
      mode: skillPreflight.mode,
      status: 'denied',
      reason: denied.reason,
      fallbackUsed: true,
      missingPermissions: denied.missingPermissions,
    });
    await recordSkillExecutionResult({
      projectId,
      userId,
      attempt: {
        skillId: '',
        skillName: denied.skillName,
        mode: skillPreflight.mode,
        status: 'denied',
        confidence: 0,
        reason: denied.reason,
        fallbackUsed: true,
        toolsInvoked: [],
        errorSummary: denied.reason,
        durationMs: 0,
        missingPermissions: denied.missingPermissions,
      },
    });
  }

  for (const failure of skillPreflight.loadFailures) {
    if (!isAdmin && builtinSlugsLower.has(failure.skillName.toLowerCase())) continue;
    emit('skill_execution', {
      skillName: failure.skillName,
      mode: skillPreflight.mode,
      status: 'fallback',
      reason: failure.error,
      fallbackUsed: true,
    });
    await recordSkillExecutionResult({
      projectId,
      userId,
      attempt: {
        skillId: '',
        skillName: failure.skillName,
        mode: skillPreflight.mode,
        status: 'fallback',
        confidence: 0,
        reason: 'Skill gagal dimuat; beralih aman ke kemampuan bawaan CARMEN.',
        fallbackUsed: true,
        toolsInvoked: [],
        errorSummary: failure.error,
        durationMs: 0,
      },
    });
  }

  return { skillPreflight, activeSkillSlugs };
}
