import {
  Loader2,
  Pencil,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatDateTime } from '../i18n';
import { api } from '../lib/api';
import type {
  AdminAuditLogEntry,
  AdminPlatformKeyStatus,
  AdminSettings,
  AdminUserSummary,
  BuiltInProviderId,
  FreeSandboxStatusInfo,
  UserProfile,
} from '../types';
import { HostSandboxBanner } from './HostSandboxBanner';
import { ProviderLogo } from './ModelIdentityBadge';
import { Alert } from './ui';

interface AdminViewProps {
  user: UserProfile;
  freeSandboxStatus?: FreeSandboxStatusInfo | null;
  onPlatformKeysChanged?: () => void;
}

const PROVIDER_LABELS: Record<BuiltInProviderId, string> = {
  coarena: 'CoArena',
  gemini: 'Gemini',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  openrouter: 'OpenRouter',
  groq: 'Groq',
};

const PROVIDER_ORDER: BuiltInProviderId[] = [
  'anthropic',
  'openai',
  'openrouter',
  'groq',
  'gemini',
  'coarena',
];

export function AdminView({ user, freeSandboxStatus, onPlatformKeysChanged }: AdminViewProps) {
  const isId = user.locale === 'id';
  const isIdRef = useRef(isId);
  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  useEffect(() => {
    isIdRef.current = isId;
  }, [isId]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [settings, setSettings] = useState<AdminSettings>({ publicRegistrationEnabled: true });
  const [platformKeys, setPlatformKeys] = useState<AdminPlatformKeyStatus[]>([]);
  const [users, setUsers] = useState<AdminUserSummary[]>([]);
  const [auditLogs, setAuditLogs] = useState<AdminAuditLogEntry[]>([]);

  const [editingProvider, setEditingProvider] = useState<BuiltInProviderId | null>(null);
  const [keyDraft, setKeyDraft] = useState('');
  const [savingKey, setSavingKey] = useState(false);

  const [resetUserId, setResetUserId] = useState<string | null>(null);
  const [resetPasswordDraft, setResetPasswordDraft] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const fetchAdminSnapshot = useCallback(async (seq: number) => {
    try {
      const [overview, usersRes, logsRes] = await Promise.all([
        api.adminGetOverview(),
        api.adminListUsers(),
        api.adminListAuditLogs(100),
      ]);
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setSettings(overview.settings);
      setPlatformKeys(overview.platformKeys);
      setUsers(usersRes.users);
      setAuditLogs(logsRes.logs);
    } catch (err) {
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setError(
        err instanceof Error
          ? err.message
          : isIdRef.current
            ? 'Gagal memuat data admin.'
            : 'Failed to load admin data.'
      );
    } finally {
      if (mountedRef.current && seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  const loadAll = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    await fetchAdminSnapshot(seq);
  }, [fetchAdminSnapshot]);

  useEffect(() => {
    const seq = ++loadSeqRef.current;
    void fetchAdminSnapshot(seq);
  }, [fetchAdminSnapshot]);

  async function handleSavePlatformKey(provider: BuiltInProviderId) {
    if (!keyDraft.trim()) return;
    setSavingKey(true);
    setError(null);
    setNotice(null);
    try {
      await api.adminSetPlatformKey(provider, keyDraft.trim());
      setKeyDraft('');
      setEditingProvider(null);
      setNotice(
        isId
          ? `API key platform ${PROVIDER_LABELS[provider]} tersimpan terenkripsi.`
          : `Platform API key for ${PROVIDER_LABELS[provider]} saved encrypted.`
      );
      await loadAll();
      onPlatformKeysChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save platform key');
    } finally {
      setSavingKey(false);
    }
  }

  async function handleDeletePlatformKey(provider: BuiltInProviderId) {
    const confirmMsg = isId
      ? `Hapus API key database untuk ${PROVIDER_LABELS[provider]}? Sistem akan kembali menggunakan .env jika tersedia.`
      : `Remove database API key for ${PROVIDER_LABELS[provider]}? The platform will fall back to .env if configured.`;
    if (typeof window !== 'undefined' && !window.confirm(confirmMsg)) {
      return;
    }
    setBusyAction(`del-key-${provider}`);
    setError(null);
    setNotice(null);
    try {
      await api.adminDeletePlatformKey(provider);
      setNotice(
        isId
          ? `API key database untuk ${PROVIDER_LABELS[provider]} dihapus.`
          : `Database platform key for ${PROVIDER_LABELS[provider]} removed.`
      );
      await loadAll();
      onPlatformKeysChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove platform key');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleToggleRegistration() {
    setBusyAction('toggle-reg');
    setError(null);
    setNotice(null);
    try {
      const next = !settings.publicRegistrationEnabled;
      const res = await api.adminUpdateSettings(next);
      setSettings(res.settings);
      setNotice(
        isId
          ? next
            ? 'Pendaftaran akun publik dibuka.'
            : 'Pendaftaran akun publik ditutup.'
          : next
            ? 'Public registration opened.'
            : 'Public registration closed.'
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update registration setting');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleToggleUserStatus(target: AdminUserSummary) {
    setBusyAction(`status-${target.id}`);
    setError(null);
    setNotice(null);
    try {
      await api.adminSetUserStatus(target.id, !target.isActive);
      setNotice(
        isId
          ? `Status akun ${target.email} diperbarui.`
          : `Account status for ${target.email} updated.`
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update user status');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleResetPassword(targetUserId: string) {
    if (resetPasswordDraft.length < 8) {
      setError(isId ? 'Kata sandi minimal 8 karakter.' : 'Password must be at least 8 characters.');
      return;
    }
    setBusyAction(`reset-${targetUserId}`);
    setError(null);
    setNotice(null);
    try {
      await api.adminResetUserPassword(targetUserId, resetPasswordDraft);
      setResetUserId(null);
      setResetPasswordDraft('');
      setNotice(
        isId
          ? 'Kata sandi pengguna direset dan semua sesi aktifnya dicabut.'
          : 'User password reset and all active sessions revoked.'
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reset user password');
    } finally {
      setBusyAction(null);
    }
  }

  const orderedPlatformKeys = [...platformKeys].sort(
    (a, b) => PROVIDER_ORDER.indexOf(a.provider) - PROVIDER_ORDER.indexOf(b.provider)
  );

  return (
    <main className="flex-1 w-full overflow-y-auto">
      <div className="mx-auto w-full max-w-[1200px] px-4 sm:px-8 py-6 pb-24 sm:pb-10 space-y-5 carmen-fade-in">
        <HostSandboxBanner freeSandbox={freeSandboxStatus} />

        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-[22px] font-semibold tracking-tight text-[var(--text)]">
              {isId ? 'Panel Admin' : 'Admin Console'}
            </h1>
            <p className="text-[13px] text-[var(--text-muted)] mt-0.5">
              {isId
                ? 'Kelola API key platform terenkripsi, akun pengguna, pendaftaran publik, dan log audit.'
                : 'Manage encrypted platform API keys, user accounts, public registration, and audit logs.'}
            </p>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadAll()}
            className="h-9 px-3.5 rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface)] hover:bg-[var(--surface-2)] text-[13px] font-medium text-[var(--text)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} strokeWidth={1.6} />
            <span>{isId ? 'Muat Ulang' : 'Refresh'}</span>
          </button>
        </div>

        {error && <Alert tone="error">{error}</Alert>}
        {notice && <Alert tone="success">{notice}</Alert>}

        {/* Section 1: Public Registration Toggle */}
        <section className="rounded-[12px] border border-[var(--border)] bg-[var(--surface)] px-5 py-4 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-0.5">
            <h2 className="text-[14.5px] font-semibold text-[var(--text)]">
              {isId ? 'Pendaftaran Publik' : 'Public Registration'}
            </h2>
            <p className="text-[12px] text-[var(--text-muted)]">
              {isId
                ? 'Mengizinkan pengguna baru mendaftar secara mandiri. Saat ditutup, pendaftaran publik ditolak (HTTP 403).'
                : 'Allow new users to register directly. When closed, public sign-up returns HTTP 403.'}
            </p>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              role="switch"
              aria-checked={settings.publicRegistrationEnabled}
              aria-label={isId ? 'Ubah status pendaftaran publik' : 'Toggle public registration'}
              disabled={busyAction === 'toggle-reg'}
              onClick={() => void handleToggleRegistration()}
              className="min-h-[32px] min-w-[44px] flex items-center justify-center cursor-pointer disabled:opacity-50"
            >
              {busyAction === 'toggle-reg' ? (
                <Loader2 className="w-4 h-4 animate-spin text-[var(--text-muted)]" />
              ) : (
                <span
                  className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border transition-colors ${
                    settings.publicRegistrationEnabled
                      ? 'bg-[var(--success)] border-[var(--success)]'
                      : 'bg-[var(--surface-2)] border-[var(--border-strong)]'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 rounded-full bg-white shadow transform transition-transform mt-[3px] ${
                      settings.publicRegistrationEnabled ? 'translate-x-[22px]' : 'translate-x-[3px]'
                    }`}
                  />
                </span>
              )}
            </button>
            <span
              className={`px-2.5 py-0.5 rounded-full border text-[11.5px] font-medium ${
                settings.publicRegistrationEnabled
                  ? 'border-[var(--success)]/40 bg-[var(--success-soft)] text-[var(--success-text)]'
                  : 'border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-muted)]'
              }`}
            >
              {settings.publicRegistrationEnabled
                ? isId
                  ? 'Terbuka'
                  : 'Open'
                : isId
                  ? 'Ditutup'
                  : 'Closed'}
            </span>
          </div>
        </section>

        {/* Section 2: Encrypted Platform API Keys (2x3 grid of 6 providers including CoArena Admin Only) */}
        <section className="rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4">
          <div>
            <h2 className="text-[14.5px] font-semibold text-[var(--text)]">
              {isId ? 'API Key Platform Terenkripsi' : 'Encrypted Platform API Keys'}
            </h2>
            <p className="text-[12px] text-[var(--text-muted)] mt-0.5">
              {isId
                ? 'Prioritas resolusi: BYOK Pengguna > Database > .env.'
                : 'Resolution order: User BYOK > Database > .env.'}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {orderedPlatformKeys.map((item) => {
              const isEditing = editingProvider === item.provider;
              const isCoarena = item.provider === 'coarena';
              const statusLabel =
                item.source === 'db'
                  ? isId
                    ? 'Terkonfigurasi'
                    : 'Database'
                  : item.source === 'env'
                    ? '.env'
                    : isId
                      ? 'Kosong'
                      : 'Empty';
              return (
                <div
                  key={item.provider}
                  className="rounded-[10px] border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--border-strong)] p-3.5 space-y-2.5 flex flex-col justify-between transition-colors"
                >
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <span className="w-6 h-6 flex items-center justify-center shrink-0 mt-0.5">
                        <ProviderLogo provider={item.provider} size={20} />
                      </span>
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[13.5px] font-semibold text-[var(--text)] truncate">
                            {PROVIDER_LABELS[item.provider]}
                          </span>
                          {isCoarena && (
                            <span className="px-1.5 py-0.5 rounded-[4px] border border-[var(--warning)]/40 bg-[var(--warning-soft)] text-[10px] font-semibold text-[var(--warning-text)] shrink-0">
                              Admin Only
                            </span>
                          )}
                          <span
                            className={`px-1.5 py-0.5 rounded-[4px] border text-[10px] font-mono shrink-0 ${
                              item.source === 'db'
                                ? 'border-[var(--success)]/40 bg-[var(--success-soft)] text-[var(--success-text)]'
                                : item.source === 'env'
                                  ? 'border-[var(--info)]/40 bg-[var(--info-soft)] text-[var(--info-text)]'
                                  : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)]'
                            }`}
                          >
                            {statusLabel}
                          </span>
                        </div>
                        <div className="text-[11.5px] font-mono text-[var(--text-muted)] truncate">
                          {item.configured && item.keyLast4
                            ? `••••${item.keyLast4}`
                            : isId
                              ? 'Belum dikonfigurasi'
                              : 'Not configured'}
                        </div>
                      </div>
                    </div>

                    {!isEditing && (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingProvider(item.provider);
                            setKeyDraft('');
                          }}
                          className="min-h-[32px] px-2.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface)] hover:bg-[var(--surface-2)] text-[11.5px] font-medium text-[var(--text)] inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" strokeWidth={1.6} />
                          <span>{isId ? 'Ubah' : 'Edit'}</span>
                        </button>
                        {item.source === 'db' && (
                          <button
                            type="button"
                            disabled={busyAction === `del-key-${item.provider}`}
                            aria-label={`${isId ? 'Hapus' : 'Remove'} ${PROVIDER_LABELS[item.provider]}`}
                            title={isId ? 'Hapus' : 'Remove'}
                            onClick={() => void handleDeletePlatformKey(item.provider)}
                            className="h-8 w-8 rounded-[6px] border border-[var(--error)]/40 bg-[var(--surface)] hover:bg-[var(--error-soft)] text-[var(--error-text)] inline-flex items-center justify-center cursor-pointer disabled:opacity-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" strokeWidth={1.6} />
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {isEditing && (
                    <div className="space-y-2 pt-1">
                      <input
                        type="password"
                        value={keyDraft}
                        onChange={(e) => setKeyDraft(e.target.value)}
                        placeholder={isId ? 'Masukkan API key...' : 'Enter API key...'}
                        aria-label={
                          isId
                            ? `API key platform ${PROVIDER_LABELS[item.provider]}`
                            : `${PROVIDER_LABELS[item.provider]} platform API key`
                        }
                        autoComplete="off"
                        className="w-full h-8 px-2.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface)] text-[12px] font-mono text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                      />
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={savingKey || keyDraft.trim().length < 4}
                          onClick={() => void handleSavePlatformKey(item.provider)}
                          className="min-h-[32px] px-2.5 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[11.5px] font-medium cursor-pointer disabled:opacity-50"
                        >
                          {isId ? 'Simpan' : 'Save'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingProvider(null);
                            setKeyDraft('');
                          }}
                          className="min-h-[32px] px-2.5 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
                        >
                          {isId ? 'Batal' : 'Cancel'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Section 3: User Accounts (NO "+ Tambah Pengguna") */}
        <section className="rounded-[12px] border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
          <div className="px-5 py-4 border-b border-[var(--border)]">
            <h2 className="text-[14.5px] font-semibold text-[var(--text)]">
              {isId ? `Akun Pengguna (${users.length})` : `User Accounts (${users.length})`}
            </h2>
            <p className="text-[12px] text-[var(--text-muted)] mt-0.5">
              {isId ? 'Daftar pengguna terdaftar pada platform Carmen.' : 'Registered user accounts on this instance.'}
            </p>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12px] border-collapse">
              <thead>
                <tr className="border-b border-[var(--border)] bg-[var(--bg)]/60 text-[11px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
                  <th className="py-2.5 px-5 font-semibold">{isId ? 'Nama' : 'Name'}</th>
                  <th className="py-2.5 px-3 font-semibold">Email</th>
                  <th className="py-2.5 px-3 font-semibold">{isId ? 'Peran' : 'Role'}</th>
                  <th className="py-2.5 px-3 font-semibold">Status</th>
                  <th className="py-2.5 px-5 font-semibold text-right">{isId ? 'Aksi' : 'Actions'}</th>
                </tr>
              </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {users.map((u) => {
                    const isSelf = u.id === user.id;
                    const isResetting = resetUserId === u.id;
                    return (
                      <tr key={u.id} className="hover:bg-[var(--surface-2)]/60">
                        <td className="py-2.5 px-5 font-medium text-[var(--text)] whitespace-nowrap">{u.name}</td>
                        <td className="py-2.5 px-3 font-mono text-[11.5px] text-[var(--text-muted)] whitespace-nowrap">
                          {u.email}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span
                            className={`px-2 py-0.5 rounded-[5px] border text-[11px] font-medium capitalize ${
                              u.role === 'admin'
                                ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                                : 'border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)]'
                            }`}
                          >
                            {u.role}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1.5 text-[11.5px] font-medium ${
                              u.isActive ? 'text-[var(--success-text)]' : 'text-[var(--error-text)]'
                            }`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${u.isActive ? 'bg-[var(--success)]' : 'bg-[var(--error)]'}`}
                              aria-hidden="true"
                            />
                            <span>{u.isActive ? (isId ? 'Aktif' : 'Active') : isId ? 'Nonaktif' : 'Disabled'}</span>
                          </span>
                        </td>
                        <td className="py-2.5 px-5 text-right whitespace-nowrap">
                          {isResetting ? (
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              <input
                                type="password"
                                value={resetPasswordDraft}
                                onChange={(e) => setResetPasswordDraft(e.target.value)}
                                placeholder={isId ? 'Sandi baru (min 8)' : 'New password (8+)'}
                                aria-label={isId ? `Kata sandi baru untuk ${u.email}` : `New password for ${u.email}`}
                                className="h-8 w-36 px-2 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] text-[12px] text-[var(--text)]"
                              />
                              <button
                                type="button"
                                disabled={busyAction === `reset-${u.id}`}
                                onClick={() => void handleResetPassword(u.id)}
                                className="min-h-[32px] px-2.5 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[11.5px] font-medium cursor-pointer disabled:opacity-50"
                              >
                                {isId ? 'Simpan' : 'Apply'}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setResetUserId(null);
                                  setResetPasswordDraft('');
                                }}
                                className="min-h-[32px] px-2.5 rounded-[6px] border border-[var(--border)] bg-[var(--surface-2)] text-[11.5px] text-[var(--text-muted)] cursor-pointer"
                              >
                                {isId ? 'Batal' : 'Cancel'}
                              </button>
                            </div>
                          ) : isSelf ? (
                            <span className="text-[11px] text-[var(--text-muted)]">{isId ? 'Akun Anda' : 'You'}</span>
                          ) : (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setResetUserId(u.id);
                                  setResetPasswordDraft('');
                                }}
                                className="min-h-[32px] px-2.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] hover:bg-[var(--surface-2)] text-[11.5px] font-medium text-[var(--text)] cursor-pointer"
                              >
                                {isId ? 'Reset Sandi' : 'Reset Password'}
                              </button>
                              <button
                                type="button"
                                disabled={busyAction === `status-${u.id}`}
                                onClick={() => void handleToggleUserStatus(u)}
                                className={`min-h-[32px] px-2.5 rounded-[6px] border bg-[var(--bg)] text-[11.5px] font-medium cursor-pointer disabled:opacity-50 ${
                                  u.isActive
                                    ? 'border-[var(--border-strong)] text-[var(--text-muted)] hover:border-[var(--error)] hover:text-[var(--error-text)]'
                                    : 'border-[var(--success)]/40 text-[var(--success-text)] hover:bg-[var(--success-soft)]'
                                }`}
                              >
                                {u.isActive
                                  ? isId
                                    ? 'Nonaktifkan'
                                    : 'Disable'
                                  : isId
                                    ? 'Aktifkan'
                                    : 'Activate'}
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
        </section>

        {/* Section 4: Audit Log */}
        <section className="rounded-[12px] border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
          <div className="px-5 py-4 border-b border-[var(--border)]">
            <h2 className="text-[14.5px] font-semibold text-[var(--text)]">
              {isId ? 'Log Audit' : 'Audit Log'}
            </h2>
            <p className="text-[12px] text-[var(--text-muted)] mt-0.5">
              {isId
                ? 'Aktivitas administratif terbaru pada platform Carmen.'
                : 'Recent administrative actions recorded on this instance.'}
            </p>
          </div>

          {auditLogs.length === 0 ? (
            <p className="px-5 py-6 text-[13px] text-[var(--text-muted)]">
              {isId ? 'Belum ada aktivitas administratif tercatat.' : 'No administrative actions recorded yet.'}
            </p>
          ) : (
            <div className="overflow-x-auto max-h-80 overflow-y-auto">
              <table className="w-full text-left text-[12px] border-collapse">
                <thead className="sticky top-0 bg-[var(--surface)] z-10">
                  <tr className="border-b border-[var(--border)] bg-[var(--bg)]/60 text-[11px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
                    <th className="py-2.5 px-5 font-semibold whitespace-nowrap">{isId ? 'Waktu' : 'Time'}</th>
                    <th className="py-2.5 px-3 font-semibold whitespace-nowrap">{isId ? 'Aktor' : 'Actor'}</th>
                    <th className="py-2.5 px-3 font-semibold whitespace-nowrap">{isId ? 'Aksi' : 'Action'}</th>
                    <th className="py-2.5 px-5 font-semibold">{isId ? 'Detail' : 'Details'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {auditLogs.map((entry) => (
                    <tr key={entry.id} className="hover:bg-[var(--surface-2)]/50">
                      <td className="py-2.5 px-5 font-mono text-[11px] text-[var(--text-muted)] whitespace-nowrap">
                        {formatDateTime(entry.createdAt, user.locale)}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11.5px] text-[var(--text)] whitespace-nowrap">
                        {entry.actorEmail}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span className="px-2 py-0.5 rounded-[4px] border border-[var(--border)] bg-[var(--bg)] font-mono text-[10.5px] text-[var(--accent-text)]">
                          {entry.action}
                        </span>
                      </td>
                      <td className="py-2.5 px-5 font-mono text-[11px] text-[var(--text-muted)]">
                        {entry.targetId ? `${entry.targetType}:${entry.targetId}` : entry.targetType}
                        {Object.keys(entry.details).length > 0 ? ` ${JSON.stringify(entry.details)}` : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
