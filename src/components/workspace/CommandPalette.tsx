import {
  Activity,
  Code2,
  Columns2,
  Cpu,
  Database,
  Download,
  Eye,
  FileCode,
  FileText,
  GitBranch,
  KeyRound,
  Maximize2,
  PanelLeft,
  Plug,
  Rocket,
  Search,
  Settings,
  Terminal as TerminalIcon,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { Locale, ProjectFile } from '../../types';
import { ModalShell } from '../ConfirmDialog';

export type CommandPaletteActionId =
  | 'tab:preview'
  | 'tab:code'
  | 'tab:terminal'
  | 'tab:database'
  | 'tab:activity'
  | 'layout:split'
  | 'layout:wide-chat'
  | 'layout:focus-workspace'
  | 'toggle:chat'
  | 'modal:env'
  | 'modal:rules'
  | 'modal:git'
  | 'modal:mcp'
  | 'modal:workflow'
  | 'modal:deploy'
  | 'action:export-zip'
  | 'action:settings';

interface CommandPaletteProps {
  open: boolean;
  locale: Locale;
  files: ProjectFile[];
  onClose: () => void;
  onSelectFile: (filePath: string) => void;
  onSelectAction: (action: CommandPaletteActionId) => void;
}

type PaletteSection = 'view' | 'tools' | 'file';

interface PaletteItem {
  id: string;
  group: 'action' | 'file';
  section: PaletteSection;
  label: string;
  subtitle?: string;
  shortcut?: string;
  keywords: string;
  icon: typeof Search;
  onRun: () => void;
}

export function CommandPalette(props: CommandPaletteProps) {
  if (!props.open) return null;
  return <CommandPaletteDialog {...props} />;
}

function CommandPaletteDialog({
  locale,
  files,
  onClose,
  onSelectFile,
  onSelectAction,
}: CommandPaletteProps) {
  const isId = locale === 'id';
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  const allItems = useMemo<PaletteItem[]>(() => {
    const runAction = (id: CommandPaletteActionId) => {
      onClose();
      onSelectAction(id);
    };

    const actions: PaletteItem[] = [
      {
        id: 'act-layout-split',
        group: 'action',
        section: 'view',
        label: isId ? 'Mode Split Seimbang (30 / 70)' : 'Balanced Split Layout (30 / 70)',
        subtitle: isId ? 'Chat AI 30% & Workspace 70%' : 'AI Chat 30% & Workspace 70%',
        keywords: 'layout split balanced default reset',
        icon: Columns2,
        onRun: () => runAction('layout:split'),
      },
      {
        id: 'act-layout-wide',
        group: 'action',
        section: 'view',
        label: isId ? 'Mode Chat Lebar (42 / 58)' : 'Wide AI Chat Layout (42 / 58)',
        subtitle: isId ? 'Perlebar panel chat AI' : 'Expand AI chat workspace',
        keywords: 'layout wide chat ai split',
        icon: PanelLeft,
        onRun: () => runAction('layout:wide-chat'),
      },
      {
        id: 'act-layout-focus',
        group: 'action',
        section: 'view',
        label: isId ? 'Mode Fokus Penuh Workspace' : 'Focus Full Workspace Mode',
        subtitle: isId ? 'Sembunyikan panel chat AI' : 'Hide AI chat sidebar for full width',
        keywords: 'layout focus full zen maximize hide chat',
        icon: Maximize2,
        onRun: () => runAction('layout:focus-workspace'),
      },
      {
        id: 'act-toggle-chat',
        group: 'action',
        section: 'view',
        label: isId ? 'Tampilkan / Sembunyikan Panel Chat AI' : 'Toggle AI Chat Panel',
        shortcut: '⌘B',
        keywords: 'toggle chat sidebar panel ai',
        icon: PanelLeft,
        onRun: () => runAction('toggle:chat'),
      },
      {
        id: 'act-preview',
        group: 'action',
        section: 'view',
        label: isId ? 'Buka Tab Pratinjau' : 'Open Preview Tab',
        shortcut: '⌘1',
        keywords: 'preview pratinjau live tab',
        icon: Eye,
        onRun: () => runAction('tab:preview'),
      },
      {
        id: 'act-code',
        group: 'action',
        section: 'view',
        label: isId ? 'Buka Tab Code' : 'Open Code Tab',
        shortcut: '⌘2',
        keywords: 'code kode editor monaco files',
        icon: Code2,
        onRun: () => runAction('tab:code'),
      },
      {
        id: 'act-terminal',
        group: 'action',
        section: 'view',
        label: isId ? 'Buka Tab Terminal' : 'Open Terminal Tab',
        shortcut: '⌘3',
        keywords: 'terminal shell console command npm',
        icon: TerminalIcon,
        onRun: () => runAction('tab:terminal'),
      },
      {
        id: 'act-database',
        group: 'action',
        section: 'view',
        label: isId ? 'Buka Tab Database' : 'Open Database Tab',
        shortcut: '⌘4',
        keywords: 'database sql postgres tables inspector',
        icon: Database,
        onRun: () => runAction('tab:database'),
      },
      {
        id: 'act-activity',
        group: 'action',
        section: 'view',
        label: isId ? 'Buka Tab Aktivitas' : 'Open Activity Tab',
        shortcut: '⌘5',
        keywords: 'activity aktivitas log history versions',
        icon: Activity,
        onRun: () => runAction('tab:activity'),
      },
      {
        id: 'act-git',
        group: 'action',
        section: 'tools',
        label: isId ? 'Git & Riwayat Commit' : 'Git & Commit History',
        keywords: 'git commit branch diff github push',
        icon: GitBranch,
        onRun: () => runAction('modal:git'),
      },
      {
        id: 'act-deploy',
        group: 'action',
        section: 'tools',
        label: isId ? 'Deploy Proyek' : 'Deploy Project',
        keywords: 'deploy publish vercel netlify cloudflare render',
        icon: Rocket,
        onRun: () => runAction('modal:deploy'),
      },
      {
        id: 'act-mcp',
        group: 'action',
        section: 'tools',
        label: isId ? 'Konfigurasi MCP Server' : 'Configure MCP Servers',
        keywords: 'mcp model context protocol server tools',
        icon: Plug,
        onRun: () => runAction('modal:mcp'),
      },
      {
        id: 'act-workflow',
        group: 'action',
        section: 'tools',
        label: isId ? 'Engineering Workflow' : 'Engineering Workflows',
        keywords: 'workflow pipeline tasks plan autonomous',
        icon: Cpu,
        onRun: () => runAction('modal:workflow'),
      },
      {
        id: 'act-env',
        group: 'action',
        section: 'tools',
        label: isId ? 'Kelola Environment Variables' : 'Manage Environment Variables',
        keywords: 'env environment secrets variables keys',
        icon: KeyRound,
        onRun: () => runAction('modal:env'),
      },
      {
        id: 'act-rules',
        group: 'action',
        section: 'tools',
        label: isId ? 'Aturan Proyek (Project Rules)' : 'Edit Project Rules',
        keywords: 'rules prompt instructions guidelines',
        icon: FileText,
        onRun: () => runAction('modal:rules'),
      },
      {
        id: 'act-export',
        group: 'action',
        section: 'tools',
        label: isId ? 'Ekspor Proyek ke ZIP' : 'Export Project as ZIP',
        keywords: 'export download zip archive',
        icon: Download,
        onRun: () => runAction('action:export-zip'),
      },
      {
        id: 'act-settings',
        group: 'action',
        section: 'tools',
        label: isId ? 'Pengaturan Provider & Model AI' : 'AI Provider & Model Settings',
        keywords: 'settings provider api key ollama model',
        icon: Settings,
        onRun: () => runAction('action:settings'),
      },
    ];

    const fileItems: PaletteItem[] = files.map((file) => ({
      id: `file:${file.path}`,
      group: 'file',
      section: 'file',
      label: file.path,
      subtitle: isId ? 'Buka di Editor Kode' : 'Open in Code Editor',
      keywords: `file ${file.path.toLowerCase()}`,
      icon: FileCode,
      onRun: () => {
        onClose();
        onSelectFile(file.path);
      },
    }));

    return [...actions, ...fileItems];
  }, [files, isId, onClose, onSelectAction, onSelectFile]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      const actions = allItems.filter((item) => item.group === 'action');
      const topFiles = allItems.filter((item) => item.group === 'file').slice(0, 12);
      return [...actions, ...topFiles];
    }
    const tokens = q.split(/\s+/).filter(Boolean);
    return allItems
      .filter((item) => {
        const haystack = `${item.label} ${item.subtitle ?? ''} ${item.keywords}`.toLowerCase();
        return tokens.every((tok) => haystack.includes(tok));
      })
      .slice(0, 40);
  }, [allItems, query]);

  const sectionHeaders: Record<PaletteSection, string> = {
    view: isId ? 'TAMPILAN' : 'VIEW',
    tools: isId ? 'ALAT PROYEK' : 'PROJECT TOOLS',
    file: isId ? 'FILE' : 'FILES',
  };

  const boundedIndex = filtered.length === 0 ? 0 : Math.min(selectedIndex, filtered.length - 1);
  const listboxId = useId();
  const activeOptionId = filtered[boundedIndex] ? `${listboxId}-opt-${filtered[boundedIndex].id}` : undefined;

  return (
    <ModalShell
      open
      onClose={onClose}
      ariaLabel={isId ? 'Palet Perintah Workspace' : 'Workspace Command Palette'}
      maxWidthClass="max-w-[560px]"
      position="top"
      className="!p-0 !overflow-hidden !bg-[var(--surface)] !border-[var(--border-strong)] carmen-card-hairline flex flex-col !max-h-[72vh]"
    >
      <div className="px-4 h-12 border-b border-[var(--border)] flex items-center gap-2.5 shrink-0">
        <Search className="w-4 h-4 text-[var(--text-muted)] shrink-0" strokeWidth={1.6} />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls={listboxId}
          aria-activedescendant={activeOptionId}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setSelectedIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              onClose();
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              if (filtered.length > 0) setSelectedIndex((i) => (i + 1) % filtered.length);
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              if (filtered.length > 0) setSelectedIndex((i) => (i - 1 + filtered.length) % filtered.length);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              const target = filtered[boundedIndex];
              if (target) target.onRun();
            }
          }}
          placeholder={isId ? 'Ketik perintah atau cari file...' : 'Type a command or search files...'}
          aria-label={isId ? 'Cari perintah atau file' : 'Search commands or files'}
          className="flex-1 bg-transparent text-[13.5px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none"
        />
        <button
          type="button"
          onClick={onClose}
          aria-label={isId ? 'Tutup palet perintah' : 'Close command palette'}
          className="h-8 px-2.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-2)] text-[11px] font-mono text-[var(--text)] hover:border-[var(--accent-border)] flex items-center justify-center cursor-pointer"
        >
          ESC
        </button>
      </div>

      <div
        id={listboxId}
        role="listbox"
        aria-label={isId ? 'Hasil palet perintah' : 'Command palette results'}
        className="flex-1 overflow-y-auto p-2 space-y-0.5"
      >
        {filtered.length === 0 ? (
          <div className="px-3 py-8 text-center text-[13px] text-[var(--text-muted)]">
            {isId ? 'Tidak ada file atau perintah yang cocok.' : 'No matching files or commands.'}
          </div>
        ) : (
          filtered.map((item, idx) => {
            const Icon = item.icon;
            const isSelected = idx === boundedIndex;
            const prevSection = idx > 0 ? filtered[idx - 1].section : null;
            const showHeader = item.section !== prevSection;
            return (
              <div key={item.id}>
                {showHeader && (
                  <div
                    role="presentation"
                    className={`px-2.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)] ${
                      idx === 0 ? 'pt-1 pb-1.5' : 'pt-3 pb-1.5'
                    }`}
                  >
                    {sectionHeaders[item.section]}
                  </div>
                )}
                <button
                  id={`${listboxId}-opt-${item.id}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={item.onRun}
                  className={`w-full min-h-[36px] px-2.5 py-2 rounded-[6px] border flex items-center justify-between gap-2 text-left cursor-pointer transition-colors ${
                    isSelected
                      ? 'bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--text)]'
                      : 'border-transparent text-[var(--text)] hover:bg-[var(--surface-2)]'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon
                      className={`w-4 h-4 shrink-0 ${isSelected ? 'text-[var(--accent-text)]' : 'text-[var(--text-muted)]'}`}
                      strokeWidth={1.6}
                    />
                    <span className="min-w-0">
                      <span
                        className={`block text-[13px] truncate ${
                          item.group === 'file' ? 'font-mono' : 'font-medium'
                        } text-[var(--text)]`}
                      >
                        {item.label}
                      </span>
                      {item.subtitle && (
                        <span className="block text-[11px] text-[var(--text-muted)] truncate">{item.subtitle}</span>
                      )}
                    </span>
                  </span>
                  {item.shortcut ? (
                    <kbd
                      className={`text-[11px] font-mono px-1.5 py-0.5 rounded-[4px] border shrink-0 ${
                        isSelected
                          ? 'border-[var(--accent-border)] bg-[var(--bg)] text-[var(--text)]'
                          : 'border-[var(--border-strong)] bg-[var(--bg)] text-[var(--text-muted)]'
                      }`}
                    >
                      {item.shortcut}
                    </kbd>
                  ) : item.group === 'file' ? (
                    <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded-[4px] border border-[var(--border)] text-[var(--text-muted)] shrink-0">
                      File
                    </span>
                  ) : null}
                </button>
              </div>
            );
          })
        )}
      </div>

      <div className="px-4 py-2 border-t border-[var(--border)] bg-[var(--bg)] flex items-center justify-between text-[11px] text-[var(--text-muted)] shrink-0">
        <span>
          ↑↓ {isId ? 'Navigasi' : 'Navigate'} · ↵ {isId ? 'Pilih' : 'Select'} · ESC {isId ? 'Tutup' : 'Close'}
        </span>
        <span className="font-mono">⌘K / Ctrl+K</span>
      </div>
    </ModalShell>
  );
}
