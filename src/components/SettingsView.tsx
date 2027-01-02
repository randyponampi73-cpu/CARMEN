import { AlertCircle, Cpu, KeyRound, Monitor, User } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { resolveModelIdentity } from '../../shared/modelIdentity';
import { COPY } from '../i18n';
import { api, removeLocalOnlyKey } from '../lib/api';
import type {
  AccentColorId,
  FreeSandboxStatusInfo,
  ProviderKeyRecord,
  ProviderModel,
  UserProfile,
} from '../types';
import { ConfirmDialog } from './ConfirmDialog';
import { isModelNonChat } from './CustomSelect';
import { HostSandboxBanner } from './HostSandboxBanner';
import { AccountTab } from './settings/AccountTab';
import { AppearanceTab } from './settings/AppearanceTab';
import { ModelsTab } from './settings/ModelsTab';
import { ProviderKeyModal, type ProviderModalSpec } from './settings/ProviderKeyModal';
import { ProvidersTab } from './settings/ProvidersTab';
import { Alert } from './ui';

interface SettingsViewProps {
  user: UserProfile;
  keys: ProviderKeyRecord[];
  masterKeyConfigured?: boolean;
  decryptionWarning?: string | null;
  models: ProviderModel[];
  modelWarnings: string[];
  accentColor?: AccentColorId;
  freeSandboxStatus?: FreeSandboxStatusInfo | null;
  onSelectAccentColor?: (id: AccentColorId) => void;
  onRefreshKeysAndModels: (forceRefresh?: boolean) => Promise<void>;
  onUpdateProfile: (patch: Partial<UserProfile>) => Promise<void>;
  onDeleteAccount: (password: string) => Promise<void>;
  onLoggedOutAll?: () => void;
}

type SettingsTab = 'providers' | 'models' | 'appearance' | 'account';

export function SettingsView({
  user,
  keys,
  masterKeyConfigured = true,
  decryptionWarning = null,
  models,
  modelWarnings,
  accentColor = 'crimson',
  freeSandboxStatus,
  onSelectAccentColor,
  onRefreshKeysAndModels,
  onUpdateProfile,
  onDeleteAccount,
  onLoggedOutAll,
}: SettingsViewProps) {
  const t = COPY[user.locale];
  const isId = user.locale === 'id';
  const tabBaseId = useId();

  const [tab, setTab] = useState<SettingsTab>('providers');
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [settingsNotice, setSettingsNotice] = useState<string | null>(null);
  const [busyKeyId, setBusyKeyId] = useState<string | null>(null);

  const [modalSpec, setModalSpec] = useState<ProviderModalSpec | null>(null);

  // Confirmations
  const [deleteKeyTarget, setDeleteKeyTarget] = useState<ProviderKeyRecord | null>(null);
  const [deleteKeyError, setDeleteKeyError] = useState<string | null>(null);
  const [confirmDeleteAccountOpen, setConfirmDeleteAccountOpen] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteAccountError, setDeleteAccountError] = useState<string | null>(null);

  // Model catalog filter
  const [modelFilter, setModelFilter] = useState<'all' | 'free' | 'paid' | 'tools'>('all');
  const [modelSearch, setModelSearch] = useState('');
  const [showAllCatalogModels, setShowAllCatalogModels] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [desktopSettings, setDesktopSettings] = useState<{
    desktopMode: boolean;
    commandPolicy: 'smart' | 'ask-all';
  } | null>(null);
  const [savingDesktopPolicy, setSavingDesktopPolicy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .getDesktopSettings()
      .then((res) => {
        if (!cancelled && res.desktopMode) {
          setDesktopSettings(res);
        }
      })
      .catch(() => {
        // Non-desktop or offline
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const { filteredModels, hiddenNonChatCount } = useMemo(() => {
    let hidden = 0;
    const out: ProviderModel[] = [];
    const q = modelSearch.trim().toLowerCase();
    for (const m of models) {
      if (isModelNonChat(m) && !showAllCatalogModels) {
        hidden += 1;
        continue;
      }
      if (modelFilter === 'free' && m.tier !== 'free') continue;
      if (modelFilter === 'paid' && m.tier !== 'paid') continue;
      if (modelFilter === 'tools' && m.toolCalling !== 'yes') continue;
      if (q) {
        const identity =
          m.identity ??
          resolveModelIdentity({
            provider: m.provider,
            modelId: m.id,
            modelName: m.name,
          });
        const haystack =
          `${m.name} ${m.id} ${m.providerLabel} ${m.provider} ${identity.modelCreatorName} ${identity.modelFamily}`.toLowerCase();
        if (!haystack.includes(q)) continue;
      }
      out.push(m);
    }
    return { filteredModels: out, hiddenNonChatCount: hidden };
  }, [models, modelFilter, modelSearch, showAllCatalogModels]);

  async function handleConfirmDeleteKey() {
    if (!deleteKeyTarget || busyKeyId) return;
    setDeleteKeyError(null);
    setBusyKeyId(deleteKeyTarget.id);
    try {
      if (deleteKeyTarget.localOnly) {
        await removeLocalOnlyKey(deleteKeyTarget.id);
      } else {
        await api.deleteKey(deleteKeyTarget.id);
      }
      await onRefreshKeysAndModels(true);
      setDeleteKeyTarget(null);
    } catch (err) {
      setDeleteKeyError(err instanceof Error ? err.message : t.providerDeleteFail);
    } finally {
      setBusyKeyId(null);
    }
  }

  async function handleConfirmDeleteAccount() {
    if (deletingAccount) return;
    setDeleteAccountError(null);
    setDeletingAccount(true);
    try {
      await onDeleteAccount(deletePassword);
      setConfirmDeleteAccountOpen(false);
      setDeletePassword('');
    } catch (err) {
      setDeleteAccountError(err instanceof Error ? err.message : t.accountDeleteFail);
    } finally {
      setDeletingAccount(false);
    }
  }

  const tabs: Array<{ id: SettingsTab; label: string; icon: typeof KeyRound }> = [
    { id: 'providers', label: t.tabProviders, icon: KeyRound },
    { id: 'models', label: t.tabModels, icon: Cpu },
    { id: 'appearance', label: t.tabAppearance, icon: Monitor },
    { id: 'account', label: t.tabAccount, icon: User },
  ];

  function handleTabKeyDown(e: React.KeyboardEvent, idx: number) {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      const delta = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
      const next = tabs[(idx + delta + tabs.length) % tabs.length];
      setTab(next.id);
      setSettingsError(null);
      document.getElementById(`${tabBaseId}-tab-${next.id}`)?.focus();
    }
  }

  return (
    <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
      {/* Settings left sub-menu on desktop, horizontal tab strip on mobile */}
      <aside className="w-full md:w-[224px] shrink-0 border-b md:border-b-0 md:border-r border-[var(--border)] bg-[var(--surface)] px-3 py-2 md:px-3.5 md:py-6 flex flex-col gap-1">
        <div className="hidden md:block px-3 pb-2.5 text-[10.5px] font-semibold uppercase tracking-[0.1em] text-[var(--text-muted)]">
          {isId ? 'PENGATURAN' : 'SETTINGS'}
        </div>
        <div
          role="tablist"
          aria-label={t.settingsTabsAria}
          className="flex flex-row md:flex-col items-center md:items-stretch gap-1 overflow-x-auto no-scrollbar"
        >
          {tabs.map((item, idx) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                id={`${tabBaseId}-tab-${item.id}`}
                role="tab"
                type="button"
                aria-selected={active}
                aria-controls={`${tabBaseId}-panel`}
                tabIndex={active ? 0 : -1}
                onClick={() => {
                  setTab(item.id);
                  setSettingsError(null);
                }}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
                className={`min-h-[38px] px-3 rounded-[8px] border text-[13px] flex items-center gap-2.5 whitespace-nowrap cursor-pointer transition-colors ${
                  active
                    ? 'bg-[var(--accent)] border-transparent text-white font-semibold'
                    : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] font-medium'
                }`}
              >
                <Icon
                  className={`w-4 h-4 shrink-0 ${active ? 'text-white' : 'text-[var(--text-muted)]'}`}
                  strokeWidth={1.6}
                />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Right content area */}
      <main className="flex-1 overflow-y-auto px-4 sm:px-8 pt-6 pb-24 sm:py-8">
        <div className="mx-auto max-w-[960px] space-y-5 carmen-fade-in">
          <HostSandboxBanner freeSandbox={freeSandboxStatus} />

          {settingsError && <Alert tone="error">{settingsError}</Alert>}

          {settingsNotice && (
            <div
              role="status"
              data-testid="settings-vault-notice"
              className="flex items-start gap-2 rounded-[8px] border border-[var(--warning)]/40 bg-[var(--warning-soft)] px-3.5 py-2.5 text-[13px] text-[var(--warning-text)]"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.6} />
              <span>{settingsNotice}</span>
            </div>
          )}

          <div id={`${tabBaseId}-panel`} role="tabpanel" aria-labelledby={`${tabBaseId}-tab-${tab}`}>
            {tab === 'providers' && (
              <div className="space-y-5">
                {desktopSettings?.desktopMode && (
                  <div className="rounded-[12px] border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5 space-y-3">
                    <div>
                      <h2 className="text-[14px] font-semibold text-[var(--text)]">{t.desktopRunnerTitle}</h2>
                      <p className="text-[12.5px] text-[var(--text-muted)] mt-0.5">{t.desktopRunnerSubtitle}</p>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {(
                        [
                          ['smart', t.desktopPolicySmart],
                          ['ask-all', t.desktopPolicyAskAll],
                        ] as const
                      ).map(([policy, label]) => {
                        const selected = desktopSettings.commandPolicy === policy;
                        return (
                          <button
                            key={policy}
                            type="button"
                            disabled={savingDesktopPolicy}
                            aria-pressed={selected}
                            onClick={async () => {
                              if (selected) return;
                              setSettingsError(null);
                              setSavingDesktopPolicy(true);
                              try {
                                const updated = await api.updateDesktopSettings({ commandPolicy: policy });
                                setDesktopSettings(updated);
                              } catch (err) {
                                setSettingsError(err instanceof Error ? err.message : String(err));
                              } finally {
                                setSavingDesktopPolicy(false);
                              }
                            }}
                            className={`text-left px-3.5 py-2.5 rounded-[8px] border text-[12.5px] font-medium cursor-pointer transition-colors disabled:opacity-50 ${
                              selected
                                ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--text)]'
                                : 'border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text)]'
                            }`}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                <ProvidersTab
                  user={user}
                  keys={keys}
                  masterKeyConfigured={masterKeyConfigured}
                  decryptionWarning={decryptionWarning}
                  busyKeyId={busyKeyId}
                  onBusyKeyIdChange={setBusyKeyId}
                  onError={setSettingsError}
                  onRefreshKeysAndModels={onRefreshKeysAndModels}
                  onOpenBuiltInModal={(provider) => setModalSpec({ mode: 'builtin', provider })}
                  onOpenCustomModal={(presetId) => setModalSpec({ mode: 'custom', presetId })}
                  onOpenRotateModal={(keyRecord) => setModalSpec({ mode: 'rotate', editingKey: keyRecord })}
                  onRequestDeleteKey={(keyRecord) => {
                    setDeleteKeyError(null);
                    setDeleteKeyTarget(keyRecord);
                  }}
                />
              </div>
            )}

            {tab === 'models' && (
              <ModelsTab
                user={user}
                models={models}
                filteredModels={filteredModels}
                hiddenNonChatCount={hiddenNonChatCount}
                modelWarnings={modelWarnings}
                modelSearch={modelSearch}
                onModelSearchChange={setModelSearch}
                modelFilter={modelFilter}
                onModelFilterChange={setModelFilter}
                showAllCatalogModels={showAllCatalogModels}
                onShowAllCatalogModelsChange={setShowAllCatalogModels}
                onRefreshKeysAndModels={onRefreshKeysAndModels}
                onUpdateProfile={onUpdateProfile}
                onError={setSettingsError}
              />
            )}

            {tab === 'appearance' && (
              <AppearanceTab
                user={user}
                accentColor={accentColor}
                onSelectAccentColor={onSelectAccentColor}
                onUpdateProfile={onUpdateProfile}
                onError={setSettingsError}
              />
            )}

            {tab === 'account' && (
              <AccountTab
                user={user}
                deleteConfirm={deleteConfirm}
                onDeleteConfirmChange={setDeleteConfirm}
                deletePassword={deletePassword}
                onDeletePasswordChange={setDeletePassword}
                deletingAccount={deletingAccount}
                onRequestDeleteAccount={() => {
                  setDeleteAccountError(null);
                  setConfirmDeleteAccountOpen(true);
                }}
                onUpdateProfile={onUpdateProfile}
                onLoggedOutAll={onLoggedOutAll}
              />
            )}
          </div>
        </div>
      </main>

      <ProviderKeyModal
        spec={modalSpec}
        locale={user.locale}
        isAdmin={user.role === 'admin'}
        onClose={() => setModalSpec(null)}
        onSaved={(notice) => {
          setSettingsNotice(notice);
          setModalSpec(null);
        }}
        onRefreshKeysAndModels={onRefreshKeysAndModels}
      />

      {/* Delete Key Confirmation */}
      <ConfirmDialog
        open={Boolean(deleteKeyTarget)}
        locale={user.locale}
        title={t.confirmDeleteKeyTitle}
        description={t.confirmDeleteKeyBody.replace('{name}', deleteKeyTarget?.label || '')}
        confirmLabel={t.confirmDeleteKeyButton}
        danger
        busy={Boolean(deleteKeyTarget && busyKeyId === deleteKeyTarget.id)}
        error={deleteKeyError}
        onConfirm={() => void handleConfirmDeleteKey()}
        onClose={() => {
          setDeleteKeyError(null);
          setDeleteKeyTarget(null);
        }}
      />

      {/* Delete Account Final Confirmation */}
      <ConfirmDialog
        open={confirmDeleteAccountOpen}
        locale={user.locale}
        title={t.confirmDeleteAccountTitle}
        description={t.confirmDeleteAccountBody.replace('{email}', user.email)}
        confirmLabel={t.deleteAccountButton}
        danger
        busy={deletingAccount}
        error={deleteAccountError}
        onConfirm={() => void handleConfirmDeleteAccount()}
        onClose={() => {
          setDeleteAccountError(null);
          setConfirmDeleteAccountOpen(false);
        }}
      />
    </div>
  );
}
