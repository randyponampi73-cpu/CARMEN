/**
 * Attempts safe deterministic repair of slightly malformed JSON tool-call arguments
 * emitted by LLM providers (markdown fences, double-encoded strings, trailing commas,
 * raw control characters inside strings, or leading/trailing prose).
 */
export type ToolArgsRepairResult =
  | { ok: true; value: Record<string, unknown>; repaired: boolean }
  | { ok: false; error: string; nonObject?: boolean };

function stripMarkdownFences(raw: string): string {
  const m = raw.match(/^\s*```(?:json|JSON)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/);
  return m ? m[1].trim() : raw;
}

function escapeRawControlCharsInStrings(input: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === '\\') {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\r') {
        out += '\\r';
      } else if (ch === '\t') {
        out += '\\t';
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') inString = true;
      out += ch;
    }
  }
  return out;
}

function stripTrailingCommas(input: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < input.length && /\s/.test(input[j])) j += 1;
      if (j < input.length && (input[j] === '}' || input[j] === ']')) {
        continue;
      }
    }
    out += ch;
  }
  return out;
}

function extractFirstBalancedObject(input: string): string | null {
  const start = input.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < input.length; i += 1) {
    const ch = input[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return input.slice(start, i + 1);
    }
  }
  return null;
}

function tryParseObject(candidate: string): { ok: true; value: Record<string, unknown> } | { ok: false; nonObject?: boolean; error: string } {
  try {
    let parsed: unknown = JSON.parse(candidate);
    if (typeof parsed === 'string') {
      const inner = parsed.trim();
      if (inner.startsWith('{')) {
        try {
          parsed = JSON.parse(inner);
        } catch {
          // Keep as non-object failure below
        }
      }
    }
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return { ok: true, value: parsed as Record<string, unknown> };
    }
    return { ok: false, nonObject: true, error: 'Argumen tool harus berupa objek JSON.' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'JSON tidak valid' };
  }
}

export function tryRepairToolArgumentsJson(raw: string): ToolArgsRepairResult {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return { ok: true, value: {}, repaired: false };
  }

  // Fast path: already valid JSON object
  const direct = tryParseObject(trimmed);
  if (direct.ok) {
    // Check whether it was double-encoded string
    const wasDoubleEncoded = trimmed.startsWith('"');
    return { ok: true, value: direct.value, repaired: wasDoubleEncoded };
  }

  const candidates = new Set<string>();
  const unfenced = stripMarkdownFences(trimmed);
  if (unfenced !== trimmed) candidates.add(unfenced);
  const noTrailing = stripTrailingCommas(unfenced);
  candidates.add(noTrailing);
  const escapedCtrl = escapeRawControlCharsInStrings(unfenced);
  candidates.add(escapedCtrl);
  candidates.add(stripTrailingCommas(escapedCtrl));

  const balanced = extractFirstBalancedObject(unfenced);
  if (balanced) {
    candidates.add(balanced);
    candidates.add(stripTrailingCommas(balanced));
    candidates.add(stripTrailingCommas(escapeRawControlCharsInStrings(balanced)));
  }

  for (const cand of candidates) {
    const attempt = tryParseObject(cand);
    if (attempt.ok) {
      return { ok: true, value: attempt.value, repaired: true };
    }
  }

  return {
    ok: false,
    error: direct.error,
    ...(direct.nonObject ? { nonObject: true } : {}),
  };
}
