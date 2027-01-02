import type { ProviderModel } from '../../src/types';
import { readResponseTextWithLimit, safeOutboundFetch, scrubSecrets } from '../security';
import { tryRepairToolArgumentsJson } from '../agent/toolCallRepair';
import { findCatalogEntry, isNonChatModel, resolveKnownModelMetadata, resolveModelTier } from './catalog';
import {
  getSecretsToScrub,
  normalizeProviderError,
  parseRetryAfterMs,
  DEFAULT_STREAM_CONNECT_TIMEOUT_MS,
  DEFAULT_TCP_CONNECT_TIMEOUT_MS,
  resolveStreamConnectTimeoutMs,
  resolveStreamIdleTimeoutMs,
  type ChatStreamRequest,
  type ModelCapabilities,
  type ProviderAdapter,
  type ProviderAdapterConfig,
  type StreamEvent,
  type TestConnectionResult,
} from './types';

const ANTHROPIC_BASE = 'https://api.anthropic.com/v1';
const ANTHROPIC_VERSION = '2023-06-01';
const METADATA_TIMEOUT_MS = 20_000;
const STREAM_CONNECT_TIMEOUT_MS = DEFAULT_STREAM_CONNECT_TIMEOUT_MS;
const STREAM_IDLE_TIMEOUT_MS = 90_000;
const DEFAULT_ANTHROPIC_MAX_TOKENS = 64_000;

export type AnthropicFetchFn = (
  url: string,
  init: RequestInit,
  options: { timeoutMs: number; tcpConnectTimeoutMs?: number; streamIdleTimeoutMs?: number; maxRedirects: number }
) => Promise<Response>;

function toAnthropicContentBlocks(content: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(content)) {
    return content as Array<Record<string, unknown>>;
  }
  const text = String(content ?? '');
  return text ? [{ type: 'text', text }] : [];
}

/**
 * Maps CARMEN conversation messages to Anthropic Messages API format:
 * - Groups consecutive `role: 'tool'` messages into a SINGLE `role: 'user'` turn
 *   containing multiple `tool_result` blocks (required by Anthropic `/v1/messages`).
 * - Merges adjacent `role: 'user'` turns so roles strictly alternate.
 */
export function buildAnthropicMessages(
  messages: ChatStreamRequest['messages']
): Array<{ role: 'user' | 'assistant'; content: string | Array<Record<string, unknown>> }> {
  const out: Array<{ role: 'user' | 'assistant'; content: string | Array<Record<string, unknown>> }> = [];
  const filtered = messages.filter((m) => m.role !== 'system');

  const pushMessage = (role: 'user' | 'assistant', content: string | Array<Record<string, unknown>>) => {
    const prev = out[out.length - 1];
    if (prev && prev.role === role) {
      prev.content = [...toAnthropicContentBlocks(prev.content), ...toAnthropicContentBlocks(content)];
      return;
    }
    out.push({ role, content });
  };

  for (let i = 0; i < filtered.length; i += 1) {
    const m = filtered[i];

    if (m.role === 'tool') {
      const blocks: Array<Record<string, unknown>> = [];
      let j = i;
      while (j < filtered.length && filtered[j].role === 'tool') {
        const tm = filtered[j];
        blocks.push({
          type: 'tool_result',
          tool_use_id: tm.toolCallId || `tool_${j}`,
          content: tm.content,
        });
        j += 1;
      }
      i = j - 1;
      pushMessage('user', blocks);
      continue;
    }

    if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
      const blocks: Array<Record<string, unknown>> = [];
      if (m.content) blocks.push({ type: 'text', text: m.content });
      for (const tc of m.toolCalls) {
        blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments });
      }
      pushMessage('assistant', blocks);
      continue;
    }

    const role: 'user' | 'assistant' = m.role === 'assistant' ? 'assistant' : 'user';
    const msgImages =
      Array.isArray(m.images) && m.images.length > 0
        ? m.images
        : m.imageBase64 && m.imageMimeType
          ? [{ base64: m.imageBase64, mimeType: m.imageMimeType }]
          : [];
    if (msgImages.length > 0) {
      const blocks: Array<Record<string, unknown>> = msgImages.map((img) => ({
        type: 'image',
        source: { type: 'base64', media_type: img.mimeType, data: img.base64 },
      }));
      if (m.content && m.content.trim()) {
        blocks.push({ type: 'text', text: m.content });
      }
      pushMessage(role, blocks);
      continue;
    }
    pushMessage(role, m.content || ' ');
  }

  return out;
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// Per-model max_tokens limits discovered from HTTP 400 responses (avoids one wasted retry every turn)
const learnedMaxTokens = new Map<string, number>();

export class AnthropicAdapter implements ProviderAdapter {
  readonly id = 'anthropic' as const;
  private readonly fetchFn: AnthropicFetchFn;
  private readonly discoveredCapabilities = new Map<string, ModelCapabilities>();

  constructor(fetchFn?: AnthropicFetchFn) {
    this.fetchFn = fetchFn ?? ((url, init, options) => safeOutboundFetch(url, init, options));
  }

  capabilities(modelId: string, config?: ProviderAdapterConfig): ModelCapabilities {
    const cached = this.discoveredCapabilities.get(modelId);
    const entry = findCatalogEntry('anthropic', modelId);
    const knownMeta = resolveKnownModelMetadata('anthropic', modelId);
    const configuredCtx =
      typeof config?.contextWindow === 'number' && config.contextWindow > 0
        ? config.contextWindow
        : undefined;
    if (cached) {
      return {
        toolCalling: cached.toolCalling,
        vision: cached.vision,
        maxContext: configuredCtx ?? (cached.maxContext !== 'unknown' ? cached.maxContext : entry?.maxContext ?? knownMeta?.maxContext ?? 'unknown'),
        maxOutput: cached.maxOutput !== 'unknown' ? cached.maxOutput : entry?.maxOutput ?? knownMeta?.maxOutput ?? 'unknown',
      };
    }
    if (!entry) {
      const isKnownClaude = /^claude-(?:3|4|5|sonnet|opus|haiku)/i.test(modelId.trim());
      return {
        toolCalling: isKnownClaude ? 'yes' : 'unknown',
        vision: isKnownClaude ? 'yes' : 'unknown',
        maxContext: configuredCtx ?? knownMeta?.maxContext ?? 'unknown',
        maxOutput: knownMeta?.maxOutput ?? 'unknown',
      };
    }
    return {
      toolCalling: entry.toolCalling,
      vision: entry.vision,
      maxContext: configuredCtx ?? entry.maxContext,
      maxOutput: entry.maxOutput,
    };
  }

  async listModels(config: ProviderAdapterConfig): Promise<ProviderModel[]> {
    const res = await this.fetchFn(
      `${ANTHROPIC_BASE}/models`,
      {
        headers: {
          'x-api-key': config.apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
        },
      },
      { timeoutMs: METADATA_TIMEOUT_MS, maxRedirects: 3 }
    );

    const rawText = await readResponseTextWithLimit(res, 2 * 1024 * 1024);
    if (!res.ok) {
      const retryMs = parseRetryAfterMs(res.headers);
      const body = scrubSecrets(rawText, getSecretsToScrub(config));
      const norm = normalizeProviderError(res.status, body, retryMs);
      throw new Error(`${norm.code}: ${norm.message}`);
    }

    const json = JSON.parse(rawText) as { data?: Array<{ id: string; display_name?: string }> };
    const items = json.data ?? [];
    const seen = new Set<string>();
    const out: ProviderModel[] = [];
    for (const item of items) {
      if (!item.id || seen.has(item.id)) continue;
      seen.add(item.id);
      const entry = findCatalogEntry('anthropic', item.id);
      const knownMeta = resolveKnownModelMetadata('anthropic', item.id);
      const configuredCtx =
        typeof config.contextWindow === 'number' && config.contextWindow > 0
          ? config.contextWindow
          : undefined;
      const { tier, tierNote } = resolveModelTier({
        provider: 'anthropic',
        tierDeclared: config.tierDeclared,
        catalogEntry: entry,
      });
      const isKnownClaude = /^claude-(?:3|4|5|sonnet|opus|haiku)/i.test(item.id.trim());
      const toolCalling = entry?.toolCalling ?? (isKnownClaude ? 'yes' : 'unknown');
      const vision = entry?.vision ?? (isKnownClaude ? 'yes' : 'unknown');
      const maxContext = configuredCtx ?? entry?.maxContext ?? knownMeta?.maxContext ?? 'unknown';
      const maxOutput = entry?.maxOutput ?? knownMeta?.maxOutput ?? 'unknown';
      if (this.discoveredCapabilities.size >= 500 && !this.discoveredCapabilities.has(item.id)) {
        const oldest = this.discoveredCapabilities.keys().next().value;
        if (oldest !== undefined) this.discoveredCapabilities.delete(oldest);
      }
      this.discoveredCapabilities.set(item.id, { toolCalling, vision, maxContext, maxOutput });
      const apiName = item.display_name || item.id;
      out.push({
        id: item.id,
        name: apiName,
        provider: 'anthropic',
        providerKeyId: config.providerKeyId,
        providerLabel: config.label,
        tier,
        tierNote,
        toolCalling,
        vision,
        maxContext,
        maxOutput,
        source: 'api.anthropic.com/v1/models',
        lastVerified: new Date().toISOString().slice(0, 10),
        isNonChat: isNonChatModel(item.id, apiName),
      });
    }
    return out;
  }

  async testConnection(config: ProviderAdapterConfig): Promise<TestConnectionResult> {
    try {
      const res = await this.fetchFn(
        `${ANTHROPIC_BASE}/models?limit=1`,
        {
          headers: {
            'x-api-key': config.apiKey,
            'anthropic-version': ANTHROPIC_VERSION,
          },
        },
        { timeoutMs: METADATA_TIMEOUT_MS, maxRedirects: 3 }
      );
      if (res.ok) {
        await res.body?.cancel().catch(() => {});
        return { ok: true, message: 'Koneksi ke Anthropic berhasil diverifikasi.' };
      }
      const retryMs = parseRetryAfterMs(res.headers);
      const body = scrubSecrets(await readResponseTextWithLimit(res, 512 * 1024).catch(() => ''), getSecretsToScrub(config));
      const norm = normalizeProviderError(res.status, body, retryMs);
      return { ok: false, message: norm.message, errorCode: norm.code };
    } catch (err) {
      const msg = scrubSecrets(err instanceof Error ? err.message : String(err), getSecretsToScrub(config));
      return { ok: false, message: `Gagal menghubungi Anthropic: ${msg}`, errorCode: 'PROVIDER_DOWN' };
    }
  }

  async *chatStream(request: ChatStreamRequest): AsyncIterable<StreamEvent> {
    const { config, modelId, systemPrompt, messages, tools, signal } = request;
    const mappedMessages = buildAnthropicMessages(messages);

    const caps = this.capabilities(modelId);
    const learnedLimit = learnedMaxTokens.get(modelId);
    const catalogMax =
      typeof caps.maxOutput === 'number' && caps.maxOutput >= 1024
        ? caps.maxOutput
        : DEFAULT_ANTHROPIC_MAX_TOKENS;
    const maxTokens = learnedLimit ? Math.min(catalogMax, learnedLimit) : catalogMax;

    const payload: Record<string, unknown> = {
      model: modelId,
      max_tokens: maxTokens,
      stream: true,
      // Prompt caching: system prompt prefix is stable across agent steps
      system: systemPrompt
        ? [{ type: 'text', text: systemPrompt, cache_control: { type: 'ephemeral' } }]
        : undefined,
      messages: mappedMessages,
    };

    if (tools && tools.length > 0) {
      const toolDefs: Array<Record<string, unknown>> = tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
      }));
      toolDefs[toolDefs.length - 1].cache_control = { type: 'ephemeral' };
      payload.tools = toolDefs;
    }

    let res: Response | null = null;
    let adjustedMaxTokens = false;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        res = await this.fetchFn(
          `${ANTHROPIC_BASE}/messages`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-api-key': config.apiKey,
              'anthropic-version': ANTHROPIC_VERSION,
            },
            body: JSON.stringify(payload),
            signal,
          },
          {
            timeoutMs: resolveStreamConnectTimeoutMs(STREAM_CONNECT_TIMEOUT_MS, config.streamConnectTimeoutMs),
            tcpConnectTimeoutMs: DEFAULT_TCP_CONNECT_TIMEOUT_MS,
            streamIdleTimeoutMs: resolveStreamIdleTimeoutMs(STREAM_IDLE_TIMEOUT_MS),
            maxRedirects: 3,
          }
        );
      } catch (err) {
        if (signal?.aborted) {
          yield { type: 'done' };
          return;
        }
        const msg = scrubSecrets(err instanceof Error ? err.message : String(err), getSecretsToScrub(config));
        yield { type: 'error', code: 'PROVIDER_DOWN', message: msg };
        return;
      }

      if (attempt < 3 && (res.status === 429 || res.status === 503 || res.status === 529)) {
        const retryMs = parseRetryAfterMs(res.headers);
        const baseWait = Math.min(3_000, 400 * Math.pow(2, attempt - 1));
        const waitMs = retryMs !== null ? retryMs : Math.min(3_000, Math.round(baseWait * (0.75 + Math.random() * 0.5)));
        if (waitMs <= 3_000) {
          await res.body?.cancel().catch(() => {});
          try {
            await sleepAbortable(waitMs, signal);
            continue;
          } catch {
            yield { type: 'done' };
            return;
          }
        }
      }

      if (!adjustedMaxTokens && res.status === 400 && attempt < 3) {
        const errBodyText = await readResponseTextWithLimit(res, 128 * 1024).catch(() => '');
        const maxMatch =
          errBodyText.match(/max_tokens\s*[:=]\s*\d+\s*>\s*(\d+)/i) ||
          errBodyText.match(/maximum\s+(?:allowed\s+)?(?:number\s+of\s+)?output\s+tokens(?:\s+for\s+[\w.-]+)?\s+(?:is|of|=|:)\s*(\d{3,6})\b/i) ||
          errBodyText.match(/(?:at\s+most|cannot\s+exceed|must\s+be\s*<=?)\s*(\d{3,6})\s*(?:output\s+)?tokens?\b/i);
        const serverLimit = maxMatch ? Number(maxMatch[1]) : 0;
        const currentMax = Number(payload.max_tokens);
        if (Number.isFinite(serverLimit) && serverLimit >= 1024 && serverLimit < currentMax) {
          adjustedMaxTokens = true;
          if (learnedMaxTokens.size >= 200) {
            const oldest = learnedMaxTokens.keys().next().value;
            if (oldest !== undefined) learnedMaxTokens.delete(oldest);
          }
          learnedMaxTokens.set(modelId, serverLimit);
          payload.max_tokens = serverLimit;
          continue;
        }
        const retryMs = parseRetryAfterMs(res.headers);
        const norm = normalizeProviderError(400, scrubSecrets(errBodyText, getSecretsToScrub(config)), retryMs);
        yield {
          type: 'error',
          code: norm.code,
          message: norm.message,
          ...(retryMs !== null && retryMs > 0 ? { retryAfterMs: retryMs } : {}),
        };
        return;
      }
      break;
    }

    if (!res || !res.ok || !res.body) {
      const status = res?.status ?? 503;
      const retryMs = parseRetryAfterMs(res?.headers);
      const body = res ? scrubSecrets(await readResponseTextWithLimit(res, 512 * 1024).catch(() => ''), getSecretsToScrub(config)) : '';
      const norm = normalizeProviderError(status, body, retryMs);
      yield {
        type: 'error',
        code: norm.code,
        message: norm.message,
        ...(retryMs !== null && retryMs > 0 ? { retryAfterMs: retryMs } : {}),
      };
      return;
    }

    const respContentType = (res.headers.get('content-type') || '').toLowerCase();
    if (respContentType.includes('application/json')) {
      const jsonText = await readResponseTextWithLimit(res, 2 * 1024 * 1024).catch(() => '');
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(jsonText) as Record<string, unknown>;
      } catch (parseErr) {
        const msg = scrubSecrets(parseErr instanceof Error ? parseErr.message : String(parseErr), getSecretsToScrub(config));
        yield { type: 'error', code: 'PROVIDER_DOWN', message: `Respons JSON tidak valid dari Anthropic: ${msg}` };
        return;
      }
      if (parsed.type === 'error' || parsed.error) {
        const errObj = (parsed.error && typeof parsed.error === 'object' ? parsed.error : {}) as Record<string, unknown>;
        const rawErrMsg = scrubSecrets(
          String(errObj.message || parsed.message || 'Anthropic JSON error response'),
          getSecretsToScrub(config)
        );
        const errType = typeof errObj.type === 'string' ? errObj.type : '';
        const errStatus =
          errType === 'rate_limit_error'
            ? 429
            : errType === 'overloaded_error'
              ? 529
              : errType === 'authentication_error'
                ? 401
                : errType === 'billing_error'
                  ? 402
                  : errType === 'invalid_request_error'
                    ? 400
                    : 0;
        const norm = normalizeProviderError(errStatus, rawErrMsg);
        yield { type: 'error', code: norm.code, message: norm.message };
        return;
      }
      const blocks = Array.isArray(parsed.content) ? (parsed.content as Array<Record<string, unknown>>) : [];
      const jsonTools: Array<{ id: string; name: string; arguments: Record<string, unknown> }> = [];
      for (let i = 0; i < blocks.length; i += 1) {
        const block = blocks[i];
        if (block?.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
          yield { type: 'text_delta', text: block.text };
        } else if (block?.type === 'tool_use' && typeof block.name === 'string' && block.name) {
          const inputObj =
            block.input && typeof block.input === 'object' && !Array.isArray(block.input)
              ? (block.input as Record<string, unknown>)
              : {};
          jsonTools.push({
            id: typeof block.id === 'string' && block.id ? block.id : `toolu_${i}`,
            name: block.name,
            arguments: inputObj,
          });
        }
      }
      if (parsed.stop_reason === 'max_tokens') {
        yield { type: 'truncated', reason: 'max_tokens' };
      }
      for (const call of jsonTools) {
        yield { type: 'tool_call', id: call.id, name: call.name, arguments: call.arguments };
      }
      const usage = parsed.usage as Record<string, unknown> | undefined;
      if (usage) {
        const cacheRead = Number(usage.cache_read_input_tokens) || 0;
        const cacheCreation = Number(usage.cache_creation_input_tokens) || 0;
        const tIn = (Number(usage.input_tokens) || 0) + cacheRead + cacheCreation;
        const tOut = Number(usage.output_tokens) || 0;
        if (tIn || tOut) {
          yield {
            type: 'usage',
            tokensIn: tIn,
            tokensOut: tOut,
            ...(cacheRead ? { cacheReadTokens: cacheRead } : {}),
            ...(cacheCreation ? { cacheCreationTokens: cacheCreation } : {}),
          };
        }
      }
      yield { type: 'done' };
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let activeToolId = '';
    let activeToolName = '';
    let activeToolJson = '';
    const completedToolCalls: Array<{ id: string; name: string; arguments: Record<string, unknown> }> = [];
    let tokensIn = 0;
    let tokensOut = 0;
    let cacheReadTokens = 0;
    let cacheCreationTokens = 0;
    let readerExhausted = false;
    let receivedMessageStop = false;

    try {
      while (true) {
        if (signal?.aborted) break;
        const { value, done } = await reader.read();
        let lines: string[];
        if (done) {
          readerExhausted = true;
          buffer += decoder.decode();
          if (!buffer.trim()) break;
          lines = buffer.split('\n');
          buffer = '';
        } else {
          buffer += decoder.decode(value, { stream: true });
          lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
        }

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const dataStr = line.slice(5).trim();
          if (!dataStr) continue;
          if (dataStr === '[DONE]') {
            receivedMessageStop = true;
            break;
          }
          try {
            const evt = JSON.parse(dataStr);
            if (evt.type === 'message_start' && evt.message?.usage) {
              cacheReadTokens = evt.message.usage.cache_read_input_tokens || 0;
              cacheCreationTokens = evt.message.usage.cache_creation_input_tokens || 0;
              tokensIn = (evt.message.usage.input_tokens || 0) + cacheReadTokens + cacheCreationTokens;
            } else if (evt.type === 'content_block_start' && evt.content_block?.type === 'tool_use') {
              activeToolId = evt.content_block.id;
              activeToolName = evt.content_block.name;
              activeToolJson = '';
            } else if (evt.type === 'content_block_delta') {
              if (evt.delta?.type === 'text_delta' && evt.delta.text) {
                yield { type: 'text_delta', text: evt.delta.text };
              } else if (evt.delta?.type === 'input_json_delta' && evt.delta.partial_json) {
                activeToolJson += evt.delta.partial_json;
              }
            } else if (evt.type === 'content_block_stop' && activeToolName) {
              let parsedArgs: Record<string, unknown> = {};
              const trimmedJson = activeToolJson.trim();
              if (trimmedJson) {
                const repaired = tryRepairToolArgumentsJson(trimmedJson);
                if (!repaired.ok) {
                  yield {
                    type: 'error',
                    code: 'TOOL_ARGS_TRUNCATED',
                    message: `Argumen JSON untuk tool "${activeToolName}" rusak atau terpotong (${repaired.error}).`,
                  };
                  return;
                }
                parsedArgs = repaired.value;
              }
              completedToolCalls.push({ id: activeToolId, name: activeToolName, arguments: parsedArgs });
              activeToolId = '';
              activeToolName = '';
              activeToolJson = '';
            } else if (evt.type === 'error') {
              const rawErrMsg = scrubSecrets(
                String(evt.error?.message || evt.message || 'Anthropic stream error'),
                getSecretsToScrub(config)
              );
              const errType = typeof evt.error?.type === 'string' ? evt.error.type : '';
              const errStatus =
                errType === 'rate_limit_error'
                  ? 429
                  : errType === 'overloaded_error'
                    ? 529
                    : errType === 'authentication_error'
                      ? 401
                      : errType === 'billing_error'
                        ? 402
                        : errType === 'invalid_request_error'
                          ? 400
                          : 0;
              const norm = normalizeProviderError(errStatus, rawErrMsg);
              yield { type: 'error', code: norm.code, message: norm.message };
              return;
            } else if (evt.type === 'message_delta') {
              if (evt.usage) {
                tokensOut = evt.usage.output_tokens || tokensOut;
              }
              if (evt.delta?.stop_reason === 'max_tokens') {
                yield { type: 'truncated', reason: 'max_tokens' };
              }
            } else if (evt.type === 'message_stop') {
              receivedMessageStop = true;
              break;
            }
          } catch {
            // Ignore malformed keepalive chunks
          }
        }
        if (done || receivedMessageStop) break;
      }
    } catch (err) {
      if (!signal?.aborted) {
        const msg = scrubSecrets(err instanceof Error ? err.message : String(err), getSecretsToScrub(config));
        yield { type: 'error', code: 'PROVIDER_DOWN', message: msg };
        return;
      }
    } finally {
      if (!readerExhausted) {
        await reader.cancel().catch(() => {});
      }
      reader.releaseLock();
    }

    if (!signal?.aborted && activeToolName) {
      yield {
        type: 'error',
        code: 'TOOL_ARGS_TRUNCATED',
        message: `Argumen JSON untuk tool "${activeToolName}" terpotong sebelum blok selesai.`,
      };
      return;
    }

    if (!signal?.aborted) {
      for (const call of completedToolCalls) {
        yield { type: 'tool_call', id: call.id, name: call.name, arguments: call.arguments };
      }
    }

    if (tokensIn || tokensOut) {
      yield {
        type: 'usage',
        tokensIn,
        tokensOut,
        ...(cacheReadTokens ? { cacheReadTokens } : {}),
        ...(cacheCreationTokens ? { cacheCreationTokens } : {}),
      };
    }
    yield { type: 'done' };
  }
}
