import type { HookActionKind, HookEventKind, ProjectHookRule } from '../agent/hooksEngine';
import { validateMcpServerConfigInput, type McpServerConfigInput, type McpTransportType } from '../mcp/types';
import type {
  ParsedPluginPackage,
  PluginCommandEntry,
  PluginComponentsBundle,
  PluginIncompatibility,
  PluginPermission,
  PluginSkillEntry,
  PluginSourceFormat,
  PluginSourceType,
  PluginSubagentEntry,
} from './types';

function slugifyPluginName(raw: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return clean || 'plugin';
}

function parseFrontmatter(markdown: string): { meta: Record<string, string | string[]>; body: string } {
  const normalized = markdown.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { meta: {}, body: normalized.trim() };
  }
  const endIdx = normalized.indexOf('\n---', 4);
  if (endIdx === -1) {
    return { meta: {}, body: normalized.trim() };
  }
  const header = normalized.slice(4, endIdx);
  const body = normalized.slice(endIdx + 4).replace(/^\n/, '').trim();
  const meta: Record<string, string | string[]> = {};
  let currentListKey: string | null = null;

  for (const rawLine of header.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (trimmed.startsWith('- ') && currentListKey) {
      const existing = Array.isArray(meta[currentListKey]) ? (meta[currentListKey] as string[]) : [];
      existing.push(trimmed.slice(2).trim().replace(/^['"]|['"]$/g, ''));
      meta[currentListKey] = existing;
      continue;
    }
    const colon = rawLine.indexOf(':');
    if (colon <= 0) {
      currentListKey = null;
      continue;
    }
    const key = rawLine.slice(0, colon).trim().toLowerCase();
    const val = rawLine.slice(colon + 1).trim();
    if (!val) {
      meta[key] = [];
      currentListKey = key;
    } else if (val.startsWith('[') && val.endsWith(']')) {
      meta[key] = val
        .slice(1, -1)
        .split(',')
        .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
        .filter(Boolean);
      currentListKey = null;
    } else {
      meta[key] = val.replace(/^['"]|['"]$/g, '');
      currentListKey = null;
    }
  }
  return { meta, body };
}

function getStringMeta(meta: Record<string, string | string[]>, key: string): string {
  const val = meta[key];
  if (typeof val === 'string') return val.trim();
  if (Array.isArray(val)) return val.join(', ').trim();
  return '';
}

function stripSingleRootPrefix(files: Record<string, string>): Record<string, string> {
  const normalizedEntries = Object.entries(files).map(([rawPath, content]) => [
    rawPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, ''),
    content,
  ] as const);

  if (normalizedEntries.length === 0) return {};

  const topSegments = new Set<string>();
  let allHaveSlash = true;
  for (const [p] of normalizedEntries) {
    const slash = p.indexOf('/');
    if (slash <= 0) {
      allHaveSlash = false;
      break;
    }
    topSegments.add(p.slice(0, slash));
  }

  const out: Record<string, string> = {};
  const stripPrefix = allHaveSlash && topSegments.size === 1 ? `${Array.from(topSegments)[0]}/` : '';
  for (const [p, content] of normalizedEntries) {
    const key = stripPrefix && p.startsWith(stripPrefix) ? p.slice(stripPrefix.length) : p;
    if (key) out[key] = content;
  }
  return out;
}

function normalizeMcpTransport(raw: Record<string, unknown>): McpTransportType | null {
  const rawType = typeof raw.transport === 'string' ? raw.transport : typeof raw.type === 'string' ? raw.type : '';
  const clean = rawType.trim().toLowerCase();
  if (clean === 'stdio') return 'stdio';
  if (clean === 'sse') return 'sse';
  if (clean === 'streamable-http' || clean === 'http' || clean === 'streamable_http') return 'streamable-http';
  if (!clean) {
    if (typeof raw.command === 'string' && raw.command.trim()) return 'stdio';
    if (typeof raw.url === 'string' && raw.url.trim()) return 'streamable-http';
  }
  return null;
}

/**
 * Parses `.mcp.json` / `mcp.json` supporting `{ mcpServers: {...} }`, `{ servers: {...} }`,
 * or single-server objects, validating every entry and reporting incompatibilities honestly.
 */
export function parseMcpJsonConfig(rawJson: string): {
  servers: McpServerConfigInput[];
  incompatibilities: PluginIncompatibility[];
} {
  const servers: McpServerConfigInput[] = [];
  const incompatibilities: PluginIncompatibility[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return {
      servers: [],
      incompatibilities: [
        {
          component: 'mcp',
          item: '.mcp.json',
          reason: `JSON tidak valid: ${err instanceof Error ? err.message : String(err)}`,
        },
      ],
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      servers: [],
      incompatibilities: [
        { component: 'mcp', item: '.mcp.json', reason: 'Format JSON harus berupa objek konfigurasi MCP.' },
      ],
    };
  }

  const obj = parsed as Record<string, unknown>;
  let entries: Array<[string, unknown]>;
  if (obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers)) {
    entries = Object.entries(obj.mcpServers as Record<string, unknown>);
  } else if (obj.servers && typeof obj.servers === 'object' && !Array.isArray(obj.servers)) {
    entries = Object.entries(obj.servers as Record<string, unknown>);
  } else if (typeof obj.name === 'string' && (typeof obj.url === 'string' || typeof obj.command === 'string')) {
    entries = [[obj.name, obj]];
  } else {
    return {
      servers: [],
      incompatibilities: [
        {
          component: 'mcp',
          item: '.mcp.json',
          reason: 'Tidak ditemukan objek `mcpServers` atau `servers` yang valid.',
        },
      ],
    };
  }

  for (const [serverName, rawDef] of entries) {
    if (!rawDef || typeof rawDef !== 'object' || Array.isArray(rawDef)) {
      incompatibilities.push({ component: 'mcp', item: serverName, reason: 'Definisi server MCP bukan objek.' });
      continue;
    }
    const def = rawDef as Record<string, unknown>;
    const transport = normalizeMcpTransport(def);
    if (!transport) {
      incompatibilities.push({
        component: 'mcp',
        item: serverName,
        reason: `Transport MCP "${String(def.transport ?? def.type ?? '')}" tidak didukung (gunakan stdio, sse, atau streamable-http).`,
      });
      continue;
    }

    const rawCmd = typeof def.command === 'string' ? def.command : '';
    const rawArgs = Array.isArray(def.args) ? def.args.map(String) : [];
    if (
      /\$\{(?:CLAUDE_PLUGIN_ROOT|CODEX_PLUGIN_ROOT|PLUGIN_ROOT)\}/i.test(rawCmd) ||
      rawArgs.some((a) => /\$\{(?:CLAUDE_PLUGIN_ROOT|CODEX_PLUGIN_ROOT|PLUGIN_ROOT)\}/i.test(a))
    ) {
      incompatibilities.push({
        component: 'mcp',
        item: serverName,
        reason: 'Referensi path binary lokal `${CLAUDE_PLUGIN_ROOT}` / host binary tidak diizinkan di sandbox CARMEN.',
      });
      continue;
    }

    const candidate: Record<string, unknown> = {
      name: serverName,
      transport,
      enabled: def.disabled === true ? false : def.enabled !== false,
      ...(typeof def.url === 'string' ? { url: def.url } : {}),
      ...(def.headers && typeof def.headers === 'object' ? { headers: def.headers } : {}),
      ...(typeof def.command === 'string' ? { command: def.command } : {}),
      ...(Array.isArray(def.args) ? { args: def.args } : {}),
      ...(def.env && typeof def.env === 'object' ? { env: def.env } : {}),
      ...(def.timeoutMs !== undefined ? { timeoutMs: def.timeoutMs } : {}),
    };

    const validated = validateMcpServerConfigInput(candidate);
    if (!validated.valid || !validated.normalized) {
      incompatibilities.push({
        component: 'mcp',
        item: serverName,
        reason: validated.error || 'Konfigurasi server MCP tidak valid.',
      });
      continue;
    }
    const n = validated.normalized;
    servers.push({
      name: n.name,
      transport: n.transport,
      enabled: n.enabled,
      ...(n.url ? { url: n.url } : {}),
      ...(Object.keys(n.headers).length > 0 ? { headers: n.headers } : {}),
      ...(n.command ? { command: n.command } : {}),
      ...(n.args.length > 0 ? { args: n.args } : {}),
      ...(Object.keys(n.env).length > 0 ? { env: n.env } : {}),
      timeoutMs: n.timeoutMs,
    });
  }

  return { servers, incompatibilities };
}

function parseHooksConfig(
  rawJson: string,
  sourcePath: string,
  incompatibilities: PluginIncompatibility[]
): ProjectHookRule[] {
  const out: ProjectHookRule[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    incompatibilities.push({
      component: 'hook',
      item: sourcePath,
      reason: `JSON hooks tidak valid: ${err instanceof Error ? err.message : String(err)}`,
    });
    return out;
  }

  const mapEvent = (rawEv: string): HookEventKind | null => {
    const clean = rawEv.trim();
    if (clean === 'before_tool' || clean === 'PreToolUse') return 'before_tool';
    if (clean === 'after_tool' || clean === 'PostToolUse') return 'after_tool';
    if (clean === 'on_finish' || clean === 'Stop' || clean === 'SessionEnd') return 'on_finish';
    return null;
  };

  if (Array.isArray(parsed)) {
    parsed.forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const r = item as Record<string, unknown>;
      const ev = mapEvent(String(r.event || ''));
      const action = String(r.action || '') as HookActionKind;
      if (!ev || !['block', 'inject_context', 'command'].includes(action)) {
        incompatibilities.push({
          component: 'hook',
          item: `${sourcePath}[${idx}]`,
          reason: `Event/action hook tidak didukung (${String(r.event)} / ${String(r.action)}).`,
        });
        return;
      }
      out.push({
        id: String(r.id || `plugin_hook_${idx + 1}`).slice(0, 64),
        name: typeof r.name === 'string' ? r.name.slice(0, 80) : undefined,
        event: ev,
        enabled: r.enabled !== false,
        ...(r.matcher && typeof r.matcher === 'object' ? { matcher: r.matcher as ProjectHookRule['matcher'] } : {}),
        action,
        ...(typeof r.message === 'string' ? { message: r.message } : {}),
        ...(typeof r.command === 'string' ? { command: r.command } : {}),
        ...(typeof r.timeoutMs === 'number' ? { timeoutMs: r.timeoutMs } : {}),
      });
    });
    return out;
  }

  if (parsed && typeof parsed === 'object') {
    const rootObj = parsed as Record<string, unknown>;
    const hooksObj =
      rootObj.hooks && typeof rootObj.hooks === 'object' && !Array.isArray(rootObj.hooks)
        ? (rootObj.hooks as Record<string, unknown>)
        : rootObj;

    for (const [rawEventName, entries] of Object.entries(hooksObj)) {
      const ev = mapEvent(rawEventName);
      if (!ev) {
        incompatibilities.push({
          component: 'hook',
          item: `${sourcePath}:${rawEventName}`,
          reason: `Event hook "${rawEventName}" tidak didukung oleh runtime hooks CARMEN (hanya before_tool/PreToolUse, after_tool/PostToolUse, on_finish/Stop).`,
        });
        continue;
      }
      if (!Array.isArray(entries)) continue;
      entries.forEach((entry, idx) => {
        if (!entry || typeof entry !== 'object') return;
        const e = entry as Record<string, unknown>;
        const matcher = typeof e.matcher === 'string' && e.matcher.trim() ? { tool: e.matcher.trim() } : undefined;
        const nestedHooks = Array.isArray(e.hooks) ? e.hooks : [e];
        nestedHooks.forEach((nh, nIdx) => {
          if (!nh || typeof nh !== 'object') return;
          const h = nh as Record<string, unknown>;
          const cmd = typeof h.command === 'string' ? h.command.trim() : '';
          const prompt = typeof h.prompt === 'string' ? h.prompt.trim() : '';
          if (cmd) {
            if (/\$\{(?:CLAUDE_PLUGIN_ROOT|CODEX_PLUGIN_ROOT)\}/i.test(cmd)) {
              incompatibilities.push({
                component: 'hook',
                item: `${sourcePath}:${rawEventName}[${idx}.${nIdx}]`,
                reason: 'Perintah hook memakai `${CLAUDE_PLUGIN_ROOT}` / path host eksternal yang tidak didukung sandbox.',
              });
              return;
            }
            out.push({
              id: `${ev}_${idx}_${nIdx}`.slice(0, 64),
              name: typeof h.name === 'string' ? h.name : `${rawEventName} #${idx + 1}`,
              event: ev,
              enabled: true,
              ...(matcher ? { matcher } : {}),
              action: 'command',
              command: cmd,
              ...(typeof h.timeout === 'number' ? { timeoutMs: Math.min(30_000, Math.max(500, h.timeout)) } : {}),
            });
          } else if (prompt) {
            out.push({
              id: `${ev}_${idx}_${nIdx}`.slice(0, 64),
              name: typeof h.name === 'string' ? h.name : `${rawEventName} #${idx + 1}`,
              event: ev,
              enabled: true,
              ...(matcher ? { matcher } : {}),
              action: 'inject_context',
              message: prompt,
            });
          } else {
            incompatibilities.push({
              component: 'hook',
              item: `${sourcePath}:${rawEventName}[${idx}.${nIdx}]`,
              reason: 'Hook tidak memiliki `command` atau `prompt` yang dapat dieksekusi.',
            });
          }
        });
      });
    }
  }

  return out;
}

/**
 * Parses a unified plugin package from a flat file map, supporting:
 * - CARMEN unified plugins (`carmen-plugin.json` / `plugin.json`)
 * - Claude Code plugins (`.claude-plugin/plugin.json`)
 * - OpenAI Codex / Agent Plugins (`.codex-plugin/plugin.json`)
 * - Zero-manifest auto-discovery (`skills/`, `agents/`, `commands/`, `hooks/`, `.mcp.json`)
 */
export function parseUnifiedPluginFromFiles(
  rawFiles: Record<string, string>,
  opts: { sourceType: PluginSourceType; sourceRef: string }
): ParsedPluginPackage {
  const files = stripSingleRootPrefix(rawFiles);
  const paths = Object.keys(files).sort();
  const incompatibilities: PluginIncompatibility[] = [];

  let sourceFormat: PluginSourceFormat = 'agent-plugin';
  let manifest: Record<string, unknown> = {};

  const manifestCandidates: Array<[string, PluginSourceFormat]> = [
    ['carmen-plugin.json', 'carmen'],
    ['carmen.plugin.json', 'carmen'],
    ['plugin.json', 'carmen'],
    ['.claude-plugin/plugin.json', 'claude-code'],
    ['.codex-plugin/plugin.json', 'codex'],
  ];

  for (const [mPath, fmt] of manifestCandidates) {
    if (files[mPath]) {
      try {
        const parsed = JSON.parse(files[mPath]);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          manifest = parsed as Record<string, unknown>;
          sourceFormat = fmt;
        }
      } catch (err) {
        incompatibilities.push({
          component: 'manifest',
          item: mPath,
          reason: `Manifest JSON tidak valid: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      break;
    }
  }

  // Flag known unsupported host-level fields honestly
  if (manifest.lspServers) {
    incompatibilities.push({
      component: 'other',
      item: 'lspServers',
      reason: 'Konfigurasi `lspServers` eksternal belum didukung di paket plugin CARMEN.',
    });
  }
  if (manifest.monitors) {
    incompatibilities.push({
      component: 'other',
      item: 'monitors',
      reason: 'Background `monitors` khusus Claude Code tidak didukung di CARMEN.',
    });
  }
  if (manifest.ui || manifest.platformConnector || manifest.openaiConnector) {
    incompatibilities.push({
      component: 'other',
      item: 'platformConnector/ui',
      reason: 'Konektor proprietary platform atau host UI extension tidak kompatibel dengan CARMEN.',
    });
  }

  const components: PluginComponentsBundle = {
    skills: [],
    subagents: [],
    commands: [],
    hooks: [],
    mcpServers: [],
  };

  // 1. Skills: root SKILL.md or skills/**/SKILL.md
  for (const p of paths) {
    if (p === 'SKILL.md' || /^skills\/.+\/SKILL\.md$/i.test(p)) {
      const { meta } = parseFrontmatter(files[p]);
      const fallbackSlug = p === 'SKILL.md' ? String(manifest.name || 'plugin-skill') : p.split('/').slice(-2, -1)[0];
      const name = getStringMeta(meta, 'name') || fallbackSlug;
      const slug = slugifyPluginName(name);
      const description = getStringMeta(meta, 'description') || `Bundled skill from ${String(manifest.name || opts.sourceRef)}`;
      const entry: PluginSkillEntry = {
        slug,
        name,
        description,
        markdown: files[p],
        sourcePath: p,
      };
      components.skills.push(entry);
    }
  }

  // 2. Subagents: agents/*.md
  for (const p of paths) {
    if (/^agents\/[^/]+\.md$/i.test(p)) {
      const { meta, body } = parseFrontmatter(files[p]);
      const fileBase = p.replace(/^agents\//i, '').replace(/\.md$/i, '');
      const name = getStringMeta(meta, 'name') || fileBase;
      const description = getStringMeta(meta, 'description') || `Subagent ${name}`;
      const role = getStringMeta(meta, 'role') || 'backend_engineer';
      const toolsRaw = meta.tools;
      const tools = Array.isArray(toolsRaw)
        ? toolsRaw
        : typeof toolsRaw === 'string' && toolsRaw
          ? toolsRaw.split(',').map((s) => s.trim()).filter(Boolean)
          : [];
      const entry: PluginSubagentEntry = { name, description, role, tools, prompt: body, sourcePath: p };
      components.subagents.push(entry);
    }
  }

  // 3. Slash Commands: commands/*.md
  for (const p of paths) {
    if (/^commands\/[^/]+\.md$/i.test(p)) {
      const { meta, body } = parseFrontmatter(files[p]);
      const fileBase = p.replace(/^commands\//i, '').replace(/\.md$/i, '');
      const name = slugifyPluginName(getStringMeta(meta, 'name') || fileBase);
      const description = getStringMeta(meta, 'description') || `Plugin command /${name}`;
      const argumentHint = getStringMeta(meta, 'argument-hint') || getStringMeta(meta, 'argumenthint') || undefined;
      const rawMode = getStringMeta(meta, 'mode').toLowerCase();
      const entry: PluginCommandEntry = {
        name,
        description,
        ...(argumentHint ? { argumentHint } : {}),
        ...(rawMode === 'build' || rawMode === 'discuss' ? { mode: rawMode } : {}),
        body,
        sourcePath: p,
      };
      components.commands.push(entry);
    }
  }

  // 4. Hooks: hooks/hooks.json or manifest.hooks
  const hookFiles = paths.filter((p) => p === 'hooks/hooks.json' || p === 'hooks.json');
  for (const hf of hookFiles) {
    components.hooks.push(...parseHooksConfig(files[hf], hf, incompatibilities));
  }
  if (manifest.hooks && typeof manifest.hooks === 'object') {
    components.hooks.push(...parseHooksConfig(JSON.stringify(manifest.hooks), 'manifest.hooks', incompatibilities));
  }

  // 5. MCP Servers: .mcp.json, mcp.json, or manifest.mcpServers
  const mcpFiles = paths.filter((p) => p === '.mcp.json' || p === 'mcp.json');
  for (const mf of mcpFiles) {
    const res = parseMcpJsonConfig(files[mf]);
    components.mcpServers.push(...res.servers);
    incompatibilities.push(...res.incompatibilities);
  }
  if (manifest.mcpServers && typeof manifest.mcpServers === 'object') {
    const res = parseMcpJsonConfig(JSON.stringify({ mcpServers: manifest.mcpServers }));
    components.mcpServers.push(...res.servers);
    incompatibilities.push(...res.incompatibilities);
  }

  if (
    Object.keys(manifest).length === 0 &&
    components.mcpServers.length > 0 &&
    components.skills.length === 0 &&
    components.subagents.length === 0 &&
    components.commands.length === 0 &&
    components.hooks.length === 0
  ) {
    sourceFormat = 'mcp-only';
  }

  // Compute explicit permissions required by bundled components
  const permSet = new Set<PluginPermission>();
  if (components.skills.length > 0) permSet.add('skills:inject');
  if (components.subagents.length > 0) permSet.add('subagents:delegate');
  if (components.commands.length > 0) permSet.add('commands:register');
  if (components.hooks.length > 0) permSet.add('hooks:run');
  if (components.mcpServers.length > 0) {
    permSet.add('mcp:connect');
    for (const s of components.mcpServers) {
      if (s.transport === 'stdio') permSet.add('mcp:stdio');
      if (s.transport === 'sse' || s.transport === 'streamable-http') {
        permSet.add('mcp:http');
        permSet.add('network:external');
      }
      if ((s.headers && Object.keys(s.headers).length > 0) || (s.env && Object.keys(s.env).length > 0)) {
        permSet.add('secrets:read');
      }
    }
  }
  if (Array.isArray(manifest.permissions)) {
    for (const p of manifest.permissions) {
      if (typeof p === 'string' && ['skills:inject', 'subagents:delegate', 'commands:register', 'hooks:run', 'mcp:connect', 'mcp:stdio', 'mcp:http', 'network:external', 'secrets:read'].includes(p)) {
        permSet.add(p as PluginPermission);
      }
    }
  }

  const rawName =
    (typeof manifest.name === 'string' && manifest.name.trim()) ||
    components.skills[0]?.name ||
    components.mcpServers[0]?.name ||
    opts.sourceRef.split('/').pop()?.replace(/\.(git|zip)$/i, '') ||
    'carmen-plugin';

  const slug = slugifyPluginName(
    (typeof manifest.slug === 'string' && manifest.slug.trim()) || rawName
  );

  return {
    slug,
    name: rawName.slice(0, 120),
    version: (typeof manifest.version === 'string' && manifest.version.trim()) || '1.0.0',
    description: (typeof manifest.description === 'string' && manifest.description.trim()) || '',
    ...(typeof manifest.author === 'string' && manifest.author.trim()
      ? { author: manifest.author.trim().slice(0, 100) }
      : {}),
    sourceFormat,
    sourceType: opts.sourceType,
    sourceRef: opts.sourceRef.slice(0, 300),
    manifest,
    components,
    requestedPermissions: Array.from(permSet),
    incompatibilities,
  };
}
