import 'dotenv/config';
import { closeDatabaseAsync, initDatabaseAsync } from '../server/db';
import { ensureBootstrapAdminAsync } from '../server/services/adminService';

/**
 * Standalone idempotent CLI to create or promote a CARMEN administrator account.
 * Reads ADMIN_EMAIL, ADMIN_PASSWORD, and optional ADMIN_NAME from environment variables.
 * Never logs password values.
 */
async function main(): Promise<void> {
  const email = (process.env.ADMIN_EMAIL || '').trim();
  const password = (process.env.ADMIN_PASSWORD || '').trim();

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    console.error('[CARMEN Admin] ERROR: ADMIN_EMAIL is missing or not a valid email address.');
    process.exit(1);
  }
  if (password.length < 8) {
    console.error('[CARMEN Admin] ERROR: ADMIN_PASSWORD must be at least 8 characters long.');
    process.exit(1);
  }

  await initDatabaseAsync();
  try {
    const ok = await ensureBootstrapAdminAsync(process.env);
    if (!ok) {
      console.error('[CARMEN Admin] ERROR: Failed to create or promote admin account.');
      process.exit(1);
    }
    console.log(`[CARMEN Admin] Admin account ready for ${email.toLowerCase()} (idempotent).`);
  } finally {
    await closeDatabaseAsync().catch(() => {});
  }
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  const password = process.env.ADMIN_PASSWORD || '';
  const safeMsg = password ? msg.replaceAll(password, '[REDACTED]') : msg;
  console.error('[CARMEN Admin] ERROR:', safeMsg);
  process.exit(1);
});
