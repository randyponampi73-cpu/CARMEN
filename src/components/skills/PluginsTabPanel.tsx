import {
  AlertCircle,
  CheckCircle2,
  FolderOpen,
  GitBranch,
  Loader2,
  Package,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Trash2,
  Upload,
} from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { COPY } from '../../i18n';
import { api } from '../../lib/api';
import type {
  InstalledPluginItem,
  Locale,
  PluginPermission,
  PluginPreviewInfo,
  PluginSourceType,
} from '../../types';
import { ConfirmDialog, ModalShell } from '../ConfirmDialog';

interface PluginsTabPanelProps {
  locale: Locale;
}

const PERMISSION_LABELS: Record<PluginPermission, { id: string; en: string }> = {
  'skills:inject': { id: 'Injeksi instruksi skill', en: 'Inject skill instructions' },
  'subagents:delegate': { id: 'Delegasi ke subagent', en: 'Delegate to subagents' },
  'commands:register': { id: 'Daftar slash command', en: 'Register slash commands' },
  'hooks:run': { id: 'Jalankan lifecycle hooks', en: 'Run lifecycle hooks' },
  'mcp:connect': { id: 'Hubungkan server MCP', en: 'Connect MCP servers' },
  'mcp:stdio': { id: 'Jalankan MCP stdio (sandbox)', en: 'Run MCP stdio (sandbox)' },
  'mcp:http': { id: 'Akses MCP HTTP/SSE', en: 'Access MCP HTTP/SSE' },
  'network:external': { id: 'Koneksi jaringan eksternal', en: 'External network access' },
  'secrets:read': { id: 'Baca rahasia terenkripsi', en: 'Read encrypted secrets' },
};

export function PluginsTabPanel({ locale }: PluginsTabPanelProps) {
  const t = COPY[locale];
  const fileRef = useRef<HTMLInputElement>(null);
  const approveTitleId = useId();

  const [plugins, setPlugins] = useState<InstalledPluginItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [sourceType, setSourceType] = useState<PluginSourceType>('git');
  const [gitUrl, setGitUrl] = useState('');
  const [folderPath, setFolderPath] = useState('');
  const [mcpJson, setMcpJson] = useState('');
  const [zipBase64, setZipBase64] = useState('');
  const [zipName, setZipName] = useState('');

  const [preview, setPreview] = useState<PluginPreviewInfo | null>(null);
  const [busy, setBusy] = useState(false);

  const [approveTarget, setApproveTarget] = useState<InstalledPluginItem | null>(null);
  const [selectedPerms, setSelectedPerms] = useState<PluginPermission[]>([]);
  const [secretKey, setSecretKey] = useState('');
  const [secretVal, setSecretVal] = useState('');
  const [approving, setApproving] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<InstalledPluginItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadPlugins = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listPlugins();
      setPlugins(res.plugins || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void api
      .listPlugins()
      .then((res) => {
        if (!cancelled) setPlugins(res.plugins || []);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const buildSourcePayload = () => {
    if (sourceType === 'git') return { sourceType, gitUrl: gitUrl.trim() };
    if (sourceType === 'folder') return { sourceType, folderPath: folderPath.trim() };
    if (sourceType === 'zip') return { sourceType, zipBase64 };
    return { sourceType, mcpJson: mcpJson.trim() };
  };

  const handleZipChange = (file: File | undefined) => {
    if (!file) return;
    setZipName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      setZipBase64(result);
    };
    reader.readAsDataURL(file);
  };

  const handlePreview = async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await api.previewPlugin(buildSourcePayload());
      setPreview(res.preview);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleInstall = async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await api.installPlugin(buildSourcePayload());
      setPreview(null);
      setNotice(t.pluginInstalledNotice);
      await loadPlugins();
      setApproveTarget(res.plugin);
      setSelectedPerms(res.plugin.requestedPermissions);
      setSecretKey('');
      setSecretVal('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const openApprove = (plugin: InstalledPluginItem) => {
    setApproveTarget(plugin);
    setSelectedPerms(plugin.approvedPermissions.length > 0 ? plugin.approvedPermissions : plugin.requestedPermissions);
    setSecretKey('');
    setSecretVal('');
  };

  const handleConfirmApprove = async () => {
    if (!approveTarget) return;
    setApproving(true);
    setError(null);
    try {
      const secrets = secretKey.trim() && secretVal ? { [secretKey.trim()]: secretVal } : undefined;
      await api.approvePlugin(approveTarget.id, { approvedPermissions: selectedPerms, secrets });
      setApproveTarget(null);
      setNotice(t.pluginApprovedNotice);
      await loadPlugins();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setApproving(false);
    }
  };

  const handleRevoke = async (plugin: InstalledPluginItem) => {
    setError(null);
    setNotice(null);
    try {
      await api.revokePlugin(plugin.id);
      setNotice(t.pluginRevokedNotice);
      await loadPlugins();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setError(null);
    try {
      await api.deletePlugin(deleteTarget.id);
      setDeleteTarget(null);
      setNotice(t.pluginDeletedNotice);
      await loadPlugins();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeleting(false);
    }
  };

  const togglePerm = (perm: PluginPermission) => {
    setSelectedPerms((prev) => (prev.includes(perm) ? prev.filter((p) => p !== perm) : [...prev, perm]));
  };

  return (
    <div className="space-y-5">
      <div className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold text-[var(--text)] flex items-center gap-2">
              <Package className="w-4 h-4 text-[var(--accent)]" strokeWidth={1.6} />
              <span>{t.pluginsTitle}</span>
            </h2>
            <p className="text-[12px] text-[var(--text-muted)] mt-0.5">{t.pluginsSubtitle}</p>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Plugin source type">
          {(
            [
              ['git', t.pluginSourceGit, GitBranch],
              ['zip', t.pluginSourceZip, Upload],
              ['folder', t.pluginSourceFolder, FolderOpen],
              ['json', t.pluginSourceJson, Package],
            ] as const
          ).map(([id, label, Icon]) => {
            const active = sourceType === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setSourceType(id);
                  setPreview(null);
                }}
                className={`min-h-[32px] px-3 rounded-[var(--radius-sm)] border text-[12px] font-medium flex items-center gap-1.5 cursor-pointer ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--surface-2)] text-[var(--text)]'
                    : 'border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)] hover:text-[var(--text)]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" strokeWidth={1.6} />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        {sourceType === 'git' && (
          <input
            type="url"
            value={gitUrl}
            onChange={(e) => setGitUrl(e.target.value)}
            placeholder={t.pluginGitPlaceholder}
            className="w-full h-9 px-3 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[13px] text-[var(--text)] font-mono focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
          />
        )}
        {sourceType === 'folder' && (
          <input
            type="text"
            value={folderPath}
            onChange={(e) => setFolderPath(e.target.value)}
            placeholder={t.pluginFolderPlaceholder}
            className="w-full h-9 px-3 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[13px] text-[var(--text)] font-mono focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
          />
        )}
        {sourceType === 'zip' && (
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept=".zip,application/zip"
              className="hidden"
              onChange={(e) => handleZipChange(e.target.files?.[0])}
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="min-h-[32px] px-3 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-[12px] text-[var(--text)] flex items-center gap-1.5 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" strokeWidth={1.6} />
              <span>{zipName || t.pluginSourceZip}</span>
            </button>
          </div>
        )}
        {sourceType === 'json' && (
          <textarea
            value={mcpJson}
            onChange={(e) => setMcpJson(e.target.value)}
            rows={4}
            placeholder={t.pluginJsonPlaceholder}
            className="w-full px-3 py-2 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[12px] text-[var(--text)] font-mono focus:outline-none focus:ring-2 focus:ring-[var(--accent)]"
          />
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handlePreview()}
            className="min-h-[32px] px-3 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-[12px] font-medium text-[var(--text)] flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldAlert className="w-3.5 h-3.5" strokeWidth={1.6} />}
            <span>{t.pluginPreviewAction}</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleInstall()}
            className="min-h-[32px] px-3.5 rounded-[var(--radius-sm)] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <span>{t.pluginInstallAction}</span>
          </button>
        </div>

        {preview && (
          <div className="rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface-2)] p-3.5 space-y-2.5 text-[12px]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="font-semibold text-[var(--text)]">{preview.name}</span>{' '}
                <span className="font-mono text-[var(--text-muted)]">v{preview.version}</span>
              </div>
              <span className="px-2 py-0.5 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--surface)] font-mono text-[11px] text-[var(--text-muted)]">
                {preview.sourceFormat}
              </span>
            </div>
            <p className="text-[var(--text-muted)]">
              Skills: {preview.componentCounts.skills} · Subagents: {preview.componentCounts.subagents} · Commands:{' '}
              {preview.componentCounts.commands} · Hooks: {preview.componentCounts.hooks} · MCP:{' '}
              {preview.componentCounts.mcpServers}
            </p>
            {preview.requestedPermissions.length > 0 && (
              <div className="space-y-1">
                <div className="font-medium text-[var(--text)]">{t.pluginPermsTitle}</div>
                <div className="flex flex-wrap gap-1.5">
                  {preview.requestedPermissions.map((p) => (
                    <span
                      key={p}
                      className="px-2 py-0.5 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--surface)] font-mono text-[11px] text-[var(--warning-text)]"
                    >
                      {p}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {preview.incompatibilities.length > 0 && (
              <div className="space-y-1 rounded-[var(--radius-sm)] border border-[var(--warning)] bg-[var(--surface)] p-2.5">
                <div className="font-medium text-[var(--warning-text)]">{t.pluginIncompatTitle}</div>
                <ul className="list-disc list-inside space-y-0.5 text-[var(--text-muted)]">
                  {preview.incompatibilities.map((inc, idx) => (
                    <li key={idx}>
                      <span className="font-mono text-[var(--text)]">
                        {inc.component}:{inc.item}
                      </span>{' '}
                      — {inc.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-[var(--radius-lg)] border border-[var(--error)] bg-[var(--surface)] px-3.5 py-2.5 text-[13px] text-[var(--error-text)] flex items-start gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.6} />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="rounded-[var(--radius-lg)] border border-[var(--success)] bg-[var(--surface)] px-3.5 py-2.5 text-[13px] text-[var(--success-text)] flex items-start gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.6} />
          <span>{notice}</span>
        </div>
      )}

      {loading ? (
        <div className="py-8 flex items-center justify-center gap-2 text-[13px] text-[var(--text-muted)]">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Loading...</span>
        </div>
      ) : plugins.length === 0 ? (
        <div className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-6 text-center text-[13px] text-[var(--text-muted)]">
          {t.pluginEmpty}
        </div>
      ) : (
        <div className="space-y-3">
          {plugins.map((plg) => (
            <div
              key={plg.id}
              className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[14px] font-semibold text-[var(--text)]">{plg.name}</span>
                    <span className="font-mono text-[11px] text-[var(--text-muted)]">v{plg.version}</span>
                    <span className="px-2 py-0.5 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--surface-2)] font-mono text-[10px] text-[var(--text-muted)]">
                      {plg.sourceFormat}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-[var(--radius-sm)] border text-[11px] font-medium ${
                        plg.approved && plg.enabled
                          ? 'border-[var(--success)] text-[var(--success-text)]'
                          : 'border-[var(--warning)] text-[var(--warning-text)]'
                      }`}
                    >
                      {plg.approved && plg.enabled ? t.pluginStatusActive : t.pluginStatusPending}
                    </span>
                  </div>
                  {plg.description && <p className="text-[12px] text-[var(--text-muted)] mt-1">{plg.description}</p>}
                  <p className="text-[11px] font-mono text-[var(--text-muted)] mt-1">
                    Skills: {plg.componentCounts.skills} · Subagents: {plg.componentCounts.subagents} · Commands:{' '}
                    {plg.componentCounts.commands} · Hooks: {plg.componentCounts.hooks} · MCP:{' '}
                    {plg.componentCounts.mcpServers}
                    {plg.secretKeys.length > 0 ? ` · Secrets: ${plg.secretKeys.join(', ')}` : ''}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => openApprove(plg)}
                    className="min-h-[32px] px-2.5 rounded-[var(--radius-sm)] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium flex items-center gap-1 cursor-pointer"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" strokeWidth={1.6} />
                    <span>{t.pluginApproveAction}</span>
                  </button>
                  {plg.approved && (
                    <button
                      type="button"
                      onClick={() => void handleRevoke(plg)}
                      className="min-h-[32px] px-2.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-[12px] text-[var(--warning-text)] flex items-center gap-1 cursor-pointer"
                    >
                      <ShieldOff className="w-3.5 h-3.5" strokeWidth={1.6} />
                      <span>{t.pluginRevokeAction}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setDeleteTarget(plg)}
                    aria-label={t.pluginDeleteAction}
                    className="min-h-[32px] px-2.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-[12px] text-[var(--error-text)] flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" strokeWidth={1.6} />
                    <span>{t.pluginDeleteAction}</span>
                  </button>
                </div>
              </div>

              {plg.incompatibilities.length > 0 && (
                <div className="rounded-[var(--radius-sm)] border border-[var(--warning)] bg-[var(--surface-2)] p-2.5 text-[11px]">
                  <div className="font-medium text-[var(--warning-text)] mb-1">{t.pluginIncompatTitle}</div>
                  {plg.incompatibilities.map((inc, idx) => (
                    <div key={idx} className="text-[var(--text-muted)]">
                      <span className="font-mono text-[var(--text)]">
                        {inc.component}:{inc.item}
                      </span>{' '}
                      — {inc.reason}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <ModalShell
        open={Boolean(approveTarget)}
        onClose={() => !approving && setApproveTarget(null)}
        ariaLabelledBy={approveTitleId}
        busy={approving}
        maxWidthClass="max-w-lg"
        className="p-5 space-y-4 max-h-[88dvh] overflow-y-auto"
      >
        {approveTarget && (
          <>
            <div>
              <h3 id={approveTitleId} className="text-[15px] font-semibold text-[var(--text)]">
                {t.pluginApproveModalTitle}: {approveTarget.name}
              </h3>
              <p className="text-[12px] text-[var(--text-muted)] mt-0.5 font-mono">
                {approveTarget.sourceFormat} · v{approveTarget.version}
              </p>
            </div>

            <div className="space-y-2">
              <div className="text-[12px] font-medium text-[var(--text)]">{t.pluginPermsTitle}</div>
              {approveTarget.requestedPermissions.length === 0 ? (
                <p className="text-[12px] text-[var(--text-muted)]">—</p>
              ) : (
                <div className="space-y-1.5">
                  {approveTarget.requestedPermissions.map((perm) => {
                    const checked = selectedPerms.includes(perm);
                    return (
                      <label
                        key={perm}
                        className="flex items-center gap-2.5 p-2 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--surface-2)] text-[12px] cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => togglePerm(perm)}
                          className="accent-[var(--accent)]"
                        />
                        <div className="min-w-0">
                          <div className="font-mono text-[var(--text)]">{perm}</div>
                          <div className="text-[11px] text-[var(--text-muted)]">{PERMISSION_LABELS[perm]?.[locale]}</div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <div className="text-[12px] font-medium text-[var(--text)]">{t.pluginSecretsTitle}</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  value={secretKey}
                  onChange={(e) => setSecretKey(e.target.value)}
                  placeholder={t.pluginSecretKeyPlaceholder}
                  className="h-9 px-2.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[12px] text-[var(--text)] font-mono"
                />
                <input
                  type="password"
                  value={secretVal}
                  onChange={(e) => setSecretVal(e.target.value)}
                  placeholder={t.pluginSecretValPlaceholder}
                  className="h-9 px-2.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[12px] text-[var(--text)] font-mono"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border)]">
              <button
                type="button"
                disabled={approving}
                onClick={() => setApproveTarget(null)}
                className="min-h-[32px] px-3 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[12px] text-[var(--text)] cursor-pointer"
              >
                {locale === 'en' ? 'Cancel' : 'Batal'}
              </button>
              <button
                type="button"
                disabled={approving}
                onClick={() => void handleConfirmApprove()}
                className="min-h-[32px] px-3.5 rounded-[var(--radius-sm)] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium cursor-pointer disabled:opacity-50"
              >
                {t.pluginApproveAction}
              </button>
            </div>
          </>
        )}
      </ModalShell>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        locale={locale}
        title={t.pluginDeleteAction}
        description={deleteTarget ? `${deleteTarget.name} (${deleteTarget.slug})` : ''}
        confirmLabel={t.pluginDeleteAction}
        busy={deleting}
        onConfirm={() => void handleConfirmDelete()}
        onClose={() => !deleting && setDeleteTarget(null)}
      />
    </div>
  );
}
