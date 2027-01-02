import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell, type OpenDialogOptions } from 'electron';
import { buildDesktopConfig, pickFreeLoopbackPort } from './config.js';
import { EmbeddedPostgresManager } from './embeddedPostgres.js';
import { buildSecureBrowserWindowOptions, registerDesktopIpcHandlers } from './ipcHandlers.js';
import { DesktopLifecycleManager } from './lifecycle.js';
import { DesktopSecretStore } from './secretStore.js';

let mainWindow: BrowserWindow | null = null;
let lifecycle: DesktopLifecycleManager | null = null;
let unregisterIpc: (() => void) | null = null;
let quitting = false;

const hasLock = app.requestSingleInstanceLock();
if (!hasLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

async function createDesktopApp(): Promise<void> {
  const userDataDir = app.getPath('userData');
  const resourcesPath = app.isPackaged
    ? (process as NodeJS.Process & { resourcesPath: string }).resourcesPath
    : null;
  const appRootDir = app.isPackaged && resourcesPath
    ? path.join(resourcesPath, 'app')
    : path.resolve(__dirname, '..', '..');

  const secretStore = new DesktopSecretStore(userDataDir, safeStorage);
  const encryptionSecret = secretStore.getOrCreateSecret('carmen_encryption_secret', 32);
  const sessionSecret = secretStore.getOrCreateSecret('carmen_session_secret', 32);
  const dbPassword = secretStore.getOrCreateSecret('carmen_pg_desktop_password', 24);

  const port = await pickFreeLoopbackPort();
  const pgPort = await pickFreeLoopbackPort();
  const cfg = buildDesktopConfig({
    userDataDir,
    appRootDir,
    isPackaged: app.isPackaged,
    resourcesPath,
    port,
    pgPort,
    encryptionSecret,
    sessionSecret,
  });

  const pgManager = new EmbeddedPostgresManager({
    pgDataDir: cfg.pgDataDir,
    port: cfg.pgPort,
    externalDatabaseUrl: cfg.externalDatabaseUrl,
    password: dbPassword,
  });

  lifecycle = new DesktopLifecycleManager(cfg, pgManager);
  const { appUrl } = await lifecycle.start();

  unregisterIpc = registerDesktopIpcHandlers({
    ipcMain,
    openDialog: () => {
      const options: OpenDialogOptions = {
        title: 'Pilih Folder Proyek Lokal',
        properties: ['openDirectory'],
      };
      if (mainWindow && !mainWindow.isDestroyed()) {
        return dialog.showOpenDialog(mainWindow, options);
      }
      return dialog.showOpenDialog(options);
    },
    secretStore,
  });

  const preloadPath = path.join(__dirname, 'preload.js');
  const iconPath = path.resolve(__dirname, '..', 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
  mainWindow = new BrowserWindow(buildSecureBrowserWindowOptions(preloadPath, iconPath));

  // Inject per-session desktop bootstrap token only on requests targeting our loopback backend
  mainWindow.webContents.session.webRequest.onBeforeSendHeaders(
    { urls: [`${appUrl}/*`] },
    (details, callback) => {
      const headers = { ...details.requestHeaders, 'X-Carmen-Desktop-Token': cfg.desktopAuthToken };
      callback({ requestHeaders: headers });
    }
  );

  // Deny external popups in Electron window and open http/https safely in OS browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !url.startsWith(appUrl)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  await mainWindow.loadURL(appUrl);
}

app.whenReady().then(() => {
  void createDesktopApp().catch(async (err) => {
    const message = err instanceof Error ? err.message : String(err);
    dialog.showErrorBox('Carmen gagal dimulai', message);
    if (lifecycle) await lifecycle.stop().catch(() => {});
    app.exit(1);
  });
});

app.on('before-quit', (event: unknown) => {
  if (quitting) return;
  quitting = true;
  if (unregisterIpc) {
    unregisterIpc();
    unregisterIpc = null;
  }
  if (lifecycle) {
    (event as { preventDefault: () => void }).preventDefault();
    const activeLifecycle = lifecycle;
    const watchdog = setTimeout(() => {
      activeLifecycle.forceCleanupSync();
      app.exit(0);
    }, 6_000);
    void activeLifecycle.stop().finally(() => {
      clearTimeout(watchdog);
      activeLifecycle.forceCleanupSync();
      app.exit(0);
    });
  }
});

app.on('will-quit', () => {
  lifecycle?.forceCleanupSync();
});

process.once('SIGTERM', () => {
  lifecycle?.forceCleanupSync();
  app.exit(0);
});
process.once('SIGINT', () => {
  lifecycle?.forceCleanupSync();
  app.exit(0);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
