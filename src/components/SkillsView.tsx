import {
  AlertCircle,
  Check,
  CheckCircle2,
  Download,
  Eye,
  FileCode2,
  History,
  Loader2,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
} from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { COPY, formatDateTime } from '../i18n';
import { api } from '../lib/api';
import type {
  Locale,
  MarketplaceCatalogData,
  RegisteredAgentToolInfo,
  SkillAnalyticsSummary,
  SkillCategory,
  SkillInstallHistoryItem,
  SkillMetadataItem,
  SkillPackageDetail,
  SkillPermission,
  SkillVersionItem,
} from '../types';
import { ConfirmDialog, ModalShell } from './ConfirmDialog';
import { PluginsTabPanel } from './skills/PluginsTabPanel';

interface SkillsViewProps {
  locale: Locale;
  isAdmin?: boolean;
}

type SkillsTab = 'installed' | 'create' | 'marketplace' | 'plugins' | 'analytics';

const SKILL_CATEGORY_LIST: SkillCategory[] = [
  'frontend',
  'backend',
  'development',
  'architecture',
  'database',
  'api',
  'security',
  'testing',
  'debugging',
  'devops',
  'cloud',
  'mobile',
  'release',
  'ai-engineering',
  'agents',
];

function trustDotClass(status: string): string {
  const s = status.toLowerCase();
  if (s === 'success' || s === 'ok' || s === 'completed') return 'bg-[var(--success)]';
  if (s === 'fallback' || s === 'warning') return 'bg-[var(--warning)]';
  if (s === 'denied' || s === 'failed' || s === 'error') return 'bg-[var(--error)]';
  return 'bg-[var(--text-muted)]';
}

export function SkillsView({ locale, isAdmin = false }: SkillsViewProps) {
  const t = COPY[locale];
  const isId = locale === 'id';
  const fileInputRef = useRef<HTMLInputElement>(null);
  const inspectTitleId = useId();
  const permTitleId = useId();

  const [tab, setTab] = useState<SkillsTab>('installed');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [skills, setSkills] = useState<SkillMetadataItem[]>([]);
  const [tools, setTools] = useState<RegisteredAgentToolInfo[]>([]);
  const [analytics, setAnalytics] = useState<SkillAnalyticsSummary | null>(null);
  const [marketplace, setMarketplace] = useState<MarketplaceCatalogData | null>(null);

  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<SkillCategory | 'all'>('all');
  const [frameworkFilter, setFrameworkFilter] = useState<string>('all');
  const [originFilter, setOriginFilter] = useState<'all' | 'builtin' | 'created' | 'imported'>('all');
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);

  const [marketSearch, setMarketSearch] = useState('');
  const [marketCategory, setMarketCategory] = useState<SkillCategory | 'all'>('all');
  const [marketFramework, setMarketFramework] = useState<string>('all');
  const [busySkillId, setBusySkillId] = useState<string | null>(null);

  // Inspect & Edit Modal
  const [inspectOpen, setInspectOpen] = useState(false);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectDetail, setInspectDetail] = useState<SkillPackageDetail | null>(null);
  const [inspectVersions, setInspectVersions] = useState<SkillVersionItem[]>([]);
  const [inspectHistory, setInspectHistory] = useState<SkillInstallHistoryItem[]>([]);
  const [inspectValidation, setInspectValidation] = useState<{
    valid: boolean;
    errors: string[];
    warnings: string[];
  } | null>(null);
  const [editMdDraft, setEditMdDraft] = useState('');
  const [editingMd, setEditingMd] = useState(false);
  const [savingMd, setSavingMd] = useState(false);

  // Permission Approval Modal
  const [permModalSkill, setPermModalSkill] = useState<SkillMetadataItem | null>(null);
  const [permSelection, setPermSelection] = useState<SkillPermission[]>([]);
  const [approvingPerm, setApprovingPerm] = useState(false);

  // Delete confirmation
  const [deleteTarget, setDeleteTarget] = useState<SkillMetadataItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const inspectSeqRef = useRef(0);

  // Create Skill form state
  const [createScope, setCreateScope] = useState<'user' | 'builtin'>('user');
  const [createName, setCreateName] = useState('');
  const [createCategory, setCreateCategory] = useState<SkillCategory>('development');
  const [createDesc, setCreateDesc] = useState('');
  const [createTools, setCreateTools] = useState<string[]>(['list_files', 'read_file', 'validate_project']);
  const [createWorkflowText, setCreateWorkflowText] = useState(
    'Inspeksi struktur proyek dan file terkait menggunakan list_files dan read_file.\nTerapkan perbaikan minimal sesuai standar proyek.\nVerifikasi hasil dengan validate_project.'
  );
  const [createExecutionMode, setCreateExecutionMode] = useState<'sequential' | 'parallel-safe'>('sequential');
  const [skillMdEdited, setSkillMdEdited] = useState(false);
  const [customSkillMd, setCustomSkillMd] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (!openMenuId) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest('[data-skill-menu-root]')) {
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

  const loadSkillsData = useCallback(async () => {
    setError(null);
    try {
      const res = await api.listSkills({ includeDisabled: true });
      setSkills(res.skills);
      setTools(res.tools);
      setAnalytics(res.analytics);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat daftar skill.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    api
      .listSkills({ includeDisabled: true })
      .then((res) => {
        if (!active) return;
        setError(null);
        setSkills(res.skills);
        setTools(res.tools);
        setAnalytics(res.analytics);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Gagal memuat daftar skill.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (tab === 'marketplace' && !marketplace) {
      api
        .getSkillMarketplace()
        .then((res) => {
          if (active) setMarketplace(res);
        })
        .catch((err) => {
          if (active) setError(err instanceof Error ? err.message : 'Gagal memuat katalog skill.');
        });
    } else if (tab === 'analytics') {
      api
        .getSkillAnalytics()
        .then((res) => {
          if (active) setAnalytics(res.analytics);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [tab, marketplace]);

  const availableFrameworks = useMemo(() => {
    const set = new Set<string>();
    for (const s of skills) {
      for (const fw of s.manifest.frameworks || []) {
        if (fw) set.add(fw);
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [skills]);

  const filteredSkills = useMemo(() => {
    const q = search.trim().toLowerCase();
    return skills.filter((s) => {
      if (categoryFilter !== 'all' && s.category !== categoryFilter) return false;
      if (originFilter !== 'all' && s.source !== originFilter) return false;
      if (frameworkFilter !== 'all' && !(s.manifest.frameworks || []).includes(frameworkFilter)) return false;
      if (!q) return true;
      return (
        s.slug.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q) ||
        s.manifest.tags.some((tag) => tag.toLowerCase().includes(q)) ||
        (s.manifest.frameworks || []).some((fw) => fw.toLowerCase().includes(q))
      );
    });
  }, [skills, search, categoryFilter, originFilter, frameworkFilter]);

  const filteredMarketplaceItems = useMemo(() => {
    const items = marketplace?.items || [];
    const q = marketSearch.trim().toLowerCase();
    return items.filter((item) => {
      if (marketCategory !== 'all' && item.category !== marketCategory) return false;
      if (marketFramework !== 'all' && !(item.frameworks || []).includes(marketFramework)) return false;
      if (!q) return true;
      return (
        item.slug.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        (item.tags || []).some((tag) => tag.toLowerCase().includes(q)) ||
        (item.frameworks || []).some((fw) => fw.toLowerCase().includes(q))
      );
    });
  }, [marketplace, marketSearch, marketCategory, marketFramework]);

  const generatedSkillMd = useMemo(() => {
    const slug = (createName.trim() || 'custom-skill').toLowerCase();
    const desc = createDesc.trim() || (isId ? 'Deskripsi singkat kegunaan skill.' : 'Brief description of this skill.');
    const steps = createWorkflowText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    return [
      '---',
      `name: ${slug}`,
      `description: ${desc}`,
      `category: ${createCategory}`,
      'version: 1.0.0',
      `tags: [${createCategory}]`,
      `tools: [${createTools.join(', ')}]`,
      'permissions: [READ]',
      `execution_mode: ${createExecutionMode}`,
      '---',
      '## Purpose',
      desc,
      '## When to use',
      `Use when the task matches ${createCategory} workflows for ${slug}.`,
      '## Required context',
      'Inspect project structure and relevant source files before modifying code.',
      '## Workflow',
      ...(steps.length > 0 ? steps.map((s, idx) => `${idx + 1}. ${s}`) : ['1. Inspect and apply targeted edits.']),
      '## Tool mapping',
      createTools.length > 0 ? createTools.map((tool) => `- ${tool}`).join('\n') : '- read_file',
      '## Verification',
      '- Run validate_project or relevant project tests after edits.',
      '## Failure handling',
      '- Stop and report exact diagnostics if verification fails; apply minimal targeted fixes.',
      '## Safety constraints',
      '- Never bypass sandbox restrictions or expose secrets.',
      '## Examples',
      `- Apply ${slug} on a matching ${createCategory} request.`,
    ].join('\n');
  }, [createCategory, createDesc, createExecutionMode, createName, createTools, createWorkflowText, isId]);

  const activeSkillMdValue = skillMdEdited ? customSkillMd : generatedSkillMd;

  async function handleToggleEnabled(skill: SkillMetadataItem) {
    setBusySkillId(skill.id);
    setError(null);
    setNotice(null);
    try {
      await api.toggleUserSkill(skill.id, !skill.enabled);
      await loadSkillsData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengubah status skill.');
    } finally {
      setBusySkillId(null);
    }
  }

  async function handleInspect(skillIdOrSlug: string) {
    const seq = ++inspectSeqRef.current;
    setInspectOpen(true);
    setInspectLoading(true);
    setEditingMd(false);
    setInspectHistory([]);
    setError(null);
    try {
      const detail = await api.getSkillDetail(skillIdOrSlug);
      if (inspectSeqRef.current !== seq) return;
      setInspectDetail(detail.skill);
      setInspectVersions(detail.versions);
      setInspectValidation(detail.validation);
      setEditMdDraft(detail.skill.skillMd);
      api
        .getSkillInstallHistory(detail.skill.id)
        .then((histRes) => {
          if (inspectSeqRef.current === seq) {
            setInspectHistory(histRes.history || []);
          }
        })
        .catch(() => {
          if (inspectSeqRef.current === seq) {
            setInspectHistory([]);
          }
        });
    } catch (err) {
      if (inspectSeqRef.current !== seq) return;
      setError(err instanceof Error ? err.message : 'Gagal memuat detail skill.');
      setInspectOpen(false);
    } finally {
      if (inspectSeqRef.current === seq) {
        setInspectLoading(false);
      }
    }
  }

  async function handleSaveSkillMdEdit() {
    if (!inspectDetail || !editMdDraft.trim()) return;
    setSavingMd(true);
    setError(null);
    try {
      const res = await api.updateSkill(inspectDetail.id, {
        skillMd: editMdDraft,
        changelog: 'Pembaruan melalui UI Inspeksi Skill',
      });
      setInspectDetail(res.skill);
      setEditingMd(false);
      await handleInspect(res.skill.id);
      await loadSkillsData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan pembaruan SKILL.md.');
    } finally {
      setSavingMd(false);
    }
  }

  async function handleRollback(versionId: string) {
    if (!inspectDetail) return;
    setInspectLoading(true);
    setError(null);
    try {
      const res = await api.rollbackSkill(inspectDetail.id, versionId);
      setInspectDetail(res.skill);
      setEditMdDraft(res.skill.skillMd);
      await handleInspect(res.skill.id);
      await loadSkillsData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memulihkan versi skill.');
    } finally {
      setInspectLoading(false);
    }
  }

  function openPermissionModal(skill: SkillMetadataItem) {
    setPermModalSkill(skill);
    setPermSelection(skill.manifest.permissions.length > 0 ? [...skill.manifest.permissions] : ['READ']);
  }

  async function handleApprovePermissions() {
    if (!permModalSkill) return;
    setApprovingPerm(true);
    setError(null);
    setNotice(null);
    try {
      await api.approveSkill(permModalSkill.id, {
        permissions: permSelection,
        promoteTrust: true,
      });
      setPermModalSkill(null);
      await loadSkillsData();
      setNotice(
        isId
          ? `Permission skill "${permModalSkill.slug}" disetujui dan diaktifkan.`
          : `Permissions approved and "${permModalSkill.slug}" enabled.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyetujui permission skill.');
    } finally {
      setApprovingPerm(false);
    }
  }

  async function handleImportZipFile(file: File) {
    setError(null);
    setNotice(null);
    const maxZipBytes = 2 * 1024 * 1024;
    if (file.size > maxZipBytes) {
      setError(
        isId
          ? 'Ukuran file ZIP skill melebihi batas maksimal 2 MB.'
          : 'Skill ZIP file exceeds the 2 MB maximum size limit.'
      );
      return;
    }
    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const chunks: string[] = [];
      const chunkSize = 0x8000;
      for (let i = 0; i < bytes.byteLength; i += chunkSize) {
        chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
      }
      const zipBase64 = btoa(chunks.join(''));
      const res = await api.importSkillZip(zipBase64);
      await loadSkillsData();
      setTab('installed');
      setNotice(
        isId
          ? `Skill "${res.skill.slug}" diimpor sebagai UNTRUSTED (nonaktif). Tinjau & setujui izin sebelum mengaktifkannya.`
          : `Skill "${res.skill.slug}" imported as UNTRUSTED (disabled). Review and approve permissions before enabling.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengimpor paket ZIP skill.');
    }
  }

  async function handleCreateDraft(e: React.FormEvent) {
    e.preventDefault();
    if (!createName.trim() || !createDesc.trim()) return;
    setCreating(true);
    setError(null);
    setNotice(null);
    try {
      const workflowSteps = createWorkflowText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      const wantsBuiltin = isAdmin && createScope === 'builtin';
      const slug = createName.trim().toLowerCase();
      const finalSkillMd = skillMdEdited ? customSkillMd.trim() : wantsBuiltin ? generatedSkillMd : undefined;
      const res = await api.createSkill({
        ...(wantsBuiltin ? { scope: 'builtin' as const, enabled: true } : {}),
        ...(finalSkillMd ? { skillMd: finalSkillMd } : {}),
        name: slug,
        category: createCategory,
        description: createDesc.trim(),
        tools: createTools,
        workflowSteps,
        executionMode: createExecutionMode,
      });
      setCreateName('');
      setCreateDesc('');
      setCreateScope('user');
      setSkillMdEdited(false);
      setCustomSkillMd('');
      await loadSkillsData();
      setTab('installed');
      if (wantsBuiltin) {
        setNotice(isId ? 'Skill bawaan global berhasil dibuat.' : 'Global built-in skill created.');
      } else {
        setNotice(t.skillsCreatorSuccess);
        openPermissionModal(res.skill);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membuat skill baru.');
    } finally {
      setCreating(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.deleteSkill(deleteTarget.id);
      setDeleteTarget(null);
      await loadSkillsData();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Gagal menghapus skill.');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <main className="flex-1 w-full overflow-y-auto">
      <div className="w-full max-w-[1200px] mx-auto px-4 sm:px-8 pt-6 pb-24 sm:py-8 space-y-5 carmen-fade-in">
        {/* Top Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5 min-w-0">
            <h1 className="text-[22px] font-semibold tracking-tight text-[var(--text)]">{t.skillsTitle}</h1>
            <p className="text-[13px] text-[var(--text-muted)]">{t.skillsSubtitle}</p>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <input
              ref={fileInputRef}
              type="file"
              accept=".zip"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void handleImportZipFile(file);
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="h-9 px-3 rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface)] hover:bg-[var(--surface-2)] text-[13px] font-medium text-[var(--text)] flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
            >
              <Upload className="w-3.5 h-3.5" strokeWidth={1.6} />
              <span>{t.skillsImportZip}</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('create')}
              className="h-9 px-3.5 rounded-[7px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer shadow-[var(--shadow-xs)] transition-colors"
            >
              <Plus className="w-4 h-4" strokeWidth={1.8} />
              <span>{t.skillsCreateBtn}</span>
            </button>
          </div>
        </div>

        {/* 5 Horizontal Tabs */}
        <div
          role="tablist"
          aria-label={t.skillsTitle}
          className="flex items-center gap-1 sm:gap-2 border-b border-[var(--border)] overflow-x-auto no-scrollbar"
        >
          {(
            [
              ['installed', t.skillsTabInstalled],
              ['create', t.skillsTabCreate],
              ['marketplace', t.skillsTabMarketplace],
              ['plugins', t.skillsTabPlugins],
              ['analytics', t.skillsTabAnalytics],
            ] as Array<[SkillsTab, string]>
          ).map(([id, label]) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(id)}
                className={`min-h-[36px] px-3 border-b-2 text-[13px] font-medium whitespace-nowrap cursor-pointer transition-colors ${
                  active
                    ? 'border-[var(--accent)] text-[var(--text)]'
                    : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text)]'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-[8px] border border-[var(--error)] bg-[var(--error-soft)] px-3.5 py-2.5 text-[13px] text-[var(--error-text)] flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.6} />
            <span>{error}</span>
          </div>
        )}

        {notice && (
          <div
            role="status"
            className="rounded-[8px] border border-[var(--success)]/60 bg-[var(--success-soft)] px-3.5 py-2.5 text-[13px] text-[var(--success-text)] flex items-start gap-2"
          >
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.6} />
            <span>{notice}</span>
          </div>
        )}

        {/* TAB 1: INSTALLED SKILLS */}
        {tab === 'installed' && (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row gap-2.5 sm:items-center justify-between">
              <div className="relative flex-1 max-w-md">
                <Search
                  className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  strokeWidth={1.6}
                />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t.skillsSearchPlaceholder}
                  aria-label={t.skillsSearchPlaceholder}
                  className="w-full h-9 pl-9 pr-3 rounded-[8px] border border-[var(--border)] bg-[var(--surface)] text-[13px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)] focus:outline-none"
                />
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <select
                  aria-label={isId ? 'Filter kategori skill' : 'Filter by category'}
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value as SkillCategory | 'all')}
                  className="h-9 px-2.5 rounded-[8px] border border-[var(--border)] bg-[var(--surface)] text-[12px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                >
                  <option value="all">{t.skillsCategoryAll}</option>
                  {SKILL_CATEGORY_LIST.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
                {availableFrameworks.length > 0 && (
                  <select
                    aria-label={isId ? 'Filter framework' : 'Filter by framework'}
                    value={frameworkFilter}
                    onChange={(e) => setFrameworkFilter(e.target.value)}
                    className="h-9 px-2.5 rounded-[8px] border border-[var(--border)] bg-[var(--surface)] text-[12px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                  >
                    <option value="all">{isId ? 'Semua Framework' : 'All Frameworks'}</option>
                    {availableFrameworks.map((fw) => (
                      <option key={fw} value={fw}>
                        {fw}
                      </option>
                    ))}
                  </select>
                )}
                <select
                  aria-label={isId ? 'Filter asal skill' : 'Filter by origin'}
                  value={!isAdmin && originFilter === 'builtin' ? 'all' : originFilter}
                  onChange={(e) => setOriginFilter(e.target.value as 'all' | 'builtin' | 'created' | 'imported')}
                  className="h-9 px-2.5 rounded-[8px] border border-[var(--border)] bg-[var(--surface)] text-[12px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                >
                  <option value="all">{isId ? 'Semua Sumber' : 'All Sources'}</option>
                  {isAdmin && <option value="builtin">Built-in</option>}
                  <option value="created">{isId ? 'Dibuat' : 'Created'}</option>
                  <option value="imported">{isId ? 'Diimpor' : 'Imported'}</option>
                </select>
              </div>
            </div>

            {loading ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 animate-pulse">
                {[1, 2, 3, 4, 5, 6, 7, 8].map((row) => (
                  <div
                    key={row}
                    className="h-[76px] rounded-[10px] border border-[var(--border)] bg-[var(--surface)] px-3.5 py-3 space-y-2"
                  >
                    <div className="h-4 w-2/3 rounded bg-[var(--surface-2)]" />
                    <div className="h-3 w-1/2 rounded bg-[var(--surface-2)]" />
                  </div>
                ))}
              </div>
            ) : filteredSkills.length === 0 ? (
              <div className="rounded-[10px] border border-[var(--border)] bg-[var(--surface)] p-8 text-center space-y-2">
                <div className="text-[14px] font-medium text-[var(--text)]">
                  {!isAdmin && skills.length === 0 ? t.skillsUserEmptyTitle : t.skillsEmptyTitle}
                </div>
                <div className="text-[13px] text-[var(--text-muted)]">
                  {!isAdmin && skills.length === 0 ? t.skillsUserEmptyBody : t.skillsEmptyBody}
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {filteredSkills.map((skill, idx) => {
                  const needsApproval = skill.trustLevel === 'UNTRUSTED' || skill.trustLevel === 'DRAFT';
                  const isMenuOpen = openMenuId === skill.id;
                  return (
                    <article
                      key={skill.id}
                      className={`relative rounded-[12px] border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)] p-4 flex flex-col justify-between gap-2.5 transition-colors ${
                        isMenuOpen ? 'z-20' : ''
                      } ${idx >= 16 ? 'carmen-deferred-item' : ''}`}
                    >
                      <div className="space-y-1.5 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => void handleInspect(skill.id)}
                            title={skill.description || skill.name || skill.slug}
                            className="min-h-[28px] text-[13.5px] font-semibold text-[var(--text)] hover:text-[var(--accent-text)] truncate text-left flex-1 min-w-0 cursor-pointer transition-colors"
                          >
                            {skill.name || skill.slug}
                          </button>

                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              role="switch"
                              aria-checked={skill.enabled}
                              disabled={busySkillId === skill.id}
                              aria-label={`${skill.enabled ? t.skillsDisableBtn : t.skillsEnableBtn} ${skill.slug}`}
                              title={isAdmin && skill.source === 'builtin' ? t.skillsGlobalToggleHint : undefined}
                              onClick={() => void handleToggleEnabled(skill)}
                              className="min-h-[32px] min-w-[40px] flex items-center justify-center cursor-pointer disabled:opacity-50"
                            >
                              {busySkillId === skill.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--text-muted)]" />
                              ) : (
                                <span
                                  className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border transition-colors ${
                                    skill.enabled
                                      ? 'bg-[var(--accent)] border-[var(--accent)]'
                                      : 'bg-[var(--surface-2)] border-[var(--border-strong)]'
                                  }`}
                                >
                                  <span
                                    className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transform transition-transform mt-[2px] ${
                                      skill.enabled ? 'translate-x-[17px]' : 'translate-x-[2px]'
                                    }`}
                                  />
                                </span>
                              )}
                            </button>

                            <div className="relative" data-skill-menu-root>
                              <button
                                type="button"
                                aria-label={`${isId ? 'Menu aksi untuk' : 'Actions for'} ${skill.slug}`}
                                aria-haspopup="menu"
                                aria-expanded={isMenuOpen}
                                onClick={() => setOpenMenuId((prev) => (prev === skill.id ? null : skill.id))}
                                className="h-8 w-8 rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] flex items-center justify-center cursor-pointer"
                              >
                                <MoreHorizontal className="w-4 h-4" strokeWidth={1.7} />
                              </button>

                              {isMenuOpen && (
                                <div
                                  role="menu"
                                  aria-label={`${isId ? 'Aksi skill' : 'Skill actions'} ${skill.slug}`}
                                  className="absolute right-0 top-9 z-30 min-w-[168px] rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-2)] shadow-[var(--shadow-md)] py-1"
                                >
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      void handleInspect(skill.id);
                                    }}
                                    className="min-h-[32px] w-full px-3 flex items-center gap-2 text-[12px] text-[var(--text)] hover:bg-[var(--surface-hover)] cursor-pointer"
                                  >
                                    <Eye className="w-3.5 h-3.5 text-[var(--text-muted)]" strokeWidth={1.6} />
                                    <span>{t.skillsInspectBtn}</span>
                                  </button>
                                  {needsApproval && (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenMenuId(null);
                                        openPermissionModal(skill);
                                      }}
                                      className="min-h-[32px] w-full px-3 flex items-center gap-2 text-[12px] text-[var(--warning-text)] hover:bg-[var(--warning-soft)] cursor-pointer"
                                    >
                                      <ShieldAlert className="w-3.5 h-3.5" strokeWidth={1.6} />
                                      <span>{t.skillsApproveBtn}</span>
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      setError(null);
                                      void api
                                        .downloadSkillZip(skill.id, skill.slug)
                                        .catch((err) =>
                                          setError(
                                            err instanceof Error ? err.message : 'Gagal mengekspor paket ZIP skill.'
                                          )
                                        );
                                    }}
                                    className="min-h-[32px] w-full px-3 flex items-center gap-2 text-[12px] text-[var(--text)] hover:bg-[var(--surface-hover)] cursor-pointer"
                                  >
                                    <Download className="w-3.5 h-3.5 text-[var(--text-muted)]" strokeWidth={1.6} />
                                    <span>{t.skillsExportBtn}</span>
                                  </button>
                                  {(skill.source !== 'builtin' || isAdmin) && (
                                    <>
                                      <div className="my-1 border-t border-[var(--border)]" />
                                      <button
                                        type="button"
                                        role="menuitem"
                                        onClick={() => {
                                          setOpenMenuId(null);
                                          setDeleteError(null);
                                          setDeleteTarget(skill);
                                        }}
                                        className="min-h-[32px] w-full px-3 flex items-center gap-2 text-[12px] text-[var(--error-text)] hover:bg-[var(--error-soft)] cursor-pointer"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" strokeWidth={1.6} />
                                        <span>{t.delete}</span>
                                      </button>
                                    </>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="font-mono text-[11px] text-[var(--text-muted)] truncate">/{skill.slug}</div>

                        {skill.description && (
                          <p className="text-[12px] leading-relaxed text-[var(--text-muted)] line-clamp-2">
                            {skill.description}
                          </p>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border)]/60">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="px-2 py-0.5 rounded-[5px] border border-[var(--border)] bg-[var(--bg)] text-[11px] text-[var(--text-muted)] capitalize truncate">
                            {skill.category}
                          </span>
                          <span className="px-1.5 py-0.5 rounded-[5px] border border-[var(--border)] bg-[var(--bg)] font-mono text-[10.5px] text-[var(--text-muted)] tabular-nums shrink-0">
                            v{skill.currentVersion}
                          </span>
                        </div>
                        {needsApproval && (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[4px] border border-[var(--warning)]/40 bg-[var(--warning-soft)] text-[10px] font-medium text-[var(--warning-text)] shrink-0">
                            {skill.trustLevel}
                          </span>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* TAB 2: CREATE SKILL (2-Column) */}
        {tab === 'create' && (
          <form onSubmit={(e) => void handleCreateDraft(e)} className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            <div className="lg:col-span-5 rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4">
              <div className="pb-2 border-b border-[var(--border)]/70">
                <h2 className="text-[15px] font-semibold text-[var(--text)]">
                  {isId ? 'Buat Skill Baru' : 'Create New Skill'}
                </h2>
                <p className="text-[12px] text-[var(--text-muted)] mt-0.5">
                  {isId
                    ? 'Definisikan metadata, kategori, dan instruksi Markdown untuk skill kustom Anda.'
                    : 'Define metadata, category, and Markdown instructions for your custom skill.'}
                </p>
              </div>

              {isAdmin && (
                <div className="space-y-1.5">
                  <label htmlFor="skill-create-scope" className="block text-[12px] font-medium text-[var(--text)]">
                    {t.skillsCreateScopeLabel}
                  </label>
                  <select
                    id="skill-create-scope"
                    value={createScope}
                    onChange={(e) => setCreateScope(e.target.value as 'user' | 'builtin')}
                    className="w-full h-9 px-2.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                  >
                    <option value="user">{t.skillsCreateScopeUser}</option>
                    <option value="builtin">{t.skillsCreateScopeBuiltin}</option>
                  </select>
                </div>
              )}

              <div className="space-y-1.5">
                <label htmlFor="skill-create-name" className="block text-[12px] font-medium text-[var(--text)]">
                  {t.skillsCreateNameLabel}
                </label>
                <input
                  id="skill-create-name"
                  required
                  value={createName}
                  onChange={(e) => setCreateName(e.target.value)}
                  placeholder={t.skillsCreateNamePlaceholder}
                  className="w-full h-9 px-3 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] font-mono text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)] focus:outline-none"
                />
                <p className="text-[11px] text-[var(--text-muted)]">
                  {isId ? 'Identifier unik dalam sistem, contoh: custom-invoice-pdf' : 'Unique slug identifier, e.g. custom-invoice-pdf'}
                </p>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="skill-create-category" className="block text-[12px] font-medium text-[var(--text)]">
                  {t.skillsCreateCategoryLabel}
                </label>
                <select
                  id="skill-create-category"
                  value={createCategory}
                  onChange={(e) => setCreateCategory(e.target.value as SkillCategory)}
                  className="w-full h-9 px-2.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none capitalize"
                >
                  {SKILL_CATEGORY_LIST.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="skill-create-desc" className="block text-[12px] font-medium text-[var(--text)]">
                  {t.skillsCreateDescLabel}
                </label>
                <textarea
                  id="skill-create-desc"
                  required
                  rows={3}
                  value={createDesc}
                  onChange={(e) => setCreateDesc(e.target.value)}
                  placeholder={t.skillsCreateDescPlaceholder}
                  className="w-full p-2.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)] focus:outline-none resize-y"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="skill-create-mode" className="block text-[12px] font-medium text-[var(--text)]">
                  {t.skillsCreateModeLabel}
                </label>
                <select
                  id="skill-create-mode"
                  value={createExecutionMode}
                  onChange={(e) =>
                    setCreateExecutionMode(e.target.value === 'parallel-safe' ? 'parallel-safe' : 'sequential')
                  }
                  className="w-full h-9 px-2.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                >
                  <option value="sequential">sequential</option>
                  <option value="parallel-safe">parallel-safe</option>
                </select>
              </div>

              <details className="rounded-[8px] border border-[var(--border)] bg-[var(--bg)] p-3 space-y-3">
                <summary className="text-[12px] font-medium text-[var(--text)] cursor-pointer select-none">
                  {isId ? 'Konfigurasi Tool & Langkah Workflow (opsional)' : 'Tools & Workflow Steps (optional)'}
                </summary>
                <div className="pt-2 space-y-3">
                  <div className="space-y-1.5">
                    <div className="text-[11.5px] font-medium text-[var(--text-muted)]">{t.skillsCreateToolsLabel}</div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {tools.map((tool) => {
                        const selected = createTools.includes(tool.name);
                        return (
                          <button
                            key={tool.name}
                            type="button"
                            onClick={() =>
                              setCreateTools((prev) =>
                                prev.includes(tool.name) ? prev.filter((x) => x !== tool.name) : [...prev, tool.name]
                              )
                            }
                            className={`min-h-[32px] px-2.5 rounded-[6px] border text-left font-mono text-[11.5px] flex items-center justify-between gap-1.5 cursor-pointer ${
                              selected
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                                : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)]'
                            }`}
                          >
                            <span className="truncate">{tool.name}</span>
                            {selected && <Check className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="skill-create-workflow" className="block text-[11.5px] font-medium text-[var(--text-muted)]">
                      {t.skillsCreateWorkflowLabel}
                    </label>
                    <textarea
                      id="skill-create-workflow"
                      rows={3}
                      value={createWorkflowText}
                      onChange={(e) => setCreateWorkflowText(e.target.value)}
                      className="w-full p-2.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface)] text-[12px] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                </div>
              </details>

              <div className="space-y-1.5">
                <div className="text-[12px] font-medium text-[var(--text)]">{t.skillsImportZip}</div>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragActive(true);
                  }}
                  onDragLeave={() => setDragActive(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragActive(false);
                    const file = e.dataTransfer.files?.[0];
                    if (file) void handleImportZipFile(file);
                  }}
                  className={`w-full min-h-[84px] rounded-[8px] border border-dashed p-4 flex flex-col items-center justify-center gap-1.5 text-center cursor-pointer transition-colors ${
                    dragActive
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                      : 'border-[var(--border-strong)] bg-[var(--bg)] text-[var(--text-muted)] hover:border-[var(--accent-border)] hover:text-[var(--text)]'
                  }`}
                >
                  <Upload className="w-4 h-4" strokeWidth={1.6} />
                  <span className="text-[12px] font-medium text-[var(--text)]">
                    {isId ? 'Tarik & lepas file ZIP di sini, atau telusuri berkas' : 'Drag & drop a ZIP file here, or browse'}
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    {isId ? 'Mendukung format .zip (Maks. 2 MB)' : 'Supports .zip packages (Max 2 MB)'}
                  </span>
                </button>
              </div>
            </div>

            <div className="lg:col-span-7 rounded-[12px] border border-[var(--border)] bg-[var(--surface)] overflow-hidden flex flex-col">
              <div className="px-4 py-2.5 border-b border-[var(--border)] flex items-center justify-between gap-2 bg-[var(--surface)]">
                <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text)]">
                  <FileCode2 className="w-4 h-4 text-[var(--text-muted)]" strokeWidth={1.6} />
                  <span>SKILL.md</span>
                </div>
                <div className="flex items-center gap-2">
                  {skillMdEdited && (
                    <button
                      type="button"
                      onClick={() => {
                        setSkillMdEdited(false);
                        setCustomSkillMd('');
                      }}
                      className="h-8 px-2.5 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
                    >
                      {isId ? 'Reset Template' : 'Reset Template'}
                    </button>
                  )}
                  <span className="px-2 py-0.5 rounded-[5px] border border-[var(--border)] bg-[var(--bg)] text-[11px] text-[var(--text-muted)]">
                    Markdown &amp; Metadata
                  </span>
                </div>
              </div>

              <textarea
                aria-label="SKILL.md"
                value={activeSkillMdValue}
                onChange={(e) => {
                  setSkillMdEdited(true);
                  setCustomSkillMd(e.target.value);
                }}
                spellCheck={false}
                className="w-full min-h-[380px] lg:min-h-[440px] flex-1 p-4 bg-[var(--bg)] font-mono text-[12px] leading-relaxed text-[var(--text)] focus:outline-none focus:ring-1 focus:ring-inset focus:ring-[var(--accent)] resize-y"
              />

              <div className="px-4 py-3 border-t border-[var(--border)] bg-[var(--surface)] flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-mono text-[var(--text-muted)]">
                  Markdown &amp; YAML Frontmatter
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={creating}
                    onClick={() => setTab('installed')}
                    className="h-9 px-3.5 rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[13px] font-medium text-[var(--text)] hover:bg-[var(--surface-hover)] cursor-pointer disabled:opacity-50"
                  >
                    {t.cancel}
                  </button>
                  <button
                    type="submit"
                    disabled={creating}
                    className="h-9 px-4 rounded-[7px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-medium flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                  >
                    {creating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                    <span>{isId ? 'Simpan Skill' : t.skillsCreateSubmit}</span>
                  </button>
                </div>
              </div>
            </div>
          </form>
        )}

        {/* TAB 3: MARKETPLACE (4-Column Cards) */}
        {tab === 'marketplace' && (
          <div className="space-y-4">
            {marketplace && marketplace.remoteNotice && (
              <div className="rounded-[8px] border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-[12px] text-[var(--text-muted)] flex flex-wrap items-center justify-between gap-2">
                <span>{marketplace.remoteNotice}</span>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    void api
                      .getSkillMarketplace()
                      .then(setMarketplace)
                      .catch((err) =>
                        setError(err instanceof Error ? err.message : 'Gagal memuat katalog marketplace skill.')
                      );
                  }}
                  className="h-8 px-2.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[12px] text-[var(--text)] flex items-center gap-1.5 cursor-pointer shrink-0"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>{t.refreshModels}</span>
                </button>
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-2.5 sm:items-center justify-between">
              <div className="relative flex-1 max-w-md">
                <Search
                  className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  strokeWidth={1.6}
                />
                <input
                  type="search"
                  value={marketSearch}
                  onChange={(e) => setMarketSearch(e.target.value)}
                  placeholder={isId ? 'Cari katalog skill, tag, atau framework...' : 'Search skill catalog, tags, or frameworks...'}
                  aria-label={isId ? 'Cari katalog skill' : 'Search skill catalog'}
                  className="w-full h-9 pl-9 pr-3 rounded-[8px] border border-[var(--border)] bg-[var(--surface)] text-[13px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)] focus:outline-none"
                />
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <select
                  aria-label={isId ? 'Kategori katalog' : 'Catalog category'}
                  value={marketCategory}
                  onChange={(e) => setMarketCategory(e.target.value as SkillCategory | 'all')}
                  className="h-9 px-2.5 rounded-[8px] border border-[var(--border)] bg-[var(--surface)] text-[12px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                >
                  <option value="all">{t.skillsCategoryAll}</option>
                  {(marketplace?.categories || SKILL_CATEGORY_LIST).map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
                <select
                  aria-label={isId ? 'Framework katalog' : 'Catalog framework'}
                  value={marketFramework}
                  onChange={(e) => setMarketFramework(e.target.value)}
                  className="h-9 px-2.5 rounded-[8px] border border-[var(--border)] bg-[var(--surface)] text-[12px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                >
                  <option value="all">{isId ? 'Semua Framework' : 'All Frameworks'}</option>
                  {(marketplace?.frameworks || availableFrameworks).map((fw) => (
                    <option key={fw} value={fw}>
                      {fw}
                    </option>
                  ))}
                </select>
                <span className="text-[12px] font-mono tabular-nums text-[var(--text-muted)]">
                  {filteredMarketplaceItems.length}/{marketplace?.items.length || 0}
                </span>
              </div>
            </div>

            {filteredMarketplaceItems.length === 0 ? (
              <div className="rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-8 text-center text-[13px] text-[var(--text-muted)]">
                {marketplace ? (isId ? 'Tidak ada skill katalog yang cocok.' : 'No matching catalog skills.') : t.loadingApp}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {filteredMarketplaceItems.map((item) => (
                  <article
                    key={item.slug}
                    className="rounded-[12px] border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)] p-4 flex flex-col justify-between gap-3 transition-colors"
                  >
                    <div className="space-y-1.5 min-w-0">
                      <div className="text-[13.5px] font-semibold text-[var(--text)] truncate" title={item.name || item.slug}>
                        {item.name || item.slug}
                      </div>
                      {item.name && item.name.toLowerCase() !== item.slug.toLowerCase() && (
                        <div className="font-mono text-[11px] text-[var(--text-muted)] truncate">/{item.slug}</div>
                      )}
                      <p className="text-[12px] leading-relaxed text-[var(--text-muted)] line-clamp-2">
                        {item.description}
                      </p>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border)]/60">
                      <span className="px-2 py-0.5 rounded-[5px] border border-[var(--border)] bg-[var(--bg)] text-[11px] text-[var(--text-muted)] capitalize truncate">
                        {item.category}
                      </span>
                      {item.installed ? (
                        <button
                          type="button"
                          onClick={() => void handleInspect(item.slug)}
                          className="h-8 px-3 rounded-[6px] border border-[var(--success)]/35 bg-[var(--success-soft)] hover:bg-[var(--surface-hover)] text-[12px] font-medium text-[var(--success-text)] inline-flex items-center gap-1.5 cursor-pointer shrink-0 transition-colors"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" strokeWidth={1.7} />
                          <span>{isId ? 'Terpasang' : 'Installed'}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          title="ZIP import required"
                          onClick={() => fileInputRef.current?.click()}
                          className="h-8 px-3 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] hover:bg-[var(--surface-2)] text-[12px] font-medium text-[var(--text)] cursor-pointer shrink-0"
                        >
                          {t.skillsImportZip}
                        </button>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TAB 4: PLUGINS */}
        {tab === 'plugins' && <PluginsTabPanel locale={locale} />}

        {/* TAB 5: ANALYTICS */}
        {tab === 'analytics' && (() => {
          const totalExec = analytics?.totalExecutions ?? 0;
          const successCount = analytics?.successCount ?? 0;
          const fallbackCount = analytics?.fallbackCount ?? 0;
          const deniedCount = analytics?.deniedCount ?? 0;
          const avgDurationMs = analytics?.avgDurationMs ?? 0;
          const pct = (val: number) => (totalExec > 0 ? `${((val / totalExec) * 100).toFixed(1)}%` : '—');
          const statusPillClass = (status: string) => {
            const s = status.toLowerCase();
            if (s === 'success' || s === 'ok' || s === 'completed') {
              return 'border-[var(--success)]/35 bg-[var(--success-soft)] text-[var(--success-text)]';
            }
            if (s === 'fallback' || s === 'warning') {
              return 'border-[var(--warning)]/35 bg-[var(--warning-soft)] text-[var(--warning-text)]';
            }
            if (s === 'denied' || s === 'failed' || s === 'error') {
              return 'border-[var(--error)]/35 bg-[var(--error-soft)] text-[var(--error-text)]';
            }
            return 'border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)]';
          };
          return (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                <div className="rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-4">
                  <div className="text-[11.5px] font-medium text-[var(--text-muted)]">{t.skillsAnalyticsTotal}</div>
                  <div className="mt-1.5 text-[24px] font-semibold font-mono tabular-nums text-[var(--text)]">
                    {totalExec}
                  </div>
                  <div className="mt-1 text-[11px] text-[var(--text-muted)]">
                    {isId ? 'Eksekusi tercatat' : 'Recorded runs'}
                  </div>
                </div>
                <div className="rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-4">
                  <div className="flex items-center justify-between gap-2 text-[11.5px] font-medium text-[var(--text-muted)]">
                    <span>{t.skillsAnalyticsSuccess}</span>
                    <span className="w-2 h-2 rounded-full bg-[var(--success)] shrink-0" aria-hidden="true" />
                  </div>
                  <div className="mt-1.5 text-[24px] font-semibold font-mono tabular-nums text-[var(--success-text)]">
                    {successCount}
                  </div>
                  <div className="mt-1 text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                    {totalExec > 0 ? `${pct(successCount)} ${isId ? 'dari total' : 'of total'}` : isId ? 'Belum ada data' : 'No data yet'}
                  </div>
                </div>
                <div className="rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-4">
                  <div className="flex items-center justify-between gap-2 text-[11.5px] font-medium text-[var(--text-muted)]">
                    <span>{t.skillsAnalyticsFallback}</span>
                    <span className="w-2 h-2 rounded-full bg-[var(--warning)] shrink-0" aria-hidden="true" />
                  </div>
                  <div className="mt-1.5 text-[24px] font-semibold font-mono tabular-nums text-[var(--warning-text)]">
                    {fallbackCount}
                  </div>
                  <div className="mt-1 text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                    {totalExec > 0 ? `${pct(fallbackCount)} ${isId ? 'dari total' : 'of total'}` : isId ? 'Belum ada data' : 'No data yet'}
                  </div>
                </div>
                <div className="rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-4">
                  <div className="flex items-center justify-between gap-2 text-[11.5px] font-medium text-[var(--text-muted)]">
                    <span>{t.skillsAnalyticsDenied}</span>
                    <span className="w-2 h-2 rounded-full bg-[var(--error)] shrink-0" aria-hidden="true" />
                  </div>
                  <div className="mt-1.5 text-[24px] font-semibold font-mono tabular-nums text-[var(--error-text)]">
                    {deniedCount}
                  </div>
                  <div className="mt-1 text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                    {totalExec > 0 ? `${pct(deniedCount)} ${isId ? 'dari total' : 'of total'}` : isId ? 'Belum ada data' : 'No data yet'}
                  </div>
                </div>
                <div className="rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-4 col-span-2 sm:col-span-1">
                  <div className="text-[11.5px] font-medium text-[var(--text-muted)]">{t.skillsAnalyticsAvgDuration}</div>
                  <div className="mt-1.5 text-[24px] font-semibold font-mono tabular-nums text-[var(--text)]">
                    {avgDurationMs} ms
                  </div>
                  <div className="mt-1 text-[11px] text-[var(--text-muted)]">
                    {isId ? 'Rata-rata waktu proses' : 'Mean execution time'}
                  </div>
                </div>
              </div>

              <div className="rounded-[12px] border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
                <div className="px-4 py-3 border-b border-[var(--border)] text-[13.5px] font-semibold text-[var(--text)]">
                  {t.skillsAnalyticsRecentTitle}
                </div>
                {!analytics || analytics.recentExecutions.length === 0 ? (
                  <div className="p-8 text-center text-[13px] text-[var(--text-muted)]">{t.skillsAnalyticsEmpty}</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-[12px]">
                      <thead>
                        <tr className="border-b border-[var(--border)] bg-[var(--bg)]/60 text-[11px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
                          <th className="py-2.5 px-4 font-semibold whitespace-nowrap">{t.colTimestamp}</th>
                          <th className="py-2.5 px-3 font-semibold">Skill</th>
                          <th className="py-2.5 px-3 font-semibold">Mode</th>
                          <th className="py-2.5 px-3 font-semibold">Status</th>
                          <th className="py-2.5 px-3 font-semibold text-right whitespace-nowrap">
                            {isId ? 'Durasi' : 'Duration'}
                          </th>
                          <th className="py-2.5 px-4 font-semibold">Reason</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border)]">
                        {analytics.recentExecutions.map((row) => (
                          <tr key={row.id} className="hover:bg-[var(--surface-2)]">
                            <td className="py-2.5 px-4 font-mono tabular-nums text-[var(--text-muted)] whitespace-nowrap">
                              {formatDateTime(row.createdAt, locale)}
                            </td>
                            <td className="py-2.5 px-3 font-mono font-medium text-[var(--text)] whitespace-nowrap">
                              {row.skillName}
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[var(--text-muted)] whitespace-nowrap">
                              {row.mode}
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap">
                              <span
                                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] font-medium ${statusPillClass(row.status)}`}
                              >
                                <span className={`w-1.5 h-1.5 rounded-full ${trustDotClass(row.status)}`} aria-hidden="true" />
                                <span>{row.status}</span>
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[var(--text-muted)] whitespace-nowrap">
                              {row.durationMs} ms
                            </td>
                            <td className="py-2.5 px-4 text-[var(--text-muted)] max-w-xs truncate">{row.reason}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          );
        })()}

        {/* INSPECT / VERSION / EDIT MODAL */}
        <ModalShell
          open={inspectOpen}
          onClose={() => setInspectOpen(false)}
          ariaLabelledBy={inspectTitleId}
          busy={savingMd}
          maxWidthClass="max-w-3xl"
          className="p-5 space-y-4 max-h-[88dvh] overflow-y-auto !bg-[var(--surface)] !border-[var(--border-strong)]"
        >
          {inspectLoading || !inspectDetail ? (
            <div className="py-8 flex items-center justify-center gap-2 text-[13px] text-[var(--text-muted)]">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>{t.loadingApp}</span>
            </div>
          ) : (
            <>
              <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] pb-3">
                <div>
                  <h2 id={inspectTitleId} className="text-[16px] font-semibold font-mono text-[var(--text)]">
                    /{inspectDetail.slug}
                  </h2>
                  <p className="text-[12px] text-[var(--text-muted)] mt-0.5">
                    {inspectDetail.category} · v{inspectDetail.currentVersion} · {inspectDetail.trustLevel} ·{' '}
                    {inspectDetail.manifest.permissions.join(', ') || 'READ'}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {(inspectDetail.ownerUserId || isAdmin) && (
                    <button
                      type="button"
                      onClick={() => setEditingMd((e) => !e)}
                      className="h-8 px-2.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[12px] text-[var(--text)] cursor-pointer"
                    >
                      {editingMd ? t.cancel : 'Edit SKILL.md'}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={savingMd || inspectLoading}
                    onClick={() => setInspectOpen(false)}
                    className="h-8 px-2.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[12px] text-[var(--text)] disabled:opacity-50 cursor-pointer"
                  >
                    {t.close}
                  </button>
                </div>
              </div>

              {error && (
                <div
                  role="alert"
                  className="rounded-[6px] border border-[var(--error)] bg-[var(--error-soft)] px-3 py-2 text-[12px] text-[var(--error-text)] flex items-start gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.6} />
                  <span>{error}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[12px] rounded-[6px] border border-[var(--border)] bg-[var(--bg)] p-3">
                <div>
                  <span className="text-[var(--text-muted)]">Quality: </span>
                  <span className="font-mono text-[var(--text)]">
                    {inspectDetail.manifest.quality
                      ? `Grade ${inspectDetail.manifest.quality.grade} · ${inspectDetail.manifest.quality.score}/100 (${inspectDetail.manifest.quality.checksPassed}/${inspectDetail.manifest.quality.checksTotal} checks)`
                      : 'Validated'}
                  </span>
                </div>
                <div>
                  <span className="text-[var(--text-muted)]">Provenance: </span>
                  <span className="font-mono text-[var(--text)]">
                    {inspectDetail.manifest.provenance?.origin || inspectDetail.source}
                    {inspectDetail.manifest.provenance?.license ? ` · ${inspectDetail.manifest.provenance.license}` : ''}
                  </span>
                </div>
                {inspectDetail.manifest.frameworks && inspectDetail.manifest.frameworks.length > 0 && (
                  <div>
                    <span className="text-[var(--text-muted)]">Frameworks: </span>
                    <span className="font-mono text-[var(--text)]">{inspectDetail.manifest.frameworks.join(', ')}</span>
                  </div>
                )}
                {inspectDetail.manifest.provenance?.sourceRepos && inspectDetail.manifest.provenance.sourceRepos.length > 0 && (
                  <div>
                    <span className="text-[var(--text-muted)]">References: </span>
                    <span className="font-mono text-[var(--text)]">
                      {inspectDetail.manifest.provenance.sourceRepos.join(', ')}
                    </span>
                  </div>
                )}
                {(inspectDetail.manifest.dependencies.length > 0 || inspectDetail.manifest.conflicts.length > 0) && (
                  <div className="sm:col-span-2">
                    {inspectDetail.manifest.dependencies.length > 0 && (
                      <span className="mr-3">
                        <span className="text-[var(--text-muted)]">Dependencies: </span>
                        <span className="font-mono text-[var(--text)]">{inspectDetail.manifest.dependencies.join(', ')}</span>
                      </span>
                    )}
                    {inspectDetail.manifest.conflicts.length > 0 && (
                      <span>
                        <span className="text-[var(--text-muted)]">Conflicts: </span>
                        <span className="font-mono text-[var(--warning-text)]">{inspectDetail.manifest.conflicts.join(', ')}</span>
                      </span>
                    )}
                  </div>
                )}
              </div>

              {inspectValidation && !inspectValidation.valid && (
                <div role="alert" className="rounded-[6px] border border-[var(--error)] bg-[var(--error-soft)] p-2.5 text-[12px] text-[var(--error-text)]">
                  {inspectValidation.errors.join('; ')}
                </div>
              )}

              {editingMd ? (
                <div className="space-y-2">
                  <textarea
                    rows={14}
                    aria-label="Edit SKILL.md"
                    value={editMdDraft}
                    onChange={(e) => setEditMdDraft(e.target.value)}
                    className="w-full p-3 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] font-mono text-[12px] text-[var(--text)]"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      disabled={savingMd}
                      onClick={() => void handleSaveSkillMdEdit()}
                      className="h-8 px-3.5 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium cursor-pointer"
                    >
                      {savingMd ? t.saving : t.save}
                    </button>
                  </div>
                </div>
              ) : (
                <pre className="rounded-[6px] border border-[var(--border)] bg-[var(--bg)] p-3 overflow-x-auto font-mono text-[12px] text-[var(--text)] max-h-[340px] overflow-y-auto whitespace-pre-wrap">
                  {inspectDetail.skillMd}
                </pre>
              )}

              {inspectDetail.referencePaths.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[12px] font-semibold text-[var(--text)] flex items-center gap-1.5">
                    <FileCode2 className="w-3.5 h-3.5" />
                    <span>References ({inspectDetail.referencePaths.length})</span>
                  </div>
                  <div className="text-[12px] font-mono text-[var(--text-muted)]">
                    {inspectDetail.referencePaths.join(', ')}
                  </div>
                </div>
              )}

              {inspectDetail.scriptPaths.length > 0 && (
                <div className="rounded-[6px] border border-[var(--warning)]/60 bg-[var(--warning-soft)] px-3 py-2 text-[12px] text-[var(--warning-text)]">
                  Scripts ({inspectDetail.scriptPaths.join(', ')}): sandbox isolation required; never auto-executed.
                </div>
              )}

              <div className="space-y-2 border-t border-[var(--border)] pt-3">
                <div className="text-[12px] font-semibold text-[var(--text)] flex items-center gap-1.5">
                  <History className="w-3.5 h-3.5" />
                  <span>{t.skillsVersionHistoryTitle}</span>
                </div>
                {inspectVersions.length === 0 ? (
                  <div className="text-[12px] text-[var(--text-muted)]">{t.skillsNoVersions}</div>
                ) : (
                  <div className="divide-y divide-[var(--border)] rounded-[6px] border border-[var(--border)] bg-[var(--bg)]">
                    {inspectVersions.map((ver) => (
                      <div key={ver.id} className="px-3 py-2 flex items-center justify-between gap-2 text-[12px]">
                        <div className="min-w-0">
                          <span className="font-mono font-medium text-[var(--text)]">v{ver.version}</span>
                          <span className="text-[var(--text-muted)] ml-2">{ver.changelog}</span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-mono tabular-nums text-[var(--text-muted)]">
                            {formatDateTime(ver.createdAt, locale)}
                          </span>
                          {(inspectDetail.ownerUserId || isAdmin) && (
                            <button
                              type="button"
                              onClick={() => void handleRollback(ver.id)}
                              className="h-8 px-2.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[11px] text-[var(--text)] cursor-pointer"
                            >
                              {t.skillsRollbackBtn}
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {inspectHistory.length > 0 && (
                <div className="space-y-2 border-t border-[var(--border)] pt-3">
                  <div className="text-[12px] font-semibold text-[var(--text)] flex items-center gap-1.5">
                    <History className="w-3.5 h-3.5" />
                    <span>{isId ? 'Riwayat Aktivitas & Instalasi' : 'Install & Lifecycle History'}</span>
                  </div>
                  <div className="divide-y divide-[var(--border)] rounded-[6px] border border-[var(--border)] bg-[var(--bg)]">
                    {inspectHistory.slice(0, 10).map((ev) => (
                      <div key={ev.id} className="px-3 py-2 flex items-center justify-between gap-2 text-[12px]">
                        <div className="min-w-0">
                          <span className="font-mono font-medium text-[var(--text)] uppercase">{ev.action}</span>
                          <span className="text-[var(--text-muted)] ml-2">v{ev.version}</span>
                          {ev.detail && <span className="text-[var(--text-muted)] ml-2">· {ev.detail}</span>}
                        </div>
                        <span className="font-mono tabular-nums text-[var(--text-muted)] shrink-0">
                          {formatDateTime(ev.createdAt, locale)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </ModalShell>

        {/* PERMISSION APPROVAL MODAL */}
        <ModalShell
          open={Boolean(permModalSkill)}
          onClose={() => !approvingPerm && setPermModalSkill(null)}
          busy={approvingPerm}
          ariaLabelledBy={permTitleId}
          maxWidthClass="max-w-md"
          className="p-5 space-y-4 !bg-[var(--surface)] !border-[var(--border-strong)]"
        >
          {permModalSkill && (
            <>
              <div className="space-y-1">
                <h2 id={permTitleId} className="text-[16px] font-semibold text-[var(--text)]">
                  {t.skillsPermissionModalTitle}
                </h2>
                <p className="text-[13px] text-[var(--text-muted)]">{t.skillsPermissionModalBody}</p>
              </div>

              {error && (
                <div
                  role="alert"
                  className="rounded-[6px] border border-[var(--error)] bg-[var(--error-soft)] px-3 py-2 text-[12px] text-[var(--error-text)] flex items-start gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.6} />
                  <span>{error}</span>
                </div>
              )}

              <div className="rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-3 py-2 font-mono text-[12px] text-[var(--text)]">
                /{permModalSkill.slug} ({permModalSkill.trustLevel})
              </div>

              <div className="space-y-1.5">
                {(['READ', 'WRITE', 'EXECUTE', 'NETWORK', 'DATABASE', 'DEPLOY'] as SkillPermission[]).map((perm) => {
                  const checked = permSelection.includes(perm);
                  return (
                    <label
                      key={perm}
                      className="flex items-center justify-between px-3 py-2 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] text-[12px] cursor-pointer"
                    >
                      <span className="font-mono text-[var(--text)]">{perm}</span>
                      <input
                        type="checkbox"
                        checked={checked}
                        className="accent-[var(--accent)]"
                        onChange={(e) =>
                          setPermSelection((prev) =>
                            e.target.checked ? [...prev, perm] : prev.filter((x) => x !== perm)
                          )
                        }
                      />
                    </label>
                  );
                })}
              </div>

              <div className="text-[12px] text-[var(--text-muted)]">{t.skillsAdminBlockedNote}</div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={approvingPerm}
                  onClick={() => setPermModalSkill(null)}
                  className="h-9 px-3.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[13px] text-[var(--text)] cursor-pointer"
                >
                  {t.cancel}
                </button>
                <button
                  type="button"
                  disabled={approvingPerm}
                  onClick={() => void handleApprovePermissions()}
                  className="h-9 px-4 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-medium flex items-center gap-1.5 cursor-pointer"
                >
                  {approvingPerm && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{t.skillsApproveBtn}</span>
                </button>
              </div>
            </>
          )}
        </ModalShell>

        <ConfirmDialog
          open={Boolean(deleteTarget)}
          locale={locale}
          title={t.skillsDeleteConfirmTitle}
          description={t.skillsDeleteConfirmBody.replace('{name}', deleteTarget?.slug || '')}
          confirmLabel={t.deleteConfirmButton}
          danger
          busy={deleting}
          error={deleteError}
          onConfirm={handleConfirmDelete}
          onClose={() => {
            setDeleteError(null);
            setDeleteTarget(null);
          }}
        />
      </div>
    </main>
  );
}
