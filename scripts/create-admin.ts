import 'dotenv/config';
import { closeDatabaseAsync, initDatabaseAsync } from '../server/db';
import { ensureBootstrapAdminAsync } from '../server/services/adminService';

export interface CreateAdminArgs {
  email: string;
  password: string;
  name?: string;
  help: boolean;
}

export function parseCreateAdminArgs(
  argv: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env
): CreateAdminArgs {
  let email = '';
  let password = '';
  let name = '';
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--email' && i + 1 < argv.length) {
      email = argv[++i];
    } else if (arg.startsWith('--email=')) {
      email = arg.slice('--email='.length);
    } else if (arg === '--password' && i + 1 < argv.length) {
      password = argv[++i];
    } else if (arg.startsWith('--password=')) {
      password = arg.slice('--password='.length);
    } else if (arg === '--name' && i + 1 < argv.length) {
      name = argv[++i];
    } else if (arg.startsWith('--name=')) {
      name = arg.slice('--name='.length);
    }
  }

  return {
    email: (email || env.ADMIN_EMAIL || '').trim(),
    password: (password || env.ADMIN_PASSWORD || '').trim(),
    name: (name || env.ADMIN_NAME || '').trim() || undefined,
    help,
  };
}

let lastParsedPassword = '';

/**
 * Standalone idempotent CLI to create or promote a CARMEN administrator account.
 * Accepts CLI flags (--email, --password, --name) or environment variables (ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NAME).
 * Never logs password values.
 */
async function main(): Promise<void> {
  const args = parseCreateAdminArgs(process.argv.slice(2), process.env);
  lastParsedPassword = args.password;
  if (args.help) {
    console.log(
      'Usage: tsx scripts/create-admin.ts [--email <email>] [--password <password>] [--name <name>]\n' +
        'Falls back to ADMIN_EMAIL, ADMIN_PASSWORD, and ADMIN_NAME environment variables.'
    );
    return;
  }

  if (!args.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(args.email)) {
    console.error('[CARMEN Admin] ERROR: Email is missing or invalid (pass --email or set ADMIN_EMAIL).');
    process.exit(1);
  }
  if (args.password.length < 8) {
    console.error('[CARMEN Admin] ERROR: Password must be at least 8 characters long (pass --password or set ADMIN_PASSWORD).');
    process.exit(1);
  }

  const bootstrapEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ADMIN_EMAIL: args.email,
    ADMIN_PASSWORD: args.password,
    ...(args.name ? { ADMIN_NAME: args.name } : {}),
  };

  await initDatabaseAsync();
  try {
    const ok = await ensureBootstrapAdminAsync(bootstrapEnv);
    if (!ok) {
      console.error('[CARMEN Admin] ERROR: Failed to create or promote admin account.');
      process.exit(1);
    }
    console.log(`[CARMEN Admin] Admin account ready for ${args.email.toLowerCase()} (idempotent).`);
  } finally {
    await closeDatabaseAsync().catch(() => {});
  }
}

const isDirectEntry =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  Boolean(process.argv[1] && /create-admin\.[tj]s$/i.test(process.argv[1]));

if (isDirectEntry) {
  main().catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    let safeMsg = msg;
    for (const secret of [lastParsedPassword, process.env.ADMIN_PASSWORD || '']) {
      if (secret) safeMsg = safeMsg.replaceAll(secret, '[REDACTED]');
    }
    console.error('[CARMEN Admin] ERROR:', safeMsg);
    process.exit(1);
  });
}
