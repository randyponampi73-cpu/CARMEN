import type { ProjectHookRule } from '../agent/hooksEngine';
import type { McpServerConfigInput } from '../mcp/types';

export type PluginSourceFormat = 'carmen' | 'claude-code' | 'codex' | 'agent-plugin' | 'mcp-only';
export type PluginSourceType = 'git' | 'zip' | 'folder' | 'json';

export type PluginPermission =
  | 'skills:inject'
  | 'subagents:delegate'
  | 'commands:register'
  | 'hooks:run'
  | 'mcp:connect'
  | 'mcp:stdio'
  | 'mcp:http'
  | 'network:external'
  | 'secrets:read';

export interface PluginIncompatibility {
  component: 'manifest' | 'skill' | 'subagent' | 'command' | 'hook' | 'mcp' | 'other';
  item: string;
  reason: string;
}

export interface PluginSkillEntry {
  slug: string;
  name: string;
  description: string;
  markdown: string;
  sourcePath: string;
}

export interface PluginSubagentEntry {
  name: string;
  description: string;
  role: string;
  tools: string[];
  prompt: string;
  sourcePath: string;
}

export interface PluginCommandEntry {
  name: string;
  description: string;
  argumentHint?: string;
  mode?: 'build' | 'discuss';
  body: string;
  sourcePath: string;
}

export interface PluginComponentsBundle {
  skills: PluginSkillEntry[];
  subagents: PluginSubagentEntry[];
  commands: PluginCommandEntry[];
  hooks: ProjectHookRule[];
  mcpServers: McpServerConfigInput[];
}

export interface ParsedPluginPackage {
  slug: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  sourceFormat: PluginSourceFormat;
  sourceType: PluginSourceType;
  sourceRef: string;
  manifest: Record<string, unknown>;
  components: PluginComponentsBundle;
  requestedPermissions: PluginPermission[];
  incompatibilities: PluginIncompatibility[];
}

export interface PublicInstalledPluginRecord {
  id: string;
  userId: string;
  projectId: string | null;
  slug: string;
  name: string;
  version: string;
  description: string;
  sourceFormat: PluginSourceFormat;
  sourceType: PluginSourceType;
  sourceRef: string;
  componentCounts: {
    skills: number;
    subagents: number;
    commands: number;
    hooks: number;
    mcpServers: number;
  };
  components: {
    skills: Array<{ slug: string; name: string; description: string; sourcePath: string }>;
    subagents: Array<{ name: string; description: string; role: string; sourcePath: string }>;
    commands: Array<{ name: string; description: string; argumentHint?: string; sourcePath: string }>;
    hooks: Array<{ id: string; name?: string; event: string; action: string; enabled: boolean }>;
    mcpServers: Array<{ name: string; transport: string; url?: string; command?: string }>;
  };
  requestedPermissions: PluginPermission[];
  approvedPermissions: PluginPermission[];
  incompatibilities: PluginIncompatibility[];
  secretKeys: string[];
  enabled: boolean;
  approved: boolean;
  approvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
