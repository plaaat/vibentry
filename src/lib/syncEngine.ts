/**
 * Bidirectional Sync Engine between EntryJS GUI and AI Agent
 */
import { useEntryStore } from '../store/useEntryStore';
import type {
  AIPatchAction,
  EntryPicture,
  EntryProject,
  EntryScene,
  EntryThread,
  NewObjectSpec,
} from '../types/entry';
import {
  findOfficialSpriteByName,
  findOfficialSpriteById,
  loadOfficialSpriteCatalog,
  convertOfficialSpriteToPictures,
} from './entryOfficialCatalog';
import {
  compilePythonDslToEntryAST,
  layoutThreadsAlgorithmically,
  type TranslationContext,
} from './pythonToEntryTranslator';
import { validateAndNormalizeAST } from './astValidator';

class SyncEngine {
  private static instance: SyncEngine;
  private isHooked = false;
  private syncDebounceTimer: any = null;
  private isInternalUpdating = false;
  private sceneAliasMap = new Map<string, string>();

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
    (window as any).__viventrySyncEngine = this;

    // Pre-warm official sprites catalog in background
    loadOfficialSpriteCatalog().catch(() => {});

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

    // Scene selection
    if (entry.addEventListener) {
      entry.addEventListener('selectScene', (scene: any) => {
        if (scene && scene.id) {
          useEntryStore.getState().setSelectedSceneId(scene.id);
        }
      });
    }

    // Run / Stop state tracking
    entry.addEventListener('run', () => {
      useEntryStore.getState().setIsRunning(true);
    });

    entry.addEventListener('stop', () => {
      useEntryStore.getState().setIsRunning(false);
    });

    // Object addition / sprite manager hooks
    entry.addEventListener('openSpriteManager', () => {
      useEntryStore.getState().setObjectLibraryOpen(true);
    });
    entry.addEventListener('openPictureManager', () => {
      useEntryStore.getState().setObjectLibraryOpen(true);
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
      this.syncFromEntry();
    }, delayMs);
  }

  /**
   * GUI -> AI: Extract latest AST, scenes, and objects from EntryJS
   */
  public syncFromEntry(): EntryProject | null {
    const entry = (window as any).Entry;
    if (!entry || !entry.exportProject) return null;

    try {
      const projectData = entry.exportProject();
      if (projectData && projectData.objects) {
        const store = useEntryStore.getState();
        store.setCurrentProject(projectData as EntryProject);

        // Sync scenes and selectedSceneId
        const scenes = this.getScenes();
        store.setScenes(scenes);
        const currentSceneId = this.getCurrentSceneId();
        store.setSelectedSceneId(currentSceneId);

        // Sync objects
        if (Array.isArray(projectData.objects)) {
          store.setObjects(projectData.objects);
        }

        return projectData as EntryProject;
      }
    } catch (err: any) {
      console.warn('Failed to export Entry project:', err);
    }
    return null;
  }

  /**
   * Backward compatibility alias for syncFromEntry
   */
  public syncFromGUI(): EntryProject | null {
    return this.syncFromEntry();
  }

  /**
   * Get current scenes list from Entry.scene or project
   */
  public getScenes(): EntryScene[] {
    const entry = (window as any).Entry;
    if (entry?.scene?.scenes_ && Array.isArray(entry.scene.scenes_)) {
      return entry.scene.scenes_.map((s: any) => ({
        id: String(s.id),
        name: String(s.name || `장면 ${s.id}`),
      }));
    }
    const currentProj = useEntryStore.getState().currentProject;
    if (currentProj?.scenes && Array.isArray(currentProj.scenes)) {
      return currentProj.scenes;
    }
    return useEntryStore.getState().scenes || [];
  }

  /**
   * Get currently active scene ID
   */
  public getCurrentSceneId(): string | null {
    const entry = (window as any).Entry;
    if (entry?.scene?.selectedScene?.id) {
      return String(entry.scene.selectedScene.id);
    }
    return useEntryStore.getState().selectedSceneId;
  }

  /**
   * Resolve a scene reference (ID, Name, Alias, or 1-based ordinal like 'scene_2' / '장면 2' / '2단계')
   * to the live EntryJS scene object in `Entry.scene.scenes_`.
   */
  public resolveSceneObject(sceneIdOrName?: string | null): any | null {
    const entry = (window as any).Entry;
    const scenes: any[] = entry?.scene?.scenes_;
    if (!Array.isArray(scenes) || scenes.length === 0) return null;
    if (!sceneIdOrName || !String(sceneIdOrName).trim()) return null;

    const query = String(sceneIdOrName).trim();
    const mappedId = this.sceneAliasMap.get(query);

    // 1. Direct ID, Alias ID, or exact Name match
    const direct = scenes.find(
      (s: any) =>
        s.id === query ||
        (mappedId && s.id === mappedId) ||
        s.name === query ||
        String(s.name).trim() === query
    );
    if (direct) return direct;

    // 2. Ordinal pattern match (e.g. "scene_1", "scene1", "장면 2", "2단계", "스테이지 3")
    const numMatch = query.match(/(?:^scene[_-\s]*|^장면\s*|^스테이지\s*|^stage[_-\s]*|^)(\d+)(?:단계|장면)?$/i);
    if (numMatch) {
      const idx = parseInt(numMatch[1], 10) - 1;
      if (idx >= 0 && idx < scenes.length) {
        return scenes[idx];
      }
    }

    return null;
  }

  /**
   * Add a new Scene (장면) to EntryJS (idempotent & preserves existing Scene 1 when AI lists all scenes)
   */
  public addScene(
    name?: string,
    id?: string,
    options?: { isFirstInBatch?: boolean; batchSize?: number; preserveSelection?: boolean }
  ): EntryScene | null {
    const entry = (window as any).Entry;
    if (!entry || !entry.scene) {
      console.warn('[SyncEngine] Entry.scene is not available.');
      return null;
    }

    try {
      const currentScenes: any[] = entry.scene.scenes_ || [];
      const previousSelectedScene = entry.scene.selectedScene;
      const trimmedName = name?.trim();

      // 1. Check if scene with same ID or Name already exists
      const existing = currentScenes.find(
        (s: any) => (id && s.id === id) || (trimmedName && s.name === trimmedName)
      );
      if (existing) {
        if (trimmedName && existing.name !== trimmedName) {
          existing.name = trimmedName;
          if (typeof entry.scene.updateView === 'function') {
            entry.scene.updateView();
          }
        }
        if (id) this.sceneAliasMap.set(id, existing.id);
        if (trimmedName) this.sceneAliasMap.set(trimmedName, existing.id);
        this.syncFromEntry();
        return { id: existing.id, name: existing.name };
      }

      // 2. If AI includes Scene 1 in a multi-scene batch (e.g. [{id:'scene_1', name:'시작'}, {id:'scene_2', name:'게임'}, {id:'scene_3', name:'결과'}])
      // and the project currently has only the default initial scene ('장면 1'), reuse the initial scene as Scene 1 so indices don't shift!
      const isScene1Alias =
        options?.isFirstInBatch &&
        (options?.batchSize ?? 0) >= 2 &&
        currentScenes.length === 1 &&
        currentScenes[0].name === '장면 1';

      if (isScene1Alias) {
        const firstScene = currentScenes[0];
        if (trimmedName) {
          firstScene.name = trimmedName;
        }
        if (id) this.sceneAliasMap.set(id, firstScene.id);
        if (trimmedName) this.sceneAliasMap.set(trimmedName, firstScene.id);
        if (typeof entry.scene.updateView === 'function') {
          entry.scene.updateView();
        }
        this.syncFromEntry();
        return { id: firstScene.id, name: firstScene.name };
      }

      const sceneId =
        id ||
        (entry.generateHash ? entry.generateHash() : Math.random().toString(36).substring(2, 6));
      const sceneName = trimmedName || `장면 ${currentScenes.length + 1}`;

      const sceneData = {
        id: sceneId,
        name: sceneName,
      };

      let newScene: any = null;
      if (typeof entry.scene.addScene === 'function') {
        newScene = entry.scene.addScene(sceneData);
      } else if (typeof entry.do === 'function') {
        entry.do('sceneAdd', sceneId);
        newScene = (entry.scene.scenes_ || []).find((s: any) => s.id === sceneId);
      }

      if (newScene && name) {
        newScene.name = sceneName;
      }

      if (id && newScene?.id) {
        this.sceneAliasMap.set(id, newScene.id);
      }
      if (sceneName && newScene?.id) {
        this.sceneAliasMap.set(sceneName, newScene.id);
      }

      // If preserveSelection is requested, restore the previously selected scene instead of leaving focus on the newly added scene
      if (
        options?.preserveSelection &&
        previousSelectedScene &&
        typeof entry.scene.selectScene === 'function'
      ) {
        entry.scene.selectScene(previousSelectedScene);
      }

      if (typeof entry.scene.updateView === 'function') {
        entry.scene.updateView();
      }

      this.syncFromEntry();
      return { id: newScene?.id || sceneId, name: sceneName };
    } catch (err) {
      console.error('[SyncEngine] Failed to add scene:', err);
      return null;
    }
  }

  /**
   * Select a scene by its ID or Name
   */
  public selectScene(sceneIdOrName: string): boolean {
    const entry = (window as any).Entry;
    if (!entry || !entry.scene || !Array.isArray(entry.scene.scenes_)) {
      return false;
    }

    try {
      const scene = this.resolveSceneObject(sceneIdOrName);
      if (!scene) {
        console.warn(`[SyncEngine] Scene '${sceneIdOrName}' not found.`);
        return false;
      }

      if (typeof entry.scene.selectScene === 'function') {
        entry.scene.selectScene(scene);
      }

      this.syncFromEntry();
      return true;
    } catch (err) {
      console.error('[SyncEngine] Failed to select scene:', err);
      return false;
    }
  }

  /**
   * Remove a scene by its ID or Name (requires at least 2 scenes)
   */
  public removeScene(sceneIdOrName: string): boolean {
    const entry = (window as any).Entry;
    if (!entry || !entry.scene || !Array.isArray(entry.scene.scenes_)) {
      return false;
    }

    try {
      if (entry.scene.scenes_.length <= 1) {
        console.warn('[SyncEngine] Cannot remove the only remaining scene.');
        return false;
      }

      const scene = entry.scene.scenes_.find(
        (s: any) => s.id === sceneIdOrName || s.name === sceneIdOrName
      );
      if (!scene) {
        console.warn(`[SyncEngine] Scene '${sceneIdOrName}' not found to remove.`);
        return false;
      }

      if (typeof entry.scene.removeScene === 'function') {
        entry.scene.removeScene(scene);
      }

      this.syncFromEntry();
      return true;
    } catch (err) {
      console.error('[SyncEngine] Failed to remove scene:', err);
      return false;
    }
  }

  /**
   * Remove an object/sprite from EntryJS workspace
   */
  public removeObject(idOrName: string): boolean {
    const entry = (window as any).Entry;
    if (!entry || !entry.container) return false;

    try {
      this.isInternalUpdating = true;
      const allObjects = entry.container.objects_ || entry.container.getAllObjects?.() || [];
      const target = allObjects.find((o: any) => o.id === idOrName || o.name === idOrName);

      if (!target) {
        console.warn(`[SyncEngine] Object '${idOrName}' not found to remove.`);
        return false;
      }

      const targetId = target.id;

      if (entry.Utils && typeof entry.Utils.forceStopSounds === 'function') {
        entry.Utils.forceStopSounds();
      }

      if (typeof entry.container.removeObject === 'function') {
        entry.container.removeObject(targetId);
      }

      const store = useEntryStore.getState();
      if (store.selectedObjectId === targetId) {
        const remaining = (entry.container.objects_ || []).map((o: any) => o.id);
        store.setSelectedObjectId(remaining[0] || null);
      }

      this.syncFromEntry();
      return true;
    } catch (err) {
      console.error('[SyncEngine] Failed to remove object:', err);
      return false;
    } finally {
      this.isInternalUpdating = false;
    }
  }

  /**
   * Replace an existing object's costume pictures with official Entry sprite pictures
   */
  public async replaceObjectSprite(
    objectIdOrName: string,
    officialSpriteId: string
  ): Promise<boolean> {
    const entry = (window as any).Entry;
    if (!entry || !entry.container) return false;

    try {
      this.isInternalUpdating = true;
      const allObjects = entry.container.objects_ || entry.container.getAllObjects?.() || [];
      const object = allObjects.find(
        (o: any) => o.id === objectIdOrName || o.name === objectIdOrName
      );
      if (!object) {
        console.warn(`[SyncEngine] Object '${objectIdOrName}' not found for replaceObjectSprite.`);
        return false;
      }

      let official = findOfficialSpriteById(officialSpriteId);
      if (!official) {
        const sprites = await loadOfficialSpriteCatalog();
        official = sprites.find((s) => s.id === officialSpriteId) || null;
      }

      if (!official) {
        console.warn(`[SyncEngine] Official sprite '${officialSpriteId}' not found.`);
        return false;
      }

      const pictures = convertOfficialSpriteToPictures(official, object.id);
      if (!pictures || pictures.length === 0) {
        return false;
      }

      // Update object pictures
      if (typeof object.setPictures === 'function') {
        object.setPictures(pictures);
      } else {
        object.pictures = pictures;
        if (object.entity) {
          object.entity.pictures = pictures;
        }
      }

      if (object.sprite) {
        object.sprite.pictures = pictures;
      }
      object.selectedPictureId = pictures[0]?.id;

      if (typeof object.setPicture === 'function') {
        object.setPicture(pictures[0]?.id || 0);
      }

      // Pre-register picture resources with GEHelper if available
      try {
        const geHelper = (window as any)._GEHelper?.GEHelper;
        const currentSceneId = entry.scene?.selectedScene?.id || object.scene || '7dwq';
        if (geHelper?.resManager?.reqResource) {
          for (const pic of pictures) {
            (pic as any).objectId = object.id;
            geHelper.resManager.reqResource(null, currentSceneId, pic);
          }
        }
      } catch {
        // ignore
      }

      // Update stage & playground
      if (entry.stage && typeof entry.stage.update === 'function') {
        entry.stage.update();
      }
      if (entry.stage && typeof entry.stage.updateObject === 'function') {
        entry.stage.updateObject(object);
      }

      if (entry.playground && typeof entry.playground.updatePictures === 'function') {
        entry.playground.updatePictures();
      }

      this.syncFromEntry();
      return true;
    } catch (err) {
      console.error('[SyncEngine] Failed to replace object sprite:', err);
      return false;
    } finally {
      this.isInternalUpdating = false;
    }
  }

  /**
   * Find an EntryObject by ID or Name, optionally scoped to a specific scene (ID, Name, or Alias)
   */
  public findEntryObject(idOrName: string, sceneHint?: string): any | null {
    const entry = (window as any).Entry;
    if (!entry || !entry.container || !idOrName) return null;

    const all: any[] =
      entry.container.objects_ ||
      entry.container.getAllObjects?.() ||
      entry.container.getCurrentObjects?.() ||
      [];

    // 1. If sceneHint is specified, prioritize matching object within that target scene
    if (sceneHint) {
      const targetScene = this.resolveSceneObject(sceneHint);
      if (targetScene) {
        const scopedMatch = all.find(
          (o: any) =>
            o.scene?.id === targetScene.id && (o.id === idOrName || o.name === idOrName)
        );
        if (scopedMatch) return scopedMatch;
      }
    }

    // 2. Exact object ID match across all scenes
    const byId = entry.container.getObject?.(idOrName) || all.find((o: any) => o.id === idOrName);
    if (byId) return byId;

    // 3. Name match in currently active scene
    const currentSceneId = entry.scene?.selectedScene?.id;
    if (currentSceneId) {
      const inCurrentScene = all.find(
        (o: any) => o.scene?.id === currentSceneId && o.name === idOrName
      );
      if (inCurrentScene) return inCurrentScene;
    }

    // 4. Fallback to name match across all objects
    return all.find((o: any) => o.name === idOrName) || null;
  }

  /**
   * AI -> GUI: Partial Script Patch
   * Efficiently replaces only the given object's script AST
   */
  public applyPartialScriptPatch(
    objectId: string,
    newScript: EntryThread[],
    _summary?: string,
    extra?: {
      sceneId?: string;
      variables?: Array<{ id?: string; name: string; value: any; variableType?: string }>;
      messages?: Array<{ id: string; name: string }>;
      newObjects?: NewObjectSpec[];
    }
  ): { success: boolean; error?: string } {
    const entry = (window as any).Entry;
    if (!entry || !entry.container) {
      return { success: false, error: 'Entry engine is not ready.' };
    }

    try {
      this.isInternalUpdating = true;

      // Was it running? If running, temporarily pause or re-run
      const wasRunning = entry.engine && !entry.engine.isState('stop');
      if (wasRunning) {
        entry.engine.toggleStop();
      }

      // Register any required variables or messages before injecting script
      if (extra?.variables && Array.isArray(extra.variables)) {
        for (const v of extra.variables) {
          this.addVariable(
            v.name,
            v.value ?? 0,
            (v.variableType as 'variable' | 'timer') || 'variable',
            v.id
          );
        }
      }
      if (extra?.messages && Array.isArray(extra.messages)) {
        for (const m of extra.messages) {
          this.addMessage(m.name, m.id);
        }
      }

      // Create any requested newObjects first so their IDs exist if referenced
      if (extra?.newObjects && Array.isArray(extra.newObjects)) {
        for (const objSpec of extra.newObjects) {
          this.addObject(objSpec);
        }
      }

      const object = this.findEntryObject(objectId, extra?.sceneId);

      if (!object) {
        // If newObjects were created and target objectId wasn't found, succeed if newObjects succeeded
        if (extra?.newObjects && extra.newObjects.length > 0) {
          this.syncFromEntry();
          return { success: true };
        }
        return {
          success: false,
          error: `오브젝트 '${objectId}'를 찾을 수 없습니다.`,
        };
      }

      // Normalize script AST before injecting to ensure block params compatibility
      const sanitizedScript = normalizeScriptAST(newScript);

      // Create new Entry.Code instance with new AST
      object.script = new entry.Code(sanitizedScript, object);

      // Refresh workspace board
      if (entry.playground) {
        if (entry.playground.object === object) {
          entry.playground.injectCode();
        } else {
          if (object.scene && entry.scene?.selectedScene?.id !== object.scene.id) {
            entry.scene.selectScene(object.scene);
          }
          entry.container.selectObject(object.id, true);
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
      this.syncFromEntry();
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
   * AI -> GUI: Multi Script Patch
   * Efficiently replaces multiple objects' script ASTs in a single atomic pass
   */
  public applyMultiScriptPatch(
    patches: Array<{ objectId: string; sceneId?: string; scene?: string; targetScript: EntryThread[]; summary?: string }>,
    _summary?: string,
    extra?: {
      variables?: Array<{ id?: string; name: string; value: any; variableType?: string }>;
      messages?: Array<{ id: string; name: string }>;
      newObjects?: NewObjectSpec[];
    }
  ): { success: boolean; appliedCount: number; error?: string } {
    const entry = (window as any).Entry;
    if (!entry || !entry.container) {
      return { success: false, appliedCount: 0, error: 'Entry engine is not ready.' };
    }

    try {
      this.isInternalUpdating = true;

      // Was it running? If running, temporarily pause or re-run
      const wasRunning = entry.engine && !entry.engine.isState('stop');
      if (wasRunning) {
        entry.engine.toggleStop();
      }

      // Register any required variables or messages before injecting scripts
      if (extra?.variables && Array.isArray(extra.variables)) {
        for (const v of extra.variables) {
          this.addVariable(
            v.name,
            v.value ?? 0,
            (v.variableType as 'variable' | 'timer') || 'variable',
            v.id
          );
        }
      }
      if (extra?.messages && Array.isArray(extra.messages)) {
        for (const m of extra.messages) {
          this.addMessage(m.name, m.id);
        }
      }

      // Create any requested newObjects first so their IDs exist if referenced
      if (extra?.newObjects && Array.isArray(extra.newObjects)) {
        for (const objSpec of extra.newObjects) {
          this.addObject(objSpec);
        }
      }

      let appliedCount = 0;
      let activeObjectUpdated = false;
      const currentSelected = entry.playground?.object;

      for (const p of patches) {
        const object = this.findEntryObject(p.objectId, p.sceneId || p.scene);
        if (!object) {
          console.warn(`[SyncEngine] Object '${p.objectId}' not found for multi-patch.`);
          continue;
        }

        const sanitizedScript = normalizeScriptAST(p.targetScript);
        object.script = new entry.Code(sanitizedScript, object);
        appliedCount++;

        if (currentSelected && object.id === currentSelected.id) {
          activeObjectUpdated = true;
        }
      }

      // Refresh workspace board
      if (entry.playground) {
        if (activeObjectUpdated) {
          entry.playground.injectCode();
        } else if (patches[0]) {
          const firstObj = this.findEntryObject(patches[0].objectId, patches[0].sceneId || patches[0].scene);
          if (firstObj) {
            if (firstObj.scene && entry.scene?.selectedScene?.id !== firstObj.scene.id) {
              entry.scene.selectScene(firstObj.scene);
            }
            entry.container.selectObject(firstObj.id, true);
          }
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
      this.syncFromEntry();
      return { success: appliedCount > 0, appliedCount };
    } catch (err: any) {
      const msg = `Multi patch error: ${err.message || err}`;
      console.error(msg, err);
      useEntryStore.getState().addConsoleError({ message: msg });
      return { success: false, appliedCount: 0, error: msg };
    } finally {
      this.isInternalUpdating = false;
    }
  }

  /**
   * Add a new Sprite or TextBox object to EntryJS workspace (UI or AI-driven)
   * Prioritizes official Entry sprites over generic fallback templates.
   */
  public addObject(
    spec: NewObjectSpec,
    extra?: {
      variables?: Array<{ id?: string; name: string; value: any; variableType?: string }>;
      messages?: Array<{ id: string; name: string }>;
    }
  ): { success: boolean; objectId?: string; error?: string } {
    const entry = (window as any).Entry;
    if (!entry || !entry.container) {
      return { success: false, error: 'Entry engine is not ready.' };
    }

    try {
      this.isInternalUpdating = true;

      if (extra?.variables && Array.isArray(extra.variables)) {
        for (const v of extra.variables) {
          this.addVariable(
            v.name,
            v.value ?? 0,
            (v.variableType as 'variable' | 'timer') || 'variable',
            v.id
          );
        }
      }
      if (extra?.messages && Array.isArray(extra.messages)) {
        for (const m of extra.messages) {
          this.addMessage(m.name, m.id);
        }
      }

      const id =
        spec.id ||
        (entry.generateHash ? entry.generateHash() : Math.random().toString(36).substring(2, 6));

      // Resolve pictures, dimensions, scale, and background setting
      let pictures: EntryPicture[] = [];
      let width = 100;
      let height = 100;
      let defaultScale = 0.7;
      let isBackground = spec.isBackground || false;
      let objectType: 'sprite' | 'textBox' = spec.objectType || 'sprite';
      const objectName = spec.name?.trim() || '오브젝트';

      // 1. Explicit pictures supplied directly
      if (spec.pictures && spec.pictures.length > 0) {
        pictures = spec.pictures.map((p, idx) => ({
          ...p,
          id: p.id || `${id}_p${idx + 1}`,
        }));
        width = isBackground ? 960 : (pictures[0]?.dimension?.width || 100);
        height = isBackground ? 540 : (pictures[0]?.dimension?.height || 100);
        if (isBackground) defaultScale = 1;
      }
      // 2. Explicit textBox
      else if (spec.objectType === 'textBox' || spec.template === 'textbox') {
        objectType = 'textBox';
        width = 100;
        height = 30;
      }
      // 3. Resolve from the 2,146 Official Entry Sprites Catalog
      else {
        let official = spec.officialSpriteId ? findOfficialSpriteById(spec.officialSpriteId) : null;
        if (!official && spec.officialSpriteName) {
          official = findOfficialSpriteByName(spec.officialSpriteName);
        }
        if (!official && spec.name) {
          official = findOfficialSpriteByName(spec.name);
        }
        if (!official && spec.template) {
          official = findOfficialSpriteByName(spec.template);
        }

        if (official) {
          pictures = convertOfficialSpriteToPictures(official, id);
          objectType = 'sprite';
          isBackground = official.category?.main === 'background' || spec.isBackground || false;
          width = isBackground ? 960 : (pictures[0]?.dimension?.width || 120);
          height = isBackground ? 540 : (pictures[0]?.dimension?.height || 120);
          defaultScale = isBackground ? 1 : 0.7;
        } else {
          // Safe fallback to built-in EntryBot asset if catalog is still loading
          pictures = [
            {
              id: `${id}_p1`,
              name: objectName,
              fileurl: './entryjs/images/media/entrybot1.svg',
              thumbUrl: './entryjs/images/media/entrybot1.svg',
              imageType: 'svg',
              dimension: { width: 144, height: 144 },
            },
          ];
          width = 144;
          height = 144;
          defaultScale = 0.7;
        }
      }

      let resolvedSpecScript = spec.script;
      if (spec.code && spec.code.trim()) {
        resolvedSpecScript = compilePythonDslToEntryAST(spec.code, this.getTranslationContext());
      }

      const sanitizedScript = Array.isArray(resolvedSpecScript) && resolvedSpecScript.length > 0
        ? normalizeScriptAST(resolvedSpecScript)
        : [
            [
              { type: 'when_run_button_click', params: [null], x: 40, y: 50 },
            ],
          ];

      const x = isBackground ? 0 : typeof spec.x === 'number' ? spec.x : Math.round((Math.random() - 0.5) * 200);
      const y = isBackground ? 0 : typeof spec.y === 'number' ? spec.y : Math.round((Math.random() - 0.5) * 100);
      const scale = isBackground ? 1 : typeof spec.scale === 'number' ? spec.scale : defaultScale;
      const direction = typeof spec.direction === 'number' ? spec.direction : 90;

      // Resolve target scene by ID, Name, Alias, or 1-based ordinal (e.g. 'scene_2', '장면 2', '2단계')
      const rawSceneHint = spec.sceneId || spec.scene || (spec as any).sceneName;
      const targetSceneObj =
        this.resolveSceneObject(rawSceneHint) ||
        entry.scene?.selectedScene ||
        entry.scene?.scenes_?.[0];
      const targetSceneId = targetSceneObj?.id || entry.scene?.selectedScene?.id || '7dwq';

      // CRITICAL: EntryJS's internal `addObjectFunc` deletes `objectModel.scene` and binds
      // `object.scene = Entry.scene.selectedScene`! Therefore we MUST switch `selectedScene`
      // to `targetSceneObj` BEFORE calling `addObjectFunc` so the object is placed in the right scene!
      if (
        targetSceneObj &&
        entry.scene?.selectedScene?.id !== targetSceneObj.id &&
        typeof entry.scene?.selectScene === 'function'
      ) {
        entry.scene.selectScene(targetSceneObj);
      }

      const objectModel: any = {
        id,
        name: objectName,
        text: spec.text || objectName,
        objectType,
        rotateMethod: 'free',
        scene: targetSceneId,
        lock: isBackground,
        active: true,
        selectedPictureId: pictures[0]?.id,
        script: sanitizedScript,
        sprite: {
          name: objectName,
          category: { main: isBackground ? 'background' : objectType === 'textBox' ? 'textBox' : 'other' },
          pictures,
          sounds: [
            {
              duration: 1.3,
              ext: '.mp3',
              id: `${id}_s1`,
              fileurl: './entryjs/images/media/bark.mp3',
              name: '효과음',
            },
          ],
        },
        entity:
          objectType === 'textBox'
            ? {
                x,
                y,
                regX: 25,
                regY: 12,
                scaleX: scale,
                scaleY: scale,
                rotation: 0,
                direction,
                width: 100,
                height: 30,
                text: spec.text || objectName,
                font: '20px NanumGothic',
                colour: '#1e293b',
                bgColor: 'transparent',
                lineBreak: false,
                visible: true,
              }
            : {
                x,
                y,
                regX: width / 2,
                regY: height / 2,
                scaleX: scale,
                scaleY: scale,
                rotation: 0,
                direction,
                width,
                height,
                visible: true,
              },
      };

      // Pre-register picture resources with GEHelper if available
      try {
        const geHelper = (window as any)._GEHelper?.GEHelper;
        if (geHelper?.resManager?.reqResource) {
          for (const pic of pictures) {
            (pic as any).objectId = id;
            geHelper.resManager.reqResource(null, targetSceneId, pic);
          }
        }
      } catch {
        // ignore
      }

      if (typeof entry.container.addObjectFunc === 'function') {
        entry.container.addObjectFunc(objectModel, 0, false);
      } else {
        entry.container.addObject(objectModel, 0);
      }

      const addedObj = entry.container.getObject(id);
      if (addedObj) {
        if (targetSceneObj) {
          addedObj.scene = targetSceneObj;
        }
        if (Array.isArray(sanitizedScript)) {
          addedObj.script = new entry.Code(sanitizedScript, addedObj);
          if (entry.playground) {
            entry.container.selectObject(id, true);
            entry.playground.injectCode();
          }
        }
      }

      useEntryStore.getState().setSelectedObjectId(id);
      this.syncFromEntry();
      return { success: true, objectId: id };
    } catch (err: any) {
      const msg = `오브젝트 추가 실패: ${err.message || err}`;
      console.error(msg, err);
      useEntryStore.getState().addConsoleError({ message: msg });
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

      // Sanitize all scripts in objects
      const projectToLoad = { ...project };
      if (Array.isArray(projectToLoad.objects)) {
        projectToLoad.objects = projectToLoad.objects.map((obj) => {
          if (Array.isArray(obj.script)) {
            return {
              ...obj,
              script: normalizeScriptAST(obj.script as EntryThread[]),
            };
          }
          return obj;
        });
      }

      entry.loadProject(projectToLoad);

      // Sync state
      this.syncFromEntry();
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
   * Helper to add a variable (idempotent if variable with same id or name exists)
   */
  public addVariable(
    name: string,
    value: any = 0,
    variableType: 'variable' | 'timer' = 'variable',
    customId?: string
  ): boolean {
    const entry = (window as any).Entry;
    if (!entry || !entry.variableContainer) return false;

    try {
      const vc = entry.variableContainer;
      if (customId && vc.getVariable && vc.getVariable(customId)) {
        return true;
      }
      if (vc.getVariableByName && vc.getVariableByName(name)) {
        return true;
      }

      const id =
        customId ||
        (entry.generateHash ? entry.generateHash() : Math.random().toString(36).substring(2, 6));
      const newVar = {
        id,
        name,
        value: String(value),
        variableType,
        visible: true,
        x: 100,
        y: -100,
      };
      vc.addVariable(newVar);
      this.syncFromEntry();
      return true;
    } catch (err) {
      console.warn('Failed to add variable:', err);
      return false;
    }
  }

  /**
   * Build live TranslationContext from current EntryJS container & variableContainer
   */
  public getTranslationContext(): TranslationContext {
    const entry = (window as any).Entry;
    const vc = entry?.variableContainer;
    const variables = (vc?.variables_ || []).map((v: any) => ({
      id: String(v.id || v.getId?.()),
      name: String(v.name_ || v.name || v.getName?.()),
    }));
    const lists = (vc?.lists_ || []).map((l: any) => ({
      id: String(l.id || l.getId?.()),
      name: String(l.name_ || l.name || l.getName?.()),
    }));
    const messages = (vc?.messages_ || []).map((m: any) => ({
      id: String(m.id),
      name: String(m.name),
    }));
    const baseScenes = this.getScenes();
    const aliasScenes: Array<{ id: string; name: string }> = [];
    for (const [aliasKey, realId] of this.sceneAliasMap.entries()) {
      aliasScenes.push({ id: realId, name: aliasKey });
    }
    const scenes = [...baseScenes, ...aliasScenes];
    const allObjs = entry?.container?.objects_ || entry?.container?.getAllObjects?.() || [];
    const objects = allObjs.map((o: any) => ({
      id: String(o.id),
      name: String(o.name),
      pictures: (o.pictures || o.sprite?.pictures || []).map((p: any) => ({
        id: String(p.id),
        name: String(p.name),
      })),
      sounds: (o.sounds || o.sprite?.sounds || []).map((s: any) => ({
        id: String(s.id),
        name: String(s.name),
      })),
    }));

    return { variables, lists, messages, scenes, objects };
  }

  /**
   * Helper to add a list (idempotent)
   */
  public addList(name: string, items: any[] = [], customId?: string): boolean {
    const entry = (window as any).Entry;
    if (!entry || !entry.variableContainer) return false;

    try {
      const vc = entry.variableContainer;
      if (customId && vc.getList && vc.getList(customId)) {
        return true;
      }
      if (vc.getListByName && vc.getListByName(name)) {
        return true;
      }
      const id =
        customId ||
        (entry.generateHash ? entry.generateHash() : Math.random().toString(36).substring(2, 6));
      const arrayData = Array.isArray(items)
        ? items.map((it) => (it && typeof it === 'object' && 'data' in it ? it : { data: String(it) }))
        : [];
      if (typeof vc.addList === 'function') {
        vc.addList({
          id,
          name,
          variableType: 'list',
          visible: true,
          x: 100,
          y: -60,
          width: 120,
          height: 120,
          array: arrayData,
        });
        this.syncFromEntry();
        return true;
      }
    } catch (err) {
      console.warn('Failed to add list:', err);
    }
    return false;
  }

  /**
   * Helper to add a signal/message (idempotent)
   */
  public addMessage(name: string, customId?: string): boolean {
    const entry = (window as any).Entry;
    if (!entry || !entry.variableContainer) return false;

    try {
      const vc = entry.variableContainer;
      const messages = vc.messages_ || [];
      if (messages.some((m: any) => m.id === customId || m.name === name)) {
        return true;
      }
      const id =
        customId ||
        (entry.generateHash ? entry.generateHash() : Math.random().toString(36).substring(2, 6));
      if (vc.addMessage) {
        vc.addMessage({ id, name });
        this.syncFromEntry();
        return true;
      }
    } catch (err) {
      console.warn('Failed to add message:', err);
    }
    return false;
  }

  /**
   * Unified dispatcher for applying any AIPatchAction (partial_patch, add_object, full_project, create_variable, multi_patch)
   */
  public applyAIPatch(patch: AIPatchAction): { success: boolean; error?: string } {
    const initialSceneId = this.getCurrentSceneId();

    // 0. Handle Scene Additions (preserving initial selection and reusing Scene 1 when AI lists all scenes)
    if (Array.isArray(patch.newScenes) && patch.newScenes.length > 0) {
      patch.newScenes.forEach((s, idx) => {
        this.addScene(s.name, s.id, {
          isFirstInBatch: idx === 0,
          batchSize: patch.newScenes!.length,
          preserveSelection: true,
        });
      });
      if (initialSceneId) {
        this.selectScene(initialSceneId);
      }
    }

    // 0.1 Handle Scene Deletions
    if (Array.isArray(patch.deletedSceneIds) && patch.deletedSceneIds.length > 0) {
      for (const id of patch.deletedSceneIds) {
        this.removeScene(id);
      }
    }

    // 0.2 Handle Object Deletions
    if (Array.isArray(patch.deletedObjectIds) && patch.deletedObjectIds.length > 0) {
      for (const id of patch.deletedObjectIds) {
        this.removeObject(id);
      }
    }

    // 0.3 Pre-register variables, lists, and messages so Python DSL compilation can resolve their IDs
    if (Array.isArray(patch.variables)) {
      for (const v of patch.variables) {
        this.addVariable(v.name, v.value ?? 0, (v.variableType as 'variable' | 'timer') || 'variable', v.id);
      }
    }
    if (Array.isArray(patch.lists)) {
      for (const l of patch.lists) {
        this.addList(l.name, l.items || [], l.id);
      }
    }
    if (Array.isArray(patch.messages)) {
      for (const m of patch.messages) {
        this.addMessage(m.name, m.id);
      }
    }

    // 0.4 Handle sequential agent open_modal tool actions
    if (Array.isArray(patch.actions)) {
      for (const act of patch.actions) {
        if (act.action === 'open_modal' && act.modalType) {
          try {
            useEntryStore.getState().openAssetModal(act.modalType);
          } catch (e) {
            console.warn('Failed to open asset modal:', e);
          }
        }
      }
    }

    if (patch.type === 'delete_object') {
      if (patch.objectId) {
        this.removeObject(patch.objectId);
      }
      return { success: true };
    }

    // Compile `code` in patch or patches using the live post-registration TranslationContext
    const ctx = this.getTranslationContext();
    if (patch.code && patch.code.trim()) {
      patch.targetScript = compilePythonDslToEntryAST(patch.code, ctx);
    }
    if (Array.isArray(patch.patches)) {
      patch.patches = patch.patches.map((p) => ({
        ...p,
        targetScript:
          p.code && p.code.trim()
            ? compilePythonDslToEntryAST(p.code, ctx)
            : p.targetScript || [],
      }));
    }

    // 1. Multi-object script patch (modifying 2 or more sprites simultaneously)
    if (
      (patch.type === 'multi_patch' || (patch.patches && patch.patches.length > 0)) &&
      Array.isArray(patch.patches) &&
      patch.patches.length > 0
    ) {
      const res = this.applyMultiScriptPatch(
        patch.patches.map((p) => ({
          objectId: p.objectId,
          sceneId: p.sceneId || p.scene,
          targetScript: p.targetScript || [],
          summary: p.summary,
        })),
        patch.summary,
        {
          variables: patch.variables,
          messages: patch.messages,
          newObjects: patch.newObjects,
        }
      );
      return { success: res.success, error: res.error };
    }

    if (patch.type === 'add_object' && Array.isArray(patch.newObjects) && patch.newObjects.length > 0) {
      let lastRes: { success: boolean; error?: string } = { success: false };
      for (const spec of patch.newObjects) {
        lastRes = this.addObject(spec);
      }
      if (patch.objectId && patch.targetScript) {
        return this.applyPartialScriptPatch(patch.objectId, patch.targetScript, patch.summary, {
          sceneId: patch.sceneId || patch.scene,
        });
      }
      return lastRes;
    }

    if (patch.type === 'partial_patch' && patch.objectId && patch.targetScript) {
      return this.applyPartialScriptPatch(patch.objectId, patch.targetScript, patch.summary, {
        sceneId: patch.sceneId || patch.scene,
        variables: patch.variables,
        messages: patch.messages,
        newObjects: patch.newObjects,
      });
    }

    if (patch.type === 'full_project' && patch.fullProject) {
      return this.applyFullProject(patch.fullProject);
    }

    if (patch.type === 'create_variable' && patch.variable) {
      const ok = this.addVariable(
        patch.variable.name,
        patch.variable.value,
        (patch.variable.variableType as 'variable' | 'timer') || 'variable',
        patch.variable.id
      );
      return { success: ok };
    }

    // If newScenes, deletedSceneIds, or deletedObjectIds were processed without specific patch.type errors
    if (
      (patch.newScenes && patch.newScenes.length > 0) ||
      (patch.deletedSceneIds && patch.deletedSceneIds.length > 0) ||
      (patch.deletedObjectIds && patch.deletedObjectIds.length > 0)
    ) {
      this.syncFromEntry();
      return { success: true };
    }

    return { success: false, error: '알 수 없는 패치 형식입니다.' };
  }
}

export const syncEngine = SyncEngine.getInstance();

/**
 * Normalizes Entry block AST to match EntryJS internal block schemas and event signatures.
 * Fixes common AI block aliases, missing Indicator/Text null slots, and falsy 0 values.
 */
export function normalizeScriptAST(threads: EntryThread[]): EntryThread[] {
  if (!Array.isArray(threads)) return [];

  // Pre-validate and auto-correct AST hallucinations using astValidator
  const validated = validateAndNormalizeAST(threads);
  const validatedThreads = validated.threads;

  const normalizeBlock = (block: any): any => {
    if (!block || typeof block !== 'object') return block;

    const normalized = { ...block };

    // 0. Normalize common AI block type aliases to real EntryJS block types
    if (normalized.type === 'change_shape') {
      normalized.type = 'change_to_next_shape';
    } else if (normalized.type === 'if_then' || normalized.type === 'if') {
      normalized.type = '_if';
    } else if (normalized.type === 'change_x') {
      normalized.type = 'move_x';
    } else if (normalized.type === 'change_y') {
      normalized.type = 'move_y';
    }

    // Recursively normalize nested blocks inside params first
    if (Array.isArray(normalized.params)) {
      normalized.params = normalized.params.map((param: any) => {
        if (param && typeof param === 'object' && param.type) {
          return normalizeBlock(param);
        }
        // EntryJS loadSchema checks `if (value && ...)` so raw number `0` is treated as falsy!
        // Converting raw `0` to `'0'` guarantees EntryJS wraps it in a number Block properly.
        if (param === 0) {
          return '0';
        }
        return param;
      });
    }

    // 1. when_some_key_pressed: def = [null, '81'] (0: Indicator null, 1: Key code string)
    if (normalized.type === 'when_some_key_pressed') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 0) {
        normalized.params = [null, '32']; // Space default
      } else if (p.length === 1) {
        normalized.params = [null, String(p[0])];
      } else if (p[0] !== null) {
        normalized.params = [null, String(p[0])];
      } else {
        normalized.params = [null, String(p[1] ?? '32')];
      }
    }
    // 2. Single-Indicator blocks: def = [null]
    else if (
      normalized.type === 'when_run_button_click' ||
      normalized.type === 'when_object_click' ||
      normalized.type === 'mouse_clicked' ||
      normalized.type === 'when_clone_start' ||
      normalized.type === 'repeat_inf' ||
      normalized.type === 'bounce_wall' ||
      normalized.type === 'show' ||
      normalized.type === 'hide' ||
      normalized.type === 'remove_dialog' ||
      normalized.type === 'erase_all_effects' ||
      normalized.type === 'stop_repeat' ||
      normalized.type === 'delete_clone' ||
      normalized.type === 'flip_x' ||
      normalized.type === 'flip_y' ||
      normalized.type === 'is_clicked' ||
      normalized.type === 'get_canvas_input_value'
    ) {
      if (!normalized.params || !Array.isArray(normalized.params) || normalized.params.length === 0) {
        normalized.params = [null];
      }
    }
    // 3. change_to_next_shape: def = ['next', null]
    else if (normalized.type === 'change_to_next_shape') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 0) {
        normalized.params = ['next', null];
      } else if (p.length === 1) {
        normalized.params = [p[0] || 'next', null];
      }
    }
    // 4. is_press_some_key: def = ['81', null]
    else if (normalized.type === 'is_press_some_key') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 0) {
        normalized.params = ['32', null];
      } else if (p.length === 1) {
        normalized.params = [String(p[0]), null];
      } else if (p.length >= 2 && p[0] === null) {
        normalized.params = [String(p[1] ?? '32'), null];
      }
    }
    // 5. reach_something (~에 닿았는가?): def = [null, 'wall', null]
    else if (normalized.type === 'reach_something') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 1) {
        normalized.params = [null, p[0], null];
      } else if (p.length === 2 && p[0] !== null) {
        normalized.params = [null, p[0], null];
      }
    }
    // 6. boolean_not (~이 아니다): def = [null, condBlock, null]
    else if (normalized.type === 'boolean_not') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 1) {
        normalized.params = [null, p[0], null];
      } else if (p.length === 2 && p[0] !== null) {
        normalized.params = [null, p[0], null];
      }
    }
    // 7. calc_rand (무작위 수): def = [null, 1, null, 10, null]
    else if (normalized.type === 'calc_rand') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 2) {
        normalized.params = [null, p[0], null, p[1], null];
      }
    }
    // 8. coordinate_mouse: def = [null, 'x', null]
    else if (normalized.type === 'coordinate_mouse') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 1) {
        normalized.params = [null, p[0] || 'x', null];
      } else if (p.length === 2 && p[0] !== null) {
        normalized.params = [null, p[0], null];
      }
    }
    // 9. coordinate_object: def = [null, 'self', null, 'x']
    else if (normalized.type === 'coordinate_object') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 2) {
        normalized.params = [null, p[0], null, p[1]];
      }
    }
    // 10. length_of_string: def = [null, textBlock, null]
    else if (normalized.type === 'length_of_string') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 1) {
        normalized.params = [null, p[0], null];
      }
    }
    // 11. combine_something: def = [null, val1, null, val2, null]
    else if (normalized.type === 'combine_something') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 2) {
        normalized.params = [null, p[0], null, p[1], null];
      }
    }
    // 12. quotient_and_mod: def = [null, val1, null, val2, null, 'QUOTIENT']
    else if (normalized.type === 'quotient_and_mod') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 3) {
        normalized.params = [null, p[0], null, p[1], null, p[2]];
      }
    }
    // 13. dialog: def = [text, 'speak', null]
    else if (normalized.type === 'dialog') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 1) {
        normalized.params = [p[0], 'speak', null];
      } else if (p.length === 2) {
        normalized.params = [p[0], p[1] || 'speak', null];
      }
    }
    // 14. dialog_time: def = [text, sec, 'speak', null]
    else if (normalized.type === 'dialog_time') {
      const p = Array.isArray(normalized.params) ? normalized.params : [];
      if (p.length === 2) {
        normalized.params = [p[0], p[1], 'speak', null];
      } else if (p.length === 3) {
        normalized.params = [p[0], p[1], p[2] || 'speak', null];
      }
    }

    // Recursively normalize statements
    if (Array.isArray(normalized.statements)) {
      normalized.statements = normalized.statements.map((stmtThread: any) =>
        Array.isArray(stmtThread) ? stmtThread.map(normalizeBlock) : stmtThread
      );
    }

    return normalized;
  };

  const normalizedThreads = validatedThreads.map((thread) =>
    Array.isArray(thread) ? thread.map(normalizeBlock) : thread
  );

  // Automatically calculate non-overlapping (x, y) coordinates via DFS bounding-box measurement
  return layoutThreadsAlgorithmically(normalizedThreads);
}
