import type { AccentColorId } from '../types';

export interface AccentPreset {
  id: AccentColorId;
  labelId: string;
  labelEn: string;
  swatch: string;
  accent: string;
  accentText: string;
  accentHover: string;
}

export const ACCENT_STORAGE_KEY = 'carmen_accent';

export const ACCENT_PRESETS: AccentPreset[] = [
  {
    id: 'crimson',
    labelId: 'Maroon Karmen',
    labelEn: 'Carmen Maroon',
    swatch: '#8F1D36',
    accent: '#8F1D36',
    accentText: '#F07D95',
    accentHover: '#A52440',
  },
  {
    id: 'cobalt',
    labelId: 'Biru Kobalt',
    labelEn: 'Ocean Cobalt',
    swatch: '#2563EB',
    accent: '#2563EB',
    accentText: '#60A5FA',
    accentHover: '#1D4ED8',
  },
  {
    id: 'emerald',
    labelId: 'Hijau Zamrud',
    labelEn: 'Forest Emerald',
    swatch: '#15803D',
    accent: '#15803D',
    accentText: '#4ADE80',
    accentHover: '#166534',
  },
  {
    id: 'amber',
    labelId: 'Kuning Okre',
    labelEn: 'Amber Ochre',
    swatch: '#B45309',
    accent: '#B45309',
    accentText: '#FBBF24',
    accentHover: '#92400E',
  },
  {
    id: 'indigo',
    labelId: 'Nila Indigo',
    labelEn: 'Slate Indigo',
    swatch: '#4F46E5',
    accent: '#4F46E5',
    accentText: '#818CF8',
    accentHover: '#4338CA',
  },
];

export function isValidAccentId(val: unknown): val is AccentColorId {
  return ACCENT_PRESETS.some((p) => p.id === val);
}

export function getStoredAccentId(): AccentColorId {
  try {
    const saved = localStorage.getItem(ACCENT_STORAGE_KEY);
    if (isValidAccentId(saved)) return saved;
  } catch {
    // Ignore storage access restrictions
  }
  return 'crimson';
}

export function saveStoredAccentId(accentId: AccentColorId): void {
  try {
    localStorage.setItem(ACCENT_STORAGE_KEY, accentId);
  } catch {
    // Ignore storage access restrictions
  }
}

export function applyAccentCssVariables(accentId: AccentColorId): void {
  const preset = ACCENT_PRESETS.find((p) => p.id === accentId) ?? ACCENT_PRESETS[0];
  const root = document.documentElement;
  root.classList.add('dark');
  root.style.setProperty('--accent', preset.accent);
  root.style.setProperty('--accent-text', preset.accentText);
  root.style.setProperty('--accent-hover', preset.accentHover);
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) {
    themeMeta.setAttribute('content', '#0A0B0F');
  }
}
