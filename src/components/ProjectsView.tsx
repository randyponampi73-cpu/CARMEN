import {
  Archive,
  ArrowRight,
  Check,
  Copy,
  Edit3,
  FolderOpen,
  GitBranch,
  Loader2,
  MoreHorizontal,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { COPY, formatDateTime } from '../i18n';
import { api } from '../lib/api';
import type { Locale, ProjectSummary } from '../types';
import { ConfirmDialog, ModalShell } from './ConfirmDialog';

interface ProjectsViewProps {
  locale: Locale;
  projects: ProjectSummary[];
  loading: boolean;
  desktopMode?: boolean;
  onRefresh: () => Promise<void>;
  onOpenProject: (id: string) => void;
  onImportWarning?: (warning: string) => void;
}

export function ProjectsView({
  locale,
  projects,
  loading,
  desktopMode = false,
  onRefresh,
  onOpenProject,
  onImportWarning,
}: ProjectsViewProps) {
  const t = COPY[locale];
  const isId = locale === 'id';
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'archived'>('all');
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);

  const [githubImportOpen, setGithubImportOpen] = useState(false);
  const [ghRepoUrl, setGhRepoUrl] = useState('');
  const [ghBranch, setGhBranch] = useState('');
  const [ghProjectName, setGhProjectName] = useState('');
  const [ghImportError, setGhImportError] = useState<string | null>(null);

  const [localFolderOpen, setLocalFolderOpen] = useState(false);
  const [localFolderPath, setLocalFolderPath] = useState('');
  const [localFolderName, setLocalFolderName] = useState('');
  const [localFolderError, setLocalFolderError] = useState<string | null>(null);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const renameSubmittingRef = useRef(false);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ProjectSummary | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const zipInputRef = useRef<HTMLInputElement>(null);
  const createTitleId = useId();
  const ghImportTitleId = useId();
  const localFolderTitleId = useId();

  useEffect(() => {
    if (!openMenuId) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest('[data-project-menu-root]')) {
        setOpenMenuId(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenMenuId(null);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openMenuId]);

  const activeProjectsCount = useMemo(() => projects.filter((p) => !p.archived).length, [projects]);
  const archivedProjectsCount = useMemo(() => projects.filter((p) => p.archived).length, [projects]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return projects.filter((p) => {
      if (filter === 'archived' && !p.archived) return false;
      if (filter !== 'archived' && p.archived) return false;
      if (q && !p.name.toLowerCase().includes(q) && !p.stack.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [projects, search, filter]);

  const hasActiveFilter = search.trim().length > 0 || filter !== 'all';
  const baseBucketEmpty = filter === 'archived' ? archivedProjectsCount === 0 : activeProjectsCount === 0;

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim() || busyId === 'create') return;
    setCreateError(null);
    setBusyId('create');
    try {
      const res = await api.createProject({ name: newName.trim(), type: 'web' });
      setCreateOpen(false);
      setNewName('');
      await onRefresh();
      onOpenProject(res.project.id);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : t.createProjectFail);
    } finally {
      setBusyId(null);
    }
  }

  async function handleImportGitHub(e: React.FormEvent) {
    e.preventDefault();
    if (!ghRepoUrl.trim() || busyId === 'import-gh') return;
    setGhImportError(null);
    setBusyId('import-gh');
    try {
      const res = await api.importGitHubProject({
        repoUrl: ghRepoUrl.trim(),
        branch: ghBranch.trim() || undefined,
        name: ghProjectName.trim() || undefined,
      });
      if (res.warning) {
        onImportWarning?.(res.warning);
      }
      setGithubImportOpen(false);
      setGhRepoUrl('');
      setGhBranch('');
      setGhProjectName('');
      await onRefresh();
      onOpenProject(res.project.id);
    } catch (err) {
      setGhImportError(err instanceof Error ? err.message : 'Gagal mengimpor repositori GitHub.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleOpenLocalFolderClick() {
    if (busyId === 'open-local') return;
    if (typeof window !== 'undefined' && window.carmenDesktop?.openFolderDialog) {
      setError(null);
      setBusyId('open-local');
      try {
        const picked = await window.carmenDesktop.openFolderDialog();
        if (!picked) return;
        const res = await api.openLocalFolder({ folderPath: picked });
        await onRefresh();
        onOpenProject(res.project.id);
      } catch (err) {
        setError(err instanceof Error ? err.message : t.openLocalFolderFail);
      } finally {
        setBusyId(null);
      }
      return;
    }
    setLocalFolderError(null);
    setLocalFolderOpen(true);
  }

  async function handleLocalFolderSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!localFolderPath.trim() || busyId === 'open-local') return;
    setLocalFolderError(null);
    setBusyId('open-local');
    try {
      const res = await api.openLocalFolder({
        folderPath: localFolderPath.trim(),
        name: localFolderName.trim() || undefined,
      });
      setLocalFolderOpen(false);
      setLocalFolderPath('');
      setLocalFolderName('');
      await onRefresh();
      onOpenProject(res.project.id);
    } catch (err) {
      setLocalFolderError(err instanceof Error ? err.message : t.openLocalFolderFail);
    } finally {
      setBusyId(null);
    }
  }

  async function handleImportZip(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 50 * 1024 * 1024) {
      setError(t.zipTooLarge);
      if (zipInputRef.current) zipInputRef.current.value = '';
      return;
    }
    setError(null);
    setBusyId('import');
    const reader = new FileReader();
    reader.onerror = () => {
      setError(t.importZipFail);
      setBusyId(null);
      if (zipInputRef.current) zipInputRef.current.value = '';
    };
    reader.onload = async () => {
      try {
        const dataUrl = String(reader.result || '');
        const base64 = dataUrl.split(',')[1] || '';
        const res = await api.importZipProject({
          name: file.name.replace(/\.zip$/i, ''),
          type: 'web',
          zipBase64: base64,
        });
        if (res.warning) {
          onImportWarning?.(res.warning);
        }
        await onRefresh();
        onOpenProject(res.projectId);
      } catch (err) {
        setError(err instanceof Error ? err.message : t.importZipFail);
      } finally {
        setBusyId(null);
        if (zipInputRef.current) zipInputRef.current.value = '';
      }
    };
    reader.readAsDataURL(file);
  }

  async function handleRenameSubmit(id: string) {
    if (renameSubmittingRef.current) return;
    const trimmed = renameValue.trim();
    if (!trimmed) {
      setRenamingId(null);
      return;
    }
    renameSubmittingRef.current = true;
    setError(null);
    setBusyId(id);
    try {
      await api.updateProject(id, { name: trimmed });
      setRenamingId(null);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t.renameProjectFail);
    } finally {
      setBusyId(null);
      renameSubmittingRef.current = false;
    }
  }

  async function handleDuplicate(proj: ProjectSummary) {
    if (busyId) return;
    setError(null);
    setBusyId(proj.id);
    try {
      await api.duplicateProject(proj.id);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t.duplicateProjectFail);
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleArchive(proj: ProjectSummary) {
    if (busyId) return;
    setError(null);
    setBusyId(proj.id);
    try {
      await api.updateProject(proj.id, { archived: !proj.archived });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : t.archiveProjectFail);
    } finally {
      setBusyId(null);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget || busyId) return;
    setDeleteError(null);
    setBusyId(deleteTarget.id);
    try {
      await api.deleteProject(deleteTarget.id);
      await onRefresh();
      setDeleteTarget(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : t.deleteProjectFail);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <main className="flex-1 overflow-y-auto px-4 sm:px-8 pt-6 pb-24 sm:py-8">
      <div className="mx-auto max-w-[1200px] space-y-5 carmen-fade-in">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-[22px] font-semibold tracking-tight text-[var(--text)]">{t.projectsTitle}</h1>
            <p className="text-[12.5px] text-[var(--text-muted)] tabular-nums mt-0.5">
              {filter === 'archived'
                ? `${archivedProjectsCount} ${t.archivedProjectsCount}`
                : `${activeProjectsCount} ${t.savedProjectsCount}`}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input ref={zipInputRef} type="file" accept=".zip" onChange={handleImportZip} className="hidden" />
            <button
              type="button"
              onClick={() => {
                setGhImportError(null);
                setGithubImportOpen(true);
              }}
              className="h-9 px-3 rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface)] hover:bg-[var(--surface-2)] text-[13px] font-medium text-[var(--text)] flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
            >
              <GitBranch className="w-3.5 h-3.5" strokeWidth={1.6} />
              <span>{isId ? 'Impor GitHub' : 'Import GitHub'}</span>
            </button>
            {desktopMode && (
              <button
                type="button"
                disabled={busyId === 'open-local'}
                onClick={() => void handleOpenLocalFolderClick()}
                className="h-9 px-3 rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface)] hover:bg-[var(--surface-2)] text-[13px] font-medium text-[var(--text)] flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer transition-colors"
              >
                {busyId === 'open-local' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.6} />
                ) : (
                  <FolderOpen className="w-3.5 h-3.5" strokeWidth={1.6} />
                )}
                <span>{t.openLocalFolder}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => zipInputRef.current?.click()}
              disabled={busyId === 'import'}
              className="h-9 px-3 rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface)] hover:bg-[var(--surface-2)] text-[13px] font-medium text-[var(--text)] flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50 cursor-pointer transition-colors"
            >
              {busyId === 'import' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.6} />
              ) : (
                <Upload className="w-3.5 h-3.5" strokeWidth={1.6} />
              )}
              <span>{t.importZip}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setCreateError(null);
                setNewName('');
                setCreateOpen(true);
              }}
              className="h-9 px-3.5 rounded-[7px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer shadow-[var(--shadow-xs)] transition-colors"
            >
              <Plus className="w-4 h-4" strokeWidth={1.8} />
              <span>{t.newProject}</span>
            </button>
          </div>
        </div>

        {/* Full-width search & compact filter toggle */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
          <div className="relative flex-1 min-w-0">
            <Search
              className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              strokeWidth={1.6}
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t.searchProjects}
              aria-label={t.searchProjects}
              className="w-full h-9 rounded-[8px] border border-[var(--border)] bg-[var(--surface)] pl-9 pr-3 text-[13px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)] focus:outline-none"
            />
          </div>

          <div
            role="group"
            aria-label={t.filterProjectsAria}
            className="inline-flex items-center gap-1 rounded-[8px] border border-[var(--border)] bg-[var(--surface)] p-0.5 self-start sm:self-auto shrink-0"
          >
            {(
              [
                ['all', t.filterAll],
                ['archived', t.filterArchived],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={filter === id}
                onClick={() => setFilter(id)}
                className={`min-h-[32px] px-3 rounded-[6px] text-[12px] whitespace-nowrap cursor-pointer transition-colors ${
                  filter === id
                    ? 'bg-[var(--accent)] text-white font-semibold border border-[var(--accent)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text)] font-medium border border-transparent'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-[8px] border border-[var(--error)] bg-[var(--error-soft)] px-3.5 py-2.5 text-[13px] text-[var(--error-text)]"
          >
            {error}
          </div>
        )}

        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((card) => (
              <div
                key={card}
                className="h-[118px] rounded-[10px] border border-[var(--border)] bg-[var(--surface)] p-3.5 flex flex-col justify-between animate-pulse"
              >
                <div className="space-y-2">
                  <div className="h-4 w-2/3 rounded bg-[var(--surface-2)]" />
                  <div className="h-5 w-1/2 rounded bg-[var(--surface-2)]" />
                </div>
                <div className="flex items-center justify-between">
                  <div className="h-4 w-20 rounded bg-[var(--surface-2)]" />
                  <div className="h-7 w-14 rounded bg-[var(--surface-2)]" />
                </div>
              </div>
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="rounded-[10px] border border-[var(--border)] bg-[var(--surface)] p-8 text-center">
            <p className="text-[13px] text-[var(--text-muted)] mb-3">
              {baseBucketEmpty && !search.trim() ? t.emptyProjects : t.emptyFilteredProjects}
            </p>
            {!baseBucketEmpty && hasActiveFilter ? (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setFilter('all');
                }}
                className="h-9 px-3.5 rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[13px] font-medium text-[var(--text)] cursor-pointer"
              >
                {t.clearFilters}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setCreateError(null);
                  setCreateOpen(true);
                }}
                className="h-9 px-4 rounded-[7px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-medium cursor-pointer"
              >
                {t.newProject}
              </button>
            )}
          </div>
        ) : (
          <div
            aria-label={t.projectsTableAria}
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3"
          >
            {filtered.map((proj, idx) => {
              const rowBusy = busyId === proj.id;
              const isMenuOpen = openMenuId === proj.id;
              const stackLabel = (proj.stack || t.web).trim();
              return (
                <article
                  key={proj.id}
                  className={`relative rounded-[12px] border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)] p-4 flex flex-col justify-between gap-3 transition-colors ${
                    isMenuOpen ? 'z-20' : ''
                  } ${idx >= 12 ? 'carmen-deferred-item' : ''}`}
                >
                  <div className="space-y-2 min-w-0">
                    {renamingId === proj.id ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleRenameSubmit(proj.id);
                        }}
                        className="flex items-center gap-1.5"
                      >
                        <input
                          autoFocus
                          value={renameValue}
                          aria-label={t.projectNameLabel}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              e.preventDefault();
                              renameSubmittingRef.current = true;
                              setRenamingId(null);
                              requestAnimationFrame(() => {
                                renameSubmittingRef.current = false;
                              });
                            }
                          }}
                          className="flex-1 min-w-0 h-8 rounded-[6px] border border-[var(--accent)] bg-[var(--bg)] px-2 text-[13px] text-[var(--text)] focus:ring-1 focus:ring-[var(--accent)] focus:outline-none"
                        />
                        <button
                          type="submit"
                          disabled={rowBusy || !renameValue.trim()}
                          aria-label={t.save}
                          className="h-8 w-8 rounded-[6px] bg-[var(--accent)] text-white flex items-center justify-center shrink-0 disabled:opacity-50 cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" strokeWidth={2} />
                        </button>
                        <button
                          type="button"
                          aria-label={t.cancel}
                          onClick={() => {
                            renameSubmittingRef.current = true;
                            setRenamingId(null);
                            requestAnimationFrame(() => {
                              renameSubmittingRef.current = false;
                            });
                          }}
                          className="h-8 w-8 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text-muted)] flex items-center justify-center shrink-0 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" strokeWidth={2} />
                        </button>
                      </form>
                    ) : (
                      <div className="flex items-start justify-between gap-1.5">
                        <button
                          type="button"
                          onClick={() => onOpenProject(proj.id)}
                          title={proj.name}
                          className="min-h-[32px] text-[14px] font-semibold text-[var(--text)] hover:text-[var(--accent-text)] text-left truncate flex-1 min-w-0 cursor-pointer transition-colors"
                        >
                          {proj.name}
                        </button>

                        <div className="relative shrink-0" data-project-menu-root>
                          <button
                            type="button"
                            disabled={rowBusy}
                            aria-label={`${isId ? 'Menu aksi untuk' : 'Actions for'} ${proj.name}`}
                            aria-haspopup="menu"
                            aria-expanded={isMenuOpen}
                            onClick={() => setOpenMenuId((prev) => (prev === proj.id ? null : proj.id))}
                            className="h-8 w-8 rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] flex items-center justify-center cursor-pointer disabled:opacity-50"
                          >
                            {rowBusy ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.7} />
                            ) : (
                              <MoreHorizontal className="w-4 h-4" strokeWidth={1.7} />
                            )}
                          </button>

                          {isMenuOpen && (
                            <div
                              role="menu"
                              aria-label={`${isId ? 'Aksi proyek' : 'Project actions'} ${proj.name}`}
                              className="absolute right-0 top-9 z-30 min-w-[160px] rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-2)] shadow-[var(--shadow-md)] py-1"
                            >
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setOpenMenuId(null);
                                  setRenamingId(proj.id);
                                  setRenameValue(proj.name);
                                }}
                                className="min-h-[32px] w-full px-3 flex items-center gap-2 text-[12px] text-[var(--text)] hover:bg-[var(--surface-hover)] cursor-pointer"
                              >
                                <Edit3 className="w-3.5 h-3.5 text-[var(--text-muted)]" strokeWidth={1.6} />
                                <span>{t.rename}</span>
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setOpenMenuId(null);
                                  void handleDuplicate(proj);
                                }}
                                className="min-h-[32px] w-full px-3 flex items-center gap-2 text-[12px] text-[var(--text)] hover:bg-[var(--surface-hover)] cursor-pointer"
                              >
                                <Copy className="w-3.5 h-3.5 text-[var(--text-muted)]" strokeWidth={1.6} />
                                <span>{t.duplicate}</span>
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setOpenMenuId(null);
                                  void handleToggleArchive(proj);
                                }}
                                className="min-h-[32px] w-full px-3 flex items-center gap-2 text-[12px] text-[var(--text)] hover:bg-[var(--surface-hover)] cursor-pointer"
                              >
                                <Archive className="w-3.5 h-3.5 text-[var(--text-muted)]" strokeWidth={1.6} />
                                <span>{proj.archived ? t.unarchive : t.archive}</span>
                              </button>
                              <div className="my-1 border-t border-[var(--border)]" />
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setOpenMenuId(null);
                                  setDeleteError(null);
                                  setDeleteTarget(proj);
                                }}
                                className="min-h-[32px] w-full px-3 flex items-center gap-2 text-[12px] text-[var(--error-text)] hover:bg-[var(--error-soft)] cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" strokeWidth={1.6} />
                                <span>{t.delete}</span>
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      <span
                        title={stackLabel}
                        className="inline-block px-2 py-0.5 rounded-[5px] border border-[var(--border)] bg-[var(--bg)] text-[11px] text-[var(--text-muted)] truncate max-w-full"
                      >
                        {stackLabel}
                      </span>
                      {proj.localFolderPath && (
                        <span
                          title={proj.localFolderPath}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[5px] border border-[var(--accent-border)] bg-[var(--accent-soft)] text-[11px] text-[var(--accent-text)] shrink-0"
                        >
                          <FolderOpen className="w-3 h-3" strokeWidth={1.6} />
                          <span>{t.localFolderBadge}</span>
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border)]/60">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="px-1.5 py-0.5 rounded-[4px] border border-[var(--border)] bg-[var(--bg)] font-mono text-[11px] text-[var(--text-muted)] tabular-nums shrink-0">
                        v{proj.versionCount}
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)] truncate tabular-nums">
                        {formatDateTime(proj.updatedAt, locale)}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={rowBusy}
                      onClick={() => onOpenProject(proj.id)}
                      className="h-8 px-3 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-2)] hover:border-[var(--accent-border)] hover:bg-[var(--accent-soft)] text-[12px] font-medium text-[var(--text)] inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer shrink-0 transition-colors"
                    >
                      <span>{t.open}</span>
                      <ArrowRight className="w-3.5 h-3.5" strokeWidth={1.7} />
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* Create Project Dialog */}
      <ModalShell
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        busy={busyId === 'create'}
        ariaLabelledBy={createTitleId}
        maxWidthClass="max-w-[440px]"
        className="p-5 !bg-[var(--surface)] !border-[var(--border-strong)]"
      >
        <h2 id={createTitleId} className="text-[16px] font-semibold text-[var(--text)] mb-4">
          {t.newProject}
        </h2>
        <form onSubmit={handleCreate} className="space-y-4">
          <div>
            <label htmlFor="new-proj-name" className="block text-[12px] font-medium text-[var(--text-muted)] mb-1">
              {t.projectNameLabel}
            </label>
            <input
              id="new-proj-name"
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder={t.projectNamePlaceholder}
              className="w-full h-9 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)] focus:outline-none"
            />
          </div>

          {createError && (
            <div
              role="alert"
              className="rounded-[6px] border border-[var(--error)] bg-[var(--error-soft)] px-3 py-2 text-[12px] text-[var(--error-text)]"
            >
              {createError}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={busyId === 'create'}
              onClick={() => setCreateOpen(false)}
              className="h-9 px-3.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[13px] text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-50 cursor-pointer"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              disabled={busyId === 'create' || !newName.trim()}
              className="h-9 px-4 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-medium flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {busyId === 'create' && <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.6} />}
              <span>{t.newProject}</span>
            </button>
          </div>
        </form>
      </ModalShell>

      {/* Import GitHub Dialog */}
      <ModalShell
        open={githubImportOpen}
        onClose={() => setGithubImportOpen(false)}
        busy={busyId === 'import-gh'}
        ariaLabelledBy={ghImportTitleId}
        maxWidthClass="max-w-[460px]"
        className="p-5 !bg-[var(--surface)] !border-[var(--border-strong)]"
      >
        <h2 id={ghImportTitleId} className="text-[16px] font-semibold text-[var(--text)] mb-3">
          {isId ? 'Impor Repositori GitHub' : 'Import GitHub Repository'}
        </h2>
        <form onSubmit={handleImportGitHub} className="space-y-3">
          <div>
            <label htmlFor="gh-repo-url" className="block text-[12px] font-medium text-[var(--text-muted)] mb-1">
              GitHub Repository URL
            </label>
            <input
              id="gh-repo-url"
              required
              value={ghRepoUrl}
              onChange={(e) => setGhRepoUrl(e.target.value)}
              placeholder="https://github.com/owner/repo"
              className="w-full h-9 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-[13px] font-mono text-[var(--text)] focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)] focus:outline-none"
            />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label htmlFor="gh-branch" className="block text-[12px] font-medium text-[var(--text-muted)] mb-1">
                Branch ({isId ? 'opsional' : 'optional'})
              </label>
              <input
                id="gh-branch"
                value={ghBranch}
                onChange={(e) => setGhBranch(e.target.value)}
                placeholder="main"
                className="w-full h-9 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-[13px] font-mono text-[var(--text)] focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)] focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="gh-name" className="block text-[12px] font-medium text-[var(--text-muted)] mb-1">
                {isId ? 'Nama proyek' : 'Project name'}
              </label>
              <input
                id="gh-name"
                value={ghProjectName}
                onChange={(e) => setGhProjectName(e.target.value)}
                placeholder="Auto"
                className="w-full h-9 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)] focus:outline-none"
              />
            </div>
          </div>
          {ghImportError && (
            <div
              role="alert"
              className="rounded-[6px] border border-[var(--error)] bg-[var(--error-soft)] px-3 py-2 text-[12px] text-[var(--error-text)]"
            >
              {ghImportError}
            </div>
          )}
          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={busyId === 'import-gh'}
              onClick={() => setGithubImportOpen(false)}
              className="h-9 px-3.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[13px] text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              disabled={busyId === 'import-gh' || !ghRepoUrl.trim()}
              className="h-9 px-4 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-medium flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {busyId === 'import-gh' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{isId ? 'Impor' : 'Import'}</span>
            </button>
          </div>
        </form>
      </ModalShell>

      {/* Open Local Folder Modal (fallback when native Electron dialog unavailable) */}
      <ModalShell
        open={localFolderOpen}
        ariaLabelledBy={localFolderTitleId}
        busy={busyId === 'open-local'}
        onClose={() => setLocalFolderOpen(false)}
        maxWidthClass="max-w-md"
        className="p-5 !bg-[var(--surface)] !border-[var(--border-strong)]"
      >
        <form onSubmit={handleLocalFolderSubmit} className="space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <h2 id={localFolderTitleId} className="text-[15px] font-semibold text-[var(--text)]">
              {t.openLocalFolderTitle}
            </h2>
            <button
              type="button"
              onClick={() => setLocalFolderOpen(false)}
              className="w-8 h-8 rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] flex items-center justify-center cursor-pointer"
              aria-label={t.close}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <p className="text-[12px] text-[var(--text-muted)] leading-relaxed">
            {t.openLocalFolderDesc}
          </p>
          <div>
            <label htmlFor="local-folder-path" className="block text-[12px] font-medium text-[var(--text-muted)] mb-1">
              Path Folder
            </label>
            <input
              id="local-folder-path"
              required
              autoFocus
              value={localFolderPath}
              onChange={(e) => setLocalFolderPath(e.target.value)}
              placeholder={t.openLocalFolderPlaceholder}
              className="w-full h-9 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-[13px] font-mono text-[var(--text)] focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)] focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="local-folder-name" className="block text-[12px] font-medium text-[var(--text-muted)] mb-1">
              {t.projectNameLabel} ({isId ? 'opsional' : 'optional'})
            </label>
            <input
              id="local-folder-name"
              value={localFolderName}
              onChange={(e) => setLocalFolderName(e.target.value)}
              placeholder="Auto"
              className="w-full h-9 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)] focus:outline-none"
            />
          </div>
          {localFolderError && (
            <div
              role="alert"
              className="rounded-[6px] border border-[var(--error)] bg-[var(--error-soft)] px-3 py-2 text-[12px] text-[var(--error-text)]"
            >
              {localFolderError}
            </div>
          )}
          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={busyId === 'open-local'}
              onClick={() => setLocalFolderOpen(false)}
              className="h-9 px-3.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[13px] text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              disabled={busyId === 'open-local' || !localFolderPath.trim()}
              className="h-9 px-4 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-medium flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {busyId === 'open-local' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{t.open}</span>
            </button>
          </div>
        </form>
      </ModalShell>

      {/* Delete Project Confirmation */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        locale={locale}
        title={t.confirmDeleteProjectTitle}
        description={t.confirmDeleteProjectBody.replace('{name}', deleteTarget?.name || '')}
        confirmLabel={t.confirmDeleteProjectButton}
        danger
        busy={Boolean(deleteTarget && busyId === deleteTarget.id)}
        error={deleteError}
        onConfirm={() => void handleConfirmDelete()}
        onClose={() => {
          setDeleteError(null);
          setDeleteTarget(null);
        }}
      />
    </main>
  );
}
