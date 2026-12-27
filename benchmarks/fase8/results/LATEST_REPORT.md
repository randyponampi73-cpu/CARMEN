# Fase 8 — Laporan Hasil Benchmark Model Asli

- **Run ID:** `fase8-2026-12-27T12-15-38-699Z`
- **Model Nyata:** `true` (`custom` / `deepseek-v4.1-flash`)
- **Waktu Mulai:** 2026-12-27T12:15:38.699Z
- **Waktu Selesai:** 2026-12-27T13:29:35.115Z
- **Batas Biaya per Tugas:** $2.50
- **Simulasi Restart Checkpoint (XL1):** Ya

## Ringkasan

- **Lulus Tes Tersembunyi:** 8/15 (53.3%)
- **Total Cek Lulus:** 23/33
- **Total Intervensi:** 1
- **Total Waktu Dinding:** 3393.3 detik
- **Total Token (In / Out):** 3,456,517 / 182,822
- **Estimasi Biaya Total:** $2.0025

## Hasil per Tier

| Tier | Tugas Lulus | Cek Lulus |
|---|---:|---:|
| small | 3/4 | 8/11 |
| medium | 2/4 | 5/8 |
| heavy | 0/4 | 0/4 |
| very_large | 3/3 | 10/10 |

## Rincian per Tugas

| ID | Tier | Status | Cek | Intervensi | Waktu (s) | Token In/Out | Est. Biaya ($) | Langkah | Restart Resume |
|---|---|---|---|---:|---:|---:|---:|---:|---|
| S1 | small | failed | 0/3 | 0 | 120.8 | 7632/66 | 0.0039 | 2 | Tidak |
| S2 | small | passed | 2/2 | 0 | 105.0 | 23573/2283 | 0.0152 | 4 | Tidak |
| S3 | small | passed | 3/3 | 0 | 120.1 | 171978/13472 | 0.1062 | 16 | Tidak |
| S4 | small | passed | 3/3 | 0 | 120.3 | 44617/5689 | 0.0308 | 10 | Tidak |
| M1 | medium | failed | 0/2 | 0 | 146.0 | 7797/60 | 0.0040 | 2 | Tidak |
| M2 | medium | failed | 1/2 | 0 | 240.2 | 436013/22104 | 0.2512 | 34 | Tidak |
| M3 | medium | passed | 2/2 | 0 | 152.4 | 71645/17618 | 0.0622 | 13 | Tidak |
| M4 | medium | passed | 2/2 | 0 | 240.2 | 186976/9802 | 0.1082 | 26 | Tidak |
| H1 | heavy | failed | 0/1 | 0 | 60.4 | 0/0 | 0.0000 | 0 | Tidak |
| H2 | heavy | failed | 0/1 | 0 | 420.5 | 515061/38320 | 0.3150 | 50 | Tidak |
| H3 | heavy | failed | 0/1 | 0 | 389.1 | 640539/23308 | 0.3552 | 48 | Tidak |
| H4 | heavy | failed | 0/1 | 0 | 126.1 | 15419/78 | 0.0078 | 3 | Tidak |
| XL1 | very_large | passed | 2/2 | 1 | 334.3 | 448843/20664 | 0.2554 | 52 | Ya |
| XL2 | very_large | passed | 2/2 | 0 | 217.3 | 84928/10611 | 0.0584 | 37 | Tidak |
| XL3 | very_large | passed | 6/6 | 0 | 600.6 | 801496/18747 | 0.4289 | 59 | Tidak |

## Perbandingan Alat Eksternal (Prompt Identik)

| Alat | Status | Catatan |
|---|---|---|
| CARMEN (custom/deepseek-v4.1-flash) | 8/15 lulus | Hasil nyata dari run ini |
| Antigravity | BELUM_DIJALANKAN_MANUAL | CLI tidak tersedia di VM; jalankan manual dengan `benchmarks/fase8/manual_comparison/PROMPTS_FOR_MANUAL_COMPARISON.md` |
| Claude Code | BELUM_DIJALANKAN_MANUAL | CLI tidak tersedia di VM; jalankan manual dengan bundle prompt identik |
| Codex | BELUM_DIJALANKAN_MANUAL | CLI tidak tersedia di VM; jalankan manual dengan bundle prompt identik |
| OpenCode | BELUM_DIJALANKAN_MANUAL | CLI tidak tersedia di VM; jalankan manual dengan bundle prompt identik |

> Catatan metodologi: Laporan ini hanya menyajikan angka mentah dari eksekusi di atas. Belum ada klaim perbandingan terhadap alat eksternal sampai seluruh alat dijalankan dengan prompt yang sama.
