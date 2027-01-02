import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  FileText,
  GitCompare,
  Globe,
  HelpCircle,
  History,
  ListChecks,
  Minimize2,
  Paperclip,
  Pencil,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import { Fragment, memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { COPY, formatActionVerb } from '../../i18n';
import type { ContextUsageState } from '../../hooks/useWorkspaceChat';
import {
  getAgentToolCategory,
  parseRunCommandPresentation,
  summarizeAgentSteps,
} from '../../lib/agentStepsFormat';
import { extractPlanSection, parseMarkdownSegments } from '../../lib/chatMarkdown';
import { getChatPanelBannerState } from '../../lib/chatUiState';
import { computeVirtualWindow } from '../../lib/virtualList';
import {
  formatAttachmentSize,
  MAX_CHAT_ATTACHMENTS_PER_MESSAGE,
  validateChatAttachmentMeta,
} from '../../../shared/chatAttachments';
import type {
  AgentPlanSummary,
  AgentTaskState,
  ChatAttachmentPayload,
  ChatAttachmentSummary,
  ChatMessage,
  ChecklistComplianceReport,
  CheckpointExtensionRequestEvent,
  EditablePlanStep,
  FallbackEvent,
  Locale,
  PermissionRequestEvent,
  PermissionRiskCategory,
  PlanApprovalRequestEvent,
  ProviderModel,
  ProviderType,
  RequirementChecklistItem,
  SkillMetadataItem,
  SkillTurnTraceItem,
  SlashCommandMeta,
  SubagentEventPayload,
  TodoItemRecord,
  ToolActionEvent,
  UserQuestionRequestEvent,
  VerificationGateSummary,
} from '../../types';
import { ModelSelect } from '../CustomSelect';
import { ModelCreatorLogo, ModelIdentityInline } from '../ModelIdentityBadge';
import { TierBadge } from '../ProviderBadge';

// Matches the server notice emitted when a turn stops because the per-turn step budget ran out.
const STEP_LIMIT_NOTICE_PATTERN = /Batas \d+ langkah per giliran tercapai/;

interface ChatPanelProps {
  locale: Locale;
  messages: ChatMessage[];
  streaming: boolean;
  streamingText: string;
  streamingActions: ToolActionEvent[];
  streamingPlan?: AgentPlanSummary | null;
  fallbackNotice?: FallbackEvent | null;
  streamWarning: string | null;
  streamError: string | null;
  mode: 'build' | 'discuss';
  onModeChange: (m: 'build' | 'discuss') => void;
  requirePlanApproval?: boolean;
  onRequirePlanApprovalChange?: (next: boolean) => void;
  models: ProviderModel[];
  selectedModelKey: string;
  onSelectModelKey: (k: string) => void;
  inputValue: string;
  onInputChange: (val: string) => void;
  attachedImage?: { base64: string; mimeType: string; previewUrl: string; label?: string } | null;
  onClearAttachedImage?: () => void;
  canRetry?: boolean;
  onRetry?: () => void;
  onSend: (
    prompt: string,
    opts?: {
      attachments?: ChatAttachmentPayload[];
      attachmentSummaries?: ChatAttachmentSummary[];
    }
  ) => void;
  onContinue?: () => void;
  onStop: () => void;
  onRestoreVersion: (versionId: string) => void;
  onOpenDiff: (versionId: string) => void;
  onOpenSettings: () => void;
  availableSkills?: SkillMetadataItem[];
  slashCommands?: SlashCommandMeta[];
  skillModeOption?: 'auto' | 'manual' | 'builtin';
  onSkillModeOptionChange?: (next: 'auto' | 'manual' | 'builtin') => void;
  streamingSkillTrace?: SkillTurnTraceItem[];
  lastTurnSkillTrace?: SkillTurnTraceItem[];
  builtinOnlyTurnNotice?: boolean;
  streamingTaskState?: AgentTaskState;
  streamingStageTarget?: string | null;
  lastVerificationGate?: VerificationGateSummary | null;
  agentActive?: boolean;
  streamingUsage?: { tokensIn: number; tokensOut: number; estimatedCostUsd?: number } | null;
  contextUsage?: ContextUsageState | null;
  compactingContext?: boolean;
  onCompactContext?: () => void;
  pendingApprovals?: PermissionRequestEvent[];
  resolvingApprovalIds?: Record<string, boolean>;
  onRespondApproval?: (approvalId: string, decision: 'allow' | 'deny') => void;
  pendingPlanApprovals?: PlanApprovalRequestEvent[];
  pendingQuestions?: UserQuestionRequestEvent[];
  pendingCheckpointExtensions?: CheckpointExtensionRequestEvent[];
  resolvingInteractionIds?: Record<string, boolean>;
  onPlanDecision?: (
    requestId: string,
    decision: 'approve' | 'revise' | 'reject',
    feedback?: string,
    editedSteps?: EditablePlanStep[]
  ) => void;
  onAnswerQuestion?: (questionId: string, answer: string, selectedOption?: string) => void;
  onCheckpointDecision?: (checkpointId: string, decision: 'extend' | 'stop', extraSteps?: number) => void;
  requirementChecklist?: RequirementChecklistItem[];
  checklistCompliance?: ChecklistComplianceReport | null;
  activeTodos?: TodoItemRecord[];
  subagentEvents?: SubagentEventPayload[];
  canContinueTurn?: boolean;
  resumableCheckpointId?: string | null;
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <code
          key={idx}
          className="px-1 py-0.5 rounded-[6px] bg-[var(--surface-2)] border border-[var(--border)] font-mono text-[12px]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
      return (
        <strong key={idx} className="font-semibold text-[var(--text)]">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <Fragment key={idx}>{part}</Fragment>;
  });
}

function CodeBlockWithCopy({
  lang,
  content,
  locale,
}: {
  lang?: string;
  content: string;
  locale: Locale;
}) {
  const t = COPY[locale];
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback textarea copy for restricted contexts
      const ta = document.createElement('textarea');
      ta.value = content;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1800);
      } finally {
        ta.remove();
      }
    }
  };

  return (
    <div className="rounded-[6px] border border-[var(--border)] bg-[var(--bg)] overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-2.5 py-1 border-b border-[var(--border)] bg-[var(--surface-2)]">
        <span className="font-mono text-[10.5px] uppercase tracking-wide text-[var(--text-muted)]">
          {lang || t.activityCodeLabel}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? t.copiedCode : t.copyCode}
          className="inline-flex items-center gap-1 min-h-[32px] px-2 py-0.5 rounded-[5px] border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-[11px] text-[var(--text)] cursor-pointer transition-colors"
        >
          {copied ? (
            <>
              <Check className="w-3 h-3 text-[var(--success-text)]" strokeWidth={1.8} />
              <span>{t.copiedCode}</span>
            </>
          ) : (
            <>
              <Copy className="w-3 h-3 text-[var(--text-muted)]" strokeWidth={1.6} />
              <span>{t.copyCode}</span>
            </>
          )}
        </button>
      </div>
      <pre className="p-2.5 overflow-x-auto font-mono text-[12px] leading-relaxed text-[var(--text)]">
        <code>{content}</code>
      </pre>
    </div>
  );
}

function SafeMarkdownContent({ content, locale }: { content: string; locale: Locale }) {
  const segments = useMemo(() => parseMarkdownSegments(content), [content]);
  if (segments.length === 0) return null;

  return (
    <div className="text-[13px] leading-relaxed text-[var(--text)] space-y-2 break-words">
      {segments.map((seg, sIdx) => {
        if (seg.type === 'code') {
          return <CodeBlockWithCopy key={sIdx} lang={seg.lang} content={seg.content} locale={locale} />;
        }
        if (seg.type === 'hr') {
          return <hr key={sIdx} className="border-[var(--border)] my-2" />;
        }
        if (seg.type === 'heading') {
          const cls =
            seg.level === 1
              ? 'text-[15px] font-semibold text-[var(--text)] pt-1'
              : seg.level === 2
                ? 'text-[14px] font-semibold text-[var(--text)] pt-0.5'
                : 'text-[13px] font-semibold text-[var(--text)]';
          return (
            <div key={sIdx} role="heading" aria-level={seg.level} className={cls}>
              {renderInlineMarkdown(seg.text)}
            </div>
          );
        }
        if (seg.type === 'blockquote') {
          return (
            <blockquote
              key={sIdx}
              className="border-l-2 border-[var(--border)] pl-3 text-[var(--text-muted)] italic space-y-1"
            >
              {seg.lines.map((line, i) => (
                <p key={i}>{renderInlineMarkdown(line)}</p>
              ))}
            </blockquote>
          );
        }
        if (seg.type === 'table') {
          return (
            <div key={sIdx} className="overflow-x-auto rounded-[6px] border border-[var(--border)]">
              <table className="w-full text-[12px] border-collapse">
                <thead className="bg-[var(--surface-2)]">
                  <tr>
                    {seg.headers.map((h, i) => (
                      <th key={i} className="text-left font-medium px-2.5 py-1.5 border-b border-[var(--border)] text-[var(--text)]">
                        {renderInlineMarkdown(h)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {seg.rows.map((row, rIdx) => (
                    <tr key={rIdx} className="border-b last:border-b-0 border-[var(--border)]">
                      {row.map((cell, cIdx) => (
                        <td key={cIdx} className="px-2.5 py-1.5 text-[var(--text)] align-top">
                          {renderInlineMarkdown(cell)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        if (seg.type === 'ul') {
          return (
            <ul key={sIdx} className="list-disc pl-5 space-y-1">
              {seg.items.map((item, i) => (
                <li key={i}>{renderInlineMarkdown(item)}</li>
              ))}
            </ul>
          );
        }
        if (seg.type === 'ol') {
          return (
            <ol key={sIdx} className="list-decimal pl-5 space-y-1">
              {seg.items.map((item, i) => (
                <li key={i}>{renderInlineMarkdown(item)}</li>
              ))}
            </ol>
          );
        }
        return (
          <p key={sIdx} className="whitespace-pre-wrap">
            {seg.lines.map((line, lIdx) => (
              <Fragment key={lIdx}>
                {lIdx > 0 && <br />}
                {renderInlineMarkdown(line)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}

function CarmenArcLoader({ label }: { label?: string }) {
  const gradId = `carmen-c-grad-${useId().replace(/:/g, '')}`;
  return (
    <span
      className="carmen-c-loader"
      role={label ? 'status' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#8F1D36" />
            <stop offset="52%" stopColor="#D9233A" />
            <stop offset="100%" stopColor="#F86E51" />
          </linearGradient>
        </defs>
        <path
          className="carmen-c-arc carmen-c-arc-1"
          d="M 12.36 4.52 A 5.2 5.2 0 0 0 8.68 2.80"
          stroke={`url(#${gradId})`}
          strokeWidth="2.1"
          strokeLinecap="round"
        />
        <path
          className="carmen-c-arc carmen-c-arc-2"
          d="M 7.60 2.88 A 5.2 5.2 0 0 0 4.19 5.09"
          stroke={`url(#${gradId})`}
          strokeWidth="2.1"
          strokeLinecap="round"
        />
        <path
          className="carmen-c-arc carmen-c-arc-3"
          d="M 3.71 5.97 A 5.2 5.2 0 0 0 3.71 10.03"
          stroke={`url(#${gradId})`}
          strokeWidth="2.1"
          strokeLinecap="round"
        />
        <path
          className="carmen-c-arc carmen-c-arc-4"
          d="M 4.19 10.91 A 5.2 5.2 0 0 0 7.60 13.12"
          stroke={`url(#${gradId})`}
          strokeWidth="2.1"
          strokeLinecap="round"
        />
        <path
          className="carmen-c-arc carmen-c-arc-5"
          d="M 8.68 13.20 A 5.2 5.2 0 0 0 12.36 11.48"
          stroke={`url(#${gradId})`}
          strokeWidth="2.1"
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}

function ToolTypeIcon({ tool }: { tool: string }) {
  const category = getAgentToolCategory(tool);
  const cls = 'w-3.5 h-3.5 text-[var(--text-muted)] shrink-0';
  if (category === 'delete') return <Trash2 className={cls} strokeWidth={1.6} aria-hidden="true" />;
  if (category === 'edit') return <Pencil className={cls} strokeWidth={1.6} aria-hidden="true" />;
  if (category === 'web') return <Globe className={cls} strokeWidth={1.6} aria-hidden="true" />;
  if (category === 'exploration') return <FileText className={cls} strokeWidth={1.6} aria-hidden="true" />;
  if (category === 'verify') return <ShieldCheck className={cls} strokeWidth={1.6} aria-hidden="true" />;
  if (category === 'command') return <Terminal className={cls} strokeWidth={1.6} aria-hidden="true" />;
  return <Wrench className={cls} strokeWidth={1.6} aria-hidden="true" />;
}

function ActionRow({ action, locale }: { action: ToolActionEvent; locale: Locale }) {
  const t = COPY[locale];
  const [expanded, setExpanded] = useState(false);
  const isRunCommand = action.tool === 'run_command';
  const cmdInfo = isRunCommand
    ? parseRunCommandPresentation(action.target, action.detail, action.status)
    : null;
  const canExpand = isRunCommand ? Boolean(action.target || action.detail) : Boolean(action.detail);
  const chipLabel = cmdInfo
    ? `${cmdInfo.firstLine}${cmdInfo.isMultiline ? ' …' : ''}`
    : action.target;

  return (
    <div className="rounded-[8px] border border-[var(--border)] bg-[var(--surface)] text-[12px] overflow-hidden">
      <button
        type="button"
        onClick={() => canExpand && setExpanded((e) => !e)}
        aria-expanded={canExpand ? expanded : undefined}
        className={`w-full px-2.5 py-1.5 flex items-center gap-1.5 text-left ${canExpand ? 'cursor-pointer hover:bg-[var(--surface-hover)]' : 'cursor-default'}`}
      >
        {action.status === 'running' ? (
          <CarmenArcLoader label={t.statusRunningAria} />
        ) : action.status === 'error' ? (
          <AlertCircle
            aria-label={t.statusErrorAria}
            className="w-3.5 h-3.5 text-[var(--error-text)] shrink-0"
            strokeWidth={1.6}
          />
        ) : (
          <CheckCircle2
            aria-label={t.statusSuccessAria}
            className="w-3.5 h-3.5 text-[var(--success-text)] shrink-0"
            strokeWidth={1.6}
          />
        )}
        <ToolTypeIcon tool={action.tool} />
        <span className="text-[var(--text-muted)] shrink-0 text-[11.5px]">
          {formatActionVerb(action.tool, locale)}
        </span>
        <span
          title={action.target}
          className="inline-flex items-center px-1.5 py-0.5 rounded-[5px] border border-[var(--border)] bg-[var(--surface-2)] font-mono text-[11px] text-[var(--text)] truncate max-w-[240px] min-w-0"
        >
          {chipLabel}
        </span>
        <span className="flex-1" />
        {canExpand &&
          (expanded ? (
            <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" strokeWidth={1.5} />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" strokeWidth={1.5} />
          ))}
      </button>
      {expanded && cmdInfo && (
        <div className="border-t border-[var(--border)] bg-[var(--bg)] p-2 space-y-2">
          <div className="space-y-1">
            <div className="text-[10.5px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
              {t.cmdRequestLabel}
            </div>
            <pre className="rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--text)] whitespace-pre-wrap break-all max-h-40 overflow-auto">
              {cmdInfo.fullCommand}
            </pre>
          </div>
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10.5px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                {t.cmdResultLabel}
              </span>
              {cmdInfo.exitCode !== null && (
                <span
                  className={`px-1.5 py-0.5 rounded-[4px] border font-mono text-[10.5px] font-medium ${
                    cmdInfo.exitCode === 0
                      ? 'border-[var(--success)] bg-[var(--success-soft)] text-[var(--success-text)]'
                      : 'border-[var(--error)] bg-[var(--error-soft)] text-[var(--error-text)]'
                  }`}
                >
                  {t.cmdExitCodeLabel}: {cmdInfo.exitCode}
                </span>
              )}
            </div>
            <pre className="rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--text-muted)] whitespace-pre-wrap break-all max-h-48 overflow-auto">
              {cmdInfo.output || t.cmdNoOutput}
            </pre>
          </div>
        </div>
      )}
      {expanded && !cmdInfo && action.detail && (
        <div className="border-t border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--text-muted)] whitespace-pre-wrap break-all max-h-44 overflow-auto">
          {action.detail}
        </div>
      )}
    </div>
  );
}

function AgentStepsCard({
  actions,
  planMarkdown,
  locale,
  isWorking,
}: {
  actions: ToolActionEvent[];
  planMarkdown?: string | null;
  locale: Locale;
  isWorking: boolean;
}) {
  const t = COPY[locale];
  const [expanded, setExpanded] = useState(false);
  const summary = useMemo(() => summarizeAgentSteps(actions), [actions]);
  const hasPlan = Boolean(planMarkdown && planMarkdown.trim());

  if (actions.length === 0 && !hasPlan) return null;

  const visibleActions = expanded ? actions : isWorking ? actions.slice(-3) : [];
  const hiddenCount = !expanded && isWorking ? Math.max(0, actions.length - visibleActions.length) : 0;

  return (
    <div
      data-testid="chat-activity-card"
      className="rounded-[12px] border border-[var(--border)] bg-[var(--surface-2)] overflow-hidden"
    >
      <button
        type="button"
        onClick={() => setExpanded((e) => !e)}
        aria-expanded={expanded}
        className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left cursor-pointer hover:bg-[var(--surface-hover)]"
      >
        <div className="flex items-center gap-2 min-w-0 flex-wrap text-[12px]">
          {isWorking ? (
            <CarmenArcLoader label={t.statusRunningAria} />
          ) : summary.failed > 0 ? (
            <AlertCircle className="w-3.5 h-3.5 text-[var(--error-text)] shrink-0" strokeWidth={1.6} />
          ) : actions.length > 0 ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-[var(--success-text)] shrink-0" strokeWidth={1.6} />
          ) : (
            <ListChecks className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" strokeWidth={1.6} />
          )}
          <span
            className={`font-medium tabular-nums ${
              isWorking ? 'carmen-status-shimmer' : 'text-[var(--text)]'
            }`}
          >
            {actions.length > 0 ? `${summary.total} ${t.stepsCountLabel}` : t.activitySectionTitle}
          </span>
          {actions.length > 0 && (
            <span className="text-[11px] text-[var(--text-muted)] tabular-nums truncate">
              {[
                hasPlan ? t.activityPlanLabel : '',
                summary.exploration > 0 ? `${summary.exploration} ${t.stepsExploreLabel}` : '',
                summary.edits > 0 ? `${summary.edits} ${t.stepsEditLabel}` : '',
                summary.commands > 0 ? `${summary.commands} ${t.stepsCommandLabel}` : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          )}
          {actions.length === 0 && hasPlan && (
            <span className="text-[11px] text-[var(--text-muted)] truncate">
              {t.activityPlanLabel}
            </span>
          )}
          {summary.failed > 0 && (
            <span className="px-1.5 py-0.5 rounded-[5px] border border-[var(--error)] bg-[var(--error-soft)] text-[10.5px] font-medium text-[var(--error-text)] tabular-nums">
              {summary.failed} {t.stepsFailedLabel}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 text-[11px] text-[var(--text-muted)] shrink-0">
          <span className="hidden sm:inline">{expanded ? t.stepsCollapse : t.stepsShowAll}</span>
          {expanded ? (
            <ChevronDown className="w-3.5 h-3.5" strokeWidth={1.6} />
          ) : (
            <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.6} />
          )}
        </div>
      </button>

      {((expanded && hasPlan) || visibleActions.length > 0) && (
        <div className="border-t border-[var(--border)] px-2 py-2 space-y-2 max-h-72 overflow-y-auto">
          {expanded && hasPlan && (
            <div className="rounded-[8px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-2 space-y-1">
              <div className="text-[10.5px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                {t.activityPlanLabel}
              </div>
              <div className="text-[12px] text-[var(--text-muted)] whitespace-pre-line leading-relaxed">
                {planMarkdown}
              </div>
            </div>
          )}
          {visibleActions.length > 0 && (
            <div className="space-y-1.5">
              {hiddenCount > 0 && (
                <div className="px-1 text-[11px] text-[var(--text-muted)]">
                  +{hiddenCount} · {t.stepsLatestPreview}
                </div>
              )}
              {visibleActions.map((act) => (
                <ActionRow key={act.id} action={act} locale={locale} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const ChatMessageRow = memo(function ChatMessageRow({
  msg,
  locale,
  fallbackProvider,
  deferred,
  onRestoreVersion,
  onOpenDiff,
}: {
  msg: ChatMessage;
  locale: Locale;
  fallbackProvider: ProviderType;
  deferred?: boolean;
  onRestoreVersion: (versionId: string) => void;
  onOpenDiff: (versionId: string) => void;
}) {
  const t = COPY[locale];
  const isAssistant = msg.role === 'assistant';
  const extracted = useMemo(
    () => (isAssistant ? extractPlanSection(msg.content) : { planMarkdown: null, answerMarkdown: msg.content }),
    [isAssistant, msg.content]
  );
  const combinedPlan = useMemo(
    () =>
      isAssistant
        ? [msg.plan, extracted.planMarkdown].filter((s): s is string => Boolean(s && s.trim())).join('\n\n') || null
        : msg.plan || null,
    [isAssistant, msg.plan, extracted.planMarkdown]
  );
  const toolEvents = msg.toolEvents || [];
  const showActivityCard = toolEvents.length > 0 || Boolean(combinedPlan);

  return (
    <div className={`space-y-2 ${deferred ? 'carmen-deferred-item' : ''}`}>
      <div className="flex items-center justify-between gap-2 text-[12px] text-[var(--text-muted)]">
        {msg.role === 'user' ? (
          <span className="font-medium text-[var(--text)]">{t.chatRoleYou}</span>
        ) : (
          <ModelIdentityInline
            provider={msg.provider || fallbackProvider}
            modelId={msg.model || 'Model'}
            modelName={msg.model || 'Model'}
            size={14}
          />
        )}
        {msg.mode === 'discuss' && msg.role === 'assistant' && <span>{t.modeDiscuss}</span>}
      </div>

      {showActivityCard && (
        <AgentStepsCard actions={toolEvents} planMarkdown={combinedPlan} locale={locale} isWorking={false} />
      )}

      {msg.role === 'user' ? (
        <div className="space-y-2">
          {msg.attachments && msg.attachments.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {msg.attachments.map((att, idx) =>
                att.kind === 'image' && att.previewUrl ? (
                  <div
                    key={`${att.name}-${idx}`}
                    className="flex items-center gap-2 rounded-[8px] border border-[var(--border)] bg-[var(--surface-2)] p-1 pr-2"
                  >
                    <img
                      src={att.previewUrl}
                      alt={att.name}
                      className="w-10 h-10 rounded-[5px] object-cover border border-[var(--border)] bg-[var(--bg)] shrink-0"
                    />
                    <div className="min-w-0">
                      <div className="text-[11px] text-[var(--text)] truncate max-w-[140px]">{att.name}</div>
                      <div className="text-[10px] text-[var(--text-muted)] font-mono">
                        {formatAttachmentSize(att.sizeBytes)}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div
                    key={`${att.name}-${idx}`}
                    className="inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 text-[11px] text-[var(--text)] max-w-full"
                    title={att.workspacePath || att.name}
                  >
                    <FileText className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" strokeWidth={1.6} />
                    <span className="truncate max-w-[180px]">{att.name}</span>
                    <span className="text-[10px] text-[var(--text-muted)] font-mono shrink-0">
                      {formatAttachmentSize(att.sizeBytes)}
                    </span>
                  </div>
                )
              )}
            </div>
          )}
          <div className="text-[13px] leading-relaxed whitespace-pre-wrap break-words rounded-[14px] border border-[var(--border)] bg-[var(--surface-2)] px-3.5 py-2.5 text-[var(--text)]">
            {msg.content}
          </div>
        </div>
      ) : (
        extracted.answerMarkdown && (
          <SafeMarkdownContent content={extracted.answerMarkdown} locale={locale} />
        )
      )}

      {msg.role === 'assistant' &&
        ((msg.tokensIn ?? 0) > 0 || (msg.tokensOut ?? 0) > 0 || (msg.estimatedCostUsd ?? 0) > 0) && (
          <div data-testid="message-usage" className="text-[11px] text-[var(--text-muted)] font-mono">
            {(msg.tokensIn ?? 0) > 0 && <span>in {msg.tokensIn} tok</span>}
            {(msg.tokensOut ?? 0) > 0 && (
              <span>
                {(msg.tokensIn ?? 0) > 0 ? ' · ' : ''}out {msg.tokensOut} tok
              </span>
            )}
            {(msg.estimatedCostUsd ?? 0) > 0 && (
              <span>
                {(msg.tokensIn ?? 0) > 0 || (msg.tokensOut ?? 0) > 0 ? ' · ' : ''}~$
                {(msg.estimatedCostUsd as number).toFixed(4)}
              </span>
            )}
          </div>
        )}

      {msg.versionId && (
        <div className="flex items-center gap-2 pt-0.5">
          <button
            type="button"
            onClick={() => onRestoreVersion(msg.versionId!)}
            className="h-8 px-2.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-2)] hover:border-[var(--text-muted)] text-[12px] text-[var(--text-muted)] hover:text-[var(--text)] inline-flex items-center gap-1 cursor-pointer"
          >
            <History className="w-3 h-3" strokeWidth={1.5} />
            <span>{t.restoreToVersion}</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenDiff(msg.versionId!)}
            className="h-8 px-2.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-2)] hover:border-[var(--text-muted)] text-[12px] text-[var(--text-muted)] hover:text-[var(--text)] inline-flex items-center gap-1 cursor-pointer"
          >
            <GitCompare className="w-3 h-3" strokeWidth={1.5} />
            <span>Diff</span>
          </button>
        </div>
      )}
    </div>
  );
});

export function ChatPanel({
  locale,
  messages,
  streaming,
  streamingText,
  streamingActions,
  streamingPlan,
  fallbackNotice,
  streamWarning,
  streamError,
  mode,
  onModeChange,
  requirePlanApproval = false,
  onRequirePlanApprovalChange,
  models,
  selectedModelKey,
  onSelectModelKey,
  inputValue,
  onInputChange,
  attachedImage = null,
  onClearAttachedImage,
  canRetry = false,
  onRetry,
  onSend,
  onContinue,
  onStop,
  onRestoreVersion,
  onOpenDiff,
  onOpenSettings,
  availableSkills = [],
  slashCommands = [],
  skillModeOption = 'auto',
  onSkillModeOptionChange,
  streamingSkillTrace = [],
  lastTurnSkillTrace = [],
  builtinOnlyTurnNotice = false,
  streamingTaskState = 'idle',
  streamingStageTarget = null,
  lastVerificationGate = null,
  agentActive = false,
  streamingUsage = null,
  contextUsage = null,
  compactingContext = false,
  onCompactContext,
  pendingApprovals = [],
  resolvingApprovalIds = {},
  onRespondApproval,
  pendingPlanApprovals = [],
  pendingQuestions = [],
  pendingCheckpointExtensions = [],
  resolvingInteractionIds = {},
  onPlanDecision,
  onAnswerQuestion,
  onCheckpointDecision,
  requirementChecklist = [],
  checklistCompliance = null,
  activeTodos = [],
  subagentEvents = [],
  canContinueTurn = false,
  resumableCheckpointId = null,
}: ChatPanelProps) {
  const t = COPY[locale];
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const wasStreamingRef = useRef(streaming);
  const [isNearBottom, setIsNearBottom] = useState(true);
  const [scrollMetrics, setScrollMetrics] = useState<{
    top: number;
    height: number;
    heights: Record<number, number>;
  }>({ top: 0, height: 600, heights: {} });
  const measuredHeightsRef = useRef<Record<number, number>>({});
  const scrollRafRef = useRef<number | null>(null);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [activeSlashIdx, setActiveSlashIdx] = useState(0);
  const [liveStripOpen, setLiveStripOpen] = useState(false);
  const [planFeedbackById, setPlanFeedbackById] = useState<Record<string, string>>({});
  const [planStepEditsById, setPlanStepEditsById] = useState<Record<string, EditablePlanStep[]>>({});
  const [questionDraftById, setQuestionDraftById] = useState<Record<string, string>>({});
  const [extraStepsById, setExtraStepsById] = useState<Record<string, number>>({});
  const [queuedAttachments, setQueuedAttachments] = useState<
    Array<{
      id: string;
      kind: 'image' | 'file';
      name: string;
      mimeType: string;
      sizeBytes: number;
      base64: string;
      previewUrl?: string;
    }>
  >([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);

  const activeModel = models.find((m) => `${m.providerKeyId}::${m.id}` === selectedModelKey) ?? models[0] ?? null;
  const fallbackProvider: ProviderType = activeModel?.provider || 'custom';
  const useVirtualMessages = messages.length > 40;
  const bannerState = getChatPanelBannerState({
    streaming,
    agentActive: Boolean(agentActive),
    streamError,
  });

  const addFiles = useCallback(
    (fileList: FileList | File[]) => {
      const files = Array.from(fileList || []);
      if (files.length === 0) return;
      setAttachmentError(null);

      const remaining = MAX_CHAT_ATTACHMENTS_PER_MESSAGE - queuedAttachments.length;
      if (remaining <= 0) {
        setAttachmentError(t.attachLimitError);
        return;
      }

      const toProcess = files.slice(0, remaining);
      if (files.length > remaining) {
        setAttachmentError(t.attachLimitError);
      }

      for (const file of toProcess) {
        const mime = file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream');
        const check = validateChatAttachmentMeta(file.name, mime, file.size);
        if (!check.ok || !check.kind) {
          setAttachmentError(check.error || t.attachLimitError);
          continue;
        }
        const kind = check.kind;
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = typeof reader.result === 'string' ? reader.result : '';
          const commaIdx = dataUrl.indexOf(',');
          const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '';
          if (!base64) {
            setAttachmentError(t.attachLimitError);
            return;
          }
          setQueuedAttachments((prev) => {
            if (prev.length >= MAX_CHAT_ATTACHMENTS_PER_MESSAGE) return prev;
            return [
              ...prev,
              {
                id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
                kind,
                name: file.name || (kind === 'image' ? 'image.png' : 'file'),
                mimeType: mime,
                sizeBytes: file.size,
                base64,
                ...(kind === 'image' ? { previewUrl: dataUrl } : {}),
              },
            ];
          });
        };
        reader.onerror = () => {
          setAttachmentError(
            locale === 'id'
              ? `Gagal membaca file "${file.name}".`
              : `Failed to read file "${file.name}".`
          );
        };
        reader.readAsDataURL(file);
      }
    },
    [queuedAttachments.length, t.attachLimitError, locale]
  );

  const isMac = useMemo(
    () => typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent),
    []
  );

  // Session token estimate (KEY-7), including live streaming step usage
  const sessionTokens = useMemo(
    () =>
      messages.reduce((acc, m) => acc + (m.tokensIn || 0) + (m.tokensOut || 0), 0) +
      (streaming && streamingUsage ? (streamingUsage.tokensIn || 0) + (streamingUsage.tokensOut || 0) : 0),
    [messages, streaming, streamingUsage]
  );

  // Smart auto-scroll only while user stays near bottom
  useEffect(() => {
    if (isNearBottom) {
      bottomRef.current?.scrollIntoView({ behavior: 'auto' });
    }
  }, [messages.length, streamingText, streamingActions.length, isNearBottom]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current);
    };
  }, []);

  const virtualWindow = useMemo(() => {
    if (!useVirtualMessages) return null;
    return computeVirtualWindow({
      itemCount: messages.length,
      scrollTop: scrollMetrics.top,
      viewportHeight: scrollMetrics.height,
      estimatedItemHeight: 140,
      overscan: 6,
      measuredHeights: scrollMetrics.heights,
    });
  }, [useVirtualMessages, messages.length, scrollMetrics]);

  const measureVirtualRow = useCallback((index: number, node: HTMLDivElement | null) => {
    if (!node) return;
    const h = node.getBoundingClientRect().height;
    if (h > 0 && Math.abs((measuredHeightsRef.current[index] || 0) - h) > 4) {
      measuredHeightsRef.current[index] = h;
    }
  }, []);

  // Refocus textarea automatically once streaming finishes
  useEffect(() => {
    const justFinished = wasStreamingRef.current && !streaming;
    wasStreamingRef.current = streaming;
    if (!justFinished) return;
    const rafId = requestAnimationFrame(() => textareaRef.current?.focus());
    return () => {
      cancelAnimationFrame(rafId);
    };
  }, [streaming]);

  // Auto-grow textarea cleanly up to ~8 rows
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 52), 184)}px`;
  }, [inputValue]);

  function handleScroll() {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    setIsNearBottom(distance <= 48);
    if (useVirtualMessages && scrollRafRef.current === null) {
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null;
        const cur = scrollContainerRef.current;
        if (!cur) return;
        setScrollMetrics({
          top: cur.scrollTop,
          height: cur.clientHeight || 600,
          heights: { ...measuredHeightsRef.current },
        });
      });
    }
  }

  function scrollToBottom() {
    setIsNearBottom(true);
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    bottomRef.current?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth' });
  }

  const lastMessage = messages[messages.length - 1];
  const showContinue =
    !streaming &&
    !agentActive &&
    (canContinueTurn ||
      Boolean(resumableCheckpointId) ||
      (!!lastMessage &&
        lastMessage.role === 'assistant' &&
        STEP_LIMIT_NOTICE_PATTERN.test(lastMessage.content)));

  function submit() {
    const text = inputValue.trim();
    if ((!text && queuedAttachments.length === 0) || bannerState.isComposerReadOnly) return;
    const outgoing = queuedAttachments;
    onInputChange('');
    setQueuedAttachments([]);
    setAttachmentError(null);
    setSlashDismissed(false);
    setIsNearBottom(true);
    if (outgoing.length > 0) {
      const attachments: ChatAttachmentPayload[] = outgoing.map((item) => ({
        name: item.name,
        mimeType: item.mimeType,
        base64: item.base64,
      }));
      const attachmentSummaries: ChatAttachmentSummary[] = outgoing.map((item) => ({
        kind: item.kind,
        name: item.name,
        mimeType: item.mimeType,
        sizeBytes: item.sizeBytes,
        ...(item.previewUrl ? { previewUrl: item.previewUrl } : {}),
      }));
      onSend(
        text || (locale === 'id' ? 'Tolong analisis lampiran ini.' : 'Please analyze these attachments.'),
        { attachments, attachmentSummaries }
      );
      return;
    }
    onSend(text);
  }

  const isAuthOrKeyError = Boolean(
    streamError && /api key|kunci|pengaturan|unauthorized|invalid.*key|not configured|belum ada|401/i.test(streamError)
  );

  const slashQuery = useMemo(() => {
    const match = inputValue.match(/(?:^|\s)\/([a-z0-9_-]*)$/i);
    return match ? match[1].toLowerCase() : null;
  }, [inputValue]);

  const [lastSlashQuery, setLastSlashQuery] = useState<string | null>(slashQuery);
  if (slashQuery !== lastSlashQuery) {
    setLastSlashQuery(slashQuery);
    setSlashDismissed(false);
    setActiveSlashIdx(0);
  }

  const slashSuggestions = useMemo(() => {
    if (slashQuery === null || slashDismissed) {
      return [];
    }
    const items: Array<{
      key: string;
      name: string;
      description: string;
      tag: string;
      kind: 'builtin' | 'project' | 'skill';
    }> = [];
    const seen = new Set<string>();
    for (const cmd of slashCommands) {
      const lower = cmd.name.toLowerCase();
      const desc = locale === 'id' ? cmd.descriptionId : cmd.descriptionEn;
      if (!slashQuery || lower.includes(slashQuery) || desc.toLowerCase().includes(slashQuery)) {
        seen.add(lower);
        items.push({
          key: `cmd:${cmd.name}`,
          name: cmd.name,
          description: desc,
          tag: cmd.source === 'project' ? t.slashProjectTag : t.slashBuiltInTag,
          kind: cmd.source === 'project' ? 'project' : 'builtin',
        });
      }
    }
    if (skillModeOption !== 'builtin') {
      for (const s of availableSkills) {
        const lower = s.slug.toLowerCase();
        if (seen.has(lower)) continue;
        if (
          !slashQuery ||
          lower.includes(slashQuery) ||
          s.category.toLowerCase().includes(slashQuery) ||
          s.description.toLowerCase().includes(slashQuery)
        ) {
          seen.add(lower);
          items.push({
            key: `sk:${s.id}`,
            name: s.slug,
            description: s.description,
            tag: `${t.slashSkillTag} · ${s.category}`,
            kind: 'skill',
          });
        }
      }
    }
    return items.slice(0, 8);
  }, [slashQuery, slashDismissed, slashCommands, availableSkills, skillModeOption, locale, t.slashProjectTag, t.slashBuiltInTag, t.slashSkillTag]);

  function applySlashSuggestion(slug: string) {
    const next = inputValue.replace(/(^|\s)\/[a-z0-9_-]*$/i, (_full, leadingWs: string) => {
      return `${leadingWs}/${slug} `;
    });
    onInputChange(next);
    setSlashDismissed(true);
    textareaRef.current?.focus();
  }

  return (
    <section aria-label={t.chatPanelAria} className="h-full flex flex-col bg-[var(--surface)] min-w-0 relative">
      {/* Mode bar (Build vs Discuss — WS-10) + Skill Mode */}
      <div className="min-h-[42px] px-2.5 py-1.5 border-b border-[var(--border)] bg-[var(--surface)] flex flex-wrap items-center justify-between gap-1.5 shrink-0">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <div
            role="group"
            aria-label={t.agentModeAria}
            className="inline-flex items-center gap-0.5 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] p-0.5 shrink-0"
          >
            <button
              type="button"
              onClick={() => onModeChange('build')}
              aria-pressed={mode === 'build'}
              className={`h-8 px-2.5 rounded-[5px] text-[11.5px] cursor-pointer whitespace-nowrap ${
                mode === 'build'
                  ? 'bg-[var(--accent-soft)] text-[var(--text)] border border-[var(--accent-border)] font-semibold'
                  : 'text-[var(--text-muted)] hover:text-[var(--text)] font-medium border border-transparent'
              }`}
            >
              {t.modeBuild}
            </button>
            <button
              type="button"
              onClick={() => onModeChange('discuss')}
              aria-pressed={mode === 'discuss'}
              className={`h-8 px-2.5 rounded-[5px] text-[11.5px] cursor-pointer whitespace-nowrap ${
                mode === 'discuss'
                  ? 'bg-[var(--accent-soft)] text-[var(--text)] border border-[var(--accent-border)] font-semibold'
                  : 'text-[var(--text-muted)] hover:text-[var(--text)] font-medium border border-transparent'
              }`}
            >
              {t.modeDiscuss}
            </button>
          </div>

          {mode === 'build' && onRequirePlanApprovalChange && (
            <button
              type="button"
              aria-pressed={requirePlanApproval}
              onClick={() => onRequirePlanApprovalChange(!requirePlanApproval)}
              title={t.planGateToggleLabel}
              className={`h-8 px-2 rounded-[6px] border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                requirePlanApproval
                  ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                  : 'border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text-muted)] hover:text-[var(--text)]'
              }`}
            >
              <ListChecks className="w-3 h-3 shrink-0" strokeWidth={1.6} />
              <span className="hidden sm:inline">{t.planGateToggleLabel}</span>
            </button>
          )}

          {onSkillModeOptionChange && (
            <select
              aria-label={t.skillsModeLabel}
              title={t.skillsModeLabel}
              value={skillModeOption}
              onChange={(e) => {
                const v = e.target.value;
                onSkillModeOptionChange(v === 'manual' ? 'manual' : v === 'builtin' ? 'builtin' : 'auto');
              }}
              className="h-8 px-2 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface)] text-[11.5px] text-[var(--text)] cursor-pointer max-w-full"
            >
              <option value="auto">{t.skillsModeLabel}: {t.skillsModeAuto}</option>
              <option value="manual">{t.skillsModeLabel}: {t.skillsModeManual}</option>
              <option value="builtin">{t.skillsModeLabel}: {t.skillsModeBuiltinOnly}</option>
            </select>
          )}
        </div>
        <div className="flex items-center gap-1.5 flex-wrap justify-end min-w-0">
          {contextUsage && (
            <span
              data-testid="context-usage-pill"
              title={t.contextUsageTooltip}
              className={`px-1.5 py-0.5 rounded-[5px] border text-[11px] font-mono tabular-nums whitespace-nowrap ${
                (contextUsage.percent ?? 0) >= 80
                  ? 'border-[var(--error)] text-[var(--error-text)] bg-[var(--error-soft)]'
                  : (contextUsage.percent ?? 0) >= 60
                    ? 'border-[var(--warning)] text-[var(--warning-text)] bg-[var(--warning-soft)]'
                    : 'border-[var(--border)] text-[var(--text-muted)] bg-[var(--surface-2)]'
              }`}
            >
              ~{(contextUsage.estimatedTokens / 1000).toFixed(1)}k
              {contextUsage.maxContext
                ? ` / ${Math.round(contextUsage.maxContext / 1000)}k (${contextUsage.percent ?? 0}%)`
                : ' tok'}
            </span>
          )}
          {!contextUsage && sessionTokens > 0 && (
            <span
              title={t.estimateNote}
              className="text-[11.5px] font-mono text-[var(--text-muted)] tabular-nums truncate"
            >
              ~{sessionTokens.toLocaleString(locale === 'id' ? 'id-ID' : 'en-US')} tok
            </span>
          )}
          {onCompactContext && messages.length > 0 && (
            <button
              type="button"
              onClick={onCompactContext}
              disabled={streaming || compactingContext || bannerState.isComposerReadOnly}
              title={t.compactContextAction}
              className="h-7 px-2 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface)] hover:bg-[var(--surface-2)] text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-45 disabled:cursor-not-allowed flex items-center gap-1 whitespace-nowrap cursor-pointer"
            >
              <Minimize2 className="w-3 h-3 shrink-0" strokeWidth={1.6} />
              <span className="hidden sm:inline">
                {compactingContext ? t.compactContextRunning : t.compactContextAction}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Message history */}
      <div className="flex-1 min-h-0 relative flex flex-col">
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        role="log"
        aria-live="polite"
        aria-label={t.chatLogAria}
        className="flex-1 overflow-y-auto px-3 py-3 space-y-4 relative"
      >
        {messages.length === 0 && !streaming && (
          <div className="py-6 text-[13px] text-[var(--text-muted)]">{t.chatEmptyState}</div>
        )}

        {virtualWindow ? (
          <>
            {virtualWindow.topSpacerPx > 0 && (
              <div style={{ height: virtualWindow.topSpacerPx }} aria-hidden="true" />
            )}
            {messages.slice(virtualWindow.startIndex, virtualWindow.endIndex).map((msg, localIdx) => {
              const idx = virtualWindow.startIndex + localIdx;
              return (
                <div key={msg.id} ref={(el) => measureVirtualRow(idx, el)}>
                  <ChatMessageRow
                    msg={msg}
                    locale={locale}
                    fallbackProvider={fallbackProvider}
                    onRestoreVersion={onRestoreVersion}
                    onOpenDiff={onOpenDiff}
                  />
                </div>
              );
            })}
            {virtualWindow.bottomSpacerPx > 0 && (
              <div style={{ height: virtualWindow.bottomSpacerPx }} aria-hidden="true" />
            )}
          </>
        ) : (
          messages.map((msg, idx) => (
            <ChatMessageRow
              key={msg.id}
              msg={msg}
              locale={locale}
              fallbackProvider={fallbackProvider}
              deferred={messages.length > 15 && idx < messages.length - 8}
              onRestoreVersion={onRestoreVersion}
              onOpenDiff={onOpenDiff}
            />
          ))
        )}

        {showContinue && (
          <div className="flex justify-start">
            <button
              type="button"
              onClick={() => (onContinue ? onContinue() : onSend(locale === 'id' ? 'lanjutkan' : 'continue'))}
              className="h-8 px-3 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[12px] font-medium text-white cursor-pointer"
            >
              {resumableCheckpointId ? t.resumeFromCheckpoint : t.continueWork}
            </button>
          </div>
        )}

        {/* Honest post-turn Verification Gate status from server tool evidence */}
        {!streaming && lastVerificationGate && lastVerificationGate.status !== 'not_required' && (
          <div
            data-testid="verification-gate-banner"
            className={`rounded-[6px] border px-2.5 py-2 text-[12px] space-y-1 bg-[var(--surface-2)] ${
              lastVerificationGate.status === 'verified_pass'
                ? 'border-[var(--success)] text-[var(--success-text)]'
                : lastVerificationGate.status === 'verified_fail'
                  ? 'border-[var(--error)] text-[var(--error-text)]'
                  : 'border-[var(--warning)] text-[var(--warning-text)]'
            }`}
          >
            <div className="flex items-center gap-1.5 font-medium">
              {lastVerificationGate.status === 'verified_pass' ? (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" strokeWidth={1.6} />
              ) : (
                <AlertCircle className="w-3.5 h-3.5 shrink-0" strokeWidth={1.6} />
              )}
              <span>
                {lastVerificationGate.status === 'verified_pass'
                  ? t.verificationGatePass
                  : lastVerificationGate.status === 'verified_fail'
                    ? t.verificationGateFail
                    : t.verificationGateNotVerified}
              </span>
            </div>
            {(lastVerificationGate.passedChecks.length > 0 || lastVerificationGate.failedChecks.length > 0) && (
              <div className="font-mono text-[11px] text-[var(--text-muted)] truncate">
                {[...lastVerificationGate.failedChecks, ...lastVerificationGate.passedChecks].join(' · ')}
              </div>
            )}
            {lastVerificationGate.stages && (
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] font-mono text-[var(--text-muted)] pt-0.5">
                {(
                  [
                    ['Code', lastVerificationGate.stages.codeWritten],
                    ['Build', lastVerificationGate.stages.compiled],
                    ['Tests', lastVerificationGate.stages.testsPassed],
                    ['Preview', lastVerificationGate.stages.previewRunning],
                    ['Runtime', lastVerificationGate.stages.runtimeVerified],
                  ] as const
                ).map(([label, ok]) => (
                  <span key={label} className={`inline-flex items-center gap-1 ${ok ? 'text-[var(--success-text)]' : 'text-[var(--text-muted)] opacity-60'}`}>
                    {ok ? <Check className="w-3 h-3 shrink-0" strokeWidth={2} aria-hidden="true" /> : <span aria-hidden="true">·</span>}
                    <span>{label}</span>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Background active agent state after reconnect/reload */}
        {bannerState.showBackgroundRunningBanner && (
          <div className="rounded-[10px] border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 flex items-center justify-between gap-2 text-[12px] text-[var(--text-muted)]">
            <div className="flex items-center gap-2 min-w-0">
              <CarmenArcLoader label={t.statusRunningAria} />
              <span className="truncate carmen-status-shimmer font-medium">
                {locale === 'id'
                  ? 'Agen AI masih bekerja di latar belakang...'
                  : 'AI agent is still working in the background...'}
              </span>
            </div>
            <button
              type="button"
              onClick={onStop}
              className="h-8 px-2 rounded-[6px] border border-[var(--error)] text-[var(--error-text)] text-[11px] font-medium flex items-center gap-1 shrink-0 cursor-pointer"
            >
              <Square className="w-3 h-3 fill-current" />
              <span>{t.stop}</span>
            </button>
          </div>
        )}

        {/* Active streaming state */}
        {streaming && (
          <div className="space-y-2 border-t border-[var(--border)] pt-3">
            <div className="flex items-center gap-2 min-w-0 text-[12.5px]">
              <CarmenArcLoader label={t.statusRunningAria} />
              <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
                <ModelIdentityInline
                  identity={fallbackNotice ? undefined : activeModel?.identity}
                  provider={fallbackNotice ? fallbackNotice.toProvider : activeModel?.provider || 'custom'}
                  modelId={fallbackNotice ? fallbackNotice.toModel : activeModel?.id || 'Model'}
                  modelName={fallbackNotice ? fallbackNotice.toModel : activeModel?.name || 'Model'}
                  providerLabel={fallbackNotice ? undefined : activeModel?.providerLabel}
                  size={15}
                  showProviderRoute={false}
                  className="shrink-0 max-w-[55%]"
                />
                {(streamingStageTarget || streamingTaskState !== 'idle') && (
                  <>
                    <span className="text-[var(--text-muted)] shrink-0" aria-hidden="true">·</span>
                    <span className="text-[12px] font-medium carmen-status-shimmer truncate min-w-0">
                      {streamingStageTarget
                        ? streamingStageTarget
                        : streamingTaskState === 'planning'
                          ? t.agentStagePlanning
                          : streamingTaskState === 'executing'
                            ? t.agentStageExecuting
                            : streamingTaskState === 'verifying'
                              ? t.agentStageVerifying
                              : streamingTaskState === 'repairing'
                                ? t.agentStageRepairing
                                : streamingTaskState === 'completed'
                                  ? t.agentStageCompleted
                                  : streamingTaskState === 'failed'
                                    ? t.agentStageFailed
                                    : streamingTaskState === 'cancelled'
                                      ? t.agentStageCancelled
                                      : t.agentStageExecuting}
                    </span>
                  </>
                )}
              </div>
            </div>
            {fallbackNotice && (
              <div className="rounded-[6px] border border-[var(--warning)] bg-[var(--surface-2)] px-2.5 py-1.5 text-[12px] text-[var(--warning-text)] flex items-start gap-2">
                <RefreshCw className="w-3.5 h-3.5 shrink-0 mt-0.5" strokeWidth={1.6} />
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1">
                    <ModelCreatorLogo provider={fallbackNotice.fromProvider} modelId={fallbackNotice.fromModel} size={13} />
                    <span className="font-mono text-[11px]">{fallbackNotice.fromModel}</span>
                  </span>
                  <span aria-hidden="true">→</span>
                  <span className="inline-flex items-center gap-1 font-medium">
                    <ModelCreatorLogo provider={fallbackNotice.toProvider} modelId={fallbackNotice.toModel} size={13} />
                    <span className="font-mono text-[11px]">{fallbackNotice.toModel}</span>
                  </span>
                  <span className="text-[var(--text-muted)]">({fallbackNotice.reason})</span>
                </span>
              </div>
            )}
            {streamingPlan && streamingPlan.steps.length > 0 && (
              <div className="rounded-[10px] border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-2 space-y-1.5">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text)]">
                  <ListChecks className="w-3.5 h-3.5 text-[var(--accent-text)]" strokeWidth={1.6} />
                  <span>{t.executionPlan}</span>
                </div>
                <div className="space-y-1 max-h-48 overflow-y-auto pr-0.5">
                  {streamingPlan.steps.map((step) => (
                    <div key={step.id} className="flex items-center gap-2 text-[12px]">
                      {step.status === 'done' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-[var(--success-text)] shrink-0" strokeWidth={1.6} />
                      ) : step.status === 'running' ? (
                        <CarmenArcLoader label={t.statusRunningAria} />
                      ) : step.status === 'failed' ? (
                        <AlertCircle className="w-3.5 h-3.5 text-[var(--error-text)] shrink-0" strokeWidth={1.6} />
                      ) : (
                        <span className="w-3.5 h-3.5 rounded-full border border-[var(--border-strong)] shrink-0 inline-block" />
                      )}
                      <span
                        className={
                          step.status === 'done'
                            ? 'text-[var(--text-muted)] line-through'
                            : step.status === 'running'
                              ? 'text-[var(--text)] font-medium'
                              : 'text-[var(--text-muted)]'
                        }
                      >
                        {step.title}
                      </span>
                    </div>
                  ))}
                </div>
                {streamingPlan.architecturalRisks && streamingPlan.architecturalRisks.length > 0 && (
                  <div className="pt-1.5 border-t border-[var(--border)] space-y-1">
                    {streamingPlan.architecturalRisks.slice(0, 3).map((risk, idx) => (
                      <div key={idx} className="text-[11px] text-[var(--warning-text)] flex items-start gap-1.5">
                        <span className="font-mono uppercase px-1 py-0.5 rounded border border-[var(--warning)] shrink-0">
                          {risk.area}
                        </span>
                        <span>{risk.detail}</span>
                      </div>
                    ))}
                  </div>
                )}
                {streamingPlan.ambiguities && streamingPlan.ambiguities.length > 0 && (
                  <div className="pt-1 border-t border-[var(--border)] text-[11px] text-[var(--text-muted)] space-y-0.5">
                    {streamingPlan.ambiguities.slice(0, 2).map((note, idx) => (
                      <div key={idx}>• {note}</div>
                    ))}
                  </div>
                )}
              </div>
            )}
            {streaming && (streamingSkillTrace.length > 0 || builtinOnlyTurnNotice) && (
              <div className="rounded-[6px] border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-2 space-y-1 text-[12px]">
                <div className="font-semibold text-[var(--text)]">{t.skillsActiveTraceTitle}</div>
                {streamingSkillTrace.length === 0 ? (
                  <div className="text-[var(--text-muted)]">{t.skillsBuiltinOnlyNotice}</div>
                ) : (
                  streamingSkillTrace.map((item) => (
                    <div key={item.skillName} className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <span className="font-mono font-medium text-[var(--text)]">/{item.skillName}</span>
                        <span className="text-[var(--text-muted)] ml-1.5">{item.reason}</span>
                        {item.missingPermissions && item.missingPermissions.length > 0 && (
                          <span className="text-[var(--error-text)] ml-1.5 font-mono text-[11px]">
                            [{item.missingPermissions.join(', ')}]
                          </span>
                        )}
                      </div>
                      <span
                        className={`shrink-0 font-mono text-[11px] ${
                          item.status === 'success'
                            ? 'text-[var(--success-text)]'
                            : item.status === 'denied'
                              ? 'text-[var(--error-text)]'
                              : item.status === 'fallback'
                                ? 'text-[var(--warning-text)]'
                                : 'text-[var(--accent-text)]'
                        }`}
                      >
                        {item.status === 'success'
                          ? t.skillsStatusSuccess
                          : item.status === 'fallback'
                            ? t.skillsStatusFallback
                            : item.status === 'denied'
                              ? t.skillsStatusDenied
                              : item.status === 'running'
                                ? t.skillsStatusRunning
                                : t.skillsStatusSelected}
                      </span>
                    </div>
                  ))
                )}
              </div>
            )}
            {streamWarning && (
              <div className="rounded-[6px] border border-[var(--warning)] bg-[var(--surface-2)] px-2.5 py-1.5 text-[12px] text-[var(--warning-text)]">
                {streamWarning}
              </div>
            )}
            {streamingActions.length > 0 && (
              <AgentStepsCard actions={streamingActions} locale={locale} isWorking />
            )}
            {streamingText && <SafeMarkdownContent content={streamingText} locale={locale} />}
          </div>
        )}

        {/* Collapsible Fase 2 live strip: Requirement Checklist, Todos, Subagents */}
        {(requirementChecklist.length > 0 || activeTodos.length > 0 || subagentEvents.length > 0) && (
          <div className="rounded-[10px] border border-[var(--border)] bg-[var(--surface-2)] text-[12px] overflow-hidden">
            <button
              type="button"
              onClick={() => setLiveStripOpen((v) => !v)}
              aria-expanded={liveStripOpen}
              className="w-full px-2.5 py-2 flex items-center justify-between gap-2 text-left hover:bg-[var(--surface-hover)] cursor-pointer"
            >
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                {requirementChecklist.length > 0 && (
                  <span className="inline-flex items-center gap-1 font-medium text-[var(--text)]">
                    <ListChecks className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" strokeWidth={1.6} />
                    <span>
                      {t.checklistTitle}:{' '}
                      {checklistCompliance
                        ? `${checklistCompliance.mandatoryVerified}/${checklistCompliance.mandatoryTotal}`
                        : `${requirementChecklist.filter((i) => i.status === 'verified').length}/${requirementChecklist.length}`}
                    </span>
                  </span>
                )}
                {activeTodos.length > 0 && (
                  <span className="inline-flex items-center gap-1 text-[var(--text-muted)] font-mono text-[11px]">
                    <span>
                      {t.todosTitle}: {activeTodos.filter((i) => i.status === 'completed').length}/{activeTodos.length}
                    </span>
                  </span>
                )}
                {subagentEvents.length > 0 && (
                  <span className="inline-flex items-center gap-1 text-[var(--text-muted)] font-mono text-[11px]">
                    <Users className="w-3 h-3 shrink-0" strokeWidth={1.6} />
                    <span>
                      {t.subagentsTitle}: {subagentEvents.length}
                    </span>
                  </span>
                )}
              </div>
              {liveStripOpen ? (
                <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" strokeWidth={1.6} />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" strokeWidth={1.6} />
              )}
            </button>
            {liveStripOpen && (
              <div className="border-t border-[var(--border)] px-2.5 py-2 space-y-2.5 max-h-60 overflow-y-auto">
                {requirementChecklist.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-semibold text-[var(--text-muted)] uppercase tracking-wide">
                      {t.checklistTitle}
                    </div>
                    {requirementChecklist.map((item) => (
                      <div key={item.id} className="flex items-start gap-1.5 text-[11.5px]">
                        {item.status === 'verified' ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-[var(--success-text)] shrink-0 mt-0.5" strokeWidth={1.6} />
                        ) : item.status === 'unmet' || item.status === 'blocked' ? (
                          <AlertCircle className="w-3.5 h-3.5 text-[var(--warning-text)] shrink-0 mt-0.5" strokeWidth={1.6} />
                        ) : (
                          <span className="w-3.5 h-3.5 rounded-full border border-[var(--border-strong)] shrink-0 mt-0.5 inline-block" />
                        )}
                        <div className="min-w-0">
                          <span className="font-mono text-[10.5px] text-[var(--text-muted)] mr-1">{item.id}</span>
                          <span className="text-[var(--text)]">{item.text}</span>
                          {item.evidence.length > 0 && (
                            <div className="text-[10.5px] text-[var(--text-muted)] truncate">
                              {item.evidence[item.evidence.length - 1].toolName}:{' '}
                              {item.evidence[item.evidence.length - 1].summary}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                {activeTodos.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-semibold text-[var(--text-muted)] uppercase tracking-wide">
                      {t.todosTitle}
                    </div>
                    {activeTodos.map((td) => (
                      <div key={td.id} className="flex items-center gap-1.5 text-[11.5px]">
                        {td.status === 'completed' ? (
                          <Check className="w-3.5 h-3.5 text-[var(--success-text)] shrink-0" strokeWidth={2} />
                        ) : (
                          <span className="w-2 h-2 rounded-full bg-[var(--border-strong)] shrink-0 ml-0.5 mr-1" />
                        )}
                        <span className={td.status === 'completed' ? 'line-through text-[var(--text-muted)]' : 'text-[var(--text)]'}>
                          {td.content}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                {subagentEvents.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-semibold text-[var(--text-muted)] uppercase tracking-wide">
                      {t.subagentsTitle}
                    </div>
                    {subagentEvents.map((sa) => (
                      <div key={sa.subagentId} className="flex items-start justify-between gap-2 text-[11.5px]">
                        <div className="min-w-0">
                          <span className="font-mono text-[var(--text)] font-medium">{sa.role}</span>
                          {sa.usedWorktree && (
                            <span className="ml-1.5 px-1 py-0.5 rounded border border-[var(--border)] bg-[var(--surface)] font-mono text-[10px] text-[var(--text-muted)]">
                              worktree
                            </span>
                          )}
                          {sa.changedFiles && sa.changedFiles.length > 0 && (
                            <div className="font-mono text-[10.5px] text-[var(--text-muted)] truncate">
                              {sa.changedFiles.join(', ')}
                            </div>
                          )}
                        </div>
                        <span
                          className={`font-mono text-[10.5px] shrink-0 ${
                            sa.status === 'completed'
                              ? 'text-[var(--success-text)]'
                              : sa.status === 'failed'
                                ? 'text-[var(--error-text)]'
                                : 'text-[var(--accent-text)]'
                          }`}
                        >
                          {sa.status}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Inline Plan Approval Gate cards */}
        {pendingPlanApprovals.length > 0 && (
          <div className="space-y-2">
            {pendingPlanApprovals.map((req) => {
              const busy = Boolean(resolvingInteractionIds[req.requestId]);
              const editedSteps: EditablePlanStep[] =
                planStepEditsById[req.requestId] ??
                req.steps.map((s) => ({
                  id: s.id,
                  title: s.title,
                  phase:
                    s.phase === 'inspect' ||
                    s.phase === 'design' ||
                    s.phase === 'implement' ||
                    s.phase === 'verify' ||
                    s.phase === 'repair'
                      ? s.phase
                      : undefined,
                }));
              const feedback = planFeedbackById[req.requestId] ?? '';
              return (
                <div
                  key={req.requestId}
                  role="alertdialog"
                  aria-label={t.planApprovalTitle}
                  className="rounded-[10px] border border-[var(--accent-border)] bg-[var(--surface-2)] p-3 space-y-2.5 text-[12px]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-semibold text-[var(--accent-text)]">
                      <ListChecks className="w-4 h-4 shrink-0" strokeWidth={1.6} />
                      <span>{t.planApprovalTitle}</span>
                    </div>
                    <span className="font-mono text-[10.5px] text-[var(--text-muted)] shrink-0">
                      {req.complexity}
                    </span>
                  </div>
                  <p className="text-[var(--text)] leading-relaxed">{req.objective}</p>
                  <div className="text-[11px] text-[var(--text-muted)]">{t.planEditStepsHint}</div>
                  <div className="space-y-1.5 max-h-48 overflow-y-auto pr-0.5">
                    {editedSteps.map((st, idx) => (
                      <div key={st.id} className="flex items-center gap-1.5">
                        <span className="font-mono text-[10.5px] text-[var(--text-muted)] w-5 shrink-0">{idx + 1}.</span>
                        <input
                          type="text"
                          value={st.title}
                          aria-label={`Plan step ${idx + 1}`}
                          onChange={(e) => {
                            const val = e.target.value;
                            setPlanStepEditsById((prev) => ({
                              ...prev,
                              [req.requestId]: editedSteps.map((x, i) => (i === idx ? { ...x, title: val } : x)),
                            }));
                          }}
                          className="flex-1 h-8 px-2 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface)] text-[12px] text-[var(--text)] focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                        />
                      </div>
                    ))}
                  </div>
                  <textarea
                    rows={2}
                    value={feedback}
                    onChange={(e) => setPlanFeedbackById((prev) => ({ ...prev, [req.requestId]: e.target.value }))}
                    placeholder={t.planFeedbackPlaceholder}
                    aria-label={t.planFeedbackPlaceholder}
                    className="w-full rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px] text-[var(--text)] focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                  />
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={busy || !onPlanDecision}
                      onClick={() => onPlanDecision?.(req.requestId, 'reject', feedback || undefined)}
                      className="h-8 px-3 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-[var(--text)] text-[12px] font-medium cursor-pointer disabled:opacity-50"
                    >
                      {t.planReject}
                    </button>
                    <button
                      type="button"
                      disabled={busy || !onPlanDecision}
                      onClick={() => onPlanDecision?.(req.requestId, 'revise', feedback || undefined, editedSteps)}
                      className="h-8 px-3 rounded-[6px] border border-[var(--warning)] bg-[var(--surface)] text-[var(--warning-text)] text-[12px] font-medium cursor-pointer disabled:opacity-50"
                    >
                      {t.planRevise}
                    </button>
                    <button
                      type="button"
                      disabled={busy || !onPlanDecision}
                      onClick={() => onPlanDecision?.(req.requestId, 'approve', feedback || undefined, editedSteps)}
                      className="h-8 px-3 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium cursor-pointer disabled:opacity-50"
                    >
                      {t.planApprove}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Inline Ask User Question cards */}
        {pendingQuestions.length > 0 && (
          <div className="space-y-2">
            {pendingQuestions.map((q) => {
              const busy = Boolean(resolvingInteractionIds[q.questionId]);
              const draft = questionDraftById[q.questionId] ?? '';
              return (
                <div
                  key={q.questionId}
                  role="alertdialog"
                  aria-label={t.userQuestionTitle}
                  className="rounded-[10px] border border-[var(--accent-border)] bg-[var(--surface-2)] p-3 space-y-2 text-[12px]"
                >
                  <div className="flex items-center gap-1.5 font-semibold text-[var(--accent-text)]">
                    <HelpCircle className="w-4 h-4 shrink-0" strokeWidth={1.6} />
                    <span>{t.userQuestionTitle}</span>
                  </div>
                  <p className="text-[var(--text)] leading-relaxed">{q.question}</p>
                  {q.context && <p className="text-[11px] text-[var(--text-muted)]">{q.context}</p>}
                  {q.options && q.options.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {q.options.map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          disabled={busy || !onAnswerQuestion}
                          onClick={() => onAnswerQuestion?.(q.questionId, opt, opt)}
                          className="h-8 px-2.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface)] hover:border-[var(--accent)] hover:text-[var(--accent-text)] text-[12px] text-[var(--text)] cursor-pointer disabled:opacity-50"
                        >
                          {opt}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={draft}
                      onChange={(e) => setQuestionDraftById((prev) => ({ ...prev, [q.questionId]: e.target.value }))}
                      placeholder={t.userQuestionPlaceholder}
                      aria-label={t.userQuestionPlaceholder}
                      className="flex-1 h-8 px-2.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface)] text-[12px] text-[var(--text)] focus:outline-none focus:ring-1 focus:ring-[var(--accent)]"
                    />
                    <button
                      type="button"
                      disabled={busy || !draft.trim() || !onAnswerQuestion}
                      onClick={() => onAnswerQuestion?.(q.questionId, draft.trim())}
                      className="h-8 px-3 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium cursor-pointer disabled:opacity-50"
                    >
                      {t.userQuestionSubmit}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Inline Checkpoint Extension cards */}
        {pendingCheckpointExtensions.length > 0 && (
          <div className="space-y-2">
            {pendingCheckpointExtensions.map((cp) => {
              const busy = Boolean(resolvingInteractionIds[cp.checkpointId]);
              const selectedExtra = extraStepsById[cp.checkpointId] ?? cp.suggestedExtraSteps ?? 30;
              return (
                <div
                  key={cp.checkpointId}
                  role="alertdialog"
                  aria-label={t.checkpointExtTitle}
                  className="rounded-[10px] border border-[var(--warning)] bg-[var(--surface-2)] p-3 space-y-2 text-[12px]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-semibold text-[var(--warning-text)]">
                      <Clock className="w-4 h-4 shrink-0" strokeWidth={1.6} />
                      <span>{t.checkpointExtTitle}</span>
                    </div>
                    <span className="font-mono text-[11px] text-[var(--text-muted)] shrink-0">
                      {cp.stepCount}/{cp.maxSteps}
                    </span>
                  </div>
                  <p className="text-[var(--text)] leading-relaxed">{cp.reason}</p>
                  <div className="font-mono text-[11px] text-[var(--text-muted)]">
                    in {cp.tokensIn} · out {cp.tokensOut} tok · ~${cp.estimatedCostUsd.toFixed(4)}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1">
                      <span className="text-[11px] text-[var(--text-muted)] mr-1">{t.checkpointExtraStepsLabel}:</span>
                      {[20, 30, 50].map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() => setExtraStepsById((prev) => ({ ...prev, [cp.checkpointId]: n }))}
                          className={`h-8 px-2.5 rounded border text-[11px] font-mono cursor-pointer ${
                            selectedExtra === n
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                              : 'border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text-muted)]'
                          }`}
                        >
                          +{n}
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busy || !onCheckpointDecision}
                        onClick={() => onCheckpointDecision?.(cp.checkpointId, 'stop')}
                        className="h-8 px-3 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text)] text-[12px] font-medium cursor-pointer disabled:opacity-50"
                      >
                        {t.checkpointStop}
                      </button>
                      <button
                        type="button"
                        disabled={busy || !onCheckpointDecision}
                        onClick={() => onCheckpointDecision?.(cp.checkpointId, 'extend', selectedExtra)}
                        className="h-8 px-3 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium cursor-pointer disabled:opacity-50"
                      >
                        {t.checkpointExtend} (+{selectedExtra})
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {pendingApprovals.length > 0 && (
          <div className="space-y-2">
            {pendingApprovals.map((req) => {
              const busy = Boolean(resolvingApprovalIds[req.approvalId]);
              const riskLabel = (cat: PermissionRiskCategory): string => {
                if (cat === 'delete') return t.permissionRiskDelete;
                if (cat === 'outside_project') return t.permissionRiskOutside;
                if (cat === 'network') return t.permissionRiskNetwork;
                if (cat === 'git_push') return t.permissionRiskGitPush;
                return t.permissionRiskFreeCmd;
              };
              return (
                <div
                  key={req.approvalId}
                  role="alertdialog"
                  aria-label={t.permissionApprovalTitle}
                  className="rounded-[10px] border border-[var(--warning)] bg-[var(--warning-soft,var(--surface-2))] p-3 space-y-2 text-[12px]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-semibold text-[var(--warning-text)]">
                      <ShieldAlert className="w-4 h-4 shrink-0" strokeWidth={1.6} />
                      <span>{t.permissionApprovalTitle}</span>
                    </div>
                    <span className="font-mono text-[11px] text-[var(--text-muted)] shrink-0">
                      {req.tool}
                    </span>
                  </div>
                  <p className="text-[12px] text-[var(--text)] leading-relaxed">{req.reason}</p>
                  {req.riskCategories.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {req.riskCategories.map((cat) => (
                        <span
                          key={cat}
                          className="px-1.5 py-0.5 rounded-[4px] border border-[var(--warning)] bg-[var(--surface)] text-[10px] font-medium text-[var(--warning-text)]"
                        >
                          {riskLabel(cat)}
                        </span>
                      ))}
                    </div>
                  )}
                  <pre className="rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2.5 py-2 font-mono text-[11.5px] text-[var(--text)] whitespace-pre-wrap break-all max-h-36 overflow-auto">
                    {req.command || req.target}
                  </pre>
                  <div className="flex items-center justify-end gap-2 pt-0.5">
                    <button
                      type="button"
                      disabled={busy || !onRespondApproval}
                      onClick={() => onRespondApproval?.(req.approvalId, 'deny')}
                      className="h-8 px-3 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-[var(--text)] text-[12px] font-medium cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {t.permissionDeny}
                    </button>
                    <button
                      type="button"
                      disabled={busy || !onRespondApproval}
                      onClick={() => onRespondApproval?.(req.approvalId, 'allow')}
                      className="h-8 px-3 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[12px] font-medium cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {t.permissionAllow}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {streamError && (
          <div role="alert" className="rounded-[6px] border border-[var(--error)] bg-[var(--surface-2)] p-2.5 text-[12px] text-[var(--error-text)] space-y-2">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
              <span>{streamError}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {canRetry && onRetry && (
                <button
                  type="button"
                  onClick={onRetry}
                  className="h-8 px-2.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text)] text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" strokeWidth={1.5} />
                  <span>{t.retry}</span>
                </button>
              )}
              {(isAuthOrKeyError || !canRetry) && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="h-8 px-2.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text)] text-[12px] font-medium cursor-pointer"
                >
                  {t.openSettingsProvider}
                </button>
              )}
            </div>
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      {!isNearBottom && (
        <button
          type="button"
          data-testid="chat-scroll-to-bottom"
          onClick={scrollToBottom}
          aria-label={t.scrollToBottom}
          className="absolute right-3 bottom-3 z-10 h-8 px-2.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-[12px] font-medium text-[var(--text)] flex items-center gap-1 cursor-pointer"
          style={{ boxShadow: 'var(--shadow-float)' }}
        >
          <ArrowDown className="w-3.5 h-3.5" strokeWidth={1.5} />
          <span>{t.scrollToBottom}</span>
        </button>
      )}
      </div>

      {/* Bottom prompt box */}
      <div className="p-2.5 border-t border-[var(--border)] bg-[var(--surface)] space-y-1.5 shrink-0 relative">
        {!streaming && lastTurnSkillTrace.length > 0 && (
          <div className="rounded-[6px] border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 text-[11px] flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-medium text-[var(--text-muted)]">{t.skillsActiveTraceTitle}:</span>
            {lastTurnSkillTrace.map((item) => (
              <span
                key={item.skillName}
                className={`font-mono ${item.status === 'denied' ? 'text-[var(--error-text)]' : 'text-[var(--text)]'}`}
                title={item.reason}
              >
                /{item.skillName} ({item.status}
                {item.missingPermissions && item.missingPermissions.length > 0
                  ? `: ${item.missingPermissions.join(', ')}`
                  : ''}
                )
              </span>
            ))}
          </div>
        )}
        {slashSuggestions.length > 0 && !streaming && !agentActive && (
          <div
            role="listbox"
            aria-label={t.slashCommandsAria}
            className="absolute left-2.5 right-2.5 bottom-full mb-1 z-30 rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] p-1 divide-y divide-[var(--border)] max-h-64 overflow-y-auto"
            style={{ boxShadow: 'var(--shadow-float)' }}
          >
            {slashSuggestions.map((item, idx) => (
              <button
                key={item.key}
                type="button"
                role="option"
                aria-selected={idx === activeSlashIdx}
                onMouseEnter={() => setActiveSlashIdx(idx)}
                onClick={() => applySlashSuggestion(item.name)}
                className={`w-full px-2.5 py-1.5 text-left rounded-[6px] flex items-center justify-between gap-2 cursor-pointer ${
                  idx === activeSlashIdx ? 'bg-[var(--surface-2)]' : 'hover:bg-[var(--surface-2)]'
                }`}
              >
                <div className="min-w-0">
                  <span className="font-mono text-[12px] font-semibold text-[var(--text)]">/{item.name}</span>
                  <span className="text-[12px] text-[var(--text-muted)] ml-2 truncate">{item.description}</span>
                </div>
                <span className="text-[10.5px] font-mono text-[var(--text-muted)] shrink-0">{item.tag}</span>
              </button>
            ))}
          </div>
        )}
        {mode === 'discuss' && (
          <div className="text-[12px] text-[var(--text-muted)] px-0.5">{t.promptDiscussHint}</div>
        )}
        {attachedImage && (
          <div className="rounded-[6px] border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1.5 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <img
                  src={attachedImage.previewUrl}
                  alt={attachedImage.label || t.capturePreviewAttached}
                  className="w-10 h-10 rounded-[4px] object-cover border border-[var(--border)] shrink-0 bg-[var(--bg)]"
                />
                <span className="text-[12px] text-[var(--text)] truncate">
                  {attachedImage.label || t.capturePreviewAttached}
                </span>
              </div>
              {onClearAttachedImage && (
                <button
                  type="button"
                  onClick={onClearAttachedImage}
                  aria-label={t.removeAttachedImage}
                  title={t.removeAttachedImage}
                  className="h-8 w-8 rounded-[4px] text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface)] flex items-center justify-center shrink-0 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" strokeWidth={1.6} />
                </button>
              )}
            </div>
            {activeModel?.vision === 'no' && (
              <div
                role="status"
                className="flex items-center gap-1.5 text-[11px] text-[var(--warning-text)]"
              >
                <AlertCircle className="w-3.5 h-3.5 shrink-0" strokeWidth={1.6} />
                <span>{t.visionUnsupportedAttachmentWarn}</span>
              </div>
            )}
          </div>
        )}
        {attachmentError && (
          <div
            role="alert"
            className="rounded-[6px] border border-[var(--error)] bg-[var(--error-soft)] px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11.5px] text-[var(--error-text)]"
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" strokeWidth={1.6} />
              <span className="truncate">{attachmentError}</span>
            </div>
            <button
              type="button"
              onClick={() => setAttachmentError(null)}
              aria-label={t.close}
              className="h-6 w-6 rounded flex items-center justify-center hover:bg-[var(--surface)] cursor-pointer shrink-0"
            >
              <X className="w-3 h-3" strokeWidth={1.6} />
            </button>
          </div>
        )}
        {queuedAttachments.length > 0 && (
          <div className="rounded-[6px] border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1.5 space-y-1.5">
            <div className="flex flex-wrap gap-1.5">
              {queuedAttachments.map((att) =>
                att.kind === 'image' && att.previewUrl ? (
                  <div
                    key={att.id}
                    className="flex items-center gap-1.5 rounded-[5px] border border-[var(--border)] bg-[var(--bg)] p-1 pr-1.5"
                  >
                    <img
                      src={att.previewUrl}
                      alt={att.name}
                      className="w-10 h-10 rounded-[4px] object-cover border border-[var(--border)] shrink-0"
                    />
                    <div className="min-w-0 max-w-[120px]">
                      <div className="text-[11px] text-[var(--text)] truncate">{att.name}</div>
                      <div className="text-[10px] text-[var(--text-muted)] font-mono">
                        {formatAttachmentSize(att.sizeBytes)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setQueuedAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                      aria-label={t.removeAttachedImage}
                      className="h-6 w-6 rounded text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] flex items-center justify-center cursor-pointer shrink-0"
                    >
                      <X className="w-3 h-3" strokeWidth={1.6} />
                    </button>
                  </div>
                ) : (
                  <div
                    key={att.id}
                    className="inline-flex items-center gap-1.5 rounded-[5px] border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[11px] text-[var(--text)]"
                  >
                    <FileText className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" strokeWidth={1.6} />
                    <span className="truncate max-w-[150px]">{att.name}</span>
                    <span className="text-[10px] text-[var(--text-muted)] font-mono shrink-0">
                      {formatAttachmentSize(att.sizeBytes)}
                    </span>
                    <button
                      type="button"
                      onClick={() => setQueuedAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                      aria-label={t.removeAttachedImage}
                      className="h-5 w-5 rounded text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] flex items-center justify-center cursor-pointer shrink-0"
                    >
                      <X className="w-3 h-3" strokeWidth={1.6} />
                    </button>
                  </div>
                )
              )}
            </div>
            {queuedAttachments.some((a) => a.kind === 'image') && activeModel?.vision === 'no' && (
              <div
                role="status"
                className="flex items-center gap-1.5 text-[11px] text-[var(--warning-text)]"
              >
                <AlertCircle className="w-3.5 h-3.5 shrink-0" strokeWidth={1.6} />
                <span>{t.attachVisionUnsupportedWarn}</span>
              </div>
            )}
          </div>
        )}
        <div
          onDragOver={(e) => {
            if (e.dataTransfer?.types?.includes('Files')) {
              e.preventDefault();
              setIsDraggingFiles(true);
            }
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setIsDraggingFiles(false);
            }
          }}
          onDrop={(e) => {
            if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
              e.preventDefault();
              setIsDraggingFiles(false);
              addFiles(e.dataTransfer.files);
            } else {
              setIsDraggingFiles(false);
            }
          }}
          className={`rounded-[var(--radius-lg)] border bg-[var(--bg)] focus-within:ring-2 focus-within:ring-[var(--accent)]/40 focus-within:border-[var(--accent)] px-1 pt-0.5 transition-colors ${
            isDraggingFiles ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-[var(--border-strong)]'
          }`}
        >
          {isDraggingFiles && (
            <div className="px-2.5 pt-1.5 text-[11px] font-medium text-[var(--accent-text)]">
              {t.attachDropHint}
            </div>
          )}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                addFiles(e.target.files);
              }
              e.target.value = '';
            }}
          />
          <label htmlFor="workspace-chat-input" className="sr-only">
            {t.promptForAiAria}
          </label>
          <textarea
            ref={textareaRef}
            id="workspace-chat-input"
            rows={2}
            readOnly={bannerState.isComposerReadOnly}
            value={inputValue}
            onChange={(e) => onInputChange(e.target.value)}
            onPaste={(e) => {
              const dtFiles = e.clipboardData?.files;
              if (dtFiles && dtFiles.length > 0) {
                addFiles(dtFiles);
                return;
              }
              const items = e.clipboardData?.items;
              if (items) {
                const pasted: File[] = [];
                for (let i = 0; i < items.length; i += 1) {
                  const item = items[i];
                  if (item.kind === 'file') {
                    const f = item.getAsFile();
                    if (f) pasted.push(f);
                  }
                }
                if (pasted.length > 0) {
                  addFiles(pasted);
                }
              }
            }}
            onKeyDown={(e) => {
              if (slashSuggestions.length > 0 && !bannerState.isComposerReadOnly) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setActiveSlashIdx((prev) => (prev + 1) % slashSuggestions.length);
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setActiveSlashIdx((prev) => (prev - 1 + slashSuggestions.length) % slashSuggestions.length);
                  return;
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setSlashDismissed(true);
                  return;
                }
                if ((e.key === 'Tab' || e.key === 'Enter') && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
                  const chosen = slashSuggestions[Math.min(activeSlashIdx, slashSuggestions.length - 1)];
                  if (chosen) {
                    e.preventDefault();
                    applySlashSuggestion(chosen.name);
                    return;
                  }
                }
              }
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                e.preventDefault();
                submit();
              }
            }}
            placeholder={isMac ? t.promptChatMacPlaceholder : t.promptChatOtherPlaceholder}
            className="w-full resize-none bg-transparent px-2.5 pt-2 pb-1 text-[16px] sm:text-[13px] text-[var(--text)] placeholder:text-[var(--text-muted)] focus:outline-none read-only:opacity-65"
          />
          <div className="flex items-center justify-between gap-2 px-2 pb-1.5">
            <div className="flex items-center gap-1.5 min-w-0 flex-1 flex-wrap">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={bannerState.isComposerReadOnly || queuedAttachments.length >= MAX_CHAT_ATTACHMENTS_PER_MESSAGE}
                aria-label={t.attachFileAria}
                title={t.attachFileTitle}
                className="h-8 w-8 rounded-[6px] border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-2)] text-[var(--text-muted)] hover:text-[var(--text)] flex items-center justify-center disabled:opacity-40 disabled:cursor-not-allowed shrink-0 cursor-pointer"
              >
                <Paperclip className="w-3.5 h-3.5" strokeWidth={1.6} />
              </button>
              {activeModel?.toolCalling === 'yes' ? (
                <span title={t.capToolsYes} aria-label={t.capToolsYes} className="inline-flex shrink-0">
                  <Wrench className="w-3.5 h-3.5 text-[var(--success-text)]" strokeWidth={1.6} />
                </span>
              ) : activeModel?.toolCalling === 'no' ? (
                <span
                  title={t.capToolsNo}
                  aria-label={t.capToolsNo}
                  className="inline-flex items-center gap-1 px-1 py-0.5 rounded border border-[var(--warning)] text-[10px] font-mono text-[var(--warning-text)] shrink-0"
                >
                  <AlertCircle className="w-3 h-3" strokeWidth={1.6} />
                </span>
              ) : (
                <span title={t.capToolsUnknown} aria-label={t.capToolsUnknown} className="inline-flex shrink-0">
                  <Wrench className="w-3.5 h-3.5 text-[var(--text-muted)]" strokeWidth={1.5} />
                </span>
              )}
              <div className="min-w-0 flex-1 max-w-[230px]">
                <ModelSelect
                  ariaLabel={t.activeModelAria}
                  locale={locale}
                  models={models}
                  value={activeModel ? `${activeModel.providerKeyId}::${activeModel.id}` : ''}
                  onChange={onSelectModelKey}
                  placement="top"
                  compact
                  showTierFilter
                  popoverClassName="w-[min(340px,calc(100vw-24px))]"
                />
              </div>
              {activeModel &&
                typeof activeModel.maxContext === 'number' &&
                activeModel.maxContext > 0 && (
                  <span
                    data-testid="active-model-context-badge"
                    className="px-1.5 py-0.5 rounded-[5px] border border-[var(--border)] bg-[var(--surface-2)] text-[10px] font-mono text-[var(--text-muted)] shrink-0 tabular-nums"
                  >
                    {Math.round(activeModel.maxContext / 1000)}k ctx
                  </span>
                )}
              {activeModel &&
                (activeModel.tier === 'unknown' &&
                (activeModel.provider === 'custom' ||
                  activeModel.provider === 'ollama' ||
                  activeModel.provider === 'lmstudio') ? (
                  <span className="px-1.5 py-0.5 rounded-[5px] border border-[var(--border)] bg-[var(--surface-2)] text-[10px] font-medium text-[var(--text-muted)] shrink-0">
                    {activeModel.provider === 'custom' ? t.tierCustom : t.localFolderBadge}
                  </span>
                ) : (
                  <TierBadge tier={activeModel.tier} locale={locale} note={activeModel.tierNote} />
                ))}
            </div>

            {streaming || (agentActive && !streamError) ? (
              <button
                type="button"
                onClick={onStop}
                className="h-9 sm:h-8 px-2.5 rounded-[6px] border border-[var(--error)] text-[var(--error-text)] text-[12px] font-medium flex items-center gap-1 shrink-0 cursor-pointer"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>{t.stop}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={(!inputValue.trim() && queuedAttachments.length === 0) || models.length === 0}
                onClick={submit}
                aria-label={t.send}
                title={isMac ? 'Cmd+Enter' : 'Ctrl+Enter'}
                className="h-9 w-9 sm:h-8 sm:w-8 rounded-[6px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white flex items-center justify-center disabled:opacity-40 disabled:cursor-not-allowed shrink-0 cursor-pointer"
              >
                <ArrowUp className="w-4 h-4" strokeWidth={1.5} />
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
