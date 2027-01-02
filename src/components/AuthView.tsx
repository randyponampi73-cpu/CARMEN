import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  Database,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  Mail,
  ShieldCheck,
  Sparkles,
  User,
} from 'lucide-react';
import { useId, useState } from 'react';
import {
  getCustomProviderPreset,
  type CustomProviderPresetId,
} from '../../shared/customProviderPresets';
import { COPY, getVisibleProviderCatalogMeta, PROVIDER_KEY_PLACEHOLDERS } from '../i18n';
import { ApiError, api } from '../lib/api';
import { isLoginChallengePayload, solveLoginChallenge } from '../lib/loginChallenge';
import type { Locale, ModelTier, ProviderType, UserProfile } from '../types';
import { CarmenLogo } from './CarmenLogo';
import { CustomSelect } from './CustomSelect';

const LAST_EMAIL_STORAGE_KEY = 'carmen_last_email';

function readRememberedEmail(): string {
  try {
    return localStorage.getItem(LAST_EMAIL_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function saveRememberedEmail(email: string): void {
  try {
    if (email) localStorage.setItem(LAST_EMAIL_STORAGE_KEY, email);
  } catch {
    // Ignore storage access restrictions
  }
}

interface AuthViewProps {
  locale: Locale;
  demoEnabled: boolean;
  emailEnabled: boolean;
  passwordResetEmailEnabled?: boolean;
  needsAdminSetup?: boolean;
  initialNotice?: string | null;
  onToggleLocale: () => void;
  onAuthenticated: (user: UserProfile, showOnboarding: boolean) => void | Promise<void>;
}

function readInitialResetToken(): string {
  try {
    const rawHash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : window.location.hash;
    const hashParams = new URLSearchParams(rawHash);
    const hashToken = (hashParams.get('reset_token') || '').trim();
    const searchParams = new URLSearchParams(window.location.search);
    const searchToken = (searchParams.get('reset_token') || '').trim();
    const token = hashToken || searchToken;
    if (token) {
      hashParams.delete('reset_token');
      searchParams.delete('reset_token');
      const nextSearch = searchParams.toString();
      const nextHash = hashParams.toString();
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${nextHash ? `#${nextHash}` : ''}`;
      window.history.replaceState({}, '', nextUrl);
    }
    return token;
  } catch {
    return '';
  }
}

export function AuthView({
  locale,
  demoEnabled,
  emailEnabled,
  passwordResetEmailEnabled = false,
  needsAdminSetup = false,
  initialNotice,
  onToggleLocale,
  onAuthenticated,
}: AuthViewProps) {
  const t = COPY[locale];
  const [initialToken] = useState<string>(readInitialResetToken);
  const [mode, setMode] = useState<'login' | 'register' | 'magic' | 'forgot'>(
    initialToken && passwordResetEmailEnabled ? 'forgot' : 'login'
  );
  const [email, setEmail] = useState<string>(readRememberedEmail);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [name, setName] = useState('');
  const [magicToken, setMagicToken] = useState('');
  const [magicAwaitingCode, setMagicAwaitingCode] = useState(false);
  const [magicNotice, setMagicNotice] = useState<string | null>(null);
  const [resetToken, setResetToken] = useState(initialToken);
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetStep, setResetStep] = useState<'request' | 'confirm'>(initialToken ? 'confirm' : 'request');
  const [registeredEmailConflict, setRegisteredEmailConflict] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialNotice || null);
  const tabBaseId = useId();

  const availableTabs: Array<{ id: 'login' | 'register' | 'magic'; label: string }> = emailEnabled
    ? [
        { id: 'login', label: t.authTabLogin },
        { id: 'register', label: t.authTabRegister },
        { id: 'magic', label: t.authTabMagic },
      ]
    : [
        { id: 'login', label: t.authTabLogin },
        { id: 'register', label: t.authTabRegister },
      ];

  const effectiveMode: 'login' | 'register' | 'magic' | 'forgot' =
    !emailEnabled && mode === 'magic'
      ? 'login'
      : !passwordResetEmailEnabled && mode === 'forgot'
        ? 'login'
        : mode;

  function switchAuthMode(nextMode: 'login' | 'register' | 'magic' | 'forgot', nextNotice: string | null = null) {
    setMode(nextMode);
    setError(null);
    setRegisteredEmailConflict(false);
    setMagicAwaitingCode(false);
    setMagicToken('');
    setMagicNotice(nextNotice);
    if (nextMode !== 'forgot') {
      setResetStep('request');
      setResetToken('');
      setResetNewPassword('');
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (loading) return;
    const cleanEmail = email.trim().toLowerCase();
    if (cleanEmail !== email) setEmail(cleanEmail);

    setError(null);
    setRegisteredEmailConflict(false);
    setMagicNotice(null);
    setLoading(true);
    try {
      if (effectiveMode === 'login') {
        let res: { user: UserProfile; sessionToken?: string };
        try {
          res = await api.login(cleanEmail, password);
        } catch (loginErr) {
          const challenge =
            loginErr instanceof ApiError &&
            loginErr.code === 'LOGIN_CHALLENGE_REQUIRED' &&
            isLoginChallengePayload(loginErr.data?.challenge)
              ? loginErr.data.challenge
              : null;
          if (!challenge) {
            throw loginErr;
          }
          setMagicNotice(
            locale === 'id'
              ? 'Menyelesaikan verifikasi keamanan...'
              : 'Completing security verification...'
          );
          const solution = await solveLoginChallenge(challenge);
          setMagicNotice(null);
          res = await api.login(cleanEmail, password, {
            challengeToken: challenge.token,
            challengeSolution: solution,
          });
        }
        saveRememberedEmail(res.user.email || cleanEmail);
        await onAuthenticated(res.user, false);
      } else if (effectiveMode === 'register') {
        const res = await api.register(cleanEmail, password, name.trim());
        saveRememberedEmail(res.user.email || cleanEmail);
        await onAuthenticated(res.user, res.isNewUser);
      } else if (effectiveMode === 'forgot') {
        if (resetStep === 'request') {
          const res = await api.forgotPassword(cleanEmail);
          setResetStep('confirm');
          setMagicNotice(res.message);
        } else {
          const cleanToken = resetToken.trim();
          if (!cleanToken) {
            setError(
              locale === 'id'
                ? 'Masukkan token pengaturan ulang kata sandi dari email Anda.'
                : 'Enter the password reset token from your email.'
            );
            return;
          }
          await api.resetPassword(cleanToken, resetNewPassword);
          setPassword('');
          switchAuthMode(
            'login',
            locale === 'id'
              ? 'Kata sandi berhasil diatur ulang. Silakan masuk dengan kata sandi baru Anda.'
              : 'Password has been reset. Please sign in with your new password.'
          );
        }
      } else if (magicAwaitingCode) {
        const cleanToken = magicToken.trim();
        if (!cleanToken) {
          setError(
            locale === 'id'
              ? 'Masukkan token tautan masuk yang dikirim ke email Anda.'
              : 'Enter the sign-in token sent to your email.'
          );
          return;
        }
        const res = await api.verifyMagicLink(cleanToken);
        saveRememberedEmail(res.user.email || cleanEmail);
        await onAuthenticated(res.user, res.isNewUser);
      } else {
        const res = await api.magicLink(cleanEmail);
        setMagicAwaitingCode(true);
        setMagicNotice(res.message);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : t.authErrorFallback;
      const isConflict =
        effectiveMode === 'register' &&
        ((err instanceof ApiError && (err.status === 409 || err.code === 'EMAIL_EXISTS')) ||
          /sudah terdaftar|already registered/i.test(msg));
      if (isConflict) {
        setRegisteredEmailConflict(true);
      }
      setError(msg);
    } finally {
      setLoading(false);
    }
  }

  async function handleDemoLogin() {
    if (loading || !demoEnabled) return;
    setError(null);
    setRegisteredEmailConflict(false);
    setLoading(true);
    try {
      const res = await api.loginDemo();
      await onAuthenticated(res.user, false);
    } catch (err) {
      setError(err instanceof Error ? err.message : t.authDemoErrorFallback);
    } finally {
      setLoading(false);
    }
  }

  function handleTabKeyDown(e: React.KeyboardEvent, idx: number) {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const delta = e.key === 'ArrowRight' ? 1 : -1;
      const next = availableTabs[(idx + delta + availableTabs.length) % availableTabs.length];
      switchAuthMode(next.id);
      document.getElementById(`${tabBaseId}-tab-${next.id}`)?.focus();
    }
  }

  async function handleSetupAdminSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (loading) return;
    const cleanEmail = email.trim().toLowerCase();
    if (cleanEmail !== email) setEmail(cleanEmail);
    setError(null);
    if (password !== confirmPassword) {
      setError(t.setupAdminPasswordMismatch);
      return;
    }
    setLoading(true);
    try {
      const res = await api.setupAdmin({
        email: cleanEmail,
        password,
        name: name.trim() || 'Admin',
      });
      saveRememberedEmail(res.user.email || cleanEmail);
      await onAuthenticated(res.user, false);
    } catch (err) {
      setError(err instanceof Error ? err.message : t.authDemoErrorFallback);
    } finally {
      setLoading(false);
    }
  }

  if (needsAdminSetup) {
    return (
      <div className="min-h-dvh w-full carmen-canvas-bg text-[var(--text)] flex flex-col pt-safe pb-safe">
        <header className="w-full border-b border-[var(--border)] bg-[var(--bg)] shrink-0">
          <div className="h-14 max-w-[1280px] mx-auto px-4 sm:px-6 flex items-center justify-between gap-3">
            <div className="flex items-center">
              <CarmenLogo size="md" />
            </div>
            <button
              type="button"
              onClick={onToggleLocale}
              aria-label={t.switchLangLabel}
              className="h-9 sm:h-8 px-2.5 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)] text-[12px] font-mono font-medium text-[var(--text)] flex items-center gap-1.5 cursor-pointer"
            >
              <Globe className="w-3.5 h-3.5 text-[var(--text-muted)]" strokeWidth={1.6} />
              <span>{locale.toUpperCase()}</span>
            </button>
          </div>
        </header>

        <main className="flex-1 flex flex-col items-center justify-center px-4 sm:px-6 py-10 sm:py-12">
          <div className="w-full max-w-[420px] rounded-[14px] border border-[var(--border-strong)] bg-[var(--surface)] carmen-card-hairline p-6 sm:p-7 shadow-[var(--shadow-float)]">
            <div className="text-center mb-5">
              <h1 className="text-[22px] font-semibold tracking-tight leading-tight text-[var(--text)] mb-1.5">
                {t.setupAdminTitle}
              </h1>
              <p className="text-[13px] text-[var(--text-muted)]">{t.setupAdminSubtitle}</p>
            </div>
            {error && (
              <div
                role="alert"
                className="mb-4 flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--error)] bg-[var(--error-soft)] px-3 py-2.5 text-[13px] text-[var(--error-text)]"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.6} />
                <span>{error}</span>
              </div>
            )}
            <form onSubmit={(e) => void handleSetupAdminSubmit(e)} className="space-y-3.5">
              <div>
                <label htmlFor="setup-admin-name" className="block text-[12px] font-medium text-[var(--text-muted)] mb-1">
                  {t.authNameLabel}
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" strokeWidth={1.6} />
                  <input
                    id="setup-admin-name"
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Admin"
                    className="w-full h-10 pl-9 pr-3 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg)] text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)] focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="setup-admin-email" className="block text-[12px] font-medium text-[var(--text-muted)] mb-1">
                  {t.authEmailLabel}
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" strokeWidth={1.6} />
                  <input
                    id="setup-admin-email"
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="admin@example.com"
                    className="w-full h-10 pl-9 pr-3 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg)] text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)] focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="setup-admin-password" className="block text-[12px] font-medium text-[var(--text-muted)] mb-1">
                  {t.authPasswordLabel}
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" strokeWidth={1.6} />
                  <input
                    id="setup-admin-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={10}
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full h-10 pl-9 pr-10 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg)] text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)] focus:outline-none"
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? t.authHidePassword : t.authShowPassword}
                    onClick={() => setShowPassword((v) => !v)}
                    className="h-8 w-8 absolute right-1 top-1/2 -translate-y-1/2 rounded-[var(--radius-xs)] text-[var(--text-muted)] hover:text-[var(--text)] flex items-center justify-center cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" strokeWidth={1.6} /> : <Eye className="w-4 h-4" strokeWidth={1.6} />}
                  </button>
                </div>
              </div>
              <div>
                <label htmlFor="setup-admin-confirm" className="block text-[12px] font-medium text-[var(--text-muted)] mb-1">
                  {t.setupAdminConfirmPassword}
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" strokeWidth={1.6} />
                  <input
                    id="setup-admin-confirm"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={10}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className="w-full h-10 pl-9 pr-3 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg)] text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)] focus:outline-none"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={loading}
                className="w-full h-10 mt-1 rounded-[var(--radius-sm)] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {loading && <Loader2 className="w-4 h-4 animate-spin" strokeWidth={1.8} />}
                <span>{t.setupAdminButton}</span>
                {!loading && <ArrowRight className="w-4 h-4" strokeWidth={1.8} />}
              </button>
            </form>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-dvh w-full carmen-canvas-bg text-[var(--text)] flex flex-col pt-safe pb-safe">
      {/* Top header with brand mark & language switch */}
      <header className="w-full border-b border-[var(--border)] bg-[var(--bg)] shrink-0">
        <div className="h-14 max-w-[1280px] mx-auto px-4 sm:px-6 flex items-center justify-between gap-3">
          <div className="flex items-center">
            <CarmenLogo size="md" />
          </div>
          <button
            type="button"
            onClick={onToggleLocale}
            aria-label={t.switchLangLabel}
            className="h-9 sm:h-8 px-2.5 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)] text-[12px] font-mono font-medium text-[var(--text)] flex items-center gap-1.5 cursor-pointer"
          >
            <Globe className="w-3.5 h-3.5 text-[var(--text-muted)]" strokeWidth={1.6} />
            <span>{locale.toUpperCase()}</span>
          </button>
        </div>
      </header>

      <main className="flex-1 flex flex-col items-center justify-center px-4 sm:px-6 py-10 sm:py-12">
        {/* Single Centered Solid Obsidian Auth Card */}
        <div className="w-full max-w-[420px] rounded-[14px] border border-[var(--border-strong)] bg-[var(--surface)] carmen-card-hairline p-6 sm:p-7 shadow-[var(--shadow-float)]">
          <div className="text-center mb-5">
            <h1 className="text-[22px] font-semibold tracking-tight leading-tight text-[var(--text)] mb-1.5">
              {effectiveMode === 'login'
                ? t.authLoginTitle
                : effectiveMode === 'register'
                  ? t.authRegisterTitle
                  : effectiveMode === 'forgot'
                    ? locale === 'id'
                      ? 'Atur Ulang Kata Sandi'
                      : 'Reset Password'
                    : t.authMagicTitle}
            </h1>
            <p className="text-[13px] text-[var(--text-muted)]">
              {effectiveMode === 'forgot'
                ? locale === 'id'
                  ? 'Masukkan email akun Anda untuk menerima token reset sekali pakai.'
                  : 'Enter your account email to receive a one-time password reset token.'
                : t.authSubtitle}
            </p>
          </div>

          {effectiveMode !== 'forgot' && (
            <div
              role="tablist"
              aria-label={t.authModeTabsAria}
              className={`grid ${emailEnabled ? 'grid-cols-3' : 'grid-cols-2'} gap-1 p-1 rounded-[8px] bg-[var(--bg)] border border-[var(--border)] mb-5`}
            >
              {availableTabs.map((item, idx) => (
                <button
                  key={item.id}
                  id={`${tabBaseId}-tab-${item.id}`}
                  role="tab"
                  type="button"
                  aria-selected={effectiveMode === item.id}
                  aria-controls={`${tabBaseId}-panel`}
                  tabIndex={effectiveMode === item.id ? 0 : -1}
                  onClick={() => switchAuthMode(item.id)}
                  onKeyDown={(e) => handleTabKeyDown(e, idx)}
                  className={`h-9 sm:h-8 rounded-[var(--radius-sm)] text-[12.5px] font-medium cursor-pointer border ${
                    effectiveMode === item.id
                      ? 'bg-[var(--surface-2)] text-[var(--text)] border-[var(--border-strong)]'
                      : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text)]'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}

          <div
            id={`${tabBaseId}-panel`}
            role={effectiveMode === 'forgot' ? undefined : 'tabpanel'}
            aria-labelledby={effectiveMode === 'forgot' ? undefined : `${tabBaseId}-tab-${effectiveMode}`}
          >
            {error && (
              <div
                role="alert"
                className="mb-4 flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--error)] bg-[var(--error-soft)] px-3 py-2.5 text-[13px] text-[var(--error-text)]"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.6} />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div>{error}</div>
                  {registeredEmailConflict && (
                    <button
                      type="button"
                      onClick={() => {
                        switchAuthMode('login', t.authRegisteredLoginHint);
                        requestAnimationFrame(() => {
                          document.getElementById('auth-password')?.focus();
                        });
                      }}
                      className="inline-flex items-center text-[12px] font-semibold underline text-[var(--text)] hover:text-[var(--accent-text)] cursor-pointer"
                    >
                      {t.authSwitchToLoginWithEmail}
                    </button>
                  )}
                </div>
              </div>
            )}

            {magicNotice && (
              <div
                role="status"
                className="mb-4 flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--success)] bg-[var(--success-soft)] px-3 py-2.5 text-[13px] text-[var(--success-text)]"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.6} />
                <span>{magicNotice}</span>
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-3.5">
              {effectiveMode === 'register' && (
                <div>
                  <label
                    htmlFor="auth-name"
                    className="block text-[11px] font-semibold tracking-[0.06em] uppercase text-[var(--text-muted)] mb-1.5"
                  >
                    {t.authNameLabel}
                  </label>
                  <div className="relative">
                    <User
                      className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                      strokeWidth={1.6}
                      aria-hidden="true"
                    />
                    <input
                      id="auth-name"
                      name="name"
                      type="text"
                      autoComplete="name"
                      enterKeyHint="next"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder={t.authNamePlaceholder}
                      className="w-full h-11 sm:h-10 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg)] pl-9 pr-3 text-[16px] sm:text-[13px] text-[var(--text)] placeholder:text-[var(--text-muted)]/60 focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/40 focus:outline-none"
                    />
                  </div>
                </div>
              )}

              {(effectiveMode !== 'forgot' || resetStep === 'request') && (
                <div>
                  <label
                    htmlFor="auth-email"
                    className="block text-[11px] font-semibold tracking-[0.06em] uppercase text-[var(--text-muted)] mb-1.5"
                  >
                    {t.authEmailLabel}
                  </label>
                  <div className="relative">
                    <Mail
                      className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                      strokeWidth={1.6}
                      aria-hidden="true"
                    />
                    <input
                      id="auth-email"
                      name="email"
                      type="email"
                      required
                      autoComplete="username"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      enterKeyHint={effectiveMode === 'magic' || effectiveMode === 'forgot' ? 'done' : 'next'}
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        if (registeredEmailConflict) setRegisteredEmailConflict(false);
                      }}
                      placeholder={t.authEmailPlaceholder}
                      className="w-full h-11 sm:h-10 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg)] pl-9 pr-3 text-[16px] sm:text-[13px] text-[var(--text)] placeholder:text-[var(--text-muted)]/60 focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/40 focus:outline-none"
                    />
                  </div>
                </div>
              )}

              {effectiveMode === 'forgot' && resetStep === 'confirm' && (
                <>
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label
                        htmlFor="auth-reset-token"
                        className="block text-[11px] font-semibold tracking-[0.06em] uppercase text-[var(--text-muted)]"
                      >
                        {locale === 'id' ? 'Token Reset Kata Sandi' : 'Password Reset Token'}
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setResetStep('request');
                          setResetToken('');
                          setMagicNotice(null);
                          setError(null);
                        }}
                        className="text-[11px] text-[var(--accent-text)] hover:underline cursor-pointer"
                      >
                        {locale === 'id' ? 'Kirim ulang token' : 'Request new token'}
                      </button>
                    </div>
                    <input
                      id="auth-reset-token"
                      type="text"
                      required
                      autoComplete="one-time-code"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      enterKeyHint="next"
                      value={resetToken}
                      onChange={(e) => setResetToken(e.target.value)}
                      placeholder={locale === 'id' ? 'Tempel token dari email' : 'Paste token from email'}
                      className="w-full h-11 sm:h-10 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-[16px] sm:text-[13px] font-mono text-[var(--text)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/40 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="auth-reset-password"
                      className="block text-[11px] font-semibold tracking-[0.06em] uppercase text-[var(--text-muted)] mb-1.5"
                    >
                      {locale === 'id' ? 'Kata Sandi Baru (min. 8 karakter)' : 'New Password (min. 8 characters)'}
                    </label>
                    <div className="relative">
                      <Lock
                        className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                        strokeWidth={1.6}
                        aria-hidden="true"
                      />
                      <input
                        id="auth-reset-password"
                        type="password"
                        required
                        minLength={8}
                        maxLength={256}
                        autoComplete="new-password"
                        enterKeyHint="done"
                        value={resetNewPassword}
                        onChange={(e) => setResetNewPassword(e.target.value)}
                        placeholder="••••••••"
                        className="w-full h-11 sm:h-10 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg)] pl-9 pr-3 text-[16px] sm:text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/40 focus:outline-none"
                      />
                    </div>
                  </div>
                </>
              )}

              {effectiveMode === 'magic' && magicAwaitingCode && (
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label
                      htmlFor="auth-magic-token"
                      className="block text-[11px] font-semibold tracking-[0.06em] uppercase text-[var(--text-muted)]"
                    >
                      {t.authMagicTokenLabel}
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setMagicAwaitingCode(false);
                        setMagicToken('');
                        setMagicNotice(null);
                        setError(null);
                      }}
                      className="text-[11px] text-[var(--accent-text)] hover:underline cursor-pointer"
                    >
                      {locale === 'id' ? 'Ganti email / kirim ulang' : 'Change email / resend'}
                    </button>
                  </div>
                  <input
                    id="auth-magic-token"
                    type="text"
                    required
                    autoComplete="one-time-code"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    enterKeyHint="done"
                    value={magicToken}
                    onChange={(e) => setMagicToken(e.target.value)}
                    placeholder={t.authMagicTokenPlaceholder}
                    className="w-full h-11 sm:h-10 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-[16px] sm:text-[13px] font-mono text-[var(--text)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/40 focus:outline-none"
                  />
                </div>
              )}

              {effectiveMode !== 'magic' && effectiveMode !== 'forgot' && (
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label
                      htmlFor="auth-password"
                      className="block text-[11px] font-semibold tracking-[0.06em] uppercase text-[var(--text-muted)]"
                    >
                      {t.authPasswordLabel}
                    </label>
                    {effectiveMode === 'login' && passwordResetEmailEnabled && (
                      <button
                        type="button"
                        onClick={() => switchAuthMode('forgot')}
                        className="text-[11.5px] font-medium text-[var(--accent-text)] hover:underline cursor-pointer"
                      >
                        {locale === 'id' ? 'Lupa kata sandi?' : 'Forgot password?'}
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <Lock
                      className="w-4 h-4 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                      strokeWidth={1.6}
                      aria-hidden="true"
                    />
                    <input
                      id="auth-password"
                      name="password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={effectiveMode === 'register' ? 8 : 1}
                      maxLength={256}
                      autoComplete={effectiveMode === 'register' ? 'new-password' : 'current-password'}
                      enterKeyHint="done"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••"
                      className="w-full h-11 sm:h-10 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg)] pl-9 pr-10 text-[16px] sm:text-[13px] text-[var(--text)] placeholder:text-[var(--text-muted)]/60 focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/40 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? t.authHidePassword : t.authShowPassword}
                      aria-pressed={showPassword}
                      className="absolute right-1 top-1/2 -translate-y-1/2 h-8 w-8 rounded-[var(--radius-sm)] text-[var(--text-muted)] hover:text-[var(--text)] flex items-center justify-center cursor-pointer"
                    >
                      {showPassword ? (
                        <EyeOff className="w-4 h-4" strokeWidth={1.6} />
                      ) : (
                        <Eye className="w-4 h-4" strokeWidth={1.6} />
                      )}
                    </button>
                  </div>
                  {effectiveMode === 'login' && !passwordResetEmailEnabled && (
                    <p className="mt-1.5 text-[11.5px] text-[var(--text-muted)]">
                      {locale === 'id'
                        ? 'Lupa kata sandi? Hubungi administrator untuk mengatur ulang kata sandi akun Anda.'
                        : 'Forgot your password? Contact your administrator to reset your account password.'}
                    </p>
                  )}
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full h-11 sm:h-10 rounded-[8px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13.5px] font-semibold flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer mt-2"
              >
                {loading && <Loader2 className="w-4 h-4 animate-spin" strokeWidth={1.8} />}
                <span>
                  {effectiveMode === 'login'
                    ? t.authSubmitLogin
                    : effectiveMode === 'register'
                      ? t.authSubmitRegister
                      : effectiveMode === 'forgot'
                        ? resetStep === 'request'
                          ? locale === 'id'
                            ? 'Kirim Token Reset'
                            : 'Send Reset Token'
                          : locale === 'id'
                            ? 'Simpan Kata Sandi Baru'
                            : 'Save New Password'
                        : magicAwaitingCode
                          ? t.authVerifyToken
                          : t.authSendMagicLink}
                </span>
                {!loading && <ArrowRight className="w-4 h-4" strokeWidth={1.8} aria-hidden="true" />}
              </button>
            </form>

            {effectiveMode === 'forgot' ? (
              <div className="mt-4 text-center text-[12.5px] text-[var(--text-muted)]">
                <button
                  type="button"
                  onClick={() => switchAuthMode('login')}
                  className="font-semibold text-[var(--text)] hover:text-[var(--accent-text)] underline cursor-pointer"
                >
                  {locale === 'id' ? 'Kembali ke halaman Masuk' : 'Back to Sign In'}
                </button>
              </div>
            ) : effectiveMode !== 'magic' ? (
              <div className="mt-4 text-center text-[12.5px] text-[var(--text-muted)]">
                <span>{effectiveMode === 'register' ? t.authPromptHaveAccount : t.authPromptNeedAccount} </span>
                <button
                  type="button"
                  onClick={() => switchAuthMode(effectiveMode === 'register' ? 'login' : 'register')}
                  className="font-semibold text-[var(--accent-text)] hover:underline cursor-pointer"
                >
                  {effectiveMode === 'register' ? t.authTabLogin : t.authTabRegister}
                </button>
              </div>
            ) : null}

            {demoEnabled && (
              <div className="mt-5 pt-4 border-t border-[var(--border)]">
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void handleDemoLogin()}
                  className="w-full h-10 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface-2)] hover:border-[var(--text-muted)] text-[13px] font-medium text-[var(--text)] disabled:opacity-50 cursor-pointer"
                >
                  {t.authDemoButton}
                </button>
                <p className="mt-2 text-[12px] text-[var(--text-muted)] text-center">{t.authDemoDesc}</p>
              </div>
            )}
          </div>
        </div>

        {/* 4 Identical Trust Pills beneath centered card */}
        <ul
          aria-label={locale === 'id' ? 'Jaminan platform Carmen' : 'Carmen platform guarantees'}
          className="mt-6 flex flex-wrap items-center justify-center gap-2 max-w-[760px]"
        >
          <li className="inline-flex items-center gap-1.5 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--text-muted)]">
            <Database className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" strokeWidth={1.6} aria-hidden="true" />
            <span>{locale === 'id' ? 'PostgreSQL 16 Terisolasi' : 'Isolated PostgreSQL 16'}</span>
          </li>
          <li className="inline-flex items-center gap-1.5 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--text-muted)]">
            <ShieldCheck className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" strokeWidth={1.6} aria-hidden="true" />
            <span>OS Sandbox</span>
          </li>
          <li className="inline-flex items-center gap-1.5 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--text-muted)]">
            <KeyRound className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" strokeWidth={1.6} aria-hidden="true" />
            <span>BYOK AES-256-GCM</span>
          </li>
          <li className="inline-flex items-center gap-1.5 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--text-muted)]">
            <Sparkles className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" strokeWidth={1.6} aria-hidden="true" />
            <span>12+ Provider &amp; Ollama</span>
          </li>
        </ul>
      </main>
    </div>
  );
}

interface OnboardingProviderTile {
  optionId: string;
  provider: ProviderType;
  presetId?: CustomProviderPresetId;
  name: string;
  category: 'cloud' | 'aggregator' | 'local' | 'custom';
  logo: string;
  monochrome: boolean;
}

const ONBOARDING_PROVIDERS: readonly OnboardingProviderTile[] = [
  {
    optionId: 'gemini',
    provider: 'gemini',
    name: 'Google Gemini',
    category: 'cloud',
    logo: '/logos/gemini-color.svg',
    monochrome: false,
  },
  {
    optionId: 'anthropic',
    provider: 'anthropic',
    name: 'Anthropic',
    category: 'cloud',
    logo: '/logos/anthropic.svg',
    monochrome: true,
  },
  {
    optionId: 'openai',
    provider: 'openai',
    name: 'OpenAI',
    category: 'cloud',
    logo: '/logos/openai.svg',
    monochrome: true,
  },
  {
    optionId: 'openrouter',
    provider: 'openrouter',
    name: 'OpenRouter',
    category: 'aggregator',
    logo: '/logos/openrouter.svg',
    monochrome: true,
  },
  {
    optionId: 'groq',
    provider: 'groq',
    name: 'Groq',
    category: 'cloud',
    logo: '/logos/groq.svg',
    monochrome: true,
  },
  {
    optionId: 'preset:huggingface',
    provider: 'custom',
    presetId: 'huggingface',
    name: 'Hugging Face',
    category: 'cloud',
    logo: '/logos/huggingface-color.svg',
    monochrome: false,
  },
  {
    optionId: 'preset:deepseek',
    provider: 'custom',
    presetId: 'deepseek',
    name: 'DeepSeek',
    category: 'cloud',
    logo: '/logos/deepseek-color.svg',
    monochrome: false,
  },
  {
    optionId: 'preset:mistral',
    provider: 'custom',
    presetId: 'mistral',
    name: 'Mistral AI',
    category: 'cloud',
    logo: '/logos/mistral-color.svg',
    monochrome: false,
  },
  {
    optionId: 'preset:xai',
    provider: 'custom',
    presetId: 'xai',
    name: 'xAI (Grok)',
    category: 'cloud',
    logo: '/logos/xai.svg',
    monochrome: true,
  },
  {
    optionId: 'ollama',
    provider: 'ollama',
    name: 'Ollama (Lokal)',
    category: 'local',
    logo: '/logos/ollama.svg',
    monochrome: true,
  },
  {
    optionId: 'lmstudio',
    provider: 'lmstudio',
    name: 'LM Studio (Lokal)',
    category: 'local',
    logo: '/logos/lmstudio.svg',
    monochrome: true,
  },
  {
    optionId: 'custom',
    provider: 'custom',
    name: 'Custom API',
    category: 'custom',
    logo: '/logos/custom.svg',
    monochrome: true,
  },
] as const;

interface OnboardingConnectProps {
  locale: Locale;
  isAdmin?: boolean;
  onComplete: () => Promise<void> | void;
  onSkip: () => void;
  onLogout: () => Promise<void> | void;
}

export function OnboardingConnectView({
  locale,
  onComplete,
  onSkip,
  onLogout,
}: OnboardingConnectProps) {
  const t = COPY[locale];
  const visibleCatalog = getVisibleProviderCatalogMeta(false);
  const [selectedOptionId, setSelectedOptionId] = useState<string>('gemini');
  const [customLabel, setCustomLabel] = useState('Custom Provider');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [baseUrl, setBaseUrl] = useState('');
  const [customModels, setCustomModels] = useState('');
  const [tierDeclared, setTierDeclared] = useState<ModelTier>('unknown');
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  const activeTile =
    ONBOARDING_PROVIDERS.find((item) => item.optionId === selectedOptionId) ?? ONBOARDING_PROVIDERS[0]!;
  const activePreset = activeTile.presetId ? getCustomProviderPreset(activeTile.presetId) : null;
  const nativeMeta = visibleCatalog.find((p) => p.id === activeTile.provider) ?? null;

  const isLocal = activeTile.provider === 'ollama' || activeTile.provider === 'lmstudio';
  const isCustomRaw = activeTile.optionId === 'custom';
  const effectiveApiKey = isLocal && !apiKey.trim() ? `${activeTile.provider}-local` : apiKey;
  const keyUrl = activePreset?.keyUrl ?? (isCustomRaw ? '' : nativeMeta?.keyUrl ?? '');
  const keyPlaceholder = activePreset?.keyPlaceholder ?? PROVIDER_KEY_PLACEHOLDERS[activeTile.provider];
  const configNote = activePreset
    ? locale === 'id'
      ? activePreset.noteId
      : activePreset.noteEn
    : nativeMeta
      ? locale === 'id'
        ? nativeMeta.noteId
        : nativeMeta.noteEn
      : '';
  const showsTierSelect = activePreset ? true : Boolean(nativeMeta?.supportsAccountTier);

  function categoryLabel(cat: OnboardingProviderTile['category']): string {
    if (cat === 'aggregator') return t.onboardingCategoryAggregator;
    if (cat === 'local') return t.onboardingCategoryLocal;
    if (cat === 'custom') return t.onboardingCategoryCustom;
    return t.onboardingCategoryCloud;
  }

  function handleSelectTile(tile: OnboardingProviderTile) {
    setSelectedOptionId(tile.optionId);
    setTestResult(null);
    if (tile.presetId) {
      const preset = getCustomProviderPreset(tile.presetId);
      setCustomLabel(preset.name);
      setBaseUrl(preset.baseUrl);
      setCustomModels(preset.models.join(', '));
      setTierDeclared(preset.tier);
    } else if (tile.optionId === 'custom') {
      setCustomLabel('Custom Provider');
      setBaseUrl('');
      setCustomModels('');
      setTierDeclared('unknown');
    } else if (tile.provider === 'ollama') {
      setBaseUrl('http://localhost:11434');
      setCustomModels('');
      setTierDeclared('free');
    } else if (tile.provider === 'lmstudio') {
      setBaseUrl('http://localhost:1234');
      setCustomModels('');
      setTierDeclared('free');
    } else {
      setBaseUrl('');
      setCustomModels('');
      setTierDeclared('unknown');
    }
  }

  function buildPayload() {
    if (activePreset) {
      return {
        provider: 'custom' as const,
        label: activePreset.name,
        apiKey: effectiveApiKey,
        tierDeclared,
        baseUrl: activePreset.baseUrl,
        authHeader: activePreset.authHeader,
        chatPath: activePreset.chatPath,
        customModels: [...activePreset.models],
        supportsTools: activePreset.supportsTools,
        supportsVision: activePreset.supportsVision,
      };
    }
    return {
      provider: activeTile.provider,
      label: isCustomRaw ? customLabel.trim() || 'Custom Provider' : activeTile.name,
      apiKey: effectiveApiKey,
      tierDeclared,
      baseUrl: isCustomRaw || isLocal ? baseUrl.trim() || undefined : undefined,
      customModels: isCustomRaw
        ? customModels
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined,
    };
  }

  async function handleTest() {
    if (testing || saving) return;
    setTesting(true);
    setTestResult(null);
    try {
      const payload = buildPayload();
      const res = await api.testEphemeralKey({
        provider: payload.provider,
        label: payload.label,
        apiKey: payload.apiKey,
        tierDeclared: payload.tierDeclared,
        baseUrl: payload.baseUrl,
        authHeader: payload.authHeader,
        chatPath: payload.chatPath,
        customModels: payload.customModels,
      });
      setTestResult({ ok: res.ok, message: res.message });
    } catch (err) {
      setTestResult({ ok: false, message: err instanceof Error ? err.message : t.onboardingTestFail });
    } finally {
      setTesting(false);
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setTestResult(null);
    try {
      await api.addKey(buildPayload());
      await onComplete();
    } catch (err) {
      setTestResult({ ok: false, message: err instanceof Error ? err.message : t.onboardingSaveFail });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="min-h-dvh w-full carmen-canvas-bg text-[var(--text)] flex flex-col pt-safe pb-safe">
      {/* Uniform onboarding top bar */}
      <header className="h-14 border-b border-[var(--border)] bg-[var(--bg)] shrink-0">
        <div className="h-full max-w-[1280px] mx-auto px-4 sm:px-6 flex items-center justify-between gap-3">
          <div className="flex items-center">
            <CarmenLogo size="sm" />
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onSkip}
              className="h-9 sm:h-8 px-3 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)] text-[12.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text)] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <span>{t.onboardingSkip}</span>
              <ArrowRight className="w-3.5 h-3.5" strokeWidth={1.7} />
            </button>
            <button
              type="button"
              onClick={() => void onLogout()}
              aria-label={t.logout}
              className="h-9 sm:h-8 px-2 rounded-[var(--radius-sm)] text-[12.5px] text-[var(--text-muted)] hover:text-[var(--text)] inline-flex items-center gap-1 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" strokeWidth={1.6} />
              <span className="hidden sm:inline">{t.logout}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 w-full max-w-[920px] mx-auto px-4 sm:px-6 py-8 sm:py-10">
        <div className="text-center mb-7 space-y-2.5">
          <span className="inline-flex items-center rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-1 text-[11px] font-mono font-semibold tracking-wider text-[var(--accent-text)]">
            {t.onboardingStepBadge}
          </span>
          <h1 className="text-[24px] sm:text-[28px] font-semibold tracking-tight text-[var(--text)]">
            {t.onboardingTitle}
          </h1>
          <p className="text-[13.5px] text-[var(--text-muted)] max-w-[60ch] mx-auto">{t.onboardingSubtitle}</p>
        </div>

        {/* 4x3 Grid of 12 real AI providers (zero CoArena) */}
        <div
          role="radiogroup"
          aria-label={t.onboardingProviderLabel}
          className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 mb-6"
        >
          {ONBOARDING_PROVIDERS.map((tile) => {
            const active = tile.optionId === activeTile.optionId;
            return (
              <button
                key={tile.optionId}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => handleSelectTile(tile)}
                className={`relative min-h-[64px] px-3.5 py-3 rounded-[10px] border text-left transition-colors flex items-center gap-3 cursor-pointer ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                    : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-2)]'
                }`}
              >
                <img
                  src={tile.logo}
                  alt=""
                  aria-hidden="true"
                  className={`w-6 h-6 object-contain shrink-0 bg-transparent ${tile.monochrome ? 'dark:invert' : ''}`}
                />
                <div className="min-w-0 flex-1 pr-4 space-y-1">
                  <div className="text-[13px] font-semibold text-[var(--text)] truncate leading-snug">{tile.name}</div>
                  <span className="inline-flex items-center rounded-[4px] border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-0.5 text-[10px] font-mono text-[var(--text-muted)] leading-none">
                    {categoryLabel(tile.category)}
                  </span>
                </div>
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute top-2 right-2 h-4 w-4 rounded-full bg-[var(--accent)] text-white flex items-center justify-center shrink-0"
                  >
                    <Check className="w-2.5 h-2.5" strokeWidth={2.6} />
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Solid #13151C Configuration Panel */}
        <form
          onSubmit={handleSave}
          className="max-w-[560px] mx-auto rounded-[12px] border border-[var(--border-strong)] bg-[var(--surface)] carmen-card-hairline p-5 sm:p-6 space-y-4 shadow-[var(--shadow-float)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[var(--border)]">
            <div className="flex items-center gap-2.5 min-w-0">
              <img
                src={activeTile.logo}
                alt=""
                aria-hidden="true"
                className={`w-5 h-5 object-contain shrink-0 ${activeTile.monochrome ? 'dark:invert' : ''}`}
              />
              <h2 className="text-[16px] font-semibold text-[var(--text)] truncate">
                {t.onboardingConfigTitle.replace('{provider}', activeTile.name)}
              </h2>
            </div>
            {keyUrl && (
              <a
                href={keyUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[12.5px] font-medium text-[var(--accent-text)] hover:underline whitespace-nowrap"
              >
                <span>{t.onboardingGetKey}</span>
                <ExternalLink className="w-3.5 h-3.5" strokeWidth={1.6} />
              </a>
            )}
          </div>

          {configNote && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-[var(--text-muted)]">
              <span>{configNote}</span>
              {activePreset && (
                <span className="font-mono text-[11px] rounded-[var(--radius-xs)] border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[var(--text-muted)]">
                  {activePreset.baseUrl}
                </span>
              )}
            </div>
          )}

          {isLocal && (
            <div>
              <label htmlFor="onb-local-baseurl" className="block text-[12px] font-medium text-[var(--text-muted)] mb-1.5">
                {t.localBaseUrlLabel}
              </label>
              <input
                id="onb-local-baseurl"
                type="url"
                required
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={activeTile.provider === 'ollama' ? 'http://localhost:11434' : 'http://localhost:1234'}
                className="w-full h-10 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-[13px] font-mono text-[var(--text)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/40 focus:outline-none"
              />
              <p className="mt-1.5 text-[11.5px] text-[var(--text-muted)]">{t.localCorsHint}</p>
            </div>
          )}

          {isCustomRaw && (
            <>
              <div>
                <label htmlFor="onb-custom-name" className="block text-[12px] font-medium text-[var(--text-muted)] mb-1.5">
                  {t.onboardingCustomNameLabel}
                </label>
                <input
                  id="onb-custom-name"
                  type="text"
                  required
                  value={customLabel}
                  onChange={(e) => setCustomLabel(e.target.value)}
                  placeholder={t.onboardingCustomNamePlaceholder}
                  className="w-full h-10 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/40 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="onb-baseurl" className="block text-[12px] font-medium text-[var(--text-muted)] mb-1.5">
                  {t.onboardingBaseUrlLabel}
                </label>
                <input
                  id="onb-baseurl"
                  type="url"
                  required
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder={t.onboardingBaseUrlPlaceholder}
                  className="w-full h-10 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-[13px] font-mono text-[var(--text)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/40 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="onb-models" className="block text-[12px] font-medium text-[var(--text-muted)] mb-1.5">
                  {t.onboardingManualModelsLabel}
                </label>
                <input
                  id="onb-models"
                  type="text"
                  value={customModels}
                  onChange={(e) => setCustomModels(e.target.value)}
                  placeholder={t.onboardingManualModelsPlaceholder}
                  className="w-full h-10 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-[13px] font-mono text-[var(--text)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/40 focus:outline-none"
                />
              </div>
            </>
          )}

          <div className={showsTierSelect ? 'grid grid-cols-1 sm:grid-cols-[1fr_200px] gap-4' : ''}>
            <div>
              <label
                htmlFor="onboarding-api-key"
                className="block text-[11px] font-semibold tracking-[0.06em] uppercase text-[var(--text-muted)] mb-1.5"
              >
                {isLocal ? t.localApiKeyOptionalLabel : t.onboardingApiKeyLabel}
              </label>
              <div className="relative">
                <input
                  id="onboarding-api-key"
                  type={showKey ? 'text' : 'password'}
                  required={!isLocal}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={keyPlaceholder}
                  className="w-full h-10 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--bg)] pl-3 pr-10 text-[13px] font-mono text-[var(--text)] focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/40 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((prev) => !prev)}
                  aria-label={showKey ? t.onboardingHideKey : t.onboardingShowKey}
                  aria-pressed={showKey}
                  className="absolute right-1 top-1/2 -translate-y-1/2 h-8 w-8 rounded-[var(--radius-sm)] text-[var(--text-muted)] hover:text-[var(--text)] flex items-center justify-center cursor-pointer"
                >
                  {showKey ? (
                    <EyeOff className="w-4 h-4" strokeWidth={1.6} />
                  ) : (
                    <Eye className="w-4 h-4" strokeWidth={1.6} />
                  )}
                </button>
              </div>
            </div>

            {showsTierSelect && (
              <div>
                <label htmlFor="onb-tier" className="block text-[12px] font-medium text-[var(--text-muted)] mb-1.5">
                  {t.onboardingTierLabel}
                </label>
                <CustomSelect
                  id="onb-tier"
                  locale={locale}
                  ariaLabel={t.onboardingTierLabel}
                  value={tierDeclared}
                  onChange={(val) => setTierDeclared(val as ModelTier)}
                  triggerClassName="h-10 bg-[var(--bg)]"
                  options={[
                    { value: 'free', label: t.filterFree },
                    { value: 'paid', label: t.filterPaid },
                    { value: 'unknown', label: t.unknown },
                  ]}
                />
              </div>
            )}
          </div>

          {testResult && (
            <div
              role="status"
              className={`flex items-start gap-2 rounded-[var(--radius-sm)] border px-3 py-2.5 text-[13px] ${
                testResult.ok
                  ? 'border-[var(--success)] bg-[var(--success-soft)] text-[var(--success-text)]'
                  : 'border-[var(--error)] bg-[var(--error-soft)] text-[var(--error-text)]'
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.6} />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.6} />
              )}
              <span>{testResult.message}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <button
              type="button"
              disabled={(!apiKey.trim() && !isLocal) || testing || saving}
              onClick={() => void handleTest()}
              className="h-10 px-4 rounded-[var(--radius-sm)] border border-[var(--border-strong)] bg-[var(--surface-2)] hover:border-[var(--text-muted)] text-[13px] font-medium text-[var(--text)] disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
            >
              {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.7} />}
              <span>{t.testConnection}</span>
            </button>
            <button
              type="submit"
              disabled={(!apiKey.trim() && !isLocal) || saving}
              className="h-10 px-5 rounded-[var(--radius-md)] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13.5px] font-semibold disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.8} />}
              <span>{t.onboardingSaveContinue}</span>
              {!saving && <ArrowRight className="w-4 h-4" strokeWidth={1.8} />}
            </button>
          </div>
        </form>
      </main>
    </div>
  );
}
