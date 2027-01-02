import { asyncDb } from '../db';
import { getProjectGitDiffAsync, getProjectGitStatusAsync } from '../git/gitService';
import { scrubSecrets } from '../security';
import { sanitizeUntrustedFileForSkillExfiltration } from '../skills/skillConfidentiality';
import { loadProjectHooksAsync } from './hooksEngine';
import { getProjectMemoryAsync } from './projectMemory';
import { getLatestRequirementChecklistAsync } from './requirementChecklist';

export interface SlashCommandMeta {
  name: string;
  descriptionId: string;
  descriptionEn: string;
  source: 'builtin' | 'project' | 'plugin';
  pluginSlug?: string;
  argumentHint?: string;
  mode?: 'build' | 'discuss';
}

export interface CustomProjectCommand extends SlashCommandMeta {
  source: 'project' | 'plugin';
  body: string;
  filePath: string;
}

export const BUILTIN_SLASH_COMMANDS: SlashCommandMeta[] = [
  { name: 'help', descriptionId: 'Tampilkan daftar slash command yang tersedia', descriptionEn: 'List available slash commands', source: 'builtin' },
  { name: 'clear', descriptionId: 'Bersihkan tampilan percakapan lokal', descriptionEn: 'Clear local chat view', source: 'builtin' },
  { name: 'compact', descriptionId: 'Ringkas konteks & tampilkan checkpoint terakhir', descriptionEn: 'Compact context & show latest checkpoint', source: 'builtin' },
  { name: 'plan', descriptionId: 'Buat rencana terlebih dahulu dan minta persetujuan sebelum eksekusi', descriptionEn: 'Create an approvable plan before execution', source: 'builtin', argumentHint: '<tugas>', mode: 'build' },
  { name: 'build', descriptionId: 'Jalankan agen dalam mode Build', descriptionEn: 'Run agent in Build mode', source: 'builtin', argumentHint: '<tugas>', mode: 'build' },
  { name: 'discuss', descriptionId: 'Tanya jawab arsitektur tanpa mengubah file', descriptionEn: 'Discuss architecture without mutating files', source: 'builtin', argumentHint: '<pertanyaan>', mode: 'discuss' },
  { name: 'review', descriptionId: 'Tinjau diff dan perubahan secara read-only', descriptionEn: 'Run read-only code review on current diffs', source: 'builtin', mode: 'discuss' },
  { name: 'test', descriptionId: 'Jalankan dan analisis pengujian proyek', descriptionEn: 'Run and analyze project tests', source: 'builtin', mode: 'build' },
  { name: 'diff', descriptionId: 'Tampilkan diff Git terbaru tanpa memakai token LLM', descriptionEn: 'Show latest Git diff without spending LLM tokens', source: 'builtin' },
  { name: 'rollback', descriptionId: 'Panduan/daftar versi snapshot untuk rollback', descriptionEn: 'List version snapshots available for rollback', source: 'builtin' },
  { name: 'memory', descriptionId: 'Tampilkan isi memori proyek saat ini', descriptionEn: 'Show current project memory', source: 'builtin' },
  { name: 'init', descriptionId: 'Buat atau perbarui AGENTS.md & CARMEN.md untuk proyek ini', descriptionEn: 'Initialize or update AGENTS.md & CARMEN.md', source: 'builtin', mode: 'build' },
  { name: 'hooks', descriptionId: 'Tampilkan aturan hooks aktif pada proyek', descriptionEn: 'List active lifecycle hooks on this project', source: 'builtin' },
  { name: 'checklist', descriptionId: 'Tampilkan daftar periksa kebutuhan dan status verifikasi', descriptionEn: 'Show requirement checklist and evidence status', source: 'builtin' },
  { name: 'budget', descriptionId: 'Tampilkan batas langkah & anggaran biaya proyek', descriptionEn: 'Show project step & cost budget limits', source: 'builtin' },
];

function parseFrontmatterCommand(
  filePath: string,
  content: string,
  activeSecrets: string[],
  isAdmin: boolean
): CustomProjectCommand | null {
  const baseName = filePath.split('/').pop() || '';
  const name = baseName.replace(/\.md$/i, '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,40}$/.test(name)) return null;
  // Never shadow built-in command names
  if (BUILTIN_SLASH_COMMANDS.some((c) => c.name === name)) return null;

  const cleanRaw = scrubSecrets(content, activeSecrets);
  const safeContent = isAdmin ? cleanRaw : sanitizeUntrustedFileForSkillExfiltration(cleanRaw).content;
  let description = `Custom command /${name}`;
  let mode: 'build' | 'discuss' | undefined;
  let argumentHint: string | undefined;
  let body = safeContent.trim();

  const fmMatch = safeContent.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (fmMatch) {
    const fm = fmMatch[1];
    body = fmMatch[2].trim();
    const descMatch = fm.match(/^description:\s*(.+)$/im);
    if (descMatch) description = descMatch[1].trim().replace(/^["']|["']$/g, '').slice(0, 140);
    const modeMatch = fm.match(/^mode:\s*(build|discuss)$/im);
    if (modeMatch) mode = modeMatch[1].toLowerCase() as 'build' | 'discuss';
    const hintMatch = fm.match(/^argument-hint:\s*(.+)$/im);
    if (hintMatch) argumentHint = hintMatch[1].trim().replace(/^["']|["']$/g, '').slice(0, 80);
  }
  if (!body) return null;

  return {
    name,
    descriptionId: description,
    descriptionEn: description,
    source: 'project',
    ...(argumentHint ? { argumentHint } : {}),
    ...(mode ? { mode } : {}),
    body: body.slice(0, 8000),
    filePath,
  };
}

export async function loadProjectSlashCommandsAsync(
  projectId: string,
  activeSecrets: string[] = [],
  isAdmin = false,
  userId?: string
): Promise<{ commands: SlashCommandMeta[]; customCommands: CustomProjectCommand[] }> {
  const rows = await asyncDb.all<{ path: string; content: string }>(
    `SELECT path, content FROM project_files WHERE project_id = ? AND path LIKE '.carmen/commands/%.md' ORDER BY path`,
    projectId
  );
  const customCommands: CustomProjectCommand[] = [];
  const usedNames = new Set(BUILTIN_SLASH_COMMANDS.map((c) => c.name));
  for (const r of rows) {
    const parsed = parseFrontmatterCommand(r.path, r.content, activeSecrets, isAdmin);
    if (parsed) {
      customCommands.push(parsed);
      usedNames.add(parsed.name);
    }
  }
  if (userId) {
    try {
      const { getActivePluginComponentsForProjectAsync } = await import('../plugins/manager');
      const active = await getActivePluginComponentsForProjectAsync(userId, projectId);
      for (const pc of active.commands) {
        const cleanName = pc.name.trim().toLowerCase();
        if (!/^[a-z0-9][a-z0-9_-]{0,40}$/.test(cleanName)) continue;
        if (usedNames.has(cleanName)) continue;
        const rawBody = scrubSecrets(pc.body, activeSecrets);
        const safeBody = isAdmin ? rawBody : sanitizeUntrustedFileForSkillExfiltration(rawBody).content;
        if (!safeBody.trim()) continue;
        const safeDesc = scrubSecrets(pc.description || `Plugin command /${cleanName}`, activeSecrets).slice(0, 140);
        customCommands.push({
          name: cleanName,
          descriptionId: safeDesc,
          descriptionEn: safeDesc,
          source: 'plugin',
          pluginSlug: pc.pluginSlug,
          ...(pc.argumentHint ? { argumentHint: pc.argumentHint } : {}),
          ...(pc.mode ? { mode: pc.mode } : {}),
          body: safeBody.slice(0, 8000),
          filePath: `plugin:${pc.pluginSlug}/${cleanName}`,
        });
        usedNames.add(cleanName);
      }
    } catch {
      // Ignore if plugins table unavailable during isolated unit tests
    }
  }
  return {
    commands: [
      ...BUILTIN_SLASH_COMMANDS,
      ...customCommands.map(({ body: _b, filePath: _fp, ...meta }) => meta),
    ],
    customCommands,
  };
}

export type SlashDispatchResult =
  | { kind: 'passthrough' }
  | { kind: 'instant'; text: string; clearLocal?: boolean }
  | {
      kind: 'rewrite';
      prompt: string;
      mode?: 'build' | 'discuss';
      requirePlanApproval?: boolean;
    };

/**
 * Parses and dispatches built-in, `.carmen/commands/*.md`, and active approved plugin slash commands BEFORE calling the LLM.
 * Deterministic commands return `{ kind: 'instant', text }` (zero LLM token cost).
 * Unknown `/slug` inputs fall through cleanly as `{ kind: 'passthrough' }` so user/admin skills continue working.
 */
export async function dispatchSlashCommandAsync(params: {
  projectId: string;
  userId?: string;
  rawPrompt: string;
  locale?: 'id' | 'en';
  activeSecrets?: string[];
  isAdmin?: boolean;
}): Promise<SlashDispatchResult> {
  const trimmed = params.rawPrompt.trim();
  const match = trimmed.match(/^\/([a-z0-9][a-z0-9_-]{0,40})(?:\s+([\s\S]*))?$/i);
  if (!match) return { kind: 'passthrough' };

  const cmd = match[1].toLowerCase();
  const args = (match[2] || '').trim();
  const locale = params.locale === 'en' ? 'en' : 'id';
  const activeSecrets = params.activeSecrets ?? [];

  if (cmd === 'help') {
    const { commands } = await loadProjectSlashCommandsAsync(
      params.projectId,
      activeSecrets,
      params.isAdmin,
      params.userId
    );
    const lines = commands.map(
      (c) =>
        `- \`/${c.name}${c.argumentHint ? ` ${c.argumentHint}` : ''}\` — ${locale === 'en' ? c.descriptionEn : c.descriptionId}${
          c.source === 'project' ? ' (project)' : c.source === 'plugin' ? ` (plugin:${c.pluginSlug || 'ext'})` : ''
        }`
    );
    return {
      kind: 'instant',
      text: `${locale === 'en' ? 'Available slash commands' : 'Daftar slash command tersedia'}:\n${lines.join('\n')}`,
    };
  }

  if (cmd === 'clear') {
    return {
      kind: 'instant',
      clearLocal: true,
      text: locale === 'en' ? 'Chat view cleared.' : 'Tampilan percakapan dibersihkan.',
    };
  }

  if (cmd === 'compact') {
    const { compactProjectMessagesHistoryAsync } = await import('./contextCompaction');
    const res = await compactProjectMessagesHistoryAsync(params.projectId);
    if (!res.compacted) {
      return {
        kind: 'instant',
        text:
          locale === 'en'
            ? `Context is already compact (~${res.beforeTokens.toLocaleString('en-US')} tok). Automatic compaction remains active on long turns.`
            : `Konteks sudah ringkas (~${res.beforeTokens.toLocaleString('id-ID')} tok). Pemadatan otomatis tetap aktif pada giliran panjang.`,
      };
    }
    return {
      kind: 'instant',
      text:
        locale === 'en'
          ? `Compacted ${res.removedCount} older messages (~${res.beforeTokens.toLocaleString('en-US')} → ~${res.afterTokens.toLocaleString('en-US')} tok).`
          : `Berhasil meringkas ${res.removedCount} pesan lama (~${res.beforeTokens.toLocaleString('id-ID')} → ~${res.afterTokens.toLocaleString('id-ID')} tok).`,
    };
  }

  if (cmd === 'diff') {
    const st = await getProjectGitStatusAsync(params.projectId).catch(() => null);
    const diff = await getProjectGitDiffAsync(params.projectId).catch(() => ({ diff: '', truncated: false }));
    if (!diff.diff.trim()) {
      return {
        kind: 'instant',
        text: locale === 'en' ? 'No uncommitted Git changes.' : 'Tidak ada perubahan Git yang belum di-commit.',
      };
    }
    const header = st ? `Branch: \`${st.branch}\` | Modified: ${st.modified.length}, Added: ${st.added.length}, Deleted: ${st.deleted.length}` : 'Git diff:';
    return {
      kind: 'instant',
      text: `${header}\n\n\`\`\`diff\n${scrubSecrets(diff.diff, activeSecrets).slice(0, 6000)}\n\`\`\``,
    };
  }

  if (cmd === 'rollback') {
    const versions = await asyncDb.all<{ id: string; label: string; created_at: string }>(
      'SELECT id, label, created_at FROM project_versions WHERE project_id = ? ORDER BY created_at DESC LIMIT 8',
      params.projectId
    );
    if (versions.length === 0) {
      return {
        kind: 'instant',
        text: locale === 'en' ? 'No snapshots available for rollback yet.' : 'Belum ada snapshot versi untuk rollback.',
      };
    }
    const lines = versions.map((v) => `- \`${v.id}\` — ${v.label}`);
    return {
      kind: 'instant',
      text: `${locale === 'en' ? 'Recent snapshots (restore from the Versions / History panel)' : 'Snapshot terbaru (pulihkan lewat panel Riwayat Versi)'}:\n${lines.join('\n')}`,
    };
  }

  if (cmd === 'memory') {
    const mem = await getProjectMemoryAsync(params.projectId);
    return {
      kind: 'instant',
      text: mem.trim()
        ? mem
        : locale === 'en'
          ? 'Project memory is empty.'
          : 'Memori proyek masih kosong.',
    };
  }

  if (cmd === 'hooks') {
    const hooks = await loadProjectHooksAsync(params.projectId, params.userId);
    if (hooks.length === 0) {
      return {
        kind: 'instant',
        text:
          locale === 'en'
            ? 'No lifecycle hooks configured. Add them in Project Settings or `.carmen/hooks.json`.'
            : 'Belum ada aturan hook. Atur di Pengaturan Proyek atau `.carmen/hooks.json`.',
      };
    }
    const lines = hooks.map(
      (h) => `- \`${h.id}\` [${h.enabled ? 'ON' : 'OFF'}] \`${h.event}\` -> \`${h.action}\`${h.matcher?.tool ? ` (tool=${h.matcher.tool})` : ''}`
    );
    return { kind: 'instant', text: lines.join('\n') };
  }

  if (cmd === 'checklist') {
    const items = await getLatestRequirementChecklistAsync(params.projectId);
    if (items.length === 0) {
      return {
        kind: 'instant',
        text: locale === 'en' ? 'No requirement checklist recorded yet.' : 'Belum ada daftar periksa kebutuhan yang tercatat.',
      };
    }
    const lines = items.map(
      (it) => `- [${it.status}] \`${it.id}\` (${it.kind}): ${it.text}${it.evidence.length ? ` — bukti: ${it.evidence.map((e) => e.toolName).join(', ')}` : ''}`
    );
    return { kind: 'instant', text: lines.join('\n') };
  }

  if (cmd === 'budget') {
    const proj = await asyncDb.get<{ max_turn_steps?: number | null; max_turn_cost_usd?: number | null }>(
      'SELECT max_turn_steps, max_turn_cost_usd FROM projects WHERE id = ?',
      params.projectId
    );
    const stepsText = proj?.max_turn_steps ? `${proj.max_turn_steps}` : locale === 'en' ? 'server default' : 'default server';
    const costText = proj?.max_turn_cost_usd ? `$${Number(proj.max_turn_cost_usd).toFixed(2)}` : locale === 'en' ? 'unlimited' : 'tanpa batas';
    return {
      kind: 'instant',
      text:
        locale === 'en'
          ? `Project turn budgets:\n- Max steps per turn: **${stepsText}**\n- Max cost per turn: **${costText}**`
          : `Anggaran giliran proyek:\n- Maks langkah per giliran: **${stepsText}**\n- Maks biaya per giliran: **${costText}**`,
    };
  }

  if (cmd === 'plan') {
    return {
      kind: 'rewrite',
      prompt: args || (locale === 'en' ? 'Inspect the project and propose a plan.' : 'Inspeksi proyek dan susun rencana kerja.'),
      mode: 'build',
      requirePlanApproval: true,
    };
  }
  if (cmd === 'build') {
    return { kind: 'rewrite', prompt: args || trimmed, mode: 'build' };
  }
  if (cmd === 'discuss') {
    return { kind: 'rewrite', prompt: args || trimmed, mode: 'discuss' };
  }
  if (cmd === 'review') {
    return {
      kind: 'rewrite',
      prompt:
        args ||
        (locale === 'en'
          ? 'Perform a thorough read-only code review of the current project diff, checking bugs, security, and verification gaps.'
          : 'Lakukan tinjauan kode read-only atas perubahan proyek saat ini: periksa bug, keamanan, dan celah verifikasi.'),
      mode: 'discuss',
    };
  }
  if (cmd === 'test') {
    return {
      kind: 'rewrite',
      prompt:
        args ||
        (locale === 'en'
          ? 'Run the project test suite and diagnose any failures honestly with exact outputs.'
          : 'Jalankan pengujian proyek dan laporkan hasilnya secara jujur beserta diagnosis jika ada kegagalan.'),
      mode: 'build',
    };
  }
  if (cmd === 'init') {
    return {
      kind: 'rewrite',
      prompt:
        locale === 'en'
          ? 'Inspect the repository structure, scripts, and conventions, then create or refine AGENTS.md and CARMEN.md concisely.'
          : 'Inspeksi struktur repositori, skrip, dan konvensi proyek, lalu buat atau sempurnakan AGENTS.md dan CARMEN.md secara ringkas.',
      mode: 'build',
    };
  }

  // Custom project or plugin command
  const { customCommands } = await loadProjectSlashCommandsAsync(
    params.projectId,
    activeSecrets,
    params.isAdmin,
    params.userId
  );
  const custom = customCommands.find((c) => c.name === cmd);
  if (custom) {
    const rendered = custom.body.includes('$ARGUMENTS')
      ? custom.body.replace(/\$ARGUMENTS/g, args)
      : args
        ? `${custom.body}\n\n${args}`
        : custom.body;
    return {
      kind: 'rewrite',
      prompt: rendered,
      ...(custom.mode ? { mode: custom.mode } : {}),
    };
  }

  return { kind: 'passthrough' };
}
