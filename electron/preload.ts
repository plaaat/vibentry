import { contextBridge, ipcRenderer } from 'electron';

export interface SaveEntFileResult {
  saved: boolean;
  canceled: boolean;
  filePath?: string;
}

export interface OpenEntFileResult {
  canceled: boolean;
  name?: string;
  bytes?: Uint8Array;
}

export interface ExportForQuitResult {
  saved: boolean;
  canceled: boolean;
}

export interface VibentryDesktopBridge {
  isElectron: true;
  platform: NodeJS.Platform;
  versions: {
    electron: string;
    chrome: string;
    node: string;
  };
  setDirtyState: (dirty: boolean) => void;
  saveEntFile: (bytes: Uint8Array, defaultFilename: string) => Promise<SaveEntFileResult>;
  openEntFile: () => Promise<OpenEntFileResult>;
  onRequestExportForQuit: (handler: () => Promise<ExportForQuitResult>) => () => void;
}

const desktopBridge: VibentryDesktopBridge = {
  isElectron: true,
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
  setDirtyState: (dirty: boolean) => {
    ipcRenderer.send('vibentry:set-dirty', Boolean(dirty));
  },
  saveEntFile: (bytes: Uint8Array, defaultFilename: string) => {
    return ipcRenderer.invoke('vibentry:save-ent-file', bytes, defaultFilename);
  },
  openEntFile: () => {
    return ipcRenderer.invoke('vibentry:open-ent-file');
  },
  onRequestExportForQuit: (handler: () => Promise<ExportForQuitResult>) => {
    const listener = () => {
      Promise.resolve()
        .then(() => handler())
        .then(
          (result) => {
            ipcRenderer.send('vibentry:export-for-quit-result', {
              saved: Boolean(result?.saved),
              canceled: Boolean(result?.canceled),
            });
          },
          () => {
            ipcRenderer.send('vibentry:export-for-quit-result', {
              saved: false,
              canceled: true,
            });
          }
        );
    };
    ipcRenderer.on('vibentry:request-export-for-quit', listener);
    return () => {
      ipcRenderer.removeListener('vibentry:request-export-for-quit', listener);
    };
  },
};

contextBridge.exposeInMainWorld('vibentryDesktop', desktopBridge);
