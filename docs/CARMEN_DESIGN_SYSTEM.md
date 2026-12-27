# CARMEN — Design System Specification

**Version:** `4.0` (Dark-Only Solid UI — Fase 5)  
**Source of Truth:** `src/index.css`, `src/lib/designSystem.test.ts`, `src/lib/fase5.performance.test.ts`, `src/components/ui/*`

---

## 1. Design Philosophy

CARMEN menggunakan estetika **Dark-Only Solid Professional UI** dengan warna bawaan charcoal dan deep maroon yang dipertahankan:
- **Tanpa tema terang:** seluruh tombol, token, API, dan preferensi tema terang telah dihapus. Migrasi `023_dark_only_theme_migration` otomatis memigrasikan data lama ke `dark`.
- **Tanpa efek kaca (zero glassmorphism):** seluruh `backdrop-blur`, `backdrop-filter`, dan utilitas `.carmen-glass*` telah dihapus. Sebagai gantinya digunakan permukaan solid, garis tipis (`border`), dan hierarki kontras yang tegas.
- **Keterbacaan & performa:** scrollbar tipis yang konsisten, angka tabular (`tabular-nums`), `prefers-reduced-motion`, virtualisasi daftar panjang, throttling render saat streaming, dan pemuatan lazy untuk Monaco Editor.

---

## 2. Design Tokens (`src/index.css`)

### 2.1 Solid Surface & Border Tokens (Dark-Only)

| Token | Value | Usage |
|---|---|---|
| `--bg` | `#0A0B0F` | Application canvas background |
| `--surface` | Solid dark charcoal | Primary cards, workspace panels, modals |
| `--surface-2` | Solid elevated charcoal | Secondary interactive surfaces & subtle dividers |
| `--surface-elevated` | Solid header/bar surface | Sticky navigation, workspace bars, toolbars |
| `--surface-hover` | Solid hover state | Interactive hover state |
| `--border` | Subtle hairline divider | Default structural borders |
| `--border-strong` | Stronger hairline border | Input borders, controls, elevated cards |

### 2.2 Brand Maroon Tokens

| Token | Value | Usage |
|---|---|---|
| `--color-maroon` | `#8F1D36` | Primary architectural maroon brand color |
| `--color-maroon-dim` | `#73162B` | Dimmed maroon for hover/secondary emphasis |

### 2.3 Typography & Text Tokens

- **UI Sans:** Self-hosted `'Plus Jakarta Sans'` (`@fontsource/plus-jakarta-sans`, base `14px`, line-height `1.5`)
- **Code / Monospace:** Self-hosted `'JetBrains Mono'` (`@fontsource/jetbrains-mono`)
- `--text`: `#F2F4F8` · `--text-muted`: `#A4AEBF`

---

## 3. Shared UI Primitives (`src/components/ui/`)

| Component | File | Accessibility & Behavior |
|---|---|---|
| `Button` | `src/components/ui/Button.tsx` | Default `type="button"`, `disabled` during loading, `:focus-visible` ring, global min-height `>= 32px` |
| `Badge` | `src/components/ui/Badge.tsx` | High-contrast solid tone pairs (`neutral \| accent \| success \| warning \| error \| info`) |
| `Card` | `src/components/ui/Card.tsx` | Solid surface container with thin structural border (no backdrop blur) |
| `Alert` | `src/components/ui/Alert.tsx` | Automatic `role="alert"` (error) / `role="status"` (info/success/warning) |
| `EmptyState` | `src/components/ui/EmptyState.tsx` | Clear zero-data hierarchy |
| `Skeleton` | `src/components/ui/Skeleton.tsx` | `aria-hidden="true"`, respects `prefers-reduced-motion` |
| `OfflineBanner` | `src/components/ui/OfflineBanner.tsx` | `role="status"` + `aria-live="polite"` |
| `ModalShell` & `ConfirmDialog` | `src/components/ConfirmDialog.tsx` | Scroll lock, focus trap, `Escape` close, focus restoration |

---

## 4. Measurable Fase 5 Targets (Verified in Chromium E2E Scenario 8)

- **Viewports:** Zero horizontal overflow at **375 px, 768 px, 1366 px, and 1920 px**.
- **Touch targets:** Global minimum `32px` (`button:not(.monaco-editor button), [role="tab"] { min-height: 32px; }`).
- **Chat UX:** Collapsible activity card separated from concise markdown final answers (with copyable code blocks), auto-scroll pauses when scrolled up, floating scroll-to-bottom button.
- **Streaming performance:** No long task `> 200 ms` during a 5,000-token stream.
- **Accessibility:** Zero serious accessibility violations in automated Chromium checks.
- **Automated Guards:** [`src/lib/designSystem.test.ts`](../src/lib/designSystem.test.ts), [`src/lib/fase5.performance.test.ts`](../src/lib/fase5.performance.test.ts), and `scripts/e2e.playwright.test.ts` (Scenario 8).
