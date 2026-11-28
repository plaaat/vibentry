import React, { useEffect, useRef, useState } from 'react';
import {
  Play,
  Square,
  RotateCcw,
  Code2,
  FileCode2,
  Download,
  Upload,
  Plus,
  Trash2,
  X,
  Layers,
} from 'lucide-react';
import { useEntryStore } from '../store/useEntryStore';
import { syncEngine } from '../lib/syncEngine';
import { exportEntFile, importEntFile } from '../lib/fileManager';

interface VibentryDesktopClientBridge {
  isElectron?: boolean;
  openEntFile?: () => Promise<{ canceled: boolean; name?: string; bytes?: Uint8Array }>;
  onRequestExportForQuit?: (
    handler: () => Promise<{ saved: boolean; canceled: boolean }>
  ) => () => void;
}

function getDesktopBridge(): VibentryDesktopClientBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { vibentryDesktop?: VibentryDesktopClientBridge }).vibentryDesktop;
}

// Module-scoped singleton host to prevent re-initialization crashes
let entryHostDiv: HTMLDivElement | null = null;
let isEntryInitialized = false;

/**
 * Notify all EntryJS resize subscribers (both `Entry.windowResized` event bus
 * and `Entry.dispatchEvent('windowResized')`) and refresh CodeMirror when in
 * Python text mode.
 */
export const notifyEntryWorkspaceResize = (entryInstance?: any): void => {
  const entry =
    entryInstance || (typeof window !== 'undefined' ? (window as any).Entry : undefined);
  if (!entry) return;

  entry.windowResized?.notify?.();
  entry.dispatchEvent?.('windowResized');
  entry.playground?.vimBoard?.codeMirror?.refresh?.();
};

export const EntryWorkspace: React.FC = () => {
  const containerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [showUnsavedOpenDialog, setShowUnsavedOpenDialog] = useState(false);

  const {
    isEntryReady,
    isRunning,
    workspaceMode,
    hasUnsavedChanges,
    setEntryReady,
    setIsRunning,
    setWorkspaceMode,
    setObjectLibraryOpen,
    currentProject,
    objects,
    selectedObjectId,
    setSelectedObjectId,
    scenes,
    selectedSceneId,
    setSelectedSceneId,
  } = useEntryStore();

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let isDisposed = false;
    let initRetryTimerId: number | null = null;
    let initialLayoutTimerId: number | null = null;
    let resizeRafId: number | null = null;
    let resizeTrailingTimerId: number | null = null;

    if (!entryHostDiv) {
      entryHostDiv = document.createElement('div');
      entryHostDiv.id = 'entry-host-container';
      entryHostDiv.style.width = '100%';
      entryHostDiv.style.height = '100%';
      entryHostDiv.style.position = 'relative';
    }

    container.appendChild(entryHostDiv);

    if (!isEntryInitialized) {
      const initEntry = () => {
        if (isDisposed) return;

        const entry = (window as any).Entry;
        if (!entry || typeof entry.init !== 'function') {
          initRetryTimerId = window.setTimeout(initEntry, 100);
          return;
        }

        try {
          const pathname = window.location.pathname.endsWith('/')
            ? window.location.pathname
            : window.location.pathname.substring(0, window.location.pathname.lastIndexOf('/') + 1);
          (window as any).PUBLIC_PATH_FOR_ENTRYJS = `${pathname}entryjs/dist/`;

          const initOptions = {
            libDir: `${pathname}entryjs`.replace(/\/+/g, '/'),
            entryDir: '',
            baseUrl: window.location.origin + pathname.replace(/\/$/, ''),
            type: 'workspace',
            textCodingEnable: true,
          };

          entry.creationChangedEvent = new entry.Event(window);
          entry.init(entryHostDiv, initOptions);
          entry.loadProject();
          window.onbeforeunload = null;
          try {
            entry.beforeUnload = () => undefined;
          } catch {
            // ignore
          }

          isEntryInitialized = true;
          setEntryReady(true);

          syncEngine.initListeners();
          syncEngine.syncFromGUI();
          syncEngine.markInitializationComplete();
          useEntryStore.getState().markProjectClean();

          // Force initial layout calculation
          initialLayoutTimerId = window.setTimeout(() => {
            initialLayoutTimerId = null;
            if (!isDisposed) {
              notifyEntryWorkspaceResize(entry);
            }
          }, 300);
        } catch (err) {
          console.error('Failed to initialize EntryJS:', err);
          useEntryStore.getState().addConsoleError({
            message: `Entry.init 실패: ${err}`,
          });
        }
      };

      initEntry();
    } else {
      // Re-attaching existing instance
      setEntryReady(true);
      notifyEntryWorkspaceResize();
    }

    // Handle container resize: fire immediate rAF after flex layout commit plus trailing fallback
    const scheduleResizeNotify = () => {
      if (resizeRafId !== null) {
        cancelAnimationFrame(resizeRafId);
      }
      resizeRafId = requestAnimationFrame(() => {
        resizeRafId = null;
        if (!isDisposed) {
          notifyEntryWorkspaceResize();
        }
      });

      if (resizeTrailingTimerId !== null) {
        window.clearTimeout(resizeTrailingTimerId);
      }
      resizeTrailingTimerId = window.setTimeout(() => {
        resizeTrailingTimerId = null;
        if (!isDisposed) {
          notifyEntryWorkspaceResize();
        }
      }, 150);
    };

    const resizeObserver = new ResizeObserver(() => {
      scheduleResizeNotify();
    });
    resizeObserver.observe(container);

    return () => {
      isDisposed = true;
      resizeObserver.disconnect();
      if (initRetryTimerId !== null) {
        window.clearTimeout(initRetryTimerId);
        initRetryTimerId = null;
      }
      if (initialLayoutTimerId !== null) {
        window.clearTimeout(initialLayoutTimerId);
        initialLayoutTimerId = null;
      }
      if (resizeRafId !== null) {
        cancelAnimationFrame(resizeRafId);
        resizeRafId = null;
      }
      if (resizeTrailingTimerId !== null) {
        window.clearTimeout(resizeTrailingTimerId);
        resizeTrailingTimerId = null;
      }
      if (entryHostDiv && entryHostDiv.parentElement === container) {
        container.removeChild(entryHostDiv);
      }
    };
  }, [setEntryReady]);

  // Run / Stop toggle
  const handleToggleRun = React.useCallback(() => {
    const entry = (window as any).Entry;
    if (!entry || !entry.engine) return;

    if (entry.engine.isState('run')) {
      entry.engine.toggleStop();
      setIsRunning(false);
    } else {
      entry.engine.toggleRun();
      setIsRunning(true);
    }
  }, [setIsRunning]);

  // Keyboard shortcut: Alt+R for Run / Stop toggle
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && (e.key === 'r' || e.key === 'R' || e.code === 'KeyR')) {
        e.preventDefault();
        handleToggleRun();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleToggleRun]);

  // Warn before browser tab/window closes in web mode when project has unsaved edits
  useEffect(() => {
    if (typeof window === 'undefined' || getDesktopBridge()?.isElectron) {
      return;
    }
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (useEntryStore.getState().hasUnsavedChanges) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, []);

  // Respond to Electron main-process save request when user chooses "저장 후 종료"
  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge?.onRequestExportForQuit) return;
    return bridge.onRequestExportForQuit(async () => {
      try {
        const projName = useEntryStore.getState().currentProject?.name || 'vibentry_project';
        const res = await exportEntFile(projName);
        return { saved: res.saved, canceled: res.canceled };
      } catch {
        return { saved: false, canceled: true };
      }
    });
  }, []);

  // Reset project execution
  const handleResetRun = () => {
    const entry = (window as any).Entry;
    if (!entry || !entry.engine) return;

    if (!entry.engine.isState('stop')) {
      entry.engine.toggleStop();
      setIsRunning(false);
    }

    // Reload currently stored project AST to reset positions & variables without altering dirty state
    if (currentProject) {
      syncEngine.applyFullProject(currentProject, { preserveDirty: true });
    }
  };

  // Workspace Mode toggle (Block / Python)
  const handleToggleMode = (mode: 'block' | 'python') => {
    const entry = (window as any).Entry;
    if (!entry) return;

    const workspace = entry.getMainWS ? entry.getMainWS() : null;
    if (!workspace) return;

    const option: any = {};
    if (mode === 'block') {
      option.boardType = entry.Workspace.MODE_BOARD;
      option.textType = -1;
    } else {
      option.boardType = entry.Workspace.MODE_VIMBOARD;
      option.textType = entry.Vim ? entry.Vim.TEXT_TYPE_PY : 1;
      option.runType = entry.Vim ? entry.Vim.WORKSPACE_MODE : 1;
    }

    try {
      workspace.setMode(option);
      setWorkspaceMode(mode);
    } catch (e) {
      console.warn('Mode change failed:', e);
    }
  };

  // Open asset popup / manager
  const handleOpenAssetModal = (type: 'sprite' | 'picture' | 'sound' | 'expansion' | 'aiUtilize' = 'sprite') => {
    const store = useEntryStore.getState() as any;
    if (typeof store.openAssetModal === 'function') {
      store.openAssetModal(type);
    } else {
      setObjectLibraryOpen(true);
    }
  };

  // File Upload / Open
  const triggerEntFileOpen = async () => {
    const bridge = getDesktopBridge();
    if (bridge?.openEntFile) {
      try {
        const res = await bridge.openEntFile();
        if (res.canceled || !res.bytes) return;
        const arrayBuffer = res.bytes.buffer.slice(
          res.bytes.byteOffset,
          res.bytes.byteOffset + res.bytes.byteLength
        ) as ArrayBuffer;
        const result = await importEntFile(arrayBuffer, { fileName: res.name });
        useEntryStore.getState().addMessage({
          role: 'system',
          content: `**'${res.name || '프로젝트'}'** 프로젝트를 불러왔습니다. (에셋 ${result.assetsCount}개)`,
        });
      } catch (err: any) {
        alert(`프로젝트 불러오기 실패: ${err.message || err}`);
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const handleOpenClick = () => {
    if (useEntryStore.getState().hasUnsavedChanges) {
      setShowUnsavedOpenDialog(true);
      return;
    }
    void triggerEntFileOpen();
  };

  const handleSaveBeforeOpen = async () => {
    try {
      const projName = currentProject?.name || 'vibentry_project';
      const result = await exportEntFile(projName);
      if (!result.saved) return;
      useEntryStore.getState().addMessage({
        role: 'system',
        content: `**'${projName}.ent'** 파일로 내보내기를 완료했습니다.`,
      });
      setShowUnsavedOpenDialog(false);
      await triggerEntFileOpen();
    } catch (err: any) {
      alert(`프로젝트 내보내기 실패: ${err.message || err}`);
    }
  };

  const handleDiscardAndOpen = () => {
    setShowUnsavedOpenDialog(false);
    void triggerEntFileOpen();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const buffer = await file.arrayBuffer();
      const result = await importEntFile(buffer, { fileName: file.name });
      useEntryStore.getState().addMessage({
        role: 'system',
        content: `**'${file.name}'** 프로젝트를 불러왔습니다. (에셋 ${result.assetsCount}개)`,
      });
    } catch (err: any) {
      alert(`프로젝트 불러오기 실패: ${err.message || err}`);
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  // Active scenes computed from store or currentProject
  const activeScenes =
    scenes && scenes.length > 0
      ? scenes
      : currentProject?.scenes && currentProject.scenes.length > 0
      ? currentProject.scenes
      : [{ id: 'default', name: '장면 1' }];

  const currentSceneId =
    selectedSceneId || (activeScenes.length > 0 ? activeScenes[0].id : null);

  const handleSelectScene = (sceneId: string) => {
    if (!sceneId) return;
    (syncEngine as any).selectScene?.(sceneId);
    setSelectedSceneId(sceneId);
  };

  const handleAddScene = () => {
    (syncEngine as any).addScene?.();
  };

  const handleRemoveScene = (sceneId: string, sceneName?: string) => {
    if (activeScenes.length <= 1) return;
    const confirmed = window.confirm(`'${sceneName || '해당'}' 장면을 삭제하시겠습니까?`);
    if (confirmed) {
      (syncEngine as any).removeScene?.(sceneId);
    }
  };

  const handleSelectObject = (objectId: string) => {
    if (!objectId) return;
    const entry = (window as any).Entry;
    if (entry && entry.container) {
      if (typeof entry.container.selectObject === 'function') {
        entry.container.selectObject(objectId, true);
      }
    }
    setSelectedObjectId(objectId);
  };

  const handleDeleteObject = () => {
    if (!selectedObjectId) return;
    const target = objects.find((o) => o.id === selectedObjectId);
    const targetName = target?.name || '선택한 오브젝트';
    const confirmed = window.confirm(`'${targetName}' 오브젝트를 삭제하시겠습니까?`);
    if (confirmed) {
      (syncEngine as any).removeObject?.(selectedObjectId);
    }
  };

  // File Export (.ent download)
  const handleExport = async () => {
    try {
      const projName = currentProject?.name || 'vibentry_project';
      const result = await exportEntFile(projName);
      if (!result.saved) return;
      useEntryStore.getState().addMessage({
        role: 'system',
        content: `**'${projName}.ent'** 파일로 내보내기를 완료했습니다.`,
      });
    } catch (err: any) {
      alert(`프로젝트 내보내기 실패: ${err.message || err}`);
    }
  };

  return (
    <div className="flex flex-col h-full w-full bg-zinc-100 overflow-hidden relative">
      {/* Unified Studio Top Bar (44px) */}
      <header className="h-11 px-3.5 bg-white border-b border-zinc-200 flex items-center justify-between gap-2 select-none flex-shrink-0 z-30">
        {/* Left: Brand + Project File Actions */}
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <div className="w-6 h-6 rounded-md bg-zinc-900 flex items-center justify-center text-white shadow-2xs">
              <svg viewBox="0 0 20 20" className="w-3.5 h-3.5 fill-none stroke-current stroke-[2.2]" aria-hidden="true">
                <path d="M4 5.5L10 14.5L16 5.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <span className="font-semibold text-[13px] tracking-tight text-zinc-900">
              Vibentry
            </span>
          </div>

          <span className="text-zinc-300 text-xs">/</span>

          <span
            className="text-xs font-medium text-zinc-600 truncate max-w-[160px] flex items-center gap-1.5"
            title={
              hasUnsavedChanges
                ? `${currentProject?.name || '새 프로젝트'} (저장하지 않은 변경 사항 있음)`
                : currentProject?.name || '새 프로젝트'
            }
          >
            <span className="truncate">{currentProject?.name || '새 프로젝트'}</span>
            {hasUnsavedChanges && (
              <span
                data-testid="unsaved-dot"
                className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0"
                title="저장하지 않은 변경 사항이 있습니다"
              />
            )}
          </span>

          <div className="h-3.5 w-px bg-zinc-200 hidden sm:block mx-0.5" />

          {/* File Import / Export */}
          <div className="flex items-center gap-1">
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleFileChange}
              accept=".ent"
              className="hidden"
            />
            <button
              onClick={handleOpenClick}
              className="flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
              title=".ent 프로젝트 파일 열기"
            >
              <Upload className="w-3.5 h-3.5 text-zinc-500" />
              <span className="hidden xl:inline">열기</span>
            </button>
            <button
              onClick={handleExport}
              className="flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 transition-colors cursor-pointer"
              title="현재 프로젝트를 .ent 파일로 저장"
            >
              <Download className="w-3.5 h-3.5 text-zinc-500" />
              <span className="hidden xl:inline">저장</span>
            </button>
          </div>
        </div>

        {/* Center: Execution Controls & Mode Switch */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="flex items-center gap-1">
            <button
              onClick={handleToggleRun}
              disabled={!isEntryReady}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${
                isRunning
                  ? 'bg-rose-600 hover:bg-rose-700 text-white'
                  : 'bg-emerald-600 hover:bg-emerald-700 text-white'
              }`}
              title={isRunning ? '프로젝트 정지 (Alt+R)' : '프로젝트 실행 (Alt+R)'}
            >
              {isRunning ? (
                <>
                  <Square className="w-3 h-3 fill-current" />
                  <span>정지</span>
                </>
              ) : (
                <>
                  <Play className="w-3 h-3 fill-current" />
                  <span>실행</span>
                </>
              )}
            </button>

            <button
              onClick={handleResetRun}
              disabled={!isEntryReady}
              className="p-1.5 rounded-md text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 transition-colors disabled:opacity-40 cursor-pointer"
              title="처음 상태로 리셋"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="h-3.5 w-px bg-zinc-200 hidden sm:block" />

          {/* Segmented Mode Toggle */}
          <div className="flex items-center bg-zinc-100 p-0.5 rounded-lg border border-zinc-200/80">
            <button
              onClick={() => handleToggleMode('block')}
              className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium transition-all cursor-pointer ${
                workspaceMode === 'block'
                  ? 'bg-white text-zinc-900 shadow-2xs'
                  : 'text-zinc-500 hover:text-zinc-900'
              }`}
            >
              <Code2 className="w-3.5 h-3.5" />
              <span>블록</span>
            </button>
            <button
              onClick={() => handleToggleMode('python')}
              className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium transition-all cursor-pointer ${
                workspaceMode === 'python'
                  ? 'bg-white text-zinc-900 shadow-2xs'
                  : 'text-zinc-500 hover:text-zinc-900'
              }`}
            >
              <FileCode2 className="w-3.5 h-3.5" />
              <span>파이썬</span>
            </button>
          </div>
        </div>

        {/* Right: Object Picker & Add Object CTA */}
        <div className="flex items-center gap-1.5 shrink-0">
          <div className="hidden lg:flex items-center gap-0.5 bg-zinc-50 px-1.5 py-0.5 rounded-md border border-zinc-200/80">
            <select
              value={selectedObjectId || ''}
              onChange={(e) => handleSelectObject(e.target.value)}
              disabled={!isEntryReady || objects.length === 0}
              className="bg-transparent border-none text-xs text-zinc-700 focus:outline-none max-w-[110px] truncate disabled:opacity-40 font-medium py-0.5 cursor-pointer"
              title="활성 오브젝트 선택"
            >
              <option value="" disabled>
                {objects.length === 0 ? '오브젝트 없음' : '오브젝트 선택'}
              </option>
              {objects.map((obj) => (
                <option key={obj.id} value={obj.id}>
                  {obj.name}
                </option>
              ))}
            </select>

            {selectedObjectId && (
              <button
                onClick={handleDeleteObject}
                className="p-1 rounded text-zinc-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                title="선택한 오브젝트 삭제"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <button
            onClick={() => handleOpenAssetModal('sprite')}
            disabled={!isEntryReady}
            className="flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium bg-zinc-900 hover:bg-zinc-800 text-white transition-colors disabled:opacity-40 cursor-pointer"
            title="무대에 새로운 오브젝트(스프라이트/글상자/배경) 추가"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>+ 오브젝트 추가</span>
          </button>
        </div>
      </header>

      {/* Integrated Scene Tab Strip (36px) */}
      <div className="h-9 px-3 bg-zinc-50 border-b border-zinc-200 flex items-center gap-1.5 overflow-x-auto scrollbar-none select-none flex-shrink-0 z-20">
        <span className="text-[11px] font-medium text-zinc-400 flex items-center gap-1 mr-1 shrink-0">
          <Layers className="w-3.5 h-3.5" />
          <span>장면</span>
        </span>
        {activeScenes.map((scene, idx) => {
          const isActive = scene.id === currentSceneId;
          return (
            <div
              key={scene.id || idx}
              onClick={() => handleSelectScene(scene.id)}
              className={`group flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs cursor-pointer transition-all shrink-0 ${
                isActive
                  ? 'bg-white text-zinc-900 font-medium border border-zinc-200/90 shadow-2xs'
                  : 'text-zinc-500 hover:text-zinc-900 hover:bg-zinc-200/50 border border-transparent'
              }`}
            >
              <span>{scene.name || `장면 ${idx + 1}`}</span>
              {activeScenes.length > 1 && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    handleRemoveScene(scene.id, scene.name);
                  }}
                  className="p-0.5 -mr-1 rounded hover:bg-zinc-200/70 text-zinc-400 hover:text-rose-600 opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                  title="장면 삭제"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          );
        })}

        <button
          onClick={handleAddScene}
          disabled={!isEntryReady}
          className="flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-zinc-500 hover:text-zinc-900 hover:bg-zinc-200/60 transition-colors disabled:opacity-40 shrink-0 cursor-pointer"
          title="새 장면 추가"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>+ 장면</span>
        </button>
      </div>

      {/* Main EntryJS Workspace Container */}
      <div className="flex-1 w-full h-full relative overflow-hidden bg-zinc-100">
        {!isEntryReady && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-zinc-50/90 text-zinc-600 gap-2.5">
            <div className="w-6 h-6 border-2 border-zinc-900 border-t-transparent rounded-full animate-spin" />
            <p className="text-xs font-medium text-zinc-500">엔트리 워크스페이스 불러오는 중...</p>
          </div>
        )}
        <div
          ref={containerRef}
          className="w-full h-full entry-workspace-container"
          style={{ width: '100%', height: '100%' }}
        />
      </div>

      {/* Unsaved Changes Confirmation Modal before opening another .ent file */}
      {showUnsavedOpenDialog && (
        <div
          data-testid="unsaved-open-modal"
          className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/40 backdrop-blur-[1px] p-4"
        >
          <div className="w-full max-w-md rounded-xl bg-white border border-zinc-200 shadow-xl p-5 space-y-4">
            <div className="space-y-1.5">
              <h2 className="text-base font-semibold text-zinc-900">
                현재 프로젝트를 저장할까요?
              </h2>
              <p className="text-sm text-zinc-600 leading-relaxed">
                저장하지 않은 변경 사항이 있습니다. 새 엔트리(.ent) 파일을 불러오기 전에 현재 프로젝트를 저장할까요?
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                data-testid="unsaved-open-cancel"
                onClick={() => setShowUnsavedOpenDialog(false)}
                className="px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-600 hover:bg-zinc-100 transition-colors cursor-pointer"
              >
                취소
              </button>
              <button
                data-testid="unsaved-open-discard"
                onClick={handleDiscardAndOpen}
                className="px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-700 bg-zinc-100 hover:bg-zinc-200 transition-colors cursor-pointer"
              >
                저장하지 않고 열기
              </button>
              <button
                data-testid="unsaved-open-save"
                onClick={() => {
                  void handleSaveBeforeOpen();
                }}
                className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-white bg-zinc-900 hover:bg-zinc-800 transition-colors cursor-pointer"
              >
                저장 후 열기
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
