import {
  AlertCircle,
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  Rocket,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { COPY, formatDateTime } from '../../i18n';
import { api } from '../../lib/api';
import type { DeploymentRecord, DeploymentTarget, DeployTokenStatus, Locale } from '../../types';
import { ModalShell } from '../ConfirmDialog';

interface DeployModalProps {
  projectId: string;
  projectName: string;
  locale: Locale;
  onClose: () => void;
}

function DeployBrandLogo({ target, className = 'w-5 h-5' }: { target: DeploymentTarget; className?: string }) {
  switch (target) {
    case 'vercel':
      return (
        <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
          <path d="M12 3.2 22 20.5H2L12 3.2Z" fill="#F4F5F8" />
        </svg>
      );
    case 'netlify':
      return (
        <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
          <path
            d="M12 2.4 21.6 12 12 21.6 2.4 12 12 2.4Z"
            fill="none"
            stroke="#00C7B7"
            strokeWidth="2"
          />
          <path d="M8.5 12h7M12 8.5v7M9.6 9.6l4.8 4.8M14.4 9.6l-4.8 4.8" stroke="#00C7B7" strokeWidth="1.5" />
        </svg>
      );
    case 'cloudflare-pages':
      return (
        <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
          <path
            d="M17.7 16.9H6.8a3.8 3.8 0 0 1-.4-7.6 5.2 5.2 0 0 1 9.9-1.1 3.7 3.7 0 0 1 1.4 7.2v1.5Z"
            fill="#F38020"
          />
          <path d="M18.2 12.1h2.4a1.9 1.9 0 0 1 .4 3.8h-3.2" fill="#FAAD3F" />
        </svg>
      );
    case 'render':
      return (
        <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
          <path
            d="M16.8 4a3.2 3.2 0 0 0-3.2 3.2v1.1a3.4 3.4 0 0 1-3.4 3.4H5.2V4H16.8ZM5.2 13.7h5.1a3.2 3.2 0 0 1 3.2 3.2V20H5.2v-6.3Z"
            fill="#F4F5F8"
          />
        </svg>
      );
    case 'self-hosted':
      return (
        <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
          <rect x="4" y="10.5" width="4" height="3.2" rx="0.5" fill="#2496ED" />
          <rect x="8.8" y="10.5" width="4" height="3.2" rx="0.5" fill="#2496ED" />
          <rect x="13.6" y="10.5" width="4" height="3.2" rx="0.5" fill="#2496ED" />
          <rect x="8.8" y="6.6" width="4" height="3.2" rx="0.5" fill="#2496ED" />
          <path d="M2.5 14.8h15.8c1.1 0 2-.7 2.5-1.7a3.2 3.2 0 0 0-2-1.1c.2 2-.6 6.8-7.4 6.8-6.4 0-8.9-2.2-8.9-4Z" fill="#2496ED" />
        </svg>
      );
  }
}

const TARGET_OPTIONS: Array<{
  id: DeploymentTarget;
  label: string;
  subtitleId: string;
  subtitleEn: string;
}> = [
  {
    id: 'vercel',
    label: 'Vercel',
    subtitleId: 'Deployments API v13',
    subtitleEn: 'Deployments API v13',
  },
  {
    id: 'netlify',
    label: 'Netlify',
    subtitleId: 'Site ZIP API',
    subtitleEn: 'Site ZIP API',
  },
  {
    id: 'cloudflare-pages',
    label: 'Cloudflare Pages',
    subtitleId: 'Direct Upload v4',
    subtitleEn: 'Direct Upload v4',
  },
  {
    id: 'render',
    label: 'Render',
    subtitleId: 'REST API v1',
    subtitleEn: 'REST API v1',
  },
  {
    id: 'self-hosted',
    label: 'Self-Hosted Docker',
    subtitleId: 'Dockerfile + ZIP',
    subtitleEn: 'Dockerfile + ZIP',
  },
];

export function DeployModal({ projectId, projectName, locale, onClose }: DeployModalProps) {
  const t = COPY[locale];
  const isId = locale === 'id';
  const titleId = useId();
  const mountedRef = useRef(true);
  const historySeqRef = useRef(0);

  const [target, setTarget] = useState<DeploymentTarget>('self-hosted');
  const [deployName, setDeployName] = useState(projectName);
  const [apiToken, setApiToken] = useState('');
  const [saveToken, setSaveToken] = useState(true);
  const [savedTokens, setSavedTokens] = useState<DeployTokenStatus[]>([]);
  const [teamId, setTeamId] = useState('');
  const [siteId, setSiteId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [clearCache, setClearCache] = useState(false);
  const [production, setProduction] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [latestDeployment, setLatestDeployment] = useState<DeploymentRecord | null>(null);
  const [selfHostedArtifacts, setSelfHostedArtifacts] = useState<Record<string, string> | null>(null);
  const [history, setHistory] = useState<DeploymentRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const loadHistory = useCallback(async () => {
    const seq = ++historySeqRef.current;
    if (mountedRef.current) {
      setHistoryError(null);
    }
    try {
      const [res, tokenRes] = await Promise.all([
        api.listDeployments(projectId),
        api.listDeployTokens().catch(() => ({ tokens: [] as DeployTokenStatus[] })),
      ]);
      if (!mountedRef.current || seq !== historySeqRef.current) return;
      setHistory(res.deployments);
      setSavedTokens(tokenRes.tokens);
    } catch (err) {
      if (!mountedRef.current || seq !== historySeqRef.current) return;
      setHistoryError(
        err instanceof Error
          ? err.message
          : isId
            ? 'Gagal memuat riwayat deployment.'
            : 'Failed to load deployment history.'
      );
    } finally {
      if (mountedRef.current && seq === historySeqRef.current) {
        setLoadingHistory(false);
      }
    }
  }, [isId, projectId]);

  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled && mountedRef.current) {
        void loadHistory();
      }
    });
    return () => {
      cancelled = true;
      mountedRef.current = false;
    };
  }, [loadHistory]);

  async function handleDeploy(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setErrorMsg(null);
    setSelfHostedArtifacts(null);

    try {
      const res = await api.createDeployment(projectId, {
        target,
        projectName: deployName.trim() || projectName,
        apiToken: apiToken.trim() || undefined,
        teamId: teamId.trim() || undefined,
        siteId: siteId.trim() || undefined,
        accountId: accountId.trim() || undefined,
        serviceId: serviceId.trim() || undefined,
        clearCache,
        production,
        saveToken: target !== 'self-hosted' && Boolean(apiToken.trim()) ? saveToken : false,
      });
      if (!mountedRef.current) return;
      setLatestDeployment(res.deployment);
      if (apiToken.trim() && saveToken) {
        setApiToken('');
      }
      if (res.artifacts) {
        setSelfHostedArtifacts(res.artifacts);
      }
      if (res.deployment.status === 'failed') {
        const lastErr = [...res.deployment.logs].reverse().find((l) => l.level === 'error');
        setErrorMsg(lastErr?.message || t.deployFailedFallback);
      }
      await loadHistory();
    } catch (err) {
      if (!mountedRef.current) return;
      setErrorMsg(err instanceof Error ? err.message : t.deployStartFail);
    } finally {
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  }

  async function handleDeleteSavedToken(remoteTarget: Exclude<DeploymentTarget, 'self-hosted'>) {
    try {
      await api.deleteDeployToken(remoteTarget);
      await loadHistory();
    } catch (err) {
      if (mountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : isId ? 'Gagal menghapus token.' : 'Failed to delete token.');
      }
    }
  }

  async function handleDownloadZip() {
    if (downloadingZip) return;
    setErrorMsg(null);
    setDownloadingZip(true);
    try {
      await api.downloadProjectZip(projectId);
    } catch (err) {
      if (!mountedRef.current) return;
      setErrorMsg(err instanceof Error ? err.message : t.exportZipFail);
    } finally {
      if (mountedRef.current) {
        setDownloadingZip(false);
      }
    }
  }

  const selectedTargetLabel = TARGET_OPTIONS.find((o) => o.id === target)?.label ?? target;
  const activeSavedToken =
    target !== 'self-hosted' ? savedTokens.find((item) => item.target === target && item.configured) ?? null : null;

  return (
    <ModalShell
      open
      onClose={onClose}
      busy={submitting}
      ariaLabelledBy={titleId}
      maxWidthClass="max-w-[680px]"
      className="max-h-[88vh] flex flex-col overflow-hidden !bg-[var(--surface)] !border-[var(--border-strong)] carmen-card-hairline !p-0"
    >
      <div className="min-h-14 px-5 py-3 border-b border-[var(--border)] flex items-start justify-between gap-3 shrink-0">
        <div className="min-w-0 space-y-0.5">
          <h2 id={titleId} className="text-[15.5px] font-semibold text-[var(--text)] truncate">
            {isId ? `Deploy Proyek · ${projectName}` : `Deploy Project · ${projectName}`}
          </h2>
          <p className="text-[12px] text-[var(--text-muted)]">
            {isId
              ? 'Publikasikan aplikasi full-stack kamu ke penyedia cloud'
              : 'Publish your full-stack app to a cloud provider'}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={submitting}
          aria-label={t.close}
          className="h-8 w-8 rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] flex items-center justify-center cursor-pointer disabled:opacity-50 shrink-0"
        >
          <X className="w-4 h-4" strokeWidth={1.6} />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-5 space-y-5">
        <section className="space-y-2.5">
          <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
            {isId ? 'TARGET DEPLOYMENT' : 'DEPLOYMENT TARGET'}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5" role="radiogroup" aria-label={t.deployTargetAria}>
            {TARGET_OPTIONS.map((opt) => {
              const selected = target === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => {
                    setTarget(opt.id);
                    setErrorMsg(null);
                  }}
                  title={isId ? opt.subtitleId : opt.subtitleEn}
                  className={`relative px-2 py-3 rounded-[10px] border text-center transition-colors cursor-pointer flex flex-col items-center justify-center gap-1.5 min-h-[82px] ${
                    selected
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                      : 'border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text)]'
                  }`}
                >
                  <span className="shrink-0 flex items-center justify-center w-6 h-6">
                    <DeployBrandLogo target={opt.id} className="w-6 h-6" />
                  </span>
                  <span className="block text-[11.5px] font-semibold text-[var(--text)] leading-tight">
                    {opt.label}
                  </span>
                  {selected && (
                    <span
                      aria-hidden="true"
                      className="absolute top-2 right-2 w-4 h-4 rounded-full bg-[var(--accent)] text-white flex items-center justify-center"
                    >
                      <Check className="w-2.5 h-2.5" strokeWidth={2.8} />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </section>

        <form onSubmit={(e) => void handleDeploy(e)} className="space-y-4">
          <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
            {isId
              ? `KONFIGURASI ${selectedTargetLabel.toUpperCase()}`
              : `${selectedTargetLabel.toUpperCase()} CONFIGURATION`}
          </div>

          <div className="space-y-3">
            <label className="block space-y-1.5">
              <span className="text-[12px] font-medium text-[var(--text)]">{t.deployNameLabel}</span>
              {target === 'vercel' ? (
                <div className="flex items-stretch">
                  <input
                    type="text"
                    value={deployName}
                    onChange={(e) => setDeployName(e.target.value)}
                    placeholder="my-carmen-app"
                    className="flex-1 min-w-0 h-9 px-3 rounded-l-[6px] border border-[var(--border-strong)] bg-[var(--bg)] text-[13px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]"
                  />
                  <span className="h-9 px-2.5 rounded-r-[6px] border border-l-0 border-[var(--border-strong)] bg-[var(--surface-2)] text-[12px] font-mono text-[var(--text-muted)] flex items-center shrink-0 select-none">
                    .vercel.app
                  </span>
                </div>
              ) : (
                <input
                  type="text"
                  value={deployName}
                  onChange={(e) => setDeployName(e.target.value)}
                  placeholder="my-carmen-app"
                  className="w-full h-9 px-3 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] text-[13px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]"
                />
              )}
            </label>

            {target !== 'self-hosted' && (
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor="deploy-api-token" className="text-[12px] font-medium text-[var(--text)]">
                    {target === 'vercel'
                      ? 'Vercel API Token'
                      : target === 'netlify'
                        ? 'Netlify Personal Access Token'
                        : target === 'render'
                          ? 'Render API Key'
                          : 'Cloudflare API Token'}
                  </label>
                  {activeSavedToken && (
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        title={activeSavedToken.maskedToken ?? undefined}
                        className="px-2 py-0.5 rounded-[4px] border border-[var(--success)]/40 bg-[var(--success-soft)] text-[11px] font-medium text-[var(--success-text)]"
                      >
                        {isId ? 'Token Tersimpan' : 'Saved Token'}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleDeleteSavedToken(activeSavedToken.target)}
                        title={isId ? 'Hapus token tersimpan' : 'Delete saved token'}
                        aria-label={isId ? 'Hapus token tersimpan' : 'Delete saved token'}
                        className="min-h-[32px] px-2 rounded-[4px] border border-[var(--border)] bg-[var(--bg)] text-[11px] text-[var(--text-muted)] hover:text-[var(--error-text)] hover:border-[var(--error)] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" strokeWidth={1.6} />
                        <span>{isId ? 'Hapus' : 'Delete'}</span>
                      </button>
                    </span>
                  )}
                </div>
                <input
                  id="deploy-api-token"
                  type="password"
                  value={apiToken}
                  onChange={(e) => setApiToken(e.target.value)}
                  placeholder={
                    activeSavedToken
                      ? isId
                        ? `Kosongkan untuk memakai token tersimpan (${activeSavedToken.maskedToken})`
                        : `Leave blank to use saved token (${activeSavedToken.maskedToken})`
                      : t.deployTokenPlaceholder
                  }
                  className="w-full h-9 px-3 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] text-[13px] font-mono text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]"
                />
              </div>
            )}

            {target === 'vercel' && (
              <label className="block space-y-1.5">
                <span className="text-[12px] font-medium text-[var(--text)]">
                  Team ID <span className="text-[var(--text-muted)] font-normal">({t.deployOptional})</span>
                </span>
                <input
                  type="text"
                  value={teamId}
                  onChange={(e) => setTeamId(e.target.value)}
                  placeholder="team_..."
                  className="w-full h-9 px-3 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] text-[13px] font-mono text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]"
                />
              </label>
            )}

            {target === 'netlify' && (
              <label className="block space-y-1.5">
                <span className="text-[12px] font-medium text-[var(--text)]">Netlify Site ID</span>
                <input
                  type="text"
                  value={siteId}
                  onChange={(e) => setSiteId(e.target.value)}
                  placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                  className="w-full h-9 px-3 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] text-[13px] font-mono text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]"
                />
              </label>
            )}

            {target === 'cloudflare-pages' && (
              <label className="block space-y-1.5">
                <span className="text-[12px] font-medium text-[var(--text)]">Cloudflare Account ID</span>
                <input
                  type="text"
                  value={accountId}
                  onChange={(e) => setAccountId(e.target.value)}
                  placeholder="32-char Cloudflare Account ID"
                  className="w-full h-9 px-3 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] text-[13px] font-mono text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]"
                />
              </label>
            )}

            {target === 'render' && (
              <label className="block space-y-1.5">
                <span className="text-[12px] font-medium text-[var(--text)]">Render Service ID</span>
                <input
                  type="text"
                  value={serviceId}
                  onChange={(e) => setServiceId(e.target.value)}
                  placeholder="srv-xxxxxxxxxxxxxxxxxxxx"
                  className="w-full h-9 px-3 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] text-[13px] font-mono text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]"
                />
              </label>
            )}

            {target === 'self-hosted' && (
              <p className="text-[12px] text-[var(--text-muted)] leading-relaxed">{t.deploySelfHostedDesc}</p>
            )}

            {target !== 'self-hosted' && (
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-0.5">
                <label className="flex items-center gap-2 text-[12px] text-[var(--text)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={saveToken}
                    onChange={(e) => setSaveToken(e.target.checked)}
                    className="accent-[var(--accent)] w-3.5 h-3.5"
                  />
                  <span>{isId ? 'Simpan token terenkripsi' : 'Save token encrypted'}</span>
                </label>

                {target === 'vercel' && (
                  <label className="flex items-center gap-2 text-[12px] text-[var(--text)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={production}
                      onChange={(e) => setProduction(e.target.checked)}
                      className="accent-[var(--accent)] w-3.5 h-3.5"
                    />
                    <span>{t.deployProductionTarget}</span>
                  </label>
                )}

                {target === 'render' && (
                  <label className="flex items-center gap-2 text-[12px] text-[var(--text)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={clearCache}
                      onChange={(e) => setClearCache(e.target.checked)}
                      className="accent-[var(--accent)] w-3.5 h-3.5"
                    />
                    <span>{isId ? 'Bersihkan build cache Render' : 'Clear Render build cache'}</span>
                  </label>
                )}
              </div>
            )}
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="rounded-[6px] border border-[var(--error)] bg-[var(--bg)] px-3 py-2 text-[12px] text-[var(--error-text)] flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.6} />
              <span className="break-words">{errorMsg}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <button
              type="button"
              disabled={downloadingZip}
              onClick={() => void handleDownloadZip()}
              className="min-h-[36px] px-3.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] hover:bg-[var(--surface-2)] hover:border-[var(--text-muted)] text-[12px] font-medium text-[var(--text)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {downloadingZip ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.6} />
              ) : (
                <Download className="w-3.5 h-3.5" strokeWidth={1.6} />
              )}
              <span>{t.deployDownloadCleanZip}</span>
            </button>

            <button
              type="submit"
              disabled={submitting}
              className="min-h-[36px] px-4 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {submitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.8} />
              ) : (
                <Rocket className="w-3.5 h-3.5" strokeWidth={1.6} />
              )}
              <span>
                {submitting
                  ? t.deploySubmitting
                  : target === 'self-hosted'
                    ? t.deployGenerateSelfHosted
                    : t.deployToTarget.replace('{target}', selectedTargetLabel)}
              </span>
            </button>
          </div>
        </form>

        {latestDeployment && (
          <div className="rounded-[8px] border border-[var(--border)] bg-[var(--bg)] p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[12px] font-medium text-[var(--text)]">
                {latestDeployment.status === 'failed' ? (
                  <AlertCircle className="w-4 h-4 text-[var(--error-text)]" strokeWidth={1.6} />
                ) : latestDeployment.status === 'pending' ? (
                  <Loader2 className="w-4 h-4 text-[var(--accent-text)] animate-spin" strokeWidth={1.6} />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-[var(--success-text)]" strokeWidth={1.6} />
                )}
                <span>
                  {latestDeployment.target} · {latestDeployment.status.toUpperCase()}
                </span>
              </div>
              {latestDeployment.deploymentUrl && /^https?:\/\//i.test(latestDeployment.deploymentUrl.trim()) && (
                <a
                  href={latestDeployment.deploymentUrl.trim()}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[12px] text-[var(--accent-text)] hover:underline inline-flex items-center gap-1 font-mono"
                >
                  <span>{latestDeployment.deploymentUrl}</span>
                  <ExternalLink className="w-3 h-3" strokeWidth={1.6} />
                </a>
              )}
            </div>

            <div className="max-h-36 overflow-y-auto rounded-[6px] border border-[var(--border)] bg-[var(--surface)] p-2 font-mono text-[12px] space-y-1">
              {latestDeployment.logs.map((l, idx) => (
                <div
                  key={`${l.timestamp}-${idx}`}
                  className={
                    l.level === 'error'
                      ? 'text-[var(--error-text)]'
                      : l.level === 'success'
                        ? 'text-[var(--success-text)]'
                        : 'text-[var(--text-muted)]'
                  }
                >
                  [{l.level}] {l.message}
                </div>
              ))}
            </div>

            {selfHostedArtifacts && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                {Object.entries(selfHostedArtifacts).map(([file, content]) => (
                  <div key={file} className="rounded-[6px] border border-[var(--border)] bg-[var(--surface)] p-2">
                    <div className="text-[12px] font-mono font-semibold text-[var(--text)] mb-1">{file}</div>
                    <pre className="text-[12px] font-mono text-[var(--text-muted)] whitespace-pre-wrap overflow-x-auto">
                      {content.trim()}
                    </pre>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <section className="space-y-2 pt-1 border-t border-[var(--border)]">
          <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
            {isId ? 'RIWAYAT DEPLOYMENT' : 'DEPLOYMENT HISTORY'}
          </div>
          {loadingHistory ? (
            <div className="text-[12px] text-[var(--text-muted)]">{t.deployLoadingHistory}</div>
          ) : historyError ? (
            <div
              role="alert"
              className="rounded-[6px] border border-[var(--error)] bg-[var(--bg)] px-3 py-2 text-[12px] text-[var(--error-text)] flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.6} />
              <span className="break-words">{historyError}</span>
            </div>
          ) : history.length === 0 ? (
            <div className="text-[12px] text-[var(--text-muted)]">{t.deployNoHistory}</div>
          ) : (
            <div className="divide-y divide-[var(--border)] rounded-[8px] border border-[var(--border)] bg-[var(--bg)]">
              {history.slice(0, 8).map((item) => {
                const statusUpper = item.status.toUpperCase();
                const statusClasses =
                  item.status === 'failed'
                    ? 'border-[var(--error)]/40 bg-[var(--error-soft)] text-[var(--error-text)]'
                    : item.status === 'ready'
                      ? 'border-[var(--success)]/40 bg-[var(--success-soft)] text-[var(--success-text)]'
                      : 'border-[var(--warning)]/40 bg-[var(--warning-soft)] text-[var(--warning-text)]';
                return (
                  <div key={item.id} className="px-3 py-2.5 flex items-center justify-between gap-3 text-[12px]">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="shrink-0 w-4 h-4 flex items-center justify-center">
                        <DeployBrandLogo target={item.target} className="w-4 h-4" />
                      </span>
                      <span className="font-medium text-[var(--text)] capitalize shrink-0">{item.target}</span>
                      <span className={`px-1.5 py-0.5 rounded-[4px] border text-[10px] font-mono font-semibold shrink-0 ${statusClasses}`}>
                        {statusUpper}
                      </span>
                      {item.deploymentUrl && /^https?:\/\//i.test(item.deploymentUrl.trim()) ? (
                        <a
                          href={item.deploymentUrl.trim()}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-mono text-[var(--text-muted)] hover:text-[var(--accent-text)] truncate inline-flex items-center gap-1"
                        >
                          <span className="truncate">{item.deploymentUrl.replace(/^https?:\/\//i, '')}</span>
                          <ExternalLink className="w-3 h-3 shrink-0" strokeWidth={1.6} />
                        </a>
                      ) : (
                        <span className="font-mono text-[var(--text-muted)] truncate">
                          {item.externalId || item.projectName}
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] font-mono text-[var(--text-muted)] shrink-0 hidden sm:inline">
                      {formatDateTime(item.createdAt, locale)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </ModalShell>
  );
}
