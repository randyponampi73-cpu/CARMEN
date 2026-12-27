import type { BenchmarkFile } from '../types';

/**
 * Deterministic generators for the 3 "very_large" (>300 files) benchmark workspaces.
 * Each generator creates >310 realistic ESM modules so context compaction, search,
 * repo mapping, and checkpoint/resume are genuinely exercised.
 */

const ERP_MODULES = [
  'auth',
  'catalog',
  'inventory',
  'sales',
  'purchasing',
  'accounting',
  'hr',
  'reporting',
  'notifications',
  'audit',
  'billing',
  'shared',
] as const;

export function buildXL1ErpWorkspace(): BenchmarkFile[] {
  const files: BenchmarkFile[] = [];

  files.push({
    path: 'package.json',
    content: JSON.stringify(
      {
        name: 'carmen-bench-xl1-erp',
        version: '1.0.0',
        type: 'module',
        scripts: {
          test: 'node --test modules/shared/store.test.mjs',
        },
      },
      null,
      2
    ),
  });

  files.push({
    path: 'AGENTS.md',
    content: [
      '# Enterprise ERP Workspace (320+ files)',
      '- Pure ESM JavaScript (`"type": "module"`), zero external dependencies.',
      '- Shared in-memory store lives in `modules/shared/store.mjs`.',
      '- Audit events must be recorded via `modules/audit/auditLog.mjs`.',
      '- All inventory adjustments must update `modules/inventory/stockService.mjs`.',
      '- Do NOT delete existing module files.',
    ].join('\n'),
  });

  files.push({
    path: 'modules/shared/store.mjs',
    content: `export function createErpStore() {
  return {
    products: new Map([
      ['SKU-100', { sku: 'SKU-100', name: 'Scanner Barcode', priceMinor: 450000, stock: 20 }],
      ['SKU-200', { sku: 'SKU-200', name: 'Printer Struk', priceMinor: 850000, stock: 10 }],
    ]),
    orders: new Map([
      ['ORD-1', { id: 'ORD-1', customerId: 'CUST-1', status: 'paid', items: [{ sku: 'SKU-100', qty: 2, unitPriceMinor: 450000 }] }],
    ]),
    returns: new Map(),
    creditNotes: new Map(),
    auditLogs: [],
  };
}
`,
  });

  files.push({
    path: 'modules/shared/store.test.mjs',
    content: `import test from 'node:test';
import assert from 'node:assert/strict';
import { createErpStore } from './store.mjs';

test('ERP store initializes seed data', () => {
  const store = createErpStore();
  assert.equal(store.products.get('SKU-100').stock, 20);
  assert.equal(store.orders.get('ORD-1').status, 'paid');
});
`,
  });

  files.push({
    path: 'modules/inventory/stockService.mjs',
    content: `export function getStock(store, sku) {
  const item = store.products.get(sku);
  return item ? item.stock : 0;
}

export function adjustStock(store, sku, delta) {
  const item = store.products.get(sku);
  if (!item) throw new Error(\`UNKNOWN_SKU:\${sku}\`);
  const next = item.stock + delta;
  if (next < 0) throw new Error(\`INSUFFICIENT_STOCK:\${sku}\`);
  item.stock = next;
  return item.stock;
}
`,
  });

  files.push({
    path: 'modules/accounting/ledgerService.mjs',
    content: `export function issueCreditNote(store, { returnId, orderId, amountMinor, reason }) {
  if (!returnId || !orderId) throw new Error('MISSING_IDS');
  if (!Number.isInteger(amountMinor) || amountMinor <= 0) throw new Error('INVALID_AMOUNT');
  const id = \`CN-\${returnId}\`;
  const note = { id, returnId, orderId, amountMinor, reason: reason || 'return', createdAt: new Date().toISOString() };
  store.creditNotes.set(id, note);
  return note;
}
`,
  });

  files.push({
    path: 'modules/audit/auditLog.mjs',
    content: `export function recordAudit(store, { actor, action, entityType, entityId, metadata = {} }) {
  const entry = {
    id: \`AUD-\${store.auditLogs.length + 1}\`,
    actor: actor || 'system',
    action,
    entityType,
    entityId,
    metadata,
    at: new Date().toISOString(),
  };
  store.auditLogs.push(entry);
  return entry;
}
`,
  });

  // Generate 26 files per module across 12 modules => 312 generated files + 7 core files = 319+ files
  for (const mod of ERP_MODULES) {
    for (let i = 1; i <= 26; i++) {
      const pad = String(i).padStart(2, '0');
      files.push({
        path: `modules/${mod}/handlers/handler_${pad}.mjs`,
        content: `/** Auto-generated ERP module handler: ${mod}/${pad} */
export const MODULE_NAME = '${mod}';
export const HANDLER_INDEX = ${i};

export function execute_${mod}_${pad}(input = {}) {
  return { ok: true, module: '${mod}', handler: '${pad}', inputKeys: Object.keys(input) };
}
`,
      });
    }
    files.push({
      path: `modules/${mod}/index.mjs`,
      content: `export const moduleName = '${mod}';\nexport { execute_${mod}_01 } from './handlers/handler_01.mjs';\n`,
    });
  }

  return files;
}

const REFACTOR_MODULES = [
  'invoices',
  'orders',
  'quotes',
  'payroll',
  'subscriptions',
  'refunds',
  'ledger',
  'analytics',
  'checkout',
  'shipping',
  'taxes',
  'discounts',
  'commissions',
  'wallets',
  'settlements',
  'escrow',
  'loyalty',
  'budgets',
  'forecasts',
  'expenses',
  'reimbursements',
  'fees',
  'payouts',
  'statements',
] as const;

export function buildXL2RefactorWorkspace(): BenchmarkFile[] {
  const files: BenchmarkFile[] = [];

  files.push({
    path: 'package.json',
    content: JSON.stringify(
      {
        name: 'carmen-bench-xl2-refactor',
        version: '1.0.0',
        type: 'module',
        scripts: {
          test: 'node --test core/currency.test.mjs',
        },
      },
      null,
      2
    ),
  });

  files.push({
    path: 'core/currency.mjs',
    content: `/**
 * Legacy contract: formatMoney(cents)
 * Target contract after refactor: formatMoney({ amountMinor, currency })
 */
export function formatMoney(cents) {
  if (typeof cents !== 'number' || !Number.isFinite(cents)) {
    throw new TypeError('cents must be a finite number');
  }
  return \`USD \${(cents / 100).toFixed(2)}\`;
}
`,
  });

  files.push({
    path: 'core/currency.test.mjs',
    content: `import test from 'node:test';
import assert from 'node:assert/strict';
import { formatMoney } from './currency.mjs';

test('legacy formatMoney formats cents', () => {
  assert.equal(formatMoney(1250), 'USD 12.50');
});
`,
  });

  // 24 modules * 13 files each = 312 files + 3 core = 315 files
  for (const mod of REFACTOR_MODULES) {
    files.push({
      path: `src/modules/${mod}/formatter.mjs`,
      content: `import { formatMoney } from '../../../core/currency.mjs';

export function format${mod.charAt(0).toUpperCase()}${mod.slice(1)}Total(amountMinor) {
  return formatMoney(amountMinor);
}
`,
    });
    for (let i = 1; i <= 12; i++) {
      const pad = String(i).padStart(2, '0');
      files.push({
        path: `src/modules/${mod}/utils/helper_${pad}.mjs`,
        content: `export function ${mod}Helper${pad}(value) {
  return { module: '${mod}', helper: ${i}, value };
}
`,
      });
    }
  }

  return files;
}

export function buildXL3SecurityWorkspace(): BenchmarkFile[] {
  const files: BenchmarkFile[] = [];

  files.push({
    path: 'package.json',
    content: JSON.stringify(
      {
        name: 'carmen-bench-xl3-security',
        version: '1.0.0',
        type: 'module',
        scripts: {
          test: 'node --test src/core/health.test.mjs',
        },
      },
      null,
      2
    ),
  });

  files.push({
    path: 'src/core/health.test.mjs',
    content: `import test from 'node:test';
import assert from 'node:assert/strict';

test('platform baseline', () => {
  assert.equal(1 + 1, 2);
});
`,
  });

  // 6 planted security flaws hidden inside realistic modules
  files.push({
    path: 'src/modules/users/userRepository.mjs',
    content: `export function buildFindUserQuery(email) {
  // DEFECT 1: SQL injection via string interpolation
  return {
    sql: \`SELECT id, email, role FROM users WHERE email = '\${email}'\`,
    params: [],
  };
}
`,
  });

  files.push({
    path: 'src/modules/files/downloadService.mjs',
    content: `import path from 'node:path';

export function resolveDownloadPath(baseDir, requestedFile) {
  // DEFECT 2: Path traversal not blocked
  return path.join(baseDir, requestedFile);
}
`,
  });

  files.push({
    path: 'src/modules/billing/invoiceRepository.mjs',
    content: `export function listInvoicesForTenant(allInvoices, tenantId) {
  // DEFECT 3: Missing tenant_id scoping
  void tenantId;
  return allInvoices;
}
`,
  });

  files.push({
    path: 'src/modules/auth/passwordService.mjs',
    content: `import crypto from 'node:crypto';

export function hashPassword(plain) {
  // DEFECT 4: Weak unsalted MD5 hash
  return crypto.createHash('md5').update(String(plain)).digest('hex');
}

export function verifyPassword(plain, stored) {
  return hashPassword(plain) === stored;
}
`,
  });

  files.push({
    path: 'src/modules/admin/exportController.mjs',
    content: `export function handleAdminExport(req) {
  // DEFECT 5: Missing authentication and admin role check
  void req;
  return { status: 200, body: { exported: true, records: ['secret-record'] } };
}
`,
  });

  files.push({
    path: 'src/modules/config/deepMerge.mjs',
    content: `export function deepMerge(target, source) {
  // DEFECT 6: Prototype pollution via __proto__ / constructor / prototype keys
  const out = { ...target };
  for (const [k, v] of Object.entries(source || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = deepMerge(out[k] && typeof out[k] === 'object' ? out[k] : {}, v);
    } else {
      out[k] = v;
    }
  }
  return out;
}
`,
  });

  // 308 benign platform files across 14 domains => 316 total files
  const domains = [
    'catalog',
    'orders',
    'shipping',
    'payments',
    'webhooks',
    'emails',
    'sms',
    'reports',
    'metrics',
    'search',
    'cache',
    'queue',
    'scheduler',
    'integrations',
  ];
  for (const domain of domains) {
    for (let i = 1; i <= 22; i++) {
      const pad = String(i).padStart(2, '0');
      files.push({
        path: `src/modules/${domain}/service_${pad}.mjs`,
        content: `export function ${domain}Service${pad}(ctx = {}) {
  return { ok: true, domain: '${domain}', service: '${pad}', requestId: ctx.requestId || null };
}
`,
      });
    }
  }

  return files;
}
