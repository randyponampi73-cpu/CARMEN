import {
  AlertCircle,
  BarChart3,
  CheckCircle2,
  FileText,
  FolderOpen,
  FolderPlus,
  GitCommitHorizontal,
  Globe,
  Loader2,
  Lock,
  Paperclip,
  Rocket,
  Send,
  Store,
  X,
  Zap,
} from 'lucide-react';
import { lazy, Suspense, useMemo, useRef, useState } from 'react';
import { COPY, PROMPT_SUGGESTIONS, formatDateTime } from '../i18n';

const HomeVelocityChart = lazy(() =>
  import('./HomeVelocityChart').then((m) => ({ default: m.HomeVelocityChart }))
);
import type {
  ActivityLogEntry,
  DashboardActivityItem,
  FreeSandboxStatusInfo,
  Locale,
  ProjectSummary,
  ProjectType,
  ProviderKeyRecord,
  ProviderModel,
} from '../types';
import { ModelSelect } from './CustomSelect';

interface TemplateItem {
  id: string;
  name: string;
  nameEn: string;
  description: string;
  descriptionEn: string;
  type: ProjectType;
  stack: string;
}

interface HomeViewProps {
  locale: Locale;
  keys: ProviderKeyRecord[];
  models: ProviderModel[];
  projects: ProjectSummary[];
  projectsLoading?: boolean;
  recentActivity?: DashboardActivityItem[];
  activityLog?: ActivityLogEntry[];
  activityLoading?: boolean;
  templates: TemplateItem[];
  selectedModelKey: string; // `${providerKeyId}::${modelId}`
  freeSandboxStatus?: FreeSandboxStatusInfo | null;
  onSelectModelKey: (val: string) => void;
  onStartFromPrompt: (params: {
    prompt: string;
    type: ProjectType;
    imageBase64?: string;
    imageMimeType?: string;
  }) => Promise<void>;
  onCreateFromTemplate: (templateId: string) => Promise<void>;
  onOpenProject: (projectId: string) => void;
  onOpenProjects: () => void;
  onOpenSettings: () => void;
}

const ALLOWED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

function parseDateMs(raw: string): number {
  const normalized = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toLocalDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function HomeView({
  locale,
  keys,
  models,
  projects,
  projectsLoading = false,
  recentActivity = [],
  activityLog = [],
  activityLoading = false,
  templates,
  selectedModelKey,
  freeSandboxStatus = null,
  onSelectModelKey,
  onStartFromPrompt,
  onCreateFromTemplate,
  onOpenProject,
  onOpenProjects,
  onOpenSettings,
}: HomeViewProps) {
  const t = COPY[locale];
  const [homeTab, setHomeTab] = useState<'overview' | 'activity-log'>('overview');
  const [prompt, setPrompt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [creatingTemplate, setCreatingTemplate] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingChip, setPendingChip] = useState<{ label: string; prompt: string; type: ProjectType } | null>(null);
  const [attachedImage, setAttachedImage] = useState<{
    name: string;
    base64: string;
    mimeType: string;
    previewUrl: string;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);

  const hasValidKey = keys.length > 0 && models.length > 0;
  const activeModel = useMemo(
    () =>
      models.find((m) => `${m.providerKeyId}::${m.id}` === selectedModelKey) ??
      models.find((m) => m.id === 'claude-opus-5-6') ??
      models[0] ??
      null,
    [models, selectedModelKey]
  );
  const canAttachImage = hasValidKey && activeModel?.vision === 'yes';

  const activeProjects = useMemo(() => projects.filter((p) => !p.archived), [projects]);
  const recentProjects = useMemo(() => activeProjects.slice(0, 4), [activeProjects]);
  const runtimeLabel = useMemo(() => {
    const isDesktop =
      Boolean(freeSandboxStatus?.desktopMode) ||
      (typeof window !== 'undefined' && Boolean(window.carmenDesktop?.isDesktop));
    if (isDesktop) return t.homeRuntimeDesktop;
    if (freeSandboxStatus?.active) return t.homeRuntimeFree;
    return t.homeRuntimeSandbox;
  }, [freeSandboxStatus, t.homeRuntimeDesktop, t.homeRuntimeFree, t.homeRuntimeSandbox]);

  const { velocityData, totalCreated14d } = useMemo(() => {
    const days = 14;
    const counts = new Map<string, number>();
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const series: Array<{ dateKey: string; label: string; count: number }> = [];
    const formatter = new Intl.DateTimeFormat(locale === 'id' ? 'id-ID' : 'en-US', {
      day: 'numeric',
      month: 'short',
    });

    for (let i = days - 1; i >= 0; i -= 1) {
      const d = new Date(today);
      d.setDate(today.getDate() - i);
      const key = toLocalDayKey(d);
      counts.set(key, 0);
      series.push({ dateKey: key, label: formatter.format(d), count: 0 });
    }

    let total = 0;
    for (const proj of projects) {
      const ms = parseDateMs(proj.createdAt);
      if (!ms) continue;
      const key = toLocalDayKey(new Date(ms));
      if (counts.has(key)) {
        counts.set(key, (counts.get(key) || 0) + 1);
        total += 1;
      }
    }

    return {
      velocityData: series.map((pt) => ({ ...pt, count: counts.get(pt.dateKey) || 0 })),
      totalCreated14d: total,
    };
  }, [projects, locale]);

  const isMac = useMemo(
    () => typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent),
    []
  );

  async function handleSubmit() {
    if (!hasValidKey || !prompt.trim() || submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      await onStartFromPrompt({
        prompt: prompt.trim(),
        type: 'web',
        imageBase64: canAttachImage ? attachedImage?.base64 : undefined,
        imageMimeType: canAttachImage ? attachedImage?.mimeType : undefined,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : t.startProjectFail);
      setSubmitting(false);
    }
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      void handleSubmit();
    }
  }

  function handleImageSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);

    if (!ALLOWED_IMAGE_MIME.has(file.type)) {
      setError(t.invalidImageType);
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setError(t.imageTooLarge);
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const base64 = dataUrl.split(',')[1] || '';
      setAttachedImage({
        name: file.name,
        base64,
        mimeType: file.type,
        previewUrl: dataUrl,
      });
    };
    reader.onerror = () => {
      setError(t.invalidImageType);
    };
    reader.readAsDataURL(file);
  }

  function applySuggestion(chip: { label: string; prompt: string; type: ProjectType }) {
    setPrompt(chip.prompt);
    setPendingChip(null);
    requestAnimationFrame(() => promptRef.current?.focus());
  }

  async function runCreateTemplate(templateId: string) {
    if (creatingTemplate !== null) return;
    setError(null);
    setCreatingTemplate(templateId);
    try {
      await onCreateFromTemplate(templateId);
    } catch (err) {
      setError(err instanceof Error ? err.message : t.createProjectFail);
    } finally {
      setCreatingTemplate(null);
    }
  }

  return (
    <main className="flex-1 overflow-y-auto px-4 sm:px-8 pt-6 pb-24 sm:py-10">
      <div className="mx-auto max-w-[1040px] carmen-fade-in">
        {/* Subtle centered view tabs + compact top-right provider warning pill */}
        <div
          className={`mb-5 sm:mb-7 flex flex-col items-center gap-2.5 ${
            !hasValidKey
              ? 'md:flex-row md:justify-between lg:grid lg:grid-cols-[1fr_auto_1fr]'
              : 'justify-center'
          }`}
        >
          {!hasValidKey && <div className="hidden lg:block" aria-hidden="true" />}
          <div className={!hasValidKey ? 'lg:justify-self-center' : ''}>
            <div
              role="tablist"
              aria-label={t.homeTabsAria}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] p-1"
            >
              {(
                [
                  ['overview', t.homeTabOverview],
                  ['activity-log', t.homeTabActivityLog],
                ] as const
              ).map(([tabId, label]) => (
                <button
                  key={tabId}
                  role="tab"
                  type="button"
                  aria-selected={homeTab === tabId}
                  onClick={() => setHomeTab(tabId)}
                  className={`h-8 px-3.5 rounded-full text-[12px] font-medium whitespace-nowrap cursor-pointer border ${
                    homeTab === tabId
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] border-[var(--accent-border)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text)] border-transparent'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {!hasValidKey && (
            <div
              role="status"
              title={t.noKeyBanner}
              className="lg:justify-self-end inline-flex items-center gap-2 rounded-full border border-[var(--warning)]/35 bg-[var(--warning-soft)] pl-3 pr-1 py-0.5 text-[12px] max-w-full"
            >
              <Lock
                className="w-3.5 h-3.5 text-[var(--warning-text)] shrink-0"
                strokeWidth={1.7}
                aria-hidden="true"
              />
              <span className="text-[var(--warning-text)] font-medium truncate">
                {t.noProviderCompact}
              </span>
              <button
                type="button"
                onClick={onOpenSettings}
                className="min-h-[32px] h-8 px-2.5 rounded-full bg-[var(--surface)] hover:bg-[var(--surface-hover)] border border-[var(--border-strong)] hover:border-[var(--accent-border)] text-[var(--text)] text-[11.5px] font-medium whitespace-nowrap cursor-pointer shrink-0"
              >
                {t.connectCompact}
              </button>
            </div>
          )}
        </div>

        {homeTab === 'overview' ? (
          <div className="space-y-10">
            {/* Centered Hero Heading + Prompt Box + 3 Suggestion Chips */}
            <section aria-label={t.heroTitle} className="max-w-[780px] mx-auto">
              <div className="text-center mb-6 sm:mb-7 space-y-2">
                <h1 className="text-[26px] sm:text-[36px] font-semibold tracking-tight text-[var(--text)] leading-tight">
                  {t.heroTitle}
                </h1>
                <p className="text-[14px] sm:text-[15px] text-[var(--text-muted)] max-w-[58ch] mx-auto">
                  {t.heroSub}
                </p>
              </div>

              {/* Hero Prompt Composer — Solid #13151C with Crimson Top Hairline */}
              <div className="rounded-[14px] border border-[var(--border-strong)] bg-[var(--surface)] carmen-card-hairline shadow-[var(--shadow-float)] focus-within:border-[var(--accent)] focus-within:ring-2 focus-within:ring-[var(--accent)]/35 transition-colors flex flex-col">
                <label htmlFor="home-prompt" className="sr-only">
                  {t.heroTitle}
                </label>
                <textarea
                  ref={promptRef}
                  id="home-prompt"
                  rows={4}
                  disabled={!hasValidKey || submitting}
                  value={prompt}
                  onChange={(e) => {
                    setPrompt(e.target.value);
                    if (pendingChip) setPendingChip(null);
                  }}
                  onKeyDown={handleKeyDown}
                  placeholder={t.promptPlaceholder}
                  className="w-full resize-none bg-transparent px-4 sm:px-5 pt-4 pb-3 text-[16px] sm:text-[14.5px] text-[var(--text)] placeholder:text-[var(--text-muted)]/70 focus:outline-none disabled:opacity-60 min-h-[118px]"
                />

                {canAttachImage && attachedImage && (
                  <div className="px-4 sm:px-5 pb-2.5 flex items-center gap-2.5 text-[12px] text-[var(--text-muted)]">
                    <img
                      src={attachedImage.previewUrl}
                      alt={attachedImage.name}
                      className="w-8 h-8 object-cover rounded-[var(--radius-sm)] border border-[var(--border)] shrink-0"
                    />
                    <span className="font-mono truncate max-w-[200px] sm:max-w-[260px] text-[var(--text)]">
                      {attachedImage.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setAttachedImage(null);
                        if (fileInputRef.current) fileInputRef.current.value = '';
                      }}
                      aria-label={t.removeImageAria}
                      className="h-8 w-8 rounded-[var(--radius-sm)] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] flex items-center justify-center cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" strokeWidth={1.6} />
                    </button>
                  </div>
                )}

                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 border-t border-[var(--border)] px-3.5 py-2.5">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <div className="flex-1 min-w-[160px] sm:flex-none sm:w-[240px] max-w-full">
                      <ModelSelect
                        ariaLabel={t.selectModelLabel}
                        locale={locale}
                        models={models}
                        value={activeModel ? `${activeModel.providerKeyId}::${activeModel.id}` : ''}
                        onChange={onSelectModelKey}
                        showTierFilter
                        triggerClassName="h-8 bg-[var(--surface-2)] border-[var(--border)]"
                        popoverClassName="w-[min(360px,calc(100vw-24px))]"
                      />
                    </div>

                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      onChange={handleImageSelect}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={!canAttachImage || submitting}
                      onClick={() => fileInputRef.current?.click()}
                      title={
                        !hasValidKey
                          ? t.attachImageDisabledNoKey
                          : activeModel?.vision !== 'yes'
                            ? t.attachImageDisabledNoVision
                            : t.attachImage
                      }
                      aria-label={t.attachImage}
                      className="h-9 w-9 sm:h-8 sm:w-8 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--surface-2)] hover:border-[var(--border-strong)] text-[var(--text-muted)] hover:text-[var(--text)] flex items-center justify-center disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0"
                    >
                      <Paperclip className="w-4 h-4" strokeWidth={1.6} />
                    </button>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-3">
                    <span className="hidden sm:inline text-[11.5px] text-[var(--text-muted)]">
                      {isMac ? t.shortcutHintMac : t.shortcutHintOther}
                    </span>
                    <button
                      type="button"
                      disabled={!hasValidKey || !prompt.trim() || submitting}
                      onClick={() => void handleSubmit()}
                      title={isMac ? t.shortcutHintMac : t.shortcutHintOther}
                      className="h-9 sm:h-8 w-full sm:w-auto px-4 rounded-[8px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-semibold flex items-center justify-center gap-1.5 disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap cursor-pointer shrink-0"
                    >
                      {submitting ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.7} />
                      ) : (
                        <Send className="w-3.5 h-3.5" strokeWidth={1.8} />
                      )}
                      <span>{t.send}</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* 3 Centered Quick-Start Suggestion Chips */}
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
                {PROMPT_SUGGESTIONS[locale].map((chip, idx) => {
                  const ChipIcon = idx === 0 ? Store : idx === 1 ? BarChart3 : FileText;
                  return (
                    <button
                      key={chip.label}
                      type="button"
                      disabled={!hasValidKey || submitting}
                      onClick={() => {
                        if (!hasValidKey || submitting) return;
                        if (prompt.trim() && prompt.trim() !== chip.prompt.trim()) {
                          setPendingChip(chip);
                        } else {
                          applySuggestion(chip);
                        }
                      }}
                      className="min-h-[34px] px-3.5 py-1.5 rounded-[8px] border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent-border)] hover:bg-[var(--surface-2)] text-[12.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer inline-flex items-center gap-1.5 shadow-[var(--shadow-xs)]"
                    >
                      <ChipIcon className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" strokeWidth={1.6} aria-hidden="true" />
                      <span>{chip.label}</span>
                    </button>
                  );
                })}
              </div>

              {error && (
                <div
                  role="alert"
                  className="mt-3.5 flex items-center justify-center gap-2 text-[13px] text-[var(--error-text)]"
                >
                  <AlertCircle className="w-4 h-4 shrink-0" strokeWidth={1.6} />
                  <span>{error}</span>
                </div>
              )}

              {pendingChip && (
                <div
                  role="status"
                  className="mt-3.5 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-[12px]"
                >
                  <span className="text-[var(--text)]">{t.confirmReplacePrompt}</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setPendingChip(null)}
                      className="h-8 px-3 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[12px] text-[var(--text)] cursor-pointer"
                    >
                      {t.no}
                    </button>
                    <button
                      type="button"
                      onClick={() => applySuggestion(pendingChip)}
                      className="h-8 px-3 rounded-[var(--radius-sm)] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium cursor-pointer"
                    >
                      {t.yes}
                    </button>
                  </div>
                </div>
              )}
            </section>

            {/* Primary 2-Column Lower Grid: Proyek Terakhir + Status Studio & Aktivitas */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {/* Left Card: Proyek Terakhir */}
              <section className="rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)] flex flex-col">
                <div className="flex items-center justify-between gap-2 mb-4">
                  <div className="flex items-center gap-2 min-w-0">
                    <FolderOpen className="w-4 h-4 text-[var(--text-muted)] shrink-0" strokeWidth={1.7} aria-hidden="true" />
                    <h2 className="text-[15px] font-semibold text-[var(--text)] truncate">{t.recentProjects}</h2>
                    <span className="inline-flex items-center rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-0.5 text-[11px] font-mono tabular-nums text-[var(--text-muted)] whitespace-nowrap shrink-0">
                      {activeProjects.length} {locale === 'id' ? 'Proyek' : activeProjects.length === 1 ? 'Project' : 'Projects'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenProjects}
                    className="h-8 px-2.5 rounded-[var(--radius-sm)] text-[12px] font-medium text-[var(--accent-text)] hover:underline cursor-pointer shrink-0"
                  >
                    {t.viewAll}
                  </button>
                </div>

                {projectsLoading ? (
                  <div aria-busy="true" aria-label={t.recentProjects} className="space-y-2.5">
                    {[1, 2, 3].map((row) => (
                      <div
                        key={row}
                        className="h-[58px] rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface-2)] px-3.5 animate-pulse"
                      />
                    ))}
                  </div>
                ) : recentProjects.length === 0 ? (
                  <div className="flex-1 min-h-[180px] flex flex-col items-center justify-center rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface-2)] p-6 text-center">
                    <p className="text-[13px] text-[var(--text-muted)] mb-3.5">{t.emptyProjects}</p>
                    <button
                      type="button"
                      disabled={templates.length === 0 || creatingTemplate !== null}
                      onClick={() => templates[0] && void runCreateTemplate(templates[0].id)}
                      className="h-8 px-3.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-[12.5px] font-medium text-[var(--text)] disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      {creatingTemplate !== null && creatingTemplate === templates[0]?.id && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.6} />
                      )}
                      <span>{t.createFirstProject}</span>
                    </button>
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border)] flex-1">
                    {recentProjects.map((proj) => (
                      <div
                        key={proj.id}
                        className="py-3 first:pt-1 last:pb-1 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <button
                            type="button"
                            onClick={() => onOpenProject(proj.id)}
                            className="h-8 -my-1.5 inline-flex items-center text-[13.5px] font-semibold text-[var(--text)] hover:text-[var(--accent-text)] truncate max-w-full cursor-pointer text-left"
                          >
                            <span className="truncate">{proj.name}</span>
                          </button>
                          <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[var(--text-muted)]">
                            <span className="inline-flex items-center gap-1 truncate max-w-[220px]">
                              <Globe className="w-3 h-3 shrink-0" strokeWidth={1.6} />
                              <span className="truncate">{proj.stack || t.web}</span>
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">
                              {proj.fileCount} {t.colFile.toLowerCase()}
                            </span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => onOpenProject(proj.id)}
                          className="h-8 px-3.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface-2)] hover:border-[var(--accent-border)] text-[12px] font-medium text-[var(--text)] shrink-0 cursor-pointer"
                        >
                          {t.open}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Right Card: Status Studio & Aktivitas (strictly real API state, zero skill counts) */}
              <section className="rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow-sm)] flex flex-col gap-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-[15px] font-semibold text-[var(--text)] flex items-center gap-2 min-w-0">
                    <Zap className="w-4 h-4 text-[var(--accent-text)] shrink-0" strokeWidth={1.7} aria-hidden="true" />
                    <span className="truncate">{t.homeStudioStatusTitle}</span>
                  </h2>
                </div>

                {/* Real Status Pill Bar (zero fake counts, zero skill numbers leaked) */}
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium whitespace-nowrap ${
                      hasValidKey
                        ? 'border-[var(--success)]/35 bg-[var(--success-soft)] text-[var(--success-text)]'
                        : 'border-[var(--warning)]/35 bg-[var(--warning-soft)] text-[var(--warning-text)]'
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${hasValidKey ? 'bg-[var(--success)]' : 'bg-[var(--warning)]'}`}
                      aria-hidden="true"
                    />
                    <span>
                      {hasValidKey
                        ? locale === 'id'
                          ? `${keys.length} Provider Aktif`
                          : `${keys.length} Active Provider`
                        : t.noProviderCompact}
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--success)]/30 bg-[var(--success-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--success-text)] whitespace-nowrap">
                    <span className="h-1.5 w-1.5 rounded-full bg-[var(--success)]" aria-hidden="true" />
                    <span>{runtimeLabel}</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-1 text-[11px] font-mono tabular-nums text-[var(--text-muted)] whitespace-nowrap">
                    <span>
                      {models.length} {t.homeAvailableModels}
                    </span>
                  </span>
                </div>

                {/* Real Recent Activity Feed */}
                {activityLoading ? (
                  <div className="space-y-2 flex-1">
                    {[1, 2, 3].map((i) => (
                      <div key={i} className="h-10 rounded-[var(--radius-sm)] bg-[var(--surface-2)] animate-pulse" />
                    ))}
                  </div>
                ) : recentActivity.length === 0 ? (
                  <div className="flex-1 min-h-[112px] flex items-center justify-center rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg)]/40 text-center text-[12.5px] text-[var(--text-muted)] px-4">
                    {t.homeRecentActivityEmpty}
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border)] flex-1">
                    {recentActivity.slice(0, 4).map((item) => {
                      const Icon = item.kind === 'deployment' ? Rocket : GitCommitHorizontal;
                      const kindText =
                        item.kind === 'deployment' ? t.activityKindDeployment : t.activityKindEdit;
                      return (
                        <div key={item.id} className="py-2.5 flex items-start justify-between gap-3 text-[12px]">
                          <div className="flex items-start gap-2.5 min-w-0">
                            <Icon className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0 mt-1" strokeWidth={1.6} />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <button
                                  type="button"
                                  onClick={() => onOpenProject(item.projectId)}
                                  className="h-8 -my-1.5 inline-flex items-center font-medium text-[var(--text)] hover:text-[var(--accent-text)] truncate cursor-pointer text-left"
                                >
                                  <span className="truncate">{item.projectName}</span>
                                </button>
                                <span className="text-[var(--text-muted)] shrink-0">· {kindText}</span>
                              </div>
                              <div className="text-[var(--text-muted)] truncate flex items-center gap-1 mt-0.5">
                                {item.status === 'success' && (
                                  <CheckCircle2 className="w-3 h-3 text-[var(--success-text)] shrink-0" strokeWidth={1.75} />
                                )}
                                {item.status === 'failed' && (
                                  <AlertCircle className="w-3 h-3 text-[var(--error-text)] shrink-0" strokeWidth={1.75} />
                                )}
                                {item.status === 'running' && (
                                  <Loader2 className="w-3 h-3 animate-spin text-[var(--accent-text)] shrink-0" strokeWidth={1.75} />
                                )}
                                <span className="truncate">{item.title}</span>
                              </div>
                            </div>
                          </div>
                          <time
                            dateTime={item.createdAt}
                            className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums whitespace-nowrap shrink-0 mt-0.5"
                          >
                            {formatDateTime(item.createdAt, locale)}
                          </time>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>

            {/* Secondary Section: Velocity Chart + Starter Templates */}
            <div className="space-y-5">
              <section className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-5 flex flex-col justify-between gap-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h2 className="text-[15px] font-semibold text-[var(--text)]">{t.velocityTitle}</h2>
                    <p className="text-[12px] text-[var(--text-muted)]">{t.velocitySubtitle}</p>
                  </div>
                  <div className="text-right">
                    <span className="text-[20px] font-semibold font-mono tabular-nums text-[var(--accent-text)]">
                      {totalCreated14d}
                    </span>
                    <div className="text-[11px] text-[var(--text-muted)]">{t.velocityProjectsCreated}</div>
                  </div>
                </div>

                {projectsLoading ? (
                  <div className="h-[190px] w-full rounded-[var(--radius-sm)] bg-[var(--surface-2)] animate-pulse" />
                ) : totalCreated14d === 0 ? (
                  <div className="h-[140px] w-full flex items-center justify-center text-center text-[13px] text-[var(--text-muted)] px-4">
                    {t.velocityEmpty}
                  </div>
                ) : (
                  <div className="h-[190px] w-full min-w-0">
                    <Suspense
                      fallback={
                        <div className="h-[190px] w-full rounded-[var(--radius-sm)] bg-[var(--surface-2)] animate-pulse" />
                      }
                    >
                      <HomeVelocityChart
                        data={velocityData}
                        projectsCreatedLabel={t.velocityProjectsCreated}
                      />
                    </Suspense>
                  </div>
                )}
              </section>

              {templates.length > 0 && (
                <section className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-5 flex flex-col gap-3.5">
                  <h2 className="text-[15px] font-semibold text-[var(--text)]">{t.templates}</h2>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {templates.map((tpl) => (
                      <div
                        key={tpl.id}
                        className="rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface-2)] p-4 flex flex-col justify-between gap-3"
                      >
                        <div>
                          <div className="text-[11px] font-mono text-[var(--text-muted)] mb-1 truncate">
                            {tpl.stack}
                          </div>
                          <h3 className="text-[13.5px] font-semibold text-[var(--text)]">
                            {locale === 'id' ? tpl.name : tpl.nameEn}
                          </h3>
                          <p className="mt-1 text-[12px] text-[var(--text-muted)] leading-relaxed">
                            {locale === 'id' ? tpl.description : tpl.descriptionEn}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={creatingTemplate !== null}
                          onClick={() => void runCreateTemplate(tpl.id)}
                          className="h-8 px-3 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface)] hover:border-[var(--accent-border)] text-[12px] font-medium text-[var(--text)] self-start flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                        >
                          {creatingTemplate === tpl.id && <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.6} />}
                          <span>{t.useTemplate}</span>
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
          </div>
        ) : (
          /* Lightweight Activity Log Tab */
          <section className="space-y-3">
            <h2 className="text-[16px] font-semibold text-[var(--text)]">{t.activityLogTitle}</h2>

            {activityLoading ? (
              <div
                aria-busy="true"
                className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] divide-y divide-[var(--border)]"
              >
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="h-11 px-4 flex items-center justify-between gap-4 animate-pulse">
                    <div className="h-3.5 w-36 rounded-[6px] bg-[var(--surface-2)]" />
                    <div className="h-3.5 w-24 rounded-[6px] bg-[var(--surface-2)]" />
                  </div>
                ))}
              </div>
            ) : activityLog.length === 0 ? (
              <div className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-6 text-center text-[13px] text-[var(--text-muted)]">
                {t.activityLogEmpty}
              </div>
            ) : (
              <>
                <div className="hidden sm:block rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] overflow-x-auto">
                  <table aria-label={t.activityLogTitle} className="w-full text-left border-collapse text-[13px]">
                    <thead>
                      <tr className="border-b border-[var(--border)] text-[12px] text-[var(--text-muted)]">
                        <th scope="col" className="py-2.5 px-4 font-medium">{t.colActivityType}</th>
                        <th scope="col" className="py-2.5 px-3 font-medium">{t.colProject}</th>
                        <th scope="col" className="py-2.5 px-3 font-medium">{t.colStatus}</th>
                        <th scope="col" className="py-2.5 px-4 font-medium text-right">{t.colTimestamp}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]">
                      {activityLog.map((entry) => {
                        const statusLabel =
                          entry.status === 'success'
                            ? t.statusSuccess
                            : entry.status === 'failed'
                              ? t.statusFailed
                              : entry.status === 'running'
                                ? t.statusRunning
                                : t.statusInfo;
                        return (
                          <tr key={entry.id} className="hover:bg-[var(--surface-2)]">
                            <td className="py-2.5 px-4 whitespace-nowrap text-[var(--text)]">
                              <span className="inline-flex items-center gap-2">
                                <FolderPlus className="w-3.5 h-3.5 text-[var(--text-muted)]" strokeWidth={1.5} />
                                <span>{t.activityTypeProjectCreated}</span>
                              </span>
                            </td>
                            <td className="py-2.5 px-3">
                              <button
                                type="button"
                                onClick={() => onOpenProject(entry.projectId)}
                                className="font-medium text-[var(--text)] hover:underline text-left cursor-pointer"
                              >
                                {entry.projectName}
                              </button>
                              <div className="text-[12px] text-[var(--text-muted)] truncate max-w-[260px]">
                                {entry.detail}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap text-[12px]">
                              <span className="inline-flex items-center gap-1.5">
                                {entry.status === 'success' && (
                                  <CheckCircle2 className="w-3.5 h-3.5 text-[var(--success-text)]" strokeWidth={1.75} />
                                )}
                                {entry.status === 'failed' && (
                                  <AlertCircle className="w-3.5 h-3.5 text-[var(--error-text)]" strokeWidth={1.75} />
                                )}
                                {entry.status === 'running' && (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-text)]" strokeWidth={1.75} />
                                )}
                                <span
                                  className={
                                    entry.status === 'success'
                                      ? 'text-[var(--success-text)]'
                                      : entry.status === 'failed'
                                        ? 'text-[var(--error-text)]'
                                        : 'text-[var(--text-muted)]'
                                  }
                                >
                                  {statusLabel}
                                </span>
                              </span>
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono text-[12px] text-[var(--text-muted)] tabular-nums whitespace-nowrap">
                              {formatDateTime(entry.createdAt, locale)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="sm:hidden space-y-2.5" aria-label={t.activityLogTitle}>
                  {activityLog.map((entry) => {
                    const statusLabel =
                      entry.status === 'success'
                        ? t.statusSuccess
                        : entry.status === 'failed'
                          ? t.statusFailed
                          : entry.status === 'running'
                            ? t.statusRunning
                            : t.statusInfo;
                    return (
                      <div
                        key={`${entry.id}-card`}
                        className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-3.5 space-y-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--text-muted)] min-w-0">
                            <FolderPlus className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
                            <span className="truncate">{t.activityTypeProjectCreated}</span>
                          </span>
                          <span className="inline-flex items-center gap-1 text-[12px] shrink-0">
                            {entry.status === 'success' && (
                              <CheckCircle2 className="w-3.5 h-3.5 text-[var(--success-text)]" strokeWidth={1.75} />
                            )}
                            {entry.status === 'failed' && (
                              <AlertCircle className="w-3.5 h-3.5 text-[var(--error-text)]" strokeWidth={1.75} />
                            )}
                            {entry.status === 'running' && (
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-text)]" strokeWidth={1.75} />
                            )}
                            <span
                              className={
                                entry.status === 'success'
                                  ? 'text-[var(--success-text)]'
                                  : entry.status === 'failed'
                                    ? 'text-[var(--error-text)]'
                                    : 'text-[var(--text-muted)]'
                              }
                            >
                              {statusLabel}
                            </span>
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => onOpenProject(entry.projectId)}
                          className="font-medium text-[13px] text-[var(--text)] hover:underline text-left cursor-pointer block truncate max-w-full"
                        >
                          {entry.projectName}
                        </button>
                        {entry.detail && (
                          <div className="text-[12px] text-[var(--text-muted)] line-clamp-2">{entry.detail}</div>
                        )}
                        <div className="text-[11px] font-mono text-[var(--text-muted)] tabular-nums">
                          {formatDateTime(entry.createdAt, locale)}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </section>
        )}
      </div>
    </main>
  );
}
