import fs from 'node:fs';
import path from 'node:path';
import { enrichProviderModel } from '../../shared/modelIdentity';
import type { ModelTier, ProviderModel, ProviderType, TriState } from '../../src/types';

export interface CatalogEntry {
  provider: ProviderType;
  modelId: string;
  name: string;
  tier: ModelTier;
  toolCalling: TriState;
  vision: TriState;
  maxContext: number | 'unknown';
  maxOutput: number | 'unknown';
  promptPricePerMillion?: number | null;
  completionPricePerMillion?: number | null;
  source: string;
  lastVerified: string;
}

const VALID_PROVIDERS = new Set<ProviderType>([
  'gemini',
  'anthropic',
  'openai',
  'openrouter',
  'groq',
  'coarena',
  'ollama',
  'lmstudio',
  'custom',
]);
const VALID_TIERS = new Set<ModelTier>(['free', 'paid', 'unknown']);
const VALID_TRISTATE = new Set<TriState>(['yes', 'no', 'unknown']);

const CATALOG_PATH = path.resolve(process.cwd(), 'server/data/model-catalog.json');

let cachedCatalog: CatalogEntry[] | null = null;
let cachedCatalogMeta: { version: number; updatedAt: string | null } = { version: 0, updatedAt: null };

function normalizeCatalogEntry(raw: unknown): CatalogEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = raw as Record<string, unknown>;
  if (typeof item.provider !== 'string' || !VALID_PROVIDERS.has(item.provider as ProviderType)) return null;
  if (typeof item.modelId !== 'string' || !item.modelId.trim()) return null;
  const maxContext =
    typeof item.maxContext === 'number' && Number.isFinite(item.maxContext) && item.maxContext > 0
      ? item.maxContext
      : 'unknown';
  const maxOutput =
    typeof item.maxOutput === 'number' && Number.isFinite(item.maxOutput) && item.maxOutput > 0
      ? item.maxOutput
      : 'unknown';
  return {
    provider: item.provider as ProviderType,
    modelId: item.modelId.trim(),
    name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : item.modelId.trim(),
    tier: typeof item.tier === 'string' && VALID_TIERS.has(item.tier as ModelTier) ? (item.tier as ModelTier) : 'unknown',
    toolCalling:
      typeof item.toolCalling === 'string' && VALID_TRISTATE.has(item.toolCalling as TriState)
        ? (item.toolCalling as TriState)
        : 'unknown',
    vision:
      typeof item.vision === 'string' && VALID_TRISTATE.has(item.vision as TriState)
        ? (item.vision as TriState)
        : 'unknown',
    maxContext,
    maxOutput,
    promptPricePerMillion:
      typeof item.promptPricePerMillion === 'number' && Number.isFinite(item.promptPricePerMillion)
        ? item.promptPricePerMillion
        : null,
    completionPricePerMillion:
      typeof item.completionPricePerMillion === 'number' && Number.isFinite(item.completionPricePerMillion)
        ? item.completionPricePerMillion
        : null,
    source: typeof item.source === 'string' && item.source.trim() ? item.source.trim() : 'curated-fallback',
    lastVerified: typeof item.lastVerified === 'string' && item.lastVerified.trim() ? item.lastVerified.trim() : '',
  };
}

export function loadModelCatalog(filePath = CATALOG_PATH): CatalogEntry[] {
  if (cachedCatalog && filePath === CATALOG_PATH) return cachedCatalog;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown; updatedAt?: unknown; entries?: unknown[] };
    const rawEntries = Array.isArray(parsed?.entries) ? parsed.entries : [];
    const entries = rawEntries.map(normalizeCatalogEntry).filter((e): e is CatalogEntry => e !== null);
    if (filePath === CATALOG_PATH) {
      cachedCatalog = entries;
      cachedCatalogMeta = {
        version: typeof parsed?.version === 'number' && Number.isFinite(parsed.version) ? parsed.version : 1,
        updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : null,
      };
    }
    return entries;
  } catch {
    if (filePath === CATALOG_PATH) {
      cachedCatalog = [];
      cachedCatalogMeta = { version: 0, updatedAt: null };
    }
    return [];
  }
}

export function reloadModelCatalog(): CatalogEntry[] {
  cachedCatalog = null;
  return loadModelCatalog();
}

export function getModelCatalogMetadata(): { version: number; updatedAt: string | null; count: number; path: string } {
  const entries = loadModelCatalog();
  return {
    version: cachedCatalogMeta.version,
    updatedAt: cachedCatalogMeta.updatedAt,
    count: entries.length,
    path: CATALOG_PATH,
  };
}

export function findCatalogEntry(provider: ProviderType, modelId: string): CatalogEntry | undefined {
  const catalog = loadModelCatalog();
  const exact = catalog.find((entry) => entry.provider === provider && entry.modelId === modelId);
  if (exact) return exact;
  if (provider === 'anthropic') {
    const undate = modelId.replace(/-20\d{6}$/, '');
    if (undate && undate !== modelId) {
      return catalog.find((entry) => entry.provider === provider && entry.modelId === undate);
    }
  }
  return undefined;
}

export interface KnownModelMetadata {
  tier?: ModelTier;
  maxContext?: number;
  maxOutput?: number;
  promptPricePerMillion?: number;
  completionPricePerMillion?: number;
}

const KNOWN_MODEL_FAMILY_METADATA: Array<{ pattern: RegExp; meta: KnownModelMetadata }> = [
  {
    pattern: /(?:^|[/:])deepseek-(?:v[34]|chat|coder|reasoner|r1)/i,
    meta: { tier: 'paid', maxContext: 128_000, maxOutput: 16_384, promptPricePerMillion: 0.27, completionPricePerMillion: 1.1 },
  },
  {
    pattern: /(?:^|[/:])(?:qwen(?:4|3|2\.5)|qwq)/i,
    meta: { maxContext: 131_072, maxOutput: 16_384, promptPricePerMillion: 0.35, completionPricePerMillion: 1.2 },
  },
  {
    pattern: /(?:^|[/:])claude-(?:opus|sonnet|haiku|3|4|5)/i,
    meta: { tier: 'paid', maxContext: 200_000, maxOutput: 64_000, promptPricePerMillion: 3, completionPricePerMillion: 15 },
  },
  {
    pattern: /(?:^|[/:])gpt-4\.1/i,
    meta: { tier: 'paid', maxContext: 1_047_576, maxOutput: 32_768, promptPricePerMillion: 2, completionPricePerMillion: 8 },
  },
  {
    pattern: /(?:^|[/:])(?:o1\b|o3\b|o4\b)/i,
    meta: { tier: 'paid', maxContext: 200_000, maxOutput: 100_000, promptPricePerMillion: 2, completionPricePerMillion: 8 },
  },
  {
    pattern: /(?:^|[/:])(?:gpt-4o|gpt-5)/i,
    meta: { tier: 'paid', maxContext: 128_000, maxOutput: 16_384, promptPricePerMillion: 2.5, completionPricePerMillion: 10 },
  },
  {
    pattern: /(?:^|[/:])gemini-(?:2|3)/i,
    meta: { maxContext: 1_048_576, maxOutput: 65_536, promptPricePerMillion: 0.35, completionPricePerMillion: 1.05 },
  },
  {
    pattern: /(?:^|[/:])llama-(?:3|4)/i,
    meta: { maxContext: 128_000, maxOutput: 16_384, promptPricePerMillion: 0.4, completionPricePerMillion: 0.6 },
  },
  {
    pattern: /(?:^|[/:])(?:mistral|codestral|devstral|pixtral)/i,
    meta: { maxContext: 128_000, maxOutput: 16_384, promptPricePerMillion: 0.5, completionPricePerMillion: 1.5 },
  },
  {
    pattern: /(?:^|[/:])grok-/i,
    meta: { tier: 'paid', maxContext: 131_072, maxOutput: 16_384, promptPricePerMillion: 2, completionPricePerMillion: 10 },
  },
];

/**
 * Single source of truth for known model context window, tier hint, and pricing metadata.
 * Shared by both cost estimation (`estimateModelCostUsd`) and provider model discovery/badges.
 * Deliberately returns `null` for unrecognized IDs (e.g. arbitrary mock/private model IDs).
 */
export function resolveKnownModelMetadata(
  provider: ProviderType,
  modelId: string
): KnownModelMetadata | null {
  const catalogEntry = findCatalogEntry(provider, modelId);
  if (catalogEntry) {
    return {
      tier: catalogEntry.tier,
      maxContext: typeof catalogEntry.maxContext === 'number' ? catalogEntry.maxContext : undefined,
      maxOutput: typeof catalogEntry.maxOutput === 'number' ? catalogEntry.maxOutput : undefined,
      promptPricePerMillion:
        typeof catalogEntry.promptPricePerMillion === 'number' ? catalogEntry.promptPricePerMillion : undefined,
      completionPricePerMillion:
        typeof catalogEntry.completionPricePerMillion === 'number' ? catalogEntry.completionPricePerMillion : undefined,
    };
  }
  const cleanId = String(modelId || '').trim();
  if (!cleanId) return null;
  const isFreeSuffix = cleanId.toLowerCase().endsWith(':free');
  for (const row of KNOWN_MODEL_FAMILY_METADATA) {
    if (row.pattern.test(cleanId)) {
      if (isFreeSuffix) {
        return { ...row.meta, tier: 'free', promptPricePerMillion: 0, completionPricePerMillion: 0 };
      }
      if (provider === 'ollama' || provider === 'lmstudio') {
        return { ...row.meta, tier: 'free', promptPricePerMillion: 0, completionPricePerMillion: 0 };
      }
      return { ...row.meta };
    }
  }
  return null;
}

/**
 * Estimates USD cost for a completion from catalog/family pricing (or conservative fallback rates).
 * Computed strictly server-side from provider usage telemetry.
 */
export function estimateModelCostUsd(
  provider: ProviderType,
  modelId: string,
  tokensIn: number,
  tokensOut: number
): number {
  const safeIn = Math.max(0, Number.isFinite(tokensIn) ? tokensIn : 0);
  const safeOut = Math.max(0, Number.isFinite(tokensOut) ? tokensOut : 0);
  if (safeIn === 0 && safeOut === 0) return 0;

  if (provider === 'ollama' || provider === 'lmstudio') {
    return 0;
  }
  if (provider === 'openrouter' && modelId.trim().toLowerCase().endsWith(':free')) {
    return 0;
  }

  const known = resolveKnownModelMetadata(provider, modelId);
  let promptPerMillion = known?.promptPricePerMillion ?? null;
  let completionPerMillion = known?.completionPricePerMillion ?? null;

  if (promptPerMillion === null || completionPerMillion === null) {
    if (provider === 'anthropic') {
      promptPerMillion = 3;
      completionPerMillion = 15;
    } else if (provider === 'openai') {
      promptPerMillion = 2;
      completionPerMillion = 8;
    } else if (provider === 'gemini') {
      promptPerMillion = 0.35;
      completionPerMillion = 1.05;
    } else if (provider === 'groq') {
      promptPerMillion = 0.4;
      completionPerMillion = 0.6;
    } else {
      promptPerMillion = 0.5;
      completionPerMillion = 1.5;
    }
  }

  const usd = (safeIn / 1_000_000) * promptPerMillion + (safeOut / 1_000_000) * completionPerMillion;
  return Math.round(usd * 1_000_000) / 1_000_000;
}

/**
 * Resolves model tier strictly according to PRD Section 5.4 rules.
 */
export function resolveModelTier(params: {
  provider: ProviderType;
  tierDeclared: ModelTier;
  catalogEntry?: CatalogEntry;
  openRouterPromptPrice?: string | number | null;
  openRouterCompletionPrice?: string | number | null;
}): { tier: ModelTier; tierNote?: string } {
  const { provider, tierDeclared, catalogEntry, openRouterPromptPrice, openRouterCompletionPrice } = params;

  if (provider === 'ollama' || provider === 'lmstudio') {
    return {
      tier: 'free',
      tierNote: provider === 'ollama' ? 'Lokal (Ollama)' : 'Lokal (LM Studio)',
    };
  }

  if (provider === 'openrouter' || provider === 'coarena') {
    const hasPrompt =
      openRouterPromptPrice !== undefined &&
      openRouterPromptPrice !== null &&
      String(openRouterPromptPrice).trim() !== '';
    const hasCompletion =
      openRouterCompletionPrice !== undefined &&
      openRouterCompletionPrice !== null &&
      String(openRouterCompletionPrice).trim() !== '';
    if (hasPrompt && hasCompletion) {
      const p = Number(openRouterPromptPrice);
      const c = Number(openRouterCompletionPrice);
      if (Number.isFinite(p) && Number.isFinite(c)) {
        return {
          tier: p === 0 && c === 0 ? 'free' : 'paid',
          ...(provider === 'coarena' && p === 0 && c === 0 ? { tierNote: 'Batas harian/menit berlaku sesuai akun Coarena' } : {}),
        };
      }
    }
    if (catalogEntry) return { tier: catalogEntry.tier };
    return { tier: tierDeclared !== 'unknown' ? tierDeclared : 'unknown' };
  }

  if (provider === 'groq' || provider === 'gemini') {
    const tier = tierDeclared !== 'unknown' ? tierDeclared : catalogEntry?.tier ?? 'unknown';
    return {
      tier,
      tierNote: 'Batas dapat berbeda per paket',
    };
  }

  if (provider === 'custom') {
    return { tier: tierDeclared || 'unknown' };
  }

  // Anthropic, OpenAI: paid unless admin catalog states otherwise
  if (catalogEntry) return { tier: catalogEntry.tier };
  return { tier: 'paid' };
}

// 1-hour per-key model cache (PRD Section 5.3)
const MODEL_CACHE_TTL_MS = 60 * 60 * 1000;
const modelCache = new Map<string, { fetchedAt: number; models: ProviderModel[] }>();

export function getCachedModels(providerKeyId: string): ProviderModel[] | null {
  const hit = modelCache.get(providerKeyId);
  if (!hit) return null;
  if (Date.now() - hit.fetchedAt > MODEL_CACHE_TTL_MS) {
    modelCache.delete(providerKeyId);
    return null;
  }
  return hit.models;
}

export function setCachedModels(providerKeyId: string, models: ProviderModel[]): void {
  const enriched = models.map((m) => enrichProviderModel(m));
  modelCache.set(providerKeyId, { fetchedAt: Date.now(), models: enriched });
}

export function invalidateCachedModels(providerKeyId: string): void {
  modelCache.delete(providerKeyId);
}

const NON_CHAT_MODEL_RE =
  /(?:(?:^|[-_./:\s])(image|imagen|nano-banana|tts|transcribe|embedding|embed|aqa|veo|live|lyria|whisper|dall-e|moderation|sora|audio|speech|realtime|rerank)(?:$|[-_./:\s0-9])|(?:^|[-_./:\s])(?:bge|e5)-[a-z0-9])/i;

/**
 * Returns true if a model ID or display name represents a non-chat modality
 * (image, audio/TTS/STT, video, embedding, AQA, live, moderation, etc.).
 */
export function isNonChatModel(modelId: string, modelName?: string): boolean {
  const combined = `${modelId} ${modelName || ''}`;
  return (
    NON_CHAT_MODEL_RE.test(combined) ||
    /nano-banana|imagen|embedding|transcribe|\btts\b|\baqa\b|\bveo\b|\blive\b|\blyria\b|\bwhisper\b|dall-e/i.test(
      combined
    )
  );
}

export function deduplicateModels(
  models: ProviderModel[],
  customLogoByKeyId?: Map<string, string | null>
): ProviderModel[] {
  const seen = new Set<string>();
  const out: ProviderModel[] = [];
  for (const m of models) {
    const key = `${m.providerKeyId}::${m.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const customLogoUrl = customLogoByKeyId?.get(m.providerKeyId) ?? null;
    out.push(enrichProviderModel(m, { customLogoUrl }));
  }
  return out;
}

