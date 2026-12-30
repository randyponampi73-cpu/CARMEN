import { AlertTriangle, KeyRound, Lock, LogOut, User } from 'lucide-react';
import { useState } from 'react';
import { COPY } from '../../i18n';
import { api } from '../../lib/api';
import type { UserProfile } from '../../types';
import { Alert } from '../ui';

export interface AccountTabProps {
  user: UserProfile;
  deleteConfirm: string;
  onDeleteConfirmChange: (val: string) => void;
  deletePassword: string;
  onDeletePasswordChange: (val: string) => void;
  deletingAccount: boolean;
  onRequestDeleteAccount: () => void;
  onUpdateProfile?: (patch: Partial<UserProfile>) => Promise<void>;
  onLoggedOutAll?: () => void;
}

export function AccountTab({
  user,
  deleteConfirm,
  onDeleteConfirmChange,
  deletePassword,
  onDeletePasswordChange,
  deletingAccount,
  onRequestDeleteAccount,
  onUpdateProfile,
  onLoggedOutAll,
}: AccountTabProps) {
  const locale = user.locale;
  const isId = locale === 'id';
  const t = COPY[locale];

  const [displayName, setDisplayName] = useState(user.name);
  const [savingName, setSavingName] = useState(false);
  const [nameFeedback, setNameFeedback] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);
  const [passwordFeedback, setPasswordFeedback] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);

  const [loggingOutAll, setLoggingOutAll] = useState(false);
  const [logoutAllError, setLogoutAllError] = useState<string | null>(null);

  async function handleSaveName(e: React.FormEvent) {
    e.preventDefault();
    if (!onUpdateProfile || savingName) return;
    const clean = displayName.trim();
    if (!clean) return;
    setSavingName(true);
    setNameFeedback(null);
    try {
      await onUpdateProfile({ name: clean });
      setNameFeedback({
        type: 'success',
        msg: isId ? 'Nama tampilan berhasil diperbarui.' : 'Display name updated.',
      });
    } catch (err) {
      setNameFeedback({
        type: 'error',
        msg: err instanceof Error ? err.message : t.profileUpdateFail,
      });
    } finally {
      setSavingName(false);
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    if (changingPassword) return;
    setPasswordFeedback(null);
    if (newPassword.length < 8) {
      setPasswordFeedback({
        type: 'error',
        msg: isId ? 'Kata sandi baru minimal 8 karakter.' : 'New password must be at least 8 characters.',
      });
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setPasswordFeedback({
        type: 'error',
        msg: isId ? 'Konfirmasi kata sandi baru tidak cocok.' : 'New password confirmation does not match.',
      });
      return;
    }
    setChangingPassword(true);
    try {
      await api.changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      setPasswordFeedback({
        type: 'success',
        msg: isId
          ? 'Kata sandi berhasil diperbarui. Seluruh sesi lain telah dicabut.'
          : 'Password updated. All other active sessions have been revoked.',
      });
    } catch (err) {
      setPasswordFeedback({
        type: 'error',
        msg:
          err instanceof Error
            ? err.message
            : isId
              ? 'Gagal mengganti kata sandi.'
              : 'Failed to change password.',
      });
    } finally {
      setChangingPassword(false);
    }
  }

  async function handleLogoutAll() {
    if (loggingOutAll) return;
    setLoggingOutAll(true);
    setLogoutAllError(null);
    try {
      await api.logoutAll();
      onLoggedOutAll?.();
    } catch (err) {
      setLogoutAllError(
        err instanceof Error
          ? err.message
          : isId
            ? 'Gagal mencabut semua sesi.'
            : 'Failed to sign out all devices.'
      );
    } finally {
      setLoggingOutAll(false);
    }
  }

  return (
    <div className="space-y-5 carmen-fade-in">
      <div>
        <h1 className="text-[22px] font-semibold tracking-tight text-[var(--text)]">
          {isId ? 'Pengaturan Akun' : 'Account Settings'}
        </h1>
        <p className="text-[13px] text-[var(--text-muted)] mt-0.5">
          {isId
            ? 'Kelola informasi profil, keamanan kata sandi, dan akses akun Carmen.'
            : 'Manage profile details, password security, and account access.'}
        </p>
      </div>

      {/* Account Info Card */}
      <section className="rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4">
        <div>
          <h2 className="text-[14px] font-semibold text-[var(--text)] flex items-center gap-2">
            <User className="w-4 h-4 text-[var(--text-muted)] shrink-0" strokeWidth={1.7} />
            <span>{t.accountInfoTitle}</span>
          </h2>
          <p className="text-[12px] text-[var(--text-muted)] mt-0.5">
            {isId ? 'Detail identitas dan alamat email akun Anda.' : 'Your account identity and registered email address.'}
          </p>
        </div>

        <form onSubmit={handleSaveName} className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-5 space-y-1.5">
              <span className="block text-[12px] font-medium text-[var(--text-muted)]">Email</span>
              <div className="h-9 px-3 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] flex items-center justify-between gap-2 text-[13px]">
                <span className="flex items-center gap-2 min-w-0">
                  <Lock className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" strokeWidth={1.6} />
                  <span className="font-mono text-[var(--text-muted)] truncate">{user.email}</span>
                </span>
                <span className="text-[10.5px] text-[var(--text-muted)] shrink-0">
                  {isId ? 'Hanya baca' : 'Read-only'}
                </span>
              </div>
            </div>

            <div className="md:col-span-5 space-y-1.5">
              <label htmlFor="account-display-name" className="block text-[12px] font-medium text-[var(--text-muted)]">
                {t.accountNameLabel}
              </label>
              <input
                id="account-display-name"
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                maxLength={80}
                placeholder={t.accountNameLabel}
                className="h-9 w-full rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)] focus:outline-none"
              />
            </div>

            {onUpdateProfile && (
              <div className="md:col-span-2">
                <button
                  type="submit"
                  disabled={savingName || !displayName.trim() || displayName.trim() === user.name}
                  className="h-9 w-full px-3 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12.5px] font-medium whitespace-nowrap cursor-pointer disabled:opacity-50"
                >
                  {isId ? 'Simpan Nama' : 'Save Name'}
                </button>
              </div>
            )}
          </div>

          {nameFeedback && (
            <Alert tone={nameFeedback.type === 'error' ? 'error' : 'success'}>{nameFeedback.msg}</Alert>
          )}
        </form>
      </section>

      {/* Change Password Card */}
      <section className="rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4">
        <h2 className="text-[14px] font-semibold text-[var(--text)] flex items-center gap-2">
          <KeyRound className="w-4 h-4 text-[var(--text-muted)] shrink-0" strokeWidth={1.7} />
          <span>{isId ? 'Ubah Kata Sandi' : 'Change Password'}</span>
        </h2>

        <div className="rounded-[7px] border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3.5 py-2.5 flex items-center gap-2 text-[12px] text-[var(--accent-text)]">
          <Lock className="w-3.5 h-3.5 shrink-0" strokeWidth={1.7} />
          <span>
            {isId
              ? 'Mengubah sandi akan mencabut sesi & token preview lain.'
              : 'Changing your password rotates your session and revokes all other sessions and preview tokens.'}
          </span>
        </div>

        <form onSubmit={handleChangePassword} className="space-y-3.5">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <label htmlFor="account-current-pw" className="block text-[12px] font-medium text-[var(--text-muted)]">
                {isId ? 'Kata sandi saat ini' : 'Current password'}
              </label>
              <input
                id="account-current-pw"
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="••••••••"
                className="h-9 w-full rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)] focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="account-new-pw" className="block text-[12px] font-medium text-[var(--text-muted)]">
                {isId ? 'Kata sandi baru (min. 8 karakter)' : 'New password (min. 8 chars)'}
              </label>
              <input
                id="account-new-pw"
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="••••••••"
                className="h-9 w-full rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)] focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="account-confirm-pw" className="block text-[12px] font-medium text-[var(--text-muted)]">
                {isId ? 'Konfirmasi kata sandi baru' : 'Confirm new password'}
              </label>
              <input
                id="account-confirm-pw"
                type="password"
                autoComplete="new-password"
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
                placeholder="••••••••"
                className="h-9 w-full rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)] focus:outline-none"
              />
            </div>
          </div>

          {passwordFeedback && (
            <Alert tone={passwordFeedback.type === 'error' ? 'error' : 'success'}>
              {passwordFeedback.msg}
            </Alert>
          )}
          {logoutAllError && <Alert tone="error">{logoutAllError}</Alert>}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <button
              type="button"
              disabled={loggingOutAll}
              onClick={() => void handleLogoutAll()}
              className="h-9 px-3.5 rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-[12.5px] font-medium text-[var(--text)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <LogOut className="w-3.5 h-3.5" strokeWidth={1.6} />
              <span>{isId ? 'Keluar dari Semua Perangkat' : 'Sign Out All Devices'}</span>
            </button>

            <button
              type="submit"
              disabled={!currentPassword || !newPassword || !confirmNewPassword || changingPassword}
              className="h-9 px-4 rounded-[7px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-medium cursor-pointer disabled:opacity-50"
            >
              {isId ? 'Perbarui Sandi' : 'Update Password'}
            </button>
          </div>
        </form>
      </section>

      {/* Danger Zone */}
      <section className="rounded-[12px] border border-[#5E1A2A] bg-[#1A1014] p-5 space-y-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-[var(--error-text)]">
            <AlertTriangle className="w-4 h-4 shrink-0" strokeWidth={1.7} />
            <h2 className="text-[14px] font-semibold">
              {isId ? 'Zona Berbahaya · Hapus Akun' : `Danger Zone · ${t.deleteAccountTitle}`}
            </h2>
          </div>
          <p className="text-[12px] text-[var(--text-muted)] leading-relaxed">{t.deleteAccountDesc}</p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-4 space-y-1.5">
            <label htmlFor="delete-account-confirm" className="block text-[12px] font-medium text-[var(--text-muted)]">
              {isId ? 'Konfirmasi penghapusan' : 'Deletion confirmation'}
            </label>
            <input
              id="delete-account-confirm"
              type="text"
              value={deleteConfirm}
              onChange={(e) => onDeleteConfirmChange(e.target.value)}
              placeholder={isId ? 'Ketik HAPUS' : 'Type DELETE'}
              aria-label={t.deleteAccountAria}
              className="h-9 w-full rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-[13px] font-mono text-[var(--text)] focus:border-[var(--error)] focus:ring-1 focus:ring-[var(--error)] focus:outline-none"
            />
          </div>

          <div className="md:col-span-5 space-y-1.5">
            <label htmlFor="delete-account-pw" className="block text-[12px] font-medium text-[var(--text-muted)]">
              {isId ? 'Kata sandi Anda' : 'Your password'}
            </label>
            <input
              id="delete-account-pw"
              type="password"
              autoComplete="current-password"
              value={deletePassword}
              onChange={(e) => onDeletePasswordChange(e.target.value)}
              placeholder={isId ? 'Masukkan kata sandi untuk mengonfirmasi' : 'Enter password to confirm'}
              aria-label={t.authPasswordLabel}
              className="h-9 w-full rounded-[6px] border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-[13px] text-[var(--text)] focus:border-[var(--error)] focus:ring-1 focus:ring-[var(--error)] focus:outline-none"
            />
          </div>

          <div className="md:col-span-3">
            <button
              type="button"
              disabled={(deleteConfirm !== 'HAPUS' && deleteConfirm !== 'DELETE') || !deletePassword || deletingAccount}
              onClick={onRequestDeleteAccount}
              className="h-9 w-full px-3 rounded-[6px] border border-transparent bg-[var(--error-fill)] hover:bg-[var(--error)] text-white text-[12.5px] font-medium whitespace-nowrap cursor-pointer disabled:opacity-50 transition-colors"
            >
              {isId ? 'Hapus Akun Permanen' : t.deleteAccountButton}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
