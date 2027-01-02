import { FolderKanban, Globe, Home, LogOut, Settings, Shield, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { COPY } from '../i18n';
import { useViewportBreakpoints } from '../hooks/useMediaQuery';
import type { UserProfile } from '../types';
import { CarmenBrandMark, CarmenLogo } from './CarmenLogo';

export { CarmenBrandMark, CarmenLogo };

export type MainRoute = 'home' | 'projects' | 'skills' | 'settings' | 'admin';

interface AppHeaderProps {
  user: UserProfile;
  route: MainRoute;
  desktopAutoAdmin?: boolean;
  onNavigate: (route: MainRoute) => void;
  onToggleLocale: () => void;
  onLogout: () => void;
}

function getInitials(name: string, email: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  if (words.length === 1) {
    return words[0].slice(0, 2).toUpperCase();
  }
  return email.slice(0, 2).toUpperCase();
}

export function AppHeader({
  user,
  route,
  desktopAutoAdmin = false,
  onNavigate,
  onToggleLocale,
  onLogout,
}: AppHeaderProps) {
  const t = COPY[user.locale];
  const { isMobile } = useViewportBreakpoints();
  const initials = getInitials(user.name, user.email);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const mobileMenuRef = useRef<HTMLDivElement>(null);
  const accountMenuRef = useRef<HTMLDivElement>(null);
  const navItems: MainRoute[] =
    user.role === 'admin'
      ? ['home', 'projects', 'skills', 'settings', 'admin']
      : ['home', 'projects', 'skills', 'settings'];

  useEffect(() => {
    if (!mobileMenuOpen && !accountMenuOpen) return;
    function onDocMouseDown(e: MouseEvent) {
      if (mobileMenuOpen && mobileMenuRef.current && !mobileMenuRef.current.contains(e.target as Node)) {
        setMobileMenuOpen(false);
      }
      if (accountMenuOpen && accountMenuRef.current && !accountMenuRef.current.contains(e.target as Node)) {
        setAccountMenuOpen(false);
      }
    }
    function onDocKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setMobileMenuOpen(false);
        setAccountMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', onDocMouseDown);
    document.addEventListener('keydown', onDocKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown);
      document.removeEventListener('keydown', onDocKeyDown);
    };
  }, [mobileMenuOpen, accountMenuOpen]);

  return (
    <header className="sticky top-0 z-30 w-full border-b border-[var(--border)] bg-[var(--bg)] pt-safe shrink-0">
      <div className="h-14 max-w-[1280px] mx-auto px-3 sm:px-5 flex items-center justify-between gap-3">
        {/* Zone 1: Brand wordmark + Carmen logo */}
        <button
          type="button"
          onClick={() => onNavigate('home')}
          className="inline-flex items-center whitespace-nowrap shrink-0 hover:opacity-85 cursor-pointer min-h-[34px]"
        >
          <CarmenLogo size="sm" />
        </button>

        {/* Zone 2: Desktop & Tablet centered nav bar */}
        {!isMobile && (
          <nav
            aria-label={t.navMainAria}
            className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] p-1 text-[13px] font-medium"
          >
            {navItems.map((item) => {
              const label =
                item === 'home'
                  ? t.navHome
                  : item === 'projects'
                    ? t.navProjects
                    : item === 'skills'
                      ? t.navSkills
                      : item === 'admin'
                        ? 'Admin'
                        : t.navSettings;
              const active = route === item;
              return (
                <button
                  key={item}
                  type="button"
                  onClick={() => onNavigate(item)}
                  aria-current={active ? 'page' : undefined}
                  className={`h-8 px-3.5 rounded-full transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1.5 border ${
                    active
                      ? 'bg-[var(--accent-soft)] text-[var(--text)] border-[var(--accent-border)] font-semibold'
                      : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text)]'
                  }`}
                >
                  {item === 'admin' && <Shield className="w-3.5 h-3.5 text-[var(--accent-text)]" strokeWidth={1.8} />}
                  <span>{label}</span>
                </button>
              );
            })}
          </nav>
        )}

        {/* Zone 3: Language toggle & circular initials avatar */}
        <div className="flex items-center gap-2 shrink-0">
          {desktopAutoAdmin && (
            <span className="hidden sm:inline-flex items-center px-2 py-0.5 rounded-full border border-[var(--border-strong)] bg-[var(--surface)] text-[11px] font-medium text-[var(--text-muted)]">
              {t.desktopModeBadge}
            </span>
          )}
          <button
            type="button"
            onClick={onToggleLocale}
            aria-label={t.switchLangLabel}
            title={t.switchLangLabel}
            className="h-9 sm:h-8 px-2.5 rounded-[var(--radius-sm)] border border-[var(--border)] bg-[var(--surface-2)] text-[12px] font-mono font-medium text-[var(--text)] hover:border-[var(--border-strong)] flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Globe className="w-3.5 h-3.5 text-[var(--text-muted)] hidden sm:block" strokeWidth={1.6} />
            <span>{user.locale.toUpperCase()}</span>
          </button>

          {/* Desktop & Tablet avatar menu + sign-out */}
          <div ref={accountMenuRef} className="relative hidden sm:flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setAccountMenuOpen((o) => !o)}
              aria-label={t.openAccountMenu}
              title={user.name || user.email}
              aria-haspopup="menu"
              aria-expanded={accountMenuOpen}
              className="h-8 w-8 rounded-full bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[12px] font-semibold text-[var(--accent-text)] flex items-center justify-center shrink-0 cursor-pointer hover:border-[var(--accent)]"
            >
              {initials}
            </button>
            {!desktopAutoAdmin && (
              <button
                type="button"
                onClick={onLogout}
                aria-label={t.logout}
                title={t.logout}
                className="h-8 w-8 rounded-[var(--radius-sm)] border border-transparent text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] flex items-center justify-center shrink-0 cursor-pointer"
              >
                <LogOut className="w-4 h-4" strokeWidth={1.6} />
              </button>
            )}
            {accountMenuOpen && (
              <div
                role="menu"
                className="absolute right-0 top-10 z-50 w-56 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] p-1.5 space-y-1 text-[13px]"
                style={{ boxShadow: 'var(--shadow-float)' }}
              >
                <div className="px-2.5 py-2 border-b border-[var(--border)]">
                  <div className="font-semibold text-[var(--text)] truncate">{user.name}</div>
                  <div className="text-[12px] font-mono text-[var(--text-muted)] truncate">{user.email}</div>
                </div>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    onNavigate('settings');
                  }}
                  className="w-full h-9 px-2.5 rounded-[var(--radius-sm)] hover:bg-[var(--surface-2)] text-[var(--text)] flex items-center gap-2 text-left cursor-pointer"
                >
                  <Settings className="w-4 h-4 text-[var(--text-muted)]" strokeWidth={1.6} />
                  <span>{t.navSettings}</span>
                </button>
                {!desktopAutoAdmin && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      onLogout();
                    }}
                    className="w-full h-9 px-2.5 rounded-[var(--radius-sm)] hover:bg-[var(--surface-2)] text-[var(--error-text)] flex items-center gap-2 text-left cursor-pointer"
                  >
                    <LogOut className="w-4 h-4" strokeWidth={1.6} />
                    <span>{t.logout}</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Mobile account menu (keeps Sign Out & account info accessible on <640px) */}
          <div ref={mobileMenuRef} className="relative sm:hidden">
            <button
              type="button"
              onClick={() => setMobileMenuOpen((o) => !o)}
              aria-label={t.openAccountMenu}
              aria-haspopup="menu"
              aria-expanded={mobileMenuOpen}
              className="h-9 w-9 rounded-full bg-[var(--accent-soft)] border border-[var(--accent-border)] text-[12px] font-semibold text-[var(--accent-text)] flex items-center justify-center shrink-0 cursor-pointer"
            >
              {initials}
            </button>
            {mobileMenuOpen && (
              <div
                role="menu"
                className="absolute right-0 top-11 z-50 w-56 max-w-[calc(100vw-24px)] rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] p-1.5 space-y-1 text-[13px]"
                style={{ boxShadow: 'var(--shadow-float)' }}
              >
                <div className="px-2.5 py-2 border-b border-[var(--border)]">
                  <div className="font-semibold text-[var(--text)] truncate">{user.name}</div>
                  <div className="text-[12px] font-mono text-[var(--text-muted)] truncate">{user.email}</div>
                </div>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onNavigate('settings');
                  }}
                  className="w-full h-10 px-2.5 rounded-[var(--radius-sm)] hover:bg-[var(--surface-2)] text-[var(--text)] flex items-center gap-2 text-left cursor-pointer"
                >
                  <Settings className="w-4 h-4 text-[var(--text-muted)]" strokeWidth={1.6} />
                  <span>{t.navSettings}</span>
                </button>
                {!desktopAutoAdmin && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      onLogout();
                    }}
                    className="w-full h-10 px-2.5 rounded-[var(--radius-sm)] hover:bg-[var(--surface-2)] text-[var(--error-text)] flex items-center gap-2 text-left cursor-pointer"
                  >
                    <LogOut className="w-4 h-4" strokeWidth={1.6} />
                    <span>{t.logout}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}

interface MobileBottomNavProps {
  locale: UserProfile['locale'];
  route: MainRoute;
  isAdmin?: boolean;
  onNavigate: (route: MainRoute) => void;
}

export function MobileBottomNav({ locale, route, isAdmin = false, onNavigate }: MobileBottomNavProps) {
  const t = COPY[locale];
  const items: Array<{ id: MainRoute; label: string; icon: typeof Home }> = [
    { id: 'home', label: t.navHome, icon: Home },
    { id: 'projects', label: t.navProjects, icon: FolderKanban },
    { id: 'skills', label: t.navSkills, icon: Sparkles },
    { id: 'settings', label: t.navSettings, icon: Settings },
    ...(isAdmin ? [{ id: 'admin' as MainRoute, label: 'Admin', icon: Shield }] : []),
  ];

  return (
    <nav
      aria-label={t.navMainAria}
      className="sm:hidden fixed bottom-0 inset-x-0 z-30 border-t border-[var(--border)] bg-[var(--surface-elevated)] pb-safe"
    >
      <div className={`grid ${isAdmin ? 'grid-cols-5' : 'grid-cols-4'} h-[54px] px-1`}>
        {items.map((item) => {
          const Icon = item.icon;
          const active = route === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onNavigate(item.id)}
              aria-current={active ? 'page' : undefined}
              className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[44px] rounded-[6px] text-[11px] font-medium cursor-pointer ${
                active ? 'text-[var(--accent-text)] font-semibold' : 'text-[var(--text-muted)]'
              }`}
            >
              {active && (
                <span
                  className="absolute top-0 inset-x-4 h-[2px] bg-[var(--accent)] rounded-b-full"
                  aria-hidden="true"
                />
              )}
              <Icon className="w-4 h-4 shrink-0" strokeWidth={active ? 2 : 1.6} />
              <span className="truncate max-w-full px-1">{item.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
