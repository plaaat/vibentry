import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { startStaticServer, type StaticServerHandle } from './staticServer';

const WINDOW_TITLE = 'Vibentry - 초등 엔트리 AI 바이브코딩';

let mainWindow: BrowserWindow | null = null;
let staticServer: StaticServerHandle | null = null;
let stopServerPromise: Promise<void> | null = null;
let downloadHandlerRegistered = false;
let ipcHandlersRegistered = false;
let isQuitting = false;
let isProjectDirty = false;
let isForceClosing = false;
let isHandlingClosePrompt = false;

function resolveDistDir(): string {
  const candidates = [
    path.join(app.getAppPath(), 'dist'),
    path.join(process.resourcesPath, 'dist'),
    path.resolve(__dirname, '../dist'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'index.html'))) {
      return candidate;
    }
  }
  throw new Error(
    `웹 빌드(dist/index.html)를 찾을 수 없습니다.\n확인 경로:\n${candidates.join('\n')}`
  );
}

function resolveIconPath(): string | undefined {
  const iconFile = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
  const candidates = [
    path.join(app.getAppPath(), 'build', iconFile),
    path.join(process.resourcesPath, iconFile),
    path.join(process.resourcesPath, 'build', iconFile),
    path.resolve(__dirname, '../build', iconFile),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate));
}

function stopStaticServer(): Promise<void> {
  if (!staticServer) {
    return Promise.resolve();
  }
  if (!stopServerPromise) {
    const handle = staticServer;
    stopServerPromise = handle.close().finally(() => {
      if (staticServer === handle) {
        staticServer = null;
      }
      stopServerPromise = null;
    });
  }
  return stopServerPromise;
}

function registerDownloadHandler(): void {
  if (downloadHandlerRegistered) {
    return;
  }
  downloadHandlerRegistered = true;

  session.defaultSession.on('will-download', (_event, item) => {
    const rawFilename = item.getFilename() || 'vibentry_project.ent';
    const downloadsDir = app.getPath('downloads');
    const isEnt = rawFilename.toLowerCase().endsWith('.ent');

    item.setSaveDialogOptions({
      title: '엔트리 프로젝트 파일 저장',
      defaultPath: path.join(downloadsDir, rawFilename),
      filters: isEnt
        ? [
            { name: '엔트리 프로젝트 (*.ent)', extensions: ['ent'] },
            { name: '모든 파일 (*.*)', extensions: ['*'] },
          ]
        : [{ name: '모든 파일 (*.*)', extensions: ['*'] }],
    });
  });
}

function registerIpcHandlers(): void {
  if (ipcHandlersRegistered) {
    return;
  }
  ipcHandlersRegistered = true;

  ipcMain.on('vibentry:set-dirty', (_event, dirty: boolean) => {
    isProjectDirty = Boolean(dirty);
  });

  ipcMain.handle(
    'vibentry:save-ent-file',
    async (_event, bytes: Uint8Array, defaultFilename: string) => {
      const targetWin = BrowserWindow.getFocusedWindow() || mainWindow;
      const safeName = (defaultFilename || 'vibentry_project.ent').replace(/[<>:"/\\|?*]/g, '_');
      const dialogOptions: Electron.SaveDialogOptions = {
        title: '엔트리 프로젝트 파일 저장',
        defaultPath: path.join(app.getPath('downloads'), safeName),
        filters: [
          { name: '엔트리 프로젝트 (*.ent)', extensions: ['ent'] },
          { name: '모든 파일 (*.*)', extensions: ['*'] },
        ],
      };

      const saveResult = targetWin
        ? await dialog.showSaveDialog(targetWin, dialogOptions)
        : await dialog.showSaveDialog(dialogOptions);

      if (saveResult.canceled || !saveResult.filePath) {
        return { saved: false, canceled: true };
      }

      const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      await fs.promises.writeFile(saveResult.filePath, buf);
      return { saved: true, canceled: false, filePath: saveResult.filePath };
    }
  );

  ipcMain.handle('vibentry:open-ent-file', async () => {
    const targetWin = BrowserWindow.getFocusedWindow() || mainWindow;
    const dialogOptions: Electron.OpenDialogOptions = {
      title: '엔트리 프로젝트 파일 열기',
      properties: ['openFile'],
      filters: [
        { name: '엔트리 프로젝트 (*.ent)', extensions: ['ent'] },
        { name: '모든 파일 (*.*)', extensions: ['*'] },
      ],
    };

    const openResult = targetWin
      ? await dialog.showOpenDialog(targetWin, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);

    if (openResult.canceled || openResult.filePaths.length === 0) {
      return { canceled: true };
    }

    const filePath = openResult.filePaths[0];
    const buf = await fs.promises.readFile(filePath);
    return {
      canceled: false,
      name: path.basename(filePath),
      bytes: new Uint8Array(buf),
    };
  });
}

function requestExportFromRenderer(
  win: BrowserWindow
): Promise<{ saved: boolean; canceled: boolean }> {
  return new Promise((resolve) => {
    if (win.isDestroyed()) {
      resolve({ saved: false, canceled: true });
      return;
    }

    let settled = false;
    const finish = (res: { saved: boolean; canceled: boolean }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ipcMain.removeListener('vibentry:export-for-quit-result', onResult);
      win.removeListener('closed', onClosed);
      resolve(res);
    };

    const onResult = (_event: Electron.IpcMainEvent, payload?: { saved?: boolean; canceled?: boolean }) => {
      finish({
        saved: Boolean(payload?.saved),
        canceled: Boolean(payload?.canceled),
      });
    };

    const onClosed = () => {
      finish({ saved: false, canceled: true });
    };

    const timer = setTimeout(() => {
      finish({ saved: false, canceled: true });
    }, 120_000);

    ipcMain.on('vibentry:export-for-quit-result', onResult);
    win.once('closed', onClosed);
    win.webContents.send('vibentry:request-export-for-quit');
  });
}

async function handleDirtyWindowClose(win: BrowserWindow): Promise<void> {
  try {
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      buttons: ['저장 후 종료', '저장하지 않고 종료', '취소'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
      title: 'Vibentry 종료 확인',
      message: '저장하지 않은 변경 사항이 있습니다.',
      detail: '프로그램을 종료하기 전에 현재 프로젝트를 .ent 파일로 저장할까요?',
    });

    if (response === 0) {
      const exportRes = await requestExportFromRenderer(win);
      if (exportRes.saved) {
        isProjectDirty = false;
        isForceClosing = true;
        if (!win.isDestroyed()) {
          win.close();
        }
        return;
      }
      isQuitting = false;
      isHandlingClosePrompt = false;
      return;
    }

    if (response === 1) {
      isForceClosing = true;
      if (!win.isDestroyed()) {
        win.close();
      }
      return;
    }

    isQuitting = false;
    isHandlingClosePrompt = false;
  } catch {
    isQuitting = false;
    isHandlingClosePrompt = false;
  }
}

function openExternalUrlIfHttp(targetUrl: string): void {
  try {
    const parsed = new URL(targetUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      void shell.openExternal(targetUrl);
    }
  } catch {
    // Ignore malformed URLs
  }
}

function isAllowedInAppUrl(targetUrl: string, appOrigin: string): boolean {
  if (targetUrl.startsWith('blob:') || targetUrl === 'about:blank') {
    return true;
  }
  try {
    return new URL(targetUrl).origin === appOrigin;
  } catch {
    return false;
  }
}

async function createMainWindow(): Promise<void> {
  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  let targetUrl: string;

  if (devServerUrl) {
    targetUrl = devServerUrl;
  } else {
    const distDir = resolveDistDir();
    staticServer = await startStaticServer(distDir);
    targetUrl = staticServer.url;
  }

  const appOrigin = new URL(targetUrl).origin;
  const iconPath = resolveIconPath();

  Menu.setApplicationMenu(null);
  registerDownloadHandler();
  registerIpcHandlers();

  isProjectDirty = false;
  isForceClosing = false;
  isHandlingClosePrompt = false;

  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    title: WINDOW_TITLE,
    autoHideMenuBar: true,
    show: false,
    backgroundColor: '#f4f4f5',
    ...(iconPath ? { icon: iconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow = win;
  win.setMenuBarVisibility(false);

  // Keep consistent Korean desktop window title
  win.on('page-title-updated', (event) => {
    event.preventDefault();
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  // Never allow EntryJS's internal onbeforeunload string to block native close dialogs
  win.webContents.on('will-prevent-unload', (event) => {
    event.preventDefault();
  });

  win.on('close', (event) => {
    if (!isProjectDirty || isForceClosing || process.env.VIBENTRY_SKIP_EXIT_PROMPT === '1') {
      return;
    }
    event.preventDefault();
    if (isHandlingClosePrompt) {
      return;
    }
    isHandlingClosePrompt = true;
    void handleDirtyWindowClose(win);
  });

  // Allow opening DevTools solely via Ctrl+Shift+I (or Cmd+Option+I on macOS)
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const isCtrlShiftI =
      (input.control || input.meta) && input.shift && input.key.toLowerCase() === 'i';
    const isMacOptCmdI =
      process.platform === 'darwin' && input.meta && input.alt && input.key.toLowerCase() === 'i';

    if (isCtrlShiftI || isMacOptCmdI) {
      event.preventDefault();
      if (win.webContents.isDevToolsOpened()) {
        win.webContents.closeDevTools();
      } else {
        win.webContents.openDevTools({ mode: 'detach' });
      }
    }
  });

  // Open external URLs in default OS browser instead of spawning Electron popups
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternalUrlIfHttp(url);
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedInAppUrl(url, appOrigin)) {
      event.preventDefault();
      openExternalUrlIfHttp(url);
    }
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  await win.loadURL(targetUrl);
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      await createMainWindow();
    } catch (err) {
      console.error('Failed to launch Vibentry Electron window:', err);
      await stopStaticServer();
      app.quit();
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        void createMainWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    void stopStaticServer().finally(() => {
      if (process.platform !== 'darwin') {
        app.quit();
      }
    });
  });

  app.on('before-quit', (event) => {
    if (
      !isForceClosing &&
      isProjectDirty &&
      process.env.VIBENTRY_SKIP_EXIT_PROMPT !== '1' &&
      mainWindow &&
      !mainWindow.isDestroyed()
    ) {
      event.preventDefault();
      mainWindow.close();
      return;
    }
    if (staticServer && !isQuitting) {
      event.preventDefault();
      isQuitting = true;
      void stopStaticServer().finally(() => {
        app.quit();
      });
    }
  });
}
