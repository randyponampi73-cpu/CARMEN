export type ChatMarkdownSegment =
  | { type: 'code'; lang?: string; content: string }
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: string[] }
  | { type: 'hr' }
  | { type: 'paragraph'; lines: string[] };

/**
 * Strips any leaked internal XML tags or standalone raw tool-call JSON lines
 * outside fenced code blocks while preserving normal fenced code blocks intact.
 */
export function sanitizeChatMarkdown(raw: string): string {
  if (!raw) return '';
  const parts = raw.split(/(```[\s\S]*?```)/g);
  return parts
    .map((part) => {
      if (part.startsWith('```') && part.endsWith('```')) {
        return part;
      }
      let cleaned = part;
      cleaned = cleaned.replace(
        /<(?:carmen_action|internal_engineering_guidance|skill_playbook|tool_call|carmen_plan)\b[^>]*>[\s\S]*?<\/(?:carmen_action|internal_engineering_guidance|skill_playbook|tool_call|carmen_plan)>/gi,
        ''
      );
      cleaned = cleaned.replace(
        /<\/?(?:carmen_action|internal_engineering_guidance|skill_playbook|tool_call|carmen_plan)\b[^>]*>/gi,
        ''
      );
      cleaned = cleaned
        .split('\n')
        .filter((line) => {
          const trimmed = line.trim();
          if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return true;
          try {
            const parsed = JSON.parse(trimmed) as Record<string, unknown>;
            if (
              parsed &&
              typeof parsed === 'object' &&
              (typeof parsed.tool === 'string' || typeof parsed.name === 'string') &&
              ('arguments' in parsed || 'args' in parsed || 'parameters' in parsed) &&
              Object.keys(parsed).length <= 4
            ) {
              return false;
            }
          } catch {
            return true;
          }
          return true;
        })
        .join('\n');
      return cleaned;
    })
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const PLAN_HEADER_RE = /^(?:#{1,3}\s*)?(?:\*\*)?(Rencana Eksekusi Terstruktur|Structured Execution Plan)\s*:?(?:\*\*)?\s*$/i;

/**
 * Splits a trailing or leading structured execution plan block out of the main answer
 * so the plan can be displayed inside the collapsible Activity card.
 */
export function extractPlanSection(text: string): {
  planMarkdown: string | null;
  answerMarkdown: string;
} {
  const sanitized = sanitizeChatMarkdown(text);
  const lines = sanitized.split('\n');
  let planStart = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (PLAN_HEADER_RE.test(lines[i].trim())) {
      planStart = i;
      break;
    }
  }
  if (planStart === -1) {
    return { planMarkdown: null, answerMarkdown: sanitized };
  }

  let planEnd = lines.length;
  for (let i = planStart + 1; i < lines.length; i += 1) {
    const t = lines[i].trim();
    if (!t) {
      // Blank line ends plan only if followed by a non-list narrative line
      const next = lines.slice(i + 1).find((l) => l.trim().length > 0)?.trim() || '';
      if (next && !/^([-*]|\d+\.)\s+/.test(next)) {
        planEnd = i;
        break;
      }
      continue;
    }
    if (!/^([-*]|\d+\.|\[[ xX]\])\s+/.test(t) && !/^-\s+\[[ xX~!-]\]/.test(t) && !/^#{1,3}\s*/.test(t) && i > planStart + 1) {
      planEnd = i;
      break;
    }
  }

  const planMarkdown = lines.slice(planStart, planEnd).join('\n').trim();
  const remaining = [...lines.slice(0, planStart), ...lines.slice(planEnd)]
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return {
    planMarkdown: planMarkdown || null,
    answerMarkdown: remaining,
  };
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

function isTableSeparatorLine(line: string): boolean {
  const t = line.trim();
  return /^\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?$/.test(t);
}

/**
 * Parses sanitized Markdown into structured safe React-renderable segments
 * (no raw HTML injection). Supports fenced code blocks, headings, tables,
 * blockquotes, ordered/unordered lists, horizontal rules, and paragraphs.
 */
export function parseMarkdownSegments(raw: string): ChatMarkdownSegment[] {
  const content = sanitizeChatMarkdown(raw);
  if (!content) return [];

  const out: ChatMarkdownSegment[] = [];
  const fenceRe = /```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  const pushTextBlocks = (chunk: string) => {
    const blocks = chunk.split(/\n{2,}/);
    for (const block of blocks) {
      const trimmed = block.trim();
      if (!trimmed) continue;
      const lines = trimmed.split('\n');

      if (lines.length === 1 && /^---+$|^\*\*\*+$/.test(lines[0].trim())) {
        out.push({ type: 'hr' });
        continue;
      }

      if (lines.length === 1) {
        const hMatch = lines[0].match(/^(#{1,3})\s+(.+)$/);
        if (hMatch) {
          const level = Math.min(3, Math.max(1, hMatch[1].length)) as 1 | 2 | 3;
          out.push({ type: 'heading', level, text: hMatch[2].trim() });
          continue;
        }
      }

      if (lines.length >= 2 && lines[0].includes('|') && isTableSeparatorLine(lines[1])) {
        const headers = splitTableRow(lines[0]);
        const rows = lines.slice(2).filter((l) => l.includes('|')).map(splitTableRow);
        out.push({ type: 'table', headers, rows });
        continue;
      }

      if (lines.every((l) => /^\s*>\s?/.test(l))) {
        out.push({ type: 'blockquote', lines: lines.map((l) => l.replace(/^\s*>\s?/, '')) });
        continue;
      }

      if (lines.every((l) => /^\s*[-*]\s+/.test(l))) {
        out.push({ type: 'ul', items: lines.map((l) => l.replace(/^\s*[-*]\s+/, '')) });
        continue;
      }

      if (lines.every((l) => /^\s*\d+\.\s+/.test(l))) {
        out.push({ type: 'ol', items: lines.map((l) => l.replace(/^\s*\d+\.\s+/, '')) });
        continue;
      }

      // Mixed heading followed immediately by paragraph/list lines
      const firstH = lines[0].match(/^(#{1,3})\s+(.+)$/);
      if (firstH && lines.length > 1) {
        const level = Math.min(3, Math.max(1, firstH[1].length)) as 1 | 2 | 3;
        out.push({ type: 'heading', level, text: firstH[2].trim() });
        pushTextBlocks(lines.slice(1).join('\n'));
        continue;
      }

      out.push({ type: 'paragraph', lines });
    }
  };

  while ((match = fenceRe.exec(content)) !== null) {
    if (match.index > lastIndex) {
      pushTextBlocks(content.slice(lastIndex, match.index));
    }
    out.push({
      type: 'code',
      lang: match[1] ? match[1].trim() : undefined,
      content: match[2].replace(/\n$/, ''),
    });
    lastIndex = fenceRe.lastIndex;
  }
  if (lastIndex < content.length) {
    pushTextBlocks(content.slice(lastIndex));
  }
  return out;
}
