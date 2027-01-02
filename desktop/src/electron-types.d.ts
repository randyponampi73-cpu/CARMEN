declare module 'electron' {
  export interface BrowserWindowConstructorOptions {
    width?: number;
    height?: number;
    minWidth?: number;
    minHeight?: number;
    backgroundColor?: string;
    title?: string;
    autoHideMenuBar?: boolean;
    show?: boolean;
    icon?: string;
    webPreferences?: {
      preload?: string;
      contextIsolation?: boolean;
      nodeIntegration?: boolean;
      sandbox?: boolean;
      webSecurity?: boolean;
    };
  }

  export interface OpenDialogOptions {
    properties?: Array<'openDirectory' | 'createDirectory' | 'openFile'>;
    title?: string;
  }

  export interface OpenDialogReturnValue {
    canceled: boolean;
    filePaths: string[];
  }

  export interface SafeStorage {
    isEncryptionAvailable(): boolean;
    encryptString(plainText: string): Buffer;
    decryptString(encrypted: Buffer): string;
  }

  export interface WebRequest {
    onBeforeSendHeaders(
      filter: { urls: string[] },
      listener: (
        details: { requestHeaders: Record<string, string> },
        callback: (res: { requestHeaders?: Record<string, string> }) => void
      ) => void
    ): void;
  }

  export interface ElectronSession {
    webRequest: WebRequest;
  }

  export interface WebContents {
    setWindowOpenHandler(
      handler: (details: { url: string }) => { action: 'allow' | 'deny' }
    ): void;
    on(event: string, listener: (...args: unknown[]) => void): void;
    readonly session: ElectronSession;
  }

  export class BrowserWindow {
    constructor(options?: BrowserWindowConstructorOptions);
    loadURL(url: string): Promise<void>;
    show(): void;
    focus(): void;
    isDestroyed(): boolean;
    once(event: string, listener: (...args: unknown[]) => void): this;
    on(event: string, listener: (...args: unknown[]) => void): this;
    readonly webContents: WebContents;
  }

  export interface App {
    getPath(name: 'userData' | 'home' | 'temp'): string;
    whenReady(): Promise<void>;
    on(event: string, listener: (...args: unknown[]) => void): this;
    quit(): void;
    exit(exitCode?: number): void;
    requestSingleInstanceLock(): boolean;
    isPackaged: boolean;
  }

  export interface IpcMainInvokeEvent {
    sender: unknown;
  }

  export interface IpcMain {
    handle(
      channel: string,
      listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown | Promise<unknown>
    ): void;
    removeHandler(channel: string): void;
  }

  export interface IpcRenderer {
    invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  }

  export interface ContextBridge {
    exposeInMainWorld(apiKey: string, api: unknown): void;
  }

  export interface Dialog {
    showOpenDialog(
      window: BrowserWindow,
      options: OpenDialogOptions
    ): Promise<OpenDialogReturnValue>;
    showOpenDialog(
      options: OpenDialogOptions
    ): Promise<OpenDialogReturnValue>;
    showErrorBox(title: string, content: string): void;
  }

  export interface Shell {
    openExternal(url: string): Promise<void>;
  }

  export const app: App;
  export const dialog: Dialog;
  export const ipcMain: IpcMain;
  export const ipcRenderer: IpcRenderer;
  export const contextBridge: ContextBridge;
  export const safeStorage: SafeStorage;
  export const shell: Shell;
}
