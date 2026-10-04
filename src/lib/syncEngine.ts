/**
 * Bidirectional Sync Engine between EntryJS GUI and AI Agent
 */
import { useEntryStore } from '../store/useEntryStore';
import type { EntryProject, EntryThread } from '../types/entry';

class SyncEngine {
  private static instance: SyncEngine;
  private isHooked = false;
  private syncDebounceTimer: any = null;
  private isInternalUpdating = false;

  public static getInstance(): SyncEngine {
    if (!SyncEngine.instance) {
      SyncEngine.instance = new SyncEngine();
    }
    return SyncEngine.instance;
  }

  /**
   * Hook EntryJS events and error listeners
   */
  public initListeners(): void {
    if (this.isHooked || typeof window === 'undefined') return;
    this.isHooked = true;

    // 1. Error interceptor
    window.addEventListener('error', (event) => {
      const msg = event.message || 'Unknown window error';
      // Only capture Entry-related or script errors
      if (
        msg.includes('Entry') ||
        msg.includes('block') ||
        event.filename?.includes('entry') ||
        event.filename?.includes('viventry')
      ) {
        useEntryStore.getState().addConsoleError({
          message: msg,
          source: `${event.filename}:${event.lineno}`,
        });
      }
    });

    window.addEventListener('unhandledrejection', (event) => {
      useEntryStore.getState().addConsoleError({
        message: `Unhandled Promise: ${event.reason?.message || event.reason}`,
      });
    });

    // 2. Poll for window.Entry ready to hook Entry-specific events
    this.attachEntryEvents();
  }

  public attachEntryEvents(): void {
    const checkEntry = setInterval(() => {
      const entry = (window as any).Entry;
      if (entry && entry.container && entry.stage) {
        clearInterval(checkEntry);
        this.bindEvents(entry);
      }
    }, 100);
  }

  private bindEvents(entry: any): void {
    // Workspace code changed
    if (entry.codeChangedEvent) {
      entry.codeChangedEvent.attach(this, () => {
        if (!this.isInternalUpdating) {
          this.scheduleSyncFromGUI();
        }
      });
    }

    // Workspace save/change
    entry.addEventListener('saveWorkspace', () => {
      if (!this.isInternalUpdating) {
        this.scheduleSyncFromGUI();
      }
    });

    entry.addEventListener('workspaceChange', () => {
      if (!this.isInternalUpdating) {
        this.scheduleSyncFromGUI();
      }
    });

    // Object selection
    entry.addEventListener('selectObject', (object: any) => {
      if (object && object.id) {
        useEntryStore.getState().setSelectedObjectId(object.id);
      }
    });

    // Run / Stop state tracking
    entry.addEventListener('run', () => {
      useEntryStore.getState().setIsRunning(true);
    });

    entry.addEventListener('stop', () => {
      useEntryStore.getState().setIsRunning(false);
    });

    // Hook Entry.toast if available to capture runtime warnings
    if (entry.toast && entry.toast.alert) {
      const originalToastAlert = entry.toast.alert.bind(entry.toast);
      entry.toast.alert = (title: string, message: string) => {
        useEntryStore.getState().addConsoleError({
          message: `[Entry Alert] ${title}: ${message}`,
        });
        return originalToastAlert(title, message);
      };
    }
  }

  /**
   * Schedule debounced extraction from GUI to Zustand store
   */
  public scheduleSyncFromGUI(delayMs = 250): void {
    if (this.syncDebounceTimer) {
      clearTimeout(this.syncDebounceTimer);
    }
    this.syncDebounceTimer = setTimeout(() => {
      this.syncFromGUI();
    }, delayMs);
  }

  /**
   * GUI -> AI: Extract latest AST from EntryJS
   */
  public syncFromGUI(): EntryProject | null {
    const entry = (window as any).Entry;
    if (!entry || !entry.exportProject) return null;

    try {
      const projectData = entry.exportProject();
      if (projectData && projectData.objects) {
        useEntryStore.getState().setCurrentProject(projectData as EntryProject);
        return projectData as EntryProject;
      }
    } catch (err: any) {
      console.warn('Failed to export Entry project:', err);
    }
    return null;
  }

  /**
   * AI -> GUI: Partial Script Patch
   * Efficiently replaces only the given object's script AST
   */
  public applyPartialScriptPatch(
    objectId: string,
    newScript: EntryThread[],
    _summary?: string
  ): { success: boolean; error?: string } {
    const entry = (window as any).Entry;
    if (!entry || !entry.container) {
      return { success: false, error: 'Entry engine is not ready.' };
    }

    try {
      this.isInternalUpdating = true;
      const object = entry.container.getObject(objectId);
      if (!object) {
        return {
          success: false,
          error: `오브젝트 ID '${objectId}'를 찾을 수 없습니다.`,
        };
      }

      // Was it running? If running, temporarily pause or re-run
      const wasRunning = entry.engine && !entry.engine.isState('stop');
      if (wasRunning) {
        entry.engine.toggleStop();
      }

      // Create new Entry.Code instance with new AST
      object.script = new entry.Code(newScript, object);

      // Refresh workspace board
      if (entry.playground) {
        if (entry.playground.object === object) {
          entry.playground.injectCode();
        } else {
          entry.container.selectObject(objectId, true);
        }
      }

      // Notify Entry events
      if (entry.codeChangedEvent) {
        entry.codeChangedEvent.notify();
      }
      if (entry.creationChangedEvent) {
        entry.creationChangedEvent.notify();
      }

      // If it was running, re-start
      if (wasRunning && entry.engine) {
        entry.engine.toggleRun();
      }

      // Sync state back to store
      this.syncFromGUI();
      return { success: true };
    } catch (err: any) {
      const msg = `Partial patch error: ${err.message || err}`;
      console.error(msg, err);
      useEntryStore.getState().addConsoleError({ message: msg, objectId });
      return { success: false, error: msg };
    } finally {
      this.isInternalUpdating = false;
    }
  }

  /**
   * AI -> GUI: Full Project AST Load
   */
  public applyFullProject(project: Partial<EntryProject>): { success: boolean; error?: string } {
    const entry = (window as any).Entry;
    if (!entry || !entry.loadProject) {
      return { success: false, error: 'Entry engine is not ready.' };
    }

    try {
      this.isInternalUpdating = true;
      if (entry.clearProject) {
        entry.clearProject();
      }

      entry.loadProject(project);

      // Sync state
      this.syncFromGUI();
      return { success: true };
    } catch (err: any) {
      const msg = `Full project load error: ${err.message || err}`;
      console.error(msg, err);
      useEntryStore.getState().addConsoleError({ message: msg });
      return { success: false, error: msg };
    } finally {
      this.isInternalUpdating = false;
    }
  }

  /**
   * Helper to add a variable
   */
  public addVariable(name: string, value: any = 0, variableType: 'variable' | 'timer' = 'variable'): boolean {
    const entry = (window as any).Entry;
    if (!entry || !entry.variableContainer) return false;

    try {
      const id = entry.generateHash ? entry.generateHash() : Math.random().toString(36).substring(2, 6);
      const newVar = {
        id,
        name,
        value: String(value),
        variableType,
        visible: true,
        x: 100,
        y: -100,
      };
      entry.variableContainer.addVariable(newVar);
      this.syncFromGUI();
      return true;
    } catch (err) {
      console.warn('Failed to add variable:', err);
      return false;
    }
  }
}

export const syncEngine = SyncEngine.getInstance();
