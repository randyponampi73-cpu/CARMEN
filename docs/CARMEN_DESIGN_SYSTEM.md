# CARMEN — Design System Specification

**Version:** `6.0` (Obsidian & Crimson Aurora v2 — Dark-Only Solid UI)  
**Source of Truth:** [`src/index.css`](../src/index.css), [`src/lib/designSystem.test.ts`](../src/lib/designSystem.test.ts), [`src/lib/fase5.performance.test.ts`](../src/lib/fase5.performance.test.ts), `src/components/ui/*`

---

## 1. Prinsip Desain

CARMEN menggunakan sistem visual **Obsidian & Crimson Aurora v2** dengan aturan berikut:

- **Dark-only:** seluruh token, tombol, API, dan preferensi tema terang telah dihapus. Migrasi `023_dark_only_theme_migration` otomatis memigrasikan nilai tema tersimpan ke `dark`.
- **Zero glassmorphism:** `backdrop-blur`, `backdrop-filter`, dan utilitas `.carmen-glass*` dilarang di seluruh pohon `src/` (dijaga oleh [`src/lib/designSystem.test.ts`](../src/lib/designSystem.test.ts)). Permukaan selalu memakai hex solid dengan border hairline tipis.
- **Kontras & performa:** warna teks memenuhi WCAG 2.2 AA (`>= 4.5:1`), thumb scrollbar memenuhi WCAG 1.4.11 (`>= 3:1`), angka memakai `tabular-nums`, animasi mematuhi `prefers-reduced-motion`, daftar panjang memakai `.carmen-deferred-item` / virtualisasi, streaming di-throttle, dan Monaco Editor dimuat lazy.

---

## 2. Token Desain (`src/index.css`)

### 2.1 Permukaan & Border Solid

| Token | Nilai | Penggunaan |
|---|---|---|
| `--bg` | `#0A0B0F` | Kanvas latar utama aplikasi |
| `--surface` | `#13151C` | Kartu utama, panel workspace, modal |
| `--surface-2` | `#1A1E28` | Permukaan sekunder, chip, input |
| `--surface-elevated` | `#171A23` | Header navigasi sticky, toolbar, bar workspace |
| `--surface-hover` | `#232836` | State hover komponen interaktif |
| `--border` | `#252A36` | Border struktural hairline default |
| `--border-strong` | `#343B4D` | Border input, kontrol aktif, modal/frame |

### 2.2 Teks & Aksen Brand Maroon

| Token | Nilai | Penggunaan |
|---|---|---|
| `--text` | `#F2F4F8` | Teks utama pada permukaan gelap |
| `--text-muted` | `#A4AEBF` | Label sekunder, metadata, placeholder |
| `--color-maroon` | `#8F1D36` | Warna brand utama |
| `--color-maroon-dim` | `#73162B` | Variasi maroon redup untuk penekanan sekunder |
| `--accent` | `#8F1D36` | Tombol aksi utama, indikator tab aktif, fokus |
| `--accent-hover` | `#A52440` | State hover tombol aksen utama |
| `--accent-text` | `#F07D95` | Teks aksen dan ikon aktif di atas permukaan gelap |
| `--accent-soft` | `#2A141C` | Latar solid halus untuk state terpilih |
| `--accent-border` | `#5E1A2A` | Border komponen aksen terpilih |

### 2.3 Token Semantik & Scrollbar

| Token | Base | Text | Soft Fill |
|---|---|---|---|
| Success | `--success: #34A466` | `--success-text: #56CF8B` | `--success-soft: #10261C` |
| Warning | `--warning: #D89E36` | `--warning-text: #F0C065` | `--warning-soft: #292011` |
| Error | `--error: #E5484D` (`--error-fill: #B92831`) | `--error-text: #F98589` | `--error-soft: #2C1417` |
| Info | `--info: #3B82F6` | `--info-text: #79B4FF` | `--info-soft: #122038` |

- `--scrollbar-thumb: #596378`
- `--scrollbar-thumb-hover: #6E7A94`
- `--scrollbar-track: #0A0B0F`

### 2.4 Tipografi, Radius, & Shadow

- **UI Sans:** `'Plus Jakarta Sans'` self-hosted (`@fontsource/plus-jakarta-sans`, base `14px`, `line-height: 1.5`).
- **Monospace:** `'JetBrains Mono'` self-hosted (`@fontsource/jetbrains-mono`).
- **Radius:** `--radius-xs: 4px`, `--radius-sm: 6px`, `--radius-md: 8px`, `--radius-lg: 12px`, `--radius-xl: 16px`.
- **Shadows:** `--shadow-xs: 0 1px 2px rgba(0, 0, 0, 0.36)`, `--shadow-sm: 0 4px 12px rgba(0, 0, 0, 0.44)`, `--shadow-md: 0 10px 24px rgba(0, 0, 0, 0.52)`, `--shadow-float: 0 18px 40px rgba(0, 0, 0, 0.62)`.

---

## 3. Latar Belakang Kanvas (`.carmen-canvas-bg`)

Tekstur latar diimplementasikan murni dengan CSS (tanpa aset gambar) di dalam `@layer components` agar utility Tailwind v4 (`fixed`, `inset-0`, `z-50`) pada overlay/modal selalu menang:

- **Pendaran ambient maroon:** `radial-gradient(ellipse 68% 42% at 50% 0%, rgba(143, 29, 54, 0.18), transparent 72%)`.
- **Micro-dot matrix:** `radial-gradient(rgba(255, 255, 255, 0.045) 1px, transparent 1px)` dengan `background-size: 24px 24px`.
- **Grid arsitektural (`::before`):** garis vertikal/horizontal `rgba(255, 255, 255, 0.028)` berukuran `96px × 96px`, `position: fixed`, `pointer-events: none`, `z-index: 0`, dimasker dengan `radial-gradient(ellipse 80% 68% at 50% 14%, #000 18%, transparent 78%)`.
- **Pengecualian overlay:** selektor `.carmen-canvas-bg > :not(.fixed):not([role="dialog"])` menjaga konten reguler di atas `z-index: 1` tanpa pernah memaksa overlay `fixed` atau dialog turun ke aliran dokumen.

---

## 4. Indikator Agen Aktif & Identitas Provider

### 4.1 Animasi 5 Busur Huruf "C" (`.carmen-c-loader`)

- Ukuran tetap `16px × 16px`, warna `var(--accent-text)`, tanpa rotasi.
- 5 elemen busur (`.carmen-c-arc-1` s.d. `.carmen-c-arc-5`) menjalankan `@keyframes carmenCArcAssemble` (`1.8s cubic-bezier(0.22, 1, 0.36, 1) infinite`) dengan delay bertahap `0s`, `0.08s`, `0.16s`, `0.24s`, `0.32s`.
- Teks status agen memakai `.carmen-status-shimmer` (`@keyframes carmenStatusShimmer`, `2.2s linear infinite`).
- Pada `prefers-reduced-motion: reduce`, seluruh busur diam pada `translate(0, 0)` (`opacity: 1`) dan teks shimmer kembali ke warna solid `var(--accent-text)`.

### 4.2 Logo Provider Transparan

Logo provider pada `ProviderBadge.tsx`, `ModelIdentityBadge.tsx`, `OnboardingConnectView`, dan `Settings → Provider` dirender langsung di atas permukaan gelap tanpa latar lingkaran atau kotak putih.

---

## 5. Bingkai Perangkat Preview (CSS Murni)

`src/components/workspace/PreviewPane.tsx` adalah file invarian keamanan dan tidak dimodifikasi. Bingkai perangkat diimplementasikan di luar `PreviewPane` menggunakan selector `.carmen-preview-host:has([data-preview-viewport="..."])` di [`src/index.css`](../src/index.css):

- **`desktop` (macOS, `min-width: 640px`):** padding `16px 20px`, border `1px solid var(--border-strong)`, radius `12px`, header `32px` `#171A23` dengan 3 kontrol jendela dan bar URL sintetis.
- **`tablet` (iPadOS):** bezel `10px solid #1A1E28`, outline `1px solid var(--border-strong)`, radius `26px`, kamera atas `18px`, dan indikator home bawah `14px`.
- **`mobile` (iOS):** bezel `10px solid #1A1E28`, outline `1px solid var(--border-strong)`, radius `40px`, area notch/Dynamic Island atas `26px`, dan indikator home bawah `18px`.

Area luar frame memakai latar Aurora v2 (`#0A0B0F` dengan pendaran maroon).

---

## 6. Tata Letak & Navigasi Halaman

- **Navigasi atas seragam (`AppHeader.tsx`):** logo `Carmen` di kiri, pill tengah (`Beranda`, `Proyek`, `Skill`, `Pengaturan`, serta `Admin` khusus admin), pemilih bahasa (`ID`/`EN`) dan avatar inisial di kanan.
- **Indikator status provider kompak (`HomeView.tsx`):** saat `!hasValidKey`, peringatan tidak lagi memakai banner lebar di bawah prompt composer, melainkan pil status kompak di pojok kanan atas area konten Beranda (`role="status"`, `--warning-soft` + `--warning-text`, ikon kunci, teks singkat `Provider belum aktif` / `No active provider`, dan tombol `Hubungkan` / `Connect` menuju `onOpenSettings`, `min-h-[32px]`). Pada layar `lg+`, baris atas memakai grid 3 kolom (`lg:grid-cols-[1fr_auto_1fr]`) agar tab `Ringkasan`/`Log Aktivitas` tetap terpusat; pada mobile (`375px`) pil tersusun vertikal tanpa overflow.
- **Kartu onboarding horizontal (`AuthView.tsx`):** grid 4×3 (`min-h-[60px]`) dengan logo transparan `22px` di kiri, nama provider + kategori mono di kanan, dan centang maroon kecil di pojok kanan atas saat aktif.
- **Sub-menu kiri:** hanya digunakan di `SettingsView.tsx` untuk 4 tab (`Provider`, `Model`, `Tampilan`, `Akun`).
- **Grid 4 kolom ringkas:** dipakai pada `ProjectsView.tsx` (dengan menu `⋯`: `Ubah Nama`, `Duplikat`, `Hapus`) dan `SkillsView.tsx` (`Terpasang`, `Marketplace`).
- **Workspace:** header panel chat tidak menampilkan label teks `AI CHAT`; bar kontrol atas (`Bangun`/`Diskusi`, `Minta persetujuan rencana`, `Mode Skill`) memakai `flex-wrap` agar tidak terpotong di lebar panel default; `CodePane.tsx` memakai ikon file berwarna gaya VS Code tanpa terminal docked (terminal tetap di tab `Terminal`).

---

## 7. Komponen UI Bersama (`src/components/ui/`)

| Komponen | File | Aksesibilitas & Perilaku |
|---|---|---|
| `Button` | `src/components/ui/Button.tsx` | Default `type="button"`, `disabled` saat loading, `:focus-visible` ring, `min-height >= 32px` |
| `Badge` | `src/components/ui/Badge.tsx` | Pasangan warna solid kontras tinggi (`neutral \| accent \| success \| warning \| error \| info`) |
| `Card` | `src/components/ui/Card.tsx` | Kontainer solid opaque dengan border struktural tipis |
| `Alert` | `src/components/ui/Alert.tsx` | `role="alert"` (error) / `role="status"` (info/success/warning) |
| `EmptyState` | `src/components/ui/EmptyState.tsx` | Hierarki kondisi data kosong |
| `Skeleton` | `src/components/ui/Skeleton.tsx` | `aria-hidden="true"`, mematuhi `prefers-reduced-motion` |
| `OfflineBanner` | `src/components/ui/OfflineBanner.tsx` | `role="status"` + `aria-live="polite"` |
| `ModalShell` & `ConfirmDialog` | `src/components/ConfirmDialog.tsx` | Portal `createPortal(..., document.body)` (`fixed inset-0 z-50 bg-black/70`), opsi `position="center" \| "top"` (`CommandPalette` memakai `"top"`), scroll lock, focus trap, tutup dengan `Escape`, pemulihan fokus |

---

## 8. Guardrail Otomatis & Aksesibilitas

- **Viewport:** nol overflow horizontal pada **375 px, 768 px, 1366 px, dan 1920 px**.
- **Touch target:** minimum global `32px` (`button:not(.monaco-editor button), [role="tab"] { min-height: 32px; }`).
- **Chat UX:** kartu aktivitas agen terlipat terpisah dari jawaban akhir markdown (blok kode dapat disalin), auto-scroll berhenti saat pengguna menggulir ke atas dengan tombol kembali ke bawah.
- **Performa streaming:** tidak ada long task `> 200 ms` pada simulasi stream 5.000 token.
- **Aksesibilitas:** nol pelanggaran serius pada audit Chromium otomatis.
- **Pengujian otomatis:** [`src/lib/designSystem.test.ts`](../src/lib/designSystem.test.ts), [`src/lib/fase5.performance.test.ts`](../src/lib/fase5.performance.test.ts), dan `scripts/e2e.playwright.test.ts` (Scenario 8).

---

## 7. Latar Aurora v2 & Logo

- **`.carmen-canvas-bg`** (di `@layer components`): latar `#0A0B0F` dengan lapisan `::before` berisi gradien Deep Maroon dan midnight-slate, serta `::after` berupa garis lengkung horizon crimson (SVG, stroke `#8F1D36` → `#D9233A` → `#F07D95`).
- **`.carmen-card-hairline`** dan **`.carmen-top-hairline`:** garis crimson `2px` di tepi atas kartu/modal.
- **`.carmen-c-loader`:** spinner `C` selama `1.8s` tanpa rotasi, mematuhi `prefers-reduced-motion`.
- **Logo Web (`<CarmenLogo />`, `public/logos/carmen-mark.svg`):** simbol `C` heksagonal faceted, latar transparan penuh tanpa tile.
- **Logo Desktop (`desktop/build/icon.{png,ico,icns}`):** simbol yang sama pada tile squircle obsidian `#0D0F16`–`#171B26`; area di luar squircle transparan.
