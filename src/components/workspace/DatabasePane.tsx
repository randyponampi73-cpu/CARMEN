import { AlertCircle, Database, Download, Play, RefreshCw, Search, Table2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { COPY } from '../../i18n';
import { api } from '../../lib/api';
import type { DatabaseIsolationInfo, DatabaseTableInfo, Locale } from '../../types';

interface DatabasePaneProps {
  projectId: string;
  locale: Locale;
  reloadKey: number;
  isActive?: boolean;
}

interface QueryResult {
  columns: string[];
  rows: Array<Record<string, unknown>>;
  durationMs: number;
  error: string | null;
  notice: string | null;
  tableName: string | null;
}

function formatCellValue(rawVal: unknown): string {
  if (rawVal === null || rawVal === undefined) return 'NULL';
  if (typeof rawVal === 'object') {
    try {
      return JSON.stringify(rawVal);
    } catch {
      return String(rawVal);
    }
  }
  return String(rawVal);
}

function csvEscape(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function downloadCsv(filename: string, columns: string[], rows: Array<Record<string, unknown>>) {
  const header = columns.map(csvEscape).join(',');
  const body = rows.map((row) =>
    columns
      .map((col) => {
        const raw = row[col];
        return raw === null || raw === undefined ? '' : csvEscape(formatCellValue(raw));
      })
      .join(',')
  );
  const blob = new Blob([[header, ...body].join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function stripIdentifierQuotes(raw: string): string {
  const trimmed = raw.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith('`') && trimmed.endsWith('`'))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseSqlLiteral(raw: string): string | number | boolean | null {
  const trimmed = raw.trim();
  if (/^null$/i.test(trimmed)) return null;
  if (/^true$/i.test(trimmed)) return true;
  if (/^false$/i.test(trimmed)) return false;
  if ((trimmed.startsWith("'") && trimmed.endsWith("'")) || (trimmed.startsWith('"') && trimmed.endsWith('"'))) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  const num = Number(trimmed);
  if (trimmed !== '' && Number.isFinite(num)) return num;
  return trimmed;
}

function matchLikePattern(value: string, pattern: string, caseInsensitive: boolean): boolean {
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.');
  const re = new RegExp(`^${escaped}$`, caseInsensitive ? 'i' : '');
  return re.test(value);
}

function resolveRowValue(row: Record<string, unknown>, columns: string[], identifier: string): unknown {
  const cleaned = stripIdentifierQuotes(identifier.includes('.') ? identifier.split('.').pop() || identifier : identifier);
  const exact = columns.find((c) => c === cleaned);
  if (exact) return row[exact];
  const ci = columns.find((c) => c.toLowerCase() === cleaned.toLowerCase());
  return ci ? row[ci] : undefined;
}

function splitTopLevelCommas(expr: string): string[] {
  const parts: string[] = [];
  let current = '';
  let inSingleQuote = false;
  let inDoubleQuote = false;
  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i];
    if (ch === "'" && !inDoubleQuote) inSingleQuote = !inSingleQuote;
    else if (ch === '"' && !inSingleQuote) inDoubleQuote = !inDoubleQuote;
    if (ch === ',' && !inSingleQuote && !inDoubleQuote) {
      if (current.trim()) parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function evaluateReadOnlySql(sql: string, tables: DatabaseTableInfo[], isId: boolean): QueryResult {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const elapsed = () =>
    Math.max(0.1, Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt).toFixed(1)));

  const cleaned = sql.replace(/--[^\r\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').trim().replace(/;+\s*$/, '').trim();
  if (!cleaned) {
    return {
      columns: [],
      rows: [],
      durationMs: elapsed(),
      error: isId ? 'Masukkan query SELECT terlebih dahulu.' : 'Enter a SELECT query first.',
      notice: null,
      tableName: null,
    };
  }

  if (/^(insert|update|delete|drop|alter|create|truncate|grant|revoke|begin|commit|rollback|vacuum|analyze)\b/i.test(cleaned)) {
    return {
      columns: [],
      rows: [],
      durationMs: elapsed(),
      error: null,
      notice: isId
        ? 'Mode inspeksi read-only: perintah tulis/DDL tidak dijalankan dari tab Database. Ubah skema melalui schema.sql atau endpoint backend proyek.'
        : 'Read-only snapshot mode: write/DDL statements are not executed from the Database tab. Update schema via schema.sql or your project backend.',
      tableName: null,
    };
  }

  if (!/^select\b/i.test(cleaned)) {
    return {
      columns: [],
      rows: [],
      durationMs: elapsed(),
      error: isId
        ? 'Hanya kueri SELECT pada satu tabel snapshot yang didukung di inspektor ini.'
        : 'Only single-table SELECT queries over the loaded snapshot are supported in this inspector.',
      notice: null,
      tableName: null,
    };
  }

  if (/\b(join|union|intersect|except|group\s+by|having)\b/i.test(cleaned)) {
    return {
      columns: [],
      rows: [],
      durationMs: elapsed(),
      error: null,
      notice: isId
        ? 'Inspektor snapshot mendukung SELECT satu tabel dengan WHERE, ORDER BY, dan LIMIT (belum mendukung JOIN / GROUP BY).'
        : 'Snapshot inspector supports single-table SELECT with WHERE, ORDER BY, and LIMIT (JOIN / GROUP BY are not supported).',
      tableName: null,
    };
  }

  const match = cleaned.match(
    /^select\s+([\s\S]+?)\s+from\s+([^\s;]+)(?:\s+where\s+([\s\S]+?))?(?:\s+order\s+by\s+([\s\S]+?))?(?:\s+limit\s+(\d+))?$/i
  );

  if (!match) {
    return {
      columns: [],
      rows: [],
      durationMs: elapsed(),
      error: isId
        ? 'Format kueri tidak dikenali. Contoh: SELECT * FROM nama_tabel WHERE id > 0 ORDER BY id DESC LIMIT 100;'
        : 'Query syntax not recognized. Example: SELECT * FROM table_name WHERE id > 0 ORDER BY id DESC LIMIT 100;',
      notice: null,
      tableName: null,
    };
  }

  const [, selectPart, fromPart, wherePart, orderByPart, limitPart] = match;
  const rawTable = fromPart.split('.').pop() || fromPart;
  const targetName = stripIdentifierQuotes(rawTable);
  const table = tables.find((tbl) => tbl.name.toLowerCase() === targetName.toLowerCase());

  if (!table) {
    return {
      columns: [],
      rows: [],
      durationMs: elapsed(),
      error: isId
        ? `Tabel "${targetName}" tidak ditemukan di snapshot tenant.`
        : `Table "${targetName}" was not found in the tenant snapshot.`,
      notice: null,
      tableName: targetName,
    };
  }

  let workingRows = [...table.rows];

  if (wherePart && wherePart.trim()) {
    const conditions = wherePart.split(/\s+and\s+/i).map((c) => c.trim()).filter(Boolean);
    for (const cond of conditions) {
      const nullMatch = cond.match(/^([^\s]+)\s+is\s+(not\s+)?null$/i);
      if (nullMatch) {
        const colExpr = nullMatch[1];
        const expectNotNull = Boolean(nullMatch[2]);
        workingRows = workingRows.filter((row) => {
          const val = resolveRowValue(row, table.columns, colExpr);
          const isNull = val === null || val === undefined;
          return expectNotNull ? !isNull : isNull;
        });
        continue;
      }

      const cmpMatch = cond.match(/^([^\s]+)\s*(=|!=|<>|>=|<=|>|<|ilike|like)\s*([\s\S]+)$/i);
      if (!cmpMatch) {
        return {
          columns: [],
          rows: [],
          durationMs: elapsed(),
          error: isId
            ? `Kondisi WHERE tidak didukung: "${cond}". Gunakan =, !=, >, <, >=, <=, LIKE, ILIKE, atau IS NULL.`
            : `Unsupported WHERE condition: "${cond}". Use =, !=, >, <, >=, <=, LIKE, ILIKE, or IS NULL.`,
          notice: null,
          tableName: table.name,
        };
      }
      const [, colExpr, opRaw, rhsRaw] = cmpMatch;
      const op = opRaw.toLowerCase();
      const rhs = parseSqlLiteral(rhsRaw);

      workingRows = workingRows.filter((row) => {
        const lhs = resolveRowValue(row, table.columns, colExpr);
        if (op === 'like' || op === 'ilike') {
          if (lhs === null || lhs === undefined || rhs === null) return false;
          return matchLikePattern(String(lhs), String(rhs), op === 'ilike');
        }
        if (op === '=') {
          return lhs === rhs || (lhs !== null && lhs !== undefined && rhs !== null && String(lhs) === String(rhs));
        }
        if (op === '!=' || op === '<>') {
          return !(lhs === rhs || (lhs !== null && lhs !== undefined && rhs !== null && String(lhs) === String(rhs)));
        }
        if (lhs === null || lhs === undefined || rhs === null) return false;
        const lNum = Number(lhs);
        const rNum = Number(rhs);
        const bothNumeric = Number.isFinite(lNum) && Number.isFinite(rNum) && String(lhs).trim() !== '' && String(rhs).trim() !== '';
        const lCmp = bothNumeric ? lNum : String(lhs);
        const rCmp = bothNumeric ? rNum : String(rhs);
        if (op === '>') return lCmp > rCmp;
        if (op === '<') return lCmp < rCmp;
        if (op === '>=') return lCmp >= rCmp;
        if (op === '<=') return lCmp <= rCmp;
        return false;
      });
    }
  }

  if (orderByPart && orderByPart.trim()) {
    const firstOrder = splitTopLevelCommas(orderByPart)[0];
    const ordMatch = firstOrder?.match(/^([^\s]+)(?:\s+(asc|desc))?$/i);
    if (ordMatch) {
      const colExpr = ordMatch[1];
      const dir = (ordMatch[2] || 'asc').toLowerCase() === 'desc' ? -1 : 1;
      workingRows.sort((a, b) => {
        const va = resolveRowValue(a, table.columns, colExpr);
        const vb = resolveRowValue(b, table.columns, colExpr);
        if (va === vb) return 0;
        if (va === null || va === undefined) return 1;
        if (vb === null || vb === undefined) return -1;
        const na = Number(va);
        const nb = Number(vb);
        if (Number.isFinite(na) && Number.isFinite(nb) && String(va).trim() !== '' && String(vb).trim() !== '') {
          return (na - nb) * dir;
        }
        return String(va).localeCompare(String(vb)) * dir;
      });
    }
  }

  if (limitPart) {
    const limitNum = Math.max(0, Number.parseInt(limitPart, 10));
    if (Number.isFinite(limitNum)) {
      workingRows = workingRows.slice(0, limitNum);
    }
  }

  const trimmedSelect = selectPart.trim();
  if (trimmedSelect === '*') {
    return {
      columns: table.columns,
      rows: workingRows,
      durationMs: elapsed(),
      error: null,
      notice: null,
      tableName: table.name,
    };
  }

  const rawCols = splitTopLevelCommas(trimmedSelect);
  const projections: Array<{ source: string; output: string }> = [];
  for (const item of rawCols) {
    if (item === '*') {
      for (const col of table.columns) projections.push({ source: col, output: col });
      continue;
    }
    const aliasMatch = item.match(/^(.+?)\s+as\s+([^\s]+)$/i);
    if (aliasMatch) {
      projections.push({
        source: stripIdentifierQuotes(aliasMatch[1].trim()),
        output: stripIdentifierQuotes(aliasMatch[2].trim()),
      });
    } else {
      const cleanedCol = stripIdentifierQuotes(item.includes('.') ? item.split('.').pop() || item : item);
      projections.push({ source: item.trim(), output: cleanedCol });
    }
  }

  const projectedCols = projections.map((p) => p.output);
  const projectedRows = workingRows.map((row) => {
    const out: Record<string, unknown> = {};
    for (const p of projections) {
      out[p.output] = resolveRowValue(row, table.columns, p.source);
    }
    return out;
  });

  return {
    columns: projectedCols,
    rows: projectedRows,
    durationMs: elapsed(),
    error: null,
    notice: null,
    tableName: table.name,
  };
}

export function DatabasePane({ projectId, locale, reloadKey, isActive }: DatabasePaneProps) {
  const t = COPY[locale];
  const isId = locale === 'id';
  const [tables, setTables] = useState<DatabaseTableInfo[]>([]);
  const [isolation, setIsolation] = useState<DatabaseIsolationInfo | null>(null);
  const [selectedTable, setSelectedTable] = useState<string>('');
  const [tableSearch, setTableSearch] = useState('');
  const [sqlText, setSqlText] = useState('');
  const [rowFilter, setRowFilter] = useState('');
  const [queryResult, setQueryResult] = useState<QueryResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);
  const prevActiveRef = useRef<boolean | undefined>(isActive);

  const loadTables = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await api.inspectDatabase(projectId);
      if (seq !== requestSeqRef.current) return;
      setTables(res.tables);
      setIsolation(res.isolation ?? null);
      setSelectedTable((prev) => {
        const nextName =
          res.tables.length === 0 ? '' : res.tables.some((tbl) => tbl.name === prev) ? prev : res.tables[0].name;
        if (nextName) {
          const defaultSql = `SELECT * FROM ${nextName} LIMIT 100;`;
          setSqlText((curr) => (curr.trim() && prev === nextName ? curr : defaultSql));
          setQueryResult(evaluateReadOnlySql(defaultSql, res.tables, isId));
        } else {
          setQueryResult(null);
        }
        return nextName;
      });
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setError(err instanceof Error ? err.message : t.dbLoadFail);
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [isId, projectId, t.dbLoadFail]);

  useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void loadTables();
    });
    return () => {
      cancelled = true;
      requestSeqRef.current += 1;
    };
  }, [loadTables, reloadKey]);

  useEffect(() => {
    const wasActive = prevActiveRef.current;
    prevActiveRef.current = isActive;
    if (!wasActive && isActive && (error !== null || tables.length === 0)) {
      Promise.resolve().then(() => {
        setError(null);
        void loadTables();
      });
    }
  }, [isActive, error, tables.length, loadTables]);

  const active = tables.find((tbl) => tbl.name === selectedTable) ?? tables[0] ?? null;
  const filteredTables = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    if (!q) return tables;
    return tables.filter((tbl) => tbl.name.toLowerCase().includes(q));
  }, [tableSearch, tables]);

  const handleSelectTable = (name: string) => {
    setSelectedTable(name);
    const nextSql = `SELECT * FROM ${name} LIMIT 100;`;
    setSqlText(nextSql);
    setRowFilter('');
    setQueryResult(evaluateReadOnlySql(nextSql, tables, isId));
  };

  const handleRunSql = () => {
    if (tables.length === 0 && !sqlText.trim()) return;
    setQueryResult(evaluateReadOnlySql(sqlText, tables, isId));
  };

  const effectiveResult = useMemo<QueryResult | null>(() => {
    if (queryResult) return queryResult;
    if (!active) return null;
    return {
      columns: active.columns,
      rows: active.rows,
      durationMs: 0.1,
      error: null,
      notice: null,
      tableName: active.name,
    };
  }, [active, queryResult]);

  const displayRows = useMemo(() => {
    if (!effectiveResult) return [];
    const q = rowFilter.trim().toLowerCase();
    if (!q) return effectiveResult.rows;
    return effectiveResult.rows.filter((row) =>
      effectiveResult.columns.some((col) => formatCellValue(row[col]).toLowerCase().includes(q))
    );
  }, [effectiveResult, rowFilter]);

  const handleExportCsv = () => {
    if (!effectiveResult || effectiveResult.columns.length === 0) return;
    const baseName = effectiveResult.tableName || active?.name || 'query-result';
    downloadCsv(`${baseName}.csv`, effectiveResult.columns, displayRows);
  };

  const tenantSchemaLabel = isolation?.tenantSchema || null;

  return (
    <div className="h-full flex flex-col sm:flex-row bg-[var(--bg)] min-w-0">
      <aside
        aria-label={isId ? 'Daftar tabel database' : 'Database tables'}
        className="w-full sm:w-[220px] max-h-48 sm:max-h-none border-b sm:border-b-0 sm:border-r border-[var(--border)] bg-[var(--surface)] flex flex-col shrink-0"
      >
        <div className="h-10 px-3 border-b border-[var(--border)] flex items-center justify-between gap-2 shrink-0">
          <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
            {isId ? `TABEL (${tables.length})` : `TABLES (${tables.length})`}
          </span>
          <button
            type="button"
            onClick={() => void loadTables()}
            aria-label={t.dbRefreshAria}
            className="h-8 w-8 rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] flex items-center justify-center cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} strokeWidth={1.6} />
          </button>
        </div>

        <div className="p-2 border-b border-[var(--border)] shrink-0">
          <div className="relative">
            <Search
              className="w-3.5 h-3.5 text-[var(--text-muted)] pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2"
              strokeWidth={1.6}
            />
            <input
              type="text"
              value={tableSearch}
              onChange={(e) => setTableSearch(e.target.value)}
              placeholder={isId ? 'Cari tabel...' : 'Search tables...'}
              aria-label={isId ? 'Cari tabel database' : 'Search database tables'}
              className="w-full h-8 pl-8 pr-2.5 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] text-[12px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto py-1">
          {loading ? (
            <div className="px-3 py-2 space-y-2 animate-pulse">
              <div className="h-7 rounded-[6px] bg-[var(--surface-2)]" />
              <div className="h-7 rounded-[6px] bg-[var(--surface-2)]" />
              <div className="h-7 rounded-[6px] bg-[var(--surface-2)]" />
            </div>
          ) : filteredTables.length === 0 ? (
            <div className="px-3 py-4 text-[12px] text-[var(--text-muted)]">
              {tables.length === 0
                ? t.dbEmptyTables
                : isId
                  ? 'Tidak ada tabel yang cocok.'
                  : 'No matching tables.'}
            </div>
          ) : (
            filteredTables.map((tbl) => {
              const isSelected = active?.name === tbl.name;
              return (
                <button
                  key={tbl.name}
                  type="button"
                  onClick={() => handleSelectTable(tbl.name)}
                  aria-current={isSelected ? 'true' : undefined}
                  className={`w-full min-h-[36px] px-3 border-l-2 flex items-center justify-between gap-2 text-[12px] font-mono cursor-pointer transition-colors ${
                    isSelected
                      ? 'border-l-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)] font-medium'
                      : 'border-l-transparent text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)]'
                  }`}
                >
                  <span className="flex items-center gap-2 truncate">
                    <Table2
                      className={`w-3.5 h-3.5 shrink-0 ${isSelected ? 'text-[var(--accent-text)]' : 'text-[var(--text-muted)]'}`}
                      strokeWidth={1.6}
                    />
                    <span className="truncate">{tbl.name}</span>
                  </span>
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[11px] tabular-nums shrink-0 ${
                      isSelected
                        ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] border border-[var(--accent-border)]'
                        : 'bg-[var(--bg)] text-[var(--text-muted)] border border-[var(--border)]'
                    }`}
                  >
                    {tbl.rowCount}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </aside>

      <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
        <div className="min-h-[44px] px-3 py-1.5 border-b border-[var(--border)] bg-[var(--surface)] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span
              title={isolation?.note || t.dbIsolatedSchema}
              className="inline-flex items-center gap-2 px-2.5 h-8 rounded-[6px] border border-[var(--success)]/40 bg-[var(--success-soft)] text-[12px] font-mono text-[var(--success-text)] min-w-0"
            >
              <Database className="w-3.5 h-3.5 text-[var(--success-text)] shrink-0" strokeWidth={1.6} />
              <span className="truncate">
                PostgreSQL 16{tenantSchemaLabel ? ` · ${tenantSchemaLabel}` : ''}
              </span>
              <span className="w-2 h-2 rounded-full bg-[var(--success)] shrink-0" aria-hidden="true" />
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleRunSql}
              disabled={loading || tables.length === 0}
              className="h-8 px-3 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5 fill-current" strokeWidth={1.6} />
              <span>{isId ? 'Jalankan SQL' : 'Run SQL'}</span>
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={!effectiveResult || effectiveResult.columns.length === 0}
              className="h-8 px-3 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-2)] hover:border-[var(--text-muted)] text-[12px] text-[var(--text)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" strokeWidth={1.6} />
              <span className="hidden sm:inline">{isId ? 'Ekspor CSV' : 'Export CSV'}</span>
            </button>
            <button
              type="button"
              onClick={() => void loadTables()}
              aria-label={t.dbRefreshAria}
              className="h-8 w-8 rounded-[6px] border border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:text-[var(--text)] flex items-center justify-center cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} strokeWidth={1.6} />
            </button>
          </div>
        </div>

        <section
          aria-label={isId ? 'Editor SQL Read-only' : 'Read-only SQL Editor'}
          className="border-b border-[var(--border)] bg-[var(--bg)] flex flex-col shrink-0"
        >
          <div className="px-3 py-1.5 border-b border-[var(--border)] bg-[var(--surface)] flex items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-semibold text-[var(--text)]">{isId ? 'Kueri Snapshot' : 'Snapshot Query'}</span>
              <span className="font-mono text-[var(--text-muted)] truncate">
                {active ? `${active.name}.sql` : 'query.sql'}
              </span>
            </div>
            <span className="text-[var(--text-muted)] font-mono shrink-0 hidden sm:inline">
              {isId ? 'Read-only · ⌘↵ Jalankan' : 'Read-only · ⌘↵ Run'}
            </span>
          </div>
          <textarea
            value={sqlText}
            onChange={(e) => setSqlText(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                handleRunSql();
              }
            }}
            spellCheck={false}
            placeholder={isId ? 'SELECT * FROM nama_tabel LIMIT 100;' : 'SELECT * FROM table_name LIMIT 100;'}
            aria-label={isId ? 'Editor query SQL read-only' : 'Read-only SQL query editor'}
            className="w-full h-24 sm:h-28 resize-none bg-[var(--bg)] text-[var(--text)] placeholder:text-[var(--text-muted)] font-mono text-[12px] leading-relaxed p-3 focus:outline-none focus:ring-1 focus:ring-inset focus:ring-[var(--accent)]"
          />
          <div className="px-3 py-1.5 border-t border-[var(--border)] bg-[var(--surface)] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[var(--text-muted)]">
            <span>
              PostgreSQL 16 · Read-only Snapshot ·{' '}
              {effectiveResult
                ? isId
                  ? `${displayRows.length} baris (${effectiveResult.durationMs} ms)`
                  : `${displayRows.length} rows (${effectiveResult.durationMs} ms)`
                : isId
                  ? '0 baris'
                  : '0 rows'}
            </span>
            <span className="hidden md:inline">{t.dbSourceBadge}</span>
          </div>
        </section>

        <section className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden bg-[var(--bg)]">
          <div className="min-h-[40px] px-3 py-1.5 border-b border-[var(--border)] bg-[var(--surface)] flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-3 text-[12px]">
              <span className="font-semibold text-[var(--text)]">
                {isId ? `Hasil Kueri (${displayRows.length} baris)` : `Query Results (${displayRows.length} rows)`}
              </span>
              <span className="text-[var(--text-muted)] hidden sm:inline">Data</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="relative">
                <Search
                  className="w-3.5 h-3.5 text-[var(--text-muted)] pointer-events-none absolute left-2 top-1/2 -translate-y-1/2"
                  strokeWidth={1.6}
                />
                <input
                  type="text"
                  value={rowFilter}
                  onChange={(e) => setRowFilter(e.target.value)}
                  placeholder={isId ? 'Filter baris...' : 'Filter rows...'}
                  aria-label={isId ? 'Filter baris hasil kueri' : 'Filter query result rows'}
                  className="w-36 sm:w-44 h-8 pl-7 pr-2 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] text-[12px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)] focus:ring-1 focus:ring-[var(--accent)]"
                />
              </div>
              <button
                type="button"
                onClick={handleExportCsv}
                disabled={!effectiveResult || effectiveResult.columns.length === 0}
                className="h-8 px-2.5 rounded-[6px] border border-[var(--border)] bg-[var(--surface-2)] hover:border-[var(--border-strong)] text-[12px] text-[var(--text)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" strokeWidth={1.6} />
                <span>{isId ? 'Unduh CSV' : 'CSV'}</span>
              </button>
            </div>
          </div>

          {error ? (
            <div role="alert" className="p-4 flex items-start gap-2 text-[13px] text-[var(--error-text)]">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.6} />
              <span>{error}</span>
            </div>
          ) : effectiveResult?.error ? (
            <div role="alert" className="p-4 flex items-start gap-2 text-[13px] text-[var(--error-text)]">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.6} />
              <span>{effectiveResult.error}</span>
            </div>
          ) : effectiveResult?.notice ? (
            <div
              role="status"
              className="m-4 p-3 rounded-[6px] border border-[var(--accent-border)] bg-[var(--accent-soft)] text-[12px] text-[var(--accent-text)] flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.6} />
              <span>{effectiveResult.notice}</span>
            </div>
          ) : loading ? (
            <div className="p-4 space-y-2 animate-pulse">
              <div className="h-8 rounded-[6px] bg-[var(--surface)] border border-[var(--border)]" />
              <div className="h-8 rounded-[6px] bg-[var(--surface)] border border-[var(--border)]" />
              <div className="h-8 rounded-[6px] bg-[var(--surface)] border border-[var(--border)]" />
            </div>
          ) : !effectiveResult ? (
            <div className="p-6 text-[13px] text-[var(--text-muted)]">{t.dbSchemaHint}</div>
          ) : (
            <div className="flex-1 overflow-auto">
              <table
                aria-label={t.dbTableAria.replace('{name}', effectiveResult.tableName || active?.name || 'results')}
                className="w-full text-left border-collapse text-[12px] font-mono"
              >
                <thead className="sticky top-0 z-10 bg-[var(--surface)]">
                  <tr className="border-b border-[var(--border)] text-[var(--text-muted)]">
                    {effectiveResult.columns.map((col) => (
                      <th key={col} scope="col" className="py-2 px-3 font-medium whitespace-nowrap">
                        {col}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {displayRows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={Math.max(1, effectiveResult.columns.length)}
                        className="py-6 px-3 text-[var(--text-muted)]"
                      >
                        {rowFilter.trim()
                          ? isId
                            ? 'Tidak ada baris yang cocok dengan filter.'
                            : 'No rows match the current filter.'
                          : t.dbEmptyRows}
                      </td>
                    </tr>
                  ) : (
                    displayRows.map((row, idx) => (
                      <tr key={idx} className="hover:bg-[var(--surface-2)]">
                        {effectiveResult.columns.map((col) => {
                          const rawVal = row[col];
                          const isNull = rawVal === null || rawVal === undefined;
                          const displayVal = formatCellValue(rawVal);
                          return (
                            <td
                              key={col}
                              title={displayVal}
                              className={`py-1.5 px-3 tabular-nums whitespace-nowrap max-w-[320px] truncate ${
                                isNull ? 'text-[var(--text-muted)] italic' : 'text-[var(--text)]'
                              }`}
                            >
                              {displayVal}
                            </td>
                          );
                        })}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
