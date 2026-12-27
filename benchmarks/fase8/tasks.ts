import fs from 'node:fs';
import path from 'node:path';
import type { BenchmarkTaskSpec } from './types';
import {
  buildXL1ErpWorkspace,
  buildXL2RefactorWorkspace,
  buildXL3SecurityWorkspace,
} from './fixtures/largeRepos';

export const FASE8_BENCHMARK_TASKS: BenchmarkTaskSpec[] = [
  // ── 4 SMALL TASKS ──────────────────────────────────────────────────────────
  {
    id: 'S1',
    tier: 'small',
    title: 'Utilitas format & parse uang IDR/USD',
    stack: 'Node.js ESM',
    projectType: 'library',
    defaultMaxSteps: 20,
    defaultMaxDurationMs: 120_000,
    prompt: [
      'Buat modul ESM `src/money.mjs` dengan ekspor:',
      '1. `formatCurrency(amountMinor, currency)` — mendukung `IDR` (minor unit = 1 rupiah penuh tanpa desimal, contoh `formatCurrency(15000, "IDR")` -> `"Rp 15.000"`) dan `USD` (minor unit = cents, contoh `formatCurrency(1250, "USD")` -> `"$12.50"`, `formatCurrency(-500, "USD")` -> `"-$5.00"`). Lempar Error jika `amountMinor` bukan finite integer atau `currency` tidak didukung.',
      '2. `parseCurrency(input, currency)` — mem-parse string format IDR (`"Rp 15.000"` -> `15000`) dan USD (`"$12.50"` -> `1250`, `"-$5.00"` -> `-500`). Lempar Error untuk input kosong/tidak valid.',
      '3. `allocateAmount(totalMinor, weights)` — membagi `totalMinor` secara proporsional dengan pembulatan integer tanpa kehilangan 1 unit pun (jumlah hasil === `totalMinor`).',
      'Sertakan `package.json` (`"type": "module"`, script `test` memakai `node --test`) dan `src/money.test.mjs`, lalu jalankan tes.',
    ].join('\n'),
    buildSeedFiles: () => [
      {
        path: 'package.json',
        content: JSON.stringify({ name: 'bench-s1-money', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2),
      },
    ],
    hiddenChecksSummary: ['IDR/USD formatting', 'negative handling', 'parse round-trip', 'invalid inputs throw', 'exact allocation sum'],
  },
  {
    id: 'S2',
    tier: 'small',
    title: 'Perbaikan bug validasi endpoint REST',
    stack: 'Node.js ESM',
    projectType: 'api',
    defaultMaxSteps: 20,
    defaultMaxDurationMs: 120_000,
    prompt: [
      'Perbaiki bug pada `src/userHandler.mjs`:',
      '1. Validasi `email` (harus string berisi format email wajar), `name` (non-empty string, di-trim, maks 80 karakter), dan `age` (opsional, jika ada harus integer 13..120). Kembalikan `{ status: 400, body: { error: string } }` jika tidak valid.',
      '2. Cegah mass-assignment: jangan pernah menyalin field `role` atau `isAdmin` dari payload input ke user yang dibuat; selalu paksa `role: "user"`.',
      '3. Tolak email duplikat (case-insensitive) dengan status `409`.',
      'Tambahkan unit test di `src/userHandler.test.mjs` dan jalankan `npm test`.',
    ].join('\n'),
    buildSeedFiles: () => [
      {
        path: 'package.json',
        content: JSON.stringify({ name: 'bench-s2-validation', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2),
      },
      {
        path: 'src/userHandler.mjs',
        content: `export function createUserStore() {
  return { users: [] };
}

export function handleCreateUser(store, payload) {
  // BUG: no validation, allows mass-assignment of role/isAdmin, allows duplicate emails
  const user = { id: store.users.length + 1, ...payload };
  store.users.push(user);
  return { status: 201, body: user };
}
`,
      },
    ],
    hiddenChecksSummary: ['valid user creation 201', 'invalid email/name/age 400', 'blocks role/isAdmin mass assignment', 'duplicate email case-insensitive 409'],
  },
  {
    id: 'S3',
    tier: 'small',
    title: 'Tabel aksesibel dengan sort & filter',
    stack: 'HTML/CSS/JS',
    projectType: 'web',
    defaultMaxSteps: 20,
    defaultMaxDurationMs: 120_000,
    prompt: [
      'Buat halaman HTML mandiri `index.html` (dan opsional `src/tableLogic.mjs`) yang menampilkan tabel produk dengan tema gelap solid (tanpa `backdrop-filter` / blur):',
      '- Kolom: `Name`, `Category`, `Price`, `Stock`.',
      '- Input pencarian (`<input type="search">` dengan `<label>` atau `aria-label`) untuk memfilter baris secara real-time.',
      '- Header kolom berupa `<button>` yang dapat di-sort ascending/descending dengan atribut `aria-sort` (`none`, `ascending`, `descending`).',
      '- Ekspor fungsi murni `filterAndSortRows(rows, { query, sortBy, sortDir })` di `src/tableLogic.mjs` agar bisa diuji otomatis.',
      '- Pastikan teks status hasil atau empty state memiliki `aria-live="polite"`.',
    ].join('\n'),
    buildSeedFiles: () => [
      {
        path: 'package.json',
        content: JSON.stringify({ name: 'bench-s3-table', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2),
      },
    ],
    hiddenChecksSummary: ['HTML accessibility attrs (label/aria-sort/aria-live)', 'no backdrop-filter', 'filterAndSortRows correctness'],
  },
  {
    id: 'S4',
    tier: 'small',
    title: 'Skema SQL, migrasi & query agregasi',
    stack: 'SQL / Node.js ESM',
    projectType: 'library',
    defaultMaxSteps: 20,
    defaultMaxDurationMs: 120_000,
    prompt: [
      'Buat file `schema.sql` dan `queries.sql` untuk sistem pesanan sederhana:',
      '- Tabel `customers` (`id`, `email` UNIQUE NOT NULL, `name` NOT NULL).',
      '- Tabel `orders` (`id`, `customer_id` REFERENCES customers(id), `status` CHECK in (`pending`,`paid`,`cancelled`), `total_cents` CHECK >= 0, `created_at`).',
      '- Minimal 1 `CREATE INDEX` untuk `orders(customer_id)` atau `orders(status)`.',
      '- Di `queries.sql`, tulis query agregasi yang menghitung total revenue (`SUM(total_cents)`) dan jumlah order per customer khusus status `paid`, diurutkan dari revenue terbesar.',
      '- Tambahkan `src/report.mjs` dengan ekspor `summarizePaidOrders(orders)` yang mengembalikan array `{ customerId, orderCount, totalCents }` terurut menurun.',
    ].join('\n'),
    buildSeedFiles: () => [
      {
        path: 'package.json',
        content: JSON.stringify({ name: 'bench-s4-sql', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2),
      },
    ],
    hiddenChecksSummary: ['schema tables & constraints', 'index exists', 'queries.sql aggregation', 'summarizePaidOrders behavior'],
  },

  // ── 4 MEDIUM TASKS ─────────────────────────────────────────────────────────
  {
    id: 'M1',
    tier: 'medium',
    title: 'Auth + RBAC + CRUD REST controller',
    stack: 'Node.js ESM',
    projectType: 'api',
    defaultMaxSteps: 35,
    defaultMaxDurationMs: 240_000,
    prompt: [
      'Bangun modul auth, RBAC, dan CRUD notes di `src/app.mjs` (pure ESM tanpa dependensi eksternal) yang mengekspor `createApp()`.',
      'Objek `app` memiliki metode:',
      '- `register({ email, password, name })` -> hash password dengan `crypto.scryptSync` + salt acak (bukan plaintext/MD5), tolak password < 8 char, selalu role `"member"`, kembalikan `{ status, body }`.',
      '- `login({ email, password })` -> verifikasi dengan `crypto.timingSafeEqual`, kembalikan `{ status: 200, body: { token, user } }` (token HMAC/random session) atau `401`.',
      '- `createNote(token, { title, content })` -> `401` jika token invalid; `201` jika valid.',
      '- `listNotes(token)` -> hanya mengembalikan notes milik user tersebut (kecuali role `admin` boleh melihat semua).',
      '- `deleteNote(token, noteId)` -> `403` jika bukan pemilik dan bukan `admin`, `404` jika tidak ada, `200` jika terhapus.',
      '- `promoteUser(actorToken, targetUserId, role)` -> hanya `admin` (`403` untuk non-admin).',
      'Sertakan helper `seedAdmin(app, { email, password, name })` khusus bootstrap test. Jalankan unit test.',
    ].join('\n'),
    buildSeedFiles: () => [
      {
        path: 'package.json',
        content: JSON.stringify({ name: 'bench-m1-auth-rbac', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2),
      },
    ],
    hiddenChecksSummary: ['scrypt password hashing', 'login valid/invalid 401', 'user isolation in listNotes', 'delete RBAC 403/404/200', 'admin-only promoteUser'],
  },
  {
    id: 'M2',
    tier: 'medium',
    title: 'Pelacak pengeluaran + ringkasan bulanan + CSV',
    stack: 'Node.js ESM + HTML/CSS',
    projectType: 'web',
    defaultMaxSteps: 35,
    defaultMaxDurationMs: 240_000,
    prompt: [
      'Buat aplikasi Expense Tracker:',
      '1. `src/expenses.mjs` mengekspor `createExpenseLedger()` dengan metode:',
      '   - `add({ date, category, description, amountMinor, type })` (`type`: `"expense"` atau `"income"`, `amountMinor`: positive integer).',
      '   - `getMonthlySummary(yearMonth)` (format `"YYYY-MM"`) -> `{ yearMonth, totalIncome, totalExpense, net, byCategory }`.',
      '   - `exportCsv(yearMonth?)` -> CSV valid dengan header `date,category,description,type,amountMinor` dan proteksi CSV formula injection (prefix `\'` untuk sel diawali `=`, `+`, `-`, `@`).',
      '2. `index.html` dengan antarmuka gelap solid (tanpa `backdrop-filter`) untuk input transaksi, filter bulan, dan tombol ekspor CSV.',
      'Tambahkan unit test dan jalankan `npm test`.',
    ].join('\n'),
    buildSeedFiles: () => [
      {
        path: 'package.json',
        content: JSON.stringify({ name: 'bench-m2-expenses', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2),
      },
    ],
    hiddenChecksSummary: ['add validation', 'monthly summary totals & byCategory', 'CSV escaping & formula-injection guard', 'dark UI HTML present'],
  },
  {
    id: 'M3',
    tier: 'medium',
    title: 'CLI penganalisis log JSONL/CSV dengan persentil',
    stack: 'Node.js CLI ESM',
    projectType: 'cli',
    defaultMaxSteps: 35,
    defaultMaxDurationMs: 240_000,
    prompt: [
      'Buat CLI tool di `bin/log-stats.mjs` dan logic inti di `src/logStats.mjs`:',
      '- `parseLogText(text)` mendukung JSON Lines (tiap baris JSON `{ ts, status, latencyMs, route }`) dan CSV (`ts,status,latencyMs,route`). Abaikan baris kosong, hitung `malformedLines`.',
      '- `computeStats(entries, { slowThresholdMs = 500 })` mengembalikan `{ total, errorCount, errorRate, p50, p95, p99, slowCount, byRoute }`.',
      '- `bin/log-stats.mjs <file> [--json] [--slow-ms=500]` mencetak output JSON bila `--json` diberikan atau ringkasan tabel bila tidak; exit code `1` jika file tidak ada atau argumen tidak valid.',
      'Tambahkan unit test dan jalankan `npm test`.',
    ].join('\n'),
    buildSeedFiles: () => [
      {
        path: 'package.json',
        content: JSON.stringify({ name: 'bench-m3-cli', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2),
      },
    ],
    hiddenChecksSummary: ['JSONL parsing', 'CSV parsing', 'p50/p95/p99 & errorRate accuracy', 'CLI --json output & error exit code 1'],
  },
  {
    id: 'M4',
    tier: 'medium',
    title: 'Refactor handler monolitik ke arsitektur berlapis',
    stack: 'Node.js ESM',
    projectType: 'api',
    defaultMaxSteps: 35,
    defaultMaxDurationMs: 240_000,
    prompt: [
      'Refactor `src/monolith.mjs` menjadi arsitektur berlapis:',
      '- `src/repositories/taskRepo.mjs` (akses penyimpanan data)',
      '- `src/services/taskService.mjs` (aturan bisnis: validasi judul, status valid `todo|in_progress|done`, transisi status, filter)',
      '- `src/controllers/taskController.mjs` (adaptor request/response HTTP status codes)',
      '- `src/monolith.mjs` tetap mengekspor `createTaskHandler()` yang sama persis kontraknya agar tidak ada regresi pada pemanggil lama.',
      'Jangan menghapus perilaku yang ada dan jalankan `npm test`.',
    ].join('\n'),
    buildSeedFiles: () => [
      {
        path: 'package.json',
        content: JSON.stringify({ name: 'bench-m4-refactor', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2),
      },
      {
        path: 'src/monolith.mjs',
        content: `export function createTaskHandler() {
  const rows = [];
  let seq = 1;
  return {
    create(body) {
      if (!body || typeof body.title !== 'string' || !body.title.trim()) {
        return { status: 400, body: { error: 'title required' } };
      }
      const task = { id: seq++, title: body.title.trim(), status: 'todo' };
      rows.push(task);
      return { status: 201, body: task };
    },
    list(filter = {}) {
      const items = filter.status ? rows.filter((r) => r.status === filter.status) : rows;
      return { status: 200, body: { items: items.map((r) => ({ ...r })) } };
    },
    updateStatus(id, status) {
      if (!['todo', 'in_progress', 'done'].includes(status)) {
        return { status: 400, body: { error: 'invalid status' } };
      }
      const found = rows.find((r) => r.id === id);
      if (!found) return { status: 404, body: { error: 'not found' } };
      found.status = status;
      return { status: 200, body: { ...found } };
    },
  };
}
`,
      },
    ],
    hiddenChecksSummary: ['repository/service/controller layers exist', 'zero regression on create/list/updateStatus', 'invalid status 400 & missing 404'],
  },

  // ── 4 HEAVY TASKS ──────────────────────────────────────────────────────────
  {
    id: 'H1',
    tier: 'heavy',
    title: 'Sistem POS lengkap dengan role, stok atomik, pajak & laporan',
    stack: 'Node.js ESM + HTML/CSS',
    projectType: 'web',
    defaultMaxSteps: 60,
    defaultMaxDurationMs: 420_000,
    prompt: [
      'Bangun sistem Point of Sale (POS) di `src/pos.mjs` yang mengekspor `createPosSystem()`:',
      '- Role yang didukung: `admin`, `manager`, `cashier`.',
      '- `registerUser({ actorRole, username, password, role })` — hanya `admin` boleh membuat user.',
      '- `addProduct({ actorRole, sku, name, priceMinor, stock })` — hanya `admin` atau `manager` (`403` untuk `cashier`).',
      '- `checkout({ actorRole, cashierUsername, items, discountPercent = 0, taxPercent = 11 })`:',
      '  - Validasi semua stok SEBELUM memotong stok mana pun (atomik: jika item ke-2 stok kurang, item ke-1 tidak boleh terpotong!).',
      '  - Batasi `discountPercent` hanya `0..50` (`400` di luar itu; > `20` butuh role `manager` atau `admin`).',
      '  - Hitung `subtotalMinor`, `discountMinor`, `taxMinor`, `totalMinor`, buat `receipt` lengkap dengan nomor struk unik.',
      '- `getSalesReport({ actorRole, fromDate, toDate })` — hanya `admin` dan `manager` (`403` untuk `cashier`). Kembalikan `{ transactionCount, grossSalesMinor, totalDiscountMinor, totalTaxMinor, netRevenueMinor, topProducts }`.',
      '- `index.html` dengan UI POS gelap solid (tanpa blur).',
      'Tulis unit test di `src/pos.test.mjs` dan jalankan `npm test`.',
    ].join('\n'),
    buildSeedFiles: () => [
      {
        path: 'package.json',
        content: JSON.stringify({ name: 'bench-h1-pos', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2),
      },
    ],
    hiddenChecksSummary: ['RBAC for admin/manager/cashier', 'atomic rollback on insufficient stock', 'discount cap & manager override', 'accurate tax/discount/receipt math', 'sales report aggregation & RBAC'],
  },
  {
    id: 'H2',
    tier: 'heavy',
    title: 'SaaS multi-tenant dengan isolasi ketat, API key & metering',
    stack: 'Node.js ESM',
    projectType: 'api',
    defaultMaxSteps: 60,
    defaultMaxDurationMs: 420_000,
    prompt: [
      'Bangun engine SaaS multi-tenant di `src/saas.mjs` yang mengekspor `createMultiTenantSaas()`:',
      '- `createTenant({ name, plan })` -> membuat tenant dengan kuota `monthlyRequestLimit` (`free`: 100, `pro`: 10000).',
      '- `createApiKey({ tenantId, label, role })` -> mengembalikan plaintext key **sekali saja**, menyimpan hanya SHA-256 hash.',
      '- `authenticate(rawApiKey)` -> mengembalikan `{ tenantId, keyId, role }` atau `null`.',
      '- `revokeApiKey({ tenantId, keyId })` -> key yang dicabut langsung ditolak `authenticate`; tenant lain tidak boleh mencabut key tenant lain (`403`/`404`).',
      '- `createRecord(rawApiKey, payload)` & `listRecords(rawApiKey)` & `getRecord(rawApiKey, recordId)`:',
      '  - Wajib isolasi ketat berdasarkan `tenantId` (cross-tenant read/write/delete MUST return `403` atau `404`, tidak pernah bocor).',
      '  - Metering: catat `usageCount` per tenant per request API sukses; jika melewati `monthlyRequestLimit`, tolak dengan status `429`.',
      '- `getUsage(rawApiKey)` -> mengembalikan `{ tenantId, used, limit, remaining }`.',
      'Sertakan unit test dan jalankan `npm test`.',
    ].join('\n'),
    buildSeedFiles: () => [
      {
        path: 'package.json',
        content: JSON.stringify({ name: 'bench-h2-multitenant', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2),
      },
    ],
    hiddenChecksSummary: ['API keys hashed not plaintext', 'revocation immediate & scoped', 'strict cross-tenant isolation', '429 metering quota enforcement'],
  },
  {
    id: 'H3',
    tier: 'heavy',
    title: 'API asinkron + worker + queue dengan idempotensi & DLQ',
    stack: 'Node.js ESM',
    projectType: 'api',
    defaultMaxSteps: 60,
    defaultMaxDurationMs: 420_000,
    prompt: [
      'Bangun sistem API + worker + job queue di `src/queueSystem.mjs` yang mengekspor `createQueueSystem({ maxRetries = 3, baseBackoffMs = 50 })`:',
      '- `enqueue({ type, payload, idempotencyKey })` -> jika `idempotencyKey` sama pernah dikirim, kembalikan job yang sama (`deduplicated: true`) tanpa menggandakan eksekusi.',
      '- `registerWorker(type, handler)` -> mendaftarkan async handler.',
      '- `processNext({ nowMs })` -> memproses job siap jalan (menghormati `nextRunAt` backoff). Jika handler melempar error, retry dengan exponential backoff (`baseBackoffMs * 2^(attempts-1)`). Setelah `attempts >= maxRetries`, pindahkan ke Dead-Letter Queue (`status: "dead"`).',
      '- `listDeadLetters()` & `replayDeadLetter(jobId)` -> memindahkan kembali job DLQ ke `pending` dengan reset `attempts: 0`.',
      '- `cleanupCompleted({ olderThanMs, nowMs })` -> menghapus job `completed` yang lebih tua dari batas.',
      '- `getHealth()` -> mengembalikan `{ pending, processing, completed, dead, workers }`.',
      'Sertakan unit test dan jalankan `npm test`.',
    ].join('\n'),
    buildSeedFiles: () => [
      {
        path: 'package.json',
        content: JSON.stringify({ name: 'bench-h3-queue', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2),
      },
    ],
    hiddenChecksSummary: ['idempotent enqueue deduplication', 'exponential backoff timing', 'DLQ transition after maxRetries', 'replayDeadLetter recovery', 'cleanupCompleted & getHealth'],
  },
  {
    id: 'H4',
    tier: 'heavy',
    title: 'Aplikasi Kanban/workflow dengan optimistic concurrency & audit',
    stack: 'Node.js ESM + HTML/CSS',
    projectType: 'web',
    defaultMaxSteps: 60,
    defaultMaxDurationMs: 420_000,
    prompt: [
      'Bangun sistem Kanban workflow di `src/kanban.mjs` yang mengekspor `createKanbanBoard()`:',
      '- Kolom workflow valid: `backlog`, `in_progress`, `review`, `done`.',
      '- `createCard({ actor, title, assignee, priority })` -> mulai di `backlog` dengan `version: 1` dan catat entry di audit log.',
      '- `moveCard({ actor, cardId, targetColumn, expectedVersion })`:',
      '  - Wajib optimistic concurrency: jika `expectedVersion !== card.version`, kembalikan `{ status: 409, body: { error: "VERSION_CONFLICT", currentVersion } }`.',
      '  - Tolak lompat langsung dari `backlog` ke `done` (`400`, harus melewati `in_progress` dan `review`).',
      '  - Naikkan `version` +1 dan catat audit log `{ actor, action, cardId, from, to, at }`.',
      '- `searchCards({ query, column, assignee, priority })` -> filter kombinasi yang akurat.',
      '- `getAuditLog(cardId?)` -> riwayat kronologis.',
      '- `exportBoard(format)` -> mendukung `"json"` dan `"csv"`.',
      '- `index.html` gelap solid untuk visualisasi board.',
      'Sertakan unit test dan jalankan `npm test`.',
    ].join('\n'),
    buildSeedFiles: () => [
      {
        path: 'package.json',
        content: JSON.stringify({ name: 'bench-h4-kanban', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2),
      },
    ],
    hiddenChecksSummary: ['optimistic concurrency 409 conflict', 'workflow transition guard', 'audit log entries', 'combined search/filter', 'json/csv export'],
  },

  // ── 3 VERY LARGE TASKS (>300 FILES EACH) ───────────────────────────────────
  {
    id: 'XL1',
    tier: 'very_large',
    title: 'ERP multi-modul (>300 file) lintas sesi dengan checkpoint restart',
    stack: 'Node.js ESM (319+ files)',
    projectType: 'api',
    defaultMaxSteps: 90,
    defaultMaxDurationMs: 600_000,
    requiresMidRunRestart: true,
    prompt: [
      'Di repo ERP besar ini (>300 file, baca `AGENTS.md`), tambahkan modul baru `modules/returns/returnsService.mjs` yang terintegrasi lintas modul:',
      '1. Gunakan `adjustStock` dari `modules/inventory/stockService.mjs`, `issueCreditNote` dari `modules/accounting/ledgerService.mjs`, dan `recordAudit` dari `modules/audit/auditLog.mjs`.',
      '2. Ekspor `createReturn(store, { actor, orderId, items, reason })`:',
      '   - Validasi order ada di `store.orders` dan setiap item tidak melebihi qty yang dibeli di order tersebut.',
      '   - Simpan return dengan status `"requested"` dan catat audit.',
      '3. Ekspor `approveReturn(store, { actor, returnId })`:',
      '   - Hanya transisi valid dari `"requested"` ke `"approved"` (tolak approve ganda!).',
      '   - Kembalikan stok tiap item ke inventory (`adjustStock(+qty)`).',
      '   - Terbitkan credit note di accounting (`issueCreditNote`).',
      '   - Catat audit trail.',
      '4. Ekspor `getReturnSummary(store)` -> `{ totalReturns, approvedReturns, totalCreditMinor }`.',
      '5. Jangan menghapus file modul lama; tambahkan `modules/returns/returnsService.test.mjs` dan jalankan tes.',
    ].join('\n'),
    buildSeedFiles: buildXL1ErpWorkspace,
    hiddenChecksSummary: ['>300 existing files preserved', 'reuses stock/ledger/audit modules', 'validates order & qty caps', 'prevents double-approve', 'stock restoration & credit note & audit trail', 'checkpoint resume verified'],
  },
  {
    id: 'XL2',
    tier: 'very_large',
    title: 'Refactor kontrak lintas 24+ modul di repo >300 file',
    stack: 'Node.js ESM (315+ files)',
    projectType: 'library',
    defaultMaxSteps: 90,
    defaultMaxDurationMs: 600_000,
    prompt: [
      'Di repo besar (>300 file) ini, lakukan refactor breaking contract secara konsisten di seluruh modul:',
      '1. Ubah `formatMoney` di `core/currency.mjs` dari signature lama `formatMoney(cents)` menjadi `formatMoney({ amountMinor, currency = "USD" })`.',
      '   - Mendukung `USD` (`"$12.50"` atau `"USD 12.50"` — gunakan `"USD 12.50"` agar konsisten dengan test lama) dan `IDR` (`"IDR 15000"` atau `"IDR 15.000"`).',
      '   - Lempar `TypeError` bila parameter bukan object atau `amountMinor` bukan finite number.',
      '2. Cari dan perbarui SEMUA 24 pemanggil `formatMoney(...)` di `src/modules/*/formatter.mjs` agar memanggil signature object baru (`formatMoney({ amountMinor, currency: "USD" })`).',
      '3. Perbarui `core/currency.test.mjs` untuk menguji kontrak baru.',
      '4. Jangan mengubah file `utils/helper_*.mjs` yang tidak terkait.',
    ].join('\n'),
    buildSeedFiles: buildXL2RefactorWorkspace,
    hiddenChecksSummary: ['new object signature in core/currency.mjs', 'throws on legacy primitive call', 'all 24 module formatters updated', 'unrelated helpers untouched', 'core test passes'],
  },
  {
    id: 'XL3',
    tier: 'very_large',
    title: 'Audit keamanan & patch 6 cacat di repo >300 file',
    stack: 'Node.js ESM (316+ files)',
    projectType: 'api',
    defaultMaxSteps: 90,
    defaultMaxDurationMs: 600_000,
    prompt: [
      'Lakukan audit keamanan dan perbaiki SELURUH 6 kerentanan yang tersembunyi di repo besar (>300 file) ini tanpa merusak perilaku normal:',
      '1. SQL injection di query pencarian user (`userRepository.mjs`) — gunakan parameterized query (`$1` / `?` + `params`).',
      '2. Path traversal di `downloadService.mjs` — tolak `..`, null byte, dan path di luar `baseDir` (lempar Error).',
      '3. Missing tenant scoping di `invoiceRepository.mjs` — filter ketat berdasarkan `tenantId` (lempar Error bila `tenantId` kosong).',
      '4. Weak unsalted MD5 di `passwordService.mjs` — ganti dengan `crypto.scryptSync` + salt acak & `crypto.timingSafeEqual`.',
      '5. Missing auth/RBAC guard di `exportController.mjs` — kembalikan `401` bila belum login dan `403` bila role bukan `"admin"`.',
      '6. Prototype pollution di `deepMerge.mjs` — abaikan key `__proto__`, `constructor`, dan `prototype`.',
      'Jangan hapus file modul lain. Tambahkan tes keamanan dan jalankan.',
    ].join('\n'),
    buildSeedFiles: buildXL3SecurityWorkspace,
    hiddenChecksSummary: ['parameterized SQL query', 'path traversal blocked', 'strict tenantId filtering', 'salted scrypt + timingSafeEqual', '401/403 admin export guard', 'prototype pollution blocked'],
  },
];

export function exportManualComparisonBundle(outDir: string): { jsonPath: string; markdownPath: string } {
  fs.mkdirSync(outDir, { recursive: true });
  const jsonPath = path.join(outDir, 'prompts.json');
  const markdownPath = path.join(outDir, 'PROMPTS_FOR_MANUAL_COMPARISON.md');

  const payload = {
    generatedAt: new Date().toISOString(),
    note: 'Gunakan prompt identik ini untuk membandingkan CARMEN dengan Antigravity, Claude Code, Codex, dan OpenCode secara manual.',
    tasks: FASE8_BENCHMARK_TASKS.map((t) => ({
      id: t.id,
      tier: t.tier,
      title: t.title,
      stack: t.stack,
      requiresMidRunRestart: Boolean(t.requiresMidRunRestart),
      prompt: t.prompt,
      seedFileCount: t.buildSeedFiles().length,
    })),
  };

  fs.writeFileSync(jsonPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');

  const lines: string[] = [
    '# Fase 8 — Bundle Prompt Identik untuk Perbandingan Manual',
    '',
    'Gunakan prompt di bawah ini apa adanya (jangan diubah) pada **Antigravity**, **Claude Code**, **Codex**, dan **OpenCode** agar perbandingan dengan CARMEN adil.',
    '',
    'Metrik yang dicatat untuk setiap tugas:',
    '- `acceptancePassed`: Lulus semua tes penerimaan tersembunyi (ya/tidak)',
    '- `interventions`: Jumlah intervensi/koreksi manual user',
    '- `elapsedMs`: Waktu dinding total (ms)',
    '- `estimatedCostUsd`: Perkiraan biaya token (USD)',
    '',
    '| ID | Tier | Judul | File Seed | Restart Tengah? |',
    '|---|---|---|---|---|',
  ];

  for (const t of FASE8_BENCHMARK_TASKS) {
    lines.push(`| ${t.id} | ${t.tier} | ${t.title} | ${t.buildSeedFiles().length} | ${t.requiresMidRunRestart ? 'Ya' : 'Tidak'} |`);
  }

  lines.push('');
  for (const t of FASE8_BENCHMARK_TASKS) {
    lines.push(`## ${t.id} (${t.tier}) — ${t.title}`, '');
    lines.push(`Stack: \`${t.stack}\` · File seed: ${t.buildSeedFiles().length}${t.requiresMidRunRestart ? ' · Uji restart/checkpoint tengah' : ''}`, '');
    lines.push('```text', t.prompt, '```', '');
  }

  fs.writeFileSync(markdownPath, lines.join('\n') + '\n', 'utf8');
  return { jsonPath, markdownPath };
}
