import React, { useEffect, useRef } from 'react';
import {
  Play,
  Square,
  RotateCcw,
  Code,
  FileCode,
  Download,
  Upload,
  Sparkles,
  Layers,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { useEntryStore } from '../store/useEntryStore';
import { syncEngine } from '../lib/syncEngine';
import { exportEntFile, importEntFile } from '../lib/fileManager';
import { ObjectLibraryModal } from './ObjectLibraryModal';

// Module-scoped singleton host to prevent re-initialization crashes
let entryHostDiv: HTMLDivElement | null = null;
let isEntryInitialized = false;

export const EntryWorkspace: React.FC = () => {
  const containerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const {
    isEntryReady,
    isRunning,
    workspaceMode,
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
        const entry = (window as any).Entry;
        if (!entry || typeof entry.init !== 'function') {
          setTimeout(initEntry, 100);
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

          isEntryInitialized = true;
          setEntryReady(true);

          syncEngine.initListeners();
          syncEngine.syncFromGUI();

          // Force initial layout calculation
          setTimeout(() => {
            if (entry.dispatchEvent) {
              entry.dispatchEvent('windowResized');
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
      const entry = (window as any).Entry;
      if (entry && entry.dispatchEvent) {
        entry.dispatchEvent('windowResized');
      }
    }

    // Handle container resize
    const resizeObserver = new ResizeObserver(() => {
      const entry = (window as any).Entry;
      if (entry && entry.dispatchEvent) {
        entry.dispatchEvent('windowResized');
      }
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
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

  // Reset project execution
  const handleResetRun = () => {
    const entry = (window as any).Entry;
    if (!entry || !entry.engine) return;

    if (!entry.engine.isState('stop')) {
      entry.engine.toggleStop();
      setIsRunning(false);
    }

    // Reload currently stored project AST to reset positions & variables
    if (currentProject) {
      syncEngine.applyFullProject(currentProject);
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

  // File Upload
  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const buffer = await file.arrayBuffer();
      const result = await importEntFile(buffer);
      useEntryStore.getState().addMessage({
        role: 'system',
        content: `📁 '${file.name}' 프로젝트가 성공적으로 로드되었습니다! (에셋 ${result.assetsCount}개)`,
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
      await exportEntFile(projName);
      useEntryStore.getState().addMessage({
        role: 'system',
        content: `💾 '${projName}.ent' 파일로 다운로드가 완료되었습니다.`,
      });
    } catch (err: any) {
      alert(`프로젝트 내보내기 실패: ${err.message || err}`);
    }
  };

  return (
    <div className="flex flex-col h-full w-full bg-slate-950 overflow-hidden relative">
      {/* Floating Glassmorphic Control Toolbar */}
      <div className="p-3 pb-1 select-none z-30 flex-shrink-0">
        <header className="backdrop-blur-xl bg-slate-900/85 border border-white/10 shadow-2xl rounded-2xl px-3.5 py-2 flex items-center justify-between gap-3 text-slate-100 transition-all">
          {/* Left section: Project Title & Run/Stop & Quick Add */}
          <div className="flex items-center gap-2.5 flex-wrap">
            {/* Project Brand & Badge */}
            <div className="flex items-center gap-2 mr-1">
              <span className="relative flex h-2.5 w-2.5">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500 shadow-sm shadow-emerald-500/50"></span>
              </span>
              <div className="flex items-center gap-1.5">
                <span className="font-bold text-xs tracking-wider text-slate-100 bg-gradient-to-r from-slate-100 via-slate-200 to-slate-400 bg-clip-text text-transparent">
                  VIBENTRY
                </span>
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded-full bg-indigo-500/10 text-indigo-300 border border-indigo-500/20 font-medium">
                  {currentProject?.name ? currentProject.name.slice(0, 16) : 'IDE'}
                </span>
              </div>
            </div>

            <div className="h-4 w-px bg-white/10 hidden sm:block" />

            {/* Pill-shaped Run (emerald green glow) and Stop (rose red glow) with Alt+R */}
            <div className="flex items-center gap-1.5">
              <button
                onClick={handleToggleRun}
                disabled={!isEntryReady}
                className={`group flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold transition-all active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed ${
                  isRunning
                    ? 'bg-rose-500 hover:bg-rose-400 text-white shadow-lg shadow-rose-500/30 border border-rose-400/40'
                    : 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-lg shadow-emerald-600/30 border border-emerald-400/40 hover:shadow-emerald-500/50'
                }`}
                title={isRunning ? '프로젝트 정지 (Alt+R)' : '프로젝트 실행 (Alt+R)'}
              >
                {isRunning ? (
                  <>
                    <Square className="w-3.5 h-3.5 fill-current" />
                    <span>정지</span>
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>실행</span>
                  </>
                )}
                <kbd className="hidden sm:inline-block text-[9px] font-mono opacity-80 px-1 py-0.2 rounded bg-black/20 border border-white/20">
                  Alt+R
                </kbd>
              </button>

              {/* Smooth Reset button with rotating icon */}
              <button
                onClick={handleResetRun}
                disabled={!isEntryReady}
                className="p-1.5 rounded-full bg-slate-800/80 hover:bg-slate-700/80 text-slate-300 hover:text-white border border-white/10 shadow-sm transition-all hover:-rotate-180 duration-500 active:scale-90 disabled:opacity-40"
                title="처음 상태로 리셋"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="h-4 w-px bg-white/10 hidden sm:block" />

            {/* Quick "+ 오브젝트 추가" button with sparkle icon */}
            <button
              onClick={() => handleOpenAssetModal('sprite')}
              disabled={!isEntryReady}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-gradient-to-r from-indigo-600 via-indigo-500 to-purple-600 hover:from-indigo-500 hover:to-purple-500 text-white shadow-lg shadow-indigo-500/25 border border-indigo-400/30 transition-all active:scale-95 disabled:opacity-40"
              title="무대에 새로운 오브젝트(스프라이트/글상자/배경) 추가"
            >
              <Sparkles className="w-3.5 h-3.5 text-amber-300 animate-pulse" />
              <span>+ 오브젝트 추가</span>
              <span className="ml-0.5 px-1.5 py-0.2 rounded-full bg-indigo-950/70 text-[10px] font-mono text-indigo-200 border border-indigo-700/40">
                {objects.length || 0}
              </span>
            </button>

            {/* Object Quick Selection & Delete */}
            <div className="hidden lg:flex items-center gap-1 bg-slate-950/60 p-1 rounded-xl border border-white/10">
              <select
                value={selectedObjectId || ''}
                onChange={(e) => handleSelectObject(e.target.value)}
                disabled={!isEntryReady || objects.length === 0}
                className="bg-transparent border-none text-xs text-slate-200 focus:outline-none max-w-[120px] truncate disabled:opacity-40 font-medium px-1 cursor-pointer"
                title="활성 오브젝트 선택"
              >
                <option value="" disabled className="bg-slate-900 text-slate-400">
                  {objects.length === 0 ? '오브젝트 없음' : '오브젝트 선택...'}
                </option>
                {objects.map((obj) => (
                  <option key={obj.id} value={obj.id} className="bg-slate-900 text-slate-200">
                    {obj.name}
                  </option>
                ))}
              </select>

              {selectedObjectId && (
                <button
                  onClick={handleDeleteObject}
                  className="p-1 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
                  title="선택한 오브젝트 삭제"
                >
                  <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                </button>
              )}
            </div>
          </div>

          {/* Right section: Segmented Mode Toggle & Export/Import */}
          <div className="flex items-center gap-2">
            {/* Segmented toggle for [블록 코딩] vs [엔트리 파이썬] with smooth active indicator */}
            <div className="flex items-center bg-slate-950/70 p-1 rounded-xl border border-white/10 shadow-inner">
              <button
                onClick={() => handleToggleMode('block')}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-all ${
                  workspaceMode === 'block'
                    ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/30 font-semibold'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-white/5'
                }`}
              >
                <Code className="w-3.5 h-3.5" />
                <span>블록 코딩</span>
              </button>
              <button
                onClick={() => handleToggleMode('python')}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-all ${
                  workspaceMode === 'python'
                    ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/30 font-semibold'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-white/5'
                }`}
              >
                <FileCode className="w-3.5 h-3.5" />
                <span>엔트리 파이썬</span>
              </button>
            </div>

            <div className="h-4 w-px bg-white/10 hidden sm:block" />

            {/* .ent File Import / Export buttons */}
            <div className="flex items-center gap-1">
              <input
                type="file"
                ref={fileInputRef}
                onChange={handleFileChange}
                accept=".ent"
                className="hidden"
              />

              <button
                onClick={() => fileInputRef.current?.click()}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-medium text-slate-300 hover:text-white bg-slate-800/80 hover:bg-slate-700/80 border border-white/10 shadow-sm transition-all"
                title=".ent 프로젝트 파일 불러오기"
              >
                <Upload className="w-3.5 h-3.5 text-slate-400" />
                <span className="hidden md:inline">.ent 열기</span>
              </button>

              <button
                onClick={handleExport}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-medium text-slate-300 hover:text-white bg-slate-800/80 hover:bg-slate-700/80 border border-white/10 shadow-sm transition-all"
                title="현재 프로젝트를 .ent 파일로 내보내기"
              >
                <Download className="w-3.5 h-3.5 text-slate-400" />
                <span className="hidden md:inline">.ent 저장</span>
              </button>
            </div>
          </div>
        </header>
      </div>

      {/* Scene Management Bar (Glassmorphic Sub-bar) */}
      <div className="px-4 py-1.5 flex items-center justify-between text-xs select-none flex-shrink-0 z-20">
        <div className="flex items-center gap-1.5 overflow-x-auto py-0.5 scrollbar-none">
          <span className="text-[10px] uppercase font-mono text-slate-400 mr-1 flex items-center gap-1 font-semibold">
            <Layers className="w-3 h-3 text-indigo-400" />
            <span>장면</span>
          </span>
          {activeScenes.map((scene, idx) => {
            const isActive = scene.id === currentSceneId;
            return (
              <div
                key={scene.id || idx}
                onClick={() => handleSelectScene(scene.id)}
                className={`group flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium cursor-pointer transition-all border ${
                  isActive
                    ? 'bg-indigo-600/30 text-indigo-200 border-indigo-500/50 shadow-sm shadow-indigo-500/20'
                    : 'bg-slate-900/60 text-slate-400 border-white/5 hover:bg-slate-800 hover:text-slate-200'
                }`}
              >
                <span>{scene.name || `장면 ${idx + 1}`}</span>
                {activeScenes.length > 1 && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleRemoveScene(scene.id, scene.name);
                    }}
                    className="p-0.5 -mr-1 rounded-full hover:bg-rose-500/20 text-slate-500 hover:text-rose-400 opacity-60 group-hover:opacity-100 transition-opacity"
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
            className="flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium text-slate-400 hover:text-indigo-300 bg-slate-900/40 hover:bg-slate-800 border border-dashed border-slate-700 hover:border-indigo-500/50 transition-colors disabled:opacity-40"
            title="새 장면 추가"
          >
            <Plus className="w-3 h-3" />
            <span>+ 장면 추가</span>
          </button>
        </div>
      </div>

      {/* Main Entry Container Area */}
      <div className="flex-1 w-full h-full relative overflow-hidden bg-slate-950">
        {!isEntryReady && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-slate-950/85 backdrop-blur-md text-slate-300 gap-3">
            <div className="relative flex h-10 w-10 items-center justify-center">
              <div className="w-10 h-10 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin" />
              <Sparkles className="w-4 h-4 text-indigo-400 absolute animate-pulse" />
            </div>
            <p className="text-xs font-mono tracking-wider text-slate-400">EntryJS 워크스페이스 엔진 로딩 중...</p>
          </div>
        )}
        <div
          ref={containerRef}
          className="w-full h-full entry-workspace-container"
          style={{ width: '100%', height: '100%' }}
        />
      </div>

      {/* Object Library Modal fallback */}
      <ObjectLibraryModal />
    </div>
  );
};
