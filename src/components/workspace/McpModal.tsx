import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  KeyRound,
  Loader2,
  Plug,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { COPY } from '../../i18n';
import { api } from '../../lib/api';
import type {
  Locale,
  McpServerItem,
  McpTransportType,
  PluginIncompatibility,
} from '../../types';
import { ModalShell } from '../ConfirmDialog';

interface McpModalProps {
  projectId: string;
  locale: Locale;
  onClose: () => void;
}

type McpTab = 'servers' | 'add' | 'import';

export function McpModal({ projectId, locale, onClose }: McpModalProps) {
  const t = COPY[locale];
  const titleId = useId();
  const fileRef = useRef<HTMLInputElement>(null);

  const [tab, setTab] = useState<McpTab>('servers');
  const [servers, setServers] = useState<McpServerItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyName, setBusyName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});

  // Add/Edit form state
  const [name, setName] = useState('');
  const [transport, setTransport] = useState<McpTransportType>('streamable-http');
  const [url, setUrl] = useState('');
  const [command, setCommand] = useState('npx');
  const [argsText, setArgsText] = useState('');
  const [secretKey, setSecretKey] = useState('');
  const [secretValue, setSecretValue] = useState('');
  const [saving, setSaving] = useState(false);

  // OAuth 2.0 PKCE state
  const [oauthAuthUrl, setOauthAuthUrl] = useState('');
  const [oauthTokenUrl, setOauthTokenUrl] = useState('');
  const [oauthClientId, setOauthClientId] = useState('');
  const [oauthScope, setOauthScope] = useState('');
  const [oauthState, setOauthState] = useState('');
  const [oauthCode, setOauthCode] = useState('');
  const [oauthClientSecret, setOauthClientSecret] = useState('');
  const [oauthTargetName, setOauthTargetName] = useState('');

  // Import .mcp.json state
  const [importJson, setImportJson] = useState('');
  const [importing, setImporting] = useState(false);
  const [importIncompats, setImportIncompats] = useState<PluginIncompatibility[]>([]);

  const loadServers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listMcpServers(projectId);
      setServers(res.servers || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    let cancelled = false;
    void api
      .listMcpServers(projectId)
      .then((res) => {
        if (!cancelled) setServers(res.servers || []);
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
  }, [projectId]);

  useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      const data = ev.data as { type?: string; code?: string; state?: string; error?: string } | null;
      if (!data || data.type !== 'carmen-mcp-oauth-callback') return;
      if (data.error) {
        setError(data.error);
        return;
      }
      if (data.code) setOauthCode(data.code);
      if (data.state) setOauthState(data.state);
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);

  const handleSaveServer = async () => {
    if (!name.trim()) {
      setError(locale === 'en' ? 'Server name is required.' : 'Nama server MCP wajib diisi.');
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const trimmedArgs = argsText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      const body =
        transport === 'stdio'
          ? {
              transport,
              command: command.trim(),
              args: trimmedArgs,
              ...(secretKey.trim() && secretValue ? { env: { [secretKey.trim()]: secretValue } } : {}),
            }
          : {
              transport,
              url: url.trim(),
              ...(secretKey.trim() && secretValue ? { headers: { [secretKey.trim()]: secretValue } } : {}),
            };
      await api.upsertMcpServer(projectId, name.trim(), body);
      setNotice(locale === 'en' ? 'MCP server saved (awaiting approval).' : 'Server MCP disimpan (menunggu persetujuan).');
      setOauthTargetName(name.trim());
      await loadServers();
      setTab('servers');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleApprove = async (srv: McpServerItem) => {
    setBusyName(srv.name);
    setError(null);
    setNotice(null);
    try {
      await api.approveMcpServer(projectId, srv.name);
      await loadServers();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyName(null);
    }
  };

  const handleRevoke = async (srv: McpServerItem) => {
    setBusyName(srv.name);
    setError(null);
    setNotice(null);
    try {
      await api.revokeMcpServer(projectId, srv.name);
      await loadServers();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyName(null);
    }
  };

  const handleCheck = async (srv: McpServerItem) => {
    setBusyName(srv.name);
    setError(null);
    setNotice(null);
    try {
      const res = await api.checkMcpServer(projectId, srv.name);
      setNotice(`${srv.name}: ${res.tools.length} tools`);
      setExpandedTools((prev) => ({ ...prev, [srv.name]: true }));
      await loadServers();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await loadServers();
    } finally {
      setBusyName(null);
    }
  };

  const handleDelete = async (srv: McpServerItem) => {
    setBusyName(srv.name);
    setError(null);
    setNotice(null);
    try {
      await api.deleteMcpServer(projectId, srv.name);
      await loadServers();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyName(null);
    }
  };

  const handleStartOAuth = async () => {
    const target = (oauthTargetName || name).trim();
    if (!target) {
      setError(locale === 'en' ? 'Save or enter server name first.' : 'Simpan atau isi nama server terlebih dahulu.');
      return;
    }
    setError(null);
    setNotice(null);
    try {
      const res = await api.startMcpOAuth(projectId, target, {
        authorizationUrl: oauthAuthUrl.trim(),
        tokenUrl: oauthTokenUrl.trim(),
        clientId: oauthClientId.trim(),
        scope: oauthScope.trim(),
      });
      setOauthState(res.state);
      window.open(res.authorizationUrl, 'carmen_mcp_oauth', 'width=540,height=680');
      setNotice(
        locale === 'en'
          ? 'OAuth authorization window opened. Paste the code below if needed.'
          : 'Jendela otorisasi OAuth dibuka. Tempel kode di bawah jika diperlukan.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExchangeOAuth = async () => {
    const target = (oauthTargetName || name).trim();
    if (!target || !oauthState.trim() || !oauthCode.trim()) {
      setError(locale === 'en' ? 'Server name, state, and code are required.' : 'Nama server, state, dan kode wajib diisi.');
      return;
    }
    setError(null);
    setNotice(null);
    try {
      await api.exchangeMcpOAuth(projectId, target, {
        state: oauthState.trim(),
        code: oauthCode.trim(),
        clientSecret: oauthClientSecret.trim() || undefined,
      });
      setOauthCode('');
      setOauthClientSecret('');
      setNotice(locale === 'en' ? 'OAuth token stored encrypted.' : 'Token OAuth tersimpan terenkripsi.');
      await loadServers();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleImportJson = async () => {
    setImporting(true);
    setError(null);
    setNotice(null);
    setImportIncompats([]);
    try {
      const res = await api.importMcpJson(projectId, importJson);
      setImportIncompats(res.incompatibilities || []);
      setNotice(
        locale === 'en'
          ? `Imported ${res.imported.length} server(s).`
          : `Berhasil mengimpor ${res.imported.length} server.`
      );
      await loadServers();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  const handleImportFile = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setImportJson(reader.result);
      }
    };
    reader.readAsText(file);
  };

  return (
    <ModalShell
      open
      onClose={onClose}
      ariaLabelledBy={titleId}
      maxWidthClass="max-w-2xl"
      className="p-5 space-y-4 max-h-[88dvh] overflow-y-auto"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
        <div className="flex items-center gap-2">
          <Plug className="w-4 h-4 text-[var(--accent)]" strokeWidth={1.6} />
          <h2 id={titleId} className="text-[15px] font-semibold text-[var(--text)]">
            {t.mcpModalTitle}
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={locale === 'en' ? 'Close' : 'Tutup'}
          className="min-h-[32px] w-8 rounded-[var(--radius-sm)] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] flex items-center justify-center cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div role="tablist" className="flex items-center gap-1 border-b border-[var(--border)] overflow-x-auto no-scrollbar">
        {(
          [
            ['servers', t.mcpTabServers],
            ['add', t.mcpTabAdd],
            ['import', t.mcpTabImport],
          ] as Array<[McpTab, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`min-h-[32px] px-3 border-b-2 text-[12px] font-medium whitespace-nowrap cursor-pointer ${
              tab === id
                ? 'border-[var(--accent)] text-[var(--text)]'
                : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text)]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-[var(--radius-md)] border border-[var(--error)] bg-[var(--surface-2)] px-3 py-2 text-[12px] text-[var(--error-text)] flex items-start gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="rounded-[var(--radius-md)] border border-[var(--success)] bg-[var(--surface-2)] px-3 py-2 text-[12px] text-[var(--success-text)] flex items-start gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{notice}</span>
        </div>
      )}

      {tab === 'servers' && (
        <div className="space-y-3">
          {loading ? (
            <div className="py-6 flex items-center justify-center gap-2 text-[13px] text-[var(--text-muted)]">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Loading...</span>
            </div>
          ) : servers.length === 0 ? (
            <div className="rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface-2)] p-6 text-center text-[13px] text-[var(--text-muted)]">
              {t.mcpEmpty}
            </div>
          ) : (
            servers.map((srv) => {
              const isBusy = busyName === srv.name;
              const isOpen = Boolean(expandedTools[srv.name]);
              return (
                <div
                  key={srv.id}
                  className="rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface-2)] p-3.5 space-y-2.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[13px] font-semibold font-mono text-[var(--text)]">{srv.name}</span>
                        <span className="px-1.5 py-0.5 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--surface)] font-mono text-[10px] text-[var(--text-muted)]">
                          {srv.transport}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded-[var(--radius-sm)] border text-[10px] font-medium ${
                            srv.approved
                              ? 'border-[var(--success)] text-[var(--success-text)]'
                              : 'border-[var(--warning)] text-[var(--warning-text)]'
                          }`}
                        >
                          {srv.approved ? t.mcpApprovedBadge : t.mcpPendingBadge}
                        </span>
                        {srv.oauthConnected && (
                          <span className="px-1.5 py-0.5 rounded-[var(--radius-sm)] border border-[var(--success)] text-[10px] text-[var(--success-text)]">
                            {t.mcpOAuthConnectedBadge}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] font-mono text-[var(--text-muted)] truncate mt-0.5">
                        {srv.url || `${srv.command || ''} ${srv.args.join(' ')}`.trim()}
                      </p>
                      <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                        Status:{' '}
                        <span
                          className={
                            srv.lastStatus === 'available'
                              ? 'text-[var(--success-text)]'
                              : srv.lastStatus === 'error'
                                ? 'text-[var(--error-text)]'
                                : 'text-[var(--text-muted)]'
                          }
                        >
                          {srv.lastStatus === 'available'
                            ? t.mcpStatusAvailable
                            : srv.lastStatus === 'error'
                              ? t.mcpStatusError
                              : t.mcpStatusUntested}
                        </span>
                      </p>
                      {srv.lastError && <p className="text-[11px] text-[var(--error-text)] mt-0.5">{srv.lastError}</p>}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {!srv.approved ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleApprove(srv)}
                          className="min-h-[32px] px-2.5 rounded-[var(--radius-sm)] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[11px] font-medium flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <ShieldCheck className="w-3.5 h-3.5" />
                          <span>{t.mcpApproveAction}</span>
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleCheck(srv)}
                            className="min-h-[32px] px-2.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface)] text-[11px] text-[var(--text)] flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            <RefreshCw className={`w-3 h-3 ${isBusy ? 'animate-spin' : ''}`} />
                            <span>{t.mcpTestAction}</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleRevoke(srv)}
                            className="min-h-[32px] px-2.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface)] text-[11px] text-[var(--warning-text)] flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            <ShieldOff className="w-3 h-3" />
                            <span>{t.mcpRevokeAction}</span>
                          </button>
                        </>
                      )}
                      {srv.transport !== 'stdio' && (
                        <button
                          type="button"
                          onClick={() => {
                            setOauthTargetName(srv.name);
                            setName(srv.name);
                            setTransport(srv.transport);
                            setUrl(srv.url || '');
                            setTab('add');
                          }}
                          className="min-h-[32px] px-2 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface)] text-[11px] text-[var(--text)] flex items-center gap-1 cursor-pointer"
                        >
                          <KeyRound className="w-3 h-3" />
                          <span>OAuth</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleDelete(srv)}
                        aria-label={t.mcpDeleteAction}
                        className="min-h-[32px] px-2 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface)] text-[11px] text-[var(--error-text)] flex items-center cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {srv.discoveredTools.length > 0 && (
                    <div className="pt-1 border-t border-[var(--border)]">
                      <button
                        type="button"
                        onClick={() => setExpandedTools((prev) => ({ ...prev, [srv.name]: !isOpen }))}
                        className="min-h-[32px] text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] flex items-center gap-1 cursor-pointer"
                      >
                        {isOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                        <span>
                          {t.mcpToolsToggle} ({srv.discoveredTools.length})
                        </span>
                      </button>
                      {isOpen && (
                        <ul className="mt-1 space-y-1 text-[11px]">
                          {srv.discoveredTools.map((tool) => (
                            <li
                              key={tool.fullName}
                              className="px-2 py-1 rounded-[var(--radius-sm)] bg-[var(--surface)] border border-[var(--border)]"
                            >
                              <span className="font-mono text-[var(--text)]">{tool.name}</span>
                              {tool.description && (
                                <span className="text-[var(--text-muted)]"> — {tool.description}</span>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {tab === 'add' && (
        <div className="space-y-4 text-[12px]">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <label className="space-y-1">
              <span className="text-[var(--text-muted)]">Name</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="github-mcp"
                className="w-full h-9 px-2.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[var(--text-muted)]">Transport</span>
              <select
                value={transport}
                onChange={(e) => setTransport(e.target.value as McpTransportType)}
                className="w-full h-9 px-2.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)]"
              >
                <option value="streamable-http">streamable-http</option>
                <option value="sse">sse</option>
                <option value="stdio">stdio (sandbox)</option>
              </select>
            </label>
          </div>

          {transport === 'stdio' ? (
            <div className="space-y-2.5">
              <input
                type="text"
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                placeholder="npx"
                className="w-full h-9 px-2.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] font-mono"
              />
              <textarea
                rows={2}
                value={argsText}
                onChange={(e) => setArgsText(e.target.value)}
                placeholder="-y\n@modelcontextprotocol/server-everything"
                className="w-full px-2.5 py-2 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] font-mono"
              />
            </div>
          ) : (
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://api.example.com/mcp"
              className="w-full h-9 px-2.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] font-mono"
            />
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              type="text"
              value={secretKey}
              onChange={(e) => setSecretKey(e.target.value)}
              placeholder={transport === 'stdio' ? 'ENV_KEY' : 'Authorization'}
              className="w-full h-9 px-2.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] font-mono"
            />
            <input
              type="password"
              value={secretValue}
              onChange={(e) => setSecretValue(e.target.value)}
              placeholder={transport === 'stdio' ? 'value (AES-256-GCM)' : 'Bearer ...'}
              className="w-full h-9 px-2.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] font-mono"
            />
          </div>

          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveServer()}
            className="min-h-[32px] px-4 rounded-[var(--radius-sm)] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white font-medium cursor-pointer disabled:opacity-50"
          >
            {t.mcpSaveAction}
          </button>

          {transport !== 'stdio' && (
            <div className="rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface-2)] p-3.5 space-y-2.5">
              <div className="font-semibold text-[var(--text)] flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>{t.mcpOAuthTitle}</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="url"
                  value={oauthAuthUrl}
                  onChange={(e) => setOauthAuthUrl(e.target.value)}
                  placeholder="Authorization URL (https://...)"
                  className="h-9 px-2.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text)] font-mono"
                />
                <input
                  type="url"
                  value={oauthTokenUrl}
                  onChange={(e) => setOauthTokenUrl(e.target.value)}
                  placeholder="Token URL (https://...)"
                  className="h-9 px-2.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text)] font-mono"
                />
                <input
                  type="text"
                  value={oauthClientId}
                  onChange={(e) => setOauthClientId(e.target.value)}
                  placeholder="Client ID"
                  className="h-9 px-2.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text)] font-mono"
                />
                <input
                  type="text"
                  value={oauthScope}
                  onChange={(e) => setOauthScope(e.target.value)}
                  placeholder="Scope (optional)"
                  className="h-9 px-2.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text)] font-mono"
                />
              </div>
              <button
                type="button"
                onClick={() => void handleStartOAuth()}
                className="min-h-[32px] px-3 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text)] font-medium cursor-pointer"
              >
                {t.mcpOAuthStartAction}
              </button>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-2 border-t border-[var(--border)]">
                <input
                  type="text"
                  value={oauthState}
                  onChange={(e) => setOauthState(e.target.value)}
                  placeholder="state"
                  className="h-9 px-2.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text)] font-mono"
                />
                <input
                  type="text"
                  value={oauthCode}
                  onChange={(e) => setOauthCode(e.target.value)}
                  placeholder="code"
                  className="h-9 px-2.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text)] font-mono"
                />
                <input
                  type="password"
                  value={oauthClientSecret}
                  onChange={(e) => setOauthClientSecret(e.target.value)}
                  placeholder="client_secret (opt)"
                  className="h-9 px-2.5 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text)] font-mono"
                />
              </div>
              <button
                type="button"
                onClick={() => void handleExchangeOAuth()}
                className="min-h-[32px] px-3 rounded-[var(--radius-sm)] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white font-medium cursor-pointer"
              >
                {t.mcpOAuthExchangeAction}
              </button>
            </div>
          )}
        </div>
      )}

      {tab === 'import' && (
        <div className="space-y-3 text-[12px]">
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => handleImportFile(e.target.files?.[0])}
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="min-h-[32px] px-3 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] flex items-center gap-1.5 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>.mcp.json</span>
            </button>
          </div>
          <textarea
            rows={7}
            value={importJson}
            onChange={(e) => setImportJson(e.target.value)}
            placeholder={'{\n  "mcpServers": {\n    "docs": { "url": "https://example.com/mcp" }\n  }\n}'}
            className="w-full px-3 py-2 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] font-mono"
          />
          <button
            type="button"
            disabled={importing || !importJson.trim()}
            onClick={() => void handleImportJson()}
            className="min-h-[32px] px-4 rounded-[var(--radius-sm)] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white font-medium cursor-pointer disabled:opacity-50"
          >
            {t.mcpImportAction}
          </button>
          {importIncompats.length > 0 && (
            <div className="rounded-[var(--radius-sm)] border border-[var(--warning)] bg-[var(--surface-2)] p-3 space-y-1">
              <div className="font-medium text-[var(--warning-text)]">{t.pluginIncompatTitle}</div>
              {importIncompats.map((inc, idx) => (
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
      )}
    </ModalShell>
  );
}
