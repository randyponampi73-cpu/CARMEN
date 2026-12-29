import fs from 'node:fs';
import path from 'node:path';
import type { BrowserWindowConstructorOptions, IpcMain, OpenDialogReturnValue } from 'electron';
import type { DesktopSecretStore } from './secretStore.js';

export const DESKTOP_IPC_CHANNELS = {
  openFolderDialog: 'carmen:open-folder-dialog',
  secretStatus: 'carmen:secret-status',
  saveSecret: 'carmen:save-secret',
  loadSecret: 'carmen:load-secret',
  deleteSecret: 'carmen:delete-secret',
} as const;

export function buildSecureBrowserWindowOptions(preloadPath: string, iconPath?: string): BrowserWindowConstructorOptions {
  return {
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#0d0e11',
    title: 'CARMEN Desktop',
    autoHideMenuBar: true,
    show: false,
    ...(iconPath && fs.existsSync(iconPath) ? { icon: iconPath } : {}),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  };
}

export function validatePickedFolderPath(rawPath: string | null | undefined): string | null {
  if (!rawPath || typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim();
  if (!trimmed || !path.isAbsolute(trimmed)) return null;
  let resolved: string;
  try {
    const st = fs.statSync(trimmed);
    if (!st.isDirectory()) return null;
    resolved = fs.realpathSync(trimmed);
  } catch {
    return null;
  }
  const parsedRoot = path.parse(resolved).root;
  const lower = resolved.toLowerCase().replace(/\\/g, '/');
  if (
    resolved === parsedRoot ||
    /^\/(?:(?:private\/)?(?:etc|var\/run)|proc|sys|dev|boot|sbin|bin|usr|lib|lib64|root|system)(?:\/|$)/.test(lower) ||
    /^[a-z]:\/(?:windows|program files|program files \(x86\)|programdata)(?:\/|$)/.test(lower)
  ) {
    return null;
  }
  return resolved;
}

export function registerDesktopIpcHandlers(params: {
  ipcMain: Pick<IpcMain, 'handle' | 'removeHandler'>;
  openDialog: () => Promise<OpenDialogReturnValue>;
  secretStore: DesktopSecretStore;
}): () => void {
  const { ipcMain, openDialog, secretStore } = params;

  ipcMain.handle(DESKTOP_IPC_CHANNELS.openFolderDialog, async () => {
    const result = await openDialog();
    if (result.canceled || !Array.isArray(result.filePaths) || result.filePaths.length === 0) {
      return null;
    }
    return validatePickedFolderPath(result.filePaths[0]);
  });

  ipcMain.handle(DESKTOP_IPC_CHANNELS.secretStatus, async () => {
    return { available: secretStore.isOsEncryptionAvailable() };
  });

  ipcMain.handle(DESKTOP_IPC_CHANNELS.saveSecret, async (_evt, key: unknown, value: unknown) => {
    if (typeof key !== 'string' || typeof value !== 'string') {
      throw new Error('Argumen saveSecret tidak valid.');
    }
    return secretStore.saveSecret(key, value);
  });

  ipcMain.handle(DESKTOP_IPC_CHANNELS.loadSecret, async (_evt, key: unknown) => {
    if (typeof key !== 'string') {
      throw new Error('Argumen loadSecret tidak valid.');
    }
    return secretStore.loadSecret(key);
  });

  ipcMain.handle(DESKTOP_IPC_CHANNELS.deleteSecret, async (_evt, key: unknown) => {
    if (typeof key !== 'string') {
      throw new Error('Argumen deleteSecret tidak valid.');
    }
    return secretStore.deleteSecret(key);
  });

  return () => {
    for (const channel of Object.values(DESKTOP_IPC_CHANNELS)) {
      ipcMain.removeHandler(channel);
    }
  };
}
