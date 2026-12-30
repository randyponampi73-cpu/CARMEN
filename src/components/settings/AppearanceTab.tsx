import { Check } from 'lucide-react';
import { COPY } from '../../i18n';
import { ACCENT_PRESETS } from '../../lib/accent';
import type { AccentColorId, Locale, UserProfile } from '../../types';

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
  const isId = user.locale === 'id';
  const t = COPY[user.locale];

  return (
    <div className="space-y-5 carmen-fade-in">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-[22px] font-semibold tracking-tight text-[var(--text)]">
            {isId ? 'Tampilan & Bahasa' : 'Appearance & Language'}
          </h1>
          <p className="text-[13px] text-[var(--text-muted)] mt-0.5">
            {isId
              ? 'Sesuaikan preferensi bahasa dan warna aksen untuk Carmen.'
              : 'Customize interface language and accent color preferences.'}
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full border border-[var(--success)]/40 bg-[var(--success-soft)] text-[12px] font-medium text-[var(--success-text)]">
          <Check className="w-3.5 h-3.5" strokeWidth={2.2} />
          <span>{isId ? 'Tersimpan otomatis' : 'Saved automatically'}</span>
        </span>
      </div>

      {/* Card 1: Interface Language */}
      <section className="rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-5 space-y-3.5">
        <div>
          <h2 className="text-[14px] font-semibold text-[var(--text)]">{t.appearanceLangLabel}</h2>
          <p className="text-[12px] text-[var(--text-muted)] mt-0.5">
            {isId
              ? 'Pilih bahasa utama yang digunakan pada seluruh antarmuka Carmen.'
              : 'Choose the primary language used across Carmen.'}
          </p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {(
            [
              {
                id: 'id' as Locale,
                label: 'Bahasa Indonesia (ID)',
                desc: isId ? 'Bahasa utama sistem' : 'Primary Indonesian localization',
              },
              {
                id: 'en' as Locale,
                label: 'English (EN)',
                desc: isId ? 'Antarmuka dalam Bahasa Inggris' : 'System English',
              },
            ]
          ).map((opt) => {
            const active = user.locale === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={async () => {
                  onError(null);
                  try {
                    await onUpdateProfile({ locale: opt.id });
                  } catch (err) {
                    onError(err instanceof Error ? err.message : t.profileUpdateFail);
                  }
                }}
                className={`min-h-[68px] px-4 py-3 rounded-[9px] border text-left flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                    : 'border-[var(--border)] bg-[var(--bg)] hover:border-[var(--border-strong)]'
                }`}
              >
                <span className="min-w-0">
                  <span className="block text-[13.5px] font-semibold text-[var(--text)] truncate">{opt.label}</span>
                  <span className="block text-[11.5px] text-[var(--text-muted)] truncate">{opt.desc}</span>
                </span>
                <span
                  aria-hidden="true"
                  className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 border ${
                    active
                      ? 'bg-[var(--accent)] border-[var(--accent)] text-white'
                      : 'border-[var(--border-strong)] bg-transparent'
                  }`}
                >
                  {active && <Check className="w-3 h-3" strokeWidth={2.5} />}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Card 2: Accent Color */}
      <section className="rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4">
        <div>
          <h2 className="text-[14px] font-semibold text-[var(--text)]">{t.appearanceAccentLabel}</h2>
          <p className="text-[12px] text-[var(--text-muted)] mt-0.5">{t.appearanceAccentHint}</p>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3" role="group" aria-label={t.appearanceAccentLabel}>
          {ACCENT_PRESETS.map((preset) => {
            const selected = accentColor === preset.id;
            const label = isId ? preset.labelId : preset.labelEn;
            const isDefault = preset.id === 'crimson';
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={selected}
                onClick={() => onSelectAccentColor?.(preset.id)}
                className={`min-h-[104px] p-3 rounded-[10px] border flex flex-col items-center justify-center gap-2 text-center cursor-pointer transition-colors ${
                  selected
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                    : 'border-[var(--border)] bg-[var(--bg)] hover:border-[var(--border-strong)]'
                }`}
              >
                <span
                  className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${
                    selected ? 'ring-2 ring-white ring-offset-2 ring-offset-[var(--accent-soft)]' : 'border border-white/15'
                  }`}
                  style={{ backgroundColor: preset.accent }}
                  aria-hidden="true"
                >
                  {selected && <Check className="w-4 h-4 text-white" strokeWidth={2.5} />}
                </span>
                <span className="text-[12px] font-semibold text-[var(--text)] leading-tight">{label}</span>
                {isDefault && (
                  <span className="text-[10.5px] text-[var(--text-muted)] leading-none">(Default)</span>
                )}
              </button>
            );
          })}
        </div>
      </section>

      {/* Card 3: Component Preview */}
      <section className="rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-5 space-y-3.5">
        <div>
          <h2 className="text-[14px] font-semibold text-[var(--text)]">
            {isId ? 'Pratinjau Komponen' : 'Component Preview'}
          </h2>
          <p className="text-[12px] text-[var(--text-muted)] mt-0.5">
            {isId
              ? 'Tinjauan elemen antarmuka menggunakan warna aksen yang sedang aktif.'
              : 'Live preview of interface controls using the active accent color.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <span className="h-9 px-4 rounded-[7px] bg-[var(--accent)] text-white text-[12.5px] font-semibold inline-flex items-center">
            {isId ? 'Simpan Perubahan' : 'Save Changes'}
          </span>
          <span className="h-9 px-4 rounded-[7px] border border-[var(--border-strong)] bg-[var(--bg)] text-[var(--text)] text-[12.5px] font-medium inline-flex items-center">
            {t.cancel}
          </span>
          <span className="px-2.5 py-1 rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] text-[11.5px] font-medium text-[var(--accent-text)]">
            {isId ? 'Aktif' : 'Active'}
          </span>
          <span
            aria-hidden="true"
            className="inline-flex h-6 w-11 shrink-0 rounded-full border border-[var(--accent)] bg-[var(--accent)] p-[3px] items-center justify-end"
          >
            <span className="h-4 w-4 rounded-full bg-white" />
          </span>
        </div>
      </section>
    </div>
  );
}
