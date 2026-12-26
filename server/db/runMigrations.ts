import { PostgresAsyncDbClient } from './client';
import { formatPostgresSslError, parsePostgresConfig } from './postgres';
import { bootstrapPostgresDatabase } from './postgresMigrations';

/**
 * Standalone idempotent PostgreSQL bootstrap & migration runner for Docker installation and updates.
 * Uses DIRECT_URL when available (for PgBouncer setups), falling back to DATABASE_URL.
 * Never logs connection strings or credentials.
 */
async function main(): Promise<void> {
  const pgCfg = parsePostgresConfig(process.env);
  if (!pgCfg) {
    console.error('[CARMEN DB] ERROR: DATABASE_URL (PostgreSQL 16+) is missing or invalid.');
    process.exit(1);
  }

  const client = new PostgresAsyncDbClient(pgCfg, {
    useDirectUrl: Boolean(pgCfg.directConnectionString),
  });
  try {
    const result = await bootstrapPostgresDatabase(client);
    console.log(
      `[CARMEN DB] PostgreSQL schema and migrations ready (${result.applied.length} applied, ${result.alreadyApplied.length} already applied).`
    );
  } finally {
    await client.close().catch(() => {});
  }
}

main().catch((err) => {
  const sslMode = (() => {
    try {
      return parsePostgresConfig(process.env)?.sslMode;
    } catch {
      return undefined;
    }
  })();
  console.error('[CARMEN DB] Migration failed:', formatPostgresSslError(err, sslMode).message);
  process.exit(1);
});
