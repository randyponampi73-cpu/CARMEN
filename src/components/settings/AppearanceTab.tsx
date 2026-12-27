import { Check, Globe, Palette } from 'lucide-react';
import { COPY } from '../../i18n';
import { ACCENT_PRESETS } from '../../lib/accent';
import type { AccentColorId, Locale, UserProfile } from '../../types';
import { Card } from '../ui';

export interface AppearanceTabProps {
  user: UserProfile;
  accentColor: AccentColorId;
  onSelectAccentColor?: (id: AccentColorId) => void;
  onUpdateProfile: (patch: Partial<UserProfile>) => Promise<void>;
  onError: (msg: string | null) => void;
}

export function AppearanceTab({
  user,
  accentColor,
  onSelectAccentColor,
  onUpdateProfile,
  onError,
}: AppearanceTabProps) {
  const t = COPY[user.locale];

  return (
    <Card padding="lg" className="space-y-6 max-w-[580px] carmen-fade-in">
      <div>
        <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text)] mb-2.5">
          <Globe className="w-4 h-4 text-[var(--accent-text)]" strokeWidth={1.7} />
          <span>{t.appearanceLangLabel}</span>
        </div>
        <div className="grid grid-cols-2 gap-2.5">
          {(
            [
              ['id', 'Bahasa Indonesia'],
              ['en', 'English'],
            ] as Array<[Locale, string]>
          ).map(([locOpt, label]) => {
            const active = user.locale === locOpt;
            return (
              <button
                key={locOpt}
                type="button"
                aria-pressed={active}
                onClick={async () => {
                  onError(null);
                  try {
                    await onUpdateProfile({ locale: locOpt });
                  } catch (err) {
                    onError(err instanceof Error ? err.message : t.profileUpdateFail);
                  }
                }}
                className={`h-11 px-3.5 rounded-[var(--radius-md)] border text-[13px] font-medium flex items-center justify-between gap-2 cursor-pointer ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                    : 'border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]'
                }`}
              >
                <span>{label}</span>
                {active && <Check className="w-4 h-4 text-[var(--accent-text)] shrink-0" strokeWidth={2} />}
              </button>
            );
          })}
        </div>
      </div>

      <div className="pt-1 border-t border-[var(--border)]">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text)] mt-4 mb-1">
          <Palette className="w-4 h-4 text-[var(--accent-text)]" strokeWidth={1.7} />
          <span>{t.appearanceAccentLabel}</span>
        </div>
        <p className="text-[12px] text-[var(--text-muted)] mb-3">{t.appearanceAccentHint}</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5" role="group" aria-label={t.appearanceAccentLabel}>
          {ACCENT_PRESETS.map((preset) => {
            const selected = accentColor === preset.id;
            const label = user.locale === 'id' ? preset.labelId : preset.labelEn;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={selected}
                onClick={() => onSelectAccentColor?.(preset.id)}
                className={`h-10 px-3 rounded-[var(--radius-md)] border flex items-center justify-between gap-2 text-[13px] font-medium cursor-pointer ${
                  selected
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                    : 'border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text-muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <span
                    className="w-4 h-4 rounded-full border border-white/20 shrink-0 shadow-[var(--shadow-xs)]"
                    style={{ backgroundColor: preset.accent }}
                    aria-hidden="true"
                  />
                  <span className="truncate">{label}</span>
                </span>
                {selected && <Check className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" strokeWidth={2.2} />}
              </button>
            );
          })}
        </div>
      </div>
    </Card>
  );
}
