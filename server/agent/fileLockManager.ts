import { normalizeProjectPath } from '../security';

interface ProjectLockEntry {
  ownerId: string;
  paths: string[];
  acquiredAt: number;
}

const locksByProject = new Map<string, ProjectLockEntry[]>();

function pathsOverlap(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  return a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

function normalizeLockPaths(rawPaths: string[]): string[] {
  const result = new Set<string>();
  for (const raw of rawPaths) {
    const clean = normalizeProjectPath(String(raw || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''));
    if (clean) result.add(clean);
  }
  return Array.from(result);
}

export function findConflictingSubagentFileLock(
  projectId: string,
  targetPath: string,
  ownerId?: string
): { ownerId: string; lockedPath: string } | null {
  const norm = normalizeProjectPath(String(targetPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''));
  if (!norm) return null;
  const entries = locksByProject.get(projectId);
  if (!entries || entries.length === 0) return null;
  for (const entry of entries) {
    if (ownerId && entry.ownerId === ownerId) continue;
    for (const lp of entry.paths) {
      if (pathsOverlap(norm, lp)) {
        return { ownerId: entry.ownerId, lockedPath: lp };
      }
    }
  }
  return null;
}

export function acquireSubagentFileLocks(
  projectId: string,
  ownerId: string,
  rawPaths: string[]
): { ok: boolean; conflict?: { ownerId: string; lockedPath: string }; lockedPaths: string[] } {
  const paths = normalizeLockPaths(rawPaths);
  if (paths.length === 0) {
    return { ok: true, lockedPaths: [] };
  }
  for (const p of paths) {
    const conflict = findConflictingSubagentFileLock(projectId, p, ownerId);
    if (conflict) {
      return { ok: false, conflict, lockedPaths: [] };
    }
  }
  const existing = locksByProject.get(projectId) ?? [];
  const filtered = existing.filter((e) => e.ownerId !== ownerId);
  filtered.push({ ownerId, paths, acquiredAt: Date.now() });
  locksByProject.set(projectId, filtered);
  return { ok: true, lockedPaths: paths };
}

export function releaseSubagentFileLocks(projectId: string, ownerId: string): void {
  const existing = locksByProject.get(projectId);
  if (!existing) return;
  const next = existing.filter((e) => e.ownerId !== ownerId);
  if (next.length === 0) {
    locksByProject.delete(projectId);
  } else {
    locksByProject.set(projectId, next);
  }
}

export function listSubagentFileLocks(projectId: string): Array<{ ownerId: string; paths: string[] }> {
  return (locksByProject.get(projectId) ?? []).map((e) => ({
    ownerId: e.ownerId,
    paths: e.paths.slice(),
  }));
}

export function clearSubagentFileLocksForProject(projectId: string): void {
  locksByProject.delete(projectId);
}
