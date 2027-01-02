import {
  Camera,
  ExternalLink,
  Loader2,
  Monitor,
  MousePointerClick,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Tablet,
} from 'lucide-react';
import { COPY } from '../../i18n';
import type { PreviewLifecycleStage } from '../../lib/previewState';
import type { BrowserVerificationReport, Locale } from '../../types';

export type ViewportPreset = 'desktop' | 'tablet' | 'mobile';

interface PreviewToolbarProps {
  projectId: string;
  locale: Locale;
  previewBasePath: string;
  lifecycleState: 'active' | 'sleeping' | 'waking';
  stage: PreviewLifecycleStage;
  isEmptyApp: boolean;
  effectiveInstalling: boolean;
  verifyingBrowser: boolean;
  verifyReport: BrowserVerificationReport | null;
  canInspect: boolean;
  inspectMode: boolean;
  canCaptureScreenshot: boolean;
  supportsVision: boolean;
  capturingScreenshot: boolean;
  viewport: ViewportPreset;
  onRefresh: () => void;
  onVerifyBrowser: () => void;
  onToggleInspect: () => void;
  onCaptureScreenshot: () => void;
  onViewportChange: (viewport: ViewportPreset) => void;
  onOpenNewTab: () => void;
}

export function PreviewToolbar({
  projectId,
  locale,
  previewBasePath,
  lifecycleState,
  stage,
  isEmptyApp,
  effectiveInstalling,
  verifyingBrowser,
  verifyReport,
  canInspect,
  inspectMode,
  canCaptureScreenshot,
  supportsVision,
  capturingScreenshot,
  viewport,
  onRefresh,
  onVerifyBrowser,
  onToggleInspect,
  onCaptureScreenshot,
  onViewportChange,
  onOpenNewTab,
}: PreviewToolbarProps) {
  const t = COPY[locale];

  const statusDotClass =
    stage === 'ready'
      ? 'bg-[var(--success)]'
      : stage === 'error'
        ? 'bg-[var(--error)]'
        : stage === 'installing' || stage === 'loading_html' || stage === 'mounting_iframe'
          ? 'bg-[var(--warning)]'
          : 'bg-[var(--text-muted)]';

  return (
    <div
      data-preview-viewport={viewport}
      className="min-h-11 px-2.5 sm:px-3 py-1.5 border-b border-[var(--border)] bg-[var(--surface)] flex flex-wrap items-center justify-between gap-2 shrink-0"
    >
      {/* Left: window chrome dots */}
      <div className="hidden sm:flex items-center gap-1.5 shrink-0 pl-0.5" aria-hidden="true">
        <span className="w-2.5 h-2.5 rounded-full bg-[#FF5F56]" />
        <span className="w-2.5 h-2.5 rounded-full bg-[#FFBD2E]" />
        <span className="w-2.5 h-2.5 rounded-full bg-[#27C93F]" />
      </div>

      {/* Center: unified browser address pill */}
      <div className="flex-1 flex items-center justify-start sm:justify-center gap-1.5 min-w-0">
        <div
          title={t.previewIsolationTooltip}
          className="h-8 pl-1 pr-2.5 rounded-full border border-[var(--border)] bg-[var(--bg)] text-[12px] font-mono text-[var(--text-muted)] flex items-center gap-1.5 truncate max-w-[260px] sm:max-w-[380px]"
        >
          <button
            type="button"
            onClick={onRefresh}
            aria-label={t.refreshPreviewAria}
            title={t.refreshPreviewTitle}
            className="h-6 w-6 rounded-full text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] flex items-center justify-center shrink-0 cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" strokeWidth={1.6} />
          </button>
          <span className={`w-2 h-2 rounded-full shrink-0 ${statusDotClass}`} aria-hidden="true" />
          <span className="truncate">/preview/{projectId}/</span>
        </div>
        {lifecycleState === 'sleeping' && (
          <span className="hidden md:inline-flex h-7 px-2 items-center rounded-full border border-[var(--border)] bg-[var(--surface-2)] text-[11px] text-[var(--text-muted)]">
            {t.previewSleepingBadge}
          </span>
        )}
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {!isEmptyApp && !effectiveInstalling && (
          <button
            type="button"
            disabled={verifyingBrowser}
            aria-label={locale === 'id' ? 'Uji Browser' : 'Verify App'}
            onClick={onVerifyBrowser}
            title={
              locale === 'id'
                ? 'Uji aplikasi secara terisolasi di Headless Chromium (console, pageerror, blank root, responsif)'
                : 'Verify app in isolated Headless Chromium (console, pageerror, blank root, responsive)'
            }
            className={`h-8 px-2.5 rounded-[var(--radius-sm)] border text-[12px] font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${
              verifyReport?.status === 'PASS'
                ? 'border-[var(--success)]/50 bg-[var(--success-soft)] text-[var(--success-text)]'
                : verifyReport?.status === 'FAIL'
                  ? 'border-[var(--error)]/60 bg-[var(--error-soft)] text-[var(--error-text)]'
                  : 'border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:text-[var(--text)]'
            }`}
          >
            {verifyingBrowser ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.6} />
            ) : (
              <ShieldCheck className="w-3.5 h-3.5" strokeWidth={1.6} />
            )}
            <span className="hidden md:inline">
              {locale === 'id' ? 'Uji Browser' : 'Verify App'}
            </span>
          </button>
        )}
        {canInspect && stage === 'ready' && !isEmptyApp && (
          <button
            type="button"
            aria-pressed={inspectMode}
            aria-label={locale === 'id' ? 'Inspeksi elemen visual' : 'Inspect visual element'}
            onClick={onToggleInspect}
            title={locale === 'id' ? 'Pilih elemen di pratinjau untuk edit visual' : 'Select element in preview for visual editing'}
            className={`h-8 px-2.5 rounded-[var(--radius-sm)] border text-[12px] font-medium flex items-center gap-1.5 cursor-pointer ${
              inspectMode
                ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                : 'border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:text-[var(--text)]'
            }`}
          >
            <MousePointerClick className="w-3.5 h-3.5" strokeWidth={1.6} />
            <span className="hidden md:inline">{locale === 'id' ? 'Inspeksi' : 'Inspect'}</span>
          </button>
        )}
        {canCaptureScreenshot && stage === 'ready' && !isEmptyApp && (
          <button
            type="button"
            aria-disabled={!supportsVision}
            aria-label={t.capturePreviewLabel}
            disabled={capturingScreenshot}
            onClick={onCaptureScreenshot}
            title={supportsVision ? t.capturePreviewTitle : t.capturePreviewNoVision}
            className={`h-8 px-2.5 rounded-[var(--radius-sm)] border text-[12px] font-medium flex items-center gap-1.5 ${
              supportsVision
                ? 'border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer disabled:opacity-50'
                : 'border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-muted)] opacity-55 cursor-not-allowed'
            }`}
          >
            {capturingScreenshot ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.6} />
            ) : (
              <Camera className="w-3.5 h-3.5" strokeWidth={1.6} />
            )}
            <span className="hidden md:inline">{t.capturePreviewLabel}</span>
          </button>
        )}
        <div
          role="group"
          aria-label={t.previewViewportAria}
          className="hidden sm:inline-flex items-center rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--bg)] p-0.5 gap-0.5"
        >
          {(
            [
              ['desktop', Monitor, 'Desktop'],
              ['tablet', Tablet, 'Tablet'],
              ['mobile', Smartphone, 'Mobile'],
            ] as const
          ).map(([id, Icon, label]) => (
            <button
              key={id}
              type="button"
              aria-label={label}
              title={label}
              aria-pressed={viewport === id}
              onClick={() => onViewportChange(id)}
              className={`h-8 w-8 xl:w-auto xl:px-2.5 gap-1.5 rounded-[var(--radius-xs)] flex items-center justify-center cursor-pointer transition-colors ${
                viewport === id
                  ? 'bg-[var(--accent)] text-white border border-[var(--accent)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] border border-transparent'
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" strokeWidth={1.6} />
              <span className="hidden xl:inline text-[11.5px] font-medium">{label}</span>
            </button>
          ))}
        </div>

        <a
          href={previewBasePath}
          target="_blank"
          rel="noopener noreferrer"
          onClick={onOpenNewTab}
          aria-label={t.openPreviewNewTabAria}
          title={t.openPreviewNewTabTitle}
          className="h-8 w-8 sm:h-8 sm:w-8 rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] flex items-center justify-center"
        >
          <ExternalLink className="w-3.5 h-3.5" strokeWidth={1.5} />
        </a>
      </div>
    </div>
  );
}
