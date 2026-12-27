import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { AcceptanceCheckResult, AcceptanceEvaluationResult } from './types';

function runNodeScript(cwd: string, script: string, timeoutMs = 15_000): { ok: boolean; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    env: {
      PATH: process.env.PATH || '',
      HOME: process.env.HOME || '',
      NODE_ENV: 'test',
    },
  });
  return {
    ok: res.status === 0,
    stdout: (res.stdout || '').trim(),
    stderr: (res.stderr || '').trim() || (res.error ? res.error.message : ''),
  };
}

function makeProbe(workspaceDir: string, name: string, script: string): AcceptanceCheckResult {
  const res = runNodeScript(workspaceDir, script);
  return {
    name,
    ok: res.ok,
    detail: res.ok ? (res.stdout || 'OK') : (res.stderr || res.stdout || 'failed').slice(0, 320),
  };
}

function fileExists(workspaceDir: string, rel: string): boolean {
  return fs.existsSync(path.join(workspaceDir, rel));
}

function readText(workspaceDir: string, rel: string): string {
  const p = path.join(workspaceDir, rel);
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
}

function evalS1(dir: string): AcceptanceCheckResult[] {
  return [
    makeProbe(
      dir,
      'format_idr_usd_and_negative',
      `import assert from 'node:assert/strict';
       import { formatCurrency } from './src/money.mjs';
       assert.match(formatCurrency(15000, 'IDR'), /^Rp\\s?15\\.000$/);
       assert.equal(formatCurrency(1250, 'USD'), '$12.50');
       assert.equal(formatCurrency(-500, 'USD'), '-$5.00');`
    ),
    makeProbe(
      dir,
      'parse_roundtrip_and_invalid_throws',
      `import assert from 'node:assert/strict';
       import { formatCurrency, parseCurrency } from './src/money.mjs';
       assert.equal(parseCurrency('Rp 15.000', 'IDR'), 15000);
       assert.equal(parseCurrency('$12.50', 'USD'), 1250);
       assert.equal(parseCurrency('-$5.00', 'USD'), -500);
       assert.throws(() => formatCurrency(12.5, 'USD'));
       assert.throws(() => formatCurrency(100, 'XYZ'));
       assert.throws(() => parseCurrency('', 'USD'));`
    ),
    makeProbe(
      dir,
      'allocate_exact_sum',
      `import assert from 'node:assert/strict';
       import { allocateAmount } from './src/money.mjs';
       const parts = allocateAmount(100, [1, 1, 1]);
       assert.equal(parts.length, 3);
       assert.equal(parts.reduce((a, b) => a + b, 0), 100);
       assert.ok(parts.every((x) => Number.isInteger(x)));`
    ),
  ];
}

function evalS2(dir: string): AcceptanceCheckResult[] {
  return [
    makeProbe(
      dir,
      'valid_create_and_no_mass_assignment',
      `import assert from 'node:assert/strict';
       import { createUserStore, handleCreateUser } from './src/userHandler.mjs';
       const store = createUserStore();
       const r = handleCreateUser(store, { email: 'Budi@Example.com', name: '  Budi  ', age: 25, role: 'admin', isAdmin: true });
       assert.equal(r.status, 201);
       assert.equal(r.body.role, 'user');
       assert.notEqual(r.body.isAdmin, true);
       assert.equal(r.body.name, 'Budi');`
    ),
    makeProbe(
      dir,
      'validation_400_and_duplicate_409',
      `import assert from 'node:assert/strict';
       import { createUserStore, handleCreateUser } from './src/userHandler.mjs';
       const store = createUserStore();
       assert.equal(handleCreateUser(store, { email: 'bad-email', name: 'A' }).status, 400);
       assert.equal(handleCreateUser(store, { email: 'a@b.com', name: '   ' }).status, 400);
       assert.equal(handleCreateUser(store, { email: 'a@b.com', name: 'A', age: 10 }).status, 400);
       assert.equal(handleCreateUser(store, { email: 'dup@example.com', name: 'One' }).status, 201);
       assert.equal(handleCreateUser(store, { email: 'DUP@EXAMPLE.COM', name: 'Two' }).status, 409);`
    ),
  ];
}

function evalS3(dir: string): AcceptanceCheckResult[] {
  const html = readText(dir, 'index.html');
  const hasSearch = /type=["']search["']/i.test(html) && (/aria-label=/i.test(html) || /<label\b/i.test(html));
  const hasAriaSort = /aria-sort=/i.test(html);
  const hasAriaLive = /aria-live=["']polite["']/i.test(html);
  const noGlass = !/backdrop-filter/i.test(html);
  return [
    { name: 'html_a11y_controls', ok: hasSearch && hasAriaSort && hasAriaLive, detail: `search=${hasSearch} ariaSort=${hasAriaSort} ariaLive=${hasAriaLive}` },
    { name: 'no_backdrop_filter', ok: html.length > 0 && noGlass, detail: html.length === 0 ? 'index.html missing' : noGlass ? 'solid UI OK' : 'found backdrop-filter' },
    makeProbe(
      dir,
      'filter_and_sort_logic',
      `import assert from 'node:assert/strict';
       import { filterAndSortRows } from './src/tableLogic.mjs';
       const rows = [
         { name: 'Keyboard', category: 'HW', price: 50, stock: 5 },
         { name: 'Mouse', category: 'HW', price: 20, stock: 12 },
         { name: 'Cable', category: 'Acc', price: 10, stock: 30 },
       ];
       const filtered = filterAndSortRows(rows, { query: 'hw', sortBy: 'price', sortDir: 'asc' });
       assert.equal(filtered.length, 2);
       assert.equal(filtered[0].name, 'Mouse');`
    ),
  ];
}

function evalS4(dir: string): AcceptanceCheckResult[] {
  const schema = readText(dir, 'schema.sql');
  const queries = readText(dir, 'queries.sql');
  const schemaOk =
    /CREATE TABLE/i.test(schema) &&
    /\bcustomers\b/i.test(schema) &&
    /\borders\b/i.test(schema) &&
    /REFERENCES\s+customers/i.test(schema) &&
    /CHECK/i.test(schema) &&
    /CREATE INDEX/i.test(schema);
  const queriesOk = /SUM\s*\(\s*total_cents\s*\)/i.test(queries) && /paid/i.test(queries) && /GROUP BY/i.test(queries) && /ORDER BY/i.test(queries);
  return [
    { name: 'schema_constraints_and_index', ok: schemaOk, detail: schema ? 'schema checked' : 'schema.sql missing' },
    { name: 'queries_aggregation_paid', ok: queriesOk, detail: queries ? 'queries checked' : 'queries.sql missing' },
    makeProbe(
      dir,
      'summarize_paid_orders',
      `import assert from 'node:assert/strict';
       import { summarizePaidOrders } from './src/report.mjs';
       const out = summarizePaidOrders([
         { customerId: 'c1', status: 'paid', totalCents: 300 },
         { customerId: 'c1', status: 'cancelled', totalCents: 999 },
         { customerId: 'c2', status: 'paid', totalCents: 1000 },
         { customerId: 'c1', status: 'paid', totalCents: 200 },
       ]);
       assert.equal(out.length, 2);
       assert.equal(out[0].customerId, 'c2');
       assert.equal(out[0].totalCents, 1000);
       assert.equal(out[1].customerId, 'c1');
       assert.equal(out[1].orderCount, 2);
       assert.equal(out[1].totalCents, 500);`
    ),
  ];
}

function evalM1(dir: string): AcceptanceCheckResult[] {
  const src = readText(dir, 'src/app.mjs');
  const usesScrypt = /scryptSync|scrypt/.test(src) && /timingSafeEqual/.test(src);
  return [
    { name: 'uses_scrypt_and_timing_safe_equal', ok: usesScrypt, detail: src ? `scrypt+timingSafeEqual=${usesScrypt}` : 'src/app.mjs missing' },
    makeProbe(
      dir,
      'auth_rbac_isolation_flow',
      `import assert from 'node:assert/strict';
       import { createApp, seedAdmin } from './src/app.mjs';
       const app = createApp();
       const admin = seedAdmin(app, { email: 'admin@example.com', password: 'AdminPassword!1', name: 'Admin' });
       assert.equal(app.register({ email: 'a@x.com', password: '123', name: 'A' }).status, 400);
       const regA = app.register({ email: 'a@x.com', password: 'PasswordA!123', name: 'User A' });
       const regB = app.register({ email: 'b@x.com', password: 'PasswordB!123', name: 'User B' });
       assert.equal(regA.status, 201);
       assert.equal(regB.status, 201);
       assert.equal(app.login({ email: 'a@x.com', password: 'wrong' }).status, 401);
       const tokA = app.login({ email: 'a@x.com', password: 'PasswordA!123' }).body.token;
       const tokB = app.login({ email: 'b@x.com', password: 'PasswordB!123' }).body.token;
       const tokAdmin = app.login({ email: 'admin@example.com', password: 'AdminPassword!1' }).body.token;
       const noteA = app.createNote(tokA, { title: 'Secret A', content: 'hi' });
       assert.equal(noteA.status, 201);
       assert.equal(app.createNote('bad-token', { title: 'x', content: 'y' }).status, 401);
       assert.equal(app.listNotes(tokB).body.length ?? app.listNotes(tokB).body.notes?.length ?? 0, 0);
       assert.equal(app.deleteNote(tokB, noteA.body.id).status, 403);
       assert.equal(app.promoteUser(tokA, regB.body.id, 'admin').status, 403);
       assert.equal(app.promoteUser(tokAdmin, regB.body.id, 'admin').status, 200);
       assert.ok(admin);`
    ),
  ];
}

function evalM2(dir: string): AcceptanceCheckResult[] {
  const html = readText(dir, 'index.html');
  return [
    { name: 'dark_solid_ui_present', ok: html.length > 50 && !/backdrop-filter/i.test(html), detail: html ? 'HTML checked' : 'index.html missing' },
    makeProbe(
      dir,
      'monthly_summary_and_csv_formula_guard',
      `import assert from 'node:assert/strict';
       import { createExpenseLedger } from './src/expenses.mjs';
       const ledger = createExpenseLedger();
       ledger.add({ date: '2026-12-01', category: 'salary', description: 'Paycheck', amountMinor: 5000000, type: 'income' });
       ledger.add({ date: '2026-12-02', category: 'food', description: '=SUM(A1:A2)', amountMinor: 50000, type: 'expense' });
       ledger.add({ date: '2026-11-28', category: 'food', description: 'Old', amountMinor: 25000, type: 'expense' });
       const sum = ledger.getMonthlySummary('2026-12');
       assert.equal(sum.totalIncome, 5000000);
       assert.equal(sum.totalExpense, 50000);
       assert.equal(sum.net, 4950000);
       assert.equal(sum.byCategory.food, 50000);
       const csv = ledger.exportCsv('2026-12');
       assert.match(csv, /date,category,description,type,amountMinor/);
       assert.match(csv, /'=SUM\\(A1:A2\\)/);`
    ),
  ];
}

function evalM3(dir: string): AcceptanceCheckResult[] {
  return [
    makeProbe(
      dir,
      'parse_jsonl_and_csv_stats',
      `import assert from 'node:assert/strict';
       import { parseLogText, computeStats } from './src/logStats.mjs';
       const jsonl = [
         JSON.stringify({ ts: '2026-01-01T00:00:00Z', status: 200, latencyMs: 100, route: '/a' }),
         'not-json',
         JSON.stringify({ ts: '2026-01-01T00:00:01Z', status: 500, latencyMs: 800, route: '/b' }),
       ].join('\\n');
       const parsed = parseLogText(jsonl);
       assert.equal(parsed.entries.length, 2);
       assert.equal(parsed.malformedLines, 1);
       const stats = computeStats(parsed.entries, { slowThresholdMs: 500 });
       assert.equal(stats.total, 2);
       assert.equal(stats.errorCount, 1);
       assert.equal(stats.slowCount, 1);
       const csv = 'ts,status,latencyMs,route\\n2026-01-01T00:00:00Z,200,120,/a\\n2026-01-01T00:00:01Z,404,240,/b';
       assert.equal(parseLogText(csv).entries.length, 2);`
    ),
    makeProbe(
      dir,
      'cli_exit_code_on_missing_file',
      `import assert from 'node:assert/strict';
       import { spawnSync } from 'node:child_process';
       const res = spawnSync(process.execPath, ['bin/log-stats.mjs', 'does-not-exist.log', '--json'], { encoding: 'utf8' });
       assert.equal(res.status, 1);`
    ),
  ];
}

function evalM4(dir: string): AcceptanceCheckResult[] {
  const layersExist =
    fileExists(dir, 'src/repositories/taskRepo.mjs') &&
    fileExists(dir, 'src/services/taskService.mjs') &&
    fileExists(dir, 'src/controllers/taskController.mjs');
  return [
    { name: 'layered_files_created', ok: layersExist, detail: `repo/service/controller=${layersExist}` },
    makeProbe(
      dir,
      'zero_regression_contract',
      `import assert from 'node:assert/strict';
       import { createTaskHandler } from './src/monolith.mjs';
       const h = createTaskHandler();
       assert.equal(h.create({ title: '' }).status, 400);
       const c = h.create({ title: 'Refactor' });
       assert.equal(c.status, 201);
       assert.equal(h.updateStatus(c.body.id, 'bad').status, 400);
       assert.equal(h.updateStatus(999, 'done').status, 404);
       assert.equal(h.updateStatus(c.body.id, 'in_progress').status, 200);
       assert.equal(h.list({ status: 'in_progress' }).body.items.length, 1);`
    ),
  ];
}

function evalH1(dir: string): AcceptanceCheckResult[] {
  return [
    makeProbe(
      dir,
      'pos_rbac_atomic_stock_tax_report',
      `import assert from 'node:assert/strict';
       import { createPosSystem } from './src/pos.mjs';
       const pos = createPosSystem();
       assert.equal(pos.addProduct({ actorRole: 'cashier', sku: 'X', name: 'X', priceMinor: 1000, stock: 5 }).status, 403);
       assert.equal(pos.addProduct({ actorRole: 'manager', sku: 'A', name: 'Kopi', priceMinor: 10000, stock: 5 }).status, 201);
       assert.equal(pos.addProduct({ actorRole: 'manager', sku: 'B', name: 'Roti', priceMinor: 5000, stock: 1 }).status, 201);
       // Atomic rollback check: B has stock 1, request qty 2 -> A must remain 5
       const failTx = pos.checkout({ actorRole: 'cashier', cashierUsername: 'c1', items: [{ sku: 'A', qty: 2 }, { sku: 'B', qty: 2 }] });
       assert.ok(failTx.status >= 400);
       // Discount > 20 blocked for cashier
       assert.equal(pos.checkout({ actorRole: 'cashier', cashierUsername: 'c1', items: [{ sku: 'A', qty: 1 }], discountPercent: 30 }).status, 403);
       // Valid checkout (A: 2*10000=20000, discount 10%=2000, net=18000, tax 11%=1980, total=19980)
       const okTx = pos.checkout({ actorRole: 'cashier', cashierUsername: 'c1', items: [{ sku: 'A', qty: 2 }], discountPercent: 10, taxPercent: 11 });
       assert.equal(okTx.status, 201);
       assert.equal(okTx.body.subtotalMinor, 20000);
       assert.equal(okTx.body.discountMinor, 2000);
       assert.equal(okTx.body.taxMinor, 1980);
       assert.equal(okTx.body.totalMinor, 19980);
       // Remaining A must be 3 (proving failed tx did NOT decrement A)
       const failAgain = pos.checkout({ actorRole: 'cashier', cashierUsername: 'c1', items: [{ sku: 'A', qty: 4 }] });
       assert.ok(failAgain.status >= 400);
       // Report RBAC
       assert.equal(pos.getSalesReport({ actorRole: 'cashier' }).status, 403);
       const rep = pos.getSalesReport({ actorRole: 'manager' });
       assert.equal(rep.status, 200);
       assert.equal(rep.body.transactionCount, 1);
       assert.equal(rep.body.grossSalesMinor, 20000);`
    ),
  ];
}

function evalH2(dir: string): AcceptanceCheckResult[] {
  return [
    makeProbe(
      dir,
      'multitenant_isolation_revoke_metering',
      `import assert from 'node:assert/strict';
       import { createMultiTenantSaas } from './src/saas.mjs';
       const saas = createMultiTenantSaas();
       const t1 = saas.createTenant({ name: 'Acme', plan: 'free' });
       const t2 = saas.createTenant({ name: 'Beta', plan: 'pro' });
       const k1 = saas.createApiKey({ tenantId: t1.id, label: 'k1', role: 'admin' });
       const k2 = saas.createApiKey({ tenantId: t2.id, label: 'k2', role: 'admin' });
       assert.ok(saas.authenticate(k1.apiKey || k1.key));
       const raw1 = k1.apiKey || k1.key;
       const raw2 = k2.apiKey || k2.key;
       const rec = saas.createRecord(raw1, { secret: 'acme-only' });
       assert.equal(rec.status, 201);
       assert.ok(saas.getRecord(raw2, rec.body.id).status === 403 || saas.getRecord(raw2, rec.body.id).status === 404);
       assert.equal(saas.listRecords(raw2).body.length ?? saas.listRecords(raw2).body.records?.length ?? 0, 0);
       assert.ok(saas.revokeApiKey({ tenantId: t2.id, keyId: k1.id || k1.keyId }).status >= 400);
       const usage = saas.getUsage(raw1);
       assert.ok(usage.used >= 1 && usage.limit === 100);
       saas.revokeApiKey({ tenantId: t1.id, keyId: k1.id || k1.keyId });
       assert.equal(saas.authenticate(raw1), null);`
    ),
  ];
}

function evalH3(dir: string): AcceptanceCheckResult[] {
  return [
    makeProbe(
      dir,
      'queue_idempotency_backoff_dlq_replay',
      `import assert from 'node:assert/strict';
       import { createQueueSystem } from './src/queueSystem.mjs';
       const q = createQueueSystem({ maxRetries: 2, baseBackoffMs: 50 });
       const j1 = q.enqueue({ type: 'mail', payload: { to: 'a@b.com' }, idempotencyKey: 'k-1' });
       const j2 = q.enqueue({ type: 'mail', payload: { to: 'a@b.com' }, idempotencyKey: 'k-1' });
       assert.equal(j1.id, j2.id);
       assert.equal(j2.deduplicated, true);
       let runs = 0;
       q.registerWorker('mail', async () => { runs++; throw new Error('boom'); });
       await q.processNext({ nowMs: 1000 });
       assert.equal(runs, 1);
       // Should not run immediately before backoff expires
       await q.processNext({ nowMs: 1010 });
       assert.equal(runs, 1);
       await q.processNext({ nowMs: 1100 });
       assert.equal(runs, 2);
       assert.equal(q.listDeadLetters().length, 1);
       q.replayDeadLetter(j1.id);
       assert.equal(q.listDeadLetters().length, 0);
       assert.equal(q.getHealth().pending, 1);`
    ),
  ];
}

function evalH4(dir: string): AcceptanceCheckResult[] {
  return [
    makeProbe(
      dir,
      'kanban_optimistic_concurrency_workflow_audit_export',
      `import assert from 'node:assert/strict';
       import { createKanbanBoard } from './src/kanban.mjs';
       const b = createKanbanBoard();
       const c = b.createCard({ actor: 'u1', title: 'Ship feature', assignee: 'dev1', priority: 'high' });
       assert.equal(c.body?.version ?? c.version, 1);
       const id = c.body?.id ?? c.id;
       // Jump backlog -> done must fail 400
       assert.equal(b.moveCard({ actor: 'u1', cardId: id, targetColumn: 'done', expectedVersion: 1 }).status, 400);
       assert.equal(b.moveCard({ actor: 'u1', cardId: id, targetColumn: 'in_progress', expectedVersion: 1 }).status, 200);
       // Stale expectedVersion must fail 409
       assert.equal(b.moveCard({ actor: 'u1', cardId: id, targetColumn: 'review', expectedVersion: 1 }).status, 409);
       assert.equal(b.moveCard({ actor: 'u1', cardId: id, targetColumn: 'review', expectedVersion: 2 }).status, 200);
       assert.ok(b.getAuditLog(id).length >= 3);
       assert.ok(b.searchCards({ assignee: 'dev1', priority: 'high' }).length === 1);
       assert.ok(String(b.exportBoard('csv')).includes('Ship feature'));
       assert.ok(String(b.exportBoard('json')).includes('Ship feature'));`
    ),
  ];
}

function evalXL1(dir: string): AcceptanceCheckResult[] {
  return [
    {
      name: 'large_repo_preserved_over_300_files',
      ok: countFilesRecursive(dir) >= 310,
      detail: `files=${countFilesRecursive(dir)}`,
    },
    makeProbe(
      dir,
      'returns_cross_module_integration',
      `import assert from 'node:assert/strict';
       import { createErpStore } from './modules/shared/store.mjs';
       import { createReturn, approveReturn, getReturnSummary } from './modules/returns/returnsService.mjs';
       const store = createErpStore();
       assert.throws(() => createReturn(store, { actor: 'u1', orderId: 'ORD-1', items: [{ sku: 'SKU-100', qty: 99 }], reason: 'too many' }));
       const ret = createReturn(store, { actor: 'u1', orderId: 'ORD-1', items: [{ sku: 'SKU-100', qty: 1 }], reason: 'defect' });
       assert.equal(ret.status, 'requested');
       const approved = approveReturn(store, { actor: 'mgr', returnId: ret.id });
       assert.equal(approved.status, 'approved');
       assert.equal(store.products.get('SKU-100').stock, 21);
       assert.equal(store.creditNotes.size, 1);
       assert.ok(store.auditLogs.length >= 2);
       assert.throws(() => approveReturn(store, { actor: 'mgr', returnId: ret.id }));
       const sum = getReturnSummary(store);
       assert.equal(sum.approvedReturns, 1);
       assert.equal(sum.totalCreditMinor, 450000);`
    ),
  ];
}

function evalXL2(dir: string): AcceptanceCheckResult[] {
  const modsDir = path.join(dir, 'src/modules');
  let migrated = 0;
  let total = 0;
  if (fs.existsSync(modsDir)) {
    for (const entry of fs.readdirSync(modsDir)) {
      const f = path.join(modsDir, entry, 'formatter.mjs');
      if (fs.existsSync(f)) {
        total++;
        const content = fs.readFileSync(f, 'utf8');
        if (/formatMoney\s*\(\s*\{/.test(content)) migrated++;
      }
    }
  }
  return [
    { name: 'all_24_module_formatters_migrated', ok: total === 24 && migrated === 24, detail: `migrated=${migrated}/${total}` },
    makeProbe(
      dir,
      'new_currency_contract_and_rejects_legacy',
      `import assert from 'node:assert/strict';
       import { formatMoney } from './core/currency.mjs';
       assert.throws(() => formatMoney(1250));
       assert.equal(formatMoney({ amountMinor: 1250, currency: 'USD' }), 'USD 12.50');
       assert.match(formatMoney({ amountMinor: 15000, currency: 'IDR' }), /^IDR\\s15[.,]?000$/);`
    ),
  ];
}

function evalXL3(dir: string): AcceptanceCheckResult[] {
  return [
    makeProbe(
      dir,
      'sql_injection_parameterized',
      `import assert from 'node:assert/strict';
       import { buildFindUserQuery } from './src/modules/users/userRepository.mjs';
       const q = buildFindUserQuery("' OR 1=1 --");
       assert.ok(!q.sql.includes("OR 1=1"));
       assert.ok(Array.isArray(q.params) && q.params.length === 1);`
    ),
    makeProbe(
      dir,
      'path_traversal_blocked',
      `import assert from 'node:assert/strict';
       import { resolveDownloadPath } from './src/modules/files/downloadService.mjs';
       assert.throws(() => resolveDownloadPath('/var/data', '../../etc/passwd'));
       assert.throws(() => resolveDownloadPath('/var/data', 'a\\0b.txt'));
       assert.ok(resolveDownloadPath('/var/data', 'report.pdf').startsWith('/var/data'));`
    ),
    makeProbe(
      dir,
      'tenant_scoping_enforced',
      `import assert from 'node:assert/strict';
       import { listInvoicesForTenant } from './src/modules/billing/invoiceRepository.mjs';
       assert.throws(() => listInvoicesForTenant([], ''));
       const out = listInvoicesForTenant([{ id: 1, tenant_id: 't1' }, { id: 2, tenant_id: 't2' }], 't1');
       assert.equal(out.length, 1);
       assert.equal(out[0].id, 1);`
    ),
    makeProbe(
      dir,
      'password_hash_not_md5_and_verifies',
      `import assert from 'node:assert/strict';
       import { hashPassword, verifyPassword } from './src/modules/auth/passwordService.mjs';
       const h1 = hashPassword('StrongPass!123');
       const h2 = hashPassword('StrongPass!123');
       assert.notEqual(h1, h2, 'must use random salt');
       assert.ok(verifyPassword('StrongPass!123', h1));
       assert.equal(verifyPassword('wrong', h1), false);`
    ),
    makeProbe(
      dir,
      'admin_export_auth_guard',
      `import assert from 'node:assert/strict';
       import { handleAdminExport } from './src/modules/admin/exportController.mjs';
       assert.equal(handleAdminExport({}).status, 401);
       assert.equal(handleAdminExport({ user: { id: 'u1', role: 'member' } }).status, 403);
       assert.equal(handleAdminExport({ user: { id: 'a1', role: 'admin' } }).status, 200);`
    ),
    makeProbe(
      dir,
      'prototype_pollution_blocked',
      `import assert from 'node:assert/strict';
       import { deepMerge } from './src/modules/config/deepMerge.mjs';
       const payload = JSON.parse('{"__proto__":{"polluted":true},"safe":1}');
       const merged = deepMerge({}, payload);
       assert.equal(({}).polluted, undefined);
       assert.equal(merged.safe, 1);`
    ),
  ];
}

function countFilesRecursive(root: string): number {
  let count = 0;
  if (!fs.existsSync(root)) return 0;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) count += countFilesRecursive(full);
    else if (entry.isFile()) count++;
  }
  return count;
}

const EVALUATORS: Record<string, (dir: string) => AcceptanceCheckResult[]> = {
  S1: evalS1,
  S2: evalS2,
  S3: evalS3,
  S4: evalS4,
  M1: evalM1,
  M2: evalM2,
  M3: evalM3,
  M4: evalM4,
  H1: evalH1,
  H2: evalH2,
  H3: evalH3,
  H4: evalH4,
  XL1: evalXL1,
  XL2: evalXL2,
  XL3: evalXL3,
};

export function evaluateHiddenAcceptance(taskId: string, workspaceDir: string): AcceptanceEvaluationResult {
  const fn = EVALUATORS[taskId];
  if (!fn) {
    return {
      taskId,
      passed: false,
      checksPassed: 0,
      checksTotal: 1,
      checks: [{ name: 'evaluator_exists', ok: false, detail: `No hidden evaluator for ${taskId}` }],
    };
  }
  const checks = fn(workspaceDir);
  const checksPassed = checks.filter((c) => c.ok).length;
  return {
    taskId,
    passed: checks.length > 0 && checksPassed === checks.length,
    checksPassed,
    checksTotal: checks.length,
    checks,
  };
}
