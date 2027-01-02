import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Pencil,
  Play,
  Plus,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { CUSTOM_PROVIDER_PRESETS } from '../../../shared/customProviderPresets';
import { COPY, getVisibleProviderCatalogMeta } from '../../i18n';
import { api, loadLocalOnlyKeys, updateLocalOnlyKey } from '../../lib/api';
import { testBrowserLocalConnection } from '../../lib/browserLocalOllama';
import type { ModelTier, ProviderKeyRecord, ProviderType, UserProfile } from '../../types';
import { CustomSelect } from '../CustomSelect';
import { ProviderLogo } from '../ModelIdentityBadge';
import { Alert, Badge } from '../ui';

const LOCAL_DEFAULT_URL = { ollama: 'http://localhost:11434', lmstudio: 'http://localhost:1234' } as const;

export interface ProvidersTabProps {
  user: UserProfile;
  keys: ProviderKeyRecord[];
  masterKeyConfigured: boolean;
  decryptionWarning: string | null;
  busyKeyId: string | null;
  onBusyKeyIdChange: (id: string | null) => void;
  onError: (msg: string | null) => void;
  onRefreshKeysAndModels: (forceRefresh?: boolean) => Promise<void>;
  onOpenBuiltInModal: (provider: ProviderType) => void;
  onOpenCustomModal: (presetId?: import('../../../shared/customProviderPresets').CustomProviderPresetId) => void;
  onOpenRotateModal: (keyRecord: ProviderKeyRecord) => void;
  onRequestDeleteKey: (keyRecord: ProviderKeyRecord) => void;
}

export function ProvidersTab({
  user,
  keys,
  masterKeyConfigured,
  decryptionWarning,
  busyKeyId,
  onBusyKeyIdChange,
  onError,
  onRefreshKeysAndModels,
  onOpenBuiltInModal,
  onOpenCustomModal,
  onOpenRotateModal,
  onRequestDeleteKey,
}: ProvidersTabProps) {
  const locale = user.locale;
  const isId = locale === 'id';
  const t = COPY[locale];
  const isAdmin = user.role === 'admin';
  const visibleCatalog = getVisibleProviderCatalogMeta(isAdmin);

  async function handleTestSavedKey(k: ProviderKeyRecord) {
    onError(null);
    onBusyKeyIdChange(k.id);
    try {
      if (k.localOnly) {
        const rawLocal = loadLocalOnlyKeys().find((lk) => lk.id === k.id);
        if (!rawLocal) throw new Error(t.providerTestFail);
        const isLocalRuntime = rawLocal.provider === 'ollama' || rawLocal.provider === 'lmstudio';
        let finalOk = false;
        let finalMsg = '';
        try {
          const testRes = await api.testEphemeralKey({
            provider: rawLocal.provider,
            label: rawLocal.label,
            apiKey: rawLocal.apiKey,
            tierDeclared: rawLocal.tierDeclared,
            baseUrl: rawLocal.baseUrl,
            authHeader: rawLocal.authHeader,
            chatPath: rawLocal.chatPath,
            customModels: rawLocal.customModels,
            ...(rawLocal.extraHeaders ? { extraHeaders: rawLocal.extraHeaders } : {}),
          });
          finalOk = testRes.ok;
          finalMsg = testRes.message;
        } catch (serverErr) {
          finalOk = false;
          finalMsg = serverErr instanceof Error ? serverErr.message : t.providerTestFail;
        }
        if (!finalOk && isLocalRuntime) {
          const directUrl =
            rawLocal.baseUrl?.trim() || LOCAL_DEFAULT_URL[rawLocal.provider as 'ollama' | 'lmstudio'];
          const direct = await testBrowserLocalConnection(directUrl);
          if (direct.ok) {
            finalOk = true;
            finalMsg = `${direct.message[locale]} (Browser-Direct)`;
          } else {
            finalMsg = `${finalMsg} — ${direct.message[locale]}`;
          }
        }
        await updateLocalOnlyKey(k.id, {
          lastTestStatus: finalOk ? 'ok' : 'error',
          lastTestMessage: finalMsg,
        });
        if (!finalOk) {
          onError(finalMsg);
        }
      } else {
        await api.testKey(k.id);
      }
      await onRefreshKeysAndModels(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : t.providerTestFail;
      if (k.localOnly) {
        try {
          await updateLocalOnlyKey(k.id, {
            lastTestStatus: 'error',
            lastTestMessage: msg,
          });
        } catch {
          // Surface original test error while avoiding unhandled rejection
        }
        await onRefreshKeysAndModels(false);
      }
      onError(msg);
    } finally {
      onBusyKeyIdChange(null);
    }
  }

  return (
    <div className="space-y-5 carmen-fade-in">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[22px] font-semibold tracking-tight text-[var(--text)]">
            {isId ? 'Provider & Kunci API' : 'Providers & API Keys'}
          </h1>
          <p className="text-[13px] text-[var(--text-muted)] mt-0.5">
            {isId
              ? 'Kelola integrasi model AI, API key, dan endpoint kustom untuk Carmen.'
              : 'Manage AI provider integrations, encrypted API keys, and custom endpoints.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onOpenCustomModal()}
          className="h-9 px-3.5 rounded-[7px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[13px] font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer shadow-[var(--shadow-xs)] transition-colors"
        >
          <Plus className="w-4 h-4" strokeWidth={1.8} />
          <span>{t.addCustomProvider}</span>
        </button>
      </div>

      {!masterKeyConfigured && (
        <Alert tone="error" title={t.masterKeyTitle}>
          <div className="space-y-1.5">
            <div className="text-[12px] text-[var(--text-muted)]">{t.masterKeyHelp}</div>
            <details className="text-[12px] text-[var(--text-muted)]">
              <summary className="cursor-pointer hover:text-[var(--text)] select-none">
                {t.masterKeyDetailToggle}
              </summary>
              <p className="mt-1 font-mono text-[12px] text-[var(--text)]">{t.masterKeyDetailText}</p>
            </details>
          </div>
        </Alert>
      )}

      {decryptionWarning && <Alert tone="error">{decryptionWarning}</Alert>}

      <div className="rounded-[8px] border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 flex items-start gap-2.5 text-[12.5px] text-[var(--text-muted)]">
        <ShieldCheck className="w-4 h-4 text-[var(--success-text)] shrink-0 mt-0.5" strokeWidth={1.65} />
        <span>{t.encryptionNotice}</span>
      </div>

      {/* Individual Solid Provider Cards */}
      <div className="space-y-2.5">
        {visibleCatalog.map((meta) => {
          const slotKeys = keys.filter((k) => k.provider === meta.id);
          const connected = slotKeys.length > 0;
          const isLocal = meta.id === 'ollama' || meta.id === 'lmstudio';
          return (
            <div
              key={meta.id}
              className="rounded-[10px] border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--border-strong)] px-4 py-3.5 space-y-3 transition-colors"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <span className="w-7 h-7 flex items-center justify-center shrink-0">
                    <ProviderLogo provider={meta.id} size={22} />
                  </span>
                  <div className="min-w-0 flex flex-wrap items-center gap-2">
                    <h2 className="text-[14px] font-semibold text-[var(--text)] truncate">{meta.name}</h2>
                    {meta.id === 'custom' && (
                      <span className="px-2 py-0.5 rounded-[5px] border border-[var(--border)] bg-[var(--bg)] text-[11px] text-[var(--text-muted)]">
                        OpenAI-Compatible
                      </span>
                    )}
                    <span
                      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] font-medium ${
                        connected
                          ? 'border-[var(--success)]/40 bg-[var(--success-soft)] text-[var(--success-text)]'
                          : 'border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)]'
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${connected ? 'bg-[var(--success)]' : 'bg-[var(--text-muted)]'}`}
                        aria-hidden="true"
                      />
                      <span>
                        {connected
                          ? isLocal
                            ? `${isId ? 'Lokal' : 'Local'} (${slotKeys.length})`
                            : `${t.connectedCount}: ${slotKeys.length}`
                          : t.notConnected}
                      </span>
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {meta.id !== 'custom' && meta.keyUrl && (
                    <a
                      href={meta.keyUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[32px] px-2 inline-flex items-center gap-1 text-[12px] text-[var(--text-muted)] hover:text-[var(--text)] whitespace-nowrap"
                    >
                      <span className="hidden sm:inline">{t.getKeyLink}</span>
                      <ExternalLink className="w-3.5 h-3.5" strokeWidth={1.6} />
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => (meta.id === 'custom' ? onOpenCustomModal() : onOpenBuiltInModal(meta.id))}
                    className="min-h-[32px] px-3 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-[12px] font-medium text-[var(--text)] inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" strokeWidth={1.7} />
                    <span>{meta.id === 'custom' ? t.addCustomProvider : t.addKey}</span>
                  </button>
                </div>
              </div>

              {slotKeys.length > 0 && (
                <div className="space-y-2 pl-0 sm:pl-9">
                  {slotKeys.map((k) => (
                    <div
                      key={k.id}
                      className="rounded-[8px] border border-[var(--border)] bg-[var(--bg)]/70 px-3 py-2.5 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2.5">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2 min-w-0">
                            <span className="text-[13px] font-medium text-[var(--text)] truncate">{k.label}</span>
                            {k.localOnly && (
                              <Badge tone="info" size="xs" className="shrink-0">
                                {t.localOnlyBadge}
                              </Badge>
                            )}
                            <span className="text-[12px] text-[var(--text-muted)] font-mono tabular-nums truncate">
                              ••••{k.keyLast4}
                              {k.baseUrl ? ` · ${k.baseUrl}` : ''}
                            </span>
                            {typeof k.streamConnectTimeoutMs === 'number' && k.streamConnectTimeoutMs > 0 && (
                              <Badge tone="neutral" size="xs" className="shrink-0 font-mono">
                                {Math.round(k.streamConnectTimeoutMs / 1000)}s TTFT
                              </Badge>
                            )}
                            {typeof k.contextWindow === 'number' && k.contextWindow > 0 && (
                              <Badge tone="neutral" size="xs" className="shrink-0 font-mono">
                                {Math.round(k.contextWindow / 1000)}k ctx
                              </Badge>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                          {meta.supportsAccountTier && (
                            <div className="w-[128px]">
                              <CustomSelect
                                locale={user.locale}
                                ariaLabel={`${t.accountTierModalLabel} ${k.label}`}
                                value={k.tierDeclared}
                                onChange={async (val) => {
                                  onError(null);
                                  try {
                                    if (k.localOnly) {
                                      await updateLocalOnlyKey(k.id, { tierDeclared: val as ModelTier });
                                    } else {
                                      await api.updateKey(k.id, { tierDeclared: val as ModelTier });
                                    }
                                    await onRefreshKeysAndModels(true);
                                  } catch (err) {
                                    onError(err instanceof Error ? err.message : t.providerUpdateTierFail);
                                  }
                                }}
                                align="right"
                                triggerClassName="h-8 bg-[var(--surface)] text-[12px]"
                                options={[
                                  { value: 'free', label: t.filterFree },
                                  { value: 'paid', label: t.filterPaid },
                                  { value: 'unknown', label: t.unknown },
                                ]}
                              />
                            </div>
                          )}
                          <button
                            type="button"
                            disabled={busyKeyId === k.id}
                            onClick={() => void handleTestSavedKey(k)}
                            className="min-h-[32px] px-2.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-[12px] font-medium text-[var(--text)] inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                          >
                            {busyKeyId === k.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.6} />
                            ) : (
                              <Play className="w-3 h-3" strokeWidth={1.8} />
                            )}
                            <span>{t.testConnection}</span>
                          </button>
                          {!k.isServerEnv && (
                            <>
                              <button
                                type="button"
                                disabled={busyKeyId === k.id}
                                aria-label={`${t.rotateKey} ${k.label}`}
                                title={t.rotateKey}
                                onClick={() => onOpenRotateModal(k)}
                                className="min-h-[32px] px-2.5 rounded-[6px] border border-[var(--border-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-[12px] text-[var(--text-muted)] hover:text-[var(--text)] inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                              >
                                <Pencil className="w-3 h-3" strokeWidth={1.6} />
                                <span className="hidden sm:inline">{t.rotateKey}</span>
                              </button>
                              <button
                                type="button"
                                disabled={busyKeyId === k.id}
                                aria-label={`${t.delete} ${k.label}`}
                                title={t.delete}
                                onClick={() => onRequestDeleteKey(k)}
                                className="h-8 w-8 rounded-[6px] border border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--error-text)] hover:border-[var(--error)] hover:bg-[var(--error-soft)] flex items-center justify-center disabled:opacity-50 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" strokeWidth={1.6} />
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {k.lastTestMessage && (
                        <div
                          className={`flex items-start gap-1.5 text-[12px] ${
                            k.lastTestStatus === 'ok'
                              ? 'text-[var(--success-text)]'
                              : 'text-[var(--error-text)]'
                          }`}
                        >
                          {k.lastTestStatus === 'ok' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" strokeWidth={1.6} />
                          ) : (
                            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" strokeWidth={1.6} />
                          )}
                          <span>{k.lastTestMessage}</span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Quick Presets Row */}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <span className="text-[12px] text-[var(--text-muted)]">
          {isId ? 'Preset Cepat:' : 'Quick Presets:'}
        </span>
        {CUSTOM_PROVIDER_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            onClick={() => onOpenCustomModal(preset.id)}
            className="min-h-[32px] px-3 rounded-full border border-[var(--border-strong)] bg-[var(--surface)] hover:border-[var(--accent)] hover:text-[var(--text)] text-[12px] font-medium text-[var(--text-muted)] cursor-pointer transition-colors"
          >
            + {preset.name}
          </button>
        ))}
      </div>
    </div>
  );
}
