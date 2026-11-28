/**
 * Vibentry Asset Popup Manager
 * Bridges EntryJS external modal events to Vibentry's Asset Manager Modal
 * and provides injection APIs for Sprites, Costumes, Sounds, Expansion blocks, AI blocks, and Tables.
 */

import { useEntryStore } from '../store/useEntryStore';
import type { AssetModalType, EntryPicture, EntrySound } from '../types/entry';

class PopupManager {
  private static instance: PopupManager;
  private isInitialized = false;
  private checkInterval: any = null;

  public static getInstance(): PopupManager {
    if (!PopupManager.instance) {
      PopupManager.instance = new PopupManager();
    }
    return PopupManager.instance;
  }

  /**
   * Initializes event listeners on window.Entry for all 6 popup trigger events
   */
  public initPopupManager(): void {
    if (this.isInitialized || typeof window === 'undefined') return;

    const attach = () => {
      const entry = (window as any).Entry;
      if (!entry || !entry.addEventListener || !entry.container) {
        return false;
      }

      // 1. Sprite Manager (Add new object / sprite)
      entry.addEventListener('openSpriteManager', () => {
        useEntryStore.getState().openAssetModal('sprite');
      });

      // 2. Picture Manager (Add costume to selected object)
      entry.addEventListener('openPictureManager', () => {
        useEntryStore.getState().openAssetModal('picture');
      });

      // 3. Sound Manager (Add sound to selected object)
      entry.addEventListener('openSoundManager', () => {
        useEntryStore.getState().openAssetModal('sound');
      });

      // 4. Expansion Block Manager (Weather, festival, disaster, etc.)
      entry.addEventListener('openExpansionBlockManager', () => {
        useEntryStore.getState().openAssetModal('expansion');
      });

      // 5. AI Utilize Block Manager (TTS, STT, vision, pose, gesture, etc.)
      entry.addEventListener('openAIUtilizeBlockManager', () => {
        useEntryStore.getState().openAssetModal('aiUtilize');
      });

      // 6. Data Table Manager (Analytics data tables)
      entry.addEventListener('openTableManager', () => {
        useEntryStore.getState().openAssetModal('table');
      });

      this.isInitialized = true;
      if (this.checkInterval) {
        clearInterval(this.checkInterval);
        this.checkInterval = null;
      }
      return true;
    };

    if (!attach()) {
      this.checkInterval = setInterval(() => {
        if (attach()) {
          clearInterval(this.checkInterval);
          this.checkInterval = null;
        }
      }, 150);
    }
  }

  /**
   * Close modal and notify Entry engine that modal was dismissed
   */
  public closePopup(): void {
    const entry = (window as any).Entry;
    if (entry && typeof entry.dispatchEvent === 'function') {
      try {
        entry.dispatchEvent('dismissModal');
      } catch {
        // ignore
      }
    }
    useEntryStore.getState().closeAssetModal();
  }

  /**
   * Open modal explicitly for a specific asset type
   */
  public openPopup(type: NonNullable<AssetModalType>): void {
    useEntryStore.getState().openAssetModal(type);
  }

  /**
   * Sprite: Injects new object into Entry container
   * API: Entry.container.addObject(objectModel, 0)
   */
  public addSprite(objectModel: any): { success: boolean; objectId?: string; error?: string } {
    const entry = (window as any).Entry;
    if (!entry || !entry.container) {
      return { success: false, error: 'Entry engine is not ready.' };
    }

    try {
      const id = objectModel.id || (entry.generateHash ? entry.generateHash() : `obj_${Date.now().toString(36)}`);
      objectModel.id = id;

      if (!objectModel.scene && entry.scene?.selectedScene) {
        objectModel.scene = entry.scene.selectedScene.id;
      }

      // Pre-register picture resources with GEHelper if available
      try {
        const geHelper = (window as any)._GEHelper?.GEHelper;
        if (geHelper?.resManager?.reqResource && Array.isArray(objectModel.sprite?.pictures)) {
          for (const pic of objectModel.sprite.pictures) {
            pic.objectId = id;
            geHelper.resManager.reqResource(null, objectModel.scene, pic);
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

      useEntryStore.getState().setSelectedObjectId(id);

      // Trigger change notifications
      if (entry.creationChangedEvent) {
        entry.creationChangedEvent.notify();
      }
      useEntryStore.getState().markProjectDirty();

      this.closePopup();
      return { success: true, objectId: id };
    } catch (err: any) {
      console.error('[PopupManager] addSprite error:', err);
      return { success: false, error: err.message || '스프라이트 추가 실패' };
    }
  }

  /**
   * Picture / Costume: Injects picture into currently selected object
   * API: Entry.playground.addPicture(pictureModel, true)
   */
  public addPicture(pictureModel: EntryPicture): { success: boolean; error?: string } {
    const entry = (window as any).Entry;
    if (!entry || !entry.playground) {
      return { success: false, error: 'Entry playground is not ready.' };
    }

    try {
      const targetObj = entry.playground.object || entry.container?.getCurrentObjects?.()[0];
      if (!targetObj) {
        return { success: false, error: '모양을 추가할 대상 오브젝트가 선택되지 않았습니다.' };
      }

      const pic = {
        ...pictureModel,
        id: pictureModel.id || (entry.generateHash ? entry.generateHash() : `pic_${Date.now().toString(36)}`),
        name: pictureModel.name || '새 모양',
        objectId: targetObj.id,
      };

      entry.playground.addPicture(pic, true);

      if (entry.creationChangedEvent) {
        entry.creationChangedEvent.notify();
      }
      useEntryStore.getState().markProjectDirty();

      this.closePopup();
      return { success: true };
    } catch (err: any) {
      console.error('[PopupManager] addPicture error:', err);
      return { success: false, error: err.message || '모양 추가 실패' };
    }
  }

  /**
   * Sound: Injects sound into currently selected object
   * API: Entry.playground.addSound(soundModel, true)
   */
  public addSound(soundModel: EntrySound): { success: boolean; error?: string } {
    const entry = (window as any).Entry;
    if (!entry || !entry.playground) {
      return { success: false, error: 'Entry playground is not ready.' };
    }

    try {
      const targetObj = entry.playground.object || entry.container?.getCurrentObjects?.()[0];
      if (!targetObj) {
        return { success: false, error: '소리를 추가할 대상 오브젝트가 선택되지 않았습니다.' };
      }

      const snd = {
        ...soundModel,
        id: soundModel.id || (entry.generateHash ? entry.generateHash() : `snd_${Date.now().toString(36)}`),
        name: soundModel.name || '새 소리',
        objectId: targetObj.id,
      };

      entry.playground.addSound(snd, true);

      if (entry.creationChangedEvent) {
        entry.creationChangedEvent.notify();
      }
      useEntryStore.getState().markProjectDirty();

      this.closePopup();
      return { success: true };
    } catch (err: any) {
      console.error('[PopupManager] addSound error:', err);
      return { success: false, error: err.message || '소리 추가 실패' };
    }
  }

  /**
   * Expansion Blocks: Injects expansion blocks into project
   * API: Entry.playground.addExpansionBlocks([{ name }])
   */
  public addExpansionBlocks(names: string[]): { success: boolean; error?: string } {
    const entry = (window as any).Entry;
    if (!entry) return { success: false, error: 'Entry not ready.' };

    try {
      const items = names.map((name) => ({ name }));
      if (entry.playground?.addExpansionBlocks) {
        entry.playground.addExpansionBlocks(items);
      } else if (entry.expansion?.addExpansionBlocks) {
        entry.expansion.addExpansionBlocks(names);
      }
      useEntryStore.getState().markProjectDirty();

      return { success: true };
    } catch (err: any) {
      console.error('[PopupManager] addExpansionBlocks error:', err);
      return { success: false, error: err.message || '확장 블록 추가 실패' };
    }
  }

  /**
   * Expansion Blocks: Removes expansion blocks from project
   */
  public removeExpansionBlocks(names: string[]): { success: boolean; error?: string } {
    const entry = (window as any).Entry;
    if (!entry) return { success: false, error: 'Entry not ready.' };

    try {
      const items = names.map((name) => ({ name }));
      if (entry.playground?.removeExpansionBlocks) {
        entry.playground.removeExpansionBlocks(items);
      } else if (entry.expansion?.banExpansionBlocks) {
        entry.expansion.banExpansionBlocks(names);
      }
      useEntryStore.getState().markProjectDirty();
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /**
   * Checks if an expansion block is currently active
   */
  public isExpansionActive(name: string): boolean {
    const entry = (window as any).Entry;
    if (!entry?.expansion?.isActive) return false;
    try {
      return entry.expansion.isActive(name);
    } catch {
      return false;
    }
  }

  /**
   * AI Utilize Blocks: Injects AI utilize blocks into project
   * API: Entry.playground.addAIUtilizeBlocks([{ name }])
   */
  public addAIUtilizeBlocks(names: string[]): { success: boolean; error?: string } {
    const entry = (window as any).Entry;
    if (!entry) return { success: false, error: 'Entry not ready.' };

    try {
      const items = names.map((name) => ({ name }));
      if (entry.playground?.addAIUtilizeBlocks) {
        entry.playground.addAIUtilizeBlocks(items);
      } else if (entry.aiUtilize?.addAIUtilizeBlocks) {
        entry.aiUtilize.addAIUtilizeBlocks(names);
      }
      useEntryStore.getState().markProjectDirty();

      return { success: true };
    } catch (err: any) {
      console.error('[PopupManager] addAIUtilizeBlocks error:', err);
      return { success: false, error: err.message || '인공지능 블록 추가 실패' };
    }
  }

  /**
   * AI Utilize Blocks: Removes AI utilize blocks from project
   */
  public removeAIUtilizeBlocks(names: string[]): { success: boolean; error?: string } {
    const entry = (window as any).Entry;
    if (!entry) return { success: false, error: 'Entry not ready.' };

    try {
      const items = names.map((name) => ({ name }));
      if (entry.playground?.removeAIUtilizeBlocks) {
        entry.playground.removeAIUtilizeBlocks(items);
      } else if (entry.aiUtilize?.banAIUtilizeBlocks) {
        entry.aiUtilize.banAIUtilizeBlocks(names);
      }
      useEntryStore.getState().markProjectDirty();
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /**
   * Checks if an AI utilize block is currently active
   */
  public isAIUtilizeActive(name: string): boolean {
    const entry = (window as any).Entry;
    if (!entry?.aiUtilize?.isActive) return false;
    try {
      return entry.aiUtilize.isActive(name);
    } catch {
      return false;
    }
  }

  /**
   * Text Box: Injects a textBox object into Entry container
   * API: Entry.container.addObject({ objectType: 'textBox', text, options }, 0)
   */
  public addTextBox(
    text: string,
    options?: {
      name?: string;
      x?: number;
      y?: number;
      scale?: number;
      colour?: string;
      bgColor?: string;
      font?: string;
      lineBreak?: boolean;
    }
  ): { success: boolean; objectId?: string; error?: string } {
    const entry = (window as any).Entry;
    if (!entry || !entry.container) {
      return { success: false, error: 'Entry engine is not ready.' };
    }

    try {
      const id = entry.generateHash ? entry.generateHash() : `txt_${Date.now().toString(36)}`;
      const name = options?.name || text || '글상자';
      const sceneId = entry.scene?.selectedScene?.id;

      const objectModel: any = {
        id,
        name,
        text: text || name,
        objectType: 'textBox',
        rotateMethod: 'free',
        scene: sceneId,
        lock: false,
        active: true,
        selectedPictureId: null,
        script: [],
        sprite: {
          name,
          category: { main: 'textBox' },
          pictures: [],
          sounds: [],
        },
        entity: {
          x: options?.x ?? 0,
          y: options?.y ?? 0,
          regX: 25,
          regY: 12,
          scaleX: options?.scale ?? 1,
          scaleY: options?.scale ?? 1,
          rotation: 0,
          direction: 90,
          width: 100,
          height: 30,
          text: text || name,
          font: options?.font || '20px NanumGothic',
          colour: options?.colour || '#1e293b',
          bgColor: options?.bgColor || 'transparent',
          lineBreak: options?.lineBreak ?? false,
          visible: true,
        },
      };

      if (typeof entry.container.addObjectFunc === 'function') {
        entry.container.addObjectFunc(objectModel, 0, false);
      } else {
        entry.container.addObject(objectModel, 0);
      }

      useEntryStore.getState().setSelectedObjectId(id);

      if (entry.creationChangedEvent) {
        entry.creationChangedEvent.notify();
      }
      useEntryStore.getState().markProjectDirty();

      this.closePopup();
      return { success: true, objectId: id };
    } catch (err: any) {
      console.error('[PopupManager] addTextBox error:', err);
      return { success: false, error: err.message || '글상자 추가 실패' };
    }
  }

  /**
   * Data Table: Adds data table source to Entry
   */
  public addDataTable(table: {
    id?: string;
    name: string;
    fields: string[];
    data: (string | number)[][];
    description?: string;
  }): { success: boolean; error?: string } {
    const entry = (window as any).Entry;
    if (!entry) return { success: false, error: 'Entry is not ready.' };

    try {
      const tableData = {
        id: table.id || (entry.generateHash ? entry.generateHash() : `table_${Date.now().toString(36)}`),
        name: table.name || '새 데이터 테이블',
        fields: table.fields || [],
        data: table.data || [],
        description: table.description || '',
      };

      if (entry.playground?.selectTable) {
        entry.playground.selectTable(tableData);
      } else if (entry.playground?.dataTable?.setTables) {
        entry.playground.dataTable.setTables([tableData]);
      } else if (entry.do) {
        entry.do('dataTableAddSource', tableData);
      }
      useEntryStore.getState().markProjectDirty();

      this.closePopup();
      return { success: true };
    } catch (err: any) {
      console.error('[PopupManager] addDataTable error:', err);
      return { success: false, error: err.message || '데이터 테이블 추가 실패' };
    }
  }
}

export const popupManager = PopupManager.getInstance();

// Auto-initialize popup manager listeners in browser
if (typeof window !== 'undefined') {
  popupManager.initPopupManager();
}
