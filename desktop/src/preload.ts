import { contextBridge, ipcRenderer } from 'electron';

const DESKTOP_IPC_CHANNELS = {
  openFolderDialog: 'carmen:open-folder-dialog',
  secretStatus: 'carmen:secret-status',
  saveSecret: 'carmen:save-secret',
  loadSecret: 'carmen:load-secret',
  deleteSecret: 'carmen:delete-secret',
} as const;

contextBridge.exposeInMainWorld('carmenDesktop', {
  isDesktop: true,
  platform: process.platform,
  openFolderDialog: (): Promise<string | null> =>
    ipcRenderer.invoke(DESKTOP_IPC_CHANNELS.openFolderDialog) as Promise<string | null>,
  getSecretStatus: (): Promise<{ available: boolean }> =>
    ipcRenderer.invoke(DESKTOP_IPC_CHANNELS.secretStatus) as Promise<{ available: boolean }>,
  saveSecret: (key: string, value: string): Promise<{ ok: boolean; encrypted: boolean }> =>
    ipcRenderer.invoke(DESKTOP_IPC_CHANNELS.saveSecret, key, value) as Promise<{ ok: boolean; encrypted: boolean }>,
  loadSecret: (key: string): Promise<string | null> =>
    ipcRenderer.invoke(DESKTOP_IPC_CHANNELS.loadSecret, key) as Promise<string | null>,
  deleteSecret: (key: string): Promise<boolean> =>
    ipcRenderer.invoke(DESKTOP_IPC_CHANNELS.deleteSecret, key) as Promise<boolean>,
});
